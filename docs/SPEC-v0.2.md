# Vortex v0.2 — music, volume, clock, weather, all PC notifications

Batu asked for: system volume control, a Spotify connection, a YouTube Music connection, a clock,
weather, and every Windows notification on the PC shown on the island. Everything below is additive.
Keep all v0.1 behavior, APIs and tests working (docs/SPEC.md still applies).

The rules from v0.1 still hold:
- Original code only.
- No new npm dependencies and no native modules.
- CommonJS.
- Keep core modules Electron-free where possible, so plain Node can test them.

## Native access: PowerShell helpers

Windows APIs are reached through long-lived **PowerShell 5.1 helper processes**. PowerShell is a signed
system binary, so it works with Smart App Control. Main spawns each helper with
`powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File <script> -Parent <main pid>`.

Protocol and script rules:
- Each stdout line is one JSON object. Each stdin line is one JSON command.
- Helper scripts stay **ASCII-only**, because PS 5.1 reads BOM-less files as ANSI.
- Each script sets `[Console]::OutputEncoding` to UTF-8 without a BOM.
- Each helper checks every 2 s whether the parent pid is still alive and exits by itself if it is gone.

Reference for techniques proven on this PC: this is our own earlier code, written by us. Reuse the
ideas but write fresh code.
- `%LOCALAPPDATA%\TwoCode-Yama\dosyalar\bildirim\notify-watch.ps1`: WinRT from PS 5.1, the `AsTask`
  await helper, and UserNotificationListener polling. Its NotificationChanged event fails without an
  app package, so the script polls.
- `%LOCALAPPDATA%\TwoCode-Yama\dosyalar\ytmusic\ytm-api.cjs`: the YouTube Music desktop API.

Do not read anything else under TwoCode folders.

### `src/main/helper-process.js` (shared, MEDIA owns it)

`createHelper({ name, script, args, onMessage, onStatus, spawnImpl })` returns
`{ start(), stop(), send(obj), running }`.
- Parses stdout line by line as JSON and ignores lines that are not JSON.
- Restarts with backoff: 1 s, 2 s, 5 s, 10 s, then at most 30 s. After 6 fast crashes within 2 min it
  gives up and reports `status:'failed'`.
- Kills the helper on `stop()` and on app quit. No orphan processes, ever.
- Keeps the last 20 lines of stderr in a ring buffer, for diagnostics only. Never show them alongside
  message content.

Scripts live in `src/helpers/*.ps1`.

### `media.ps1` (MEDIA)

Uses GlobalSystemMediaTransportControlsSessionManager. Every 500 ms (and on change) it emits
`{type:'media', sessions:[...], current}`. It emits only when something changed; a position change
alone is emitted at most once per second. `current` is the id of the system's current session.

Each session has these fields:
- `id`: the SourceAppUserModelId.
- `app`: a friendly name (Spotify, YouTube Music, Chrome, Edge, Firefox, Opera); otherwise the exe name.
- `title`, `artist`, `album`.
- `status`: `'playing'`, `'paused'` or `'stopped'`.
- `position`, `duration`: in seconds.
- `canPrev`, `canNext`, `canPlayPause`, `canSeek`.

Album art is sent as `{type:'art', id, dataUrl}`. It is a PNG or JPEG data URL of at most 300 KB, sent
only when the track changes.

Commands:
- `{cmd:'play'|'pause'|'toggle'|'next'|'prev', id}`
- `{cmd:'seek', id, position}`

### `audio.ps1` (SYSTEM)

Controls the master volume of the default render endpoint through Core Audio COM interop. C# through
`Add-Type` is fine. If Add-Type compilation is blocked on this PC, use another approach and report
`{type:'audio-error'}`.

It emits `{type:'volume', level, muted, device}` at start and whenever the volume changes (polled every
300 ms). `level` is an integer from 0 to 100; `device` is the friendly name.

Commands:
- `{cmd:'set', level}`
- `{cmd:'mute', muted}`
- `{cmd:'step', delta}`

