# Vortex 0.6: status strip, focus timer, clipboard, notes, screenshot, phone share

This spec is the single source of truth for the 0.6 implementers. docs/SPEC.md, docs/SPEC-v0.2.md,
docs/SPEC-v0.4.md and docs/SPEC-v0.5.md still apply wherever this file says nothing new. Line numbers
below refer to the files at commit `219dbcb` (the v0.5.0 tree) and were checked against the real files
while writing this.

## Batu's request

> "(1 Ekran görüntüsü: kısayolla alınan görüntü doğrudan Pano'ya ve Çekmece'ye düşer. 2) Telefondan
> dosya alma: 3 Kasım'da 'yakında' bırakılan iş, Çekmece'ye QR ile yükleme.) bu olsun kapanınca çizgi
> oluyor şerit onu diyom çizgi sağ tıklayınca olacak sen başla hepsi olsun seni extra dediğini 1 tanesini
> seçtim onu da ekle Başla"

Six features, all required, in this priority order (the owner's product decisions are fixed; do not
weaken them):

| # | Feature | Short |
|---|---|---|
| F1 | **Right-click + status strip** | Right-click toggles the island; a thin coloured line along the bottom of the closed pill reports what happened while it was closed. |
| F2 | **Focus timer** ("Odak sayacı") | A new tab with a wheel picker, presets, pause/resume, remaining time on the pill, alarm, Windows toast, optional focus mode while running. |
| F3 | **Clipboard history** ("Pano") | A new tab listing what was copied while Vortex runs (text and images), copy-back, pin, pause, auto-clear. |
| F4 | **Notes** ("Notlar") | A new tab with quick plain-text notes, pin, inline edit, checkbox lines, undo delete. |
| F5 | **Screenshot** | Ctrl+Alt+S (configurable) captures the display under the cursor to Pictures\Vortex, puts it on the clipboard (so it is in the Clipboard tab) and into the Drawer. |
| F6 | **Phone file share** | The Drawer's "Phone" button starts a LAN server with a QR code: the phone downloads drawer files and uploads files into the Drawer. |

Plus, globally: nine tabs in the dock (with a "hide tabs" setting), smoke scenes for every new view
in EN and TR, README sections, and the 0.6.0 release.

## Ground rules (all steps)

- **Repository and scope.** Work only inside `C:\Users\Batuhann\Desktop\Vortex`, branch `main`.
  Never touch `tools/video`, `tools/video/__pycache__`, `~/.claude`, `~/.codex` or the installed
  Vortex. Never run the real Vortex; use `npx electron . --smoke=smoke-out-<yourlabel>` with your own
  unique folder and never commit smoke folders. Tests: `npm test` (`node --test "test/*.test.js"`).
- **Dependencies.** Exactly one new runtime dependency is allowed: `qrcode-generator` (MIT, zero
  dependencies, §7.4). Nothing else; no native modules. CommonJS throughout.
- **Electron-free modules.** Every new file under `src/main` listed in §10 "Backend modules" must
  `require` without Electron: Electron objects (`clipboard`, `desktopCapturer`, `screen`,
  `nativeImage`, `globalShortcut`, `Notification`) are injected by main.js as functions. Plain Node
  tests must cover the module logic.
- **Original code only.** Never read `%LOCALAPPDATA%\Programs\TwoCode`; never copy code, text, art
  or assets from any product. TwoCode's timer layout is a description of the owner's wish, not a
  source.
- **Strings.** Every user-facing string goes through i18n and is added to both `en.json` and
  `tr.json` with the same `{placeholders}` (test/i18n.test.js enforces parity, non-empty values and
  that every key referenced in `src/**` exists). Turkish puts the percent sign before the number.
  The strings for each step are listed in §9; use them verbatim.
- **Visual language.** Calm, not neon. Reuse the existing tokens (`--c-accent`, `--c-green`,
  `--c-red`, `--c-amber`, `--c-sky`, `--c-working`, `--dim`, `--faint`, `--line`, `--glass*`,
  `--raised`, `--hover`) and the existing building blocks (`.card`, `.section__title`, `.btn`,
  `.btn--small`, `.btn--primary`, `.icon-btn`, `.icon-btn--xs`, `.link-btn`, `.hchip`,
  `.hchip--icon`, `.switch`, `.segmented`, `.input`, `.search`, `.nlist`/`.nitem`, `.notice`,
  `.nempty`, `.menu`). Everything must look right in **both island sizes** (`data-size="classic"`
  476×194 and `"large"` 560×218; Settings is always 700×420) and **all three themes** (`vivid`
  default, `formal` black, `calm`). Tab icons are one-colour 16×16 line icons like the existing ones
  (`stroke="currentColor"`, no fills except where the existing icons use `.fill`).
- **Shortcuts.** No new global keyboard shortcut except the screenshot one (F5). The right-click is
  a renderer `contextmenu` listener, not a shortcut.
- **Privacy and security.** Nothing leaves the machine except the LAN share while its panel is open.
  Clipboard contents are never logged; notes and clipboard files live in `userData` only. The phone
  server binds the chosen LAN address only, requires the exact token, serves only drawer files,
  never lists directories, never sets CORS headers.
- **Comment labels.** New comments name the feature: `// strip:`, `// timer:`, `// clipboard:`,
  `// notes:`, `// shot:`, `// phone:`, `// tabs:`; CSS section titles `/* ===== Status strip =====
  */`, `/* ===== Focus timer ===== */`, `/* ===== Clipboard ===== */`, `/* ===== Notes ===== */`,
  `/* ===== Screenshot ===== */`, `/* ===== Phone share ===== */`, `/* ===== Nine tabs ===== */`.
  Never write "v0.6" in new comments.
- **CSS placement (test/theme.test.js is strict).** island.css ends with two theme blocks:
  `/* ===== Theme: vivid ===== */` (L4571-4855) and `/* ===== Theme: Formal ===== */` (L4856 to the
  end of file, L5099). test/theme.test.js asserts that no `/* =====` title follows the Formal mark
  (L151-154) and that every selector after it starts with `html[data-theme="formal"]` or
  `.island[data-theme="formal"]` (L174-180). Therefore every new titled section above is inserted
  **before** `/* ===== Theme: vivid ===== */`, directly after the last base rule (the Renewals
  banner at L4520 and its `.segmented--accent` rules ending at L4569 are base CSS; the new sections
  go between L4569 and L4571, in step order). Vivid-only overrides go **inside** the Vivid block as plain
  `.island[data-theme="vivid"]`-scoped rules; Formal-only overrides go **inside** the Formal block
  as plain `.island[data-theme="formal"]`-scoped rules, each introduced by a `/* strip: … */`,
  `/* timer: … */` etc. comment and never by a `/* =====` title. Every step's test list includes
  "`npm test` keeps test/theme.test.js green".
- **Commits.** Each UI step is one commit (backend modules may be one commit per module or one for
  all). Each commit leaves `npm test` and `npx electron . --smoke=smoke-out-<label>` green. Short
  English subject like the repo history, blank line, body, and the exact last line
  `Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>`. Add explicit paths only (never
  `git add -A` / `git add .`); never amend, rebase or force-push. `package.json` version stays
  `0.5.0` until the Release step (§11).
- **Time.** Rendering code reads `clockNow()` (renderer) / `limitsNow()` (main) where smoke pins the
  clock; the timer uses its own injected `now` (§3.2) so tests can drive it.

---

## 1. Shared contracts

### 1.1 Renderer signals (`vortex:signal`, new types)

Existing: `done | error | permission | working` (sessions.js `signal()` L257-263), `volume`,
`notification`, `limit`, `renew`, `renewed`, `launch`. New:

```js
{ type: 'message', sessionId, project, agent, text /* ≤ 200 chars or '' */ }   // F1: an agent Notification hook that is neither permission_prompt nor idle_prompt (§2.6)
{ type: 'strip', color: 'green'|'red'|'blue'|'amber'|'accent', source: string } // F1: a bare strip event (every PC notification that passes the pcNotifications/muted checks, screenshot failure)
{ type: 'timer', phase: 'finished', durationMs, late: boolean }                   // F2 (late = the end passed while Vortex was closed or asleep: no alarm, no celebration)
{ type: 'screenshot', name, file }                                                // F5 (file is the absolute path; the renderer shows only `name`)
{ type: 'phone', phase: 'upload-start'|'upload-progress'|'upload-done'|'stopped', name?, received?, total? } // F6
```

Every signal still goes through `onSignal`/`signalRenderer` in main.js (L439-447); main applies
Windows toasts there, the renderer applies sounds and focus mode.

### 1.2 New blocks on `state` (main.js `buildState()` L269-299 → island.js `normalizeState` L455-494)

```js
state.timer = {                 // F2 (§3.2 getState())
  status: 'idle'|'running'|'paused'|'finished',
  durationMs, endAt /* ms | null */, remainingMs /* ms while paused/idle/finished */,
  presets: [5, 15, 25, 50] /* minutes, last used first-class presets */, finishedAt /* ms | null */,
  focusRestore: boolean | null
}
state.clipboard = {             // F3 (§4.2 getState())
  available: boolean, paused: boolean,
  items: [{ id, kind: 'text'|'image', preview, size, pinned, createdAt, hasThumb: boolean, source: 'clipboard'|'screenshot' }]
  // no thumbnail bytes in state: the renderer fetches them lazily through clipboardThumb(id) (§4.3) and caches them like drawerIcon
}
state.notes = { items: [{ id, text, pinned, createdAt, updatedAt }] }   // F4 (§5.2); budget 200 notes × 4 KB = 800 KB max in a state message
state.phone = {                 // F6 (§7.3 getState())
  available: boolean, running: boolean, url: string|null, host: string|null, port: number|null,
  adapters: [{ name, address }], chosen: string|null, expiresAt: number|null,
  upload: { active: boolean, name: string, received: number, total: number } | null,
  requests: number /* requests served since start; 0 → the "no phone yet" hint after 60 s (§7.6) */,
  error: 'no-lan'|'listen-failed'|'address-lost'|null
}
state.shortcutErrors = { toggle: 'taken'|'invalid'|null, screenshot: 'taken'|'invalid'|null } // F5; `shortcutError` stays for compatibility
```

Smoke mode (`ctx.fake`) may replace any block with fake data exactly as it does for `media`,
`volume`, `notifications` (main.js L285-291).

### 1.3 New config keys (config.js `defaultConfig()` L35-91, `CHOICES` L113-124, main.js `SETTABLE` L1670-1710)

```js
// timer:
timerFocus: false,               // Settings › General: turn on focus mode while the timer runs
// clipboard:
clipboardPaused: false,          // the Pause toggle on the Clipboard tab (persisted)
clipboardAutoClear: 'never',     // 'never' | '1h' | '24h' | 'exit'  → CHOICES, fallback 'never'
// shot:
screenshotShortcut: 'Control+Alt+S', // '' = off; ≤ 64 chars (same validator as `shortcut`)
// tabs:
hiddenTabs: [],                  // subset of TAB_IDS minus 'home' (§1.4) → CHOICES (normalize: unique, known ids, no 'home'), fallback []
// phone:
phoneAdapter: null               // remembered LAN address (string) or null = first non-internal IPv4
```

Exports to add to config.js: `CLIPBOARD_AUTO_CLEAR = ['never', '1h', '24h', 'exit']`,
`isClipboardAutoClear(v)`, `TAB_IDS`, `HIDEABLE_TABS`, `isHiddenTabs(v)`, `normalizeHiddenTabs(v)`.
None of these is a secret (`SECRET_KEYS` unchanged).

### 1.4 Tabs

```js
// island.js L46 and config.js
const TABS = ['home', 'music', 'notifications', 'claude', 'usage', 'focus', 'clipboard', 'notes', 'drawer'];
```

