# Vortex media helper. Reads the Windows media sessions (Spotify, YouTube Music, browsers, ...) through
# GlobalSystemMediaTransportControlsSessionManager and controls them. Started by src/main/media.js.
#
# stdout, one JSON object per line:
#   {type:'media', sessions:[...], current}   at start and whenever something changed (position alone: max 1/s)
#   {type:'art', id, dataUrl}                 album art (PNG/JPEG data URL, max 300 KB), once per track
#   {type:'result', cmd, id, ok, seq}         answer to a command
#   {type:'error', where}                     a poll or command failed (no details)
# stdin, one JSON command per line:
#   {cmd:'play'|'pause'|'toggle'|'next'|'prev', id, seq?}   {cmd:'seek', id, position, seq?}
#
# Exits by itself when the parent process (-Parent) is gone or stdin closes. -MaxSeconds is for manual tests.
# This file must stay ASCII: PowerShell 5.1 reads a BOM-less file as ANSI.
param([int]$Parent = 0, [int]$IntervalMs = 500, [int]$MaxSeconds = 0)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false

Add-Type -AssemblyName System.Runtime.WindowsRuntime
$MgrType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
$PropsType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType = WindowsRuntime]
$StreamType = [Windows.Storage.Streams.IRandomAccessStreamWithContentType, Windows.Storage.Streams, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.IInputStream, Windows.Storage.Streams, ContentType = WindowsRuntime]

$asTaskOp = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and
  $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1
$toNetStream = [System.IO.WindowsRuntimeStreamExtensions].GetMethod('AsStreamForRead', [Type[]]@([Windows.Storage.Streams.IInputStream]))

function Wait-Op($op, [Type]$resultType, [int]$ms = 3000) {
  $task = $asTaskOp.MakeGenericMethod($resultType).Invoke($null, @($op))
  if (-not $task.Wait($ms)) { throw 'timeout' }
  return $task.Result
}

function Write-Line($obj) {
  [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress -Depth 5))
  [Console]::Out.Flush()
}

function Str($s, [int]$max = 300) {
  if ($null -eq $s) { return '' }
  $t = "$s"
  if ($t.Length -gt $max) { return $t.Substring(0, $max) }
  return $t
}

$drawingOk = $false
try { Add-Type -AssemblyName System.Drawing; $drawingOk = $true } catch { }

$ArtLimit = 300 * 1024

function Get-ArtDataUrl($thumb) {
  if ($null -eq $thumb) { return '' }
  $stream = Wait-Op ($thumb.OpenReadAsync()) $StreamType 3000
  if ($null -eq $stream) { return '' }
  $ms = New-Object System.IO.MemoryStream
  try {
    $net = $toNetStream.Invoke($null, @($stream))
    $buf = New-Object byte[] 65536
    while ($true) {
      $n = $net.Read($buf, 0, $buf.Length)
      if ($n -le 0) { break }
      $ms.Write($buf, 0, $n)
      if ($ms.Length -gt 8MB) { return '' }
    }
    $net.Dispose()
  } finally { try { ([System.IDisposable]$stream).Dispose() } catch { } }
  $bytes = $ms.ToArray()
  if ($bytes.Length -lt 8) { return '' }
  $mime = ''
  if ($bytes[0] -eq 0x89 -and $bytes[1] -eq 0x50 -and $bytes[2] -eq 0x4E -and $bytes[3] -eq 0x47) { $mime = 'image/png' }
  elseif ($bytes[0] -eq 0xFF -and $bytes[1] -eq 0xD8) { $mime = 'image/jpeg' }
  if ($mime) {
    $url = "data:$mime;base64," + [Convert]::ToBase64String($bytes)
    if ($url.Length -le $ArtLimit) { return $url }
  }
  if (-not $drawingOk) { return '' }
  # Too big or another format: scale into 300x300 and store as JPEG.
  $src = $null; $dst = $null; $g = $null
  try {
    $ms.Position = 0
    $src = [System.Drawing.Image]::FromStream($ms)
    $scale = [Math]::Min(1.0, [Math]::Min(300.0 / $src.Width, 300.0 / $src.Height))
    $w = [Math]::Max(1, [int]($src.Width * $scale)); $h = [Math]::Max(1, [int]($src.Height * $scale))
    $dst = New-Object System.Drawing.Bitmap $w, $h
    $g = [System.Drawing.Graphics]::FromImage($dst)
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.DrawImage($src, 0, 0, $w, $h)
    $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1
    $params = New-Object System.Drawing.Imaging.EncoderParameters 1
    $params.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality), ([int64]85)
    $out = New-Object System.IO.MemoryStream
    $dst.Save($out, $codec, $params)
    $url = 'data:image/jpeg;base64,' + [Convert]::ToBase64String($out.ToArray())
    if ($url.Length -le $ArtLimit) { return $url }
  } catch { } finally {
    if ($g) { $g.Dispose() }; if ($dst) { $dst.Dispose() }; if ($src) { $src.Dispose() }
  }
  return ''
}