### `notify.ps1` (NOTIFY)

Polls UserNotificationListener every 2000 ms while idle, and every 700 ms for 10 s after a toast
appeared or left (each `GetNotificationsAsync` call costs tens of ms of CPU, so the idle rate stays low).
Commands: `{cmd:'pause'}` stops polling (main sends it on powerMonitor `lock-screen` / `suspend`) and
`{cmd:'resume'}` polls again at once (`unlock-screen` / `resume`). It emits:
- `{type:'status', access}`
- `{type:'notification', id, appId, app, title, body, time, icon}`. `icon` is a data URL or null and is
  sent once per app.
- `{type:'removed', id}`

Rules:
- Toasts that already exist at start are remembered but not emitted.
- Skip Vortex's own toasts (AUMID `com.batu.vortex`).
- Never write message text to disk or to stderr.

## Main-process modules

### `src/main/media.js` (MEDIA)

Wraps media.ps1 and picks the **featured** session:
- A playing session beats a paused one.
- Among equals: Spotify first, then YouTube Music, then the system `current` session, then the most
  recent one.

API:
- `getState()` returns `{ available, featured, sessions:[...] }`. `featured` is the session plus its
  `artDataUrl`, or null.
- `control(cmd, id?)`.

While a track is playing, the renderer extrapolates the position from `position` and `updatedAt`.

### `src/main/ytmusic.js` (MEDIA)

Talks to the local API of the YouTube Music desktop app ("Pear", th-ch) at `http://127.0.0.1:26538`.
Read the host and port from the api-server plugin settings in `%APPDATA%\YouTube Music\config.json`
when that file is readable.

Auth:
- `POST /auth/<clientId>`, where clientId is `vortex-<random hex>`, stored in config as
  `ytmusicClientId`.
- The Pear app may show a one-time "allow" dialog. The UI explains this.
- Only `connect()` may trigger that dialog (60 s wait). `search`/`play`/`like` without a token never
  ask: a read-only probe returns `not-running`/`api-disabled`, or `unauthorized` at once. An expired token
  is replaced once with the normal 4 s limit.
- Keep the token in memory. Also store it in config encrypted with `safeStorage` when that is
  available.

Features:
- `status()`.
- `search(query)`: the top 10 songs as `{videoId, title, artist, duration, thumbnail}`.
- `play(videoId)`: insert after the current song, then jump to it and play. It must also work when the
  queue is empty.
- `like()`.

Every network call has a 4 s timeout. Errors become
`{error:'not-running'|'unauthorized'|'api-disabled'|'failed'}`.

### `src/main/spotify.js` (MEDIA)

Uses the Spotify Web API with **Authorization Code + PKCE** and a **Client ID** the user provides.

Setup and callback:
- Batu creates a free app at developer.spotify.com.
- The redirect URI is `http://127.0.0.1:<hook server port>/spotify-callback`.
- The existing hook server serves this one exact GET path. It needs no token, and it accepts only a
  matching `state`.
- The browser opens via `shell.openExternal`.
- Scopes: `user-read-playback-state user-modify-playback-state user-read-currently-playing`.
- The refresh token is encrypted with `safeStorage`.

Features:
- Connected status and profile name.
- `search(query)`: top 10 tracks.
- `play(uri)`: needs Spotify Premium and an active device. Report `{error:'premium-required'|'no-device'}`
  clearly.
- `disconnect()`.

Spotify playback state and controls still come from media.ps1, which works without any account. If no
Client ID is set, the UI shows a short step-by-step guide.

### `src/main/audio.js` (SYSTEM)

Wraps audio.ps1:
- `getState()` returns `{available, level, muted, device}`.
- `set(level)`, `mute(bool)`, `step(delta)`.
- Slider writes are debounced by 40 ms.

### `src/main/weather.js` (SYSTEM)

Uses Open-Meteo, which needs no key.

