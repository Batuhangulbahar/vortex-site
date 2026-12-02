# Vortex notification helper.
# Reads the Windows notification center (UserNotificationListener) and reports toasts from every app on the PC
# as JSON lines on stdout:
#   {type:'status', access}                                        at start and whenever the access status changes
#   {type:'notification', id, appId, app, title, body, time, icon} a toast that appeared after the helper started
#   {type:'removed', id}                                           a toast left the notification center
#   {type:'error'}                                                 one poll failed (never with details)
# stdin, one JSON command per line: {cmd:'pause'} (session locked / suspended: stop polling), {cmd:'resume'}.
# The NotificationChanged event needs an app package, so the list is polled: every -IntervalMs while idle and
# every -FastMs for -FastSeconds after a toast appeared or left. One GetNotificationsAsync call costs tens of
# ms of CPU, so the idle rate is kept low.
# Privacy: message text only ever goes to stdout. Nothing is written to disk and errors never carry details.
# This file must stay ASCII: Windows PowerShell 5.1 reads BOM-less scripts as ANSI.
param([int]$Parent = 0, [int]$IntervalMs = 2000, [int]$FastMs = 700, [int]$FastSeconds = 10, [int]$MaxSeconds = 0)

$ErrorActionPreference = 'Stop'
trap { exit 4 }   # an unexpected failure ends the helper quietly (stderr could otherwise echo message text)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false

$OwnAumid = 'com.batu.vortex2'
$TitleMax = 300
$BodyMax = 600
$AppMax = 80
$IdMax = 300

Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.UI.Notifications.Management.UserNotificationListener, Windows.UI.Notifications, ContentType = WindowsRuntime]
$null = [Windows.UI.Notifications.KnownNotificationBindings, Windows.UI.Notifications, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.IRandomAccessStreamWithContentType, Windows.Storage.Streams, ContentType = WindowsRuntime]

# Generic AsTask(IAsyncOperation<T>) so WinRT async calls can be awaited from PowerShell.
$script:AsTaskOp = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.IsGenericMethodDefinition -and $_.GetParameters().Count -eq 1 -and
  $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
} | Select-Object -First 1
$script:StreamForRead = [System.IO.WindowsRuntimeStreamExtensions].GetMethod('AsStreamForRead',
  [Type[]]@([Windows.Storage.Streams.IInputStream]))

$script:AsTaskFor = @{}
function Wait-WinRt($operation, [Type]$resultType, [int]$timeoutMs = 4000) {
  $method = $script:AsTaskFor[$resultType]
  if ($null -eq $method) { $method = $script:AsTaskOp.MakeGenericMethod($resultType); $script:AsTaskFor[$resultType] = $method }
  $task = $method.Invoke($null, @($operation))
  if (-not $task.Wait($timeoutMs)) { throw 'timeout' }
  return $task.Result
}

function Send-Line($obj) {
  [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress -Depth 3))
  [Console]::Out.Flush()
}

function Limit-Text($text, [int]$max) {
  if ($null -eq $text) { return '' }
  $s = [string]$text
  if ($s.Length -gt $max) { $s = $s.Substring(0, $max) }
  return $s
}

# ---------------------------------------------------------------- parent watch
$script:LastParentCheck = [datetime]::MinValue
function Test-ParentGone {
  if ($Parent -le 0) { return $false }
  $now = Get-Date
  if (($now - $script:LastParentCheck).TotalMilliseconds -lt 2000) { return $false }
  $script:LastParentCheck = $now
  return ($null -eq (Get-Process -Id $Parent -ErrorAction SilentlyContinue))
}
$script:StartedAt = Get-Date
function Test-TimeUp {
  return ($MaxSeconds -gt 0 -and ((Get-Date) - $script:StartedAt).TotalSeconds -ge $MaxSeconds)
}

