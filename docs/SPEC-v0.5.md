# Vortex 0.5: renewals, pace, history chart, countdown, launch summary, Vivid theme

This spec is the single source of truth for the 0.5 implementers. docs/SPEC.md, docs/SPEC-v0.2.md and
docs/SPEC-v0.4.md still apply wherever this file says nothing new. Line numbers below refer to the
files at commit `9c3dedc` (v0.4.0) and were checked against the real files while writing this.

## Batu's request

The request that triggered this release, in Batu's own words:

> "bide fable kulanım var onuda gözüksun claude code fabler var haftalık oda gözüksün"

What it means, together with the feature list he picked afterwards:

- He wants to **see his Claude Code usage** (the model he works with is Claude Fable) and especially
  the **weekly window**: when it renews, how fast it is being used, and a reminder before it renews.
- The eight features chosen for 0.5, all required:
  - **F1 Renew times** on every window (absolute and relative) and in the pill tooltip.
  - **F2 Renew alerts** for the weekly window (2 and 1 days before, configurable) and an optional
    5-hour "renews in 1 hour" alert.
  - **F3 Usage history + pace estimate** ("at this pace it lasts until renewal, ~22 % to spare").
  - **F4 7-day chart** on the Limits page.
  - **F5 Renew celebration** (Lumo wakes up happy, a short sound, an island card).
  - **F6 Closed-island countdown** as a new choice next to the clock.
  - **F7 Launch summary** on every Vortex start.
  - **F8 Vivid theme**: the Formal black is too plain; a deep navy-to-indigo look with a soft accent
    choice becomes the default.

A per-model usage number does **not** exist: Claude Code's status line sends only account-wide
`rate_limits` (`five_hour`, `seven_day`, `spend_limit`; see usage.js L282-300). "Fable usage" is
therefore the account's 5-hour and weekly windows, which Vortex already stores. This release makes
them far more visible; it does not invent a per-model breakdown.

## Ground rules (all steps)

- **Code and dependencies**
  - Original code only. Never read `%LOCALAPPDATA%\Programs\TwoCode` and never copy from any product.
  - No new npm dependencies and no native modules. Use CommonJS. No chart library: the chart is
    hand-built SVG.
  - Main-process modules must load without Electron so plain Node can test them.
- **Never modify Batu's real configuration files.** These are `~/.claude/settings.json`,
  `~/.claude/statusline.sh`, `~/.codex/hooks.json`, `~/.codex/config.toml` and
  `%APPDATA%/vortex/config.json`. Never read `~/.claude/.credentials.json` and never call
  `api.anthropic.com`.
  - Every installer takes an explicit path, plus an environment override that smoke mode forces.
  - Tests run only in `fs.mkdtempSync` folders.
- **Never start a model turn.** That means no `codex exec` and no `claude -p`.
  - `codex app-server` with `initialize`, `account/rateLimits/read` and `hooks/list` is allowed,
    because none of these make a model call.
  - Smoke and tests never spawn Codex at all.
- **Never stop Batu's running Vortex.** Smoke uses a temporary `userData` (`vortex-smoke-*`), which is
  already the case. Never kill or restart his process.
- **Commits**
  - Each step is one commit and leaves `npm test` (`node --test test/*.test.js`) and
    `npx electron . --smoke` green. Run both before you commit.
  - Commit with `git -c user.name=Batu -c user.email=batu@users.noreply.github.com commit -m "<title>" -m "" -m "Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>"`
    (a temp file for the message is fine when quoting is awkward). End every commit message with a
    blank line and then `Co-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>`.
  - Do not push. Do not amend earlier commits.
- **Comment labels.** The code already uses "v0.4" and "v0.5" as internal comment labels (for example
  `effects` and `islandSize` in config.js, and CSS section titles). New comments and CSS section
  titles must name the feature instead: `// renew:`, `// pace:`, `// history:`, `// chart:`,
  `// celebrate:`, `// countdown:`, `// launch:`, `// theme:`, `/* ===== Renewals ===== */`,
  `/* ===== Usage chart ===== */`, `/* ===== Theme: vivid ===== */`. Never write "v0.5" in new
  comments.
- **Strings.** Every visible string comes from i18n and is added to both `en.json` and `tr.json` with
  the same `{placeholders}` (test/i18n.test.js checks parity). Turkish text uses correct Turkish
  characters. Turkish puts the percent sign before the number ("%64"); `Limits.pctText` already does
  this for bare numbers.
- **Shell.** PowerShell / Git Bash on Windows; use forward slashes in node paths.
- **Time.** Anything the smoke clock pins goes through `limitsNow()` (main) / `clockNow()` (renderer),
  never a bare `Date.now()` in rendering code. `SMOKE_NOW = 2026-11-01 14:32` local (a Sunday).

---

## 1. Data shapes (shared by every step)

### 1.1 Window (unchanged, usage.js `makeWindow`)

```js
Window = { kind: 'fiveHour' | 'weekly' | 'days' | 'spend', usedPct: 0..100, resetsAt: ms | null, windowMins: int | null }
```

Window keys stay `${agent}:${kind}:${windowMins | 'none'}` (limit-alerts.js `windowKey`, limits-format.js
`windowKey`). `resetsAt` is what every renew feature reads; a window with `resetsAt: null` (Claude
`spend_limit`) shows no renew time and takes part in no renew alert, pace, celebration or countdown.

### 1.2 Alert state file (`userData/limit-alerts.json`, extended, version stays 1)

```js
{
  version: 1,
  windows:    { '<agent>:<kind>:<mins>': { resetsAt, fired: number[], peak } },   // existing thresholds
  renew:      { '<agent>:<kind>:<mins>': { resetsAt: number, fired: string[] } }, // F2: 'd3' | 'd2' | 'd1' | 'h1'
  celebrated: { '<agent>:<kind>:<mins>': number /* resetsAt of the last celebrated window */ } // F5
}
```

- `limit-alerts.js normalizeState` must keep (and repair) the two new blocks: `renew` entries need a
  finite `resetsAt` and a `fired` array of strings from the set `d1 d2 d3 h1` (unique, sorted);
  `celebrated` values must be finite numbers. Unknown keys are dropped as today; at most 32 entries per
  block.
- `evaluate()` (thresholds) must copy the two blocks through untouched, so `ctx.alertState` keeps all
  three. Its existing immutability and prune tests stay green.

### 1.3 Usage history file (`userData/usage-history.json`, new, F3/F4)

```js
{
  version: 1,
  series: {
    '<agent>:<kind>:<mins>': [ { t: ms, usedPct: number /* one decimal */, resetsAt: ms | null }, … ]  // ascending t
  }
}
```

- Written only by `src/main/usage-history.js`; `file: null` in smoke (nothing is read or written).
- Kept for 14 days (`MAX_AGE_MS = 14 * DAY_MS`), at most `MAX_SAMPLES = 800` per series (oldest
  dropped), at most 16 series. A series with no samples left is removed.

### 1.4 New fields on `state.limits` (main.js `limitsState()` → island.js `normLimits`)

```js
state.limits.pace  = { claude: Pace | null, codex: Pace | null }
Pace = {
  kind: 'weekly' | 'days' | 'fiveHour', windowMins: number | null, resetsAt: number,
  verdict: 'fits' | 'runsOut' | 'unknown',
  ratePerDay: number | null,   // % per day
  sparePct: number | null,     // verdict 'fits': the whole percent left at renewal
  runsOutAt: number | null     // verdict 'runsOut': ms epoch
}
state.limits.chart = { claude: Day[] | null, codex: Day[] | null }   // exactly 7 entries, oldest first
Day = { day: 'YYYY-MM-DD' /* LOCAL */, pct: number /* >= 0, one decimal */, empty: boolean }
```

Renew times (F1), the countdown (F6) and the launch line (F7) are computed in the renderer from the
windows' `resetsAt`; they add no state. `limitsKey()` (main.js L1379) gains the pace verdicts, so a
verdict change alone triggers a broadcast: `JSON.stringify([s.peak, s.sleep, s.stale, paceKey(s.pace)])`
where `paceKey` lists `[agent, verdict, sparePct, runsOutAt rounded to the hour]`.

### 1.5 Renderer signals (`vortex:signal`, new types)

```js
{ type: 'renew',   agent, kind, windowMins, usedPct, resetsAt, left: 'd3'|'d2'|'d1'|'h1' }  // F2
{ type: 'renewed', agent, kind, windowMins, usedPct, resetsAt }                               // F5
{ type: 'launch',  claude: { fiveHour: pct|null, weekly: pct|null, renewsAt: ms|null },
                   codex:  { kind, windowMins, usedPct, resetsAt } | null }                   // F7
```

### 1.6 New config keys (config.js `defaultConfig`)

