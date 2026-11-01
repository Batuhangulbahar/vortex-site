# Vortex audio helper: master volume of the default render endpoint via Core Audio COM.
# Protocol: one JSON object per stdout line, one JSON command per stdin line.
#   out: {"type":"volume","level":0-100,"muted":bool,"device":"name"}
#        {"type":"audio-error","reason":"compile|no-device|failed","message":"..."}
#   exit 3 = Add-Type/COM unavailable on this PC (permanent, do not restart).
# Verified on Batu's PC (Smart App Control ON): Add-Type compiles in memory and works.
#   in:  {"cmd":"set","level":n} {"cmd":"mute","muted":bool} {"cmd":"step","delta":n} {"cmd":"get"}
# ASCII-only on purpose: PowerShell 5.1 reads BOM-less scripts as ANSI.

param(
  [int]$Parent = 0
)

$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = $utf8
$out = New-Object System.IO.StreamWriter([Console]::OpenStandardOutput(), $utf8)
$out.AutoFlush = $true

function Send-Line([string]$line) {
  try { $out.WriteLine($line) } catch { exit 0 }
}

function Json-Str([string]$s) {
  if ($null -eq $s) { return 'null' }
  $sb = New-Object System.Text.StringBuilder
  [void]$sb.Append('"')
  foreach ($ch in $s.ToCharArray()) {
    $code = [int]$ch
    if ($ch -eq '"') { [void]$sb.Append('\"') }
    elseif ($ch -eq '\') { [void]$sb.Append('\\') }
    elseif ($code -lt 32 -or $code -gt 126) { [void]$sb.Append(('\u{0:x4}' -f $code)) }
    else { [void]$sb.Append($ch) }
  }
  [void]$sb.Append('"')
  return $sb.ToString()
}

function Send-Error([string]$reason, [string]$message) {
  Send-Line ('{"type":"audio-error","reason":' + (Json-Str $reason) + ',"message":' + (Json-Str $message) + '}')
}

function Test-ParentAlive {
  if ($Parent -le 0) { return $true }
  try { [void][System.Diagnostics.Process]::GetProcessById($Parent); return $true } catch { return $false }
}

$source = @'
using System;
using System.Runtime.InteropServices;

namespace VortexAudio {
  [StructLayout(LayoutKind.Sequential)]
  public struct PropKey {
    public Guid fmtid;
    public int pid;
  }

  [StructLayout(LayoutKind.Explicit, Size = 24)]
  public struct PropVar {
    [FieldOffset(0)] public ushort vt;
    [FieldOffset(8)] public IntPtr ptr;
  }

  [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IPropertyStore {
    void GetCount(out int count);
    void GetAt(int index, out PropKey key);
    void GetValue(ref PropKey key, out PropVar value);
  }

  [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDevice {
    void Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface);
    void OpenPropertyStore(int access, out IPropertyStore store);
    void GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
  }

  [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceEnumerator {
    void EnumAudioEndpoints(int dataFlow, int stateMask, out IntPtr devices);
    void GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice device);
  }

  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
  class MMDeviceEnumeratorCo { }

  [ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioEndpointVolume {
    void RegisterControlChangeNotify(IntPtr notify);
    void UnregisterControlChangeNotify(IntPtr notify);
    void GetChannelCount(out uint count);
    void SetMasterVolumeLevel(float levelDb, ref Guid ctx);
    void SetMasterVolumeLevelScalar(float level, ref Guid ctx);
    void GetMasterVolumeLevel(out float levelDb);
    void GetMasterVolumeLevelScalar(out float level);
    void SetChannelVolumeLevel(uint channel, float levelDb, ref Guid ctx);
    void SetChannelVolumeLevelScalar(uint channel, float level, ref Guid ctx);
    void GetChannelVolumeLevel(uint channel, out float levelDb);
    void GetChannelVolumeLevelScalar(uint channel, out float level);
    void SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, ref Guid ctx);
    void GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
  }

  public class Reading {
    public bool Ok;
    public int Level;
    public bool Muted;
    public string Device;
    public string Error;
  }

  public class Engine {
    [DllImport("ole32.dll")]
    static extern int PropVariantClear(ref PropVar pv);

    const int eRender = 0;
    const int eMultimedia = 1;
    const int CLSCTX_ALL = 23;
    static Guid IID_IAudioEndpointVolume = new Guid("5CDF2C82-841E-4546-9722-0CF74078229A");
    static Guid PKEY_FriendlyName_Fmt = new Guid("A45C254E-DF1C-4EFD-8020-67D146A850E0");

    IMMDeviceEnumerator enumerator;
    IAudioEndpointVolume volume;
    string deviceId;
    string deviceName;

    public Engine() {
      enumerator = (IMMDeviceEnumerator)(new MMDeviceEnumeratorCo());
    }

    void Drop() {
      if (volume != null) {
        try { Marshal.ReleaseComObject(volume); } catch { }
      }
      volume = null;
      deviceId = null;
      deviceName = null;
    }

    // Makes sure `volume` points at the current default render device. False when there is none.
    bool Attach() {
      IMMDevice dev = null;
      try {
        enumerator.GetDefaultAudioEndpoint(eRender, eMultimedia, out dev);
      } catch (COMException) {
        Drop();
        return false;
      }
      try {
        string id;
        dev.GetId(out id);
        if (volume != null && id == deviceId) return true;
        Drop();
        object o;
        Guid iid = IID_IAudioEndpointVolume;
        dev.Activate(ref iid, CLSCTX_ALL, IntPtr.Zero, out o);
        volume = (IAudioEndpointVolume)o;
        deviceId = id;
        deviceName = ReadName(dev);
        return true;
      } finally {
        if (dev != null) {
          try { Marshal.ReleaseComObject(dev); } catch { }
        }
      }
    }

    static string ReadName(IMMDevice dev) {
      IPropertyStore store = null;
      try {
        dev.OpenPropertyStore(0, out store);
        PropKey key = new PropKey();
        key.fmtid = PKEY_FriendlyName_Fmt;
        key.pid = 14;
        PropVar pv;
        store.GetValue(ref key, out pv);
        string name = null;
        if (pv.vt == 31 && pv.ptr != IntPtr.Zero) name = Marshal.PtrToStringUni(pv.ptr);
        PropVariantClear(ref pv);
        return name;
      } catch {
        return null;
      } finally {
        if (store != null) {
          try { Marshal.ReleaseComObject(store); } catch { }
        }
      }
    }

    public Reading Read() {
      Reading r = new Reading();
      try {
        if (!Attach()) { r.Error = "no-device"; return r; }
        float scalar;
        bool muted;
        volume.GetMasterVolumeLevelScalar(out scalar);
        volume.GetMute(out muted);
        r.Ok = true;
        r.Level = (int)Math.Round(scalar * 100.0);
        if (r.Level < 0) r.Level = 0;
        if (r.Level > 100) r.Level = 100;
        r.Muted = muted;
        r.Device = deviceName;
      } catch (Exception e) {
        Drop();
        r.Error = "failed";
        r.Device = e.Message;
      }
      return r;
    }

    public bool SetLevel(int level) {
      if (level < 0) level = 0;
      if (level > 100) level = 100;
      if (!Attach()) return false;
      Guid ctx = Guid.Empty;
      volume.SetMasterVolumeLevelScalar((float)(level / 100.0), ref ctx);
      return true;
    }

    public bool SetMute(bool muted) {
      if (!Attach()) return false;
      Guid ctx = Guid.Empty;
      volume.SetMute(muted, ref ctx);
      return true;
    }

    public bool Step(int delta) {
      Reading r = Read();
      if (!r.Ok) return false;
      SetLevel(r.Level + delta);
      // Like the Windows volume keys: turning it up unmutes.
      if (delta > 0 && r.Muted) SetMute(false);
      return true;
    }
  }
}
'@

try {
  Add-Type -TypeDefinition $source -Language CSharp
  $engine = New-Object VortexAudio.Engine
} catch {
  # Compilation or COM activation is blocked. Report once and exit with code 3, which audio.js
  # registers as "do not restart" so the supervisor does not crash-loop.
  Send-Error 'compile' $_.Exception.Message
  exit 3
}

$lastSent = ''
$lastError = ''

function Emit-State([bool]$force) {
  $r = $engine.Read()
  if (-not $r.Ok) {
    if ($force -or $r.Error -ne $script:lastError) {
      $msg = ''
      if ($r.Error -eq 'failed') { $msg = [string]$r.Device }
      Send-Error $r.Error $msg
      $script:lastError = $r.Error
      $script:lastSent = ''
    }
    return
  }
  $script:lastError = ''
  $muted = 'false'
  if ($r.Muted) { $muted = 'true' }
  $line = '{"type":"volume","level":' + $r.Level + ',"muted":' + $muted + ',"device":' + (Json-Str $r.Device) + '}'
  if ($force -or $line -ne $script:lastSent) {
    Send-Line $line
    $script:lastSent = $line
  }
}

function To-Number($value) {
  if ($null -eq $value) { return $null }
  if ($value -is [bool]) { return $null }
  $n = 0.0
  $ok = [double]::TryParse([string]$value, [System.Globalization.NumberStyles]::Float, [System.Globalization.CultureInfo]::InvariantCulture, [ref]$n)
  if (-not $ok -or [double]::IsNaN($n) -or [double]::IsInfinity($n)) { return $null }
  return $n
}

function Handle-Command([string]$text) {
  if ([string]::IsNullOrWhiteSpace($text)) { return }
  try { $msg = ConvertFrom-Json -InputObject $text } catch { return }
  if ($null -eq $msg) { return }
  try {
    switch ([string]$msg.cmd) {
      'set' {
        $n = To-Number $msg.level
        if ($null -eq $n) { return }
        if ($n -gt 100) { $n = 100 }
        if ($n -lt 0) { $n = 0 }
        [void]$engine.SetLevel([int][Math]::Round($n))
      }
      'mute' {
        if ($msg.muted -isnot [bool]) { return }
        [void]$engine.SetMute($msg.muted)
      }
      'step' {
        $d = To-Number $msg.delta
        if ($null -eq $d) { return }
        if ($d -gt 100) { $d = 100 }
        if ($d -lt -100) { $d = -100 }
        [void]$engine.Step([int][Math]::Round($d))
      }
      'get' { }
      default { return }
    }
  } catch {
    Send-Error 'failed' $_.Exception.Message
  }
  Emit-State $true
}

$stdin = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), $utf8)
$pending = $stdin.ReadLineAsync()
$pollEvery = 300
$parentEvery = 2000
$sincePoll = $pollEvery
$sinceParent = 0

Emit-State $true

while ($true) {
  while ($pending.IsCompleted) {
    if ($pending.IsFaulted) { exit 0 }
    $line = $pending.Result
    if ($null -eq $line) { exit 0 }   # stdin closed: the parent is gone
    Handle-Command $line
    $sincePoll = 0
    $pending = $stdin.ReadLineAsync()
  }
  if ($sincePoll -ge $pollEvery) {
    Emit-State $false
    $sincePoll = 0
  }
  if ($sinceParent -ge $parentEvery) {
    if (-not (Test-ParentAlive)) { exit 0 }
    $sinceParent = 0
  }
  Start-Sleep -Milliseconds 50
  $sincePoll += 50
  $sinceParent += 50
}