Endpoints:
- Geocoding:
  `https://geocoding-api.open-meteo.com/v1/search?name=...&count=5&language=tr|en`
- Forecast:
  `https://api.open-meteo.com/v1/forecast?latitude=..&longitude=..&current=temperature_2m,apparent_temperature,weather_code,is_day,wind_speed_10m,relative_humidity_2m&daily=weather_code,temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=4`

Location:
- The `weatherCity` setting holds `{name, country, latitude, longitude}`.
- If it is unset and `weatherAutoLocation` is true (the default), look up an approximate location once
  per app start with `https://ipwho.is/`, which returns city, lat and lon.
- HTTPS only; no plain-http fallback.

Refresh and cache:
- Refresh every 15 min. A failed refresh is retried after 30 s, 1 min, 2 min and 5 min, then only on the
  15 min timer. Main calls `wake()` on powerMonitor `resume` / `unlock-screen` (skipped when the data is
  under 5 min old).
- Cache the last result in userData `weather.json`. Show it as stale when it is older than 2 h.
- Use Electron `net.fetch` in main, which uses the system certificates. Accept an injectable fetch for
  tests.

Map WMO weather codes to these icon keys: clear, partly, cloudy, fog, drizzle, rain, snow, storm.
clear and partly have day and night variants. Units are °C and km/h.

### `src/main/notifications.js` (NOTIFY)

Wraps notify.ps1:
- Keeps the last 50 notifications in memory only. They are never saved to disk.
- Dedupes by id.

Settings:
- `pcNotifications` (default true).
- `notificationContent` (default true). When false, main strips title and body before sending to the
  renderer, so only the app name is shown.
- `doNotDisturb` (default false). When true, collect notifications silently and show no peek.
- `mutedApps`: an array of appIds.

Clicking a notification opens its app when possible: `explorer.exe shell:AppsFolder\<appId>`. If that
fails, just remove the card. "Clear all" empties Vortex's list only; it does not touch the Windows
Action Center. If access is denied, report `{access:'Denied'}` so the UI can explain how to allow it
(Settings > Privacy > Notifications).

## Island UI additions (UI)

### Pill priority

Highest first:
1. Pending permission
2. Agent waiting
3. Agent working
4. Notification peek (5 s)
5. Volume OSD (1.5 s after a change)
6. Agent done flash
7. Music playing
8. Idle

### Pill states

- **Idle pill:** Lumo + **clock** (HH:mm, 24 h) + weather icon and temperature (e.g. cloud 14°) when
  available.
- **Music pill:**
  - A tiny album art with 6 px rounded corners.
  - The title, which scrolls only if it doesn't fit and stops scrolling under reduced motion.
  - Animated equalizer bars while playing; they are static when paused.
  - A single click on the art toggles play/pause. A single click elsewhere does nothing, and a
    double-click still expands.
- **Notification peek:**
  - The pill briefly grows into a notification card for 5 s, then shrinks back. The 5 s start when the
    card is actually drawn: while a higher-priority pill hides it, the peek waits (at most 60 s, then it
    is dropped; the Notifications tab still lists it). The card shows the app
    icon, app name, title and at most 2 lines of body.
  - Clicking it opens the Notifications tab.
  - Several notifications queue up and show "+N".
  - No peek while a permission card is visible or in DND.
- **Volume OSD:**
  - When the volume changes from anywhere, the pill shows a speaker icon and a thin level bar for
    1.5 s.
  - The **mouse wheel over the pill** changes the volume by +-2. This never expands the island, and
    hovering still never expands it.

### Expanded panel

The expanded panel gets a tab bar under the header with four tabs:
- **Home / Ana sayfa**
- **Music / Müzik**
- **Notifications / Bildirimler**, with an unread badge
- **Claude**: the sessions and recent history, i.e. the v0.1 content

Pending permission cards always appear at the top of whichever tab is open.

**Home** shows:
- A big clock and the full date.
- A weather card: current temperature, condition text, feels-like, high/low, and a 3-day mini
  forecast.