| key | default | validation (main.js `SETTABLE`) | notes |
|---|---|---|---|
| `limitRenewDays` | `[2, 1]` | `isLimitRenewDays`: array of 1..3 unique integers in 1..3, stored descending | F2. Settings shows it as "main day" (max) + "also 1 day" switch |
| `limitRenewHourAlert` | `false` | bool | F2. 5-hour "renews in 1 hour" alert |
| `launchSummary` | `true` | bool | F7 |
| `theme` | `'vivid'` (was `'formal'`) | `CHOICES`: `'vivid' \| 'formal' \| 'calm'` | F8. `THEMES = ['vivid', 'formal', 'calm']` |
| `themeAccent` | `'azure'` | `CHOICES`: `'azure' \| 'violet' \| 'teal' \| 'rose'` | F8 |
| `themeMigratedVivid` | `true` for new configs | not settable from the renderer | F8 one-time migration flag (§6.4) |

- `island.js normalizeState` (L439-451) gets matching renderer defaults for every settable key.
- `test/config.test.js` covers each default, each validator and the migration.

---

## 2. STEP 1: renew times and renew alerts (F1 + F2)

Commit message: `Yenilenme zamanları ve yenilenme hatırlatmaları`.

### 2.1 `src/shared/limits-format.js` (F1, pure, UMD)

Add and export:

- `relativeText(t, ms)` — a short remaining-time text, always rounded **up** to the minute:
  - `< 1 h` → `dur.min` ("12 min" / "12 dk");
  - `< 24 h` → `dur.hm` when minutes > 0 ("2 h 18 min"), else `dur.h` ("2 h" / "2 sa");
  - `≥ 24 h` → `dur.dh` when hours > 0 ("2 d 4 h" / "2 g 4 sa"), else `dur.d` ("2 d" / "2 g");
  - `ms <= 0` or not finite → `''`.
- `renewText(t, resetsAt, now, lang)` — the Limits page line:
  - past → `t('limits.reset')` (unchanged text);
  - otherwise `t('limits.renewsAt', { date: clockText(resetsAt, now, lang) }) + ' · ' + t('limits.renewsIn', { time: relativeText(t, resetsAt - now) })`,
    for example "Renews Mon 09:00 · in 2 d 4 h" / "Yenilenir Pzt 09:00 · 2 g 4 sa sonra" and, under a
    day, "Renews 16:40 · in 2 h 18 min";
  - `resetsAt` not finite → `''`.
- `nearestRenewal(usage, now)` → `{ agent, window } | null`: the fresh window with a finite `resetsAt`
  and the **soonest** `resetsAt` across both agents (ties: Claude first, then `KIND_ORDER`). The pill
  tooltip (F1), the countdown (F6) and the launch line (F7) use it.
- `windowPhrase(t, kind, windowMins)` → the label used inside sentences: the same as `windowLabel`.
  (Kept as a separate name so a future lower-case form can differ; today it just calls `windowLabel`.)

`resetText`/`resetShort` stay as they are (the limit pill and toasts still use them).

### 2.2 Renderer (F1, island.js)

- `renderUsageBlock` (L2575): the `.urow__reset` text becomes `Limits.renewText(...)` instead of
  `Limits.resetText(...)`. The row's `title` is the same text. Rows are already re-rendered every minute.
