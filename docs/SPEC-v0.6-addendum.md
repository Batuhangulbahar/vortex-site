# Vortex 0.6 addendum: Classic theme, Compact size, battery, start with Windows, launcher, drop, auto-update

This addendum extends [docs/SPEC-v0.6.md](SPEC-v0.6.md) for the same 0.6.0 release. SPEC-v0.6.md
stays the source of truth for its six features (strip, timer, clipboard, notes, screenshot, phone
share) and its ground rules; this file adds sections **T, BL, P, D, U, C** and replaces the
integration order and the release counters. Where this file and SPEC-v0.6.md disagree, this file
wins (the owner's decisions below are newer).

Line numbers were checked against the working tree on 2026-11-13 (HEAD `1990014` plus the
uncommitted Phase A modules and Step 1 edits). Every step before yours moves them; always
re-locate by the **named function / id / selector**, never by the number alone.

## Owner (Batu) decisions this addendum implements (final)

| # | Decision |
|---|---|
| O1 | The theme with internal id `formal` is shown as **"Classic"** (EN "Classic", TR "Classic") and becomes the **default and main theme**. The id stays `formal` everywhere in code, CSS (`data-theme="formal"`) and config. Vivid and Calm remain options. |
| O2 | Existing users (Batu included) are moved to Classic **once** by a one-time migration flag; afterwards their own choice is respected. |
| O3 | The island **size** with internal id `classic` is relabelled EN **"Compact"** / TR **"Kompakt"**. The id stays `classic` (`data-size="classic"`, `islandSize: 'classic'`). |
| O4 | All six SPEC-v0.6 features are built as specified there. |
| O5 | New: battery indicator **only** (no CPU, no RAM), start with Windows, a quick **launcher** tab, drag-and-drop for the drawer, automatic update check from GitHub Releases, Classic theme polish. |
| O6 | **Not** wanted: pomodoro cycle, calendar reminders, CPU/RAM. |

### Terminology (read this before anything else)

Two different things are now called "Classic". In code and in this spec:

| UI name (EN / TR) | Internal id | Where it lives |
|---|---|---|
| Theme **Classic / Classic** | `formal` | `config.theme`, `data-theme="formal"`, the `/* ===== Theme: Formal ===== */` CSS block (title unchanged, test/theme.test.js keys on it) |
| Size **Compact / Kompakt** | `classic` | `config.islandSize`, `data-size="classic"`, `captureSizes()` default capture |

When SPEC-v0.6.md says "Classic" it means the **size** (476×194, now shown as "Compact"); when it
says "Formal" it means the **theme** (now shown as "Classic"). New comments written for this
addendum say "Compact size" and "Classic theme (formal)" so nobody has to guess. Smoke file names
keep their scheme: the default size has the plain name, Large adds `-large`.

## Ground rules (additions to SPEC-v0.6.md "Ground rules")

- All SPEC-v0.6.md ground rules apply (repository scope, Electron-free modules, original code only,
  strings in both locales with identical placeholders, calm visual language, CSS placement before
  the Vivid block, theme overrides **inside** the theme blocks as scoped rules, one island.js
  section per feature, shared functions touched only at the named hooks, explicit `git add`,
  smoke folders never committed). The `Vivid default` wording in SPEC-v0.6.md "Visual language" is
  superseded by O1: after Step T the default is `formal` (Classic) and every view must look right
  in Classic first, then Vivid and Calm.
- **No new dependency.** Battery uses the Chromium Battery Status API; the launcher, drop and
  update features use Electron and Node built-ins only.
- **No sleeps, no polling loops in tooling.** Long commands (`npm test`, `npx electron .
  --smoke=…`, `npm run dist`) run in the foreground with a tool timeout.
- **Never** read Claude OAuth tokens or call any Claude account usage API, never add a "Fable"
  limit, never copy TwoCode code or assets.
- **Network.** The only new outbound traffic is the update check (§U): one HTTPS `GET` to
  `api.github.com` with a generic `User-Agent: Vortex/<version>` and no identifiers, ~30 s after
  start and then every 6 h (and on resume/unlock when the last check is older than 6 h), only while
  "Check for updates automatically" is on (or on "Check now"). Downloads happen only after the user
  presses **Download**, start only at a URL under the vortex-site `releases/download/` path, and
  follow redirects only to `github.com` / `*.githubusercontent.com` over HTTPS.
- **Comment labels** for the new code: `// theme:` (T, C; already used), `// battery:`,
  `// startup:` (start with Windows), `// launcher:`, `// drop:`, `// update:`. CSS section titles:
  `/* ===== Battery ===== */`, `/* ===== Launcher ===== */`, `/* ===== Update ===== */`. Drop and
  Classic-polish rules go into existing sections (Drawer base rules, the Formal block) and never get
  a new title after the Formal mark. Never write "v0.6" in new comments.
- **Commit trailer.** The run instructions fix the trailer: the last line of every commit message
  is `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` (this replaces the Fable line quoted
  in SPEC-v0.6.md "Commits"). English subject, blank line, short bullet body, blank line, trailer.
- **Before every commit:** the full `npm test` with 0 failures; the smoke scenes of your step in EN
  **and** TR; open (Read) at least one EN and one TR PNG of what you built and check overlap,
  clipping, untranslated keys (a raw `launcher.add` on screen is a failure), wrong colours.

---

## T. Classic theme default + Compact size label (Step T, right after Step 1)

### T.1 Behaviour

- Settings › General › Theme shows three tiles in the order **Classic, Vivid, Calm**. Classic is
  the `formal` palette (black, graphite, one monochrome accent; the WebGL light stays off as today).
- A brand-new config starts on Classic. Every existing config is moved to Classic **once**
  (whatever theme it had: Vivid, Calm or Formal). After that move, any theme the user picks is
  kept forever; the migration never runs again.
- Settings › General › Island size shows **Compact** (`classic`) and **Large** (`large`). Nothing
  else about sizes changes (Compact stays the default size, 476×194; Settings stays 700×420).
- The Effects switch keeps its current behaviour: locked off in Classic, stored value untouched;
  only its hint text names the theme differently (`settings.effectsFormal`, §T.6).
- The page paints the **stored** theme from the first frame. index.html carries the default
  (`<html data-theme="formal">` and `<div id="island" … data-theme="formal">`, so there is no
  Calm-coloured frame), and main passes the stored theme in the window's query string so a Vivid or
  Calm user does not get a black first frame either (§T.3, "First frame").

### T.2 config.js

- L24-27: `THEMES = ['formal', 'vivid', 'calm']` (picker order, Classic first) and
  `DEFAULT_THEME = 'formal'`. Rewrite the comment: "theme: 'formal' (shown as Classic: pure black,
  graphite surfaces, one monochrome accent; the default), 'vivid' (deep navy with a soft coloured
  glow) or 'calm' (the soft periwinkle look)."
- `defaultConfig()` L79-83: `theme: DEFAULT_THEME` (now `'formal'`), `themeMigratedVivid: true`
  stays, and a new key right after it:

  ```js
  // theme: a brand-new config already starts on Classic (formal); an older file is moved there once
  // (see createConfig) and the flag keeps any later choice from being overridden again.
  themeMigratedClassic: true
  ```

- `CHOICES.theme` (L122) keeps `{ valid: isTheme, fallback: DEFAULT_THEME }`; the fallback is now
  `'formal'`, so a bad stored value lands on Classic.
- **Migration** (`createConfig`, replace the block at L216-226). The two flags must coexist so that
  (a) a v0.5 user ends on `formal` exactly once and (b) a later manual choice is never overridden,
  including after a downgrade to 0.5 and an upgrade again:

  ```js
  // theme: one-time move to Classic (formal). Any file written before this release (no
  // themeMigratedClassic flag) moves to Classic once, whatever it was on — Vivid (the 0.5 default),
  // Calm, or Formal. The older Vivid flag is marked done at the same time, so the 0.5 rule
  // (formal → vivid when themeMigratedVivid is missing) can never undo this move, and both flags
  // then stay true: a later choice of Vivid or Calm is never overridden.
  if (data.themeMigratedClassic !== true) {
    current.theme = 'formal';
    current.themeMigratedClassic = true;
    current.themeMigratedVivid = true;
    migrated = true;
  } else if (data.themeMigratedVivid !== true) {
    // Already moved: never touch the theme again; only write back the Vivid flag that a hand edit
    // removed. Test the FILE (`data`), not `current`: `current` is `{ ...defaultConfig(), ...data }`
    // and the defaults already hold both flags as true, so a check on `current` could never fire.
    current.themeMigratedVivid = true;
    migrated = true;
  }
  ```

  Notes:
  - There is no repair line for `themeMigratedClassic`: inside the `else` branch the file already
    has it as `true`.
  - The old `if (data.themeMigratedVivid !== true) { formal → vivid }` branch is **deleted**. It
    must not run before the Classic move (it would be pointless) nor after it (it would turn the
    freshly migrated Classic into Vivid for files without the Vivid flag).
  - A 0.5 build that later reads the migrated file sees `themeMigratedVivid: true`, so it keeps
    `formal` (0.5's own rule only moves files without that flag). The unknown key
    `themeMigratedClassic` is preserved by 0.5 (`{ ...current, ...data }`), so re-upgrading does
    not migrate a second time.
  - Brand-new configs never hit the branch (`data` is null) and are saved with both flags true.
  - Smoke and demo configs are brand-new temp configs → `formal`.
- Exports unchanged except that `THEMES`/`DEFAULT_THEME` change value.

### T.3 Renderer (island.js, index.html)

- island.js `normalizeState` settings defaults (L466-470): `theme: 'formal'` instead of `'vivid'`.
- `themeName()` (L4001-4005) keeps its logic (`calm`/`vivid` else `formal`); new comment
  "theme: 'formal' (Classic, the default), 'vivid' or 'calm'; anything else reads as 'formal'."
- index.html L2: `<html lang="en" data-theme="formal">`; L11: add `data-theme="formal"` to `#island`.
- index.html `#themeSeg` (L392-398): reorder the buttons to `formal`, `vivid`, `calm`; the comment
  becomes "Classic (formal), the default, comes first". Labels come from `theme.formal`,
  `theme.vivid`, `theme.calm` (the visible fallback text in the markup becomes `Classic`).
- index.html `#sizeSeg` (L433): fallback text `Compact` (the key `settings.sizeClassic` stays).
- The roving-tabindex/arrow-key handler for `#themeSeg` (island.js `bindEvents` ~L5050-5065) reads
  the DOM order, so nothing else changes.
- The accent row (`#accentRow`) still shows only in Vivid.
- **First frame.** main.js `createWindow()` (L2137-2140) builds the query string with
  `URLSearchParams`: the existing `demo` / `smoke` flag (kept as a bare key, so island.js's
  `/smoke/i` and `/demo/i` tests on `location.search` keep working) plus
  `theme=<ctx.config.get().theme>` (`ctx.config` is created at L2231, before `createWindow()` at
  L2252). window.js already forwards `search` to `loadFile`. At the very top of island.js, before
  anything renders: `const BOOT_THEME = new URLSearchParams(location.search).get('theme');` and, when
  it is one of `formal` / `vivid` / `calm`, set `document.documentElement.dataset.theme` and
  `document.getElementById('island').dataset.theme` to it (comment `// theme: paint the stored theme
  from the first frame; the state message confirms it`). Anything else is ignored and the
  index.html default stays. Accepted residual risk: if Chromium paints before island.js runs, one
  Classic frame can show for a Vivid/Calm user; the theme values never contain `smoke`/`demo`.
  `test/shell.test.js`: main.js contains `theme=` / `URLSearchParams` in `createWindow`, island.js
  contains `BOOT_THEME`.

### T.4 main.js smoke (the default theme changed under every scene)

Every smoke scene now renders in Classic by default. The helpers that switched to a theme and
"back to Vivid" would otherwise leave every later scene in Vivid. Changes (scene **count stays the
same**; only names and the restore target change):

| Where | Today | After T |
|---|---|---|
| `captureCalm` L2648-2652 | `setSettings({ theme: 'calm' })` … back to `'vivid'` | back to `DEFAULT_THEME` (import `DEFAULT_THEME` from `./config`) |
| `captureFormal` L2655-2659 | sets `formal`, back to `vivid` | **renamed `captureVivid`**: sets `vivid` (accent `azure`), captures, back to `DEFAULT_THEME` |
| `smokeLanguage` L2545-2546 | `captureFormal('formal-pill')` | `captureVivid('vivid-pill')`; comment "theme: the same idle pill in Vivid, so the colour theme stays covered" |
| `smokeV2` L3045-3046 | `captureFormal('formal-home')` | `captureVivid('vivid-home')` |
| `smokeV2` L3047-3053 (`VORTEX_SMOKE_EXTRA` accents) | sets `themeAccent` only | `setSettings({ theme: 'vivid', themeAccent })` per accent, then `setSettings({ theme: DEFAULT_THEME, themeAccent: 'azure' })` |
| `smokeLimitsUi` L3429-3430 | `captureFormal('formal-limits')` | `captureVivid('vivid-limits')` |
| `smokeStrip` L3812, L3815 | `strip-formal`, `strip-red-formal` | `captureVivid('strip-vivid')`, `captureVivid('strip-red-vivid')` (`strip-red`, the base capture, is now Classic: the dashed red line on black stays covered) |
| `smokeThemeChoice` L2665-2745 | clicks Calm → Formal (capture `formal-settings`) → Vivid (capture `settings-theme`) → Rose accent → Azure | clicks **Calm → Vivid** (capture `vivid-settings`, then `smokeScrollSettings('accent')` for the Rose accent row: `vivid-accent-rose`, back to Azure) → `smokeScrollSettings('theme')` (scroll back up: the accent row disappears in Classic and the layout jumps) → **Classic last** (`click('formal')`, probe the Formal assertions unchanged, capture `settings-theme` in Classic, showing the theme row). Log line: "Calm, Vivid and Classic applied through Settings; Effects locked only in Classic". |
| `smokeV2` L3057-3063 (`music-fx-static`, `music-effects-off`) | captured in the default theme (was Vivid, so the WebGL light and its static fallback were covered) | wrap both in `setSettings({ theme: 'vivid' })` … `setSettings({ theme: DEFAULT_THEME })` (restore after `effects: true`). In Classic `.fx` is `display: none`, so both captures would equal `music-tab` and cover nothing. Scene count unchanged. |
| runSmoke counter comment L3878-3887 | "the 5 Vivid-default scenes (the Formal pill, Home, Limits and Settings, and the Rose accent)" / "green and red in Formal" | "the 5 non-default theme scenes (the Vivid pill, Home, Limits and Settings, and the Rose accent)" / "green and red in Vivid" |

The probe in `smokeThemeChoice` must assert after the last click that `ctx.config.get().theme ===
'formal'` (so the run continues in the default theme) and that `#themeSeg` lists
`formal,vivid,calm` in that order (`[...querySelectorAll('[data-theme-choice]')].map(b => b.dataset.themeChoice)`).

`demo.js` (L32, L249-253) pins its own theme for the promo video; leave it unchanged (it is not part
of the smoke count). Do not touch `tools/video`.

### T.5 Tests

- `test/config.test.js` (rewrite the three theme tests at L337-387, keep the accent test):
  1. New config: `theme === 'formal'`, `themeMigratedVivid === true`, `themeMigratedClassic === true`,
     `themeAccent === 'azure'`; on disk too.
  2. A 0.5-era file `{ theme: 'vivid', themeMigratedVivid: true }` → `formal`, both flags true on disk.
  3. A pre-0.5 file `{ theme: 'formal' }` (no flags) → `formal` (not `vivid`), both flags true.
  4. `{ theme: 'calm', themeMigratedVivid: true }` → `formal` once.
  5. A file without `theme` at all (`{ sound: false, effects: false }`) → `formal`, `effects` stays false.
  6. After the move, `set({ theme: 'vivid' })` persists across `createConfig(dir)` reloads
     (twice), and so does `calm`; `set({ theme: 'formal' })` too.
  7. `{ theme: 'vivid', themeMigratedVivid: true, themeMigratedClassic: true }` stays `vivid`;
     `{ theme: 'vivid', themeMigratedClassic: true }` (Vivid flag removed by hand; give it a token
     too, as the existing tests do, so only the migration can make the file dirty) stays `vivid`
     and gains `themeMigratedVivid: true` on disk (the `else if (data.themeMigratedVivid !== true)`
     branch).
  8. A bad stored value `{ theme: 'neon', themeMigratedClassic: true }` falls back to `formal` and
     is rewritten; `set()` still refuses `'dark'`, `''`, `null`, `1`, `{}`, `'Formal'`, `'Classic'`.
  9. `THEMES` deep-equals `['formal', 'vivid', 'calm']`, `DEFAULT_THEME === 'formal'`.
- `test/theme.test.js` L280-294: the deepEqual becomes `['formal', 'vivid', 'calm']`; add
  `assert.match(html, /<html[^>]*data-theme="formal"/)` and `/id="island"[^>]*data-theme="formal"/`.
- `test/shell.test.js`: `en.json` `theme.formal === 'Classic'`, `tr.json` `theme.formal ===
  'Classic'`, `settings.sizeClassic` EN `Compact` / TR `Kompakt`.
- `npm test` keeps test/theme.test.js and test/i18n.test.js green.

### T.6 Strings

| key | EN | TR |
|---|---|---|
| `theme.formal` (changed) | Classic | Classic |
| `settings.sizeClassic` (changed) | Compact | Kompakt |
| `settings.islandSizeHint` (changed) | Compact is smaller and narrower; Large shows more at once. Settings always opens large; the new size shows when you go back | Kompakt daha küçük ve dar; Büyük bir bakışta daha çok gösterir. Ayarlar hep büyük açılır; yeni boyut geri dönünce görünür |
| `settings.effectsFormal` (changed) | The Classic theme keeps the light off | Classic tema ışığı kapalı tutar |

`theme.vivid` (Vivid / Canlı) and `theme.calm` (Calm / Sakin) are unchanged.

### T.7 Smoke scenes

No new counted scenes (renames only, §T.4). Review after the change, EN and TR: `idle`/compact
pill, `vivid-pill`, `home-tab`, `vivid-home`, `settings-theme` (Classic tile first and checked,
the theme row in view), `settings-size` (Compact / Kompakt), `strip-red` (Classic),
`strip-red-vivid`, and `music-fx-static` / `music-effects-off` (Vivid: the light and its static
fallback must differ from `music-tab`).

### T.8 README

Replace nothing that exists; add one bullet after the strip bullet:

- **Tema ve boyut**: varsayılan tema artık **Classic** (siyah zemin, grafit yüzeyler, tek renk
  vurgu; ışık efekti kapalı). Canlı ve Sakin seçenek olarak duruyor. Mevcut ayarlar bir kez
  Classic'e geçirildi; sonra seçtiğin tema korunur. Ada boyu seçenekleri **Kompakt** (eski adıyla
  Klasik) ve **Büyük**.