function Get-StatusName($pb, [string]$id) {
  $code = [int]$pb.PlaybackStatus   # 0 Closed, 1 Opened, 2 Changing, 3 Stopped, 4 Playing, 5 Paused
  if ($code -eq 4) { return 'playing' }
  if ($code -eq 5) { return 'paused' }
  if ($code -eq 2 -and $script:lastStatus.ContainsKey($id)) { return $script:lastStatus[$id] }   # mid track change
  if ($code -eq 2) { return 'paused' }
  return 'stopped'
}

function Get-AppName([string]$aumid) {
  $t = $aumid
  if ($t -match '[\\/]') { $t = ($t -split '[\\/]')[-1] }
  if ($t -match '!') { $t = ($t -split '!')[-1] }
  if ($t -match '\.exe$') { $t = $t.Substring(0, $t.Length - 4) }
  return (Str $t 80)
}

$manager = $null
$lastStatus = @{}
$artKey = @{}       # id -> track key whose art was sent (or given up)
$artWant = @{}      # id -> @{ key; until }
$sessionRefs = @{}  # id -> session object (for commands)
$lastSig = $null
$lastTimeSig = $null
$lastEmit = [datetime]::MinValue
$pendingTimeline = $false

function Poll {
  if ($null -eq $script:manager) { $script:manager = Wait-Op ($MgrType::RequestAsync()) $MgrType 5000 }
  $mgr = $script:manager
  $currentId = $null
  try { $cur = $mgr.GetCurrentSession(); if ($cur) { $currentId = "$($cur.SourceAppUserModelId)" } } catch { }
  $list = New-Object System.Collections.ArrayList
  $refs = @{}
  $seenIds = @{}
  $sig = New-Object System.Text.StringBuilder
  $timeSig = New-Object System.Text.StringBuilder
  $nowOffset = [DateTimeOffset]::Now
  foreach ($s in @($mgr.GetSessions())) {
    try {
      $raw = "$($s.SourceAppUserModelId)"
      $id = $raw
      if ($seenIds.ContainsKey($raw)) { $seenIds[$raw]++; $id = "$raw#$($seenIds[$raw])" } else { $seenIds[$raw] = 1 }
      $refs[$id] = $s
      $props = $null
      try { $props = Wait-Op ($s.TryGetMediaPropertiesAsync()) $PropsType 2000 } catch { }
      $pb = $s.GetPlaybackInfo()
      $tl = $s.GetTimelineProperties()
      $status = Get-StatusName $pb $id
      $script:lastStatus[$id] = $status
      $c = $pb.Controls
      $title = ''; $artist = ''; $album = ''
      if ($props) { $title = Str $props.Title; $artist = Str $props.Artist; $album = Str $props.AlbumTitle }
      if (-not $artist -and $props) { $artist = Str $props.AlbumArtist }
      $duration = 0.0; $position = 0.0
      if ($tl) {
        $duration = [Math]::Max(0.0, ($tl.EndTime - $tl.StartTime).TotalSeconds)
        $position = [Math]::Max(0.0, ($tl.Position - $tl.StartTime).TotalSeconds)
        [void]$timeSig.Append("$id|$($tl.Position.Ticks)|$($tl.LastUpdatedTime.UtcTicks);")
        if ($status -eq 'playing' -and $tl.LastUpdatedTime.Year -gt 2000) {
          $age = ($nowOffset - $tl.LastUpdatedTime).TotalSeconds
          $rate = 1.0; try { if ($pb.PlaybackRate) { $rate = [double]$pb.PlaybackRate } } catch { }
          if ($age -gt 0 -and $age -lt 86400) { $position += $age * $rate }
        }
        if ($duration -gt 0 -and $position -gt $duration) { $position = $duration }
      }
      $canPlayPause = [bool]($c.IsPlayPauseToggleEnabled -or $c.IsPlayEnabled -or $c.IsPauseEnabled)
      $session = [ordered]@{
        id = (Str $id 300); app = (Get-AppName $raw)
        title = $title; artist = $artist; album = $album; status = $status
        position = [Math]::Round($position, 2); duration = [Math]::Round($duration, 2)
        canPrev = [bool]$c.IsPreviousEnabled; canNext = [bool]$c.IsNextEnabled
        canPlayPause = $canPlayPause; canSeek = [bool]($c.IsPlaybackPositionEnabled -and $duration -gt 0)
        updatedAt = [int64]$nowOffset.ToUnixTimeMilliseconds()
      }
      [void]$list.Add($session)
      [void]$sig.Append("$id|$($session.app)|$title|$artist|$album|$status|$([Math]::Round($duration))|$($session.canPrev)$($session.canNext)$canPlayPause$($session.canSeek);")

      # Album art: wanted once per track, retried for a few seconds (browsers load the artwork late).
      $key = "$title|$artist|$album"
      if ($script:artKey[$id] -ne $key -and -not ($script:artWant.ContainsKey($id) -and $script:artWant[$id].key -eq $key)) {
        $script:artWant[$id] = @{ key = $key; until = (Get-Date).AddSeconds(6) }
      }
      if ($script:artWant.ContainsKey($id) -and $props -and ($title -or $artist)) {
        $want = $script:artWant[$id]
        $url = ''
        try { $url = Get-ArtDataUrl $props.Thumbnail } catch { $url = "" }
        if ($url) {
          $script:artKey[$id] = $want.key; $script:artWant.Remove($id)
          $script:pendingArt.Add([ordered]@{ type = 'art'; id = (Str $id 300); dataUrl = $url }) | Out-Null
        } elseif ((Get-Date) -gt $want.until) {
          $script:artKey[$id] = $want.key; $script:artWant.Remove($id)
        }
      }
    } catch { }
  }
  # forget sessions that are gone
  foreach ($k in @($script:lastStatus.Keys)) { if (-not $refs.ContainsKey($k)) { $script:lastStatus.Remove($k) } }
  foreach ($k in @($script:artKey.Keys)) { if (-not $refs.ContainsKey($k)) { $script:artKey.Remove($k) } }
  foreach ($k in @($script:artWant.Keys)) { if (-not $refs.ContainsKey($k)) { $script:artWant.Remove($k) } }
  $script:sessionRefs = $refs
  [void]$sig.Append("current=$currentId")

  $s1 = $sig.ToString(); $s2 = $timeSig.ToString()
  $now = Get-Date
  $emit = $false
  if ($s1 -ne $script:lastSig) { $emit = $true }
  elseif ($s2 -ne $script:lastTimeSig -or $script:pendingTimeline) {
    if (($now - $script:lastEmit).TotalMilliseconds -ge 1000) { $emit = $true } else { $script:pendingTimeline = $true }
  }
  if ($emit) {
    $script:lastSig = $s1; $script:lastTimeSig = $s2; $script:lastEmit = $now; $script:pendingTimeline = $false
    $payload = [ordered]@{ type = 'media'; sessions = $list.ToArray(); current = $currentId }
    if ($list.Count -eq 0) { $payload.sessions = @() }
    Write-Line $payload
  }
  foreach ($a in $script:pendingArt) { Write-Line $a }
  $script:pendingArt.Clear()
}