- `renderPillPct` (L1519): the badge tooltip/aria-label becomes
  `pill.pctLabel + ' · ' + t('limits.renewsAt', { date })` using `nearestRenewal`'s window when one
  exists (the peak window's own `resetsAt` when it has one, else the nearest). F3 later appends the
  pace sentence to the same tooltip.
- Nothing else on the pill changes in this step.

### 2.3 `src/main/limit-renew.js` (F2, new, pure, Electron-free)

```js
const DAY_MS = 86400000, HOUR_MS = 3600000;
const RENEW_DAYS_DEFAULT = [2, 1];
const CATCH_UP_MS = 6 * HOUR_MS;     // a reminder missed by more than this is marked silently
isLimitRenewDays(value)              // array, 1..3 unique integers each 1..3
normalizeRenewDays(value)            // sorted descending copy, or RENEW_DAYS_DEFAULT
evaluateRenew(usage, state, { days, hourAlert, now }) -> { state, alerts }
// alerts: [{ kind: 'renew', agent, windowKind: 'weekly' | 'fiveHour', windowMins, usedPct, resetsAt, left: 'd3'|'d2'|'d1'|'h1' }]
```

Rules of `evaluateRenew`:

1. Candidates: for each agent, the fresh `weekly` window; and, when `hourAlert` is true, the fresh
   `fiveHour` window. Windows without a finite `resetsAt` are skipped.
2. Steps per window: weekly → one step per `N` in `days`, id `d<N>`, due when
   `resetsAt - now <= N * DAY_MS`; fiveHour → the single step `h1`, due when `resetsAt - now <= HOUR_MS`.
3. State entry `renew[key]`: created on first sight with `{ resetsAt, fired: [] }`. If the stored
   `resetsAt` differs from the window's by more than `SAME_WINDOW_MS` (60 s, from usage.js) the entry
   is replaced (new window, everything re-armed).
4. **Catch-up.** On the first evaluation of an entry (it was just created), every step whose due time
   is already more than `CATCH_UP_MS` in the past is added to `fired` silently. This keeps Vortex from
   firing "renews in 2 days" when it is started 1 h before the renewal.
5. Of the remaining due and unfired steps, **only the one with the smallest remaining time fires**
   (`d1` beats `d2`); every larger due step is added to `fired` at the same time. One alert per window
   per evaluation at most.
6. Past windows (`resetsAt <= now`) fire nothing; their entries are pruned once the window is gone
   from usage **and** `resetsAt` is in the past (same rule as thresholds). Never mutates the given
   state. Cap 32 entries.

`shouldDeliver(alert, cfg)` in limit-alerts.js gets a branch for `kind === 'renew'`: delivered when
`cfg.limitAlerts !== false` and `cfg.focusMode !== true` (a renew reminder is never urgent; in focus
mode it is skipped and stays fired — documented risk §8).

### 2.4 Main (F2, main.js)

- `config.js`: keys of §1.6 (`limitRenewDays`, `limitRenewHourAlert`), `CHOICES.limitRenewDays`
  with `isLimitRenewDays` from limit-renew.js and fallback `[2, 1]`; `SETTABLE` entries in main.js;
  `NORMALIZE.limitRenewDays = normalizeRenewDays`; `setSettings` runs `runLimits()` when either key
  changes (extend the condition at L1638).
- `runLimits()` (L1417): after the threshold `evaluate`, call
  `evaluateRenew(usage, ctx.alertState, { days: cfg.limitRenewDays, hourAlert: cfg.limitRenewHourAlert, now })`
  on the **result state** of the threshold pass, adopt its state, save through `ctx.alertSaver` when
  changed, and deliver each alert passing `shouldDeliver` through `onRenewAlert(alert)`.
- `onRenewAlert(alert)`:
  - `signalRenderer({ type: 'renew', agent, kind: alert.windowKind, windowMins, usedPct, resetsAt, left })`;
  - then, not in SMOKE, when `cfg.notifications && Notification.isSupported()` and not
    (expanded + focused): `showToast(t('notify.renewTitle', { window, time }), t('notify.renewBody', { agent, pct }))`
    with `window = windowLabel(kind, windowMins)`, `time = renewLeftText(left)` and `pct` the whole
    percent **left** (`100 - round(usedPct)`).
  - `renewLeftText(left)`: `d1` → `dur.dayOne`, `d2`/`d3` → `dur.days {n}`, `h1` → `dur.hourOne`.
  - The fallback dictionary at main.js L161-172 gets `notify.renewTitle`, `notify.renewBody`,
    `dur.days`, `dur.dayOne`, `dur.hourOne` in EN.
- `limitsState()` is unchanged in this step.

### 2.5 Renderer (F2, island.js)

- `onSignal` routes `type: 'renew'` to `onLimitSignal(sig)`. `limitFlash` gains `type: 'renew'`
  (threshold flashes get `type: 'threshold'`), `left` and `until = now + LIMIT_FLASH_MS`.
  `usagePulse` is set as for thresholds. `Sound.play('renew')` when `settings.sound`.
- `render()` sets `dom.island.dataset.alert` to `'renew'` for a renew flash (thresholds keep `1|2|3`).
- `renderLimitPill` (L1536) for `type: 'renew'`: title `t('pill.renew', { time })` with
  `time = renewLeftText(left)` ("Renews in 2 days" / "2 gün sonra yenilenir"); sub
  `agent · windowLabel · t('limits.left', { pct })` ("Claude · Weekly · 38% left"). Lumo mood `idle`
  (not `waiting`). `computeMode` already returns `'limit'` for any `limitFlash`.
- `contextTab()` keeps opening `usage` for the limit pill.

### 2.6 Settings (F2, index.html + island.js)

Inside `section.sgroup[data-group="limits"]`, directly after the `sleepAt` stepper row:

```html
<div class="setting setting--column">
  <div class="setting__text">
    <span id="renewDaysLabel" class="setting__label" data-i18n="settings.renewDays">Remind me before the weekly limit renews</span>
    <span class="setting__hint" data-i18n="settings.renewDaysHint"></span>
  </div>
  <div id="renewDaysSeg" class="segmented segmented--3" role="radiogroup" aria-labelledby="renewDaysLabel">
    <button type="button" role="radio" data-renew-days="1" data-i18n="settings.renewDays1">1 day</button>
    <button type="button" role="radio" data-renew-days="2" data-i18n="settings.renewDays2">2 days</button>
    <button type="button" role="radio" data-renew-days="3" data-i18n="settings.renewDays3">3 days</button>
  </div>
</div>
<div class="setting">
  <div class="setting__text">
    <span class="setting__label" data-i18n="settings.renewDayOne">Also remind me 1 day before</span>
  </div>
  <button id="renewDayOne" type="button" class="switch" role="switch" data-renew="dayOne" data-i18n-label="settings.renewDayOne"><span class="switch__knob"></span></button>
</div>
<div class="setting">
  <div class="setting__text">
    <span class="setting__label" data-i18n="settings.renewHour">5-hour renewal reminder</span>
    <span class="setting__hint" data-i18n="settings.renewHourHint"></span>
  </div>
  <button type="button" class="switch" role="switch" data-setting="limitRenewHourAlert" data-i18n-label="settings.renewHour"><span class="switch__knob"></span></button>
</div>
```

- `#renewDaysSeg` shows `max(limitRenewDays)` as checked (roving tabindex + arrow keys, copy
  `#sizeSeg` L4531-4586). `#renewDayOne` is **not** a `data-setting` switch (the generic handler at
  L4588 must ignore it): it is checked when `limitRenewDays` includes 1; it is disabled with
  `.setting.is-locked` while the main choice is 1 day (then it is always on).
- Both controls call `changeSetting({ limitRenewDays: composeRenewDays(main, dayOne) })` where
  `composeRenewDays(3, true) = [3, 1]`, `(2, false) = [2]`, `(1, *) = [1]`.
- `renderLimitSettings` (L3813) renders all three controls. `__vortexTest.scrollSettings('renew')`
  scrolls to `#renewDaysSeg`'s row.
- `.segmented--3 { grid-template-columns: repeat(3, 1fr); }` is added to the settings CSS (F8 reuses it).

### 2.7 Step 1 strings

See §7: `limits.renewsAt`, `limits.renewsIn`, `limits.left`, `dur.h`, `dur.d`, `dur.dh`, `dur.days`,
`dur.dayOne`, `dur.hourOne`, `pill.renew`, `notify.renewTitle`, `notify.renewBody`,
`settings.renewDays`, `settings.renewDaysHint`, `settings.renewDays1`, `settings.renewDays2`,
`settings.renewDays3`, `settings.renewDayOne`, `settings.renewHour`, `settings.renewHourHint`.

### 2.8 Step 1 tests

- `test/limits-format.test.js`: `relativeText` at 0, 59 s (→ "1 min"), 2 h 18 min, 2 h 0 min
  (→ `dur.h`), 2 d 4 h, 2 d 0 h (→ `dur.d`), in EN and TR text; `renewText` past/under-a-day/over-a-day;
  `nearestRenewal` picks the soonest across agents and ignores `resetsAt: null`.
- `test/limit-renew.test.js` (new): `d2` fires at exactly 2 d left and not before; after it fired,
  `d1` fires at 1 d; nothing repeats within the window; a new `resetsAt` re-arms; catch-up marks
  silently (start at 30 min left → nothing fires; start at 1 d 23 h left → `d2` fires because it is
  only 1 h late); the 5-hour `h1` fires only with `hourAlert`; `days: [3]` fires `d3` only;
  `isLimitRenewDays` accepts `[2,1]`, `[3]`, `[3,2,1]` and refuses `[]`, `[4]`, `[2,2]`, `[1.5]`, `'2'`;
  `normalizeState` keeps `renew` and `celebrated`; disk round-trip with `writeJsonAtomic`/`readJsonObject`;
  `shouldDeliver` for kind `renew` (limitAlerts off → no, focusMode → no).
- `test/config.test.js`: defaults `[2,1]` / `false`; bad `limitRenewDays` on disk falls back and is
  rewritten.
- `test/limits-format.test.js` renderer checks: `role="spinbutton"` count stays 4; `#renewDaysSeg`
  exists with values `['1','2','3']`; `sound.js` has a `renew` pattern.
- `test/i18n.test.js` passes.

### 2.9 Step 1 smoke scenes (EN and TR)

- `limit-renew`: the compact pill after `signalRenderer({ type: 'renew', agent: 'claude', kind: 'weekly', windowMins: 10080, usedPct: 62, resetsAt: SMOKE_NOW + 2 * DAY_MS, left: 'd2' })`
  with `ctx.fake.usage = smokeUsage('renew')` (new variant: weekly 62 %, `resetsAt` +2 d exactly);
  assert `getMode() === 'limit'` and `#island[data-alert="renew"]`, then `clearLimit`.
- `settings-renew`: Settings › Limits scrolled to `#renewDaysSeg` (`scrollSettings('renew')`), after
  clicking "3 days" for real and asserting `ctx.config.get().limitRenewDays` is `[3, 1]`, then clicking
  the 1-day switch off and asserting `[3]`, then restoring `[2, 1]` through `setSettings`.
- The existing `usage-limits` capture now shows the renew lines (no new count).

Update the counter to `(37 + 12 + 2 + 7 + 4 + 4 + 2) * 2 = 136` and its comment.

---

## 3. STEP 2: usage history, pace estimate and the 7-day chart (F3 + F4)

Commit message: `Kullanım geçmişi, hız tahmini ve 7 günlük grafik`.

### 3.1 `src/main/usage-history.js` (new, Electron-free)

```js
createUsageHistory({ file = null, now = Date.now, saveDelayMs = 5000, timers, onChange = null })
  -> { record(usage, t = now()), series(agent, kind, windowMins), all(), prune(t), flush(), get lastError }
// also exported: localDateKey (re-used from daily-summary.js), MAX_AGE_MS, MAX_SAMPLES, SAMPLE_EVERY_MS
```

- Loads `readJsonObject(file)` at construction and normalizes (`normalizeHistory`): series keys up to
  80 chars, samples with finite `t` and `usedPct`, `resetsAt` finite or null, sorted by `t`, pruned to
  `MAX_AGE_MS` from `now()` and capped to `MAX_SAMPLES`.
- `record(usage, t)`: for each agent in `AGENTS` and each window of `windowsOf(usage[agent])` that is
  fresh (`isFresh`) and has a finite `usedPct`, with `key = windowKey(agent, w)` (limit-alerts.js):
  append `{ t, usedPct: round1(w.usedPct), resetsAt }` when any of
  - the series is empty,
  - `|last.resetsAt - w.resetsAt| > SAME_WINDOW_MS` (or one is null and the other not),
  - `round(last.usedPct) !== round(w.usedPct)`,
  - `t - last.t >= SAMPLE_EVERY_MS` (1 h).
  Then prune, and when anything was appended: `saver.schedule()` and `onChange()`.
- Persistence uses `createDebouncedSaver({ file, delayMs: saveDelayMs, timers, getData: () => ({ version: 1, series }) })`;
  `file: null` never writes (smoke).

### 3.2 `src/shared/pace.js` (new, pure, UMD like limits-format.js, exposes `window.VortexPace`)

```js
estimatePace(samples, window, now) -> Pace          // §1.4
dailyUsage(samples, now, days = 7)  -> Day[]        // §1.4, oldest first, LOCAL days
primarySeriesKind(agentUsage)       -> 'weekly' | 'days' | 'fiveHour' | null
```

`estimatePace` (always "at this pace", never a promise):

1. `window` must be fresh with a finite `resetsAt` and `windowMins`; otherwise `verdict: 'unknown'`.
2. `S` = samples whose `resetsAt` is within `SAME_WINDOW_MS` of `window.resetsAt`, ascending.
   `windowStart = resetsAt - windowMins * 60000`, `elapsed = now - windowStart`.
3. `'unknown'` when `S.length < 2` **or** `elapsed < 6 h`.
4. Rate: when `S[last].t - S[0].t >= 6 h`: `ratePerDay = (last.usedPct - first.usedPct) / (last.t - first.t) * DAY_MS`;
   otherwise the fallback `ratePerDay = last.usedPct / elapsed * DAY_MS` (the window's own average).
5. `ratePerDay <= 0` → `'fits'` with `sparePct = round(100 - last.usedPct)`.
6. `projected = last.usedPct + ratePerDay * (resetsAt - last.t) / DAY_MS`.
   `projected < 100` → `'fits'`, `sparePct = round(100 - projected)`;
   else `'runsOut'`, `runsOutAt = last.t + (100 - last.usedPct) / ratePerDay * DAY_MS` (clamped to
   `[now, resetsAt]`).

`dailyUsage`: for each of the last `days` local days ending today (`localDateKey`), take that day's
samples; group them by `resetsAt` (same-window tolerance); use the group with the **latest**
`resetsAt` (the post-reset part when a reset fell on that day); `pct = max(usedPct) - min(usedPct)`
clamped `>= 0`, one decimal; `empty: true` when the day has no samples.

`primarySeriesKind`: `weekly` when the agent has a weekly window, else the first `days` window in
`other`, else `fiveHour`, else null. The chart and the pace of an agent use this one series (so Codex
free-plan accounts get their 30-day window; Claude gets the weekly).

### 3.3 Main (main.js)

- `startLimits()` creates `ctx.history = createUsageHistory({ file: SMOKE ? null : path.join(dir, 'usage-history.json'), onChange: scheduleBroadcast })`.
- `runLimits()` calls `ctx.history.record(usage, now)` first thing after reading `usage` (it runs on
  every status-line ingest, every Codex poll and the minute tick, which gives the hourly samples).
- `shutdown()` flushes `ctx.history` next to `ctx.usage` (L2119).
- `limitsState()` adds `pace` and `chart` (§1.4): for each agent, `kind = primarySeriesKind(usage[agent])`,
  `samples = SMOKE && ctx.fake.history ? ctx.fake.history[key] : ctx.history.series(...)`, then
  `estimatePace(samples, window, now)` and `dailyUsage(samples, now)`. `chart[agent]` is `null` when the
  series has no samples at all.
- `limitsKey()` includes the pace verdicts (§1.4).

### 3.4 Renderer (island.js)

- `normLimits` gains `pace: normPace(src.pace)` and `chart: normChart(src.chart)` (verdict whitelist,
  finite numbers, exactly 7 days or null).
- **Pace line.** `renderUsageBlock` appends, after the weekly row (or the primary row), a
  `p.urow__pace` with `paceText(agent)`:
  - `fits` → `t('pace.fits', { pct: sparePct })`;
  - `runsOut` → `t('pace.runsOut', { when: whenText(runsOutAt), renew: Limits.clockText(resetsAt, now, lang) })`;
  - `unknown` → nothing (no row).
  - `whenText(at)`: the day part of `at` (`morning` 05–11, `afternoon` 12–16, `evening` 17–21,
    `night` 22–04) combined with the day: today → `pace.todayMorning | todayAfternoon | todayEvening | todayNight`
    ("this evening" / "bu akşam"); tomorrow → `pace.tomorrow*` ("tomorrow evening" / "yarın akşam");
    else `pace.day*` with `{ day }` = weekday short from `Intl` (`en-GB`/`tr-TR`, trailing dot removed)
    ("Sat evening" / "Cmt akşamı").
- **Pill tooltip.** `renderPillPct` appends `' · ' + paceText('claude')` when the peak is Claude's and
  the verdict is known (same for Codex).
- **Chart.** After the rows (and the pace line) of an agent whose `chart` is not null, `renderUsageBlock`
  appends `buildChart(agent, days)`: an inline `<svg class="uchart" role="img" viewBox="0 0 140 44">`
  built with `svgEl()` helpers (no innerHTML), containing
  - `<title>` = `t('chart.title', { agent, window })` ("Claude · last 7 days, share of the Weekly limit used each day");
  - per day a `<g class="uchart__day">` with a `<rect class="uchart__bar">` (width 14, x = i * 20 + 2,
    height = `max(1, pct / maxPct * 30)`, `maxPct = max(10, max(day.pct))`), `data-empty="true"` on
    empty days (CSS draws the faint 1 px baseline through `.uchart__bar[data-empty]`), a `<title>` =
    `t('chart.bar', { day, pct })` or `t('chart.empty', { day })` (`day` = the full date via
    `PillDate.spoken`-style `Intl` long weekday), and a `<text class="uchart__label">` with the weekday
    **initial** (`Intl` weekday `narrow`, `en-GB`/`tr-TR`) under the bar (y 42).
  - Colours only via CSS variables: `fill: var(--chart-bar, var(--c-accent))`, labels
    `fill: var(--faint)`, baseline `var(--line-2)`; today's bar gets `.is-today` (`var(--text)` at 85 %).
  - The chart is part of the block's signature (`view.chart`), so it re-renders only when the numbers
    change.
- `__vortexTest.scrollUsage('chart')` scrolls `#viewUsage` to the first `.uchart`.

### 3.5 CSS (island.css)

New section `/* ===== Usage chart ===== */` placed **before** `/* ===== Theme selector ===== */`
(everything must stay before the Formal marker; see test/theme.test.js L90-94):
`.urow__pace` (12 px, `--dim`, two-line clamp), `.uchart` (width 100 %, height 44 px, margin-top 6 px),
`.uchart__bar`, `.uchart__bar[data-empty]`, `.uchart__bar.is-today`, `.uchart__label` (9 px). The
Formal section adds `.island[data-theme="formal"] .uchart__bar { fill: #e6e6e6 }`.

### 3.6 Step 2 strings

`pace.fits`, `pace.runsOut`, `pace.todayMorning`, `pace.todayAfternoon`, `pace.todayEvening`,
`pace.todayNight`, `pace.tomorrowMorning`, `pace.tomorrowAfternoon`, `pace.tomorrowEvening`,
`pace.tomorrowNight`, `pace.dayMorning`, `pace.dayAfternoon`, `pace.dayEvening`, `pace.dayNight`,
`chart.title`, `chart.bar`, `chart.empty`.

### 3.7 Step 2 tests

- `test/usage-history.test.js` (new, mkdtemp + fake clock/timers as in daily-summary.test.js):
  first sample recorded; a 0.4 % change is not a new sample; a 1 % change is; an hour without change
  adds one; a new `resetsAt` adds one; stale/past windows are not sampled; 14-day prune and the
  800 cap; round-trip to disk (`version: 1`, flush, fresh load equals `all()`); damaged file starts
  empty; `file: null` never writes.
- `test/pace.test.js` (new): `unknown` with 1 sample, with 2 samples but 3 h elapsed; `fits` with
  spare 22 from a steady 10 %/day over 3 days of a 7-day window; `runsOut` with `runsOutAt` inside
  `[now, resetsAt]` and the right day; fallback rate when the two samples are 10 min apart but the
  window is 3 days old; `dailyUsage` returns 7 days, empty flags, max-minus-min, and the post-reset
  part on a day with two `resetsAt` values; `primarySeriesKind` order.
- `test/limits-format.test.js` renderer checks: `pace.js` is loaded before `island.js` in index.html;
  `island.css` has `.uchart`; `island.js` has no `innerHTML` (already asserted elsewhere? if not, add).
- `test/i18n.test.js` passes.

### 3.8 Step 2 smoke scenes (EN and TR)

`smokeHistory(variant)` (new) builds `ctx.fake.history` for `claude:weekly:10080`: samples every
6 h from `SMOKE_NOW - 6 * DAY_MS` to `SMOKE_NOW` with the weekly window of `smokeUsage()`
(`resetsAt = SMOKE_NOW + 3 d 5 h`, so the window started 3 d 19 h ago) rising linearly to 31 %
(`fits`, spare ≈ 43) and, for `'out'`, to 70 % (`runsOut` about 1.6 days later, Tuesday morning);
days before the window start carry the previous window's `resetsAt`. For Codex,
`codex:days:43200` gets three samples at 8 %.

- `usage-pace-fits`: Limits page, `scrollUsage('chart')`, `smokeUsage()` + `smokeHistory('fits')`.
- `usage-pace-out`: the same with `smokeUsage('out')` (new variant: weekly 70 %) + `smokeHistory('out')`;
  assert through `testHook` that `.urow__pace` text contains the TR/EN "runs out" key text.
- `limitsState()` must read `ctx.fake.history` in smoke (never the real `ctx.history`).

Update the counter to `(37 + 12 + 2 + 7 + 4 + 4 + 2 + 2) * 2 = 140`.

---

## 4. STEP 3: renew celebration and the closed-island countdown (F5 + F6)

Commit message: `Yenilenme kutlaması ve kapalı adada geri sayım`.

### 4.1 `src/main/limit-renew.js` additions (F5, pure)

```js
detectRenewals(prevUsage, usage, state, now) -> { state, renewed: [{ agent, kind, windowMins, usedPct, resetsAt }] }
```

- For each agent and each fresh window `w` of `usage[agent]` with a finite `resetsAt`, with
  `p` = the window of the same key in `prevUsage` (null when absent):
  - renewed when `p` exists and either
    - `w.resetsAt - p.resetsAt > SAME_WINDOW_MS` and `w.usedPct < p.usedPct`, or
    - `p.resetsAt <= now` (the old window ended) and `w.usedPct < p.usedPct`;
  - and `state.celebrated[key] !== w.resetsAt`.
- A renewed window sets `celebrated[key] = w.resetsAt`. A window seen for the first time (no `p`) is
  only remembered (`celebrated[key]` left as is), never celebrated — so a fresh install or a restart
  does not cheer.
- Never mutates the given state. Entries whose key is no longer in usage are pruned. Cap 32.

### 4.2 Main (F5)

- `runLimits()` keeps `ctx.lastUsage` (the usage of the previous run; `null` at start) and calls
  `detectRenewals(ctx.lastUsage, usage, ctx.alertState, now)` after the renew pass; adopt + save the
  state; for each renewed window call `onRenewed(r)`; then `ctx.lastUsage = usage`.
- `onRenewed(r)`: `signalRenderer({ type: 'renewed', ...r })`; not in SMOKE, when
  `cfg.notifications && Notification.isSupported()` and not (expanded + focused) and not `focusMode`:
  `showToast(t('notify.renewedTitle', { window }), t('notify.renewedBody', { agent, pct }))` with
  `pct = round(usedPct)`. The fallback dictionary gets both keys.
- Lumo's sleep is derived from the new numbers, so it wakes by itself; `scheduleWake` runs as today.

### 4.3 Renderer (F5)

- `onSignal` routes `type: 'renewed'` to `onLimitSignal`; `limitFlash.type = 'renewed'`,
  `until = now + LIMIT_FLASH_MS`; `Sound.play('renewed')` when `settings.sound`.
- `render()` sets `data-alert="renewed"`; `#island` also gets the class `is-celebrating` for
  `CELEBRATE_MS = 1600` ms (timer cleared on reset).
- `renderLimitPill` for `renewed`: title `t('renewed.' + kind, { n })` ("Weekly limit renewed" /
  "Haftalık limit yenilendi"; `renewed.days` takes `{ n }` days), sub
  `agent · t('limits.used', { pct })`. Lumo mood `happy` on the pill, header and Limits page
  (`restMood` is bypassed for the flash: a celebrating Lumo is awake even if another window still
  says sleep; after the flash `restMood` applies again).
- **Animation.** CSS `/* ===== Renewals ===== */`: `.island.is-celebrating .lumo__rig { animation: lumo-cheer 1.2s var(--spring) }`
  (a small hop + tilt), `.island[data-alert="renewed"] .pill__ring` glows `--c-green` at 35 %. Under
  `@media (prefers-reduced-motion: reduce)` and `html.no-anim` the hop is off (the mood and ring stay).
- `sound.js PATTERNS.renewed`: three rising sine notes (523.25, 659.25, 783.99 Hz; 0.14 s each,
  0.12 s apart, peak 0.45); `renew` (step 1) is two soft notes (587.33 then 659.25 Hz, 0.16 s,
  peak 0.35, `partial: false`).

### 4.4 Countdown (F6)

- `src/shared/pill-date.js`: `FORMATS` gains `'countdown'` (after `'weather'`); `format()` returns `''`
  for it like `weather`; `spoken()` unchanged. `config.js PILL_DATES` imports/duplicates the same list
  (check how it is defined; keep both in step).
- `src/shared/limits-format.js`: `countdownText(t, usage, now, lang)`:
  - `w = nearestRenewal(usage, now)`; prefer the Claude `fiveHour` window when it is fresh, else the
    Claude `weekly`, else `nearestRenewal`; `''` when none.
  - `fiveHour` → `t('pill.cdFive') + ' ' + compact` ("5h 1h 12m" / "5s 1sa 12dk");
    `weekly` → `t('pill.cdWeek') + ' ' + compact` ("7d 2d 4h" / "7g 2g 4sa");
    `days` → `t('pill.cdDays', { n }) + ' ' + compact` ("30d 20d 3h" / "30g 20g 3sa").
  - `compact` = `compactDuration(t, ms)`: `≥ 1 d` → `dur.cdh` ("2d 4h" / "2g 4sa", `dur.cd` when
    hours are 0); `< 1 d` → `dur.chm` ("1h 12m" / "1sa 12dk", `dur.cm` "12m" / "12dk" under an hour);
    rounded up to the minute.
  - Spoken label: `t('pill.countdownLabel', { window, time })` with `time = relativeText`.
- `island.js renderIdlePill` (L1636): when `format === 'countdown'` and Lumo is not sleeping,
  `dateText = Limits.countdownText(...)`; when it is `''` (no window with a time), fall back to
  `PillDate.format(now, 'short', lang)` so the pill never shows only the clock. `#pillDate` gets the
  class `is-countdown` (tabular numerals). The minute tick already re-renders.
- Settings: `#pillDateSeg` becomes `segmented--6` with a sixth tile
  `<button type="button" role="radio" data-pill-date="countdown"><span class="seg__sample"></span><span class="seg__name" data-i18n="settings.pillDateCountdown">Countdown</span></button>`;
  `renderPillDateChoices` shows the live `countdownText` as the sample, or `settings.pillDateNoCountdown`
  ("No data" / "Veri yok"). `.segmented--6 { grid-template-columns: repeat(6, minmax(0, 1fr)); }`
  with the sample font one step smaller (the Settings card is 700 px wide; six tiles of ~84 px fit).
- `main.js SETTABLE.pillDate` keeps delegating to `config.isPillDate`.

### 4.5 Step 3 strings

`renewed.weekly`, `renewed.fiveHour`, `renewed.days`, `notify.renewedTitle`, `notify.renewedBody`,
`pill.cdFive`, `pill.cdWeek`, `pill.cdDays`, `pill.countdownLabel`, `dur.cd`, `dur.cdh`, `dur.chm`,
`dur.cm`, `settings.pillDateCountdown`, `settings.pillDateNoCountdown`.

### 4.6 Step 3 tests

- `test/limit-renew.test.js`: `detectRenewals` — first sight never celebrates; a later `resetsAt` with a
  lower pct celebrates once; the same `resetsAt` again does not; an old window past its reset with a
  lower pct celebrates; a higher pct with a later reset does not (that is a merge artefact, not a
  renewal); state immutability; disk round-trip of `celebrated`.
- `test/pill-date.test.js`: `FORMATS` includes `countdown`; `format(date, 'countdown')` is `''`;
  `normalizeFormat('countdown')` keeps it.
- `test/config.test.js`: `pillDate: 'countdown'` is accepted.
- `test/limits-format.test.js`: `countdownText` for 5-hour (1 h 12 m), weekly only (2 d 4 h), Codex
  30-day only, none; `compactDuration` EN/TR; `sound.js` has `renewed`; index.html has six
  `data-pill-date` tiles ending with `countdown`; `island.css` has `lumo-cheer` and a reduced-motion
  rule for it.
- `test/i18n.test.js` passes.

### 4.7 Step 3 smoke scenes (EN and TR)

- `pill-countdown`: `setSettings({ pillDate: 'countdown' })`, compact idle pill with `smokeUsage()`
  (shows "5h 2h 18m" / "5s 2sa 18dk"); then `pillDate` back to `short`. Also assert the `#pillDateSeg`
  has six tiles (no extra capture; the existing `settings-pill-date` now shows six).
- `limit-renewed`: compact pill after `signalRenderer({ type: 'renewed', agent: 'claude', kind: 'weekly', windowMins: 10080, usedPct: 3, resetsAt: SMOKE_NOW + 7 * DAY_MS })`
  with `ctx.fake.usage = smokeUsage('fresh')` (new variant: 5-hour 3 %, weekly 3 %); assert
  `getMode() === 'limit'`, `data-alert="renewed"` and the pill Lumo has `lumo--happy`; then `clearLimit`.

Update the counter to `(37 + 12 + 2 + 7 + 4 + 4 + 2 + 2 + 2) * 2 = 144`.

---

## 5. STEP 4: launch summary (F7)

Commit message: `Açılışta kullanım özeti`.

### 5.1 Main

- `config.js`: `launchSummary: true`; `SETTABLE.launchSummary = isBool`.
- `startLaunchSummary()` is called at the end of `start()` after `runLimits()`:
  - `ctx.launchDone = false`; resolve the trigger when **either** `ctx.usage` emits `'change'` with a
    fresh window present (`peak(usage, now)` not null) **or** `LAUNCH_WAIT_MS = 15000` passes;
    then call `showLaunchSummary()` exactly once (guard `ctx.launchDone`). The timer is `unref`'d
    and cleared in `shutdown()`.
  - Not run at all in SMOKE (smoke drives `showLaunchSummary()` itself) or DEMO.
- `showLaunchSummary()`:
  - returns when `cfg.launchSummary === false`;
  - `usage = currentUsage()`, `now = limitsNow()`; builds
    `sig = { type: 'launch', claude: { fiveHour: pct|null, weekly: pct|null, renewsAt }, codex: {kind, windowMins, usedPct, resetsAt} | null }`
    where `pct` is the whole percent of a fresh window (null when absent/past), `renewsAt` is the
    Claude weekly `resetsAt` (else the 5-hour one, else null), and `codex` is Codex's primary window
    (§3.2 `primarySeriesKind`) when fresh;
  - when there is no number at all (no Claude window and no Codex window) nothing is shown;
  - `signalRenderer(sig)`; then, not in SMOKE, when `cfg.notifications && Notification.isSupported()`
    and `!cfg.focusMode`: `showToast(t('notify.launchTitle'), launchLine(sig))`.
  - `launchLine(sig)` (shared wording with the renderer; main has its own copy using main's `t`):
    parts joined by `' · '`: `launch.fiveHour {pct}`, `launch.weekly {pct}`, `launch.renews {day}`
    (day = weekday **long** from `Intl` for `renewsAt`, or `clockText` when under 24 h), then
    `launch.codex {window, pct}` when present. Example: "5-hour 12% · weekly 41% · renews Friday" /
    "5 saat %12 · haftalık %41 · Cuma yenilenir".

### 5.2 Renderer

- New pill mode `'summary'` (`computeMode` L1464: after `limitFlash` and before `working`), held by
  `launchCard = { sig, until }` set in `onSignal` for `type: 'launch'`;
  `LAUNCH_CARD_MS = 8000` (the same under reduced motion; only the slide animation is dropped).
- Markup: inside `#pillBody`, after `#pillPct`:
  `<span id="pillSummary" class="pill__summary" hidden><span id="pillSummaryTitle" class="pill__summary-title"></span><span id="pillSummaryLine" class="pill__summary-line"></span></span>`.
  CSS `/* ===== Launch summary ===== */`: `.island[data-mode="summary"]` shows only `#pillLumo` and
  `#pillSummary`, the pill widens like the peek (`sizePill` treats `summary` as `peek`: 380 px), title
  13 px/600, line 12 px `--dim`, slide-in via `--open-ease` (none under `prefers-reduced-motion` or
  `html.no-anim`).
- `renderSummaryPill()`: title `t('launch.title')` ("Usage at a glance" / "Kullanıma bir bakış"), line
  `launchLine(sig)` (renderer copy; same keys), Lumo `restMood('idle')`; returns the spoken text.
- A click on the pill while in `summary` mode opens the Limits tab (`openTab('usage')`) and clears the
  card; after `until` the card clears itself (`armLimitTimer` handles the extra deadline).
- `__vortexTest.clearLimit` also clears `launchCard`; `getMode()` returns `'summary'`.

### 5.3 Settings

Settings › Limits, after the 5-hour renewal switch:
`<div class="setting">…<span class="setting__label" data-i18n="settings.launchSummary">Summary at launch</span><span class="setting__hint" data-i18n="settings.launchSummaryHint"></span>…<button type="button" class="switch" role="switch" data-setting="launchSummary" data-i18n-label="settings.launchSummary">…`
(the generic switch handler covers it; add the renderer default).

### 5.4 Step 4 strings

`launch.title`, `launch.fiveHour`, `launch.weekly`, `launch.renews`, `launch.codex`,
`notify.launchTitle`, `settings.launchSummary`, `settings.launchSummaryHint`.

### 5.5 Step 4 tests

- `test/config.test.js`: `launchSummary` default true, bool only.
- `test/launch-summary.test.js` (new): the pure builder is moved to `src/main/launch-summary.js`
  (`buildLaunchSignal(usage, now)` and `launchLine(t, sig, lang)`), tested for: both Claude windows,
  only weekly, nothing (→ null), Codex free plan line, "renews Friday" vs clock text under 24 h,
  EN and TR text with a fake `t`.
- `test/limits-format.test.js` renderer checks: `#pillSummary` exists; `island.css` has
  `[data-mode="summary"]`.
- `test/i18n.test.js` passes.

### 5.6 Step 4 smoke scenes (EN and TR)

- `launch-summary`: compact pill after `showLaunchSummary()` is called by the smoke runner with
  `ctx.fake.usage = smokeUsage()` (5-hour 64 %, weekly 31 %, Codex 30-day 8 %); assert
  `getMode() === 'summary'` and that `#pillSummaryLine` text contains "31" and the weekday; then
  `clearLimit`.

Update the counter to `(37 + 12 + 2 + 7 + 4 + 4 + 2 + 2 + 2 + 1) * 2 = 146`.

---

## 6. STEP 5: Vivid theme as the default, accent choice, version 0.5.0 (F8)

Commit message: `Canlı tema varsayılan, vurgu rengi seçimi, sürüm 0.5.0`.

### 6.1 Mechanism

- `config.theme ∈ ['vivid', 'formal', 'calm']`, default `'vivid'`; `config.themeAccent ∈ ['azure', 'violet', 'teal', 'rose']`,
  default `'azure'`. Both are mirrored in `render()` (island.js L1440-1443) to `#island[data-theme]`,
  `#island[data-accent]`, `html[data-theme]` and `html[data-accent]`.
- `themeName()` (L3594) becomes `['calm', 'vivid'].includes(theme) ? theme : 'formal'`; new
  `accentName()` with the same shape, default `azure`.
- **One CSS section for Vivid**, `/* ===== Theme: vivid ===== */`, inserted **directly before**
  `/* ===== Theme: Formal ===== */` (test/theme.test.js L90-94 requires Formal to stay the last
  section). Every selector in it starts with `html[data-theme="vivid"]` or `.island[data-theme="vivid"]`.
  Formal stays untouched and last.
- **Shader** (`shader.js`): the light stays **on** in Vivid. Add a theme palette map:
  `PALETTES = { calm: { STATE, ACCENT }, vivid: { STATE: {...}, ACCENTS: { azure, violet, teal, rose } } }`;
  `stateColour()`/`tabColour()` index by `island.dataset.theme` (unknown → calm) and
  `island.dataset.accent`; `attributeFilter` gains `'data-accent'` and the snapshot includes it. Keep
  the literal `island.dataset.theme !== 'formal'` in `effectsOn()` (theme.test.js L139-147). Vivid
  amounts: panel `amount 0.36`, `edge 0.5`; pill `0.12 / 0.28` idle, `0.26 / 0.55` busy — soft, not neon.
- The Effects switch is **not** locked in Vivid (only Formal locks it).

### 6.2 Vivid / Canlı tokens (exact values)

```css
html[data-theme="vivid"], .island[data-theme="vivid"] {
  --bg: #0b1020;                 /* deep navy */
  --bg-2: #121a33;
  --bg-3: #1f2a4d;
  --raised: #161f3d;
  --hover: #1c2749;
  --hover-2: #25335e;
  --line: rgba(170, 190, 255, 0.12);
  --line-2: rgba(170, 190, 255, 0.20);
  --text: #f3f5ff;               /* 17.6:1 on #0b1020 */
  --dim: #b8c0e0;                /* 9.6:1 */
  --faint: #8a93b8;              /* 5.6:1, ok for small text */
  --c-accent: #6ea8ff;           /* azure (overridden per data-accent below) */
  --accent: #6ea8ff;
  --c-alert: #2a3566;
  --c-violet: #a78bfa; --c-sky: #7cc4ff; --c-pink: #f58fb0; --c-blue: #6ea8ff; --c-purple: #a78bfa;
  --c-claude: #f0a98a; --c-codex: #7ad6d0;
  --c-working: #7cb3ff;  /* working: blue */
  --c-amber: #f5b84f;    /* waiting: amber */
  --c-green: #5fd39a;    /* done: green */
  --c-red: #f2707a;      /* error: red */
  --c-yellow: #f5d36a;
  --c-lim-1: #f5d36a; --c-lim-2: #f5a35a; --c-lim-3: #f2707a;
  --glass: linear-gradient(180deg, rgba(120, 140, 255, 0.10), rgba(120, 140, 255, 0.04));
  --glass-hover: linear-gradient(180deg, rgba(120, 140, 255, 0.16), rgba(120, 140, 255, 0.07));
  --glass-edge: inset 0 0 0 1px rgba(170, 190, 255, 0.14);
  --glass-chip: rgba(140, 160, 255, 0.12);
  --glass-pop: rgba(16, 22, 48, 0.94);
  --fx-tint: #6ea8ff;
  --chart-bar: var(--accent);
  --violet: #a78bfa; --cyan: #7ad6d0; --amber: #f5b84f; --green: #5fd39a; --red: #f2707a;
}
.island[data-theme="vivid"][data-accent="azure"],  html[data-theme="vivid"][data-accent="azure"]  { --c-accent: #6ea8ff; --accent: #6ea8ff; --fx-tint: #6ea8ff; }
.island[data-theme="vivid"][data-accent="violet"], html[data-theme="vivid"][data-accent="violet"] { --c-accent: #a78bfa; --accent: #a78bfa; --fx-tint: #a78bfa; }
.island[data-theme="vivid"][data-accent="teal"],   html[data-theme="vivid"][data-accent="teal"]   { --c-accent: #4fd1c5; --accent: #4fd1c5; --fx-tint: #4fd1c5; }
.island[data-theme="vivid"][data-accent="rose"],   html[data-theme="vivid"][data-accent="rose"]   { --c-accent: #f58fb0; --accent: #f58fb0; --fx-tint: #f58fb0; }
.island[data-theme="vivid"][data-tone="idle"]    { --tone: var(--accent); --tone-2: #d6e2ff; --glow: color-mix(in srgb, var(--accent) 28%, transparent); }
.island[data-theme="vivid"][data-tone="working"] { --tone: #7cb3ff; --tone-2: #c9dcff; --glow: rgba(124, 179, 255, 0.30); }
.island[data-theme="vivid"][data-tone="waiting"] { --tone: #f5b84f; --tone-2: #ffdca3; --glow: rgba(245, 184, 79, 0.30); }
.island[data-theme="vivid"][data-tone="done"]    { --tone: #5fd39a; --tone-2: #b4ecd0; --glow: rgba(95, 211, 154, 0.30); }
.island[data-theme="vivid"][data-tone="error"]   { --tone: #f2707a; --tone-2: #ffb8bd; --glow: rgba(242, 112, 122, 0.30); }
```

All four accents are ≥ 6:1 on `#0b1020` and ≥ 4.5:1 on `--raised`; `--dim`/`--faint` were checked
against `--bg-2` and `--raised` too (≥ 4.6:1). Implementers must re-check any new text colour against
`--raised`.

**Element rules** inside the Vivid section (override the hard-coded hexes listed in the theme map):

- **Surfaces:** `.panel` background `linear-gradient(160deg, #0d1330 0%, #141b3f 55%, #1a1d4a 100%)`;
  `.pill__face` `linear-gradient(180deg, #121a33, #0d1330)`; the pill rings (`#232326`, `#2a2a2d`,
  `#2c2c2e` in the v0.3 block L1893-1902) become `#1f2a4d` / `#25335e`; `.card` (`#0c0c0d` L2110),
  `.hero`/`.np` (`#050506` L2160/2172), `.hd__menu`/`.volpop` (`#1c1c1e` L2392/2871) use `--raised` with
  `backdrop-filter: blur(18px)` and `--glass-edge`; `.btn--primary`/`.btn--allow` gradient
  `color-mix(in srgb, var(--accent) 85%, #fff)` → `var(--accent)` with `#0b1020` text (≥ 7:1).
- **Glow:** cards, the active tab capsule and the pill ring get `box-shadow: 0 0 0 1px var(--line-2), 0 6px 22px var(--glow)`;
  the state colour tints the pill ring and the header "eyes" (`--tone`). Keep glows ≤ 0.35 alpha.
- **Rounded, translucent cards:** radius 16–20 px as now; `--glass` gradients; `.status-chip`,
  `.dot--*` use the state colours.
- **Tab dock:** active capsule `linear-gradient(180deg, color-mix(in srgb, var(--accent) 34%, transparent), color-mix(in srgb, var(--accent) 16%, transparent))`
  with `--text` glyph; inactive `--faint`, hover `--dim`.
- **Lumo:** `--lumo-core: #e4ecff`, `--lumo-edge: var(--accent)`, `--lumo-glow: color-mix(in srgb, var(--accent) 45%, transparent)`;
  moods recolour the edge/glow with the state colour; `.lumo__dot` stays hidden (Formal-only).
- **Limits/chart:** `.urow__bar i` keeps the level colour; `.uchart__bar` uses `--accent`.
- **Theme selector swatch:** `.seg__swatch--vivid`: `radial-gradient(120% 90% at 30% 110%, rgba(110,168,255,.55), transparent 60%), linear-gradient(160deg, #0d1330, #1a1d4a)`,
  ring `rgba(110,168,255,.4)`, line `#6ea8ff`, dot `#a78bfa`. This lives in the Theme selector section
  (fixed colours, not theme-scoped).

### 6.3 Theme selector and accent swatches (Settings › General, first row)

- `#themeSeg` becomes `segmented segmented--3 segmented--preview segmented--theme` with tiles in the
  order **`vivid`, `formal`, `calm`** (the default first); `theme.vivid` = "Vivid" / "Canlı". Click and
  arrow handling unchanged.
- Directly under it, a new row `#accentRow.setting.setting--column` with
  `#accentSeg.segmented.segmented--4.segmented--accent` (`role="radiogroup"`,
  `aria-labelledby="accentLabel"`, label `settings.themeAccent`): four `button[role=radio][data-accent-choice]`
  each with `<span class="seg__dot seg__dot--azure|violet|teal|rose" aria-hidden="true"></span>` (a 16 px
  circle in the fixed accent colour) and `.seg__name` (`accent.azure` … `accent.rose`). The row is
  shown only when `themeName() === 'vivid'` (`hidden` otherwise; `renderSettings` toggles it).
  Click/arrows → `changeSetting({ themeAccent })`. `.segmented--4 { grid-template-columns: repeat(4, 1fr); }`.
- `__vortexTest.scrollSettings('accent')` scrolls to `#accentSeg`'s row.
- `renderSwitches`: the Effects lock stays Formal-only.

### 6.4 Defaults and the one-time migration (config.js)

- `DEFAULT_THEME = 'vivid'`; `defaultConfig()` has `themeAccent: 'azure'` and `themeMigratedVivid: true`
  (a brand-new config is already "migrated").
- In `createConfig` load (after validation/fallback, before the first write-back): when the file
  existed and `data.themeMigratedVivid !== true`: if the effective `theme` is `'formal'` (explicit or
  through the old default) set `theme = 'vivid'`; in every case set `themeMigratedVivid = true` and
  rewrite the file. A stored `'calm'` is kept. Batu asked for the new look; he can switch back in
  Settings and that choice is then never overridden again.
- `themeMigratedVivid` is not in `SETTABLE` and is not a secret (it reaches the renderer, unused).

### 6.5 Version

- `package.json` `"version": "0.5.0"`. `/vortex-health` and the Codex `clientInfo` read it from there
  (no literal version string tests exist today; `hook-server.test.js` only checks the type).
- README: add `docs/SPEC-v0.5.md` to the spec list (README.md L34).

### 6.6 Step 5 tests

- `test/config.test.js`: `theme` defaults to `vivid` for new configs; `themeAccent` default `azure`,
  bad values refused (`'neon'`, `''`, `null`, `'Azure'`); migration: a file with `theme: 'formal'` and
  no flag → `vivid` + `themeMigratedVivid: true` on disk; a file without `theme` → `vivid`; a file
  with `theme: 'calm'` → stays `calm`, flag set; a file with `theme: 'formal', themeMigratedVivid: true`
  → stays `formal`. (The existing test "defaults to formal" is rewritten accordingly.)
- `test/theme.test.js`: Formal stays the last section with the exact tokens (unchanged assertions);
  **new**: the Vivid section exists exactly once and sits before the Formal mark; every rule in it is
  scoped to `data-theme="vivid"`; it defines every token of §6.2 with those exact values; the four
  `data-accent` blocks exist; shader `attributeFilter` includes `data-accent` and the `PALETTES` map has
  `vivid`; `#themeSeg` values are `['vivid', 'formal', 'calm']` and remain the first row of General;
  `#accentSeg` has `['azure', 'violet', 'teal', 'rose']`.
- `test/i18n.test.js` passes.

### 6.7 Step 5 smoke scenes (EN and TR)

Because Vivid is now the default, **every existing scene renders in Vivid** (closed island, open
views, Limits with the chart and pace line, Settings, the pill date shots, the limits scenes).
`captureCalm()` must return to `'vivid'`, and `smokeThemeChoice()` clicks `calm` → `formal` → `vivid`,
asserting after each: the attributes, that Effects is locked **only** in Formal, that the canvas is
`display: none` only in Formal, that `#accentRow` is visible only in Vivid, and that the stored
`effects` value never changed. Added scenes:

- `formal-pill`, `formal-home`, `formal-limits`, `formal-settings`: the compact idle pill, Home,
  Limits (scrolled to the chart) and Settings › General in Formal, so the black theme stays covered.
- `vivid-accent-rose`: Settings › General scrolled to `#accentSeg` after clicking **Rose** for real
  (assert `ctx.config.get().themeAccent === 'rose'` and `#island[data-accent="rose"]`), then back to
  azure through `setSettings`.
- Under `VORTEX_SMOKE_EXTRA`, uncounted `extra-vivid-accent-<violet|teal>` Home captures.

Update the counter to `(37 + 12 + 2 + 7 + 4 + 4 + 2 + 2 + 2 + 1 + 5) * 2 = 156` and rewrite its comment.

---

## 7. New and changed EN/TR strings

Each step adds the keys it uses. Placeholders must match in both files.

| key | en | tr |
|---|---|---|
| limits.renewsAt | Renews {date} | Yenilenir {date} |
| limits.renewsIn | in {time} | {time} sonra |
| limits.left | {pct}% left | %{pct} kaldı |
| dur.h | {h} h | {h} sa |
| dur.d | {d} d | {d} g |
| dur.dh | {d} d {h} h | {d} g {h} sa |
| dur.days | {n} days | {n} gün |
| dur.dayOne | 1 day | 1 gün |
| dur.hourOne | 1 hour | 1 saat |
| pill.renew | Renews in {time} | {time} sonra yenilenir |
| notify.renewTitle | {window} limit renews in {time} | {window} limit {time} sonra yenilenecek |
| notify.renewBody | {agent} · {pct}% left | {agent} · %{pct} kaldı |
| settings.renewDays | Remind me before the weekly limit renews | Haftalık limit yenilenmeden önce hatırlat |
| settings.renewDaysHint | A notification and an island card this many days before renewal | Yenilenmeden bu kadar gün önce bildirim ve ada kartı |
| settings.renewDays1 | 1 day | 1 gün |
| settings.renewDays2 | 2 days | 2 gün |
| settings.renewDays3 | 3 days | 3 gün |
| settings.renewDayOne | Also remind me 1 day before | 1 gün kala da hatırlat |
| settings.renewHour | 5-hour renewal reminder | 5 saatlik yenilenme hatırlatması |
| settings.renewHourHint | One hour before the 5-hour limit renews | 5 saatlik limit yenilenmeden bir saat önce |
| pace.fits | At this pace it lasts until renewal, ~{pct}% to spare | Bu hızla yenilenmeye kadar yeter, ~%{pct} artar |
| pace.runsOut | At this pace it runs out {when}, renews {renew} | Bu hızla {when} biter, {renew} yenilenir |
| pace.todayMorning | this morning | bu sabah |
| pace.todayAfternoon | this afternoon | bu öğleden sonra |
| pace.todayEvening | this evening | bu akşam |
| pace.todayNight | tonight | bu gece |
| pace.tomorrowMorning | tomorrow morning | yarın sabah |
| pace.tomorrowAfternoon | tomorrow afternoon | yarın öğleden sonra |
| pace.tomorrowEvening | tomorrow evening | yarın akşam |
| pace.tomorrowNight | tomorrow night | yarın gece |
| pace.dayMorning | {day} morning | {day} sabahı |
| pace.dayAfternoon | {day} afternoon | {day} öğleden sonrası |
| pace.dayEvening | {day} evening | {day} akşamı |
| pace.dayNight | {day} night | {day} gecesi |
| chart.title | {agent} · last 7 days, share of the {window} limit used each day | {agent} · son 7 gün, her gün kullanılan {window} limit payı |
| chart.bar | {day}: {pct}% | {day}: %{pct} |
| chart.empty | {day}: no data | {day}: veri yok |
| renewed.weekly | Weekly limit renewed | Haftalık limit yenilendi |
| renewed.fiveHour | 5-hour limit renewed | 5 saatlik limit yenilendi |
| renewed.days | {n}-day limit renewed | {n} günlük limit yenilendi |
| notify.renewedTitle | {window} limit renewed | {window} limit yenilendi |
| notify.renewedBody | {agent} · {pct}% used | {agent} · %{pct} kullanıldı |
| pill.cdFive | 5h | 5s |
| pill.cdWeek | 7d | 7g |
| pill.cdDays | {n}d | {n}g |
| pill.countdownLabel | {window} limit renews in {time} | {window} limit {time} sonra yenilenir |
| dur.cd | {d}d | {d}g |
| dur.cdh | {d}d {h}h | {d}g {h}sa |
| dur.chm | {h}h {m}m | {h}sa {m}dk |
| dur.cm | {m}m | {m}dk |
| settings.pillDateCountdown | Countdown | Geri sayım |
| settings.pillDateNoCountdown | No data | Veri yok |
| launch.title | Usage at a glance | Kullanıma bir bakış |
| launch.fiveHour | 5-hour {pct}% | 5 saat %{pct} |
| launch.weekly | weekly {pct}% | haftalık %{pct} |
| launch.renews | renews {day} | {day} yenilenir |
| launch.codex | Codex {window} {pct}% | Codex {window} %{pct} |
| notify.launchTitle | Vortex · your limits right now | Vortex · şu anki limitlerin |
| settings.launchSummary | Summary at launch | Açılışta özet |
| settings.launchSummaryHint | A short usage card each time Vortex starts | Vortex her açıldığında kısa bir kullanım kartı |
| theme.vivid | Vivid | Canlı |
| settings.themeAccent | Accent colour | Vurgu rengi |
| accent.azure | Azure | Gök mavisi |
| accent.violet | Violet | Mor |
| accent.teal | Teal | Turkuaz |
| accent.rose | Rose | Gül |

Existing keys reused without change: `limits.window.*`, `limits.used`, `limits.reset`, `dur.min`,
`dur.hm`, `pill.pct`, `pill.pctLabel`, `agent.claude`, `agent.codex`, `settings.effectsFormal`.
`limits.resetsIn` / `limits.resetsAt` stay (used by `resetText` for toasts and the limit pill).

---

## 8. Summary of files by step

| Step | New files | Changed files |
|---|---|---|
| 1 | src/main/limit-renew.js, test/limit-renew.test.js | limits-format.js, limit-alerts.js (normalizeState, shouldDeliver), config.js, main.js (runLimits, onRenewAlert, SETTABLE, fallback dictionary, smoke), island.js, index.html, island.css, sound.js, locales, limits-format.test.js, config.test.js |
| 2 | src/main/usage-history.js, src/shared/pace.js, test/usage-history.test.js, test/pace.test.js | main.js (startLimits, runLimits, limitsState, limitsKey, shutdown, smoke), island.js, index.html (script tag), island.css, locales, limits-format.test.js |
| 3 | — | limit-renew.js (+ detectRenewals), limit-renew.test.js, main.js, island.js, index.html, island.css, sound.js, pill-date.js, config.js (PILL_DATES), locales, pill-date.test.js, config.test.js, limits-format.test.js |
| 4 | src/main/launch-summary.js, test/launch-summary.test.js | config.js, main.js, island.js, index.html, island.css, locales, config.test.js, limits-format.test.js |
| 5 | — | island.css (Vivid section + swatches + segmented--3/4), island.js, shader.js, lumo.js (only if a hook is needed), index.html, config.js, main.js (SETTABLE, smoke), locales, package.json, README.md, theme.test.js, config.test.js |

## 9. Open risks and decisions for the main agent and Batu

1. **No per-model number exists.** Claude Code sends account-wide `rate_limits` only; "Fable usage"
   is shown as the 5-hour and weekly windows. If a future status-line payload carries per-model keys,
   `usage.ingestClaude` is the place to read them (a new `kind` or a model suffix in the window key).
2. **Renew alerts depend on `resetsAt` from the status line.** They fire only while the Claude data is
   fresh enough to have a weekly window; with no session open for days, the window may already be past
   and the reminder is skipped. Catch-up marks silently anything missed by more than 6 h.
3. **Focus mode skips renew reminders and keeps them fired.** A reminder due while focus mode is on is
   lost for that window (not re-delivered later). Thresholds keep their level-3 exception.
4. **Pace is an estimate.** Early in a window (first 6 h) it says nothing; with few samples it uses the
   window's own average. The wording is always "at this pace". The 7-day chart measures the weekly
   window's daily consumption from max − min of the samples, so a day with a single sample reads 0.
5. **Celebration needs a previous snapshot.** The first run after an update never celebrates; a
   renewal that happens while Vortex is closed is celebrated at the next start only if usage.json
   still holds the old window (it does, so expect one cheer at that start).
6. **Launch summary on every start** also fires after a crash restart or an update relaunch; Batu can
   turn it off (`launchSummary`). Its toast follows `notifications` and is silenced by focus mode.
7. **Vivid becomes the default for everyone**, including existing Formal users (one-time migration).
   Switching back is one click and is remembered (`themeMigratedVivid`).
8. **Contrast.** The Vivid tokens were chosen for ≥ 4.5:1 on `--bg`/`--raised`; implementers must
   check text on the glass gradients and the accent-coloured primary buttons, and must not raise glow
   alphas above 0.35.
9. **Smoke count** grows from 132 to 156 (`(37 + 12 + 2 + 7 + 4 + 4 + 2 + 2 + 2 + 1 + 5) * 2`). Each
   step updates the literal formula and its comment, or `npx electron . --smoke` fails.
10. **Six pill-date tiles and three theme tiles** must fit the 700 px Settings card; verify with the
    `settings-pill-date` and `settings-theme` captures in both languages (Turkish names are longer).
11. **The Classic Limits page gets taller** (renew lines, pace line, chart). It already scrolls; verify
    `usage-limits`, `lumo-sleeping` and the new `usage-pace-*` captures in both sizes under
    `VORTEX_SMOKE_EXTRA`.
12. **limit-alerts.json schema grows** (`renew`, `celebrated`) with `version` kept at 1; older Vortex
    builds reading it drop the unknown blocks harmlessly.