### T.9 Files

Edits: `src/main/config.js`, `src/main/main.js` (smoke helpers/names/comment and the
`createWindow()` query string), `src/renderer/island.js`, `src/renderer/index.html`, `src/shared/locales/en.json`, `tr.json`,
`test/config.test.js`, `test/theme.test.js`, `test/shell.test.js`, `README.md`.

---

## BL. Battery indicator and Start with Windows (Step BL, after Step 6)

### BL.1 Battery: behaviour

- The renderer reads the battery with the Battery Status API: `navigator.getBattery()` (a
  `BatteryManager` with `level` 0..1, `charging`, `chargingTime`, `dischargingTime` and the events
  `levelchange`, `chargingchange`). No main-process code, no IPC, no new permission. Guard:
  `typeof navigator.getBattery === 'function'`; a rejected promise → no battery.
- **Hidden when there is nothing to show.** Chromium reports a machine without a battery as
  `{ charging: true, level: 1, chargingTime: 0, dischargingTime: Infinity }`. That tuple hides
  everything. A laptop that is full **and** on AC reports the same tuple, so the indicator also hides
  then and reappears the moment the cable is pulled or the level drops (§BL.11 risk 1).
- **Closed island:** in the idle pill layout a small battery glyph (outline, fill proportional to the
  level, a bolt while charging) plus the percent (`84%` / `%84`), placed after `#pillFocus` and
  before `#pillPct`. Order inside the idle layout (amends SPEC-v0.6 §2.4): Lumo · clock or timer ·
  date/weather/countdown · focus ring · **battery** · limit badge · phone glyph. Shown in the idle
  mode only (like `#pillFocus`); the compact pill is 36 px tall in both sizes, so nothing changes
  between Compact and Large. The fill turns `--c-amber` at ≤ 20 % and `--c-red` at ≤ 10 % while not
  charging.
- **Width budget.** The idle pill is auto-sized to at most `PILL_MAX` = 340 px (island.js
  `sizePill`, L2113-2134). A rough budget with everything shown in TR: side padding ≈ 24, Lumo ≈ 22,
  clock ≈ 38, a countdown/sleep text ≈ 110-140, focus ring ≈ 20, battery ≈ 56 (18 glyph + 4 gap +
  ≈ 28 `%100` + 6 margin), limit badge ≈ 40, phone glyph ≈ 20, gaps ≈ 20 → ≈ 350-380 px, over the
  cap. So the battery gives way first: in `sizePill(mode)` for `mode === 'idle'`, when the battery
  is shown and `dom.pillBody.offsetWidth > PILL_MAX`, add `.is-tight` to `#pillBattery` (the percent
  text hides, the glyph stays; the spoken label still has the percent) and measure once more;
  `renderBattery()` removes `.is-tight` before each render. CSS:
  `.pill__battery.is-tight .pill__battery-text { display: none; }`. Long countdown/sleep texts keep
  their own existing ellipsis.
- **Home:** a static header chip `#chipBattery` (`hchip hchip--static`, `data-for="home"`) with the
  same glyph and percent, plus "charging" in its title/aria-label.
- **Low battery on the strip** (reuses the SPEC-v0.6 strip model): when the level **crosses**
  20 % while not charging the strip turns **amber**, when it crosses 10 % it turns **red**
  (dashed, the existing red rule). Each threshold fires **once per crossing**; it re-arms when
  charging starts or the level rises 3 points above the threshold (23 % / 13 %). A start below a
  threshold counts as a crossing (it fires once at start). Strip events from the battery go
  through `setStrip()` (so they obey the 30 s hold, the "only while collapsed" rule, focus mode
  does not mute them, and a newer event replaces them). The pill's aria-label suffix names the
  battery (`strip.batteryLow` / `strip.batteryCritical`) instead of the colour's default text.
- **Setting:** Settings › General › "Show battery" (`batteryIndicator`, default **on**) hides the
  pill glyph and the Home chip. Low-battery strip warnings stay on regardless (they are warnings,
  and on a desktop they never fire).
- No CPU, no RAM, no other system gauges (O6).

### BL.2 Battery: `src/shared/battery.js` (new, UMD like strip-events.js, exposes `window.VortexBattery`)

```js
const LOW_PCT = 20, CRITICAL_PCT = 10, REARM_PCT = 3;
// A plain reading from a BatteryManager-like object, or null when there is nothing to show.
readBattery(m) -> { pct /* 0..100 integer, Math.round(level * 100) */, charging: boolean } | null
//   null when m is not an object, level is not a finite 0..1 number, or the no-battery tuple
//   (charging === true && level >= 0.995 && chargingTime === 0 && dischargingTime === Infinity)
// Pure reducer for the threshold crossings. armed = { low: boolean, critical: boolean } (true = may fire).
batteryAlert(armed, reading) -> { armed, color: 'amber' | 'red' | null }
//   reading null → { armed: { low: true, critical: true }, color: null }
//   charging → both re-armed, color null
//   pct <= CRITICAL_PCT and armed.critical → color 'red', critical = false, low = false
//   else pct <= LOW_PCT and armed.low → color 'amber', low = false
//   pct > LOW_PCT + REARM_PCT → low = true; pct > CRITICAL_PCT + REARM_PCT → critical = true
//   (a drop straight from 25 % to 9 % fires 'red' only, once)
batteryLevelClass(reading) -> 'ok' | 'low' | 'critical'   // for the glyph colour; 'ok' while charging
module.exports / root.VortexBattery = { LOW_PCT, CRITICAL_PCT, REARM_PCT, readBattery, batteryAlert, batteryLevelClass };
```

index.html gets `<script src="../shared/battery.js"></script>` after `strip-events.js` (L814).

### BL.3 Battery: renderer (island.js, new `// ---------- battery ----------` section)

- State: `let battery = null` (the last `readBattery` result), `let batteryArmed = { low: true,
  critical: true }`, `let batteryOverride = (SMOKE || DEMO) ? null : undefined` (`undefined` = the
  real API drives the readings; anything else is a smoke/demo value).
- `initBattery()` (called once from the start-up path that calls `bindEvents()`): **returns at once
  in SMOKE or DEMO** (the real battery must never reach a smoke capture or the promo video: Batu's PC
  is a laptop, and its live percent would change the auto-sized pill width from run to run and could
  fire a start-up amber/red strip that breaks `smokeStrip`). Otherwise, if the API exists,
  `navigator.getBattery().then((m) => { const update = () => onBattery(readBattery(m)); m.addEventListener('levelchange', update); m.addEventListener('chargingchange', update); update(); }).catch(() => onBattery(null))`.
- `onBattery(reading)`: ignored while `batteryOverride !== undefined`; otherwise `battery =
  reading` and `checkBattery()`, then `render()`.
- `checkBattery()`: `const r = Battery.batteryAlert(batteryArmed, battery);` when `r.color` is set,
  `const applied = setStrip({ color: r.color, source: r.color === 'red' ? 'battery-critical' : 'battery-low' });`
  and **only when `applied`** store `batteryArmed = r.armed`; when there is no colour, store
  `r.armed` (re-arming). A crossing that happens while the island is open is therefore kept armed,
  not consumed.
- Hook: `setStrip(ev)` (L1618) returns `false` on its `if (expanded)` early return and `true` after
  it applied the event (existing callers ignore the value). Hook: the collapse path in
  `setExpanded(false)` calls `checkBattery()` after the panel closed (comment `// battery: a
  crossing that happened while the island was open shows now`), so the warning appears when the
  user closes the island instead of waiting for the next 1 % change.
- `renderBattery()` called from `renderIdlePill()` (after the focus ring, L2043-2046) and from the
  Home header path (`renderHome()` L2610): `const show = battery && state.settings.batteryIndicator !== false`;
  `dom.pillBattery.hidden = !show`, `dom.chipBattery.hidden = !show`; when shown, write
  `--bat-fill` (`pct / 100`, two decimals) on both glyphs, `dataset.level = batteryLevelClass(battery)`,
  `dataset.charging = String(battery.charging)`, text `t('battery.pct', { pct })`; the idle pill's
  spoken `extra` gains `t(battery.charging ? 'battery.charging' : 'battery.label', { pct })`.