# ---------------------------------------------------------------- icons
# Packaged apps hand over a logo with the toast. Win32 apps usually do not; for them the Start menu entry
# (shell:AppsFolder\<aumid>) or the exe file gives the icon. The shell part needs Add-Type; if compiling is
# blocked, those apps simply get no icon.
$script:ShellIconReady = $false
try {
  Add-Type -AssemblyName System.Drawing
  Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;

public static class VortexShellIcon {
  [ComImport, Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  private interface IShellItemImageFactory {
    [PreserveSig] int GetImage(NativeSize size, int flags, out IntPtr bitmap);
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct NativeSize { public int Width; public int Height; }

  [StructLayout(LayoutKind.Sequential)]
  private struct NativeBitmap {
    public int Type, Width, Height, WidthBytes;
    public ushort Planes, BitsPixel;
    public IntPtr Bits;
  }

  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
  private static extern void SHCreateItemFromParsingName(string path, IntPtr bindCtx,
    [MarshalAs(UnmanagedType.LPStruct)] Guid iid, [MarshalAs(UnmanagedType.Interface)] out IShellItemImageFactory item);

  [DllImport("gdi32.dll")] private static extern int GetObject(IntPtr handle, int size, ref NativeBitmap bitmap);
  [DllImport("gdi32.dll")] private static extern bool DeleteObject(IntPtr handle);

  // flags: 0x1 bigger size ok, 0x4 icon only
  public static byte[] FromAppsFolder(string aumid, int px) {
    IShellItemImageFactory factory;
    try {
      SHCreateItemFromParsingName("shell:AppsFolder\\" + aumid, IntPtr.Zero, typeof(IShellItemImageFactory).GUID, out factory);
    } catch { return null; }
    var size = new NativeSize { Width = px, Height = px };
    IntPtr hbm;
    if (factory.GetImage(size, 0x5, out hbm) != 0 || hbm == IntPtr.Zero) return null;
    try {
      var info = new NativeBitmap();
      GetObject(hbm, Marshal.SizeOf(typeof(NativeBitmap)), ref info);
      if (info.Bits == IntPtr.Zero || info.BitsPixel != 32 || info.Width <= 0 || info.Height <= 0) return null;
      using (var bmp = new Bitmap(info.Width, info.Height, PixelFormat.Format32bppArgb)) {
        var data = bmp.LockBits(new Rectangle(0, 0, info.Width, info.Height), ImageLockMode.WriteOnly, PixelFormat.Format32bppArgb);
        var row = new byte[info.WidthBytes];
        for (int y = 0; y < info.Height; y++) {
          // the DIB section is bottom-up
          Marshal.Copy(new IntPtr(info.Bits.ToInt64() + (long)(info.Height - 1 - y) * info.WidthBytes), row, 0, row.Length);
          Marshal.Copy(row, 0, new IntPtr(data.Scan0.ToInt64() + (long)y * data.Stride), Math.Min(row.Length, data.Stride));
        }
        bmp.UnlockBits(data);
        using (var ms = new MemoryStream()) { bmp.Save(ms, ImageFormat.Png); return ms.ToArray(); }
      }
    } finally { DeleteObject(hbm); }
  }
}
'@
  $script:ShellIconReady = $true
} catch { }

function ConvertTo-DataUrl([byte[]]$bytes) {
  if ($null -eq $bytes -or $bytes.Length -eq 0 -or $bytes.Length -gt 200KB) { return $null }
  return 'data:image/png;base64,' + [Convert]::ToBase64String($bytes)
}

$script:KnownFolders = @{
  '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}' = [Environment]::GetFolderPath('System')
  '{D65231B0-B2F1-4857-A4CE-A8E7C6EA7D27}' = [Environment]::GetFolderPath('SystemX86')
  '{F38BF404-1D43-42F2-9305-67DE0B28FC23}' = [Environment]::GetFolderPath('Windows')
  '{6D809377-6AF0-444B-8957-A3773F02200E}' = $(if ($env:ProgramW6432) { $env:ProgramW6432 } else { $env:ProgramFiles })
  '{7C5A40EF-A0FB-4BFC-874A-C0F2E0B9FA8E}' = ${env:ProgramFiles(x86)}
}

# AUMIDs of unregistered Win32 programs are an exe path, sometimes behind a known-folder GUID.
function Get-ExePath([string]$aumid) {
  if ($aumid -match '^(\{[0-9A-Fa-f-]{36}\})\\(.+\.exe)$') {
    $base = $script:KnownFolders[$matches[1].ToUpperInvariant()]
    if ($base) { return (Join-Path $base $matches[2]) }
  } elseif ($aumid -match '^[A-Za-z]:\\.+\.exe$') {
    return $aumid
  }
  return ''
}

function Get-ShellIcon([string]$aumid) {
  if (-not $script:ShellIconReady -or -not $aumid) { return $null }
  try { return (ConvertTo-DataUrl ([VortexShellIcon]::FromAppsFolder($aumid, 64))) } catch { return $null }
}

function Get-ExeIcon([string]$exe) {
  if (-not $script:ShellIconReady -or -not $exe) { return $null }
  try {
    if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) { return $null }
    $icon = [System.Drawing.Icon]::ExtractAssociatedIcon($exe)
    $bmp = $icon.ToBitmap()
    $ms = New-Object System.IO.MemoryStream
    $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose(); $icon.Dispose()
    return (ConvertTo-DataUrl $ms.ToArray())
  } catch { return $null }
}

function Get-ToastLogo($toast) {
  try {
    $ref = $toast.AppInfo.DisplayInfo.GetLogo((New-Object Windows.Foundation.Size(64, 64)))
    if ($null -eq $ref) { return $null }
    $stream = Wait-WinRt ($ref.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
    try {
      $ms = New-Object System.IO.MemoryStream
      ($script:StreamForRead.Invoke($null, @($stream))).CopyTo($ms)
      $bytes = $ms.ToArray()
      if ($bytes.Length -eq 0 -or $bytes.Length -gt 200KB) { return $null }
      $mime = 'image/png'
      try { if ($stream.ContentType -match '^image/[a-z0-9.+-]+$') { $mime = $stream.ContentType } } catch { }
      return ('data:' + $mime + ';base64,' + [Convert]::ToBase64String($bytes))
    } finally { $stream.Dispose() }
  } catch { return $null }
}

# An icon is sent once per app. A miss is retried at most once a minute.
$script:IconSent = @{}
$script:IconTried = @{}
function Get-AppIcon($toast, [string]$aumid) {
  if ($script:IconSent.ContainsKey($aumid)) { return $null }
  if ($script:IconTried.ContainsKey($aumid) -and ((Get-Date) - $script:IconTried[$aumid]).TotalSeconds -lt 60) { return $null }
  $script:IconTried[$aumid] = Get-Date
  $icon = Get-ToastLogo $toast
  if (-not $icon) { $icon = Get-ShellIcon $aumid }
  if (-not $icon -and $aumid -match '^Microsoft\.YourPhone_[^!]+!') { $icon = Get-ShellIcon ($aumid -replace '!.*$', '!App') }
  if (-not $icon) { $icon = Get-ExeIcon (Get-ExePath $aumid) }
  if ($icon) { $script:IconSent[$aumid] = $true }
  return $icon
}

# ---------------------------------------------------------------- app names
# Start menu entries: AUMID -> display name. Loaded on first use and reloaded on a miss at most once a minute.
$script:StartMenu = $null
$script:StartMenuAt = [datetime]::MinValue
function Get-StartMenuName([string]$aumid) {
  $stale = ((Get-Date) - $script:StartMenuAt).TotalSeconds -ge 60
  if ($null -eq $script:StartMenu -or (-not $script:StartMenu.ContainsKey($aumid) -and $stale)) {
    $script:StartMenuAt = Get-Date
    $table = @{}
    try {
      $folder = (New-Object -ComObject Shell.Application).NameSpace('shell:AppsFolder')
      foreach ($item in $folder.Items()) { $table[[string]$item.Path] = [string]$item.Name }
    } catch { }
    $script:StartMenu = $table
  }
  if ($script:StartMenu.ContainsKey($aumid)) { return $script:StartMenu[$aumid] }
  return ''
}

$script:NameCache = @{}
function Get-AppName($toast, [string]$aumid) {
  if ($script:NameCache.ContainsKey($aumid)) { return $script:NameCache[$aumid] }
  $name = ''
  try { $name = [string]$toast.AppInfo.DisplayInfo.DisplayName } catch { }
  if (-not $name -or $name -eq $aumid) { $name = Get-StartMenuName $aumid }
  if (-not $name) {
    $exe = Get-ExePath $aumid
    if ($exe) { try { $name = [string](Get-Item -LiteralPath $exe).VersionInfo.FileDescription } catch { } }
  }
  if (-not $name) {
    # last resort: the readable tail of the id (e.g. "Discord" from com.squirrel.Discord.Discord)
    $name = ($aumid -split '[\\!]')[-1] -replace '\.exe$', ''
    $name = ($name -split '\.')[-1]
  }
  $name = Limit-Text $name $AppMax
  if ($name) { $script:NameCache[$aumid] = $name }
  return $name
}

# ---------------------------------------------------------------- toasts
$GenericBinding = [Windows.UI.Notifications.KnownNotificationBindings]::ToastGeneric
function ConvertFrom-Toast($toast, [string]$aumid) {
  $lines = @()
  try {
    $binding = $toast.Notification.Visual.GetBinding($GenericBinding)
    if ($null -ne $binding) { $lines = @($binding.GetTextElements() | ForEach-Object { [string]$_.Text }) }
  } catch { }
  $title = ''
  $body = ''
  if ($lines.Count -gt 0) { $title = $lines[0] }
  if ($lines.Count -gt 1) { $body = ($lines[1..($lines.Count - 1)] | Where-Object { $_ }) -join "`n" }
  $time = [int64]0
  try { $time = [int64]$toast.CreationTime.ToUnixTimeMilliseconds() } catch { }
  return [ordered]@{
    type  = 'notification'
    id    = [int64]$toast.Id
    appId = (Limit-Text $aumid $IdMax)
    app   = (Get-AppName $toast $aumid)
    title = (Limit-Text $title $TitleMax)
    body  = (Limit-Text $body $BodyMax)
    time  = $time
    icon  = (Get-AppIcon $toast $aumid)
  }
}

# ---------------------------------------------------------------- access
$Listener = [Windows.UI.Notifications.Management.UserNotificationListener]::Current
$AccessType = [Windows.UI.Notifications.Management.UserNotificationListenerAccessStatus]

function Get-Access {
  try { return [string]$Listener.GetAccessStatus() } catch { return 'Unspecified' }
}

$access = Get-Access
if ($access -ne 'Allowed') {
  # Without an app package this can throw; the status from Settings still decides.
  try { $access = [string](Wait-WinRt ($Listener.RequestAccessAsync()) $AccessType) } catch { }
}
Send-Line ([ordered]@{ type = 'status'; access = $access })

# While access is missing, stay alive and look again every few seconds, so allowing it in
# Settings > Privacy & security > Notifications takes effect without a restart loop.
while ($access -ne 'Allowed') {
  if ((Test-ParentGone) -or (Test-TimeUp)) { exit 0 }
  Start-Sleep -Milliseconds 3000
  $next = Get-Access
  if ($next -ne $access) {
    $access = $next
    Send-Line ([ordered]@{ type = 'status'; access = $access })
  }
}

# ---------------------------------------------------------------- poll loop
$ListType = [System.Collections.Generic.IReadOnlyList[Windows.UI.Notifications.UserNotification]]
$ToastKind = [Windows.UI.Notifications.NotificationKinds]::Toast
$known = New-Object 'System.Collections.Generic.HashSet[int64]'
$firstPass = $true
$failures = 0
$lastAccessCheck = Get-Date
$paused = $false
$fastUntil = [datetime]::MinValue
$nextPoll = Get-Date
$stdin = New-Object System.IO.StreamReader ([Console]::OpenStandardInput()), (New-Object System.Text.UTF8Encoding $false)
$readTask = $stdin.ReadLineAsync()

function Invoke-Poll {
  $changed = $false
  $list = Wait-WinRt ($Listener.GetNotificationsAsync($ToastKind)) $ListType
  $present = New-Object 'System.Collections.Generic.HashSet[int64]'
  if ($null -ne $list) {
    foreach ($toast in $list) {
      try {
        $id = [int64]$toast.Id
        [void]$present.Add($id)
        if (-not $known.Add($id)) { continue }
        $changed = $true
        if ($script:firstPass) { continue }   # existing toasts are remembered, not reported
        $aumid = [string]$toast.AppInfo.AppUserModelId
        if ($aumid -eq $OwnAumid) { continue }
        Send-Line (ConvertFrom-Toast $toast $aumid)
      } catch { }
    }
  }
  foreach ($id in @($known)) {
    if (-not $present.Contains($id)) {
      [void]$known.Remove($id)
      $changed = $true
      Send-Line ([ordered]@{ type = 'removed'; id = $id })
    }
  }
  return ($changed -and -not $script:firstPass)
}

while ($true) {
  if ((Test-ParentGone) -or (Test-TimeUp)) { exit 0 }
  $now = Get-Date
  if (-not $paused -and $now -ge $nextPoll) {
    try {
      # Activity (a toast came or went) switches to the fast rate for a while: replies often follow.
      if (Invoke-Poll) { $fastUntil = (Get-Date).AddSeconds($FastSeconds) }
      $firstPass = $false
      $failures = 0
    } catch {
      Send-Line ([ordered]@{ type = 'error' })
      $failures++
      if ($failures -ge 20) { exit 3 }
    }
    # Access can be revoked while running: report it and stop (main restarts with backoff).
    if (((Get-Date) - $lastAccessCheck).TotalSeconds -ge 5) {
      $lastAccessCheck = Get-Date
      $access = Get-Access
      if ($access -ne 'Allowed') { Send-Line ([ordered]@{ type = 'status'; access = $access }); exit 2 }
    }
    $step = $IntervalMs
    if ((Get-Date) -lt $fastUntil) { $step = $FastMs }
    $nextPoll = (Get-Date).AddMilliseconds([Math]::Max(200, $step))
  }
  # Sleep until the next poll (or at most 1 s, for the parent check) while listening for commands.
  $waitMs = 1000
  if (-not $paused) { $waitMs = [int][Math]::Max(10, [Math]::Min(1000, ($nextPoll - (Get-Date)).TotalMilliseconds)) }
  $got = $false
  try { $got = $readTask.Wait($waitMs) } catch { exit 0 }
  if ($got) {
    $line = $null
    try { $line = $readTask.Result } catch { exit 0 }
    if ($null -eq $line) { exit 0 }   # stdin closed: the parent is gone
    if ($line.Length -le 256) {
      $cmd = $null
      try { $cmd = $line | ConvertFrom-Json } catch { }
      if ($null -ne $cmd) {
        if ($cmd.cmd -eq 'pause') { $paused = $true }
        elseif ($cmd.cmd -eq 'resume' -and $paused) {
          $paused = $false
          $nextPoll = Get-Date
          $lastAccessCheck = [datetime]::MinValue
        }
      }
    }
    $readTask = $stdin.ReadLineAsync()
  }
}