- A now-playing mini card.
- A volume slider.
- The latest 3 notifications.
- A Claude summary line, for example "2 sessions working".

**Music** shows:
- Large album art, title, artist and a chip for the source app.
- A progress bar that can seek when `canSeek` is true.
- Previous, play/pause and next buttons.
- A volume slider with a mute button.
- A **search box** with a source switch (YouTube Music / Spotify). Results appear as a list; clicking
  one plays it.
- The connection state of each service, with a short guide for each.

**Notifications** shows:
- A list in which each item has the app icon, app name, title, body and relative time.
- Clicking an item opens the app.
- A dismiss button per item and a "Clear all" button.
- A small menu per app to mute it.
- A DND toggle.
- Help text when access is denied.

### Settings additions

- **Weather:** auto location toggle, city search with a results list, and clear.
- **Notifications:** show PC notifications, show content, and do not disturb.
- **Music:** YouTube Music connection status and button; Spotify Client ID field, Connect/Disconnect,
  and profile name.

### Strings

All new strings go in en.json and tr.json, with natural Turkish. Weather condition names are localized
too.

## IPC additions (preload `window.vortex`)

The state object gains these fields:
- `media`: `{available, featured, sessions}`. Position updates are frequent, so send `media` in state
  at most every 500 ms.
- `volume`: `{available, level, muted, device}`.
- `weather`: `{status, updatedAt, stale, location, current, daily}`.
  - `status`: `'ok'`, `'loading'`, `'no-location'` or `'error'`.
  - `location`: `{name, country}`.
  - `current`: `{temp, feels, code, icon, isDay, wind, humidity}`.
  - `daily`: `[{date, icon, code, max, min}]`.
- `notifications`: `{available, access, failed, items, unread}`. `access` is `'unknown'` until the helper
  reports (the UI treats that as loading); `failed` is true when the helper gave up after repeated
  crashes (the UI shows the "can't read notifications" notice).
- `ytmusic`: `{status}`, where status is `'connected'`, `'not-running'`, `'unauthorized'`,
  `'api-disabled'` or `'unknown'`.
- `spotify`: `{configured, connected, user, error}`.

Album art data URLs are sent once per track on `vortex:art` as `{id, dataUrl}`, so big strings are not
resent with every state.

New invokes:
- Media and volume: `vortex.media(cmd, id?)`, `vortex.seek(id, position)`, `vortex.setVolume(level)`,
  `vortex.mute(bool)`, `vortex.stepVolume(delta)`.
- Weather: `vortex.weatherSearch(query)` (returns places), `vortex.weatherRefresh()`.
- Notifications: `vortex.notificationOpen(id)`, `vortex.notificationDismiss(id)`,
  `vortex.notificationsClear()`, `vortex.notificationsMarkRead()`.
- YouTube Music: `vortex.ytmSearch(q)`, `vortex.ytmPlay(videoId)`, `vortex.ytmConnect()`.
- Spotify: `vortex.spotifyConnect()`, `vortex.spotifyDisconnect()`, `vortex.spotifySearch(q)`,
  `vortex.spotifyPlay(uri)`.

New listener: `vortex.onArt(cb)`.

Every handler validates its arguments and accepts calls only from the island webContents.

## Config additions (defaults)

`weatherCity: null, weatherAutoLocation: true, pcNotifications: true, notificationContent: true,
doNotDisturb: false, mutedApps: [], ytmusicClientId: null, ytmusicToken: null (encrypted),
spotifyClientId: '', spotifyRefresh: null (encrypted)`.

## Smoke screenshots (extend)

Add these states, in both en and tr:
- `idle-clock`
- `music-pill`
- `notification-peek`
- `volume-osd`
- `home-tab`
- `music-tab`
- `notifications-tab`
- `settings-v2`: scrolled to the new sections.

Smoke mode uses fake data only. No real helpers are spawned when VORTEX_SMOKE is set.