- `stripLabel(tone)` (L1611-1613): when the shown colour is the stored strip's colour and
  `strip.source` has an entry in `STRIP_SOURCE_KEYS`, use that key as `{state}` (a pending
  permission's amber still reads `strip.amber`). The map is
  `STRIP_SOURCE_KEYS = { 'battery-low': 'strip.batteryLow', 'battery-critical': 'strip.batteryCritical', update: 'strip.update' }`
  (written out so the i18n test sees every key; the `update` entry serves §U.5, so a blue strip from
  an update is not announced as "a new message or file"). Step BL adds the map with the two battery
  entries and Step U adds the `update` entry and its strings.
- `normalizeState` settings defaults: `batteryIndicator: true`.
- Test hooks (`installTestHooks`): `setBattery(reading)` — `batteryOverride = reading` (an object
  `{ pct, charging }` or `null`), `battery = reading`, then the same `checkBattery()` path and a
  render; `setBattery(undefined)` puts back the smoke/demo baseline `null` (there is no real API to
  return to in those runs). `getBattery()` returns `{ shown: !dom.pillBattery.hidden, text, level,
  tight }`. `resetTest()` sets the override and `battery` back to `null` and re-arms.

### BL.4 Battery: DOM and CSS

index.html, inside `#pillBody` right after `#pillFocus` (L34-36):

```html
<!-- battery: glyph + percent on the idle pill; hidden without a battery -->
<span id="pillBattery" class="pill__battery" hidden>
  <svg class="bat" viewBox="0 0 20 10" aria-hidden="true"><rect class="bat__shell" x="0.75" y="0.75" width="16" height="8.5" rx="2"/><path class="bat__tip" d="M18.4 3.4v3.2"/><rect class="bat__fill" x="2.4" y="2.4" width="12.7" height="5.2" rx="1"/><path class="bat__bolt" d="M9.8 1.9 7.4 5.3h2.4l-1.2 2.8 3-3.7H9.2z"/></svg>
  <span class="pill__battery-text"></span>
</span>
```

index.html header `.hd__end`, after `#chipFocus` (L101-104): the same SVG inside
`<div id="chipBattery" class="hchip hchip--static hchip--battery" data-for="home" hidden>` with a
`<span class="hchip__text">`.

island.css, new section `/* ===== Battery ===== */` inserted before `/* ===== Theme: vivid ===== */`
after the Phone share section (CSS placement rule):

```css
/* ===== Battery ===== */
/* battery: a 20 x 10 outline; the fill scales with --bat-fill (0..1) from the left. */
.pill__battery { display: none; }
.island[data-mode="idle"] .pill__battery:not([hidden]) { display: inline-flex; align-items: center; gap: 4px; margin-left: 6px; color: var(--dim); font-size: 12px; font-weight: 600; font-variant-numeric: tabular-nums; }
.bat { width: 18px; height: 9px; flex: none; overflow: visible; }
.bat__shell, .bat__tip { fill: none; stroke: currentColor; stroke-width: 1.2; }
.bat__tip { stroke-linecap: round; }
.bat__fill { fill: currentColor; transform-origin: 2.4px 5px; transform: scaleX(var(--bat-fill, 1)); transition: transform 400ms ease; }
.bat__bolt { fill: var(--text); stroke: var(--bg); stroke-width: 0.6; display: none; }
[data-charging="true"] .bat__bolt { display: block; }
[data-level="low"] .bat__fill { fill: var(--c-amber); }
[data-level="critical"] .bat__fill { fill: var(--c-red); }
.hchip--battery { gap: 5px; font-variant-numeric: tabular-nums; }
@media (prefers-reduced-motion: reduce) { .bat__fill { transition: none; } }
.no-anim .bat__fill { transition: none; }
.pill__battery.is-tight .pill__battery-text { display: none; }
```

`--bat-fill` and the data attributes are set on `#pillBattery` / `#chipBattery` themselves (the
attribute selectors above match those nodes). Classic (formal) override, inside the Formal block
under a `/* battery: … */` comment: `.island[data-theme="formal"] .pill__battery:not([hidden]) { color: #b3b3b3; }`
(becomes `var(--g9)` in Step C).

### BL.5 Start with Windows: what exists and what is missing

**Exists today** (do not rebuild it):
- config key `launchAtLogin: false` (config.js L46), `SETTABLE.launchAtLogin = isBool` (main.js
  L1686), `applyLoginItem(on)` (main.js L1745-1757) which already passes
  `path: process.execPath, args: [path.resolve(app.getAppPath())]` when `!app.isPackaged` (Batu's
  dev-run install), the `setSettings` hook `if ('launchAtLogin' in patch) applyLoginItem(…)`
  (L1801), the start-up re-apply `if (ctx.config.get().launchAtLogin) applyLoginItem(true)` (L2255),
  and the Settings › General switch `[data-setting="launchAtLogin"]` (index.html L494-500) labelled
  "Launch at login" / "Oturum açılınca başlat".

**Missing (this step adds):**
1. The UI reads the **real** Windows state back instead of the config value.
2. The label reads "Start with Windows" / "Windows ile başlat".
3. A hint when Windows has the entry switched off (Task Manager › Startup apps / Settings › Apps ›
   Startup) or when the change failed.

### BL.6 Start with Windows: main

```js
// startup: the options that identify Vortex's Run entry. A dev run (npm start, Batu's install) is
// Electron's own exe with the project folder as its argument; the packaged app is its own exe.
function loginItemOptions() {
  return app.isPackaged ? {} : { path: process.execPath, args: [path.resolve(app.getAppPath())] };
}

// startup: the real state, read back from Windows (cached; refreshed at start, after a change and
// whenever the island opens).
function readLoginItem() {
  if (SMOKE) {
    ctx.loginItem = { supported: true, on: ctx.config.get().launchAtLogin === true, blocked: false, error: ctx.loginItemError || null };
    return ctx.loginItem;
  }
  try {
    const s = app.getLoginItemSettings(loginItemOptions());
    const on = s.openAtLogin === true;
    // executableWillLaunchAtLogin is false when the Run entry exists but Windows has it disabled.
    ctx.loginItem = { supported: true, on, blocked: on && s.executableWillLaunchAtLogin === false, error: ctx.loginItemError || null };
  } catch (err) {
    console.warn('[vortex] could not read launch-at-login:', errMessage(err));
    ctx.loginItem = { supported: false, on: false, blocked: false, error: null };
  }
  return ctx.loginItem;
}
```

- `applyLoginItem(on)` (L1745-1757). Today it begins with `if (SMOKE) return;` (L1746); that line
  becomes `if (SMOKE) { readLoginItem(); return; }` (comment `// startup: smoke never writes the
  registry, but the cached state must follow the config`), otherwise the cache stays stale in smoke
  and the §BL.11 scene 4 wait for `aria-checked="true"` times out. Outside smoke it uses
  `{ ...loginItemOptions(), openAtLogin: Boolean(on), enabled: true }` (same path/args for set and
  get, otherwise Windows compares a different path/args and reports `openAtLogin: false`; `enabled:
  true` because this call is only made for an explicit user toggle or for re-creating a missing
  entry, see `start()`), sets `ctx.loginItemError = null` on success and `'failed'` in the catch,
  then calls `readLoginItem()`. If after a set the read-back `on` differs from the requested value,
  `ctx.loginItemError = 'failed'`.
- `buildState()` adds `loginItem: ctx.loginItem || readLoginItem()`.
- `start()` (L2255) **replaces** the unconditional re-apply
  `if (ctx.config.get().launchAtLogin) applyLoginItem(true)` with:

  ```js
  // startup: read the real state first. Re-create the Run entry only when it is missing (e.g. the
  // project folder moved); never re-enable an entry the user switched off in Task Manager or
  // Settings › Apps › Startup — Electron's set would silently rewrite the StartupApproved value.
  const login = readLoginItem();
  if (ctx.config.get().launchAtLogin && login.supported && !login.on) applyLoginItem(true);
  ```

  A disabled entry still has `openAtLogin: true` (with `executableWillLaunchAtLogin: false`), so it
  is left alone and the `blocked` hint keeps showing across restarts. **No reconciliation of the
  config value**: the config stays the user's intent, the UI shows the real state.
- `vortex:expanded` handler (L1836-1843): when `ctx.expanded` becomes true, `readLoginItem()`
  (cheap registry read; covers a change made in Task Manager while Vortex runs).
- `setSettings`: unchanged hook (`applyLoginItem` now refreshes the cache itself).
- No new IPC channel: the toggle is the existing `setSettings({ launchAtLogin })`.

### BL.7 Start with Windows: renderer

- `renderSwitches()` (L4056-4068): for `sw.dataset.setting === 'launchAtLogin'` the checked state is
  `state.loginItem.on` (not `settings.launchAtLogin`); the switch is disabled when
  `state.loginItem.supported === false`.
- The generic switch click handler (`bindEvents`, the `for (const sw of
  document.querySelectorAll('.switch[data-setting]'))` loop at L5095-5099) today sends
  `changeSetting({ [key]: !state.settings[key] })`, the **config** value. For `launchAtLogin` the
  switch shows `state.loginItem.on`, and the two can differ (a failed set, a Run entry removed by
  another tool, a moved project folder): with the switch off and the config `true`, a click would
  send `false`, the switch would stay off and the user would need two clicks. Special case in that
  handler:

  ```js
  // startup: flip what the switch shows (Windows' real state), not the stored intent
  const next = key === 'launchAtLogin' ? !(state.loginItem && state.loginItem.on) : !state.settings[key];
  changeSetting({ [key]: next });
  ```

  `test/shell.test.js` checks island.js contains `key === 'launchAtLogin' ? !(state.loginItem`.
- The row's hint gets an id `#launchAtLoginHint`: `settings.launchAtLoginBlocked` with `is-warn`
  when `state.loginItem.blocked`, `settings.launchAtLoginFailed` with `is-warn` when
  `state.loginItem.error === 'failed'`, else `settings.launchAtLoginHint`.
- `normalizeState` gets `loginItem: normLoginItem(src.loginItem)` (booleans; `error` whitelisted to
  `'failed' | null`; default `{ supported: true, on: false, blocked: false, error: null }`).
- `scrollSettings('startup')` → `rowOf('[data-setting="launchAtLogin"]')` (new case).
- The "Show battery" row goes **right after** the Start with Windows row:

```html
<div class="setting">
  <div class="setting__text">
    <span class="setting__label" data-i18n="settings.battery">Show battery</span>
    <span class="setting__hint" data-i18n="settings.batteryHint"></span>
  </div>
  <button type="button" class="switch" role="switch" data-setting="batteryIndicator" data-i18n-label="settings.battery"><span class="switch__knob"></span></button>
</div>
```

### BL.8 Config keys

| key | default | validation | SETTABLE |
|---|---|---|---|
| `batteryIndicator` | `true` | boolean | `isBool` |
| `launchAtLogin` (exists) | `false` | boolean | `isBool` (exists) |

### BL.9 Strings

| key | EN | TR |
|---|---|---|
| `settings.launchAtLogin` (changed) | Start with Windows | Windows ile başlat |
| `settings.launchAtLoginHint` (changed EN) | Open Vortex when you sign in to Windows | Windows'a girdiğinde Vortex kendiliğinden açılsın |
| `settings.launchAtLoginBlocked` | Windows has it turned off. Turn Vortex on in Settings › Apps › Startup. | Windows'ta kapalı. Vortex'i Ayarlar › Uygulamalar › Başlangıç bölümünden aç. |
| `settings.launchAtLoginFailed` | Windows didn't accept the change. Try again. | Windows bu değişikliği kabul etmedi. Yeniden dene. |
| `settings.battery` | Show battery | Pili göster |
| `settings.batteryHint` | On the closed island and on Home. Low-battery warnings on the status line stay on. | Kapalı adada ve Ana sayfada. Durum çizgisindeki düşük pil uyarıları yine görünür. |
| `battery.pct` | {pct}% | %{pct} |
| `battery.label` | Battery {pct}% | Pil %{pct} |
| `battery.charging` | Battery {pct}%, charging | Pil %{pct}, şarj oluyor |
| `strip.batteryLow` | the battery is low | pil azaldı |
| `strip.batteryCritical` | the battery is very low | pil çok azaldı |

### BL.10 Tests

- `test/battery.test.js` (new): `readBattery` for a normal reading (0.84 → 84, discharging), the
  no-battery tuple → null, a full laptop on AC (same tuple) → null, `level: 0.995` charging with
  `chargingTime: 0` and `dischargingTime: Infinity` → null, NaN/negative/>1 levels → null, null
  input → null; `batteryAlert`: 25 → 20 fires amber once, 20 → 19 nothing, 19 → 10 fires red once,
  10 → 9 nothing, charging re-arms both, 20 → 24 re-arms low (23 boundary: 23 does not, 24 does),
  25 → 9 fires red only, a start at 15 fires amber once, a start at 8 fires red once, `null` reading
  re-arms; `batteryLevelClass` for 50/20/10/charging; the module requires without a DOM.
- `test/config.test.js`: `batteryIndicator` default `true`; `launchAtLogin` default still `false`.
- `test/shell.test.js`: `#pillBattery` is inside `#pillBody` after `#pillFocus` and before
  `#pillPct`; `#chipBattery` has `data-for="home"`; index.html loads `../shared/battery.js` before
  `island.js`; island.js contains `navigator.getBattery` and `batteryAlert`; island.css has the
  `/* ===== Battery ===== */` title **before** `/* ===== Theme: vivid ===== */`; main.js contains
  `getLoginItemSettings(loginItemOptions())` and `setLoginItemSettings` receives the same options
  (string check `...loginItemOptions()`); main.js `applyLoginItem` contains
  `if (SMOKE) { readLoginItem(); return; }` and `start()` contains `!login.on) applyLoginItem(true)`;
  island.js `initBattery` returns early on `SMOKE || DEMO` and `setStrip` has a `return true`;
  `settings.launchAtLogin` is "Start with Windows" in en.json.
  Bridge and invoke counts unchanged (52).

### BL.11 Smoke scenes (`smokeBattery(lang, written)`, after `smokePhone`)

Baseline `ctx.fake = smokeBaseline(lang)`, `setNow(SMOKE_NOW)`, `clearPeek`, compact.

First (not pictured): assert `__vortexTest.getBattery().shown === false` before any `setBattery`
call, so the real battery is proven not to reach the earlier captures (§BL.3, smoke/demo never
subscribe to the API).

1. `battery-pill`: `__vortexTest.setBattery({ pct: 84, charging: false })`; assert
   `getBattery().shown` and the text `84%` (EN) / `%84` (TR); capture.
2. `battery-low`: `setBattery({ pct: 18, charging: false })`; assert `getStrip() === 'amber'`, the
   pill `aria-label` contains `strip.batteryLow`'s text, glyph `data-level="low"`; capture.
   Not pictured: `setBattery({ pct: 9, … })` → `getStrip() === 'red'`; `setBattery({ pct: 9, charging: true })`
   → strip unchanged (no new event), `data-level="ok"`; `clearStrip`.
3. `battery-home` (+ `-large` via `captureSizes`): expanded Home with `setBattery({ pct: 45, charging: true })`;
   assert `#chipBattery` visible with the bolt.
4. `settings-startup`: Settings › General, `scrollSettings('startup')`; click the launchAtLogin
   switch for real, wait for `ctx.config.get().launchAtLogin === true` and for the switch's
   `aria-checked="true"` (smoke `readLoginItem` mirrors the config), capture, click again to
   restore `false`.

Not pictured: `setSettings({ batteryIndicator: false })` → `getBattery().shown === false`; restore;
`setBattery(null)` → hidden; an expanded island + `setBattery({ pct: 18, charging: false })` →
no strip while open, then collapse → `getStrip() === 'amber'` (the crossing was kept armed);
`clearStrip`.

Crowded pill (not counted): in TR, compact, with a running focus timer (`smokeBaseline` timer
fake), focus mode on, `setBattery({ pct: 100, charging: false })`, a limit badge, the phone glyph
and the longest countdown/sleep pill text the settings allow, assert
`pillBody.scrollWidth <= parseFloat(getComputedStyle(island).getPropertyValue('--pill-w'))` and
report `getBattery().tight`; with `VORTEX_SMOKE_EXTRA=1` capture it as `extra-pill-crowded` (not in
the counter). Then `setBattery(undefined)` and restore the baseline. Counter: `+ 5`.

### BL.12 README

- **Pil**: pili olan bilgisayarda kapalı adada ve Ana sayfada küçük bir pil simgesi ve yüzde görünür
  (şarj olurken şimşek). Pil şarj olmazken %20'nin altına inince durum çizgisi kehribar, %10'un
  altına inince kesikli kırmızı olur; her eşik bir kez uyarır. Masaüstü bilgisayarda (pil yoksa) ve
  dolu pil prize takılıyken görünmez. Ayarlar › Genel › Pili göster ile gizlenir. İşlemci/bellek
  göstergesi yok.
- **Windows ile başlat**: Ayarlar › Genel'deki anahtar Windows'un gerçek durumunu gösterir.
  Görev Yöneticisi'nde ya da Ayarlar › Uygulamalar › Başlangıç'ta kapatıldıysa uyarır. Proje
  klasöründen çalışan kopyada (`npm start`) Windows, Electron'u bu klasörle açar.

### BL.13 Security

Battery data never leaves the renderer and is not stored. The login item writes only Vortex's own
`HKCU\…\Run` value through Electron (no shell, no registry code of ours); the dev-run arguments are
the resolved app folder, never renderer input.

### BL.14 Risks

1. A full laptop on AC is indistinguishable from a desktop in the Battery Status API; the indicator
   hides then. Accepted (nothing useful to show).
2. If Batu later moves the project folder, the dev-run Run entry points at the old folder; the next
   start sees `openAtLogin: false` for the new path/args and re-creates the entry because the config
   says on (§BL.6 `start()`). The old value under the same name is overwritten.
3. **Respecting Windows' own switch.** Electron's `setLoginItemSettings` defaults `enabled` to
   `true` and rewrites the `StartupApproved` value, so a blind re-apply on every start would undo a
   "Disabled" chosen in Task Manager. §BL.6 therefore re-applies only when the entry is missing and
   passes `enabled: true` only on an explicit toggle (or that re-creation). If an entry is both
   missing and was once disabled, re-creating it enables it again; accepted (the user's stored
   intent is "on").

---

## P. Quick launcher tab (Step P, after BL)

### P.1 Behaviour

- A **10th tab** `launcher`: dock label "Launcher" / "Başlatıcı", header "App launcher" /
  "Uygulama başlatıcı" (`head.launcherA/B`), icon: a 2×2 grid of rounded squares. Dock order
  (final): Home, Music, Notifications, Agents, Limits, Timer, Clipboard, Notes, **Launcher**, Drawer.
- The view is a grid of tiles (icon + name, one line, ellipsis). Up to **24 entries**. Kinds: `app`
  (`.exe`, `.appref-ms`), `shortcut` (`.lnk`, `.url`), `folder`, `file` (anything else).
- **Add:** the last tile is a `+` tile (hidden at 24 entries) that opens a small `.menu` with
  "Add an app or file…" and "Add a folder…"; each opens the native `dialog.showOpenDialog`
  (multi-select). The empty state shows the same `+` button. Files **dropped on the open launcher
  tab** are added too (§P.6 / §D routing). Duplicates (same path, case-insensitive) are skipped; at
  24 entries further adds are refused with a message (no eviction — unlike the drawer).
- **Open:** click / Enter on a tile → main runs `shell.openPath(path)` (apps start, folders open in
  Explorer, files open with their default app) and the island collapses. A missing target shows a
  short message and greys the tile; nothing else happens.
- **Remove:** a small × on hover/focus (like `.dtile__x`), or Delete on a focused tile. No undo
  (re-adding is one drop).
- **Reorder:** drag a tile onto another (an in-page HTML5 drag with the private type
  `application/x-vortex-launcher`, never a file drag), or Alt+← / Alt+→ on a focused tile.
  Arrow keys without Alt move focus.
- Renderer → main always sends **entry ids**, never paths (except the dropped `File` objects that
  the preload turns into paths exactly like `drawerAdd`).
- Persisted in `userData/launcher.json`. Icons come from `app.getFileIcon(path, { size: 'large' })`
  as PNG data URLs, cached in main and in the renderer; folders use Vortex's own folder glyph (the
  shell icon for a folder path is a drive icon, the same reason as the drawer, island.js L3851).

### P.2 `src/main/launcher.js` (new, Electron-free)

```js
const FILE_NAME = 'launcher.json', MAX_ENTRIES = 24, MAX_ADD = 24, MAX_NAME = 60, STAT_TIMEOUT_MS = 4000;
const APP_EXT = ['exe', 'appref-ms'], SHORTCUT_EXT = ['lnk', 'url'];
kindOf(p, st) -> 'folder' | 'app' | 'shortcut' | 'file'      // st = { kind: 'file'|'dir' }
displayName(p, kind) -> string   // basename; for app/shortcut without the extension ('Discord.lnk' → 'Discord'); ≤ MAX_NAME with '…'
createLauncher({ dir /* userData or null */, platform = process.platform, now = Date.now, stat, statAsync, onChange })
  → { list(), getState(), get(id), add(paths) -> { added: [ids], skipped: [{ path, reason: 'invalid'|'not-found'|'duplicate'|'full'|'too-many' }] },
      remove(id) -> boolean, move(id, index) -> boolean, refreshAsync() -> Promise<boolean /* changed */>,
      checkAsync(id) -> Promise<item|null>, flush(), path }
module.exports = { createLauncher, kindOf, displayName, MAX_ENTRIES, MAX_ADD, FILE_NAME };
```