function Invoke-Command-Line([string]$line) {
  $cmd = $null
  try { $cmd = $line | ConvertFrom-Json } catch { return }
  if ($null -eq $cmd -or -not $cmd.cmd) { return }
  $name = "$($cmd.cmd)"; $id = "$($cmd.id)"
  $ok = $false
  try {
    $s = $script:sessionRefs[$id]
    if ($null -ne $s) {
      $op = $null
      switch ($name) {
        'play'   { $op = $s.TryPlayAsync() }
        'pause'  { $op = $s.TryPauseAsync() }
        'toggle' { $op = $s.TryTogglePlayPauseAsync() }
        'next'   { $op = $s.TrySkipNextAsync() }
        'prev'   { $op = $s.TrySkipPreviousAsync() }
        'seek'   {
          $pos = [double]$cmd.position
          if ($pos -ge 0 -and $pos -lt 1e6) {
            $start = $s.GetTimelineProperties().StartTime
            $op = $s.TryChangePlaybackPositionAsync([int64]($start.Ticks + $pos * 10000000))
          }
        }
      }
      if ($null -ne $op) { $ok = [bool](Wait-Op $op ([bool]) 3000) }
    }
  } catch { Write-Line ([ordered]@{ type = 'error'; where = 'command' }) }
  $res = [ordered]@{ type = 'result'; cmd = $name; id = $id; ok = $ok }
  if ($null -ne $cmd.seq) { $res.seq = $cmd.seq }
  Write-Line $res
}