`focus` is the timer tab (id fixed by the owner; its dock label is `tab.focus` = "Timer" / "Sayaç",
distinct from focus mode's "Odak", and its header reads "Focus timer" / "Odak sayacı", §9.1),
`clipboard` the Clipboard tab, `notes` the Notes tab. `HEAD_NAMES` (L52-60) gets `focus: ['head.focusA', 'head.focusB']`, `clipboard: [...]`,
`notes: [...]`. `VIEWS` (L273-281) gets `focus: dom.viewFocus`, `clipboard: dom.viewClipboard`,
`notes: dom.viewNotes`. `VIEW_ORDER` (L307) follows `TABS`, so slide directions stay right.
Hidden tabs (`settings.hiddenTabs`) are removed from the dock (`button[hidden]`) and skipped by the
arrow-key loop in the tab bar (L4898-4907); `normalizeView()` still accepts a hidden tab (a signal
may open it), and `renderTabs()` shows its button while it is the active view.

### 1.5 Pill status flash (shared by F2, F5, F6)

One generic mechanism replaces per-feature pill texts: `statusFlash = { title, sub, mood, until,
kind }` and pill mode `'status'`. `renderStatusPill()` writes `pillTitle`/`pillSub` exactly like
`renderLimitPill()` (L1755-1787) and sets `lumos.pill.setMood(flash.mood)`; `sizePill('status')`
behaves like `'limit'`. `STATUS_FLASH_MS = 4000`. A newer flash replaces the current one. The same
`armLimitTimer()` (L1789-1801) clears it (add `statusFlash && statusFlash.until` to its `ends`
list). `__vortexTest.clearLimit()` also clears `statusFlash`. `__vortexTest.forcePill(mode)` (island.js
L5521) adds `'status'` to its whitelist. `computeMode` ordering: §2.4.

---

## 2. STEP 1 (UI): right-click and the status strip (F1)

### 2.1 Right-click (island.js `bindEvents` L4753)

```js
// strip: a right-click toggles the island (expanded → collapse, compact → expand) and never shows
// Chromium's own menu. The existing '···' menu is unaffected.
dom.island.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  if (expanded) {
    if (closePopovers(true) || closeMenu(true)) return;   // a right-click on an open popover closes just that
    // The document pointerdown listener (L4929-4934) has usually closed the popover/menu already by
    // the time contextmenu fires; a right-click meant to dismiss it must not also collapse the island.
    if (performance.now() - popoverClosedAt < 400) return;
    setExpanded(false);                                   // the Esc / outside-click path (L4922)
  } else {
    clearTimeout(artClickTimer); artClickTimer = null;
    autoExpanded = false;
    setExpanded(true);                                    // the same path as the double-click (L4785-4792)
  }
});
```

`let popoverClosedAt = 0;` is set to `performance.now()` inside `closePopovers()` (L3655) and
`closeMenu()` (L3602) whenever they actually closed something (they already return a truthy value in
that case). The collapse surface is the whole island (owner's decision: "anywhere"); only the
popover guard above and the text-input exception below narrow it.

Also `window.addEventListener('contextmenu', (e) => e.preventDefault())` on the document so the
transparent area never shows a menu either. Text inputs and textareas keep their native context
menu: skip the toggle when `e.target.closest('input, textarea, [contenteditable]')` and let the
event through there (Chromium's input menu is useful for paste).

### 2.2 Strip model (`src/shared/strip-events.js`, new, UMD like pill-date.js, exposes `window.VortexStripEvents`)

```js
const STRIP_HOLD_MS = 30000;   // owner's decision: 30 s or until the island opens (§13.11 asks whether to lengthen it)
const COLORS = ['idle', 'green', 'red', 'blue', 'amber', 'accent'];
// Maps a renderer signal to a strip event, or null when the signal does not colour the strip.
stripEventFor(signal) -> { color, source } | null
//   done → green ('agent-done'); error → red ('agent-error');
//   permission → null  (the live pending state paints amber, §2.3; storing it would outlive the answered request)
//   message → blue ('agent-message');
//   notification → null (the 'peek' signal is suppressed in focus mode and while a permission is pending;
//                        main sends an explicit `strip` signal for every PC notification instead, §2.6)
//   strip → { color: signal.color, source: signal.source } when color ∈ COLORS;
//   timer finished → accent ('timer') (late or not); screenshot → blue ('screenshot');
//   phone upload-done → blue ('phone'); everything else (working, volume, limit, renew, renewed, launch, phone other phases) → null
// Pure reducer: state = { color, source, since } | null.
reduceStrip(state, event, now) -> state     // a newer event always wins (overrides) and restarts the 30 s hold
expireStrip(state, now) -> state | null     // null once now - since >= STRIP_HOLD_MS
```

### 2.3 Strip renderer (island.js, new "strip:" section)

- State: `let strip = null;` (`{color, source, since}`), `let stripTimer = null`.
- `onSignal` (L5190): **before** any focus-mode early return, `const ev = StripEvents.stripEventFor(sig); if (ev) setStrip(ev);`.
  Focus mode mutes sounds and bumps, never the strip.
- `setStrip(ev)`: **returns early while `expanded`** (the panel already shows the event; the strip
  reports only what happened while the island was closed). Otherwise
  `strip = StripEvents.reduceStrip(strip, ev, Date.now())`, re-arm `stripTimer` to
  `STRIP_HOLD_MS + 30` (clear → render), `renderStrip()`.
- `renderStrip()`: `dom.island.dataset.strip = strip ? strip.color : 'idle'`. Called from
  `render()` after `renderPill`. While a permission is pending or the primary tone is `waiting`,
  `data-strip` reads `amber` regardless of `strip` (the waiting colour follows the live state and is
  never stored, so answering the request in the terminal removes the amber at once); when the
  pending request is gone the stored strip colour (if any) shows again.
- `setExpanded(true, …)` (L4498): `strip = null; clearTimeout(stripTimer);` → opening resets to
  idle. Collapsing does not set anything.
- `resetTest()` (L5421) clears `strip`. `__vortexTest.setStrip(color)` (new hook) forces a colour for
  smoke captures; `__vortexTest.getStrip()` returns the current `data-strip`.

### 2.4 Pill precedence (full ordering, island.js `computeMode` L1550-1564)

```
permission pending or tone waiting ............ 'claude'   (amber strip forced)
user volume OSD (wheel on the pill) ........... 'osd'
limit / renew / renewed flash ................. 'limit'
status flash (timer finished, screenshot, phone upload) 'status'   ← new (§1.5)
launch summary card ........................... 'summary'
agent working ................................. 'claude'
notification peek ............................. 'peek'
volume OSD (external change) .................. 'osd'
done / error flash ............................ 'claude'
timer running or paused ....................... 'idle' with data-timer (§3.5)   ← new: outranks music
music ......................................... 'music'
idle .......................................... 'idle'
```

Inside the idle layout the parts appear left to right: Lumo (with the timer progress ring while the
timer runs) · clock **or** remaining time · date / weather / countdown (hidden while the timer runs)
· `#pillPct` limit badge · `#pillFocus` focus ring. The strip sits under all of them and is drawn in
every compact mode **except `peek`** (the card has its own edge). It is never drawn while
`.is-expanded`.

### 2.5 DOM and CSS

index.html, inside `#pill` right after `<span class="pill__face">…</span>` (L16):

```html
<span id="pillStrip" class="pill__strip" aria-hidden="true"></span>
```

island.css, new titled section inserted **before** `/* ===== Theme: vivid ===== */` (L4571; see
the CSS placement ground rule):

```css
/* ===== Status strip ===== */
/* strip: a 2.5 px line along the inside of the pill's bottom edge. Absolutely positioned, so it
   never changes the pill's size; the colour is the only thing that moves. */
:root {
  --strip-idle: rgba(255, 255, 255, 0.14);   /* owner: idle is a subtle neutral line */
  --strip-blue: var(--c-sky);                 /* Calm default; Vivid/Formal override below */
  --strip-timer: #ffffff;                     /* white: distinct from every state colour in all themes (accent would collide with blue) */
  --ring-track: rgba(255, 255, 255, 0.16);    /* the timer ring's empty part (§3.7), separate from --strip-idle */
}
.pill__strip {
  position: absolute;
  left: 14px;
  right: 14px;
  bottom: 3px;
  height: 2.5px;
  border-radius: 2px;
  background: var(--strip-idle);
  pointer-events: none;
  z-index: 3;
  transition: background 240ms ease, opacity 160ms ease;
}
.island[data-strip="green"]  .pill__strip { background: var(--c-green); }
/* red is dashed so error and done differ by shape, not only by hue (deuteranopia) */
.island[data-strip="red"]    .pill__strip { background: repeating-linear-gradient(90deg, var(--c-red) 0 10px, transparent 10px 14px); }
.island[data-strip="blue"]   .pill__strip { background: var(--strip-blue); }
.island[data-strip="amber"]  .pill__strip { background: var(--c-amber); }
.island[data-strip="accent"] .pill__strip { background: var(--strip-timer); }
.island[data-mode="peek"] .pill__strip, .island.is-expanded .pill__strip { opacity: 0; }
@media (prefers-reduced-motion: reduce) { .pill__strip { transition: none; } }
```

Theme overrides live inside the existing theme blocks (plain scoped rules, `/* strip: */` comment,
no `/* =====` title):

```css
/* inside the Vivid block (L4571-4855), after the token rule */
/* strip: Vivid's sky is close to the accent; use the working blue */
.island[data-theme="vivid"] { --strip-blue: var(--c-working); }

/* inside the Formal block (L4856-EOF) */
/* strip: monochrome theme, a slightly brighter idle line and an off-white timer colour */
.island[data-theme="formal"] { --strip-blue: var(--c-working); --strip-idle: rgba(255, 255, 255, 0.18); --strip-timer: #e6e6e6; --ring-track: rgba(255, 255, 255, 0.2); }
.island[data-theme="formal"] .pill__strip { bottom: 4px; }   /* the notch has a 1 px face inset */
```

`bottom: 4px` keeps the strip inside the Formal face. In Classic and Large the compact pill is the
same size (36 px), so no size override is needed. `.no-anim` already kills transitions. Blue and
the timer colour are told apart by hue in Formal/Calm and by white vs blue in Vivid; red is dashed,
green solid (§13.12).

### 2.6 Main and backend changes for the strip sources

- **sessions.js** (`handleMain`, `case 'Notification'` L453-456): after the existing branches, add
  `if (event.notification_type !== 'permission_prompt' && event.notification_type !== 'idle_prompt') emitter.emit('signal', { type: 'message', sessionId: s.id, project: s.project, agent: s.agent, text: clip(event.message, 200) })`.
  `idle_prompt` is excluded on purpose: Claude Code sends it about a minute after every finished
  turn (sessions.js L456 already treats it as "sits at its input prompt"), so it would turn the
  owner's green into blue although nothing new happened. The agent's final message is already
  covered by the `Stop` → `done` → **green** event (one Stop = one colour); `message` is for the
  remaining notification types (elicitation, auth, custom hooks). Subagent `Notification` events
  (L400-402) follow the same rule. This is the only sessions.js change.
- **notifications.js** (`onNotification` L138-166): emit a new event `'arrive'` with
  `toPublic(item, settings)` **before** the `if (!settings.dnd) emitter.emit('peek', …)` line, so it
  fires in focus mode too. main.js `startServices` (L885-886) subscribes `arrive: onNotificationArrive`:

  ```js
  // strip: every PC notification colours the strip, also in focus mode and while a permission is
  // pending (onNotificationPeek, L711-719, returns early in both cases, so the peek cannot be relied on).
  function onNotificationArrive(item) {
    const cfg = ctx.config.get();
    if (!isObj(item) || !cfg.pcNotifications || mutedSet(cfg).has(item.appId)) return;
    signalRenderer({ type: 'strip', color: 'blue', source: 'pc-notification' });
  }
  ```

  `stripEventFor({ type: 'notification' })` returns null (§2.2), so the peek never colours the strip
  a second time.
- **main.js `notifyFor`** (L392-419): `message` is not in `NOTIFY_TYPES`; no toast for it.
- The `done`, `error` and `permission` signals already reach the renderer (`onSignal` L439).
- Timer, screenshot and phone sources are added in their own steps (§3.4, §6.3, §7.3).

### 2.7 Step 1 tests

- `test/strip-events.test.js` (new): `stripEventFor` for every signal type above (done→green,
  error→red, permission→**null**, message→blue, notification→**null**, strip blue→blue, timer
  finished→accent (with and without `late`), screenshot→blue, phone upload-done→blue, phone
  upload-start→null, working/volume/limit→null, strip with a bad colour→null); `reduceStrip` newer
  wins and restarts `since`; `expireStrip` at 29 999 ms keeps, at `STRIP_HOLD_MS` clears (tests use
  the exported constant); null-safe inputs.
- `test/sessions.test.js`: a `Notification` with `notification_type: 'elicitation_dialog'` emits
  `{type:'message'}` with the clipped text; `permission_prompt` and `idle_prompt` do **not**; a
  subagent Notification with a non-excluded type emits it too.
- `test/notifications.test.js`: `'arrive'` fires with `focusMode: true` while `'peek'` does not;
  the arrive payload hides title/body when `notificationContent` is false.
- `test/shell.test.js` (the renderer static checks live here): `index.html` has `#pillStrip` as a
  direct child of `#pill`; `island.js` contains a `contextmenu` listener, `popoverClosedAt` and
  `data-strip`; `island.css` has `.island[data-strip="green"]`, `"red"`, `"blue"`, `"amber"`,
  `"accent"` rules and the peek/expanded hide rule, and the `/* ===== Status strip ===== */` title
  appears **before** `/* ===== Theme: vivid ===== */`; `strip.idle` exists in both locales.
- `npm test` keeps test/theme.test.js green (no new `/* =====` after Formal; every selector in the
  Formal block scoped).

### 2.8 Step 1 smoke scenes (EN and TR, main.js, a new `smokeStrip(lang, written)` run after `smokeFocusKeys`)

1. `strip-blue`: baseline, compact, `signalRenderer({type:'notification', …smokeNotifications(lang)[0]})`,
   `clearPeek`, assert `__vortexTest.getStrip() === 'blue'`, capture.
2. `strip-red`: `setSettings({ focusMode: true })`, feed a session that ends with `StopFailure`
   (the pill stays idle in focus mode), assert strip `red` and `getMode() === 'idle'`, capture,
   `setSettings({ focusMode: false })`.
3. `strip-formal`: `__vortexTest.setStrip('green')` in the Formal theme (use `captureFormal`).
4. `strip-red-formal`: `__vortexTest.setStrip('red')` in Formal (the dashed line must be visible on
   black too; auditors compare it with `strip-red` in Vivid).

Then: send `expand`, assert `getStrip() === 'idle'`, collapse. Right-click is checked by
dispatching `new MouseEvent('contextmenu', {bubbles:true, cancelable:true})` on `#pill` and asserting
`getView() === 'expanded'`, then on `#panelHeader` and asserting `'compact'`. Popover guard: expand,
open the volume popover (`click` on `#btnVolume`), dispatch `contextmenu` on `#btnVolume`, assert the
popover is closed and `getView() === 'expanded'`; then collapse. Counter: add `+ 4` (§11.2).

### 2.9 Step 1 files

Edits: `index.html`, `island.js`, `island.css`, `sessions.js`, `notifications.js`, `main.js`
(startServices subscription, onNotificationArrive, smokeStrip, counter), `test/sessions.test.js`,
`test/notifications.test.js`, `test/shell.test.js`, `README.md` (§11.4), `en.json`, `tr.json`
(the `strip.*` rows of §9.7, both languages; `renderPill` appends `t('strip.' + color)` to the pill's
aria-label). New: `src/shared/strip-events.js`, `test/strip-events.test.js`. `index.html` gets the
`<script src="../shared/strip-events.js">` tag before `island.js` (L809-818).

---

## 3. STEP 2 (UI): focus timer (F2)

### 3.1 Behaviour (owner's decisions)

- New bottom-bar tab `focus` (header "Focus timer" / "Odak sayacı" from `head.focusA/B`; dock
  label `tab.focus` = "Timer" / "Sayaç", §9.1), icon: a stopwatch (circle with a small stem). Layout:
  - Title row (the panel header already carries the tab name; the view starts with the picker).
  - Left: **Reset** button (`btn btn--small`, id `timerReset`).
  - Centre: a two-column **wheel picker** (`#timerWheel`): hours 0–12 and minutes 0–59; each column
    shows the previous and next values faded above and below the selected one; mouse wheel,
    click on the arrows above/below, and keyboard ArrowUp/ArrowDown change the value; the columns
    are `role="spinbutton"` with `aria-valuemin/max/now`. A colon between the columns. Disabled (dimmed,
    no wheel) while running.
  - Right: **Start** (`btn btn--primary`, id `timerStart`) → reads "Pause" while running and
    "Resume" while paused.
  - Below: preset chips `5 dk · 15 dk · 25 dk · 50 dk` (`button.pchip` per §3.7 — `.chip` is a
    non-interactive label style — with `data-preset` minutes and `aria-pressed`) that set the wheel
    (and, while idle, nothing else); right-aligned **"End: HH:MM"** (`#timerEnd`) that
    updates while running, reads `—` while idle, and shows the end time that *would* apply while paused.
- No Pomodoro, no auto-repeat.
- While running or paused, the **compact pill** shows the remaining time on the right in place of
  the clock (`mm:ss`, or `h:mm:ss` from 1 h), and Lumo's ring on the left fills with progress (§3.5).
  While an agent is working (the pill is in `claude` mode for 10–40 minutes at a time) the remaining
  time is appended to `#pillSub` so the countdown never disappears for the whole run (§3.5).
- When finished: alarm sound (§3.6) up to 3 times, about every 4 s, until the user clicks the island
  or presses any key on it; the pill shows "Time's up" / "Süre doldu" with the duration in the sub
  line, Lumo `happy`, a hop (`is-celebrating` for `CELEBRATE_MS`), strip → `accent`; main sends a
  Windows toast. The timer end **always** passes focus mode (sound, flash, toast), like permission
  requests.
- Persistence in `userData/timer.json`; a restart resumes a running timer (if `endAt` has passed
  while Vortex was closed, it fires the finished state once at start as `late`: no alarm, no
  celebration, a quiet "Finished at HH:MM" flash, no toast if it was more than 10 minutes ago).
  Sleep/hibernate is handled the same way: `check()` runs on `powerMonitor` `resume`/`unlock-screen`
  and every 30 s while running (§3.2), so a timer that ends under a closed lid fires once on wake.
- Settings › General: "Turn on focus mode while the timer runs" (`timerFocus`, default off): when
  the timer starts and focus mode is off, main turns it on and remembers to turn it off again when
  the timer finishes or is reset; if the user toggles focus mode by hand meanwhile (either way),
  nothing is restored later (§3.4 clears `focusRestore` from `setSettings`).

### 3.2 `src/main/timer.js` (new, Electron-free)

```js
const FILE_NAME = 'timer.json';
const PRESETS_DEFAULT = [5, 15, 25, 50];
const MAX_MS = 12 * 60 * 60 * 1000 + 59 * 60 * 1000;   // 12:59
const RESUME_LATE_TOAST_MS = 10 * 60 * 1000;
const SAFETY_TICK_MS = 30000;                           // re-check while running (timers stall during sleep)
createTimer({ dir /* userData or null */, now = Date.now, timers = { setTimeout, clearTimeout, setInterval, clearInterval }, onChange, onFinish })
  → { getState(), start(ms), pause(), resume(), reset(), ack(), check(), setFocusRestore(v), setPresets(list), flush(), path }
module.exports = { createTimer, MAX_MS, PRESETS_DEFAULT, SAFETY_TICK_MS };   // main.js imports MAX_MS from here
```

- State file shape (atomic write through json-store `writeJsonAtomic`, debounced 500 ms, flushed on
  `reset/pause/start/finish` and at shutdown):

  ```json
  { "version": 1, "status": "running", "durationMs": 1500000, "endAt": 1730000000000,
    "remainingMs": 0, "presets": [5, 15, 25, 50], "finishedAt": null, "focusRestore": null }
  ```

- Rules: `start(ms)` (5 s ≤ ms ≤ MAX_MS, integer) from idle/finished/paused → `running`,
  `endAt = now() + ms`, `remainingMs = ms`, arms one `setTimeout` for `endAt - now()` (clamped to
  2^31−1 and re-armed if longer) **and** a `setInterval(check, SAFETY_TICK_MS)` (Chromium/Node
  timers do not advance while Windows sleeps, so the timeout alone can fire 20 minutes late after a
  lid-close); `pause()` from running → `paused`, `remainingMs = Math.max(0, endAt - now())` (a pause
  racing the end with 0 left takes the finished path instead), `endAt = null`, timeout and interval
  cleared; `resume()` from paused → running with `endAt = now() + remainingMs`; `reset()` from any
  state → `idle`, `remainingMs = durationMs`, `finishedAt = null`; **`check()`**: while running and
  `now() >= endAt` → finish (idempotent: a second call does nothing); the timeout handler simply
  calls `check()`. Finishing → `finished`, `finishedAt = min(now(), endAt)`, `remainingMs = 0`,
  `onFinish({ durationMs, late })` with `late = now() - endAt > 60000` (an end that passed more than a
  minute ago — sleep, hibernate, Vortex closed — gets no alarm in the renderer, §3.5);
  `ack()` from finished → `idle` (the alarm was acknowledged; the duration stays as the wheel value).
  On load: a `running` entry with `endAt <= now()` becomes `finished` with `finishedAt = endAt` and
  `onFinish({ durationMs, late: true, toast: now() - endAt <= RESUME_LATE_TOAST_MS })` is called
  **once** on the next tick (so main has subscribed); a `running` entry with `endAt > now()` re-arms
  the timeout and the safety interval. Main calls `ctx.timer.check()` from `watchPower()` (L915) on
  `powerMonitor` `resume` and `unlock-screen`.
- `getState()` returns the §1.2 shape; `remainingMs` is computed live while running and clamped to
  `>= 0` (never negative, even between a passed `endAt` and the next `check()`).
- `setPresets(list)`: 1–6 unique integers 1..779 minutes; the chips show them. (Not exposed in UI
  in 0.6 beyond the fixed four; kept so the file shape never changes.)
- `onChange()` after every transition (main → `scheduleBroadcast`).

### 3.3 IPC and preload

preload.js (after the drawer block):

```js
// timer
timerStart: (ms) => ipcRenderer.invoke('vortex:timer-start', num(ms)),
timerPause: () => ipcRenderer.invoke('vortex:timer-pause'),
timerResume: () => ipcRenderer.invoke('vortex:timer-resume'),
timerReset: () => ipcRenderer.invoke('vortex:timer-reset'),
timerAck: () => ipcRenderer.invoke('vortex:timer-ack'),
```

main.js: `const { createTimer, MAX_MS } = require('./timer');` at module scope (timer.js exports
`MAX_MS`). New `registerIpcTimer()` called from `registerIpc()` (L1851-1852 area) using
`handleIsland`: `vortex:timer-start` validates `Number.isInteger(ms) && ms >= 5000 && ms <= MAX_MS`
else `INVALID`; each returns `afterChange(ctx.timer.getState())`.

### 3.4 Main wiring

- `start()` (L2217): after `startSummary()`, `ctx.timer = createTimer({ dir: SMOKE ? null : app.getPath('userData'), onChange: scheduleBroadcast, onFinish: onTimerFinish })`.
  `buildState()` adds `timer: ctx.fake && ctx.fake.timer ? ctx.fake.timer : ctx.timer.getState()`.
  `shutdown()` calls `ctx.timer.flush()`.
- `onTimerStart` (inside the `timer-start` handler, before `ctx.timer.start`): if
  `cfg.timerFocus && !cfg.focusMode` → `setSettings({ focusMode: true }, { fromTimer: true })` and
  `ctx.timer.setFocusRestore(false)`; else `setFocusRestore(null)`.
- **Manual focus toggles cancel the restore.** `setSettings(partial, opts)` (L1779) gains an
  optional second argument; when `'focusMode' in partial` and `opts?.fromTimer !== true` it calls
  `ctx.timer.setFocusRestore(null)` (if `ctx.timer` exists). So: timer turns focus on → user turns it
  off → user turns it on again for their own reasons → the timer end leaves it on.
- `onTimerFinish({ durationMs, late, toast = true })`:

  ```js
  // timer: the end always gets through, focus mode or not (like a permission request).
  signalRenderer({ type: 'timer', phase: 'finished', durationMs, late: late === true });
  restoreTimerFocus();
  if (SMOKE || late || !toast) return;
  const cfg = ctx.config.get();
  if (!cfg.notifications || !Notification.isSupported()) return;
  showToast(t('notify.timerTitle'), t('notify.timerBody', { duration: durationText(durationMs) }));
  ```

  `restoreTimerFocus()`: if `timer.getState().focusRestore === false && cfg.focusMode === true` →
  `setSettings({ focusMode: false }, { fromTimer: true })`; then `setFocusRestore(null)`. Also called
  from the `timer-reset` handler. Duration text: main.js adds
  `const durationText = (ms) => require('../shared/limits-format').durationText(t, ms);` next to its
  own `t(key, params)` (L259) — `limits-format.durationText` has the signature `(t, ms, opts)` (L67).
- `SETTABLE.timerFocus = isBool`; config default per §1.3.
- The fallback dictionary (main.js L151-183) gets `notify.timerTitle` and `notify.timerBody` in EN.

### 3.5 Renderer

- DOM ids: `viewFocus` (the view, `role="tabpanel"`, `aria-labelledby="tabFocus"`; a **flex
  column like every other view**, because `renderPanel()` (island.js L2134) inserts `#secPermissions`
  as the first child of the active view and a grid view would push Reset into the wheel column),
  containing one inner `<div id="timerBox" class="timer">` that carries the grid (§3.7) and holds
  `timerWheel`, `timerHours`, `timerMinutes` (each a `.wheel__col` with `.wheel__prev`,
  `.wheel__cur`, `.wheel__next` spans and two `.wheel__arrow` buttons), `timerReset`, `timerStart`,
  `timerPresets` (`.chips` of `button.pchip`), `timerEnd`; dock button `tabFocus`
  (`data-tab="focus"`, `aria-controls="viewFocus"`), placed after `tabUsage`. `dom` map entries for
  all of them.
- Local state: `wheel = { h: 0, m: 25 }` (initialised from `state.timer.durationMs` when idle),
  `alarm = { count: 0, timer: null, active: false }`, `timerFlash` is a `statusFlash` (§1.5).
- `renderTimerTab()` (called from `renderPanel()` when `panelView === 'focus'`, and by the 1 s
  `startTick` loop L4696-4703 which already re-renders the panel): writes the wheel values, the
  Start/Pause/Resume label (`timer.start` / `timer.pause` / `timer.resume`), disables the wheel and
  presets while running, writes `#timerEnd` (`t('timer.end', { time: hhmm(new Date(endAt)) })` or
  `t('timer.end', { time: '—' })`), highlights the preset chip matching the wheel (`aria-pressed`).
  While `finished`, the Start button reads `timer.start` again and the view shows a quiet line
  `timer.finishedAt` ("Finished at 15:40").
- Wheel input: `wheel` listener on each column (`{ passive: false }`, `preventDefault()`): normalise
  `deltaY` to pixels exactly like the volume wheel (`unit = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 400 : 1`,
  island.js L1322), accumulate into a per-column `acc += e.deltaY * unit`, reset `acc` to 0 when the
  sign of `deltaY` flips, and step the value by one (up for negative `deltaY`) every time
  `|acc| >= 40` (subtracting 40 per step, so a fast flick steps several times); clicks on the
  arrows, `keydown` ArrowUp/ArrowDown/Home/End on the focused column; minutes wrap 59→0 and carry
  into hours; hours clamp 0..12; a value of 0:00 keeps Start disabled.
- Start click: idle/finished → `call('timerStart', (h*60+m)*60000)`; running → `timerPause`;
  paused → `timerResume`. Reset → `timerReset`, which also stops the alarm (`stopAlarm()`).
- **Compact pill while running/paused** (`renderIdlePill` L1960-1995): when `state.timer.status` is
  `running` or `paused`, `pillClock` shows `timerText(remainingMs)` (`mm:ss` or `h:mm:ss`;
  `remainingMs <= 0` while running renders `00:00`, never a negative), `pillDate`/`pillWeather` are
  hidden. `dom.island.dataset.timer = status` and
  `dom.island.style.setProperty('--timer-pct', progress)` with
  `progress = 1 - remainingMs / durationMs` (two decimals) are set in `renderPill()` **regardless of
  the pill mode** (so the ring on Lumo shows in `claude` mode too); otherwise
  `delete dom.island.dataset.timer`. The spoken label becomes `t('timer.pillLabel', { time })`
  (`timer.pausedLabel` while paused). **In `renderClaudePill`**, while `timerActive()` and no
  permission is pending and the tone is not `waiting`, append `' · ' + timerText(remainingMs)` to
  `#pillSub` (tabular-nums span `.pill__timer`), so a 25-minute timer stays visible during a long
  agent run. A 1 s tick is needed while the pill shows the timer: `startPillTick()` sets a 1 s
  interval while `!expanded && timerActive()`, cleared otherwise (the existing `startTick` runs only
  while expanded).
- `computeMode`: insert `if (timerActive()) return 'idle';` right before `if (musicVisible(now)) return 'music';`
  (§2.4). `timerActive()` = status running or paused.
- `contextTab()` (L4490): add `if (dom.island.dataset.timer) return 'focus';` before the `lastTab`
  fallback, so double-clicking the countdown opens the timer tab.
- **Finished**: `onSignal` for `type:'timer', phase:'finished'`: when `sig.late === true` (the end
  passed while Vortex was closed or asleep): `statusFlash = { kind: 'timer', title: t('timer.done'), sub: t('timer.finishedAt', { time: hhmm(new Date(state.timer.finishedAt)) }), mood: 'idle', until: Date.now() + STATUS_FLASH_MS }`,
  **no** alarm, **no** celebration (the strip still goes accent through `stripEventFor`). Otherwise:
  `statusFlash = { kind: 'timer', title: t('timer.done'), sub: t('timer.doneSub', { duration }), mood: 'happy', until: Date.now() + TIMER_FLASH_MS /* 12000 */ }`,
  `startCelebration()`, `startAlarm()`; `Sound.play('alarm')` is played by `startAlarm` with
  `alarm.count` up to 3 every `ALARM_GAP_MS = 4000`, **ignoring focus mode** (`settings.sound !== false`
  still applies). `stopAlarm()` on: any `pointerdown` on `#pill` or `#panel`, any `keydown` while the
  document has focus, `setExpanded(true)`, or `timerReset`/`timerAck`. `stopAlarm()` also calls
  `call('timerAck')` once and clears `statusFlash` early. The strip event comes from
  `stripEventFor` (§2.2).
- `normalizeState` gets `timer: normTimer(src.timer)` (status whitelist, finite numbers, presets
  array of 1..6 ints).

### 3.6 Sound (sound.js `PATTERNS`)

```js
// timer: the alarm, three quick bell notes (A5 C6 E6) with a longer tail, clearly not the "done" chime.
alarm(t) {
  note(880, t, 0.16, { peak: 0.5 });
  note(1046.5, t + 0.14, 0.16, { peak: 0.5 });
  note(1318.5, t + 0.28, 0.5, { peak: 0.55 });
}
```

`window.VortexSound.types` grows by `alarm` (test/shell.test.js or a new `test/sound.test.js` checks
the pattern name exists in the file text).

### 3.7 CSS (island.css, new section `/* ===== Focus timer ===== */`, inserted before the Vivid block after the Status strip section)

- The section starts with `@property --timer-pct { syntax: '<number>'; inherits: true; initial-value: 0; }`
  so the ring can animate (a `conic-gradient` background is not interpolable; a registered custom
  property is, Chromium 85+).
- `.view--focus` stays a **flex column** like the other views, with
  `.view--focus > .section--perm { flex: none; }` (the pattern of `.view--drawer > .section--perm`,
  L2940). The inner `#timerBox`: `.timer { flex: 1; min-height: 0; display: grid; grid-template-columns: auto 1fr auto; grid-template-rows: 1fr auto; gap: 6px 10px; align-items: center; }`
  Row 1: `#timerReset` | `#timerWheel` | `#timerStart`; row 2 (spanning all columns): a flex row
  with `#timerPresets` left and `#timerEnd` right (`margin-left: auto`).
- Preset / checkbox chips (`.chip` at L458-470 is a plain inline label with no button reset; do not
  reuse it for buttons): `button.pchip { appearance: none; border: 0; font: inherit; height: 26px; padding: 0 10px; border-radius: 13px; background: var(--raised); color: var(--dim); font-size: 12px; font-weight: 600; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; }`
  `.pchip:hover { background: var(--hover); color: var(--text); }`
  `.pchip[aria-pressed="true"], .pchip[aria-checked="true"] { background: color-mix(in srgb, var(--c-accent) 28%, transparent); color: var(--text); }`
  `.pchip:focus-visible { outline: 2px solid var(--c-accent); outline-offset: 2px; }`
  `.pchip:disabled { opacity: 0.5; cursor: default; }`. §8 reuses `.pchip` for the hide-tabs
  checkboxes.
- `.wheel { display: flex; align-items: center; gap: 6px; justify-content: center; }`
  `.wheel__col { position: relative; display: grid; grid-template-rows: 16px 30px 16px; place-items: center; width: 56px; font-variant-numeric: tabular-nums; }`
  `.wheel__cur { font-size: 26px; font-weight: 650; line-height: 1; }` (Classic: 22px)
  `.wheel__prev, .wheel__next { font-size: 13px; color: var(--faint); opacity: 0.6; }`
  `.wheel__arrow` are `icon-btn icon-btn--xs` placed above/below with `position:absolute` (so they do
  not change the column height); `.wheel__colon { font-size: 24px; font-weight: 600; color: var(--dim); }`
  `.wheel.is-locked .wheel__col { opacity: 0.5; pointer-events: none; }`
- Progress ring on the pill: `.island[data-timer] .pill__lumo { position: relative; }`
  `.island[data-timer] .pill__lumo::after { content: ""; position: absolute; inset: -2px; border-radius: 50%; background: conic-gradient(var(--c-accent) calc(var(--timer-pct) * 360deg), var(--ring-track) 0); -webkit-mask: radial-gradient(farthest-side, transparent calc(100% - 2.5px), #000 calc(100% - 2px)); mask: radial-gradient(farthest-side, transparent calc(100% - 2.5px), #000 calc(100% - 2px)); transition: --timer-pct 900ms linear; }`
  `.island[data-timer="paused"] .pill__lumo::after { opacity: 0.55; }`
  `.island[data-timer] .pill__clock, .pill__timer { font-variant-numeric: tabular-nums; }`
  `.island[data-timer] .pill__clock { min-width: 42px; text-align: right; }`
  The ring's empty part is `--ring-track` (§2.5), not `--strip-idle`, so the two can be tuned apart.
  Formal keeps `--c-accent: #e6e6e6` (a white ring), Vivid follows the accent choice.
- Classic size overrides under `.island[data-size="classic"]:not([data-tab="settings"])`:
  `.wheel__col { width: 48px; grid-template-rows: 14px 26px 14px; }`, `.wheel__cur { font-size: 22px; }`,
  `.timer { gap: 4px 8px; }`, `.pchip { height: 24px; padding: 0 8px; font-size: 11.5px; }`.
- Reduced motion / `.no-anim`: `.pill__lumo::after { transition: none; }`.
- No Formal override is needed for this step; if one becomes necessary it goes inside the Formal
  block as a scoped rule (`/* timer: … */`), never as a new title.

### 3.8 Settings › General

After the Focus mode row (index.html L460-466):

```html
<div class="setting">
  <div class="setting__text">
    <span class="setting__label" data-i18n="settings.timerFocus">Turn on focus mode while the timer runs</span>
    <span class="setting__hint" data-i18n="settings.timerFocusHint"></span>
  </div>
  <button type="button" class="switch" role="switch" data-setting="timerFocus" data-i18n-label="settings.timerFocus"><span class="switch__knob"></span></button>
</div>
```

It is a plain `data-setting` switch (the generic handler L5010-5015 covers it).

### 3.9 Step 2 tests

- `test/timer.test.js` (new): start/pause/resume/reset transitions with a fake clock and fake
  timers; remaining while running is live and never negative; `start` refuses 4 s, 13 h and
  non-integers; finished fires `onFinish` once and only once; the fake clock jumps past `endAt`
  without the timeout firing → `check()` finishes once with `late` per the 60 s rule and a second
  `check()` is a no-op; `pause()` at exactly `endAt` takes the finished path (no negative
  `remainingMs`); the safety interval is armed on start and cleared on pause/reset/finish; `ack`
  returns to idle keeping `durationMs`; `MAX_MS` is exported; persistence
  round-trip (start, flush, new instance shows running with the same `endAt`); a file with
  `endAt` in the past loads as finished and calls `onFinish({late:true})` once when older than 10 min;
  corrupt file → defaults with a `.corrupt` copy (same approach as drawer.js L125-137); `dir: null`
  never writes; `focusRestore` persists.
- `test/config.test.js`: `timerFocus` default false.
- `test/shell.test.js`: `#viewFocus`, `#tabFocus[data-tab="focus"]`, `#timerBox`, `#timerWheel`,
  `#timerStart`, `#timerReset`, `#timerEnd` exist; `tab.focus` keys exist; `TABS` in island.js
  contains `'focus'` after `'usage'`; sound.js has `alarm`; island.css contains `@property --timer-pct`;
  island.js contains `sig.late` (the late path) and main.js contains `setFocusRestore(null)` inside
  `setSettings`. **Existing assertions to edit in the same commit** (they pin exact sets):
  - L123-130: add `const TIMER_BRIDGE = ['timerStart', 'timerPause', 'timerResume', 'timerReset', 'timerAck'];`
    and include it in the `deepEqual` at L172.
  - L278: `assert.equal(new Set(invokes).size, 32)` → `37`.
  - L361-362: the `order` deepEqual becomes `['home', 'music', 'notifications', 'claude', 'usage', 'focus', 'drawer']`.
- `test/i18n.test.js` passes with the §9 keys; test/theme.test.js stays green.

### 3.10 Step 2 smoke scenes

New `smokeTimer(lang, written)`:

1. `timer-tab` (+ `-large` via `captureSizes`): idle, wheel at 0:25, End `—`.
2. `timer-pill`: after `ctx.fake = smokeBaseline(lang)` set
   `ctx.fake.timer = { status: 'running', durationMs: 1500000, endAt: SMOKE_NOW + 17*60000 + 42000, remainingMs: 17*60000 + 42000, presets: [5,15,25,50], finishedAt: null, focusRestore: null }`
   and pin the clock with `await smokeTestHook('setNow', SMOKE_NOW)` (the renderer's `clockOverride`
   is private; `setNow` is the hook, main.js L2522); assert `#pillClock` reads `17:42` and
   `#island[data-timer="running"]`.
3. `timer-pill-working`: same fake timer plus a working session (reuse the `working` session feed
   from the Claude scenes); assert `getMode() === 'claude'` and `#pillSub` ends with `17:42`; capture.
4. `timer-finished`: `signalRenderer({ type: 'timer', phase: 'finished', durationMs: 1500000, late: false })`,
   assert `getMode() === 'status'`, `getStrip() === 'accent'`, Lumo `lumo--happy`; capture; `clearLimit`.
   Then `signalRenderer({ …, late: true })` and assert `getMode() === 'status'` with Lumo **not**
   `lumo--happy` and no `is-celebrating` (not pictured); `clearLimit`.

`delete ctx.fake.timer` before the real-store part and again at the end of the function. Drive the
real store once (not a picture): `ctx.timer.start(5000)` with `ctx.timer` created with `dir: null` in
smoke; wait for `status === 'running'` in `buildState().timer`; `reset()`. (`check()` is covered by
timer.test.js with a fake clock; smoke only asserts `typeof ctx.timer.check === 'function'`.)
The dock check at L3407-3418 changes `d.tabs !== 6` to `d.tabs !== EXPECTED_TABS` with
`const EXPECTED_TABS = 7;` (8 in step 3, 9 in step 4). Counter: `+ 5` (4 scenes + 1 large).

### 3.11 Step 2 files

Edits: `index.html` (view, dock button, settings row, no new script), `island.js`, `island.css`,
`sound.js`, `preload.js`, `config.js`, `main.js` (ctx.timer, buildState, IPC, onTimerFinish,
SETTABLE, fallback dict, smokeTimer, EXPECTED_TABS, counter), `en.json`, `tr.json`,
`test/config.test.js`, `test/shell.test.js`, `README.md`. New: `src/main/timer.js`,
`test/timer.test.js`.

---

## 4. STEP 3 (UI): clipboard history (F3)

### 4.1 Behaviour (owner's decisions)

- New tab `clipboard` ("Clipboard" / "Pano"), icon: a clipboard outline (rect with a small top
  tab). Main polls the Electron clipboard every ~700 ms (text, HTML→text, image). Each new distinct
  item (hash) goes newest-first into `userData/clipboard.json`. Caps: 100 items, 20 images; images
  saved as PNG under `userData/clipboard/<id>.png` with a thumbnail; text over 100 KB skipped;
  consecutive duplicates collapsed (the existing item moves to the top); anything Vortex itself just
  wrote is skipped (copy-back marker, §4.2).
- Tab UI: search box on top; header buttons (`[data-for="clipboard"]` chips in the top strip):
  **Pause/Resume** (toggle, persisted `clipboardPaused`; the pill shows nothing special) and
  **Clear all** (with an inline confirm, §4.4). Rows: kind icon, preview (first ~2 lines or the
  thumbnail), relative time, pin and delete icons. Click a row → copies back and shows a brief
  "Copied" toast line. Pinned items float to the top and survive caps and auto-clear.
- Settings › Clipboard (new group `clipboard`): auto-clear unpinned items: never / after 1 hour /
  after 24 hours / on exit (default never).
- Empty state explains that only things copied while Vortex is running are recorded (Windows'
  own Win+V history is not readable), that passwords should be copied with Pause on, and that
  copies from password managers are skipped automatically (`clip.emptyPrivacy`).
- **Password managers.** Bitwarden, 1Password, KeePass and Windows' own credential fields mark
  their copies with the clipboard formats `ExcludeClipboardContentFromMonitorProcessing`,
  `CanIncludeInClipboardHistory` and `CanUploadToCloudClipboard` (and the older
  `Clipboard Viewer Ignore`); a read that carries any of them is never recorded (§4.3). Resuming
  after Pause never records what was already on the clipboard (§4.2).
- Nothing leaves the machine; previews only reach the renderer (the full text goes to the system
  clipboard on copy-back, never to the page). Thumbnails are fetched on demand (§4.3), not
  broadcast with every state message.

### 4.2 `src/main/clipboard.js` (new, Electron-free)

```js
const FILE_NAME = 'clipboard.json';
const IMAGES_DIR = 'clipboard';
const MAX_ITEMS = 100, MAX_IMAGES = 20, MAX_TEXT_BYTES = 100 * 1024, PREVIEW_CHARS = 200, PREVIEW_LINES = 2;
const POLL_MS = 700, OWN_WRITE_MS = 3000, THUMB_MAX_CHARS = 6 * 1024;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024, MAX_IMAGE_PIXELS = 40e6;   // larger images are skipped (their key is still remembered)
const SENSITIVE_FORMATS = ['ExcludeClipboardContentFromMonitorProcessing', 'CanIncludeInClipboardHistory', 'CanUploadToCloudClipboard', 'Clipboard Viewer Ignore'];
const AUTO_CLEAR = { never: null, '1h': 3600000, '24h': 86400000, exit: 'exit' };
hashText(text) -> sha1 hex; hashImage(pngBuffer) -> sha1 hex
previewOf(text) -> first PREVIEW_LINES non-empty lines, whitespace collapsed, ≤ PREVIEW_CHARS, '…' when cut
createClipboardHistory({ dir /* null = memory only */, now = Date.now, fs = require('node:fs'), getConfig, onChange })
  → { getState(), list(), addText(text, { source }), addImage(png, { thumb, source }), markOwnWrite(hash),
      isOwnWrite(hash), get(id) /* full item with text or imageFile */, thumb(id) /* data URL | null */, remove(id), pin(id, on), clear({ keepPinned = true }),
      autoClear(now), onExit(), setPaused(on), flush(), path }
createClipboardPoller({ read, history, intervalMs = POLL_MS, timers, isPaused })
  → { start(), stop(), tick() /* one poll, for tests */, running }
```

- `read()` is injected by main and returns
  `{ text: string|null, image: { key: string, bytes: number, pixels: number, png: () => Buffer, thumb: () => dataUrl|null } | null, sensitive: boolean }`
  (main's implementation: §4.3). `png()`/`thumb()` are **lazy** so a tick that sees a known image
  never encodes it. The poller (`tick()`):
  1. `if (isPaused())`: remember `wasPaused = true` and return.
  2. First tick after a pause (`wasPaused` true): **prime only** — set `lastHash`/`lastImageKey` from
     the current read and record nothing (the password the user copied under Pause must not be
     recorded the moment Pause is lifted); clear `wasPaused`.
  3. `r = read()`; `if (r.sensitive)`: `lastHash = null; lastImageKey = null`; return (nothing stored).
  4. Text: compare `hashText(r.text)` with `lastHash` → `addText`; `isOwnWrite(hash)` (set by
     `markOwnWrite` for `OWN_WRITE_MS`) → skip but update `lastHash` so the item is not re-read later.
  5. No text and `r.image`: compare `r.image.key` with `lastImageKey`; same → return (no encode).
     New key → `lastImageKey = key`; if `bytes > MAX_IMAGE_BYTES || pixels > MAX_IMAGE_PIXELS` →
     return (skipped, key remembered); else `png = r.image.png()` **once**, `hash = hashImage(png)`,
     own-write check, `addImage(png, { thumb: r.image.thumb(), source: 'clipboard' })`.
  6. `read()` throwing (another app holds the clipboard open) is caught inside `read()` and returns
     the empty result; the poller itself also wraps `tick()` in try/catch and keeps running.
- Item on disk: `{ id (12 hex), kind, hash, text? (text items), imageFile? ('clipboard/<id>.png'),
  thumb? (data URL ≤ THUMB_MAX_CHARS, 32 px tall JPEG), preview, size (bytes), pinned, createdAt, source }`.
  File: `{ version: 1, items: [...] }`, atomic write (json-store `writeJsonAtomic`), debounced 500 ms.
- Rules: a hash already present → the item moves to the top with `createdAt = now()` (collapse);
  unpinned items beyond `MAX_ITEMS`, and unpinned images beyond `MAX_IMAGES`, are dropped (their PNG
  unlinked); pinned items never count against caps and never auto-clear. `addText` refuses
  `Buffer.byteLength(text) > MAX_TEXT_BYTES` or empty/whitespace text (returns null). `addImage`
  writes `dir/clipboard/<id>.png` (`mkdirSync` recursive) before the item is kept; with `dir: null`
  the image is kept in memory only (`png` buffer on the item, not in state).
- `autoClear(now)`: with `getConfig().clipboardAutoClear` of `'1h'`/`'24h'` removes unpinned items
  older than that; `onExit()` removes all unpinned items when it is `'exit'`. Main calls
  `autoClear` every minute (the existing `LIMITS_TICK_MS` interval) and `onExit` from `shutdown()`.
- `getState()` → §1.2 shape (no `text`, no `hash`, no `png`, **no `thumb`** — only
  `hasThumb: boolean`); `get(id)` → the full item for copy-back; `thumb(id)` → the stored data URL
  for the `vortex:clipboard-thumb` IPC (§4.3).
- Corrupt file → `.corrupt` copy and an empty list (drawer.js pattern); orphan PNGs in the images
  dir that no item references are deleted on load.

### 4.3 Main

- `read()` implementation (main.js, new "clipboard:" section). `clipboard` and `desktopCapturer`
  are **added to the existing destructure at main.js L11**
  (`const { app, ipcMain, Notification, globalShortcut, screen, shell, net, safeStorage, nativeImage, clipboard, desktopCapturer } = electron;`)
  — `nativeImage` is already declared there, so the section must not redeclare it:

  ```js
  const EMPTY_READ = { text: null, image: null, sensitive: false };
  function readClipboard() {
    try {
      const formats = clipboard.availableFormats();               // cheap; no read when nothing is there
      if (!formats.length) return EMPTY_READ;
      // password managers and Windows credential fields flag their copies: never record them
      if (SENSITIVE_FORMATS.some((f) => formats.includes(f) || clipboard.has(f))) return { text: null, image: null, sensitive: true };
      let text = clipboard.readText();
      if (!text && formats.some((f) => f.startsWith('text/html'))) text = htmlToText(clipboard.readHTML());
      if (text && text.trim()) return { text, image: null, sensitive: false };
      if (!formats.some((f) => f.startsWith('image/'))) return EMPTY_READ;
      const img = clipboard.readImage();
      if (img.isEmpty()) return EMPTY_READ;
      const { width, height } = img.getSize();
      // cheap identity: size + a 64 px bitmap; the full PNG is encoded only for a new key
      const key = sha1(`${width}x${height}`, img.resize({ width: 64 }).toBitmap());
      return {
        text: null, sensitive: false,
        image: {
          key, pixels: width * height, bytes: width * height * 4,
          png: () => img.toPNG(),
          thumb: () => { const d = img.resize({ height: 32 }).toJPEG(70); const url = 'data:image/jpeg;base64,' + d.toString('base64'); return url.length <= THUMB_MAX_CHARS ? url : null; }
        }
      };
    } catch {
      return EMPTY_READ;                                           // another app holds the clipboard open
    }
  }
  ```

  (`SENSITIVE_FORMATS`, `THUMB_MAX_CHARS` and `sha1` come from clipboard.js exports.) The old
  "encode a PNG every 700 ms while a screenshot sits on the clipboard" cost is gone: a known key
  costs one 64 px resize per tick.

  `htmlToText` strips tags with a regex and decodes `&amp; &lt; &gt; &quot; &#39; &nbsp;` (pure helper
  in clipboard.js, tested).
- `start()`: `ctx.clipboardHistory = createClipboardHistory({ dir: SMOKE ? null : userData, getConfig, onChange: scheduleBroadcast })`;
  `ctx.clipboardPoller = createClipboardPoller({ read: readClipboard, history, isPaused: () => ctx.config.get().clipboardPaused === true })`;
  the poller **does not run in smoke** (fake items instead). It pauses with `watchPower` lock/suspend
  (add `ctx.clipboardPoller.stop()/start()` next to the notify pause at L920-925).
- `buildState()` adds `clipboard: ctx.fake && ctx.fake.clipboard ? ctx.fake.clipboard : clipboardState()`.
- IPC (`registerIpcClipboard()` via `handleIsland`):
  - `vortex:clipboard-copy (id)` → `const item = history.get(id)`; text → `history.markOwnWrite(item.hash); clipboard.writeText(item.text)`;
    image → `markOwnWrite; clipboard.writeImage(nativeImage.createFromBuffer(png))`; returns `{ ok: true }`
    or `INVALID`.
  - `vortex:clipboard-remove (id)`, `vortex:clipboard-pin (id, on)`, `vortex:clipboard-clear ()` (clears
    unpinned; pinned stay), each `afterChange(...)`.
  - `vortex:clipboard-thumb (id)` → `{ thumb: history.thumb(id) }` (a data URL ≤ 6 KB or null); in
    smoke, ids present in `ctx.fake.clipboard.items` answer with `bitmapDataUrl(...)` so fake rows show
    a picture. Preload: `clipboardThumb: (id) => ipcRenderer.invoke('vortex:clipboard-thumb', str(id))`.
  - Pause is a setting: `SETTABLE.clipboardPaused = isBool`; `SETTABLE.clipboardAutoClear = isClipboardAutoClear`.
- `shutdown()`: `ctx.clipboardPoller.stop(); ctx.clipboardHistory.onExit(); ctx.clipboardHistory.flush();`.
- Screenshot integration point (used by F5): `ctx.clipboardHistory.addImage(png, { thumb, source: 'screenshot' })`
  followed by `markOwnWrite(hash)` before `clipboard.writeImage`; the thumb is the same 32 px JPEG
  data URL as above.

### 4.4 Renderer

- DOM: `viewClipboard` (`role="tabpanel"`, a flex column; `#secPermissions` is inserted as its
  first child by `renderPanel()`, so `clipSearch`, `clipList` etc. follow that slot and
  `.view--clipboard > .section--perm { flex: none; }`), `clipSearch` (form `.search.search--compact` with
  `#clipSearchInput`), `clipList` (`ul.nlist.clist`, `flex: 1; min-height: 0; overflow: auto`), `clipEmpty` (`.nempty` with the explanatory
  text `clip.empty`, `clip.emptyHint`, `clip.emptyPrivacy`), `clipStatus` (`role="status"`, the
  "Copied" line, hidden when empty). Header chips: `chipClipPause` (`hchip`, `[data-for="clipboard"]`,
  pause icon ⟷ play icon, `aria-pressed`), `btnClipClear` (`hchip hchip--icon`, trash icon). Dock
  button `tabClipboard` (`data-tab="clipboard"`) after `tabFocus`.
- Rows (`buildClipItem(item)`): `li.citem[data-id]` with `button.citem__hit[data-role="hit"]`
  containing `.citem__icon` (text: a "T" lines icon; image: `img.citem__thumb` filled lazily —
  `requestClipThumbs()` calls `clipboardThumb(id)` for visible image rows with `hasThumb` whose id is
  not yet in `clipThumbCache` (a `Map` like the drawer icon cache, island.js L2017-2040 pattern,
  cleared when an id leaves the state) and sets `img.src` when it arrives; until then an image icon;
  screenshot source adds a small camera glyph `.citem__flag` with title `clip.screenshot`),
  `.citem__main` → `.citem__preview` (two-line clamp) and `.citem__meta` (`relTime(createdAt)` ·
  size via `fileSize()` L3718 · `clip.pinned` when pinned); tools `.citem__tools` with pin
  (`data-role="pin"`, `aria-pressed`) and delete (`data-role="dismiss"`) `icon-btn icon-btn--xs`.
  `captureListFocus`/`restoreListFocus` (L2705-2723) keep keyboard focus across rebuilds.
- Search filters on `preview` (case-insensitive, `toLocaleLowerCase(intlLocale())`); the input
  keeps focus while the list rebuilds. Clear all: first click turns `btnClipClear` into a confirm
  state (`is-confirm`, label `clip.clearConfirm`, 4 s), second click calls `clipboardClear`.
- Copy-back: click → optimistic `clipStatus = clip.copied` for 1.8 s, `call('clipboardCopy', id)`;
  on `{error}` → `clip.copyFailed`.
- `renderClipboard()` from `renderPanel()`; signature `lang|paused|query|items(id,pinned,createdAt,preview)`.
  `normalizeState` gets `clipboard: normClipboard(src.clipboard)` (kind whitelist, `hasThumb` to
  boolean, ≤ 200 items; thumbnails arriving through `clipboardThumb` pass `validImage` before use).
- Pause chip toggles `changeSetting({ clipboardPaused: !paused })`; while paused the tab shows a
  quiet `notice` line `clip.pausedNote`.

### 4.5 Settings › Clipboard

New `snav__item[data-group="clipboard"]` (clipboard icon) after `notifications`, and a new
`section.sgroup[data-group="clipboard"]` with heading `settings.clipboard` and one column row:

```html
<div class="setting setting--column">
  <div class="setting__text">
    <span id="clipAutoLabel" class="setting__label" data-i18n="settings.clipAuto">Clear unpinned items</span>
    <span class="setting__hint" data-i18n="settings.clipAutoHint"></span>
  </div>
  <div id="clipAutoSeg" class="segmented segmented--4" role="radiogroup" aria-labelledby="clipAutoLabel">
    <button type="button" role="radio" data-clip-auto="never" data-i18n="settings.clipAutoNever">Never</button>
    <button type="button" role="radio" data-clip-auto="1h" data-i18n="settings.clipAuto1h">After 1 hour</button>
    <button type="button" role="radio" data-clip-auto="24h" data-i18n="settings.clipAuto24h">After 24 hours</button>
    <button type="button" role="radio" data-clip-auto="exit" data-i18n="settings.clipAutoExit">On exit</button>
  </div>
</div>
```

Roving tabindex + arrow keys exactly like `#sizeSeg` (L4996-5009). `__vortexTest.scrollSettings(which)`
(island.js L5600-5618) has a fixed case list that falls back to `#setWeather`; add the case
`which === 'clipboard' ? $('setClipboard')` (Step 5 adds `'capture'`, §6.7; Step 4b adds `'tabs'`, §8).

### 4.6 CSS (`/* ===== Clipboard ===== */`, inserted before the Vivid block after the Focus timer section)

**Header chips are CSS-gated by tab.** island.js has no JavaScript for `data-for`; the rule at
island.css L2347-2351 hides every `.hd__end [data-for]` and shows them per tab only for `home`,
`claude`, `notifications` and `drawer`. Extend that existing rule (base section, **not** a new
section) with `.island[data-tab="clipboard"] .hd__end [data-for~="clipboard"]`, or `#chipClipPause`
and `#btnClipClear` never render and the §4.8 Pause click fails. (Step 5's `#chipShot` and Step 6's
`#chipPhone` use `data-for="drawer"`, already covered.)

`.clist` reuses `.nlist`; `.citem` mirrors `.nitem` (same heights: 40 px rows, 34 px in Classic);
`.citem__thumb { width: 28px; height: 28px; border-radius: 6px; object-fit: cover; }`;
`.citem__preview { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; font-size: 12px; }`
(Classic: 1 line, 11.5px); `.citem.is-pinned .citem__meta::before { content: "📌"; }` is **not** used
(no emoji); instead a small pin glyph svg in `.citem__meta`. `.citem__flag { width: 12px; height: 12px; color: var(--faint); }`.
`.hchip.is-confirm { color: var(--c-red); }`. Formal overrides go **inside the Formal block** as
`.island[data-theme="formal"] .citem__thumb { filter: none; }` and
`.island[data-theme="formal"] .citem.is-pinned { box-shadow: inset 2px 0 0 var(--c-accent); }`
under a `/* clipboard: … */` comment.

### 4.7 Step 3 tests

- `test/clipboard.test.js` (new): `previewOf` (two lines, whitespace, cut with …); `hashText`
  stability; `addText` dedupe moves to top with a new `createdAt`; `MAX_ITEMS` drops the oldest
  unpinned, never a pinned; `MAX_IMAGES` unlinks the PNG of the dropped image (real temp dir);
  text over 100 KB refused; empty text refused; `markOwnWrite` makes the poller skip once and not
  record; the poller ignores reads while paused; `autoClear('1h')` removes only unpinned older items;
  `onExit` with `'exit'`; persistence round-trip (text and image with file on disk); corrupt file;
  orphan PNG removed on load; `htmlToText` decodes entities and strips tags; `getState()` never
  contains `text`, `hash`, `png` or `thumb` (only `hasThumb`); `thumb(id)` returns the stored data
  URL; a `sensitive` read never calls `addText`/`addImage` and resets `lastHash`; pause → resume
  with unchanged clipboard contents adds nothing (prime-only tick), and the next real change is
  recorded; three ticks with the same image `key` call `png()` exactly once; an image over
  `MAX_IMAGE_BYTES`/`MAX_IMAGE_PIXELS` is not stored but its key is remembered; `read()` throwing is
  swallowed by the poller.
- `test/config.test.js`: defaults `clipboardPaused false`, `clipboardAutoClear 'never'`; a bad
  `clipboardAutoClear` on disk falls back and is rewritten.
- `test/shell.test.js`: view/tab/settings ids exist; `TABS` contains `'clipboard'` after `'focus'`;
  main.js destructures `clipboard` from `electron` exactly once (L11) and contains
  `SENSITIVE_FORMATS`; the data-for rule lists `data-tab="clipboard"`. **Pinned assertions to
  edit:** add `const CLIPBOARD_BRIDGE = ['clipboardCopy', 'clipboardRemove', 'clipboardPin', 'clipboardClear', 'clipboardThumb'];`
  to the deepEqual at L172; invoke count `37` → `42` at L278; `order` adds `'clipboard'` after
  `'focus'`.
- test/theme.test.js stays green (Formal clipboard rules are scoped).

### 4.8 Step 3 smoke scenes

`smokeClipboard(lang, written)`: after `ctx.fake = smokeBaseline(lang)` set
`ctx.fake.clipboard = { available: true, paused: false, items: [...] }` (three text items in the
scene language, one pinned, one image item with `hasThumb: true` — the smoke `clipboard-thumb`
handler answers with a 32 px `bitmapDataUrl` for fake ids —, one screenshot-flagged image):

1. `clipboard-tab` (+ `-large`).
2. `clipboard-empty`: `items: []`.
3. `clipboard-settings`: Settings scrolled to `#setClipboard`, after clicking `[data-clip-auto="24h"]`
   for real and asserting `ctx.config.get().clipboardAutoClear === '24h'`, then restoring `'never'`.

Not pictured: click the Pause chip for real and assert `clipboardPaused` flips (restore it);
`delete ctx.fake.clipboard`, then call `ctx.clipboardHistory.addText('smoke-x')` on the memory store
and assert it appears in `buildState().clipboard.items[0].preview`, and that
`JSON.stringify(buildState().clipboard)` contains no `data:image`. `delete ctx.fake.clipboard` again
at the end of the function. `EXPECTED_TABS = 8`. Counter: `+ 4`.

### 4.9 Step 3 files

Edits: `index.html`, `island.js`, `island.css`, `preload.js`, `config.js`, `main.js`, `en.json`,
`tr.json`, `test/config.test.js`, `test/shell.test.js`, `README.md`. New: `src/main/clipboard.js`,
`test/clipboard.test.js`.

---

## 5. STEP 4 (UI): notes (F4)

### 5.1 Behaviour (owner's decisions)

- New tab `notes` ("Notes" / "Notlar"), icon: a sheet with two lines. `userData/notes.json`:
  `{ id, text, pinned, createdAt, updatedAt }`.
- Top: textarea "New note…" — **Enter saves**, **Shift+Enter** inserts a newline. List
  newest-first, pinned first. Click a note → inline edit (textarea; **Esc** cancels; **Ctrl+Enter**
  or blur saves). Pin and delete icons; delete shows an **undo** toast line for 5 s.
- Lines starting with `[ ]` or `[x]` render as checkboxes, toggled by click (the line is rewritten
  in place). Optional small search box shown when there are more than 8 notes. Plain text only, no
  sync.

### 5.2 `src/main/notes.js` (new, Electron-free)

```js
const FILE_NAME = 'notes.json', MAX_NOTES = 200, MAX_TEXT = 4 * 1024;   // quick notes: every text rides in every state message (budget 800 KB)
createNotes({ dir, now = Date.now, onChange })
  → { getState(), list(), add(text, { id?, pinned?, createdAt?, updatedAt? }) /* extras only for restore; id must be unused 12-hex */, update(id, text),
      remove(id) /* returns the removed item for undo */, pin(id, on), toggleLine(id, lineIndex, expectedUpdatedAt), flush(), path }
```

- Validation: `text` is a string, trimmed non-empty (`add`/`update` return null otherwise),
  ≤ MAX_TEXT (4 KB; `notes.placeholder` says these are quick notes), CR/LF normalised to LF, C0
  controls except `\n`/`\t` removed. `add` with `MAX_NOTES` reached refuses (returns null) rather
  than dropping old notes. Restore extras: `pinned` must be a boolean, `createdAt`/`updatedAt`
  finite integers within `[0, now() + 86400000]`, anything else is replaced by `false` / `now()`.
- `toggleLine(id, lineIndex, expectedUpdatedAt)` returns `{ error: 'stale' }` when
  `item.updatedAt !== expectedUpdatedAt` (the note changed since the renderer rendered it — an edit
  saved on blur a moment earlier — so the index may point at another line); otherwise flips the
  line and bumps `updatedAt`.
- `toggleLine` uses `src/shared/notes-format.js` (new, UMD, exposes `window.VortexNotesFormat`):

  ```js
  parseLines(text) -> [{ text, check: null | false | true, body }]   // '[ ] buy milk' → check false, body 'buy milk'; '[x]'/'[X]' → true
  toggleLine(text, index) -> text   // flips '[ ]' ↔ '[x]' on that line; unchanged when the line is not a checkbox
  isCheckbox(line) -> boolean
  ```
- Sorting is the renderer's job (`pinned` first, then `updatedAt` desc); the store keeps insertion
  order newest-first. File `{ version: 1, items: [...] }`, atomic + debounced 500 ms, flushed at
  shutdown; corrupt file → `.corrupt` copy.

### 5.3 IPC and preload

preload: `notesAdd(text)`, `notesUpdate(id, text)`, `notesRemove(id)`, `notesRestore(item)`,
`notesPin(id, on)`, `notesToggle(id, line)` → `vortex:notes-add`, `vortex:notes-update`,
`vortex:notes-remove`, `vortex:notes-restore`, `vortex:notes-pin`, `vortex:notes-toggle`. Main
validates ids with `DRAWER_ID` (`/^[0-9a-f]{6,32}$/`), strings ≤ MAX_TEXT, `line` an integer
0..999, `expectedUpdatedAt` a finite integer (`notesToggle(id, line, expectedUpdatedAt)`);
`notes-restore` accepts `{ id, text, pinned, createdAt, updatedAt }`, refuses an id that exists and
lets notes.js sanitise the extras (§5.2). Each returns `afterChange({ ok })`, the new item, or
`{ error: 'stale' }` (the renderer then re-renders from state instead of keeping its optimistic flip).

### 5.4 Renderer

- DOM: `viewNotes` (a flex column; `#secPermissions` lands as its first child, so
  `.view--notes > .section--perm { flex: none; }` and the controls below follow that slot), `noteNew`
  (textarea `.input.note__new`, `rows=1`, auto-grows to 3 lines, `placeholder = t('notes.placeholder')`),
  `noteSearch` (hidden unless `items.length > 8`), `noteList` (`ul.nlist.notelist`, `flex: 1; min-height: 0; overflow: auto`),
  `noteEmpty` (`.nempty`, `notes.empty`), `noteStatus` (the undo line: text `notes.deleted` +
  `link-btn` `notes.undo`). Dock button `tabNotes` after `tabClipboard`.
- Row (`buildNoteItem`): `li.note[data-id]` → `.note__body` with one `.note__line` per parsed line;
  a checkbox line is `button.note__check[role="checkbox"][aria-checked]` + text (click →
  `notesToggle(id, i, item.updatedAt)` with an optimistic flip; `{ error: 'stale' }` → re-render from
  state); plain lines are spans (click anywhere else on the body → edit mode). `.note__meta`:
  `relTime(updatedAt)`. Tools: pin (`data-role="pin"`), delete (`data-role="dismiss"`). Edit mode
  replaces `.note__body` with a textarea prefilled; Ctrl+Enter/blur → `notesUpdate` (unchanged text →
  no call). `data-role="hit"` on the body button so `captureListFocus` works.
- **Keyboard inside the textareas.** The existing document `keydown` Escape handler (island.js
  L4906-4916) special-cases only `INPUT` and otherwise collapses the island; a focused TEXTAREA
  would collapse the island and the blur would **save** the edit the user meant to cancel. Rules:
  - The note textareas (`#noteNew` and the edit textarea) bind their own `keydown` handler and call
    `e.stopPropagation()` for Escape so the document handler never sees it. Additionally the global
    handler treats `TEXTAREA` like `INPUT`: with text it blurs the field (draft kept) instead of
    collapsing.
  - Edit mode: Esc → `cancelEdit()` restores `.note__body` and sets a `cancelling` flag that the
    following `blur` reads and skips (no save). `blur` without the flag → save.
  - `#noteNew`: Enter without Shift → add, **unless** `e.isComposing || e.keyCode === 229` (an IME or
    dead-key composition is being committed — Turkish dead keys, Japanese/Korean input, the emoji
    picker); Shift+Enter → newline (default); Esc → blur, draft kept. The handler is `keydown`
    (the smoke `pressKey` dispatches only `keydown`, §5.7) and reads `textarea.value`.
- Undo: `remove` → the item leaves the list at once (local), `noteStatus` shows for 5 s with
  **Undo** → `notesRestore(item)` (the full item main returned from `notes-remove`).
- Enter in `#noteNew` without Shift (and not composing) → `notesAdd(value)` and clear.
- `renderNotes()` from `renderPanel()`; signature on `lang|query|items(id,pinned,updatedAt,text)`.
  `normalizeState` gets `notes: normNotes(src.notes)` (≤ 200 items, text ≤ 4 KB).

### 5.5 CSS (`/* ===== Notes ===== */`, inserted before the Vivid block after the Clipboard section; any Formal override goes inside the Formal block as a scoped rule)

`.note__new { width: 100%; min-height: 30px; max-height: 64px; resize: none; }`; `.note` rows are
`.nitem`-like with a multi-line body: `.note__body { display: grid; gap: 2px; font-size: 12.5px; }`
(Classic 12px), at most 4 lines visible (`-webkit-line-clamp` on `.note__body.is-collapsed`), the
full text as `title`; `.note__check` is a 14 px rounded square (`var(--line)` border, filled with
`var(--c-accent)` and a check path when `aria-checked="true"`); `.note.is-pinned { box-shadow: inset 2px 0 0 var(--c-accent); }`.
Both sizes: the list scrolls inside the view (the `.view` already scrolls).

### 5.6 Step 4 tests

- `test/notes-format.test.js` (new): `parseLines` for `[ ]`, `[x]`, `[X]`, no-space variants
  refused (`[]`), indentation kept; `toggleLine` flips and leaves other lines byte-identical;
  non-checkbox index unchanged; out-of-range index unchanged.
- `test/notes.test.js` (new): add/update/remove/pin/toggle; newest-first; trim/normalise; refuse
  empty, >4 KB, >200 notes; `remove` returns the item and `add(text, {id, …})` restores it with the
  same id; restore with a used id refused; restore with a non-boolean `pinned`, a non-finite or
  far-future `updatedAt` gets sanitised values; `toggleLine` with a stale `expectedUpdatedAt` →
  `{ error: 'stale' }` and no change; persistence round-trip; corrupt file; `dir: null`.
- `test/shell.test.js`: ids, tab order (`'notes'` after `'clipboard'`), preload names,
  `notes-format.js` script tag in index.html; island.js contains `isComposing` and `stopPropagation`
  in the notes section. **Pinned assertions to edit:** add
  `const NOTES_BRIDGE = ['notesAdd', 'notesUpdate', 'notesRemove', 'notesRestore', 'notesPin', 'notesToggle'];`
  to the deepEqual at L172; invoke count `42` → `48` at L278; the `order` deepEqual at L361 becomes
  the final nine-tab order of §8 (this one assertion is the nine-tab order test; §8 does not
  duplicate it).

### 5.7 Step 4 smoke scenes

`smokeNotes(lang, written)`: after `ctx.fake = smokeBaseline(lang)` set `ctx.fake.notes = { items: [...] }`
(a pinned shopping list with two checkbox lines — one checked —, a plain two-line note, a long note):

1. `notes-tab` (+ `-large`).
2. `notes-empty`.

Not pictured: `delete ctx.fake.notes`, seed the memory `ctx.notes` (created with `dir: null` in
smoke) with the same items, click the unchecked `.note__check` for real and assert the text now
starts with `[x]`; then set the draft and press Enter —
`await testHook("document.getElementById('noteNew').value = 'smoke note'")` followed by
`smokeTestHook('pressKey', 'Enter', '#noteNew')` (`pressKey` dispatches only a `keydown`, island.js
L5550-5553; nothing types) — and assert a new item with that text. `delete ctx.fake.notes` again at
the end. `EXPECTED_TABS = 9`. Counter: `+ 3`.

### 5.8 Step 4 files

Edits: `index.html` (view, tab, script tag), `island.js`, `island.css`, `preload.js`, `main.js`,
`en.json`, `tr.json`, `test/shell.test.js`, `README.md`. New: `src/main/notes.js`,
`src/shared/notes-format.js`, `test/notes.test.js`, `test/notes-format.test.js`.

---

## 6. STEP 5 (UI): screenshot (F5)

### 6.1 Behaviour (owner's decisions)

- Global shortcut **Ctrl+Alt+S** (the only new global shortcut), configurable in Settings › General
  with a capture-key field and an **Off** option; a failed registration is shown in Settings and
  logged.
- Captures the display under the cursor at full resolution via `desktopCapturer`, saves
  `%USERPROFILE%\Pictures\Vortex\Ekran-YYYY-MM-DD-HHMMSS.png` (folder created; the file name is the
  same in both languages), copies the image to the clipboard (so it appears in the Clipboard tab as
  an image flagged `screenshot`), adds a file reference to the Drawer (`ctx.drawer.add([file])`;
  the Drawer keeps the last **30** references — drawer.js `MAX_ITEMS = 30`, L12 — so frequent
  screenshots push older drawer entries out; the files stay on disk, README says so, §13.13 asks
  Batu whether to raise the cap), plays the existing `done` sound, strip → blue, and the compact pill
  shows "Screenshot saved" / "Ekran görüntüsü kaydedildi" for a few seconds. A capture that cannot
  be matched to the display under the cursor is reported as a failure (strip red,
  `settings.captureFailed`), never as "saved" of the wrong screen (§6.2).
- A camera button in the Drawer tab header does the same (the island hides first so it is not in
  the shot).
- No region selection in this version (say so in README).

### 6.2 `src/main/screenshot.js` (new; Electron injected)

```js
const DIR_NAME = 'Vortex', PREFIX = 'Ekran-';
screenshotFileName(date) -> 'Ekran-2026-11-09-153042.png'          // local time, zero-padded
uniqueFile(dir, name, exists) -> path                               // adds ' (2)', ' (3)' … before .png
pickDisplay(displays, point) -> display                             // the display whose bounds contain the point; else the primary (displays[0])
matchSource(sources, display, displayCount) -> source | null        // source.display_id === String(display.id); else, ONLY when displayCount === 1, the single source; else null (never guess on multi-monitor)
createScreenshotService({ picturesDir, capture, now = Date.now, fs = require('node:fs'), onSaved })
  → { take() -> Promise<{ file, name, png } | { error }>, lastError }
```

- `capture()` is injected by main: it returns `Promise<{ png: Buffer, width, height }>` built from
  `screen.getCursorScreenPoint()`, `screen.getAllDisplays()`, `pickDisplay`,
  `desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: Math.round(display.size.width * display.scaleFactor), height: Math.round(display.size.height * display.scaleFactor) } })`,
  `matchSource(sources, display, displays.length)`, `source.thumbnail.toPNG()`. `thumbnailSize` is
  the picked display's physical size; `desktopCapturer` renders every screen source at that size
  (an API limitation — two 4K displays ≈ 2 × 33 MB bitmaps for 200–500 ms), which is acceptable for a
  deliberate key press and is noted in §13.4. Errors (`no-source`, `capture-failed`,
  `display-mismatch` when `matchSource` returns null) are returned, never thrown.
- `take()`: `mkdirSync(picturesDir/Vortex, { recursive: true })`, name from `now()`, `uniqueFile`,
  write atomically (`.tmp` + rename), `onSaved({ file, name, png })`, return it. Pure helpers are
  exported for tests.

### 6.3 Main

- `ctx.shot = createScreenshotService({ picturesDir: app.getPath('pictures'), capture: captureUnderCursor, onSaved: onScreenshotSaved })`
  (smoke: `picturesDir` = `path.join(app.getPath('userData'), 'pictures')` and `capture` replaced by a
  fake that returns a 64×64 PNG from `bitmapDataUrl`).
- `takeScreenshot(trigger)`: ignore while `ctx.shotBusy`; `ctx.shotBusy = true`; if the window is
  visible: `ctx.win.setOpacity(0)`, `await delay(120)`; `await ctx.shot.take()`; in a single
  `finally`: `if (winAlive() && ctx.visible) ctx.win.setOpacity(1); ctx.shotBusy = false;` (skip the
  opacity restore when the island was hidden meanwhile). `desktopCapturer` comes from the L11
  destructure (§4.3). On success:

  ```js
  // shot: into the clipboard history first (flagged), then the system clipboard (marked as our own write), then the drawer.
  const img = nativeImage.createFromBuffer(png);
  const thumb = img.resize({ height: 48 }).toDataURL();
  const item = ctx.clipboardHistory.addImage(png, { thumb, source: 'screenshot' });
  if (item) ctx.clipboardHistory.markOwnWrite(item.hash);
  clipboard.writeImage(img);
  if (ctx.drawer) ctx.drawer.add([file]);
  signalRenderer({ type: 'screenshot', name, file });
  scheduleBroadcast();
  ```

  On `{error}`: `signalRenderer({ type: 'strip', color: 'red', source: 'screenshot' })` and
  `ctx.shotError = error` (shown in Settings next to the capture key as `settings.captureFailed`).
- Shortcuts: `registerShortcut()` (L1750-1774) is generalised to `registerShortcuts()` handling two
  entries: `{ key: 'shortcut', action: toggleIsland, errorField: 'shortcutError' }` and
  `{ key: 'screenshotShortcut', action: () => takeScreenshot('key'), errorField: 'screenshotShortcutError' }`.
  An empty `screenshotShortcut` registers nothing. `buildState()` adds
  `shortcutErrors: { toggle: ctx.shortcutError, screenshot: ctx.screenshotShortcutError }`
  (and keeps `shortcutError`). `SETTABLE.screenshotShortcut = (v) => typeof v === 'string' && v.length <= 64`;
  `setSettings` re-registers when `'screenshotShortcut' in patch`. If the two accelerators are equal
  after normalisation (`accelLabel(a) === accelLabel(b)`, so `Ctrl+Alt+V` and `Control+Alt+V` count as
  equal), the screenshot one is refused with `'taken'` before any `register` call.
- IPC: `vortex:screenshot` (`handleIsland`) → `takeScreenshot('button')`, returns `{ ok: true, name }`
  or `{ error }`.
- Toast: none (the pill status and the sound are enough; the owner did not ask for one).

### 6.4 Renderer

- `onSignal` `type:'screenshot'`: `statusFlash = { kind: 'shot', title: t('shot.saved'), sub: oneLine(sig.name, 60), mood: 'happy', until: Date.now() + STATUS_FLASH_MS }`,
  `Sound.play('done')` when `settings.sound !== false` **and** `focusMode !== true` (a screenshot is
  the user's own action, but focus mode still mutes sounds — the owner asked that focus mute sounds,
  strip excepted). Strip blue comes from `stripEventFor`.
- Drawer header: new chip `chipShot` (`hchip hchip--icon`, `[data-for="drawer"]`, camera icon,
  `data-i18n-label="shot.button"`) before `#chipPhone`; click → `setExpanded(false)` then
  `call('screenshot')` after 150 ms (so the collapse is not in the picture; main hides the window
  anyway). The result `{error}` → `flashDrawer('shot.failed')`.
- Settings › General: the existing muted `Shortcut` row (L525-531, `#shortcutKey`, `#shortcutHint`)
  is **unchanged**; a second row `setting setting--capture` is added **right after it**: label
  `settings.captureKey`, hint `#captureHint` (`settings.captureKeyHint` with `{key}`, or
  `settings.shortcutTaken`/`settings.shortcutInvalid` with `is-warn`, or `settings.captureOff`, plus
  `settings.captureAltGr` when the AltGr guard below applies), a
  `kbd#captureKey.kbd[role="button"][tabindex="0"]` that enters **recording** on click/Enter
  (`is-recording`, text `settings.captureRecording`): the next `keydown` with at least one of
  Ctrl/Alt/Shift and a non-modifier key becomes an accelerator string (`Control+Alt+S`,
  `Shift+Alt+F9`, …) via a pure `accelFromEvent(e)` in a new `src/shared/accel.js` (UMD,
  `window.VortexAccel`, `accelFromEvent({ key, code, ctrlKey, altKey, shiftKey, metaKey }) -> string | null`,
  `accelLabel(accel)` mirroring `shortcutLabel()` L873-878). Esc cancels recording; a button
  `btnCaptureOff` (`btn btn--small`, `settings.captureOffBtn`) sets `screenshotShortcut: ''`.
  `changeSetting({ screenshotShortcut })` on success. Errors come from `state.shortcutErrors.screenshot`.
  - **The key part comes from `e.code`, never `e.key`** (on Batu's Turkish Q layout the key right of
    U yields `key: 'ı'`, and `globalShortcut.register('Control+Alt+ı')` throws → a baffling
    `invalid`): `KeyA`–`KeyZ` → the letter, `Digit0`–`Digit9` → the digit, `F1`–`F24`, `Space`,
    `Insert`, `Delete`, `Home`, `End`, `PageUp`, `PageDown`, `PrintScreen`, `Backquote` → `` ` ``,
    `Minus` → `-`, `Equal` → `=`; any other code (e.g. `IntlBackslash`, `Semicolon`) → null.
  - `metaKey` (Win) → null: Win combinations are reserved by Windows and register unreliably.
  - **AltGr guard:** on Windows Ctrl+Alt is also AltGr. `ctrlKey && altKey && !shiftKey` with a
    letter in `['Q', 'E', 'T', 'I']` (the TR-Q AltGr characters @ € ₺ and the dotless/dotted i) is
    still accepted, but `#captureHint` shows `settings.captureAltGr` under the normal hint so Batu
    knows that typing that character will take a screenshot instead. The default `Control+Alt+S` is
    safe (AltGr+S is unassigned on TR-Q).
  - `PrintScreen` alone is usually owned by Windows 11's Snipping Tool and will register as `taken`
    (§13.4); the hint already explains `taken`.
- `normalizeState` gets `shortcutErrors` (both fields whitelisted to `'taken'|'invalid'|null`).

### 6.5 CSS (`/* ===== Screenshot ===== */`, inserted before the Vivid block after the Notes section)

`.kbd.is-recording { outline: 2px solid var(--c-accent); outline-offset: 2px; animation: v3-pulse 1.2s ease-in-out infinite; }`
(`.no-anim`/reduced motion: no animation); `.setting--capture .setting__actions { gap: 6px; }`.

### 6.6 Step 5 tests

- `test/screenshot.test.js` (new): `screenshotFileName` for a fixed date (zero padding, local time);
  `uniqueFile` with existing names; `pickDisplay` inside/outside bounds; `matchSource` by
  `display_id`; single-source fallback **only** with `displayCount === 1`; two displays and one
  unmatched source → null; `take()` with a fake `capture` writes the PNG into a temp "pictures" dir,
  creates `Vortex\`, calls `onSaved` with the path, returns `{error}` when capture rejects, returns no
  png or reports `display-mismatch` (no file written).
- `test/accel.test.js` (new): `accelFromEvent` for Ctrl+Alt+S, Shift+Alt+F9, Ctrl+Shift+PrintScreen
  (`code: 'PrintScreen'` → `PrintScreen`); `{ key: 'ı', code: 'KeyI', ctrlKey: true, altKey: true }`
  → `'Control+Alt+I'` (Turkish layout); `metaKey` → null; `code: 'IntlBackslash'` → null; refuses a
  bare `S`, a bare modifier, Ctrl+Shift+Alt alone; `accelLabel('Control+Alt+S') === 'Ctrl+Alt+S'`
  and `accelLabel('Ctrl+Alt+V') === accelLabel('Control+Alt+V')`; `isAltGrCombo('Control+Alt+Q')`
  true, `'Control+Alt+S'` false.
- `test/config.test.js`: default `screenshotShortcut === 'Control+Alt+S'`.
- `test/shell.test.js`: `#chipShot`, `#captureKey`, `#btnCaptureOff` exist; `main.js` registers
  `screenshotShortcut` and never a third accelerator (the only `globalShortcut.register` calls are in
  `registerShortcuts`); the Shortcut row (`#shortcutKey`) still precedes `#captureKey`. **Pinned
  assertions to edit:** add `const SHOT_BRIDGE = ['screenshot'];` to the deepEqual at L172; invoke
  count `48` → `49` at L278.

### 6.7 Step 5 smoke scenes

`smokeScreenshot(lang, written)`: `ctx.fake = smokeBaseline(lang)` without any `ctx.fake.clipboard`
(the scene reads the real memory history); call `takeScreenshot('button')` with the fake capture (no
`globalShortcut` in smoke, as today); assert the file exists under the smoke pictures dir and matches
`/^Ekran-\d{4}-\d{2}-\d{2}-\d{6}\.png$/`, that `buildState().clipboard.items[0]` is an image with
`source === 'screenshot'` (smoke uses the memory history here, not `ctx.fake.clipboard`), that the
drawer lists it, that `getMode() === 'status'` and `getStrip() === 'blue'`:

1. `screenshot-saved` (the compact pill with the status flash).
2. `settings-capture-key` (Settings › General scrolled to `#captureKey`;
   `scrollSettings('capture')` — add the case `which === 'capture' ? rowOf('#captureKey')` to the
   island.js L5600-5618 list).

Counter: `+ 2`.

### 6.8 Step 5 files

Edits: `index.html` (chip, settings rows, `accel.js` script tag), `island.js`, `island.css`,
`preload.js`, `config.js`, `main.js`, `en.json`, `tr.json`, `test/config.test.js`,
`test/shell.test.js`, `README.md`. New: `src/main/screenshot.js`, `src/shared/accel.js`,
`test/screenshot.test.js`, `test/accel.test.js`.

---

## 7. STEP 6 (UI): phone file share (F6)

### 7.1 Behaviour (owner's decisions)

- In the Drawer tab the **Phone** button (`#chipPhone` in the header, `#drawerPhone` and
  `#drawerPhoneMini` in the view; the "coming soon" behaviour `phoneSoon()` L3675-3692 is removed)
  opens a sub-panel with a **QR code and the URL**. Opening it starts a local HTTP server bound to
  the LAN IPv4 (first non-internal IPv4; the user can switch adapters when there are several), on a
  random free port, with a random 128-bit token in the path (`/s/<token>/…`). The server runs only
  while the panel is open; it stops after 10 minutes without activity or when the panel closes.
  **"Panel open" is a logical state (`phoneOpen`), not the island being expanded.** main.js already
  collapses the island on every window blur (`win.on('blur')`, L2148-2150) and from `hideIsland()`
  (L344), so the moment the user picks up the phone or clicks anywhere else the island closes; if
  that stopped the server the QR would be gone and a 200 MB upload in flight would be destroyed.
  The panel therefore **closes only** when the user presses **Stop** (`#phoneStop`), toggles the
  header chip off, or quits Vortex; the idle timer (10 min without a request or upload byte) is the
  other end. Collapsing the island or switching tabs only hides the panel; while the server runs the
  compact pill shows a small phone glyph (§7.6) and double-clicking the pill reopens the Drawer with
  the panel showing. `stop()` never cuts an upload in progress (§7.3).
- The phone page (inline HTML + CSS, mobile-first, EN/TR by `Accept-Language`, no external
  resources, no scripts) lists the drawer's files for download (streamed, `Content-Disposition:
  attachment`; only files the drawer references; folders are not offered) and has an upload form
  (multipart, max 200 MB per file, up to 10 files; saved to `%USERPROFILE%\Downloads\Vortex\` with
  sanitised unique names, then added to the Drawer, where they are also listed for download by the
  phone). Uploaded files are treated like downloads from the internet: they get the
  Mark-of-the-Web and shortcut-type extensions are neutralised (§7.3). The Drawer keeps 30 references
  (drawer.js `MAX_ITEMS`), so a 10-file upload into a full drawer evicts the oldest entries — the
  island says so once per batch (§7.5). Upload progress shows in the island; strip → blue and a
  sound on arrival.
- Requests without the exact token → 404; no directory listing; no CORS. QR generated locally with
  `qrcode-generator`. No LAN IPv4 → the panel explains.

### 7.2 `src/main/multipart.js` (new, pure)

```js
parseContentType(header) -> { type, boundary } | null
createMultipartParser({ boundary, onPart({ name, filename, contentType }) -> Writable | null, onError, onDone, maxParts = 10, maxFileBytes })
  → Writable   // req.pipe(parser); each file part is streamed into the Writable `onPart` returns; a part with no filename is a field (ignored)
```

Streaming boundary scan (buffer the tail `boundary.length + 4` bytes across chunks), header block
≤ 8 KB, CRLF/LF tolerant, `maxParts` exceeded → `onError('too-many')`, a file over `maxFileBytes` →
`onError('too-large')` (the sink is told to abort), malformed → `onError('malformed')`.

### 7.3 `src/main/phone-share.js` (new, Electron-free)

```js
const IDLE_MS = 10 * 60 * 1000, MAX_FILE_BYTES = 200 * 1024 * 1024, MAX_FILES = 10, DOWNLOADS_DIR = 'Vortex';
lanAddresses(interfaces = os.networkInterfaces()) -> [{ name, address }]   // IPv4, !internal, not 169.254.*; stable order (name, then address)
const SHELL_EXEC_EXT = ['lnk', 'url', 'scf', 'library-ms', 'settingcontent-ms', 'pif', 'website', 'desklink', 'hta'];   // Explorer runs these on view/open
sanitizeName(name) -> string   // see the list below
uniqueName(dir, name, exists) -> name   // 'photo (2).jpg' …
createPhoneServer({ getFiles, downloadsDir, onUpload, onProgress, onStop, onEvict, now = Date.now, timers, randomBytes = crypto.randomBytes, idleMs = IDLE_MS, http = require('node:http'), fs })
  → { start({ host }) -> Promise<{ url, host, port, token, expiresAt }>, stop(reason), touch(), getState(), running }
```

- `sanitizeName(name)`: basename only (split on `/` and `\`, take the last part); `normalize('NFC')`;
  remove C0/C1 controls and the invisible/bidi characters U+200B–U+200F, U+202A–U+202E,
  U+2066–U+2069, U+FEFF (so `invoice.pdf‮exe.lnk`-style names cannot lie in the Drawer or the page);
  remove `< > : " / \ | ? *`; collapse runs of whitespace to one space; strip leading/trailing dots
  and spaces; Windows reserved names (CON, PRN, AUX, NUL, COM1-9, LPT1-9, with or without extension)
  get a `_` prefix; if the last `.`-segment, lower-cased, is in `SHELL_EXEC_EXT` append `.txt`
  (`run.lnk` → `run.lnk.txt`); ≤ 120 chars keeping the extension; `''` → `'dosya'`.
- `start({ host })`: `token = randomBytes(16).toString('hex')`, `http.createServer(onRequest)`,
  `listen(0, host)` (port 0 = random free port); `url = http://${host}:${port}/s/${token}/`.
  The idle timer restarts on every request **and on every multipart data chunk and progress tick**
  (`touch()`), so a slow 200 MB upload never idles out; on expiry `stop('idle')`. `stop(reason)`:
  while `upload.active` it only records `stopPending = reason` and returns (the upload finishes
  first, then the stop completes); otherwise it closes the server (`closeAllConnections`), clears
  the token, calls `onStop(reason)`. **The URL and the token are never written to the console, the
  journal or any file**; log lines may name `port` and `reason` only.
- Routing (`onRequest`): `req.headers.host` must equal `${host}:${port}` exactly, else 404 (empty) —
  a DNS-rebinding page that learned the port cannot probe the token namespace. Split the path;
  require `parts[0] === 's'` and a constant-time token match (hash both, `timingSafeEqual` like
  hook-server.js L39-44); anything else → 404 with an empty body (no hint). `requests += 1` for every
  request that passes the token check. Headers on every response: `Cache-Control: no-store`,
  `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`,
  `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'self'`.
  Never `Access-Control-*`.
  - `GET /s/<token>/` → the page (§7.4), `text/html; charset=utf-8`.
  - `GET /s/<token>/f/<id>` → `const f = getFiles().find(f => f.id === id && f.kind === 'file')` else
    404 (ids validated with `/^[0-9a-f]{6,32}$/` before the lookup). **Size and type come from the
    open file descriptor, never from the drawer snapshot** (drawer.js refreshes `size`/`missing`
    only while the island is expanded, L107/L188/L201-205, and `kind` was taken by `statSync`, so a
    file edited, deleted or swapped for a directory/junction since the drop would stream with a
    stale `Content-Length` or follow the new target): `const fd = fs.openSync(f.path, 'r')` in
    try/catch (ENOENT/EACCES → 404); `const st = fs.fstatSync(fd); if (!st.isFile()) { fs.closeSync(fd); 404 }`;
    `Content-Type: application/octet-stream`, `Content-Length: st.size`, `Accept-Ranges: none`,
    `Content-Disposition: attachment; filename="<ascii>"; filename*=UTF-8''<encodeURIComponent(name)>`
    where `<ascii>` is the name with every char outside 0x20–0x7E and every `"`, `\`, `;` replaced
    by `_` (no CR/LF can reach the header); body `fs.createReadStream(null, { fd, autoClose: true })`.
    If the stream errors or ends before `st.size` bytes → `res.destroy()`. A 0-byte file downloads
    with `Content-Length: 0`.
  - `POST /s/<token>/u` → `parseContentType(req.headers['content-type'])` must be
    `multipart/form-data` with a boundary, else 415; **no `Content-Length` (chunked) → 411**;
    `Content-Length` over `MAX_FILES * MAX_FILE_BYTES + 64 KB` → 413 before reading; **one upload
    at a time**: a second POST while `upload.active` → 503 with `Retry-After: 5` and a 303 to
    `?error=busy` for browsers that followed the form (`phone.page.errorBusy`). Each file part:
    `sanitizeName`; the bytes stream into a temp file `downloadsDir/.vortex-<8 random hex>.part`
    (never the final name); count bytes (`onProgress({ name, received, total: contentLength })`, at
    most every 250 ms, each a `touch()`); on part end the final name is **claimed** with
    `fs.openSync(candidate, 'wx')` over the `uniqueName` candidates (`photo.jpg`, `photo (2).jpg`,
    … — EEXIST → next), closed, then `fs.renameSync(part, final)`, so two uploads of the same name
    can never overwrite each other; then write the Mark-of-the-Web alternate data stream
    `fs.writeFileSync(final + ':Zone.Identifier', '[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=about:internet\r\n')`
    (ignore EINVAL/ENOENT on non-NTFS volumes — SmartScreen then treats the file like a browser
    download); finally `onUpload(final)`. On error unlink the `.part`. After the body: 303 redirect
    to the page with `?done=<n>` (or `?error=<code>`), so the phone shows a localized result line.
    `downloadsDir` is created on first upload.
  - Everything else (other methods, paths, `/s/<token>/f/` without id, `/s/<token>/x`) → 404.
    `HEAD` is answered like `GET` without a body for the page and the download.
- `getState()` → `{ running, url, host, port, expiresAt, requests, upload: { active, name, received, total } | null }`.

### 7.4 Page and QR

- `src/main/phone-page.js` (new, pure): `renderPage({ lang, files, status, maxFiles, maxMb, query })`
  → HTML string. `lang` from `Accept-Language` (`tr` when the first tag starts with `tr`, else `en`).
  Strings: the `phone.page.*` rows of §9.6 live in `en.json`/`tr.json` and are **added in Phase A
  together with the module** (Phase A's "new files only" rule is amended for these two locale files,
  §10). The module reads them through `i18n.loadLocales()` at require time with a helper
  `str(lang, name)` that looks up `'phone.page.' + name` (the key is built, never written as a
  `t('phone.page.…')` literal or a dotted string literal — test/i18n.test.js L47-49 scans
  `src/main/**` for both shapes and would fail on any key that is not in en.json) and falls back to
  a small inline EN table (`FALLBACK[name]`) when a key is missing. All dynamic text is
  HTML-escaped (`escapeHtml` exported, tested). Layout: title "Vortex", the PC name line
  (`os.hostname()` escaped), a card "Files on the PC" with one row per file (name, size, Download
  link), a card "Send to the PC" with `<form method="post" enctype="multipart/form-data" action="u">
  <input type="file" name="f" multiple> <button>Upload</button>` and the limits line, a status line
  from `?done=`/`?error=` (`error=busy` → `phone.page.errorBusy`). Uploaded files appear in the
  "Files on the PC" card as soon as they are in the Drawer (the page lists whatever the Drawer
  references). Inline CSS only, system font, dark background matching Vortex's Formal palette
  (`#000` / `#141414` / `#e6e6e6`), 16 px gutters, buttons ≥ 44 px tall.
- QR: `const qrcode = require('qrcode-generator'); const qr = qrcode(0, 'M'); qr.addData(url); qr.make();`
  → `{ size: qr.getModuleCount(), rows: Array.from({ length: size }, (_, r) => Array.from({ length: size }, (_, c) => qr.isDark(r, c) ? '1' : '0').join('')) }`
  (`qrModules(url)` in phone-share.js). The renderer draws it with DOM APIs (one `<rect>` per dark
  module inside an SVG with `shape-rendering="crispEdges"`); no HTML string ever reaches the page.
- `package.json`: `"dependencies": { "qrcode-generator": "1.4.4" }` (exact), installed with
  `npm install qrcode-generator@1.4.4 --save-exact` so `package-lock.json` is updated.
  electron-builder packs production `dependencies` automatically; the Release step verifies with
  `npx electron-builder --dir` + `npx @electron/asar list dist/win-unpacked/resources/app.asar | findstr qrcode-generator`
  (or `node -e "require('@electron/asar')…"`), and the smoke run requires the module (a missing
  module fails `smokePhone`).

### 7.5 Main

- `ctx.phone = createPhoneServer({ getFiles: () => ctx.drawer ? ctx.drawer.list() : [], downloadsDir: path.join(app.getPath('downloads'), 'Vortex'), onUpload, onProgress, onStop })`
  (smoke: `downloadsDir` under the smoke userData). Only one server at a time.
- IPC (`registerIpcPhone()`): `vortex:phone-start (address|null)` → validates the address against
  `lanAddresses()` (or picks the first / `cfg.phoneAdapter`); **if `ctx.phone.running`, first
  `ctx.phone.stop('restart')`** (an adapter switch must never leave two servers or a failed second
  `listen`); `await ctx.phone.start({ host })`, `ctx.config.set({ phoneAdapter: host })`,
  `ctx.phoneOpen = true`, returns `{ ...getState(), qr: qrModules(url), adapters }`; no address →
  `{ error: 'no-lan' }`; listen error → `{ error: 'listen-failed' }`. `vortex:phone-stop` →
  `ctx.phoneOpen = false; ctx.phone.stop('user')`. `vortex:phone-adapters` → `{ adapters, chosen }`.
- `buildState()` adds `phone: phoneState()` (§1.2; `available: true` when the module loaded;
  `adapters` from `lanAddresses()` cached 30 s; `requests` from `getState()`; `error` the last start
  error or `'address-lost'`).
- **Address watch:** every 30 s while running main re-reads `lanAddresses()`; if the bound `host`
  is gone (new Wi-Fi, new DHCP lease) → `ctx.phone.stop('address-lost')` and the panel shows
  `phone.addressLost` instead of a dead QR.
- `onUpload(file)`: before `ctx.drawer.add([file])`, if `ctx.drawer.list().length >= 30`
  (`MAX_ITEMS`) count the eviction; after the batch (the 303) one `flashDrawer`-style line
  `drawer.evicted` with `{ n }` is sent to the renderer (`signalRenderer({ type: 'phone', phase: 'evicted', n })`).
  Then `signalRenderer({ type: 'phone', phase: 'upload-done', name })`; `scheduleBroadcast()`.
  `onProgress(p)`: `signalRenderer({ type: 'phone', phase: p.received === 0 ? 'upload-start' : 'upload-progress', ...p })`
  and `scheduleBroadcast()` (throttled by the module to 250 ms). `onStop(reason)`:
  `ctx.phoneOpen = false` unless `reason === 'restart'`; `signalRenderer({ type: 'phone', phase: 'stopped', reason })`,
  `scheduleBroadcast()`.
- **Lifetime.** The server stops on (a) `vortex:phone-stop`, (b) idle expiry, (c) `address-lost`,
  (d) `shutdown()` — and **not** on island collapse or `vortex:expanded`. `win.on('blur')`
  (L2148-2150) keeps its collapse; the phone panel survives it as hidden state (§7.6).
- `SETTABLE.phoneAdapter = (v) => v === null || (typeof v === 'string' && /^\d{1,3}(\.\d{1,3}){3}$/.test(v))`.
- Toast: `showToast(t('notify.phoneTitle'), t('notify.phoneBody', { name }))` on `upload-done` when
  `cfg.notifications` and not focus mode and not (expanded + focused). Sound in the renderer: `done`
  unless focus mode. No log line ever contains the URL or token (§7.3, §12).

### 7.6 Renderer

- The Drawer view gets a sub-panel `#phonePanel` (`.phone`, hidden by default) that replaces the
  drawer's tile area while open: left the QR (`#phoneQr`, an SVG built by `buildQr(modules)`), right
  `#phoneUrl` (monospace, selectable, `user-select: text`), `#phoneHint` (`phone.hint`: "Same Wi-Fi, open
  the link or scan the code"), `#phoneAdapter` (a `segmented` or, with > 3 adapters, a `<select
  class="input">`, hidden with one adapter), `#phoneUpload` (progress line + a thin `.phone__bar`
  while `upload.active`), `#phoneStatus` (idle countdown "Stops in 9:40" from `expiresAt`, errors
  `phone.noLan` / `phone.listenFailed` / `phone.stopped` / `phone.addressLost`; after 60 s with
  `state.phone.requests === 0` the quiet hint `phone.noRequestYet`, because when Windows Firewall
  blocks inbound on a "Public" network `listen()` succeeds and the phone simply times out), and a
  **Stop** button (`#phoneStop`, `btn btn--small`). The header chip `#chipPhone` becomes a toggle
  (`aria-pressed`, label `chip.phone` / `phone.close` while open) with
  `data-i18n-title="phone.hint"` (replacing `chip.phoneSoon`).
- `openPhone()`: `phoneOpen = true; renderDrawer(); call('phoneStart', chosen)` → on success store
  `phoneQr = res.qr`; on `{error}` show it in `#phoneStatus`. `closePhone()`: `phoneOpen = false;
  call('phoneStop')` — called **only** from the Stop button and from the header chip toggle.
  Collapsing the island (`setExpanded(false)`) and leaving the Drawer tab (`showView(other)`) do
  **not** call it: they merely hide the panel; `phoneOpen` stays true while `state.phone.running`,
  and re-entering the Drawer shows the panel again (with the QR from the last `phoneStart` result —
  `phoneQr` is kept until `stopped`). Adapter change → `phoneStart(address)` again (main restarts;
  the renderer ignores `stopped/restart`). `#drawerPhone` and `#drawerPhoneMini` (index.html L314,
  L325) call `openPhone()` and get `data-i18n-title="phone.hint"` (replacing `chip.phoneSoon`);
  `phoneSoon()` (L3675-3692), `phoneSoonTimer` (L298), the three `phoneSoon` click bindings
  (L4846-4848) and the `.is-soon` CSS (if nothing else uses it) are removed.
- **Compact pill while sharing:** `renderPill()` toggles a small `#pillPhone` glyph (a phone outline,
  placed like `#pillFocus`) while `state.phone.running`, with `aria-label` `phone.pillLabel`; the
  idle pill's spoken label gains that text too. `contextTab()` (L4490) returns `'drawer'` when
  `state.phone.running` (checked after the timer rule of §3.5), so a double-click on the pill lands
  on the panel.
- `onSignal` `type:'phone'`: `upload-done` → `statusFlash = { kind: 'phone', title: t('phone.received'), sub: oneLine(name, 60), mood: 'happy', until }`
  (only when `!expanded`, otherwise the panel line is enough), `Sound.play('done')` unless focus
  mode; `upload-start/progress` → `phoneUpload = { name, received, total }` and `renderDrawer()`;
  `evicted` → `flashDrawer(t('drawer.evicted', { n }))`; `stopped` → `phoneOpen = false; phoneQr = null`
  unless `reason === 'restart'`. The strip event comes from `stripEventFor`.
- `normalizeState` gets `phone: normPhone(src.phone)`.
- `renderDrawer()` (L3752-3773) toggles `dom.viewDrawer.classList.toggle('is-phone', phoneOpen)`
  and renders the panel from `state.phone` + local `phoneQr`/`phoneUpload`; `requestDrawerIcons` is
  skipped while the panel is open.
- Smoke hook: `__vortexTest.phonePanel(open, fakeQr)` opens the panel with a given modules object
  without calling main.

### 7.7 CSS (`/* ===== Phone share ===== */`, inserted before the Vivid block after the Screenshot section)

`.view--drawer.is-phone .drawer, .view--drawer.is-phone .drawer__foot { display: none; }` (the
`.view--drawer` itself stays the flex column it is; `#phonePanel` is the inner grid container, so
the `#secPermissions` insertion is unaffected); `.pill__phone { width: 12px; height: 12px; color: var(--dim); margin-left: 4px; }` (hidden
unless `state.phone.running`);
`.phone { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 10px 14px; align-items: start; padding: 2px 4px; }`;
`.phone__qr { width: 116px; height: 116px; padding: 6px; border-radius: 12px; background: #fff; }` (always
white with black modules so phones scan it in every theme; Classic 100 px); `.phone__qr svg { width: 100%; height: 100%; }`;
`.phone__url { font: 11.5px/1.3 var(--mono); color: var(--text); word-break: break-all; user-select: text; }`;
`.phone__bar { height: 3px; border-radius: 2px; background: var(--strip-idle); }`
`.phone__bar i { display: block; height: 100%; border-radius: inherit; background: var(--c-accent); transition: width 200ms linear; }`;
`.phone__status.is-warn { color: var(--c-amber); }`. Both sizes fit without scrolling (the Classic
view is 194 − 34 header − 34 dock ≈ 126 px: QR 100 px + padding).

### 7.8 Step 6 tests

- `test/multipart.test.js` (new): one file, two files, a field plus a file, CRLF vs LF, boundary
  split across chunks (feed byte by byte), `maxParts` → `too-many`, `maxFileBytes` → `too-large`,
  missing closing boundary → `malformed`, `parseContentType` with quoted/unquoted boundary and charset.
- `test/phone-share.test.js` (new, real `http` on `127.0.0.1` with port 0): `lanAddresses` filters
  internal/IPv6/169.254 from a fixed interfaces object; `sanitizeName` cases (path parts, reserved
  names, control chars, long names, empty); `uniqueName`; start returns a 32-hex token and a URL;
  wrong token → 404 with empty body; right token → page 200 with `Content-Security-Policy` and no
  `Access-Control-Allow-Origin`; `Accept-Language: tr` → Turkish title; download of a referenced file
  streams the bytes with `attachment` and UTF-8 filename; a dir, a missing file and an unknown id →
  404; `../` style id → 404 (regex); wrong `Host` header → 404 empty; a drawer entry whose file
  grew after `getFiles()` was cached downloads with the **live** size; a path that became a
  directory → 404; a 0-byte file → `Content-Length: 0`; a name `a"b;c\r\n.txt` yields a
  `Content-Disposition` without `"`, CR or LF in the ASCII part and a correct `filename*`; upload of
  two files lands in a temp downloads dir with sanitized unique names, `onUpload` called twice,
  `onProgress` called, response 303 with `?done=2`; two sequential uploads named `photo.jpg` land as
  `photo.jpg` and `photo (2).jpg`; two parallel POSTs → one 503; a chunked POST (no Content-Length)
  → 411; `sanitizeName`: U+202E removed, `run.lnk` → `run.lnk.txt`, `CON.txt` → `_CON.txt`; after an
  upload on a temp NTFS dir the `:Zone.Identifier` stream exists (skip the assertion when
  `fs.writeFileSync(p + ':Zone.Identifier', '')` throws EINVAL on that volume); an upload over
  `maxFileBytes` (use a small injected limit) → `.part` removed, `?error=too-large`; a request
  restarts the idle timer and idle expiry calls `onStop('idle')`; `stop()` during an active upload
  completes the upload first (`onUpload` then `onStop`); `stop()` makes the URL unreachable; no
  `console` output contains the token (spy on `console.log/warn/error`).
- `test/phone-page.test.js` (new): `escapeHtml`; the page contains no `<script`, no `http://`/`https://`
  other than the page's own relative links, and the file names escaped; EN and TR render the
  expected titles (compare with `phone.page.*` in the locale files).
- `test/shell.test.js`: `#phonePanel`, `#phoneQr`, `#phoneStop`, `#pillPhone` exist; `phoneSoon`
  no longer appears in island.js; `chip.phoneSoon` and `chip.soon` appear nowhere under `src/`
  (`grep chip.phoneSoon src/` empty — index.html L111/L314/L325 carried `data-i18n-title`, and
  test/i18n.test.js L48 would fail on a removed key); main.js contains no `vortex:expanded` →
  `phone.stop` coupling (`!ctx.expanded && ctx.phone` absent); `package.json` lists
  `qrcode-generator` under `dependencies` and nothing else new. **Pinned assertions to edit:** add
  `const PHONE_BRIDGE = ['phoneStart', 'phoneStop', 'phoneAdapters'];` to the deepEqual at L172;
  invoke count `49` → `52` at L278.

### 7.9 Step 6 smoke scenes

`smokePhone(lang, written)`: start the real server on `127.0.0.1` (not the LAN — smoke must not
depend on the network) through `ctx.phone.start({ host: '127.0.0.1' })`, fetch the page with
`Accept-Language` for the scene language and assert 200 + the localized title; POST a small
multipart body to `/u` and assert the file appears in `buildState().drawer.items[0]` and
`getStrip() === 'blue'`; fetch a wrong-token URL → 404. Pictures:

1. `phone-panel` (+ `-large`): the Drawer tab with the panel open via `__vortexTest.phonePanel(true, qrModules(url))`
   and, after `ctx.fake = smokeBaseline(lang)`,
   `ctx.fake.phone = { available: true, running: true, url, host: '192.168.1.24', port, adapters: [{ name: 'Wi-Fi', address: '192.168.1.24' }], chosen: '192.168.1.24', expiresAt: SMOKE_NOW + 9*60000 + 40000, requests: 3, upload: null, error: null }`.
2. `phone-upload`: the same with `upload: { active: true, name: lang === 'tr' ? 'tatil-fotoğrafı.jpg' : 'holiday-photo.jpg', received: 3_200_000, total: 8_400_000 }`.
3. `phone-no-lan`: `running: false, error: 'no-lan', adapters: []`.
4. `phone-pill`: compact pill with `ctx.fake.phone.running = true`; assert `#pillPhone` is visible
   and `__vortexTest.contextTab() === 'drawer'` (new hook returning `contextTab()`).

`delete ctx.fake.phone` before the real-server part and at the end. Then `ctx.phone.stop()`.
Counter: `+ 5`.

### 7.10 Step 6 files

Edits: `index.html` (panel markup, chip toggle, `#pillPhone`, the three `data-i18n-title="chip.phoneSoon"`
→ `"phone.hint"` at L111/L314/L325), `island.js`, `island.css`, `preload.js`
(`phoneStart`, `phoneStop`, `phoneAdapters`), `config.js` (`phoneAdapter`), `main.js`, `en.json`,
`tr.json` (remove `chip.phoneSoon`, `chip.soon`), `package.json` + `package-lock.json` (if not
done in the backend phase), `test/shell.test.js`, `README.md`. New: `src/main/multipart.js`,
`src/main/phone-share.js`, `src/main/phone-page.js`, `test/multipart.test.js`,
`test/phone-share.test.js`, `test/phone-page.test.js`.

---

## 8. STEP 4b (UI): nine tabs, hide-tabs setting, dock gear (global)

Done **as part of Step 4** (the last tab) or as its own small commit right after it — before the
screenshot step, so the dock is final when the Drawer header gains the camera chip.

- `TABS` per §1.4; dock order in index.html (L770-797): Home, Music, Notifications, Claude (Agents),
  Limits, Focus timer, Clipboard, Notes, Drawer. A small gear button `#dockSettings`
  (`icon-btn dock__gear`, `data-i18n-label="header.settings"`) sits at the **left** end of the dock
  (mirror of `.dock__vol` with `left: -2px`), opening Settings (`showView('settings')`); the `···`
  menu keeps its Settings entry too.
- Settings › General, after the Island size row: a column row `settings.hideTabs` with hint
  `settings.hideTabsHint` and a `.chips` grid `#hideTabs` of `button.pchip` checkboxes (§3.7; one
  per tab except Home; `role="checkbox"`, `aria-checked`, label = the tab's `tab.*` string, icon =
  the tab's icon): checked = hidden. Clicking toggles `changeSetting({ hiddenTabs })`. Settings
  itself cannot be hidden (there is no tab for it). `__vortexTest.scrollSettings('tabs')` →
  `rowOf('#hideTabs')` (new case in the island.js L5600-5618 list).
- Dock: `renderTabs()` sets `button.hidden = hiddenTabs.includes(tab) && panelView !== tab`.
  **Pixel budget (Classic, from island.css L3435-3439):** dock inner width 476 − 2 × 12 margin =
  452 px; `.dock__vol` is 26 px at `right: -2px` and the new gear mirrors it at `left: -2px`; with
  6 px breathing on each side the centred tab strip has 452 − 2 × (24 + 6) = **392 px**. Nine tabs at
  the current Classic sizes — 8 inactive × 30 px + 8 gaps × 3 px = 264 px, active capsule
  9 + 11 padding + 15 icon + 6 gap = 41 px + label — leave **87 px** for the active label; the longest
  label ("Notifications" / "Bildirimler") is ≤ 78 px at 11.5 px/600, so **no tab shrink is needed**.
  Keep `.dock .tabs__tab` as it is; only add a guard `.dock .tabs__tab[aria-selected="true"] .tabs__label { max-width: 110px; overflow: hidden; text-overflow: ellipsis; }`
  and `84px` in Classic (it must never trigger with the current strings). Large
  (L2846-2861: margin 14, tab 32/8, gap 4): 532 − 60 = 472 px budget, 8 × 32 + 8 × 4 + 43 = 331 →
  141 px of label room. The smoke dock check (`cut`, `overflow`, `overlap`, main.js L3407-3418) is
  extended with `overlapLeft: tabs[0].getBoundingClientRect().left < document.getElementById('dockSettings').getBoundingClientRect().right`
  and `labelCut: active label scrollWidth > clientWidth`, both failing the run, in both languages.
- `contextTab()` and signals that open a hidden tab (`openTab('notifications')` from a peek, the
  timer countdown → `focus`) still work: the view opens and its button shows while active.
- Tests: `test/config.test.js` — `hiddenTabs` default `[]`, `['home']` normalises to `[]`, unknown ids
  dropped, duplicates removed; `test/shell.test.js` — the existing limits test's `order` deepEqual
  (L361-362) becomes the nine-tab order `['home', 'music', 'notifications', 'claude', 'usage', 'focus', 'clipboard', 'notes', 'drawer']`
  (that assertion **is** the nine-tab test; do not add a duplicate), plus `#dockSettings`,
  `#hideTabs` and `.pchip` present.
- Smoke (in `smokeNotes` or its own `smokeTabs`): `tabs-hidden` (compact → expanded Home with
  `hiddenTabs: ['music', 'usage']` set for real; assert those buttons are `hidden` and the dock check
  passes) and `settings-tabs` (Settings scrolled to `#hideTabs`; `scrollSettings('tabs')`). Then
  restore `hiddenTabs: []`. Counter: `+ 2`.

---

## 9. New and changed EN/TR strings (all keys, both languages)

Add to `src/shared/locales/en.json` / `tr.json`. Remove `chip.phoneSoon` and `chip.soon` in Step 6.

### 9.1 Tabs, headers, settings (Steps 2–4, 7)

| key | EN | TR |
|---|---|---|
| `tab.focus` | Timer | Sayaç |
| `tab.clipboard` | Clipboard | Pano |
| `tab.notes` | Notes | Notlar |
| `head.focusA` | Focus | Odak |
| `head.focusB` | timer | sayacı |
| `head.clipboardA` | Clipboard | Pano |
| `head.clipboardB` | history | geçmişi |
| `head.notesA` | Quick | Hızlı |
| `head.notesB` | notes | notlar |
| `settings.hideTabs` | Hide tabs | Sekmeleri gizle |
| `settings.hideTabsHint` | Hidden tabs leave the bottom bar; Home and Settings always stay | Gizlenen sekmeler alt şeritten kalkar; Ana sayfa ve Ayarlar her zaman kalır |
| `settings.tabHidden` | {tab} hidden | {tab} gizli |
| `settings.tabShown` | {tab} shown | {tab} görünür |
| `settings.timerFocus` | Turn on focus mode while the timer runs | Sayaç çalışırken odak modunu aç |
| `settings.timerFocusHint` | Focus mode turns off again when the timer ends or is reset | Sayaç bitince ya da sıfırlanınca odak modu yeniden kapanır |
| `settings.clipboard` | Clipboard | Pano |
| `settings.clipAuto` | Clear unpinned items | Sabitlenmemiş öğeleri temizle |
| `settings.clipAutoHint` | Pinned items always stay | Sabitlenen öğeler her zaman kalır |
| `settings.clipAutoNever` | Never | Hiçbir zaman |
| `settings.clipAuto1h` | After 1 hour | 1 saat sonra |
| `settings.clipAuto24h` | After 24 hours | 24 saat sonra |
| `settings.clipAutoExit` | On exit | Çıkışta |
| `settings.captureKey` | Screenshot key | Ekran görüntüsü tuşu |
| `settings.captureKeyHint` | {key} saves the screen under the cursor to Pictures\Vortex | {key} imlecin olduğu ekranı Resimler\Vortex klasörüne kaydeder |
| `settings.captureOff` | Off. Click the box and press a key combination to turn it on | Kapalı. Açmak için kutuya tıkla ve bir tuş birleşimine bas |
| `settings.captureRecording` | Press keys… | Tuşlara bas… |
| `settings.captureOffBtn` | Off | Kapat |
| `settings.captureFailed` | The last screenshot failed: {error} | Son ekran görüntüsü alınamadı: {error} |
| `settings.captureAltGr` | Ctrl+Alt+{key} is also AltGr+{key} on Turkish keyboards; typing that character will take a screenshot instead. | Ctrl+Alt+{key} Türkçe klavyede AltGr+{key} ile aynı; o karakteri yazmak ekran görüntüsü alır. |
| `drawer.evicted` | {n} older entries left the Drawer to make room | Yer açmak için {n} eski kayıt Çekmece'den çıktı |

### 9.2 Timer (Step 2)

| key | EN | TR |
|---|---|---|
| `timer.start` | Start | Başlat |
| `timer.pause` | Pause | Duraklat |
| `timer.resume` | Resume | Devam |
| `timer.reset` | Reset | Sıfırla |
| `timer.hours` | Hours | Saat |
| `timer.minutes` | Minutes | Dakika |
| `timer.up` | Increase {label} | {label} artır |
| `timer.down` | Decrease {label} | {label} azalt |
| `timer.preset` | {n} min | {n} dk |
| `timer.end` | End: {time} | Bitiş: {time} |
| `timer.finishedAt` | Finished at {time} | {time} saatinde bitti |
| `timer.done` | Time's up | Süre doldu |
| `timer.doneSub` | {duration} timer finished | {duration} sayaç bitti |
| `timer.pillLabel` | Timer: {time} left | Sayaç: {time} kaldı |
| `timer.pausedLabel` | Timer paused: {time} left | Sayaç duraklatıldı: {time} kaldı |
| `notify.timerTitle` | Time's up | Süre doldu |
| `notify.timerBody` | Your {duration} timer has finished. | {duration} sayacın bitti. |

### 9.3 Clipboard (Step 3)

| key | EN | TR |
|---|---|---|
| `clip.search` | Search the clipboard | Panoda ara |
| `clip.pause` | Pause | Duraklat |
| `clip.resume` | Resume | Sürdür |
| `clip.pausedNote` | Paused: nothing is recorded until you resume | Duraklatıldı: sürdürene kadar hiçbir şey kaydedilmez |
| `clip.clearAll` | Clear all | Tümünü temizle |
| `clip.clearConfirm` | Click again to clear | Temizlemek için yeniden tıkla |
| `clip.copy` | Copy again | Yeniden kopyala |
| `clip.copied` | Copied | Kopyalandı |
| `clip.copyFailed` | Couldn't copy | Kopyalanamadı |
| `clip.pin` | Pin | Sabitle |
| `clip.unpin` | Unpin | Sabitlemeyi kaldır |
| `clip.pinned` | Pinned | Sabit |
| `clip.delete` | Delete | Sil |
| `clip.image` | Image | Görsel |
| `clip.screenshot` | Screenshot | Ekran görüntüsü |
| `clip.empty` | Nothing copied yet | Henüz bir şey kopyalanmadı |
| `clip.emptyHint` | Only things you copy while Vortex is running show up here. Windows' own Win+V history can't be read. | Burada yalnız Vortex açıkken kopyaladıkların görünür. Windows'un kendi Win+V geçmişi okunamaz. |
| `clip.emptyPrivacy` | Copying a password? Press Pause first. Copies from password managers are skipped automatically. | Parola mı kopyalayacaksın? Önce Duraklat'a bas. Parola yöneticilerinden kopyalananlar kendiliğinden atlanır. |
| `clip.noResults` | Nothing matches “{q}”. | “{q}” ile eşleşen bir şey yok. |

### 9.4 Notes (Step 4)

| key | EN | TR |
|---|---|---|
| `notes.placeholder` | New note… Enter saves, Shift+Enter adds a line | Yeni not… Enter kaydeder, Shift+Enter satır ekler |
| `notes.search` | Search notes | Notlarda ara |
| `notes.empty` | No notes yet | Henüz not yok |
| `notes.emptyHint` | Start a line with [ ] to make a checkbox. | Bir satırı [ ] ile başlatırsan onay kutusu olur. |
| `notes.edit` | Edit | Düzenle |
| `notes.editHint` | Esc cancels · Ctrl+Enter saves | Esc vazgeçer · Ctrl+Enter kaydeder |
| `notes.pin` | Pin | Sabitle |
| `notes.unpin` | Unpin | Sabitlemeyi kaldır |
| `notes.delete` | Delete | Sil |
| `notes.deleted` | Note deleted | Not silindi |
| `notes.undo` | Undo | Geri al |
| `notes.check` | Mark as done | Yapıldı olarak işaretle |
| `notes.uncheck` | Mark as not done | Yapılmadı olarak işaretle |
| `notes.updated` | Edited {time} | {time} düzenlendi |
| `notes.noResults` | No note matches “{q}”. | “{q}” ile eşleşen not yok. |

### 9.5 Screenshot (Step 5)

| key | EN | TR |
|---|---|---|
| `shot.button` | Take a screenshot | Ekran görüntüsü al |
| `shot.saved` | Screenshot saved | Ekran görüntüsü kaydedildi |
| `shot.failed` | Couldn't take a screenshot | Ekran görüntüsü alınamadı |

### 9.6 Phone share (Step 6)

| key | EN | TR |
|---|---|---|
| `chip.phone` (unchanged) | Phone | Telefon |
| `phone.title` | Phone | Telefon |
| `phone.hint` | Same Wi-Fi: scan the code or open the link on your phone | Aynı Wi-Fi'da: kodu okut ya da bağlantıyı telefonunda aç |
| `phone.adapter` | Network | Ağ |
| `phone.stop` | Stop | Durdur |
| `phone.close` | Close the phone panel | Telefon panelini kapat |
| `phone.stopsIn` | Stops in {time} if nothing happens | Bir şey olmazsa {time} sonra durur |
| `phone.stopped` | Sharing stopped | Paylaşım durdu |
| `phone.noLan` | No Wi-Fi or Ethernet address was found. Connect this PC to the same network as your phone and try again. | Wi-Fi ya da Ethernet adresi bulunamadı. Bu bilgisayarı telefonunla aynı ağa bağla ve yeniden dene. |
| `phone.listenFailed` | The share couldn't start. Windows Firewall may be blocking Vortex. | Paylaşım başlatılamadı. Windows Güvenlik Duvarı Vortex'i engelliyor olabilir. |
| `phone.addressLost` | The PC's network address changed. Open the panel again. | Bilgisayarın ağ adresi değişti. Paneli yeniden aç. |
| `phone.noRequestYet` | No phone has connected yet. If Windows Firewall asked about Vortex, choose Allow; on a "Public" network inbound connections may be blocked. | Henüz telefon bağlanmadı. Windows Güvenlik Duvarı Vortex'i sorduysa İzin ver'i seç; "Genel" ağda gelen bağlantılar engellenmiş olabilir. |
| `phone.pillLabel` | Phone sharing on | Telefon paylaşımı açık |
| `phone.uploading` | Receiving {name} · {pct}% | {name} alınıyor · %{pct} |
| `phone.received` | File received | Dosya alındı |
| `phone.receivedCount` | {n} files received | {n} dosya alındı |
| `notify.phoneTitle` | File from your phone | Telefondan dosya geldi |
| `notify.phoneBody` | {name} is in the Drawer. | {name} Çekmece'de. |
| `phone.page.title` | Vortex · {host} | Vortex · {host} |
| `phone.page.files` | Files on the PC | Bilgisayardaki dosyalar |
| `phone.page.noFiles` | The Drawer is empty. | Çekmece boş. |
| `phone.page.download` | Download | İndir |
| `phone.page.send` | Send to the PC | Bilgisayara gönder |
| `phone.page.choose` | Choose files | Dosya seç |
| `phone.page.upload` | Upload | Yükle |
| `phone.page.limits` | Up to {files} files, {mb} MB each | En çok {files} dosya, her biri {mb} MB |
| `phone.page.done` | {n} file(s) sent. They are in the Drawer. | {n} dosya gönderildi. Çekmece'de duruyor. |
| `phone.page.errorTooLarge` | A file was too large. | Bir dosya çok büyüktü. |
| `phone.page.errorTooMany` | Too many files at once. | Tek seferde çok fazla dosya. |
| `phone.page.errorFailed` | The upload failed. Try again. | Yükleme başarısız oldu. Yeniden dene. |
| `phone.page.errorBusy` | Another upload is running. Try again in a moment. | Başka bir yükleme sürüyor. Birazdan yeniden dene. |
| `phone.page.footer` | This page works only on your network and only while sharing is on in Vortex. | Bu sayfa yalnız senin ağında ve Vortex'te paylaşım açıkken çalışır. |

### 9.7 Misc

| key | EN | TR |
|---|---|---|
| `strip.label` | Status line: {state} | Durum çizgisi: {state} |
| `strip.idle` | nothing new | yeni bir şey yok |
| `strip.green` | an agent finished | bir ajan işini bitirdi |
| `strip.red` | an agent hit an error | bir ajan hata verdi |
| `strip.blue` | a new message or file | yeni bir mesaj ya da dosya |
| `strip.amber` | waiting for your OK | onayını bekliyor |
| `strip.accent` | the timer finished | sayaç bitti |

(`strip.*` are used for the pill's `aria-label` suffix in `renderPill` so screen readers hear the
strip state; the strip itself is `aria-hidden`.)

---

## 10. Integration order

### Phase A: backend modules (new files only; the sole existing-file changes are `package.json`/`package-lock.json` for the dependency and the `phone.page.*` rows added to `en.json`/`tr.json` by the phone-page module)

Parallel-safe. Each module ships with its test and must pass `node --test test/<name>.test.js` alone.

| Module | Spec | Test |
|---|---|---|
| `src/shared/strip-events.js` | §2.2 | `test/strip-events.test.js` |
| `src/main/timer.js` | §3.2 | `test/timer.test.js` |
| `src/main/clipboard.js` | §4.2 | `test/clipboard.test.js` |
| `src/main/notes.js` + `src/shared/notes-format.js` | §5.2 | `test/notes.test.js`, `test/notes-format.test.js` |
| `src/main/screenshot.js` + `src/shared/accel.js` | §6.2, §6.4 | `test/screenshot.test.js`, `test/accel.test.js` |
| `src/main/multipart.js` | §7.2 | `test/multipart.test.js` |
| `src/main/phone-share.js` + `src/main/phone-page.js` | §7.3, §7.4 | `test/phone-share.test.js`, `test/phone-page.test.js` |
| dependency | `npm install qrcode-generator@1.4.4 --save-exact` (`package.json`, `package-lock.json`) | `test/shell.test.js` later |

`phone-page.js` reads the locale keys `phone.page.*` (§9.6) through a built key
(`'phone.page.' + name`, §7.4), so the rows must exist in both locale files from the module's first
commit: the Phase A phone-page commit adds them to `en.json` and `tr.json` (both languages, parity
test). test/i18n.test.js scans `src/main/**` for `t('…')` calls **and** dotted string literals
(L47-49); a module that spelled `'phone.page.title'` as a literal before the rows existed would fail
`npm test`. Phase A modules never call anything named `t(`.

### Phase B: UI steps, strictly sequential (each edits shared files)

| Step | Feature | Shared files edited | New locale keys |
|---|---|---|---|
| 1 | Strip + right-click (§2) | `index.html`, `island.js`, `island.css`, `sessions.js`, `notifications.js`, `main.js`, `en.json`, `tr.json`, `test/sessions.test.js`, `test/notifications.test.js`, `test/shell.test.js`, `README.md` | `strip.*` (§9.7) |
| 2 | Timer (§3) | `index.html`, `island.js`, `island.css`, `sound.js`, `preload.js`, `config.js`, `main.js`, `en.json`, `tr.json`, `test/config.test.js`, `test/shell.test.js`, `README.md` | §9.1 timer rows, §9.2 |
| 3 | Clipboard (§4) | `index.html`, `island.js`, `island.css`, `preload.js`, `config.js`, `main.js`, `en.json`, `tr.json`, `test/config.test.js`, `test/shell.test.js`, `README.md` | §9.1 clipboard rows, §9.3 |
| 4 | Notes + nine tabs (§5, §8) | `index.html`, `island.js`, `island.css`, `preload.js`, `config.js` (hiddenTabs), `main.js`, `en.json`, `tr.json`, `test/config.test.js`, `test/shell.test.js`, `README.md` | §9.1 tabs rows, §9.4 |
| 5 | Screenshot (§6) | `index.html`, `island.js`, `island.css`, `preload.js`, `config.js`, `main.js`, `en.json`, `tr.json`, `test/config.test.js`, `test/shell.test.js`, `README.md` | §9.1 capture rows, §9.5 |
| 6 | Phone (§7) | `index.html`, `island.js`, `island.css`, `preload.js`, `config.js`, `main.js`, `en.json`, `tr.json`, `test/shell.test.js`, `README.md`, (`package.json`/lock if Phase A skipped it) | §9.6 minus the `phone.page.*` rows Phase A added, plus `drawer.evicted` (and remove `chip.phoneSoon`, `chip.soon`) |
| 7 | Release (§11) | `package.json`, `package-lock.json`, `test/version.test.js`, `README.md`, `main.js` (counter comment) | — |

Within `island.js` each step adds its code in its own clearly titled section (`// ---------- timer ----------`
etc.) and touches shared functions only at the named hooks: `normalizeState`, `computeMode`,
`renderPill`/`renderIdlePill`/`renderClaudePill`, `renderPanel`, `setExpanded`, `showView`,
`contextTab`, `onSignal`, `bindEvents` (incl. the document Escape handler, §5.4), `closePopovers`/
`closeMenu` (§2.1), `resetTest`, `installTestHooks` (`forcePill`, `scrollSettings`), `TABS`/
`HEAD_NAMES`/`VIEWS`. Within `main.js`: the L11 `electron` destructure, `buildState`, `start`,
`shutdown`, `registerIpc` (one `registerIpcX()` per feature), `SETTABLE`, `setSettings` (the
`opts.fromTimer` hook, §3.4), `startServices`/`watchPower`, the smoke runner (`runSmoke` list +
counter) and `demoApi` (expose nothing new unless the demo needs it). Within `island.css`: new
titled sections go before the Vivid block; Vivid/Formal overrides go inside their blocks as scoped
rules (ground rule "CSS placement"). Within `test/shell.test.js`: the bridge arrays, the invoke
count and the dock `order` are edited in the step that changes them (§3.9, §4.7, §5.6, §6.6, §7.8):
32 → 37 → 42 → 48 → 49 → 52 invoke channels.

---

## 11. Release checklist (Step 7)

### 11.1 Version bump 0.6.0

- `package.json` `"version": "0.6.0"`; `package-lock.json` top-level `"version"` **and**
  `packages[""].version` (both `0.6.0`; run `npm install --package-lock-only` after editing
  package.json to let npm rewrite it).
- `test/version.test.js` pins the version: change the test name and `assert.equal(pkg.version, '0.6.0')`.
- `hook-server.js` reads the version from package.json (`/vortex-health` → `0.6.0`), nothing to do.
- NSIS artifact name follows (`Vortex-Setup-0.6.0.exe`); `npm run dist` once, verify
  `dist/win-unpacked/resources/app.asar` contains `node_modules/qrcode-generator/qrcode.js`.
- README "Çalıştırma / Run" unchanged; add the 0.6 sections (§11.4) and the spec link
  `[docs/SPEC-v0.6.md](docs/SPEC-v0.6.md)`.

### 11.2 Smoke counter

main.js L3776-3784: the formula becomes
`(37 + 12 + 2 + 7 + 4 + 4 + 2 + 2 + 2 + 1 + 5 + 4 + 5 + 4 + 3 + 2 + 5 + 2) * SMOKE_LANGS.length = 206`
with the comment extended: "the 4 strip scenes, the 5 timer scenes (one in Large), the 4 clipboard
scenes (one in Large), the 3 notes scenes (one in Large), the 2 screenshot scenes, the 5 phone
scenes (one in Large) and the 2 tab scenes". Each step adds its own term when it lands (the run fails
otherwise), so by Step 6 the literal is already 206.

`EXPECTED_TABS` ends at 9; `runSmoke` calls, in order after `smokePace`: `smokeStrip`, `smokeTimer`,
`smokeClipboard`, `smokeNotes` (+ tabs), `smokeScreenshot`, `smokePhone`.

### 11.3 Final checks

- `npm test` green (incl. test/theme.test.js); `npx electron . --smoke=smoke-out-release` green
  (206 PNGs); open a handful in both languages and both themes (`strip-formal`, `strip-red-formal`,
  `timer-tab-large`, `timer-pill-working`, `clipboard-tab`, `notes-tab`, `phone-panel`,
  `phone-pill`), look for cut labels in the Classic dock.
- `git status` shows no smoke folders; `git log` shows one commit per step with the attribution line.

### 11.4 README sections (TR text, EN headers, like the existing bullets)

Add under "Çalıştırma / Run", one bullet each, in this order:

- **Sağ tık ve durum çizgisi**: sağ tık adayı açar/kapatır; kapalı adanın alt kenarındaki ince
  çizgi ada kapalıyken olanları renkle söyler (yeşil bitti, kırmızı hata, mavi yeni mesaj/dosya,
  kehribar onay bekliyor, vurgu rengi sayaç bitti); ada açılınca ya da 30 sn sonra siler. Odak modu
  sesi susturur, çizgiyi değil.
- **Odak sayacı**: alt şeritteki Odak sekmesi; saat/dakika tekerleği, 5/15/25/50 dk, Başlat/Duraklat/
  Devam, Sıfırla, bitiş saati; kapalı adada kalan süre ve Lumo'nun çevresinde ilerleme halkası; bitince
  üç kez alarm, "Süre doldu", Windows bildirimi (odak modunu geçer); Ayarlar › Genel'de "Sayaç
  çalışırken odak modunu aç". Durum `timer.json` dosyasında saklanır, yeniden açılışta sürer.
- **Pano**: Vortex açıkken kopyalananlar (metin ve görsel) `clipboard.json` ve `clipboard\` klasöründe;
  100 öğe / 20 görsel; tıkla → yeniden kopyalar; sabitle, sil, Duraklat, Tümünü temizle; Ayarlar ›
  Pano'da otomatik temizleme (hiç / 1 sa / 24 sa / çıkışta). Win+V geçmişi okunmaz; parola
  kopyalarken Duraklat (parola yöneticilerinin işaretlediği kopyalar zaten atlanır; Duraklat
  kalkınca panoda duran şey kaydedilmez). Hiçbir şey bilgisayardan çıkmaz.
- **Notlar**: Enter kaydeder, Shift+Enter satır; tıkla → yerinde düzenle (Esc vazgeç, Ctrl+Enter
  kaydet); `[ ]` / `[x]` satırları onay kutusu; sabitle, sil (5 sn geri al). Düz metin, `notes.json`.
- **Ekran görüntüsü**: Ctrl+Alt+S (Ayarlar › Genel'den değiştirilir ya da kapatılır) imlecin olduğu
  ekranı `Resimler\Vortex\Ekran-YYYY-AA-GG-SSDDss.png` olarak kaydeder, panoya koyar (Pano sekmesinde
  "Ekran görüntüsü" olarak görünür) ve Çekmece'ye ekler; Çekmece başlığındaki kamera düğmesi de aynı
  işi yapar. **Bu sürümde alan seçimi yok**; tüm ekran alınır. Çekmece son 30 dosyayı tutar; eski
  kayıtlar listeden düşer, dosyalar diskte kalır.
- **Telefondan dosya**: Çekmece'de Telefon → QR kod ve bağlantı; aynı ağdaki telefon çekmecedeki
  dosyaları indirir, dosya yükler (en çok 10 dosya, her biri 200 MB, tek seferde bir yükleme;
  `İndirilenler\Vortex\` klasörüne iner ve Çekmece'ye eklenir). Yüklenen dosyalar internetten
  indirilmiş gibi işaretlenir (SmartScreen uyarır; kısayol türü uzantılara `.txt` eklenir).
  Paylaşım Durdur'a basınca, 10 dk hareketsizlikte ya da ağ adresi değişince durur; ada kapanınca
  durmaz, kapalı adada küçük telefon simgesi görünür. Adres rastgele 128 bitlik anahtar taşır,
  başka yollar 404; adres hiçbir günlüğe yazılmaz. Windows Güvenlik Duvarı ilk seferde sorabilir;
  "Genel" ağda gelen bağlantılar engellenmiş olabilir.
- **Sekmeler**: alt şeritte dokuz sekme + dişli; Ayarlar › Genel › Sekmeleri gizle (Ana sayfa ve
  Ayarlar gizlenemez).

Development: the smoke command comment becomes "206 ekran görüntüsü / 206 screenshots".

---

## 12. Security rules (summary for auditors)

**Clipboard (F3, F5).** Content never leaves `userData` and the system clipboard; the renderer sees
previews (≤ 200 chars) and, on request, 32 px thumbnails only; copies flagged by password managers
(`ExcludeClipboardContentFromMonitorProcessing` and friends) are never recorded; resuming after
Pause never records what was already on the clipboard; no logging of content (`console.*` may name
counts and ids, never text); `clipboardPaused` stops recording entirely; auto-clear and "on exit" remove
unpinned items; images are PNGs owned by the user in `userData/clipboard/`; deleting an item unlinks
its PNG. Copy-back marks the hash so the poller does not re-record Vortex's own write.

**Phone server (F6).** Binds the chosen LAN IPv4 only (never `0.0.0.0`), random port, 128-bit token
compared in constant time, exact `Host` header required, 404 (empty) for any other path/token/method/
host, no directory listing, only drawer-referenced regular files are downloadable (ids validated by
regex; **size and type are taken from the open file descriptor via `fstat`, never from the drawer
snapshot**, so a swapped directory/junction is refused and a changed file streams its live size),
`Content-Disposition` ASCII part stripped of `"`, `;`, CR/LF and non-ASCII, uploads land only in
`Downloads\Vortex\` with sanitized basenames (no path separators, no reserved names, bidi/zero-width
characters removed, shell-executed shortcut types `.lnk/.url/.scf/.library-ms/.settingcontent-ms/
.pif/.website/.desklink/.hta` get `.txt`), **uploads carry the Mark-of-the-Web (`Zone.Identifier`
ZoneId=3)**, random `.part` temp names, final names claimed with `O_EXCL`, one upload at a time (503),
chunked bodies refused (411), `.part` temp files cleaned on failure, limits 10 files × 200 MB,
`Content-Length` checked before reading, idle stop after 10 min of no request/byte, stop on Stop
button / address change / quit (in-flight uploads finish first), no CORS, `no-store`, `nosniff`,
strict CSP, no scripts in the page, all dynamic text HTML-escaped. The URL and token are never
logged or written to any file; the page never shows the token except in its own relative links.

**Screenshot (F5).** Saves only to `Pictures\Vortex\`, never overwrites (unique names), the island
hides itself first, the file path reaches the renderer only as a basename, no toast with content.

**Timer (F2), Notes (F4).** Local JSON files only; notes text is validated and control characters
stripped; ids are 12-hex and validated on every IPC call.

**Right-click (F1).** `preventDefault` on `contextmenu` for the island and the transparent page,
except inside text inputs where Chromium's own menu stays.

---

## 13. Open risks and decisions for the main agent and Batu

1. **Clipboard polling cost.** `readText`/`availableFormats` are cheap; for images the poller
   compares a 64 px bitmap key per tick and encodes a PNG only for a new key (§4.3), so a screenshot
   sitting on the clipboard costs one small resize every 700 ms. If CPU still shows up, raise
   `POLL_MS` to 1000 (one constant).
2. **Timer vs music on the pill.** A running timer hides the music pill (the track is still on Home
   and the Music tab). If Batu dislikes this, swap the two lines in `computeMode` (§2.4).
3. **Right-click on the Windows desktop beside the island** is unaffected: the window is
   click-through outside the island shape, so the desktop menu still appears there.
4. **Screenshot of a secondary display** depends on `desktopCapturer` returning one source per
   display with `display_id`; when it does not and more than one display exists, the capture is
   reported as `display-mismatch` (strip red, Settings hint) rather than silently saving the wrong
   screen (§6.2). `desktopCapturer` renders every screen source at the requested thumbnail size, so a
   shot on a multi-4K setup takes a few hundred ms. `PrintScreen` alone is usually owned by Windows
   11's Snipping Tool and registers as `taken`.
5. **Phone share and Windows Firewall.** The first listen on a LAN address may trigger the firewall
   prompt for Electron; the panel shows `phone.listenFailed` only when `listen` itself fails. Mobile
   browsers may warn about plain HTTP; the page is served over the LAN only and holds no secrets.
6. **`qrcode-generator` is the only new dependency** (MIT, ~40 KB, zero deps). The QR holds a
   ~60-char URL comfortably at version 0 (auto) / level M.
7. **Nine tabs in Classic.** The pixel budget in §8 shows nine tabs fit at the current sizes with
   87 px for the active label (longest label ≤ 78 px); the smoke dock check now also guards the
   gear side and the label width, so no string shortening fallback is planned.
8. **Focus mode and sounds.** The owner's rule "focus mutes sounds but the strip still changes" is
   applied everywhere except the timer end and permission requests, which always sound and toast.
9. **Smoke count grows from 156 to 206.** Each step updates the literal formula and its comment, or
   `npx electron . --smoke` fails.
10. **Config file grows** by six keys with safe defaults; older builds ignore them.
11. **Strip hold time (owner question).** The owner fixed "30 s or until opened". A user who steps
    away for two minutes comes back to an idle strip — the one case the strip exists for. The
    reviewers recommend "hold until the island is opened, with a 10-minute ceiling"
    (`STRIP_HOLD_MS = 600000`). The spec keeps 30 s; Batu decides, and only the constant, its test
    and the README sentence change.
12. **Strip colours and colour-blind users.** Timer uses a dedicated white (`--strip-timer`) instead
    of the accent (which collides with blue in Vivid and Calm); red is dashed, green solid, so error
    and done differ by shape; the pill `aria-label` names the state (§9.7).
13. **Drawer cap of 30 (owner question).** Screenshots and phone uploads go through `drawer.add`,
    which drops the oldest reference past 30 (`MAX_ITEMS`, drawer.js L12). The spec keeps 30 and
    tells the user (`drawer.evicted`, README). If Batu prefers, raise `MAX_ITEMS` to 60 and update
    test/drawer.test.js in the same commit.
14. **`clipboardAutoClear` default (owner question).** The owner said "default never". The reviewers
    recommend `'24h'` because `clipboard.json` otherwise keeps everything copied, in plaintext,
    forever. The spec keeps `'never'`; a one-line config default change if Batu agrees.
15. **Right-click collapse surface.** The owner said "anywhere on the island". Kept, with two
    narrowings: inputs/textareas keep Chromium's menu, and a right-click that just dismissed a
    popover/menu (< 400 ms) does not also collapse (§2.1). If users expect a context menu on list
    rows later, limit the collapse to `#panelHeader`/`#pill` then.
16. **Phone panel vs island collapse.** "Server runs only while the panel is open" is implemented as
    a logical panel state that survives the island collapsing (main collapses on every blur, L2148),
    because otherwise the QR disappears the moment the user touches the phone. Closing = Stop /
    chip toggle / idle / address change / quit (§7.1, §7.5). Batu can confirm this reading.


---

## 14. Review notes (reviewer findings and what the spec did with them)

Line numbers re-checked against the `219dbcb` tree while revising (island.css L4571/L4856/EOF 5099;
theme.test.js L151-154/L174-180; shell.test.js L123-130/L172/L278/L361-362; island.css L2347-2351;
island.js L2134/L4906-4916/L4929-4934/L5521/L5550-5553/L5600-5618; main.js L11/L711-719/L2148-2150/
L344; sessions.js L404-407/L453-456; drawer.js L12/L107/L188/L273).

| # | Finding | Decision |
|---|---|---|
| 1 | New CSS sections after Formal break theme.test.js | **Applied.** Ground rule "CSS placement"; §2.5, §3.7, §4.6, §5.5, §6.5, §7.7 moved before the Vivid block; Vivid/Formal overrides inside their blocks as scoped rules. |
| 2 | shell.test.js pins preload keys, 32 invokes, 6-tab order | **Applied.** Exact edits listed per step (§3.9, §4.7, §5.6, §6.6, §7.8); sequence 32→37→42→48→49→52 (42 not 41 because `clipboardThumb` was added, finding 25); §8 states the L361 assertion is the nine-tab test. |
| 3 | Clipboard header chips hidden by the data-for CSS | **Applied.** §4.6 extends the L2347-2351 rule. |
| 4 | `.view--focus` grid broken by `#secPermissions` insertion | **Applied.** §3.5/§3.7: flex view + inner `#timerBox.timer` grid; §4.4/§5.4 say the lists follow the permissions slot. |
| 5 | Phase A `t()` calls / Step 1 "no locale keys" contradiction | **Applied (a: Phase A adds `phone.page.*` rows; built key, no `t(`; b: §2.9 adds `strip.*`).** Note: the i18n test also scans dotted literals, so the built-key rule is mandatory. |
| 6 | `chip.phoneSoon` left in three `data-i18n-title` attributes | **Applied.** §7.6/§7.10 → `phone.hint`; `openPhone()` on the two view buttons; `phoneSoonTimer` removed; §7.8 grep check. |
| 7 | `idle_prompt` turns the strip blue after every finished turn | **Applied.** §2.6 excludes `idle_prompt` (final message = Stop → green); §2.7 positive case `elicitation_dialog`. |
| 8 | Strip relies on the suppressed `peek` outside focus mode | **Applied.** `onNotificationArrive` always sends the `strip` signal; `stripEventFor('notification')` → null. |
| 9 | Stored amber outlives the answered permission | **Applied** (option 1: `permission` → null; live pending paints amber). |
| 10 | `nativeImage` redeclared | **Applied.** `clipboard, desktopCapturer` join the L11 destructure. |
| 11 | Test hooks `forcePill('status')`, `scrollSettings` cases | **Applied.** §1.5, §4.5, §6.7, §8. |
| 12 | `.chip` is a label style, not a button | **Applied.** `button.pchip` defined in §3.7, used by §3.1 and §8. |
| 13 | `tab.focus` "Timer" vs "Focus timer" | **Applied.** `tab.focus` = Timer / Sayaç; heads unchanged (§1.4, §3.1, §9.1). |
| 14 | §6.4 wording; `clockOverride`; `ctx.fake` lifecycle | **Applied.** §6.4 "second row after the Shortcut row"; smoke sections use `smokeTestHook('setNow')` and set/delete `ctx.fake.<block>` explicitly. |
| 15 | Wheel-picker step references a non-existent 40 px volume rule | **Applied.** §3.5 specifies normalisation, accumulation, 40 px per step, reset on direction change. |
| 16 | `pressKey` only dispatches keydown | **Applied.** §5.4 keydown handler reads `value`; §5.7 sets the value first. |
| 17 | Drawer cap of 30 unmentioned | **Applied** (keep 30, say so in §6.1/§7.1/README; owner question §13.13). |
| 18 | `MAX_MS`/`durationText` imports unstated | **Applied.** §3.2 exports, §3.3/§3.4 imports. |
| 19 | Phone share stops on every blur/collapse | **Applied** with one reading of the owner's rule: "panel open" is a logical state that survives island collapse (Stop/chip/idle/quit end it); pill glyph, `contextTab`, `stop()` deferred during an upload. The reviewer's `win.on('blur')` skip was **not** adopted (the island still collapses on blur; the server simply does not care), which is simpler and keeps the island's existing behaviour. Owner confirmation in §13.16. |
| 20 | Download uses the drawer's cached size/missing | **Applied.** fd + `fstat` + live size, `Accept-Ranges: none`, early-end destroy, tests, §12. |
| 21 | Uploads without Mark-of-the-Web; shell-executed extensions; bidi | **Applied.** bidi/zero-width removal, NFC, `SHELL_EXEC_EXT` → `.txt`, `Zone.Identifier` ADS, tests, §12, README. |
| 22 | Chunked bypass, concurrent clobber, slow uploads idle out | **Applied.** 411, one-upload-at-a-time 503 + `errorBusy`, random `.part`, `wx` claim loop, `touch()` per chunk. |
| 23 | Host check, no URL/token logging, Content-Disposition fallback | **Applied.** §7.3, §7.5, §12, tests. |
| 24 | Password-manager copies recorded; re-record after Pause | **Applied** (`SENSITIVE_FORMATS`, try/catch, prime-only tick, `clip.emptyPrivacy` sentence). `clipboardAutoClear` stays `'never'` per the owner; question kept in §13.14. |
| 25 | PNG re-encoded every 700 ms; unbounded image bytes | **Applied.** 64 px bitmap key, lazy `png()`, `MAX_IMAGE_BYTES`/`MAX_IMAGE_PIXELS`, tests. |
| 26 | Notes text and thumbnails broadcast in every state | **Applied.** `MAX_NOTES = 200`, `MAX_TEXT = 4 KB`; `thumb` out of state, `clipboardThumb` IPC, 32 px JPEG ≤ 6 KB (reviewer said ≤ 4 KB; 6 KB keeps the JPEG quality usable at 32 px, the renderer caches it anyway). |
| 27 | Esc in the notes textarea collapses and blur-saves; IME Enter | **Applied.** §5.4 keyboard rules; shell test for `isComposing`. |
| 28 | Right-click meant to dismiss a popover collapses the island | **Applied** (400 ms `popoverClosedAt` guard). The "header/pill only" collapse surface is **rejected**: the owner fixed "anywhere"; recorded as §13.15 for later. |
| 29 | Strip colours collide; red vs green for colour-blind users | **Applied.** `--strip-timer` white, dashed red, `strip-red-formal` scene, `aria-label`, §13.12. |
| 30 | Sleep/hibernate, late alarm, negative pause | **Applied.** `check()`, 30 s safety interval, clamp, `late` in the signal, renderer late path, tests. |
| 31 | Focus-mode restore ignores a manual toggle | **Applied.** `setSettings(partial, { fromTimer })` clears `focusRestore`; shell check. |
| 32 | Accelerator recorder on `e.key` breaks on TR-Q; Win combos | **Applied.** `e.code` mapping, `metaKey` → null, AltGr hint `settings.captureAltGr`, PrintScreen note, tests. |
| 33 | Nine-tab dock maths; 60 px label cap would truncate "Bildirimler" | **Applied.** §8 budget (392 px strip, 87 px label room), no tab shrink, guard-only ellipsis at 84/110 px, gear-side and label smoke checks; §13.7 fallback dropped. |
| 34 | `transition: background` on a conic-gradient does not animate | **Applied.** `@property --timer-pct` + `transition: --timer-pct`. |
| 35 | Strip coloured while expanded; 30 s too short | **Partially applied.** `setStrip` returns early while expanded (applied). The hold stays 30 s because the owner fixed it; the 10-minute recommendation is an owner question in §13.11. |
| 36 | Formal idle underline; `--strip-idle` shared with the ring track | **Partially applied.** `--ring-track` split out (applied). `--strip-idle: transparent` is **rejected**: the owner asked for a subtle neutral idle line ("Idle: subtle neutral (low-alpha foreground)"). |
| 37 | Phone restart on adapter change, address loss, firewall silence | **Applied.** `stop('restart')` before start, 30 s address watch + `phone.addressLost`, `phone.noRequestYet` after 60 s with `requests === 0`. |
| 38 | Drawer eviction on a 10-file upload | **Applied** (`drawer.evicted` once per batch, uploads listed for download; raising `MAX_ITEMS` is §13.13). |
| 39 | Screenshot: all displays rendered, silent wrong-display fallback, string equality of accelerators | **Applied.** `display-mismatch` instead of the fallback on multi-monitor, `accelLabel` comparison, `shotBusy` in the same `finally`, visibility check. The per-display `thumbnailSize` is already what §6.2 asked; the all-sources cost is noted in §6.2/§13.4 (API limitation). |
| 40 | Notes `toggleLine` index race; unvalidated restore timestamps | **Applied.** `expectedUpdatedAt` → `{ error: 'stale' }`; restore sanitisation; tests. |
| 41 | A running agent hides the countdown | **Applied.** `renderClaudePill` appends the remaining time to `#pillSub`; ring set regardless of mode; `timer-pill-working` scene. |

Smoke counter after these changes: 206 (§11.2). Invoke channels: 52. New locale keys: see §9
(Step 1 now adds `strip.*`; `settings.captureAltGr`, `drawer.evicted`, `phone.addressLost`,
`phone.noRequestYet`, `phone.pillLabel`, `phone.page.errorBusy` are new since the first draft;
`tab.focus` changed to Timer / Sayaç).