- Path validation reuses `normalizePath` from `./drawer` (absolute, ≤ 1024 chars, no NUL, no
  `\\?\`/`\\.\` device paths, no drive-relative forms, no bare roots). Existence via the injected
  `stat` (default: drawer's `statOf` semantics — file or directory, else null; copy the 10-line
  helper rather than exporting it). Items: `{ id (12 hex), path, name, kind, addedAt }`;
  `missing` is tracked in a `Set` like drawer.js and reported by `list()`/`getState()`.
- `add(paths)`: not an array → `{ added: [], skipped: [{ path: null, reason: 'invalid' }] }`;
  paths beyond `MAX_ADD` → `too-many`; each path normalised → `invalid`; stat null → `not-found`;
  an existing path (keyed case-insensitively on win32) → `duplicate` (stays where it is); when
  `items.length === MAX_ENTRIES` → `full`. New entries are **appended** (the launcher is the user's
  own order; first dropped first). Saves (debounced) when something was added.
- `move(id, index)`: `index` an integer, clamped to `0..items.length-1`; returns false for an
  unknown id or no-op.
- Persistence: `{ version: 1, items: [...] }` through json-store `readJsonObject` /
  `createDebouncedSaver({ file, getData, delayMs: 500 })` (atomic `writeJsonAtomic`); `flush()` at
  shutdown; a file that exists but does not parse is copied to `launcher.json.corrupt-<n>` (drawer
  pattern, drawer.js `backupCorrupt`) and the list starts empty; items failing `cleanItem` checks are
  dropped on load; ids re-validated `/^[0-9a-f]{6,32}$/`.
- `getState()` → `{ available: true, max: MAX_ENTRIES, items: [{ id, name, path, kind, missing }] }`.
  `path` is sent only for the tile's tooltip (as the drawer does); the renderer never sends it back.
- `dir: null` keeps everything in memory (smoke).

### P.3 Main (`// ---------- Launcher ----------` section after the drawer section)

- `start()`: `ctx.launcher = require('./launcher').createLauncher({ dir: SMOKE ? null : app.getPath('userData'), onChange: scheduleBroadcast })`
  in a try/catch like the drawer (L2231-2237); `ctx.launcherIcons = new Map()` (path → data URL,
  cleared past 64 entries). `shutdown()`: `ctx.launcher.flush()`.
- `buildState()` adds `launcher: ctx.fake && ctx.fake.launcher ? ctx.fake.launcher : launcherState()`
  (`{ available: false, max: 24, items: [] }` when the module failed).
- `vortex:expanded` (L1836-1843): when expanded, `ctx.launcher.refreshAsync().then(changed => changed && scheduleBroadcast())`.
- **Modal guard.** The native dialog takes focus; `win.on('blur')` (L2157-2159) would collapse the
  island under it. Add `ctx.modalOpen = false` to `ctx` and change the handler to
  `if (!SMOKE && ctx.expanded && !ctx.modalOpen) sendCommand('collapse');`.
- `registerIpcLauncher()` called from `registerIpc()` after `registerIpcDrawer()`; all through
  `handleIsland` (island webContents only; errors become `{ error: 'failed' }`):
  - `vortex:launcher-add (paths)` → same shape checks as `drawer-add` (array, 1..200 strings) →
    `ctx.launcher.add(paths)` → `afterChange({ added: added.length, skipped: skipped.length, full: skipped.some(s => s.reason === 'full'), duplicate: skipped.some(s => s.reason === 'duplicate') })`.
  - `vortex:launcher-pick (kind)` → `kind` must be `'file'` or `'folder'` else `INVALID`; while
    `ctx.modalOpen` → `{ error: 'busy' }`; then
    ```js
    ctx.modalOpen = true;
    try {
      const res = await dialog.showOpenDialog(ctx.win, {
        title: t('launcher.pickTitle'),
        defaultPath: kind === 'file' ? startMenuDir() : app.getPath('home'),
        properties: kind === 'folder' ? ['openDirectory', 'multiSelections', 'dontAddToRecent'] : ['openFile', 'multiSelections', 'dontAddToRecent'],
        filters: kind === 'folder' ? undefined : [
          { name: t('launcher.filterApps'), extensions: ['exe', 'lnk', 'url', 'appref-ms'] },
          { name: t('launcher.filterAll'), extensions: ['*'] }
        ]
      });
      if (res.canceled || !res.filePaths.length) return { added: 0 };
      const { added, skipped } = ctx.launcher.add(res.filePaths.slice(0, 200));
      return afterChange({ added: added.length, skipped: skipped.length, full: skipped.some(s => s.reason === 'full') });
    } finally {
      ctx.modalOpen = false;
    }
    ```
    `startMenuDir()` = `path.join(process.env.ProgramData || 'C:\\ProgramData', 'Microsoft', 'Windows', 'Start Menu', 'Programs')`
    when it exists, else `app.getPath('home')`. `dialog` joins the L11 `electron` destructure.
    In smoke the handler never opens a dialog: it returns `{ added: 0, smoke: true }`.
  - `vortex:launcher-open (id)` → `DRAWER_ID` regex; `await ctx.launcher.checkAsync(id)`; missing →
    `afterChange({ error: 'missing' })`; else `const failure = await shell.openPath(item.path)` →
    `failure ? { error: 'failed' } : { ok: true }`. (Unlike the drawer there is no
    `DRAWER_RUNNABLE` reveal: running programs is the launcher's purpose; entries only exist
    because the user picked or dropped them.)
  - `vortex:launcher-remove (id)` → regex → `afterChange({ ok: ctx.launcher.remove(id) })`, and
    delete its path from `ctx.launcherIcons`.
  - `vortex:launcher-move (id, index)` → regex, `Number.isInteger(index) && index >= 0 && index < 24`
    → `afterChange({ ok: ctx.launcher.move(id, index) })`.
  - `vortex:launcher-icon (id)` → regex; folder or missing → `{ dataUrl: null }`; else
    `app.getFileIcon(item.path, { size: 'large' })` (cached by path in `ctx.launcherIcons`, empty
    image → null) → `{ dataUrl }`. In smoke, ids from `ctx.fake.launcher.items` answer with a
    `bitmapDataUrl(32, …)` square in a per-id colour so the tiles show pictures.
- No tray entry, no shortcut.

### P.4 Preload (after the drawer block)

```js
// launcher: dropped File objects become paths here (as for the drawer); everything else is ids.
launcherAdd: (files) => {
  const paths = droppedPaths(files);
  return paths.length ? ipcRenderer.invoke('vortex:launcher-add', paths) : Promise.resolve({ added: 0, skipped: 0 });
},
launcherPick: (kind) => ipcRenderer.invoke('vortex:launcher-pick', str(kind)),
launcherOpen: (id) => ipcRenderer.invoke('vortex:launcher-open', str(id)),
launcherRemove: (id) => ipcRenderer.invoke('vortex:launcher-remove', str(id)),
launcherMove: (id, index) => ipcRenderer.invoke('vortex:launcher-move', str(id), num(index)),
launcherIcon: (id) => ipcRenderer.invoke('vortex:launcher-icon', str(id)),
```

### P.5 Renderer

- `TABS` (island.js L47) and config.js `TAB_IDS` (added in Step 4):
  `['home', 'music', 'notifications', 'claude', 'usage', 'focus', 'clipboard', 'notes', 'launcher', 'drawer']`.
  `HIDEABLE_TABS` follows (everything but `home`), so `hiddenTabs` may contain `'launcher'`.
  `HEAD_NAMES.launcher = ['head.launcherA', 'head.launcherB']`; `VIEWS.launcher = dom.viewLauncher`;
  `VIEW_ORDER` follows `TABS`.
- DOM (index.html, a new view after `#viewNotes`, before `#viewDrawer`):

  ```html
  <!-- launcher: apps, shortcuts, folders and files the user pinned; a click opens them. -->
  <div id="viewLauncher" class="view view--launcher" role="tabpanel" aria-labelledby="tabLauncher" hidden>
    <ul id="launcherGrid" class="launcher" data-i18n-label="tab.launcher"></ul>
    <div id="launcherEmpty" class="nempty launcher__empty" hidden>
      <p class="nempty__title" data-i18n="launcher.empty">Nothing here yet</p>
      <p class="nempty__hint" data-i18n="launcher.emptyHint"></p>
      <button id="launcherEmptyAdd" type="button" class="btn btn--small btn--primary" data-i18n="launcher.add">Add</button>
    </div>
    <p id="launcherStatus" class="launcher__status" role="status"></p>
    <div id="launcherMenu" class="menu launcher__menu" role="menu" hidden>
      <button type="button" class="menu__item" role="menuitem" data-launcher-pick="file"><span data-i18n="launcher.addApp">Add an app or file…</span></button>
      <button type="button" class="menu__item" role="menuitem" data-launcher-pick="folder"><span data-i18n="launcher.addFolder">Add a folder…</span></button>
    </div>
  </div>
  ```

  Dock button `tabLauncher` (`data-tab="launcher"`, `aria-controls="viewLauncher"`, label
  `tab.launcher`) between `tabNotes` and `tabDrawer`:
  `<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2.6" y="2.6" width="4.4" height="4.4" rx="1.2"/><rect x="9" y="2.6" width="4.4" height="4.4" rx="1.2"/><rect x="2.6" y="9" width="4.4" height="4.4" rx="1.2"/><rect x="9" y="9" width="4.4" height="4.4" rx="1.2"/></svg>`.
  The hide-tabs chip grid `#hideTabs` (Step 4b) gets a `launcher` chip with the same icon.
- `renderLauncher()` from `renderPanel()` when `panelView === 'launcher'`; signature
  `lang|count|items(id,name,kind,missing)|icons-ready` to skip rebuilds. Tile:
  `li.ltile[data-id]` → `button.ltile__hit[data-role="hit"][draggable=true]` (title
  `name + '\n' + path`, `aria-label` `t('launcher.open', { name })`) containing `.ltile__icon`
  (`img.ltile__img` from `launcherIcons` or, until then / for folders, the drawer's folder glyph or
  a `.ltile__ext` with the extension) and `.ltile__name`. Every `img.ltile__img` gets
  `img.draggable = false` (as `.dtile__img`, island.js L3848): in Chromium an `<img>` is draggable
  by default and an image drag carries a `Files` item, so a reorder drag started on the icon would
  otherwise reach the file-drop path (drop highlight, a `launcherAdd` call with a path-less `File`); `button.ltile__x[data-role="remove"]`
  (`launcher.remove`). Missing → `.is-missing` (dim, `launcher.missing` in the title). The `+`
  tile `li.ltile.ltile--add` → `button#launcherAdd` (`aria-haspopup="menu"`, label `launcher.add`)
  while `items.length < max`.
- `requestLauncherIcons(items)`: the drawer pattern (island.js L3880-3900) with its own
  `launcherIcons` Map, `validImage()` before use, ids no longer in state are deleted.
- Clicks: tile → `call('launcherOpen', id)` → `ok` → `setExpanded(false)`; `missing` →
  `flashLauncher('launcher.missing', { name })`; `failed` → `launcher.openFailed`. × →
  optimistic removal then `launcherRemove`. `+` → toggles `#launcherMenu` (closed by Esc, outside
  click and `closeMenu()`, sets `popoverClosedAt` like the other menus). Placement: under
  `#launcherAdd`, right-aligned to it and clamped inside `#viewLauncher`; when the space below the
  `+` tile inside the view is smaller than the menu's height + 4 px, it opens **above** the tile
  (`.is-up`). In Compact (view ≈ 126 px, two rows) the `+` tile is usually on the bottom row, so
  the flip is the normal case there. A menu item →
  `call('launcherPick', kind)` → result `added > 0` → `flashLauncher('launcher.added', { n }, { ok: true })`,
  `full` → `launcher.full` with `{ max }`, `duplicate` only → `launcher.duplicate`.
- Keyboard on `.ltile__hit`: ArrowLeft/Right/Up/Down move focus in the grid (row length read from
  the layout: count tiles with the same `offsetTop` as the first); Alt+ArrowLeft/Right →
  `launcherMove(id, i ∓ 1)` with an optimistic swap and focus kept on the moved tile
  (`captureListFocus`/`restoreListFocus`, L2705-2723); Delete → remove; Enter/Space → open.
- Reorder by mouse: `dragstart` on `.ltile__hit` sets
  `e.dataTransfer.setData('application/x-vortex-launcher', id)`, `effectAllowed = 'move'`,
  `launcherDragId = id`; `dragover` on a tile whose `dataTransfer.types` contains that type →
  `preventDefault()`, `dropEffect = 'move'`, mark the target `.is-drop-before`/`.is-drop-after` by
  pointer x vs the tile's centre; `drop` → `launcherMove(id, targetIndex)` (optimistic);
  `dragend` clears the marks. The reorder handlers act **only** on the custom type: a `dragover` /
  `drop` whose `dataTransfer.types` lacks `application/x-vortex-launcher` is left to the file
  handlers, and one that has it is never treated as a file drop. Hook in `draggingFiles(e)`
  (L3932): return `false` when `types` includes `application/x-vortex-launcher` (comment
  `// launcher: a tile reorder is never a file drop`), so the document-level file handlers
  (island.js L4937-4942) ignore it even if Chromium adds a `Files` item.
- `flashLauncher(key, params, opts)` mirrors `flashDrawer` (3.5 s), writing `#launcherStatus`
  (`.is-warn` unless `opts.ok`).
- `normalizeState` gets `launcher: normLauncher(src.launcher)` (kind whitelist, ≤ 24 items, `name`
  ≤ 60, `path` ≤ 1024, booleans).
- `__vortexTest.scrollSettings` unchanged; new hooks: `launcherMenu(open)` and
  `launcherDropping(on)` (forces the drop highlight for a capture, §D).

### P.6 Dock pixel budget for ten tabs (amends SPEC-v0.6 §8)

Compact (island.css L3435-3437, `data-size="classic"`): the centred strip has **392 px** (452 px
inner dock − 2 × (24 px gear/volume + 6 px breathing)). With today's Compact tab (min-width 30 px,
padding 7 px, gap 3 px) ten tabs leave 392 − (9 × 30 + 9 × 3) − 41 = **54 px** for the active label,
less than "Notifications" (≈ 78 px at 11.5 px/600). So Compact tightens, **Compact only**:

```css
/* inside the Nine tabs section (title kept): ten tabs in the Compact size */
.island[data-size="classic"]:not([data-tab="settings"]) .dock .tabs { gap: 2px; }
.island[data-size="classic"]:not([data-tab="settings"]) .dock .tabs__tab { min-width: 27px; padding: 0 6px; }
```

→ 9 × 27 + 9 × 2 = 261 px, active capsule 41 px → **90 px** label room; the existing guard
`max-width: 84px` (SPEC-v0.6 §8) still never triggers with the current strings ("Bildirimler"
≈ 66 px, "Başlatıcı" ≈ 55 px). Large (532 − 60 = 472 px; 9 × 32 + 9 × 4 + 43 = 367) leaves
**105 px**; no change. Hidden tabs only add room. The smoke dock check (`cut`, `overflow`,
`overlap`, `overlapLeft`, `labelCut`) runs with `EXPECTED_TABS = 10` in both languages and both
sizes (add a Large pass of the check in `smokeLauncher`).

### P.7 CSS (`/* ===== Launcher ===== */`, before the Vivid block, after the Battery section)

```css
/* ===== Launcher ===== */
.launcher { flex: 1; min-height: 0; overflow: auto; list-style: none; margin: 0; padding: 2px; display: grid; grid-template-columns: repeat(auto-fill, minmax(66px, 1fr)); gap: 6px; align-content: start; }
.ltile { position: relative; }
.ltile__hit { appearance: none; border: 0; font: inherit; width: 100%; height: 60px; border-radius: 12px; background: var(--glass); box-shadow: var(--glass-edge); color: var(--text); display: grid; grid-template-rows: 30px auto; place-items: center; gap: 3px; padding: 5px 4px 4px; cursor: pointer; }
.ltile__hit:hover { background: var(--glass-hover); }
.ltile__hit:focus-visible { outline: 2px solid var(--c-accent); outline-offset: 2px; }
.ltile__img, .ltile__icon svg { width: 28px; height: 28px; }
.ltile__name { max-width: 100%; font-size: 11px; line-height: 1.2; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; color: var(--dim); }
.ltile.is-missing .ltile__hit { opacity: 0.45; }
/* launcher: the remove button copies the .dtile__x look (island.css L3112-3132) in full, so no UA
   button background or border shows; inside the tile because .launcher scrolls (overflow clips). */
.ltile__x { position: absolute; top: 3px; right: 3px; display: grid; place-items: center; width: 18px; height: 18px; padding: 0; border: 0; border-radius: 50%; background: rgba(40, 40, 44, 0.92); box-shadow: 0 2px 6px rgba(0, 0, 0, 0.5), inset 0 0 0 1px rgba(255, 255, 255, 0.1); color: #fff; opacity: 0; cursor: pointer; transition: opacity 120ms ease, background 120ms ease; }
.ltile:hover .ltile__x, .ltile:focus-within .ltile__x { opacity: 1; }
.ltile__x:hover { background: var(--c-alert); }
.ltile__x:focus-visible { opacity: 1; outline: 2px solid rgba(255, 255, 255, 0.6); outline-offset: 1px; }
.ltile__x svg { width: 9px; height: 9px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; }
.no-anim .ltile__x { transition: none; }
.ltile.is-drop-before .ltile__hit { box-shadow: inset 2px 0 0 var(--c-accent), var(--glass-edge); }
.ltile.is-drop-after .ltile__hit { box-shadow: inset -2px 0 0 var(--c-accent), var(--glass-edge); }
.ltile--add .ltile__hit { background: transparent; box-shadow: inset 0 0 0 1px var(--line-2); color: var(--dim); }
.view--launcher.is-drop .launcher { box-shadow: inset 0 0 0 1.5px color-mix(in srgb, var(--c-accent) 55%, transparent); border-radius: 12px; }
.launcher__status { min-height: 16px; margin: 4px 2px 0; font-size: 11.5px; color: var(--dim); }
.launcher__status.is-warn { color: var(--c-amber); }
.view--launcher { position: relative; }
.launcher__menu { position: absolute; z-index: 5; }   /* placed by JS: under #launcherAdd, or above it (.is-up) when there is no room below */
.island[data-size="classic"]:not([data-tab="settings"]) .launcher { grid-template-columns: repeat(auto-fill, minmax(60px, 1fr)); gap: 5px; }
.island[data-size="classic"]:not([data-tab="settings"]) .ltile__hit { height: 54px; grid-template-rows: 26px auto; }
.island[data-size="classic"]:not([data-tab="settings"]) .ltile__img,
.island[data-size="classic"]:not([data-tab="settings"]) .ltile__icon svg { width: 24px; height: 24px; }
```

Compact view height ≈ 126 px → two rows of 54 px tiles visible, the rest scrolls inside
`.launcher`. Classic (formal) overrides go inside the Formal block (`/* launcher: … */`):
`.island[data-theme="formal"] .ltile__hit { background: #0f0f0f; box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.08); }`,
hover `#171717` (Step C turns them into tokens).

### P.8 Strings

| key | EN | TR |
|---|---|---|
| `tab.launcher` | Launcher | Başlatıcı |
| `head.launcherA` | App | Uygulama |
| `head.launcherB` | launcher | başlatıcı |
| `launcher.add` | Add | Ekle |
| `launcher.addApp` | Add an app or file… | Uygulama ya da dosya ekle… |
| `launcher.addFolder` | Add a folder… | Klasör ekle… |
| `launcher.pickTitle` | Add to the launcher | Başlatıcıya ekle |
| `launcher.filterApps` | Apps and shortcuts | Uygulamalar ve kısayollar |
| `launcher.filterAll` | All files | Tüm dosyalar |
| `launcher.empty` | Nothing here yet | Burada henüz bir şey yok |
| `launcher.emptyHint` | Add apps, shortcuts, folders or files with Add, or drop them on this tab. Drag a Start menu shortcut here to keep its settings. | Ekle ile uygulama, kısayol, klasör ya da dosya ekle veya onları bu sekmeye bırak. Ayarları korunsun diye Başlat menüsündeki kısayolu buraya sürükle. |
| `launcher.dropActive` | Let go to add them here | Buraya eklemek için bırak |
| `launcher.added` | {n} added | {n} öğe eklendi |
| `launcher.full` | The launcher holds {max} items. Remove one first. | Başlatıcı en çok {max} öğe tutar. Önce birini kaldır. |
| `launcher.duplicate` | Already in the launcher | Zaten başlatıcıda |
| `launcher.addFailed` | Couldn't add those | Bunlar eklenemedi |
| `launcher.open` | Open {name} | Aç: {name} |
| `launcher.remove` | Remove from the launcher | Başlatıcıdan kaldır |
| `launcher.moveHint` | Alt+← or Alt+→ moves it | Alt+← ya da Alt+→ ile taşı |
| `launcher.missing` | {name} can't be found | {name} bulunamadı |
| `launcher.openFailed` | Couldn't open {name} | {name} açılamadı |
| `launcher.folder` | Folder | Klasör |

### P.9 Tests

- `test/launcher.test.js` (new): `kindOf` for `.exe`, `.EXE`, `.appref-ms`, `.lnk`, `.url`, a
  directory, `.pdf`; `displayName` strips `.lnk`/`.exe` but keeps `.pdf`, clips at 60 chars;
  `add` appends in drop order, refuses relative/device/drive-relative paths (`invalid`), a missing
  path (`not-found`), the same path in another case (`duplicate`, position unchanged), the 25th
  entry (`full`), more than 24 in one call (`too-many`); `remove`; `move` to the front, the end, a
  clamped index, an unknown id; persistence round-trip (real temp dir: add, flush, new instance has
  the same ids and order); a corrupt file → `.corrupt-1` copy and an empty list; bad ids in the file
  are regenerated, bad items dropped; `refreshAsync` marks a deleted file missing and returns
  `true`, a stat timeout keeps the last state; `getState()` has no field beyond
  `id, name, path, kind, missing`; `dir: null` never writes.
- `test/config.test.js`: `hiddenTabs` accepts `['launcher']`; `TAB_IDS` has ten ids with
  `'launcher'` before `'drawer'`.
- `test/shell.test.js`: `#viewLauncher`, `#launcherGrid`, `#launcherEmpty`, `#launcherMenu`,
  `#tabLauncher[data-tab="launcher"]` exist; `TABS` in island.js ends with `'launcher', 'drawer'`;
  main.js `win.on('blur')` handler contains `!ctx.modalOpen`; main.js destructures `dialog` from
  `electron` exactly once; `#hideTabs` has a `launcher` chip; island.js `draggingFiles` mentions
  `application/x-vortex-launcher`; island.css has no `.section--perm` rule in the Launcher section. **Pinned assertions to edit:** add
  `const LAUNCHER_BRIDGE = ['launcherAdd', 'launcherPick', 'launcherOpen', 'launcherRemove', 'launcherMove', 'launcherIcon'];`
  to the bridge deepEqual; invoke count **52 → 58**; the dock `order` deepEqual becomes the ten-tab
  order `['home', 'music', 'notifications', 'claude', 'usage', 'focus', 'clipboard', 'notes', 'launcher', 'drawer']`.
  Add to the preload channel test: `launcherMove('ab12cd', '3')` invokes
  `['vortex:launcher-move', 'ab12cd', 3]`.
- `npm test` keeps theme.test.js and i18n.test.js green.

### P.10 Smoke scenes (`smokeLauncher(lang, written)`, after `smokeBattery`)