$pendingArt = New-Object System.Collections.ArrayList
$stdin = New-Object System.IO.StreamReader ([Console]::OpenStandardInput()), (New-Object System.Text.UTF8Encoding $false)
$readTask = $stdin.ReadLineAsync()
$started = Get-Date
$lastParentCheck = Get-Date
$nextPoll = Get-Date
$errors = 0

while ($true) {
  $now = Get-Date
  if ($MaxSeconds -gt 0 -and ($now - $started).TotalSeconds -ge $MaxSeconds) { exit 0 }
  if ($Parent -gt 0 -and ($now - $lastParentCheck).TotalMilliseconds -ge 2000) {
    $lastParentCheck = $now
    $alive = $true
    try { $p = [System.Diagnostics.Process]::GetProcessById($Parent); if ($p.HasExited) { $alive = $false } } catch { $alive = $false }
    if (-not $alive) { exit 0 }
  }
  if ($now -ge $nextPoll) {
    try { Poll; $errors = 0 } catch {
      $script:manager = $null
      Write-Line ([ordered]@{ type = 'error'; where = 'poll' })
      if (++$errors -ge 20) { exit 3 }
    }
    $nextPoll = (Get-Date).AddMilliseconds($IntervalMs)
  }
  $waitMs = [int][Math]::Max(10, [Math]::Min(500, ($nextPoll - (Get-Date)).TotalMilliseconds))
  $got = $false
  try { $got = $readTask.Wait($waitMs) } catch { exit 0 }
  if ($got) {
    $line = $null
    try { $line = $readTask.Result } catch { exit 0 }
    if ($null -eq $line) { exit 0 }   # stdin closed: the parent is gone
    if ($line.Length -le 4096) { Invoke-Command-Line $line }
    $readTask = $stdin.ReadLineAsync()
    $nextPoll = (Get-Date).AddMilliseconds(150)   # show the effect of a command quickly
  }
}