`ctx.fake = smokeBaseline(lang)` plus
`ctx.fake.launcher = { available: true, max: 24, items: [...] }` with seven entries in the scene
language (e.g. `Discord` shortcut, `Visual Studio Code` app, `Spotify` shortcut, `Projeler` /
`Projects` folder, `Ders programı.pdf` / `Timetable.pdf` file, `OBS Studio` app, one `missing: true`
entry):

1. `launcher-tab` (+ `-large` via `captureSizes`): the grid with icons (smoke `launcher-icon`
   answers with bitmaps), the `+` tile last; run the extended dock check in both sizes with
   `EXPECTED_TABS = 10`.
2. `launcher-empty`: `items: []`.
3. `launcher-menu`: `__vortexTest.launcherMenu(true)`; assert both menu items visible and the
   menu's bounding rect lies inside `#viewLauncher`'s rect (in Compact the `+` tile is on the
   bottom row, so this proves the flip-up placement); capture; close. Not pictured: the same rect
   check in Large.

Not pictured: `delete ctx.fake.launcher`; seed the memory store with `ctx.launcher.add([<two real
temp files and a temp dir>])` (three entries); click the second tile's × for real and assert **two**
entries left in `buildState().launcher.items`; `pressKey('ArrowRight', …, { altKey: true })` is **not** available
(`pressKey` sends a bare `keydown`), so assert `move` through `ctx.launcher.move(id, 0)` and the
re-rendered order instead; `launcherPick` returns `{ smoke: true }` without a dialog. `delete
ctx.fake.launcher` again at the end. Counter: `+ 4`.

### P.11 README

- **Başlatıcı**: alt şeritteki yeni Başlatıcı sekmesi sık açtığın uygulamaları, kısayolları,
  klasörleri ve dosyaları tutar (en çok 24). **Ekle** düğmesi Windows'un dosya seçicisini açar ya
  da öğeleri sekmeye sürükleyip bırakırsın; Başlat menüsündeki bir kısayolu sürüklemek ayarlarını
  korur. Tıkla → açılır, ada kapanır. × kaldırır; sürükleyerek ya da Alt+← / Alt+→ ile sıralanır.
  Liste `launcher.json` dosyasında; Vortex dosyaların kendisini kopyalamaz.

### P.12 Security

Entries enter only through the native dialog or a real drop (preload `webUtils.getPathForFile`;
a page-built `File` has no path and is skipped), main re-validates every path with drawer's
`normalizePath` and a stat, and the renderer only ever sends ids for open/remove/move/icon. The
launcher deliberately **does** run programs (`shell.openPath`) because that is its job; the drawer's
"never run programs" rule (`DRAWER_RUNNABLE`) is unchanged for the drawer. No arguments are ever
passed, so a launcher entry cannot be turned into a command line by the renderer. `launcher.json`
holds paths only.

### P.13 Risks

1. Windows' Open dialog resolves `.lnk` files to their targets, so a shortcut **picked** in the
   dialog may lose its arguments (e.g. apps started through an updater stub). A shortcut **dropped**
   on the tab keeps the `.lnk` itself. The empty-state hint says so.
2. `app.getFileIcon` on a `.lnk` may include the shortcut-arrow overlay; acceptable.

---

## D. Drawer drag-and-drop (Step D, after P)

### D.1 What already exists (verified in the code; do not rebuild)

| Need | Exists | Where |
|---|---|---|
| Drop files on the **collapsed pill** → the island opens on the Drawer and the files are added | yes | island.js `onDragOver` L3957-3974 (`setExpanded(true, { view: 'drawer' })`), `onDrop` L3976-3994 (`call('drawerAdd', files)`), document listeners L4937-4942 |
| Drop on the **open island** (any tab) → switches to the Drawer and adds | yes | `onDragOver` (`showView('drawer')`), `onDrop` |
| Drag a drawer item **out** to Explorer / other apps with its icon | yes | `buildDrawerTile` `dragstart` L3858-3864 → preload `drawerStartDrag` → main `ipcMain.on('vortex:drawer-drag')` L2115-2130 → `event.sender.startDrag({ file, icon })` with the cached shell icon or the Vortex fallback icon (L2056-2069) |
| A drag-out that comes back is not a drop | yes | `dragOutId`, `drawer-drag-done` command (L5310) |
| Visual drop target | yes | `.island.is-dragover` (island.css L3166-3175, L3242-3243, L3365-3366; Vivid L4676-4677; Formal panel + drop box) and `drawer.dropActive` text |
| Copy semantics (never move the original) | yes | `dropEffect = 'copy'` |
| Safety limits | yes | preload `droppedPaths` (≤ 200 `File`s, real paths only), main `drawer-add` (1..200 strings), drawer.js `MAX_ADD = 50` per drop, `MAX_ITEMS = 30`, `normalizePath` (no device/raw paths, ≤ 1024 chars), only references are stored |

### D.2 What is missing (this step adds exactly these)

1. **Launcher routing.** With P, a drop on the open **Launcher** tab must add to the launcher, not
   switch to the Drawer. Rule in `onDragOver`/`onDrop`: `const target = expanded && panelView === 'launcher' ? 'launcher' : 'drawer';`
   - `onDragOver`: for `launcher` do not change the view; set `dragActive`
     (`setDragActive(true)`), and toggle `dom.viewLauncher.classList.toggle('is-drop', true)` (removed
     by `setDragActive(false)`); `#launcherStatus` shows `launcher.dropActive` while active.
   - `onDrop`: for `launcher` → `call('launcherAdd', files)` with the P result messages; for
     `drawer` → today's path. Dropping on the collapsed pill always goes to the Drawer, even when
     the last tab was the launcher (owner: "dropping files onto the collapsed pill … adds them to the
     drawer").
2. **Success feedback.** Today only failures flash. `onDrop` for the drawer shows
   `drawer.addedOne` / `drawer.added` with `{ n }` (`flashDrawer(key, params, { ok: true })`,
   rendered without `is-warn`), `drawer.partial` with `{ added, skipped }` when some were skipped,
   and `drawer.evicted` (SPEC-v0.6 §9.1, added by Step 6) when older references left.
   `flashDrawer` (L3800-3808) gains the third `opts` argument and `renderDrawer` (L3820) sets
   `is-warn` only when `!drawerMessage.ok`.
3. **Eviction count from the store.** drawer.js `add()` (L237-276) returns `evicted: n` — the number
   of references that existed **before** the call and were dropped by the `MAX_ITEMS` trim (a newly
   added path that did not fit is not an eviction):

   ```js
   const before = new Set(items.map((it) => it.id));   // first line of add()
   …
   let evicted = 0;
   while (items.length > MAX_ITEMS) {
     const gone = items.pop();
     missing.delete(gone.id);
     if (before.has(gone.id)) evicted += 1;
   }
   return { added: added.filter((id) => kept.has(id)), skipped, evicted };
   ```

   main `vortex:drawer-add` returns `{ added, skipped, evicted }`. Step 6's phone `onUpload` may
   switch its "count the eviction" to this value (same behaviour, one source).
4. **Classic (formal) pill highlight.** The base rule
   `.island.is-dragover:not(.is-expanded) .pill` (L3171) glows yellow; Classic has white overrides
   only for the panel and the drop box. Add inside the Formal block (`/* drop: … */`):
   `.island[data-theme="formal"].is-dragover:not(.is-expanded) .pill { box-shadow: 0 0 0 1.5px rgba(255, 255, 255, 0.6); }`.
5. **Drag-out of a folder** uses the Vortex fallback icon today (folders never request a shell
   icon). Keep it; documented, no change.

Nothing else changes: no new IPC channel, no new limit. `MAX_ITEMS` stays 30 (SPEC-v0.6 §13.13
remains the owner question).

### D.3 Strings

| key | EN | TR |
|---|---|---|
| `drawer.addedOne` | Added to the drawer | Çekmece'ye eklendi |
| `drawer.added` | {n} items added to the drawer | {n} öğe Çekmece'ye eklendi |
| `drawer.partial` | {added} added, {skipped} skipped | {added} eklendi, {skipped} atlandı |

(`drawer.evicted` and `drawer.addFailed` already exist.)

### D.4 Tests

- `test/drawer.test.js`: `add()` returns `evicted: 0` below the cap; with 30 items, adding 3 new
  paths returns `evicted: 3`; adding 35 new paths to an empty drawer returns `evicted: 0` (the
  overflow was new); re-adding an existing path at the cap returns `evicted: 0`.
- `test/shell.test.js`: island.js `onDrop` contains `launcherAdd` and the string `'launcher'`
  routing; island.css Formal block has the `.is-dragover:not(.is-expanded) .pill` rule; bridge and
  invoke counts unchanged (**58**).

### D.5 Smoke scenes (`smokeDrop(lang, written)`, after `smokeLauncher`)

Real drags cannot be synthesised with real paths in smoke, so the visuals use the existing
`setDragActive` through a hook and the data path uses the store:

1. `drawer-dropping` (+ `-large`): expanded Drawer with `ctx.fake.drawer` from
   `smokeDrawerFiles(lang)`, `__vortexTest.dragOver(true)` (new hook: `setDragActive(true)` and, when
   the active view is the launcher, the launcher highlight; `dragOver(false)` clears); assert
   `#island.is-dragover`; capture; `dragOver(false)`.
2. `drawer-added`: `delete ctx.fake.drawer`; `ctx.drawer.add([<3 temp files>])` on the smoke
   drawer, then `__vortexTest.flashDrawer('drawer.added', { n: 3 }, { ok: true })` (new hook); assert
   `#drawerStatus` text and no `is-warn`; capture.

Not pictured: `smokeTab('launcher')` + `dragOver(true)` → `#viewLauncher.is-drop` and the view is
still `launcher` (routing); `dragOver(false)`. Counter: `+ 3`.

### D.6 README

Extend the drawer story with one bullet:

- **Sürükle-bırak**: dosyaları kapalı adanın üzerine ya da açık adaya bırakmak onları Çekmece'ye
  ekler ve Çekmece'yi açar (Başlatıcı sekmesi açıksa Başlatıcı'ya ekler); kaç dosyanın eklendiğini
  ve yer açmak için çıkan eski kayıtları söyler. Çekmece'deki bir dosyayı Gezgin'e ya da başka bir
  uygulamaya sürükleyip bırakabilirsin; dosya kopyalanmaz, yerinde kalır.

### D.7 Security

Unchanged guarantees (real `File` paths only, main re-validation, reference-only storage, `copy`
drop effect, the drag-out uses the stored path after a cheap existence check). The launcher route
uses the launcher's own limits (24 entries, 24 per call).

---

## U. Automatic update check (Step U, after D)

### U.1 Behaviour

- Source: the public repo that holds the Vortex releases,
  `https://api.github.com/repos/batuhangulbahar2011-cpu/vortex-site/releases/latest`
  (the latest non-draft, non-prerelease release). The installer asset is named
  `Vortex-Setup-X.Y.Z.exe` (package.json `nsis.artifactName`).
- **When:** about 30 s after start, then every 6 h while Vortex runs, and on `powerMonitor`
  `resume` / `unlock-screen` when the last check is older than 6 h. All three only while Settings › About › "Check for updates
  automatically" (`autoUpdateCheck`, default **on**) is on. "Check now" works regardless (at most
  once a minute). Never in smoke or demo runs.
- **Compare:** the release tag (`v0.6.1` or `0.6.1`) against `app.getVersion()` with a small semver
  compare (pre-release tags sort below the release; malformed tags are ignored).
- **When newer:** a calm notice, never a modal and never a toast: the strip turns **blue once per
  new version** (source `'update'`), Home shows a small card "Vortex 0.6.1 is available" with the
  action button and "Later", Settings › About shows the same status and buttons, and the About nav
  item carries a small dot. "Later" hides the Home card for that version only (Settings still shows
  it); a newer version shows the card again.
- **Packaged build** (`app.isPackaged`): **Download** fetches the asset over HTTPS from
  `github.com` / `*.githubusercontent.com` only (every redirect hop checked), into
  `%TEMP%\vortex-update\`, verifies the byte size equals the API's `asset.size` and, when the API
  gives `asset.digest` (`sha256:<hex>`), the SHA-256; a mismatch deletes the file. Then
  **Restart and install** starts the NSIS installer detached with `/S --force-run` (silent install,
  then Vortex starts again) and quits Vortex.
- **Unpackaged** (dev run, `npm start`, Batu's current setup): the button reads **Open the release
  page** and opens the release's `html_url` in the browser; nothing is downloaded.
- **Errors are quiet**: logged as one line with a code (never a URL with a token — there is none —
  and never response bodies), shown only as a status line in Settings; the next scheduled check
  tries again. A rate limit (`403`/`429`) waits for the next interval (or the `x-ratelimit-reset`
  time, whichever is later).

### U.2 `src/main/updater.js` (new, Electron-free, fetch injected)

```js
const RELEASES_API = 'https://api.github.com/repos/batuhangulbahar2011-cpu/vortex-site/releases/latest';
const RELEASES_PAGE_PREFIX = 'https://github.com/batuhangulbahar2011-cpu/vortex-site/releases/';
const RELEASE_DOWNLOAD_PREFIX = 'https://github.com/batuhangulbahar2011-cpu/vortex-site/releases/download/';
const FIRST_CHECK_MS = 30000, INTERVAL_MS = 6 * 60 * 60 * 1000, MANUAL_MIN_MS = 60000;
const TIMEOUT_MS = 15000;          // the API check only — NEVER used for the installer download
const STALL_MS = 30000;            // download: aborted when no byte arrives for 30 s (no total-duration limit)
const MAX_JSON_BYTES = 512 * 1024, MAX_HOPS = 5, PROGRESS_MS = 250;
const MIN_ASSET_BYTES = 1024 * 1024, MAX_ASSET_BYTES = 400 * 1024 * 1024;
const ASSET_RE = /^Vortex-Setup-(\d{1,4})\.(\d{1,4})\.(\d{1,4})\.exe$/;
const FILE_NAME = 'update.json';

parseVersion(s) -> { major, minor, patch, pre: string|null } | null   // 'v0.6.1', '0.6.1', '0.7.0-beta.1'; anything else null
compareVersions(a, b) -> -1 | 0 | 1 | null                            // null when either is malformed
isAllowedDownloadUrl(u) -> boolean   // new URL(u): protocol 'https:', no username/password, port '' (443),
                                     // hostname === 'github.com' || hostname.endsWith('.githubusercontent.com')
                                     // (used for the REDIRECT hops only; the starting URL is stricter, see parseRelease)
isReleasePageUrl(u) -> boolean       // https, hostname github.com, pathname starts with '/batuhangulbahar2011-cpu/vortex-site/releases/'
parseRelease(json) -> { version, tag, pageUrl, publishedAt, asset: { name, size, url, digest } } | null
//   null when: draft/prerelease true; tag not a version; no asset whose name matches ASSET_RE with the
//   SAME version as the tag; asset.size not an integer in [MIN_ASSET_BYTES, MAX_ASSET_BYTES];
//   browser_download_url not isAllowedDownloadUrl OR not starting with RELEASE_DOWNLOAD_PREFIX
//   (the asset must live under the vortex-site release downloads; defence in depth on top of TLS);
//   html_url not isReleasePageUrl.
//   digest: asset.digest when /^sha256:[0-9a-f]{64}$/ else null.
followRedirects(fetch, url, init) -> Promise<Response>   // redirect: 'manual'; 301/302/303/307/308 → Location
//   resolved against the current URL, checked with isAllowedDownloadUrl, at most MAX_HOPS hops, else throws 'redirect'.
//   If the runtime hides the Location (opaque status 0) it retries once with redirect: 'follow' and accepts the
//   response only when res.url passes isAllowedDownloadUrl.
createUpdater({ currentVersion, fetch, dir /* userData or null */, tmpDir, packaged, now = Date.now,
                timers = { setTimeout, clearTimeout, setInterval, clearInterval }, fs = require('node:fs'),
                isEnabled /* () => boolean */, onChange, onAvailable /* (latest) => void */, log /* (code) => void */ })
  → { start(), stop(), check({ manual }) -> Promise<state>, download() -> Promise<{ ok } | { error }>,
      installable() -> { file, version, size } | null, markBlocked(), dismiss(version), wake(), getState(), flush() }
module.exports = { createUpdater, parseVersion, compareVersions, parseRelease, isAllowedDownloadUrl, isReleasePageUrl,
                   followRedirects, RELEASES_API, RELEASE_DOWNLOAD_PREFIX, FIRST_CHECK_MS, INTERVAL_MS, STALL_MS, ASSET_RE };
```

- **Persisted** `update.json` (json-store `readJsonObject` + `writeJsonAtomic`, written after every
  check and download state change; `dir: null` → memory only):
  `{ version: 1, lastCheckAt, etag, latest /* parseRelease result or null */, notifiedVersion, dismissedVersion }`.
  A file that does not parse is ignored (rewritten on the next check); no `.corrupt` copy needed.
- **`start()`**: removes stale files in `tmpDir`: every `*.part` and every `Vortex-Setup-*.exe`
  (`ready` is not persisted in `update.json`, so after a restart there is never a download to keep;
  the user downloads again). Each `unlinkSync` is wrapped on its own and **ignores `EBUSY` /
  `EPERM` / `ENOENT`**: right after an update the relaunched Vortex starts while the NSIS installer
  that launched it may still hold its own file; it is removed on a later start. Then it arms
  `setTimeout(check, FIRST_CHECK_MS)` and `setInterval(check, INTERVAL_MS)`; each scheduled tick
  returns early when `!isEnabled()`. `stop()` clears both and aborts a running download (its
  `AbortController`). `wake()` (main calls it on `resume` / `unlock-screen`) **returns early when
  `!isEnabled()`**, and otherwise checks when `now() - lastCheckAt >= INTERVAL_MS`.
- **`check({ manual })`**: a running check is joined; a manual check within `MANUAL_MIN_MS` of the
  last one returns the current state. `phase = 'checking'`, `onChange()`. Request:

  ```js
  fetch(RELEASES_API, {
    headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28',
               'User-Agent': `Vortex/${currentVersion}`, ...(etag ? { 'If-None-Match': etag } : {}) },
    signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'follow'
  })
  ```

  `304` → keep `latest`; `200` → a `content-length` header over `MAX_JSON_BYTES` is refused at once
  (`bad-release`); otherwise the body is read through `res.body.getReader()`, counting bytes, and the
  reader is cancelled (and the request aborted) as soon as the count passes `MAX_JSON_BYTES`
  (`bad-release`) — never `res.text()`, which would buffer an unbounded body first; then a
  `TextDecoder`, `JSON.parse`, `parseRelease`; store `etag` from the response header; `404` → `latest = null`,
  error `no-release`; `403`/`429` → error `rate-limited`, next automatic check not before
  `max(now + INTERVAL_MS, x-ratelimit-reset * 1000)`; network/timeout → `offline`. Always
  `lastCheckAt = now()` on a completed request. Then `available = latest && compareVersions(latest.version, currentVersion) === 1`.
  If available and `notifiedVersion !== latest.version` → `notifiedVersion = latest.version`, save,
  `onAvailable(latest)` (once per version, across restarts). A `ready` download for another version
  is deleted. `log(code)` for every non-`ok` outcome.
- **`download()`**: only when `packaged && available && phase !== 'downloading'`, else
  `{ error: 'invalid' }`. `mkdirSync(tmpDir, { recursive: true })`; the final name is
  `latest.asset.name` **after** re-checking `ASSET_RE` (never a server-supplied header name);
  stream to `<name>.<8 random hex>.part` with `followRedirects(fetch, asset.url, { headers: { Accept: 'application/octet-stream', 'User-Agent': … }, signal })`
  where `signal` belongs to a fresh `AbortController` kept on the updater (aborted by `stop()`) and
  a **stall timer**: `STALL_MS` armed before the request and re-armed on every received chunk;
  when it fires it aborts the controller (`download`). There is **no** total-duration timeout and
  `TIMEOUT_MS` / `AbortSignal.timeout` is never used here (the 0.5.0 installer is 121.5 MB; a 15 s
  limit would fail on almost every real connection);
  a response `content-length` that differs from `asset.size` → `verify`; bytes beyond `asset.size`
  abort at once (`verify`); progress `{ received, total: asset.size }` at most every
  `PROGRESS_MS` (`onChange`); a SHA-256 is computed while streaming when `digest` is set; at the end
  size **and** digest must match, else the `.part` is unlinked and error `verify`; on success
  `renameSync(part, final)` (an existing final file is replaced) and `phase = 'ready'`,
  `ready = { version, file, size }` (memory only; not written to `update.json`). Network errors and
  stalls → `download`, `.part` unlinked; an abort by `stop()` unlinks the `.part` and sets no error.
- **`installable()`**: `ready` and the file still exists with exactly `size` bytes (`statSync`),
  else null (and `phase` falls back to `available`).
- **`markBlocked()`**: error `blocked` (Windows refused to start the installer, or killed it at
  once), phase stays `ready`. Every renderer check tests `error === 'blocked'` **before**
  `phase === 'ready'` (§U.6).
- **`getState()`** → the `state.update` block (§U.4). Never contains `asset.url`, `etag`, file paths
  or response bodies.

### U.3 Main (`// ---------- Update ----------` section)

- `start()` after `startServices()`: unless `SMOKE || DEMO`,
  ```js
  ctx.updater = createUpdater({
    currentVersion: app.getVersion(), fetch: (...a) => net.fetch(...a), dir: app.getPath('userData'),
    tmpDir: path.join(app.getPath('temp'), 'vortex-update'), packaged: app.isPackaged,
    isEnabled: () => ctx.config.get().autoUpdateCheck !== false,
    onChange: scheduleBroadcast,
    onAvailable: (latest) => signalRenderer({ type: 'update', phase: 'available', version: latest.version }),
    log: (code) => console.warn(`[vortex] update check: ${code}`)
  });
  ctx.updater.start();
  ```
  (`net.fetch` uses the Windows certificate store and proxy settings.) Smoke creates its own
  updater with `dir: null` and a fake `fetch` (§U.9). `shutdown()`: `ctx.updater.stop()`.
- `watchPower()` (L924-947): `resume` and `unlock-screen` also call `ctx.updater && ctx.updater.wake()`.
- `buildState()` adds `update: ctx.fake && ctx.fake.update ? ctx.fake.update : updateState()`
  (`updateState()` = `ctx.updater ? ctx.updater.getState() : { enabled, current: app.getVersion(), packaged: app.isPackaged, phase: 'idle', … }`).
- `registerIpcUpdate()` (via `handleIsland`):
  - `vortex:update-check` → `ctx.updater.check({ manual: true }).then(afterChange)`.
  - `vortex:update-download` → `app.isPackaged ? ctx.updater.download().then(afterChange) : INVALID`.
  - `vortex:update-install` → `installUpdate()`:
    ```js
    const INSTALL_WATCH_MS = 2000;
    // update: save everything first, run the verified installer detached (silent install, Vortex
    // starts again), and quit only once the installer is clearly still running. Smart App Control
    // can let the process start and kill it at once (exit status 0xC0E90002, seen on this PC with
    // an unsigned compiler); 'spawn' alone would then quit Vortex with nothing installed.
    function installUpdate() {
      const plan = app.isPackaged && ctx.updater ? ctx.updater.installable() : null;
      if (!plan) return INVALID;
      flushStores(); // the installer may close Vortex.exe before shutdown() runs
      return new Promise((resolve) => {
        let child = null, watch = null, settled = false;
        const blocked = (why) => {
          if (settled) return;
          settled = true;
          clearTimeout(watch);
          ctx.updater.markBlocked();
          console.warn('[vortex] update install blocked:', why);
          resolve(afterChange({ error: 'blocked' }));
        };
        try {
          child = spawn(plan.file, ['/S', '--force-run'], { detached: true, stdio: 'ignore' });
        } catch (err) {
          return blocked(errMessage(err));
        }
        child.once('error', (err) => blocked(errMessage(err)));
        child.once('exit', (code, signal) => {
          if (settled) return;
          if (code === 0) { settled = true; clearTimeout(watch); resolve({ ok: true }); ctx.quitting = true; app.quit(); return; }
          blocked(`exit ${code === null ? signal : code}`);
        });
        child.once('spawn', () => {
          watch = setTimeout(() => {
            if (settled) return;
            settled = true;
            child.unref();
            resolve({ ok: true });
            ctx.quitting = true;
            app.quit();
          }, INSTALL_WATCH_MS);
        });
      });
    }
    ```
    (`const { spawn } = require('node:child_process')` at the top of the section.) Notes:
    - `flushStores()` is **extracted from `shutdown()`** (L2287-2306): the `try` block's flushes
      (usage, history, alertSaver, summary tick + flush) plus every store added in 0.6 that has a
      debounced saver (notes, clipboard, launcher, the timer state, the updater), each guarded on
      its own. `shutdown()` calls `flushStores()` in place of its current block, so both paths save
      the same things. Anything changed during the 2 s watch window may be lost if the installer
      closes Vortex inside it; accepted (the button is disabled while `installing`).
    - An exit with a non-zero code or a signal inside the window (Smart App Control, SmartScreen
      refusal, a failed one-click install) → `blocked`, Vortex keeps running and the UI offers
      "Show the file" (§U.6). An exit with code 0 inside the window means the installer finished
      quickly; Vortex quits so the new version (started by `--force-run`) takes over.
    - `installUpdate()` sets `ctx.updateInstalling = true` and calls `scheduleBroadcast()` right
      after `flushStores()`; `blocked()` sets it back to `false` before `afterChange`. `updateState()`
      adds `installing: Boolean(ctx.updateInstalling)` to the updater's state, so
      `#btnUpdateAction` / `#homeUpdateAction` are disabled while the installer is watched.
  - `vortex:update-open (target)` → `target === 'file'` → `shell.showItemInFolder(plan.file)` when
    `installable()` exists; otherwise (`'page'`, default) `shell.openExternal(latest.pageUrl)` only
    when `isReleasePageUrl(latest.pageUrl)`, else `INVALID`.
  - `vortex:update-dismiss (version)` → must equal `getState().latest.version` →
    `ctx.updater.dismiss(version)`; `afterChange({ ok: true })`.
- `SETTABLE.autoUpdateCheck = isBool`; `setSettings` with `autoUpdateCheck: true` and a last check
  older than `INTERVAL_MS` triggers `ctx.updater.check({ manual: false })`.
- Fallback dictionary: nothing (no toasts).

### U.4 State block

```js
state.update = {
  enabled: boolean,             // autoUpdateCheck
  current: '0.6.0',             // app.getVersion()
  packaged: boolean,            // false → the action is "Open the release page"
  phase: 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'error',
  lastCheckAt: number | null,
  latest: { version, pageUrl, publishedAt } | null,
  available: boolean,           // latest is newer than current
  dismissed: boolean,           // latest.version === dismissedVersion (hides the Home card only)
  progress: { received, total } | null,
  installing: boolean,          // installUpdate() is watching the installer (§U.3)
  error: 'offline' | 'rate-limited' | 'no-release' | 'bad-release' | 'download' | 'verify' | 'blocked' | null
}
```

### U.5 Strip

`src/shared/strip-events.js` `stripEventFor` gains
`case 'update': return signal.phase === 'available' ? { color: 'blue', source: 'update' } : null;`
and its header comment lists it. `test/strip-events.test.js`: `update/available` → blue,
`update/other` → null.

The pill's spoken label for this strip: island.js `STRIP_SOURCE_KEYS` (added in §BL.3) gains
`update: 'strip.update'`, so screen readers hear "a Vortex update is available" instead of
`strip.blue`'s "a new message or file". Strings in §U.10.

### U.6 Renderer

- **Settings › About** (new group, last in the nav): `snav__item[data-group="about"]` (an "i in a
  circle" line icon) with a `.snav__dot` shown while `update.available`; `section.sgroup[data-group="about"]`
  with heading `#setAbout` (`settings.about`) and one card:

  ```html
  <div class="setting setting--column setting--update">
    <div class="setting__text">
      <span id="aboutVersion" class="setting__label"></span>                 <!-- update.version {version} -->
      <span id="aboutDev" class="setting__hint" data-i18n="update.devCopy" hidden></span>
      <span id="updateStatus" class="setting__hint" role="status"></span>    <!-- §U.6 status text -->
      <span id="updateBar" class="update__bar" hidden><i></i></span>
    </div>
    <div class="setting__actions">
      <button id="btnUpdateCheck" type="button" class="btn btn--small" data-i18n="update.checkNow">Check now</button>
      <button id="btnUpdateAction" type="button" class="btn btn--small btn--primary" hidden></button>
      <button id="btnUpdateNotes" type="button" class="link-btn" data-i18n="update.whatsNew" hidden>What's new</button>
    </div>
  </div>
  <div class="setting">
    <div class="setting__text">
      <span class="setting__label" data-i18n="settings.updateCheck">Check for updates automatically</span>
      <span class="setting__hint" data-i18n="settings.updateCheckHint"></span>
    </div>
    <button type="button" class="switch" role="switch" data-setting="autoUpdateCheck" data-i18n-label="settings.updateCheck"><span class="switch__knob"></span></button>
  </div>
  ```

- `renderUpdate()` (from `renderSettings()` and `renderHome()`):
  - `#aboutVersion` = `t('update.version', { version: current })`; `#aboutDev` visible when `!packaged`.
  - Status, in this order (first match wins): `error === 'blocked'` → `update.errorBlocked`
    (`is-warn`; checked **before** the phase because `markBlocked()` leaves `phase === 'ready'`);
    then by phase: `checking` → `update.checking`; `available` → `update.available` (`{ version }`) +
    `update.availableSub` (`{ current }`); `downloading` → `update.downloading` (`{ pct }`) and the
    bar (`width = received / total`); `ready` → `update.ready` + `update.installHint` +
    `update.unsignedHint`; `error` → `update.errorRate` / `update.errorDownload` /
    `update.errorVerify` (with `is-warn`) or, for
    `offline`/`no-release`/`bad-release`, the quiet `update.error`; otherwise `lastCheckAt` →
    `update.upToDate` (`{ time: hhmm }`, a date when not today) or `update.never`.
  - `#btnUpdateAction`: hidden unless `available`; label and click, checked **in this order**
    (first match wins):
    1. `!packaged` → `update.openPage` → `call('updateOpenPage', 'page')`;
    2. `error === 'blocked'` → `update.showFile` → `call('updateOpenPage', 'file')` (and
       `#btnUpdateNotes` reads `update.openPage`) — before the `ready` branch, because a blocked
       install keeps `phase === 'ready'` and would otherwise offer "Restart and install" again;
    3. `phase === 'ready'` → `update.install` → `call('updateInstall')` (disabled while
       `installing`);
    4. otherwise → `update.download` → `call('updateDownload')` (disabled while `downloading`).
    The Home card's `#homeUpdateAction` uses the same function.
  - `#btnUpdateNotes` visible when `latest` → `call('updateOpenPage', 'page')`.
  - `#btnUpdateCheck` disabled while `checking`.
- **Home card**: in `.home__side` before `#homeNow` (index.html L167):
  `<div id="homeUpdate" class="mini card update-card" hidden>` with `.update-card__text`
  (`update.available` + version), the same action button (`#homeUpdateAction`, `btn btn--small`)
  and a "Later" `link-btn` (`#homeUpdateLater` → `call('updateDismiss', latest.version)`). Shown
  when `available && !dismissed`.
- `onSignal` `type: 'update'`: nothing beyond the strip (via `stripEventFor`); no sound, no flash.
- `normalizeState` gets `update: normUpdate(src.update)` (phase/error whitelists, `installing`
  boolean, finite numbers,
  version strings ≤ 32 chars matching `/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/`, `pageUrl` kept only
  when it starts with `https://github.com/`).
- `scrollSettings('about')` → `$('setAbout')` (new case).
- Settings defaults in `normalizeState`: `autoUpdateCheck: true`.

### U.7 Preload

```js
// update: check, download, install, open the release page / the downloaded file, hide the Home card
updateCheckNow: () => ipcRenderer.invoke('vortex:update-check'),
updateDownload: () => ipcRenderer.invoke('vortex:update-download'),
updateInstall: () => ipcRenderer.invoke('vortex:update-install'),
updateOpenPage: (target) => ipcRenderer.invoke('vortex:update-open', target === 'file' ? 'file' : 'page'),
updateDismiss: (version) => ipcRenderer.invoke('vortex:update-dismiss', str(version)),
```

### U.8 CSS (`/* ===== Update ===== */`, before the Vivid block, after the Launcher section)

```css
/* ===== Update ===== */
.update__bar { display: block; height: 3px; margin-top: 6px; border-radius: 2px; background: var(--ring-track); overflow: hidden; }
.update__bar i { display: block; height: 100%; width: var(--update-pct, 0%); background: var(--c-accent); border-radius: inherit; transition: width 200ms linear; }
.setting--update .setting__actions { gap: 6px; flex-wrap: wrap; }
.snav__dot { width: 6px; height: 6px; border-radius: 3px; background: var(--c-sky); margin-left: auto; }
.update-card { display: flex; align-items: center; gap: 8px; padding: 8px 10px; }
.update-card__text { flex: 1; min-width: 0; font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.no-anim .update__bar i { transition: none; }
```

Classic override (inside the Formal block, `/* update: … */`): `.island[data-theme="formal"] .snav__dot { background: var(--c-working); }`.

### U.9 Config keys

| key | default | validation | SETTABLE |
|---|---|---|---|
| `autoUpdateCheck` | `true` | boolean | `isBool` |

### U.10 Strings

| key | EN | TR |
|---|---|---|
| `settings.about` | About | Hakkında |
| `update.version` | Vortex {version} | Vortex {version} |
| `update.devCopy` | Development copy (runs from the project folder) | Geliştirme kopyası (proje klasöründen çalışıyor) |
| `settings.updateCheck` | Check for updates automatically | Güncellemeleri kendiliğinden denetle |
| `settings.updateCheckHint` | Asks GitHub about 30 s after start and every 6 hours. Nothing is downloaded until you ask. | Açılıştan yaklaşık 30 sn sonra ve 6 saatte bir GitHub'a sorar. Sen istemeden hiçbir şey indirilmez. |
| `update.checkNow` | Check now | Şimdi denetle |
| `update.checking` | Checking… | Denetleniyor… |
| `update.upToDate` | Up to date · checked at {time} | Güncel · {time} saatinde denetlendi |
| `update.never` | Not checked yet | Henüz denetlenmedi |
| `update.available` | Vortex {version} is available | Vortex {version} çıktı |
| `update.availableSub` | You have {current} | Sendeki sürüm {current} |
| `update.download` | Download | İndir |
| `update.downloading` | Downloading… {pct}% | İndiriliyor… %{pct} |
| `update.ready` | Ready to install | Kurulmaya hazır |
| `update.install` | Restart and install | Yeniden başlat ve kur |
| `update.installHint` | Vortex closes, installs the new version and opens again. | Vortex kapanır, yeni sürümü kurar ve yeniden açılır. |
| `update.unsignedHint` | The installer isn't signed yet, so Windows may warn about it or block it. | Kurulum dosyası henüz imzalı değil; Windows uyarabilir ya da engelleyebilir. |
| `update.openPage` | Open the release page | Sürüm sayfasını aç |
| `update.whatsNew` | What's new | Neler yeni |
| `update.later` | Later | Sonra |
| `update.showFile` | Show the file | Dosyayı göster |
| `update.error` | Couldn't check for updates. Vortex will try again later. | Güncellemeler denetlenemedi. Vortex daha sonra yeniden dener. |
| `update.errorRate` | GitHub asked Vortex to wait. It will try again later. | GitHub, Vortex'ten beklemesini istedi. Daha sonra yeniden dener. |
| `update.errorDownload` | The download failed. Try again. | İndirme başarısız oldu. Yeniden dene. |
| `update.errorVerify` | The download didn't match the release, so it was deleted. | İndirilen dosya sürümle eşleşmedi, bu yüzden silindi. |
| `update.errorBlocked` | Windows blocked the installer. Open the release page to install it by hand. | Windows kurulum dosyasını engelledi. Elle kurmak için sürüm sayfasını aç. |
| `strip.update` | a Vortex update is available | Vortex güncellemesi var |

### U.11 Tests

- `test/updater.test.js` (new, no network; fake `fetch`, fake timers, temp dirs):
  - `parseVersion`/`compareVersions`: `v0.6.1 > 0.6.0`, `0.10.0 > 0.9.9`, `0.7.0-beta.1 < 0.7.0`,
    equal → 0, malformed (`'latest'`, `'1.2'`, `''`, `null`) → null and never "available".
  - `isAllowedDownloadUrl`: `https://github.com/…` and `https://objects.githubusercontent.com/…` /
    `https://release-assets.githubusercontent.com/…` true; `http://github.com`, `https://github.com.evil.com`,
    `https://evil.com/githubusercontent.com`, `https://user:pw@github.com/x`, `https://github.com:8443/x`,
    `file:///C:/x` false. `isReleasePageUrl` accepts only the vortex-site releases path.
  - `parseRelease`: a `browser_download_url` on `objects.githubusercontent.com` or on another
    repo's `github.com/…/releases/download/` path → null (only `RELEASE_DOWNLOAD_PREFIX` passes);
    a realistic fixture → the asset with matching name/version; draft or
    prerelease → null; tag/asset version mismatch → null; a non-matching asset name (`Vortex.exe`,
    `Vortex-Setup-0.6.1.exe.blockmap`) ignored; size 0 or 1 GB → null; `digest` kept only for
    `sha256:<64 hex>`.
  - `check()`: 200 newer → `available`, `onAvailable` once; a second check (304 with the stored
    `If-None-Match`) → still available, `onAvailable` **not** called again; a new instance on the
    same dir does not call it again either (persisted `notifiedVersion`); same version → not
    available; 404 → `no-release`; 403 → `rate-limited` and the next automatic check is skipped
    until the reset time; a thrown fetch → `offline`; a body over 512 KB → `bad-release`, both with
    a too-large `content-length` (no body read) and with a streamed body without that header (the
    fake reader is cancelled after just over 512 KB, not drained); manual checks within 60 s reuse
    the state; `isEnabled() === false` skips scheduled ticks **and `wake()`** (fetch never called)
    but not manual checks; `start()` arms 30 s then 6 h (fake timers); `wake()` checks only after
    6 h.
  - `download()`: refused when `packaged: false`; a stream of exactly `size` bytes with a matching
    digest → `ready`, the final file exists, no `.part` left; one byte short / one byte long →
    `verify`, nothing left; wrong digest → `verify`; a redirect to `objects.githubusercontent.com`
    is followed, a redirect to `https://example.com/` throws (`download`) before any body is read;
    six redirects → `download`; `installable()` returns null after the file is deleted or resized;
    a body that stops sending (fake timers past `STALL_MS` with no chunk) → `download`, `.part`
    removed; a slow body that keeps sending a chunk every 20 s for longer than `TIMEOUT_MS` in
    total still completes (no total-duration limit); `stop()` during a download aborts it and
    leaves no `.part`.
  - `getState()` never contains `url`, `etag`, `file`, `digest`.
  - `start()` removes stale `.part` files and every `Vortex-Setup-*.exe` from `tmpDir`; an injected
    `fs.unlinkSync` that throws `EBUSY` / `EPERM` for one file does not throw out of `start()`, the
    other files are still removed and the timers are still armed.
- `test/strip-events.test.js`: the update cases (§U.5).
- `test/config.test.js`: `autoUpdateCheck` default `true`.
- `test/shell.test.js`: `#setAbout`, `#updateStatus`, `#btnUpdateCheck`, `#btnUpdateAction`,
  `#homeUpdate`, `snav__item[data-group="about"]` exist; the release URL constant lives only in
  updater.js (main.js does not contain `releases/latest`); main.js contains
  `spawn(plan.file, ['/S', '--force-run']`, `INSTALL_WATCH_MS`, `child.once('exit'` and
  `flushStores()` (inside both `installUpdate` and `shutdown`) and `isReleasePageUrl(`; updater.js
  contains `STALL_MS` and `AbortSignal.timeout(` exactly once (the API check), and never calls `console.` with a `url` (string check: no
  `console.` in updater.js at all; main's `log` callback prints codes only). **Pinned assertions to
  edit:** add `const UPDATE_BRIDGE = ['updateCheckNow', 'updateDownload', 'updateInstall', 'updateOpenPage', 'updateDismiss'];`
  to the bridge deepEqual; invoke count **58 → 63**. Preload channel test: `updateOpenPage('x')`
  invokes `['vortex:update-open', 'page']`.

### U.12 Smoke scenes (`smokeUpdate(lang, written)`, after `smokeDrop`)

The real store, driven once (not pictured): `ctx.updater = createUpdater({ dir: null, packaged: false, fetch: fakeFetch, currentVersion: '0.6.0', … })`
where `fakeFetch` answers the API URL with a fixture for `v0.6.1` (asset `Vortex-Setup-0.6.1.exe`,
size 2 MB, `browser_download_url` = `RELEASE_DOWNLOAD_PREFIX + 'v0.6.1/Vortex-Setup-0.6.1.exe'`,
`html_url` on the vortex-site releases path); the strip assertion also checks the pill
`aria-label` contains `strip.update`'s text;
`await ctx.updater.check({ manual: true })`; assert `buildState().update.available === true` and
`getStrip() === 'blue'` (compact); `updateDownload` through IPC returns `{ error: 'invalid' }`
(unpackaged). Pictures use `ctx.fake.update`:

1. `update-home` (+ `-large`): expanded Home with
   `{ enabled: true, current: '0.6.0', packaged: true, phase: 'available', latest: { version: '0.6.1', … }, available: true, dismissed: false, lastCheckAt: SMOKE_NOW - 120000, progress: null, error: null }`;
   assert `#homeUpdate` visible with the Download button.
2. `settings-about`: Settings scrolled to `#setAbout` with `phase: 'downloading', progress: { received: 52_000_000, total: 121_565_657 }`;
   assert the bar is visible and the text has `%43` (TR) / `43%` (EN).
3. `settings-about-ready`: `phase: 'ready'`, assert `#btnUpdateAction` reads `update.install`'s text
   and the unsigned hint shows. Not pictured: `packaged: false` → the button reads
   `update.openPage`'s text; `{ phase: 'ready', error: 'blocked' }` (exactly what `markBlocked()`
   leaves) → the button reads `update.showFile`'s text and the status `update.errorBlocked`'s;
   `{ phase: 'ready', installing: true }` → the button is disabled; `available: false,
   lastCheckAt: SMOKE_NOW` → `update.upToDate`.

`delete ctx.fake.update` at the end; `ctx.updater.stop()`. Counter: `+ 4`.

### U.13 README

- **Güncellemeler**: Vortex açıldıktan yaklaşık 30 sn sonra ve 6 saatte bir GitHub'daki son sürümü
  denetler (Ayarlar › Hakkında'dan kapatılır; **Şimdi denetle** her zaman çalışır). Yeni sürüm
  varsa durum çizgisi bir kez mavi olur, Ana sayfada küçük bir kart çıkar; pencere açılmaz. Kurulu
  sürümde **İndir** dosyayı yalnız GitHub'dan indirir, boyutunu (ve GitHub verdiyse SHA-256
  özetini) denetler, sonra **Yeniden başlat ve kur** sessiz kurar ve Vortex'i yeniden açar. Proje
  klasöründen çalışan kopyada düğme sürüm sayfasını tarayıcıda açar. Kurulum dosyası imzasız
  olduğu için Windows SmartScreen uyarabilir, Akıllı Uygulama Denetimi açıksa engelleyebilir; o
  zaman dosyayı göster ya da sürüm sayfasından elle kur. GitHub'a kimlik bilgisi gönderilmez.

### U.14 Security

- One host for metadata (`api.github.com`); a download starts only at a URL under
  `RELEASE_DOWNLOAD_PREFIX` (the vortex-site release downloads), redirect hops only to `github.com` /
  `*.githubusercontent.com` over HTTPS, every hop validated, at most 5 hops, no credentials in
  URLs, no custom ports. The API body is size-capped while streaming.
- The installer file name comes from `ASSET_RE` (re-checked), never from `Content-Disposition`;
  the version in the name must equal the tag; size bounds 1 MB–400 MB; the exact size and, when the
  API provides it, the SHA-256 are verified before the file is kept; partial files are random
  `.part` names in a Vortex-owned temp folder and are deleted on any failure and at start.
- Installation runs only on an explicit click, only in the packaged build, only the verified file,
  with fixed arguments (`/S --force-run`), detached, through `child_process.spawn` without a shell.
- The release page is opened with `shell.openExternal` only when it matches the vortex-site
  releases path. The renderer never sees asset URLs or file paths.
- No identifiers or telemetry are sent; `User-Agent: Vortex/<version>`; the check can be turned off.
- **Integrity limit:** size + SHA-256 from the same GitHub API response protect against corrupted
  or swapped downloads in transit, **not** against a compromised GitHub account; code signing would.

### U.15 Risks

1. **Unsigned installer.** `Vortex-Setup-*.exe` is not code-signed (`forceCodeSigning: false`).
   SmartScreen warns about unsigned files that carry the Mark-of-the-Web (ours is written by Vortex,
   so usually no MOTW and no SmartScreen prompt), but **Smart App Control** (on on Batu's PC — it
   already blocked an unsigned compiler) blocks unsigned executables outright. It may refuse the
   `spawn` (an `error` event) or let the process start and kill it at once (the compiler on this PC
   ended with exit status `0xC0E90002`). `installUpdate()` handles both: it watches the child for
   `INSTALL_WATCH_MS` (2 s) and quits only when the installer is still running after that, or exited
   with code 0; any other early exit marks the update `blocked` and Vortex stays open. The UI then
   offers "Show the file" / "Open the release page" (§U.6). Signing the installer is the real fix
   (owner question).
2. **NSIS silent mode** (`/S --force-run`) relies on electron-builder's one-click installer
   behaviour (closes a running Vortex, relaunches after install). The installer may close Vortex
   during the 2 s watch window, before `shutdown()` runs; that is why `installUpdate()` calls
   `flushStores()` **before** spawning (notes, clipboard, launcher and the other debounced savers
   would otherwise lose up to 500 ms of edits). After a successful install the relaunched Vortex's
   `start()` may find the installer file still in use; its cleanup ignores `EBUSY`/`EPERM` and
   removes the file on a later start.
3. **Rate limits.** Unauthenticated GitHub API calls allow 60/hour per IP; one call per 6 h plus
   ETag `304`s (which do not count) stays far below.
4. **`net.fetch` and `redirect: 'manual'`.** If the Electron version hides `Location` on manual
   redirects, `followRedirects` falls back to `follow` and validates the final `res.url` (tested
   with both fake behaviours).
5. **Dev run.** Batu runs Vortex from the project folder; there the feature only opens the release
   page. Updating the dev copy stays `git pull` / a new folder.

---

## C. Classic theme polish (Step C, last UI step)

### C.1 Goal

Refine the `formal` block (UI "Classic") into one consistent system: **deeper near-black
surfaces**, a **1 px hairline** edge on every raised surface, **one gray scale** expressed as tokens
(no stray hex values inside the block), and the **single calm monochrome accent** (`#e6e6e6`,
unchanged so the chart/ring/test expectations stay valid). State colours stay limited to dots,
1–1.5 px lines, small badges and the strip. Then verify every view, old and new, in Classic at both
sizes.

### C.2 Tokens (replace the first rule of the Formal block, island.css L4897-4932)

```css
html[data-theme="formal"], .island[data-theme="formal"] {
  /* theme: the Classic gray scale; every Formal rule below uses these, never a raw hex */
  --g0: #000000;   /* page, panel, pill */
  --g1: #0a0a0a;   /* cards, tiles, glass (deeper than the old #0f0f0f) */
  --g2: #111111;   /* raised controls: segmented, chips, popover rows */
  --g3: #181818;   /* hover */
  --g4: #202020;   /* pressed / selected surfaces, tracks, badges */
  --g5: #2b2b2b;   /* switch off, disabled primary */
  --g6: #3a3a3a;   /* button outlines, filled alert badge */
  --g7: #575757;   /* strong outlines (agent chips) */
  --g8: #7a7a7a;   /* faint text, 4.9:1 on #000 */
  --g9: #b3b3b3;   /* dim text, 10.6:1 on #000 */
  --g10: #e6e6e6;  /* the accent */
  --g11: #ffffff;  /* text */
  --hairline: inset 0 0 0 1px rgba(255, 255, 255, 0.08);
  --hairline-strong: inset 0 0 0 1px rgba(255, 255, 255, 0.14);
  --bg: #000000;
  --bg-2: #0a0a0a;
  --bg-3: #202020;
  --raised: #111111;
  --hover: #181818;
  --hover-2: #202020;
  --line: rgba(255, 255, 255, 0.08);
  --line-2: rgba(255, 255, 255, 0.14);
  --text: #ffffff;
  --dim: #b3b3b3;
  --faint: #7a7a7a;
  --c-accent: #e6e6e6;
  --accent: #e6e6e6;
  --c-alert: #3a3a3a;
  /* unchanged from here: the monochrome hues, the state colours, the limit levels */
  … (keep --c-violet … --c-lim-3 exactly as today)
  --glass: #0a0a0a;
  --glass-hover: #181818;
  --glass-edge: inset 0 0 0 1px rgba(255, 255, 255, 0.08);
  --glass-chip: #111111;
  --glass-pop: rgba(8, 8, 8, 0.97);
  --fx-tint: #000000;
  /* the first-look names … unchanged */
}
```

The token values are literal hex (test/theme.test.js compares declaration strings). Changed
values vs today: `--bg-3` `#1f1f1f → #202020`, `--raised` `#141414 → #111111`, `--hover`
`#1c1c1c → #181818`, `--hover-2` `#262626 → #202020`, `--line-2` `0.12 → 0.14`, `--glass`
`#0f0f0f → #0a0a0a`, `--glass-hover` `#171717 → #181818`, `--glass-chip` `#1a1a1a → #111111`,
`--glass-pop` `rgba(10, 10, 10, 0.96) → rgba(8, 8, 8, 0.97)`; new `--g0`…`--g11`, `--hairline`,
`--hairline-strong`. Everything else is unchanged (state colours, tones, `--c-accent`).

### C.3 Replace raw values inside the Formal block

Every hex/rgba **surface** value in the Formal block (L4934-EOF and every `/* strip: */`,
`/* timer: */`, `/* clipboard: */`, `/* notes: */`, `/* shot: */`, `/* phone: */`, `/* battery: */`,
`/* launcher: */`, `/* drop: */`, `/* update: */` rule added by earlier steps) maps to a token:

| today | token |
|---|---|
| `#000`, `#000000` (surfaces, glyph strokes on white) | `var(--g0)` |
| `#0f0f0f` | `var(--g1)` |
| `#141414` | `var(--g2)` |
| `#171717`, `#1a1a1a`, `#1c1c1c` | `var(--g3)` |
| `#1f1f1f`, `#242424`, `#262626` | `var(--g4)` |
| `#2a2a2a` | `var(--g5)` |
| `#3a3a3a` | `var(--g6)` |
| `#4a4a4a`, `#5a5a5a` | `var(--g7)` |
| `#6a6a6a`, `#7a7a7a` | `var(--g8)` |
| `#8a8a8a`, `#b3b3b3`, `#bdbdbd` | `var(--g9)` |
| `#e6e6e6`, `#ededed`, `#f2f2f2` | `var(--g10)` |
| `#ffffff`, `#fff` (text/fills) | `var(--g11)` |
| `inset 0 0 0 1px rgba(255, 255, 255, 0.06/0.08/0.1)` | `var(--hairline)` |
| `inset 0 0 0 1px rgba(255, 255, 255, 0.12…0.22)` | `var(--hairline-strong)` |

**Exceptions that keep literal values** (tests pin them or they must not follow the scale):
the token rule itself (C.2); the tone rules (`--tone`/`--tone-2`/`--glow`, theme.test.js L164-172);
`.island[data-theme="formal"][data-fx] .panel { background: #000; … }` (theme.test.js L189);
`.island[data-theme="formal"] .uchart__bar { fill: #e6e6e6; }` (test/limits-format.test.js L274);
`.island[data-theme="formal"] .pill__strip { bottom: 4px; }` (shell.test.js L400; no colour in
it); colour-mix expressions with state colours; Lumo's palette
(`--lumo-*`, `#111111` eyes) which is an illustration, not a surface. Grep after the edit:
`awk '/Theme: Formal/,0' src/renderer/island.css | grep -nE '#[0-9a-fA-F]{3,8}\b'` must list only
these exceptions.

The strip token line is **not** an exception: island.css L4937
`.island[data-theme="formal"] { --strip-blue: var(--c-working); --strip-idle: rgba(255, 255, 255, 0.18); --strip-timer: #e6e6e6; --ring-track: rgba(255, 255, 255, 0.2); }`
becomes `--strip-timer: var(--g10)` (same colour; the `rgba(…)` values have no hex and stay). No
test pins `--strip-timer`. Likewise no QR rule may carry a hex: the phone QR box is white from its
base rule; if a Formal override is ever needed for it, it is written as `var(--g11)` (`#ffffff`).

### C.4 Refinements (inside the Formal block, `/* theme: … */` comments, scoped selectors only)

1. **Hairline everywhere raised.** Cards, tiles, `.ltile__hit`, `.dtile__hit`, `.citem`, `.note`,
   `.sgroup__card`, `.mini`, `.hero`, `.update-card`, `.phone__panel` surfaces and popovers use
   `background: var(--g1); box-shadow: var(--hairline);` (popovers: `var(--glass-pop)` +
   `var(--hairline-strong)` + the existing drop shadow). Hover → `var(--g3)`.
2. **Panel edge.** Keep the left/right/bottom inset lines; use `var(--line)`. The compact pill face
   gets `box-shadow: inset 0 -1px 0 rgba(255, 255, 255, 0.06)` only when `data-mode` is not `peek`
   (a hint of an edge on dark wallpapers; the strip stays visible above it — check `strip-red`).
3. **Dock.** Inactive tabs `var(--g8)`, hover `var(--g3)` + `var(--g11)`, active capsule
   `var(--g10)` with `var(--g0)` glyph/label (as today, now via tokens); badge `var(--g6)`.
4. **Inputs and search** (`.input`, `.search`, `.note__new`, `#clipSearch`, `#noteSearch`):
   `background: var(--g1); box-shadow: var(--hairline);` focus ring `0 0 0 1.5px var(--g9)`.
5. **Chips and segmented.** `.hchip`, `.mchip`, `.pchip`: `var(--g2)` + `var(--hairline)`; pressed /
   checked `var(--g4)` + `var(--hairline-strong)`; the checked `.pchip` keeps the accent mix rule
   from SPEC-v0.6 §3.7 replaced by `var(--g4)` + `var(--g11)` text in Classic.
6. **New 0.6 views in Classic.** Timer wheel `.wheel__cur` `var(--g11)`, prev/next `var(--g8)`,
   `.wheel__colon` `var(--g9)`; timer ring track `--ring-track` (already set); clipboard thumbs
   `box-shadow: var(--hairline)`; pinned rows `inset 2px 0 0 var(--g10)` (already specified as
   accent); notes checkboxes border `var(--g7)`, checked fill `var(--g10)` with a `var(--g0)` check;
   screenshot recording `.kbd.is-recording` outline `var(--g10)`; phone QR box stays white (scan
   contrast; no Formal override, or `var(--g11)` if one is needed — never a hex), `.phone__bar` track `var(--g4)`, fill `var(--g10)`; battery glyph `var(--g9)` (low/
   critical keep amber/red); launcher `+` tile `inset 0 0 0 1px var(--g6)` dashed look via
   `outline: 1px dashed var(--g6); outline-offset: -1px` and transparent background; update bar
   track `var(--g4)`, fill `var(--g10)`, `.snav__dot` `var(--c-working)`.
7. **Settings.** `.snav__item[aria-current="true"]` `var(--g3)` + `var(--hairline-strong)`; the
   theme tile for Classic (`.seg__swatch--formal`, base CSS L4437-4439) is unchanged (it previews
   the theme in every theme).

No new tokens outside the Formal block; no `/* =====` title after the Formal mark; every selector
starts with `.island[data-theme="formal"]` or `html[data-theme="formal"]` (theme.test.js L174-184).

### C.5 Tests

- `test/theme.test.js`: `TOKENS` (L20-56) takes the C.2 values (changed: `--bg-3`, `--raised`,
  `--hover`, `--hover-2`, `--line-2`, `--glass`, `--glass-hover`, `--glass-chip`, `--glass-pop`) and
  gains `--g0`…`--g11`, `--hairline`, `--hairline-strong`; new test "the Formal section uses no raw
  surface colours": strip comments, remove the token rule, the five tone rules, the `[data-fx]
  .panel` rule, the `.uchart__bar` rule and every `--lumo-*`/`.lumo*` rule, then assert no
  `#[0-9a-f]{3,8}` remains except inside `color-mix(…)` with a state colour token. This list is
  exactly the C.3 exception list; the strip token rule is deliberately **not** excluded (it uses
  `var(--g10)` after C.3), so the test also guards it. Add `assert.match(css,
  /--strip-timer: var\(--g10\)/)` inside the Formal section.
- test/limits-format.test.js L274 stays green (bar fill kept literal).
- No IPC/bridge change (**63**).

### C.6 Smoke review (no new counted scenes)

All counted scenes now render in Classic by default, so Step C reviews the **whole** EN and TR
smoke output, at least these, both languages, Compact and `-large` where they exist:

`idle`, `strip-red`, `strip-blue`, `timer-pill`, `timer-pill-working`, `timer-tab`(-large),
`timer-finished`, `clipboard-tab`(-large), `clipboard-empty`, `clipboard-settings`, `notes-tab`(-large),
`notes-empty`, `screenshot-saved`, `settings-capture-key`, `phone-panel`(-large), `phone-upload`,
`phone-no-lan`, `phone-pill`, `tabs-hidden`, `settings-tabs`, `battery-pill`, `battery-low`,
`battery-home`(-large), `settings-startup`, `launcher-tab`(-large), `launcher-empty`,
`launcher-menu`, `drawer-dropping`(-large), `drawer-added`, `update-home`(-large),
`settings-about`, `settings-about-ready`, `home-tab`(-large), `music-tab`(-large),
`notifications-tab`(-large), `drawer-tab`(-large), `usage-limits`, `expanded-sessions`(-large),
`waiting-expanded`(-large), `settings`(-large), `settings-theme`, `settings-size`(-large),
and the non-default comparisons `vivid-pill`, `vivid-home`, `vivid-limits`, `vivid-settings`,
`vivid-accent-rose`, `strip-vivid`, `strip-red-vivid`, `calm-home`, `calm-agents`, `calm-compact`.
Look for: surfaces that are not on the gray scale (a stray navy/periwinkle from base CSS means a
missing Formal override), missing hairlines on new 0.6 surfaces, accent colour used as a large
area, low-contrast text (`--g8` only for small meta text), clipped labels in the Compact dock (ten
tabs), the strip visible above the pill-face edge.

`VORTEX_SMOKE_EXTRA=1` may add uncounted `extra-classic-*` captures for anything else.

Every new 0.6 view is counted only in Classic, so Vivid and Calm regressions there would go
unseen. Step C adds an uncounted pass under `VORTEX_SMOKE_EXTRA=1` at the end of `smokeUpdate`:
for `theme` in `['vivid', 'calm']`, `setSettings({ theme })`, then `smokeTab` + capture
`extra-<theme>-<tab>` for `focus`, `clipboard`, `notes`, `launcher`, `drawer` (with the phone
panel open) and Settings › About; finally `setSettings({ theme: DEFAULT_THEME })`. Step C opens
at least the Vivid and Calm launcher and timer captures in EN and TR.

### C.7 README

Adjust the T bullet's sentence to: "Classic: siyaha yakın derin yüzeyler, ince çerçeve çizgileri, tek
gri ölçek ve tek sakin vurgu rengi."

### C.8 Files

Edits: `src/renderer/island.css` (Formal block only), `src/main/main.js` (the uncounted
`VORTEX_SMOKE_EXTRA` Vivid/Calm pass only), `test/theme.test.js`, `README.md`.

---

## Integration order (addendum; replaces SPEC-v0.6 §10 Phase B ordering and §11.2 counts)

The full sequential order for this run. Each row is one commit (Phase A may be one commit for all
new modules). Each commit: full `npm test` 0 failures, the step's smoke scenes in EN and TR,
screenshots opened and checked.

| # | Step | Spec | shell.test.js invoke channels after the step | Smoke counter literal after the step (per language × 2) |
|---|---|---|---|---|
| 0 | **Phase A commit** — the uncommitted backend modules and their tests (`strip-events`, `timer`, `clipboard`, `notes` + `notes-format`, `screenshot` + `accel`, `multipart`, `phone-share` + `phone-page`, the `qrcode-generator` dependency and the `phone.page.*` locale rows) | SPEC-v0.6 §10 Phase A | 32 | (78) × 2 = 156 (the committed HEAD value; main.js is not part of this commit) |
| 1 | **Step 1 strip** (finish the uncommitted working-tree edits) | SPEC-v0.6 §2 | 32 | (82) × 2 = **164** |
| 2 | **T** Classic default + Compact label | §T | 32 | 164 (renames only) |
| 3 | **Step 2 timer** | SPEC-v0.6 §3 | **37** | (87) × 2 = 174 |
| 4 | **Step 3 clipboard** | SPEC-v0.6 §4 | **42** | (91) × 2 = 182 |
| 5 | **Step 4 notes + nine tabs** (§8 may be its own commit right after) | SPEC-v0.6 §5, §8 | **48** | (94) × 2 = 188, then (96) × 2 = 192 with the tab scenes |
| 6 | **Step 5 screenshot** | SPEC-v0.6 §6 | **49** | (98) × 2 = 196 |
| 7 | **Step 6 phone** | SPEC-v0.6 §7 | **52** | (103) × 2 = 206 |
| 8 | **BL** battery + start with Windows | §BL | 52 | (108) × 2 = 216 |
| 9 | **P** launcher (ten tabs) | §P | **58** | (112) × 2 = 224 |
| 10 | **D** drawer drag-and-drop | §D | 58 | (115) × 2 = 230 |
| 11 | **U** auto-update | §U | **63** | (119) × 2 = 238 |
| 12 | **C** Classic polish | §C | 63 | 238 |
| 13 | **Step 7 release 0.6.0** | SPEC-v0.6 §11 + below | 63 | 238 |

Notes on the table:
- Row 1's counter is the literal already in the working tree:
  `(37 + 12 + 2 + 7 + 4 + 4 + 2 + 2 + 2 + 1 + 5 + 4) * SMOKE_LANGS.length` = 164.
- `EXPECTED_TABS` in the smoke dock check: 6 until Step 2, then 7 (Step 2), 8 (Step 3), 9 (Step 4),
  **10 (P)**. The shell.test.js dock `order` assertion follows the same steps and ends with the
  ten-tab order of §P.5.
- Bridge arrays added to the shell.test.js deepEqual: `TIMER_BRIDGE` (Step 2), `CLIPBOARD_BRIDGE`
  (Step 3), `NOTES_BRIDGE` (Step 4), `SHOT_BRIDGE` (Step 5), `PHONE_BRIDGE` (Step 6),
  `LAUNCHER_BRIDGE` (P), `UPDATE_BRIDGE` (U). T, BL, D and C add none.
- `runSmoke` order after `smokePace`: `smokeStrip`, `smokeTimer`, `smokeClipboard`, `smokeNotes`
  (+ tabs), `smokeScreenshot`, `smokePhone`, `smokeBattery`, `smokeLauncher`, `smokeDrop`,
  `smokeUpdate`.
- Island.css section order before `/* ===== Theme: vivid ===== */`: Status strip, Focus timer,
  Clipboard, Notes, Nine tabs (title kept; holds the ten-tab Compact rule from §P.6), Screenshot,
  Phone share, **Battery**, **Launcher**, **Update**. Theme overrides stay inside the Vivid and
  Formal blocks.
- Config keys added by this addendum: `themeMigratedClassic` (T), `batteryIndicator` (BL),
  `autoUpdateCheck` (U); `TAB_IDS`/`HIDEABLE_TABS` gain `launcher` (P). None is secret
  (`SECRET_KEYS` unchanged). New userData files: `launcher.json` (P), `update.json` (U); new temp
  folder `%TEMP%\vortex-update\` (U, packaged downloads only).

### Step 7 release (0.6.0) — changes to SPEC-v0.6 §11

- §11.1 unchanged (version `0.6.0` in package.json, package-lock.json top-level and
  `packages[""]`, test/version.test.js, `npm run dist`, the `qrcode-generator` check in the asar).
  Additionally check that `dist/win-unpacked/resources/app.asar` contains `src/main/launcher.js`,
  `src/main/updater.js` and `src/shared/battery.js` (they are under `src/**/*`, no build config
  change needed).
- §11.2 **Smoke counter** (main.js `runSmoke`): the formula becomes

  ```js
  const expected = (37 + 12 + 2 + 7 + 4 + 4 + 2 + 2 + 2 + 1 + 5 + 4 + 5 + 4 + 3 + 2 + 5 + 2 + 5 + 4 + 3 + 4) * SMOKE_LANGS.length; // 238
  ```

  with the comment extended after SPEC-v0.6's list: "…, the 2 tab scenes, the 5 battery / start
  with Windows scenes (one in Large), the 4 launcher scenes (one in Large), the 3 drop scenes (one in
  Large) and the 4 update scenes (one in Large)". The "5 non-default theme scenes" wording from §T.4
  replaces the "Vivid-default" wording.
- §11.3 final checks: `npm test` green; `npx electron . --smoke=smoke-out-release` writes **238**
  PNGs; open at least `settings-theme`, `strip-red`, `strip-red-vivid`, `launcher-tab`,
  `launcher-tab-large`, `battery-low`, `update-home`, `settings-about-ready`, `timer-pill-working`,
  `phone-panel` in EN and TR; no cut labels in the Compact ten-tab dock.
- §11.4 README: the SPEC-v0.6 bullets, then in this order the bullets of §T.8 (with §C.7's
  wording), §BL.12, §P.11, §D.6, §U.13; the "Sekmeler" bullet says "alt şeritte on sekme + dişli";
  the development line becomes "238 ekran görüntüsü / 238 screenshots"; the spec links add
  `[docs/SPEC-v0.6.md](docs/SPEC-v0.6.md)` and `[docs/SPEC-v0.6-addendum.md](docs/SPEC-v0.6-addendum.md)`.

---

## Security summary (additions to SPEC-v0.6 §12)

- **Launcher (P).** Paths only from the native dialog or real drops, re-validated in main; ids only
  from the renderer; programs run without arguments through `shell.openPath`; 24-entry cap.
- **Drop (D).** Unchanged drawer guarantees; the launcher route has its own caps.
- **Update (U).** HTTPS to GitHub hosts only, every redirect checked, fixed file name pattern,
  size and SHA-256 verified, install only on click and only in the packaged build, fixed installer
  arguments, no shell, no identifiers sent, can be turned off. Integrity does not replace code
  signing.
- **Start with Windows (BL).** Only Vortex's own Run value via Electron, identical options for set
  and get.
- **Battery (BL).** Read in the renderer only, never stored or sent.

## Open risks and owner questions (additions to SPEC-v0.6 §13)

17. **Two "Classic"s.** The theme `formal` is shown as "Classic" and the size `classic` as
    "Compact". Code ids stay; contributors must read the terminology table at the top.
18. **Classic default turns the WebGL light off for everyone** (Classic has no light). Users who
    liked the glow can pick Vivid again; the migration runs only once.
19. **Unsigned installer vs Smart App Control** (§U.15.1). Code signing is the only real fix; until
    then "Restart and install" may be blocked on PCs with Smart App Control on, and the UI falls back
    to the release page.
20. **Battery on a full laptop on AC** hides the indicator (§BL.14.1).
21. **Picked `.lnk` files lose arguments** (§P.13.1); dropping the shortcut keeps them.
22. **Ten tabs in Compact** need the tighter tab metrics of §P.6; if a future label grows past 84 px
    the guard ellipsis triggers and the smoke `labelCut` check fails the run, by design.
23. **Update source.** The releases live in `batuhangulbahar2011-cpu/vortex-site`; moving them to
    another repo needs a new build (the URL is a constant on purpose).

## Review notes

A review of the first draft raised 19 findings. Each was checked against the working tree
(config.js L206-227, main.js L1745-1757, L2137-2140, L2255, L2287-2306, L3057-3063, island.js
L1593-1628, L2113-2134, L3848, L3932, L5095-5099, island.css L3112-3132, L4937, the locale files)
and **all 19 were accepted**; none was rejected. Where a finding offered a choice, this is the
choice made:

- **installUpdate / Smart App Control** (§U.3, §U.15): flush first, watch the child for 2 s, quit
  only if it is still running (or exited with 0); `ready` stays unpersisted and the cleanup drops
  the "still-valid ready" exception and ignores `EBUSY`/`EPERM`.
- **Real battery in smoke/demo** (§BL.3, §BL.11): the API is never subscribed in SMOKE/DEMO; the
  baseline is `null`; an explicit "no glyph before `smokeBattery`" assertion.
- **Start with Windows switch** (§BL.7): a special case for `launchAtLogin` in the generic handler
  (reading `aria-checked` for every switch was not chosen, because locked switches such as Effects
  in Classic show a value that differs from the stored one on purpose).
- **Smoke `applyLoginItem`** (§BL.6): `readLoginItem()` inside the SMOKE branch.
- **Start-up re-apply** (§BL.6, §BL.14.3): re-create only a missing entry. Electron always sends
  `enabled: true` on a set, so a missing entry is re-created enabled; recorded as accepted.
- **Migration repair branch** (§T.2, test 7): test the file (`data`), drop the Classic repair line.
- **Update button order** (§U.6, §U.12): `blocked` before `ready` for the button and the status.
- **`wake()` while off** (§U.2, §U.11): early return plus a test.
- **Effects/WebGL coverage** (§T.4, §C.6): the two Effects scenes run in Vivid; an uncounted
  Vivid/Calm pass of the new views.
- **Download timeout and API body cap** (§U.2): stall timer + `AbortController`, streamed body cap.
- **Strip token line vs test** (§C.3, §C.5): `--strip-timer` becomes `var(--g10)`; the test does
  not exclude the token line; no hex QR rule.
- **Launcher smoke count** (§P.10): three seeded, two left.
- **Draggable tile images** (§P.5): `img.draggable = false` plus a `draggingFiles()` guard.
- **Launcher CSS** (§P.7): the × copies the drawer rules in full; the menu flips up; the dead
  `.section--perm` rule is gone.
- **Update strip label** (§U.5, §U.10): `STRIP_SOURCE_KEYS.update` → `strip.update` in both locales.
- **Battery crossing while open** (§BL.3): armed state is consumed only when `setStrip` applied,
  and the collapse path re-checks.
- **Pill width** (§BL.1, §BL.4, §BL.11): a budget, an `.is-tight` fallback that hides the battery
  percent, and a crowded-pill assertion (uncounted capture).
- **Download host allowlist** (§U.2, §U.14): the starting URL must be under
  `RELEASE_DOWNLOAD_PREFIX`; the wider host check stays for redirect hops.
- **Theme choice scroll / first frame** (§T.3, §T.4): scroll back to the theme row before the
  Classic capture; the stored theme travels in the window's query string (`BOOT_THEME`) rather than
  accepting the black first frame for Vivid/Calm users.

None of these changes adds a counted smoke scene, an IPC channel or a bridge method, so the
integration table's counters (164 … 238) and invoke counts (32 … 63) are unchanged.
