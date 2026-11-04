# Vortex 0.4: Codex, usage limits, focus mode, Formal black theme

This spec is the single source of truth for the 0.4 implementers. docs/SPEC.md and docs/SPEC-v0.2.md
still apply wherever this file says nothing new.

## Batu's request

The request that triggered this release, in Batu's own words:

> "60 80 90 olsun 2 siyah olsun … 10, 9 ama yüzde 90'da ama uyumasını sağlamak için ayarlama olsun,
> mesela 80 yapabilirim; 7, 6, 5, 4, 2, 1 olsun, başla."

What it means:

- **Limit warnings at 60 / 80 / 90 %**, with editable thresholds.
- **Theme option 2: black.** This becomes the "Formal / Resmi" theme.
- **Feature 10: focus mode.**
- **Feature 9: Lumo sleeps.** The default trigger is 90 %, and it can be changed (for example to 80).
- **Features 7, 6, 5, 4, 2 and 1:** last message preview, Codex approvals, Y/N keys, daily summary,
  session cost and duration, and context fullness.
- **Feature A:** Codex as a second agent.

Out of scope: the model/effort badge (feature 3) and the weekly history graph (feature 8).

## Ground rules (all steps)

- **Code and dependencies**
  - Original code only. Never read `%LOCALAPPDATA%\Programs\TwoCode` and never copy from any product.
  - No new npm dependencies and no native modules. Use CommonJS.
  - Main-process modules must load without Electron so plain Node can test them.
- **Never modify Batu's real configuration files.** These are `~/.claude/settings.json`,
  `~/.claude/statusline.sh`, `~/.codex/hooks.json`, `~/.codex/config.toml` and
  `%APPDATA%/vortex/config.json`.
  - Every installer takes an explicit path, plus an environment override that smoke mode forces.
  - Installer tests run only in `fs.mkdtempSync` folders.
  - The real install is done by the main agent after review.
- **Never start a model turn.** That means no `codex exec` and no `claude -p`.
  - `codex app-server` with `initialize`, `account/rateLimits/read` and `hooks/list` is allowed,
    because none of these make a model call.
  - Smoke and tests never spawn Codex at all.
- **Never stop Batu's running Vortex.** Smoke uses a temporary `userData`, which is already the case.
- **Commits**
  - Each step is one commit and leaves `npm test` and `npx electron . --smoke` green.
  - End every commit message with a blank line and then
    `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
  - Do not push.
- **Comment labels.** The code already uses "v0.4" and "v0.5" as internal comment labels (for example
  `effects` and `islandSize` in config.js, and CSS section titles). New comments and CSS section
  titles must name the feature instead: `/* ===== Codex ===== */`, `// limits:`, `// focus:`,
  `// theme:`. Never write "v0.4" in new comments.
- **Strings.** Every visible string comes from i18n and is added to both `en.json` and `tr.json` with
  the same `{placeholders}`. Turkish text uses correct Turkish characters. Turkish puts the percent
  sign before the number ("%64").

---

## 1. Data shapes (shared by every step)

### 1.1 Session (sessions.js, public `copySession`)

These fields are added to the existing shape:

```js
{
  // ...existing fields: id, project, cwd, status, prompt, activity, recent, lastMessage, error,
  //    startedAt, updatedAt, toolCount, subagents, model
  agent: 'claude' | 'codex',   // set in ensure() from event.agent; default 'claude'
  contextPct: number | null,   // Claude only: statusLine context_window.used_percentage (0-100, may be fractional)
  costUsd: number | null,      // Claude only: statusLine cost.total_cost_usd (client-side estimate)
  durationMs: number | null    // Claude: statusLine cost.total_duration_ms; Codex: null (the UI uses now - startedAt)
}
```

- `lastMessage` already exists (at most 600 characters, taken from `last_assistant_message` on Stop)
  and is reused for feature 7. Codex Stop events fill it in the same way.
- Pending (permission) objects gain `agent`.
- History entries gain `agent`. Old history entries without the field are read as `'claude'`.
- `store.setExtras(sessionId, {contextPct, costUsd, durationMs})` stores extras in a separate map,
  `extras: Map<id, {…, at}>`, holding at most 16 entries. Entries are pruned when their session ends
  or after 30 minutes without an update.
  - `copySession` merges the extras in.
  - Extras that arrive before a session's first hook are kept and appear once the session exists.
  - `setExtras` emits `'change'` only when a value actually changed, rounded to whole percent, cents and
    whole seconds. This keeps the 3-second statusLine heartbeat from triggering a broadcast storm.

### 1.2 Usage store (`src/main/usage.js`, new)

```js
usage = {
  claude: AgentUsage,
  codex: AgentUsage
}
AgentUsage = {
  agent: 'claude' | 'codex',
  source: 'statusline' | 'app-server',
  status: 'ok' | 'no-data' | 'off' | 'no-limits'      // claude
        | 'ok' | 'off' | 'not-logged-in' | 'api-key-auth' | 'codex-missing' | 'timeout' | 'error', // codex
  plan: string | null,            // codex planType ('free', 'plus', 'pro', …); claude: null
  blocked: boolean,               // codex: ordinaryUsageAllowed === false || rateLimitReachedType != null
  fiveHour: Window | null,
  weekly: Window | null,
  other: Window[],                // e.g. Codex free plan 30-day window (43200 min), Claude spend_limit
  updatedAt: number | null,       // ms epoch when the numbers were last confirmed by the source
  checkedAt: number | null        // ms epoch of the last read attempt (codex) / last POST (claude)
}
Window = {
  kind: 'fiveHour' | 'weekly' | 'days' | 'spend',
  usedPct: number,                // 0-100, may be fractional; UI rounds
  resetsAt: number | null,        // ms epoch (sources give unix SECONDS: multiply by 1000)
  windowMins: number | null       // 300, 10080, 43200, …
}
```

**Window kinds by duration.** Classify a window by its duration, never by its slot:

| `windowMins` | `kind` |
|---|---|
| 240–360 | `fiveHour` |
| 10020–10140 | `weekly` |
| any other value | `days` (shown as "N-day", with N = round(mins/1440)) |

The live probe showed why: Batu's Codex account is on the **free** plan and has only one 30-day window,
in the primary slot. It has no 5-hour window and no weekly window.

**Derived values.** These are computed and never persisted:

- **Fresh vs. stale.** A window is fresh when `resetsAt` is null or in the future. A window whose
  `resetsAt` has passed is shown as "Reset, waiting for new data" and counts as 0 % for the pill, alerts
  and sleep.
- **Stale.** Data is stale when `now - updatedAt > STALE_MS`:
  - Claude: 10 minutes. The statusLine heartbeat is every 3 s while any session is open.
  - Codex: 30 minutes.
  - Stale data is still shown, with "updated N min ago" and a stale note. It still counts for the pill,
    alerts and sleep, because usage only rises inside a window.
- **Peak.** `peak()` returns `{agent, window, usedPct}`: the highest fresh window across both agents.
  The pill badge uses it.

**Persistence.** The store is saved to `userData/usage.json` as `{version:1, claude, codex}`.
- Writes are atomic (temp file plus rename) and debounced by 2 s.
- The file is loaded at startup, so the last numbers and their age survive a restart.
- In smoke mode the file is never read or written; `ctx.fake.usage` is used instead.

**Claude merge rules.** `ingestClaude(statuslineJson, now)` takes a whole statusLine payload. Each
idle session keeps re-sending an old snapshot, so the rule is never "last received wins". For each of
`five_hour`, `seven_day` and `spend_limit`:

1. Ignore the incoming window if its `resets_at` is already past.
2. If the stored window has a past `resetsAt`, replace it with the incoming one.
3. If the incoming `resets_at` is more than 60 s later than the stored one, it is a newer window:
   replace the stored one.
4. If the two `resets_at` values are within 60 s of each other, it is the same window: keep
   `max(usedPct)`.
5. If the incoming window is older, ignore it.

Other details:
- `updatedAt` becomes `now` whenever a payload carries `rate_limits` (even with unchanged numbers).
- If `rate_limits` is missing from a payload, keep the stored data.
  - `status` is `'no-data'` while no payload has ever carried `rate_limits`.
  - It is `'no-limits'` after more than 3 payloads with `cost` but without `rate_limits` within
    10 minutes. That is how API-key and non-Pro/Max accounts look.
  - It is `'off'` when the statusLine tap is not installed.
- `seven_day` becomes `weekly`. `spend_limit` goes into `other` with kind `spend`.

**Codex.** `ingestCodex(result)` replaces the Codex record whole, taking the result from the poller
(§3.3). A failed read keeps the last good windows, sets `status` to the failure reason and updates
`checkedAt`, but not `updatedAt`.

### 1.3 Alert state (`src/main/limit-alerts.js`, new, pure)

```js
// persisted in userData/limit-alerts.json
{ version: 1, windows: { '<agent>:<kind>:<windowMins>': { resetsAt: number|null, fired: number[] /* thresholds */, peak: number } } }
```

### 1.4 Daily summary (`src/main/daily-summary.js`, new)

```js
// userData/daily-summary.json
{ version: 1, days: { 'YYYY-MM-DD' /* LOCAL date */: {
    claude: { sessions: number, allowed: number, denied: number, activeMs: number },
    codex:  { sessions: number, allowed: number, denied: number, activeMs: number } } } }
```

### 1.5 New config keys (config.js `defaultConfig`)

| key | default | validation (main.js `SETTABLE`) | notes |
|---|---|---|---|
| `theme` | `'formal'` | `CHOICES`: `'formal' \| 'calm'` | `'calm'` is the current look |
| `focusMode` | `false` | bool | replaces `doNotDisturb` (see §5.3) |
| `limitAlerts` | `true` | bool | turns warnings on or off (sound, toast and island attention) |
| `limitThresholds` | `[60, 80, 90]` | 3 integers, each 5..100, strictly ascending | a bad value from disk becomes the default |
| `lumoSleepAt` | `90` | integer 50..100 | sleep threshold |
| `codexHooksInstalled` | `false` | not settable from the renderer | set by connect/disconnect |
| `codexUsage` | `true` | bool | turns the app-server poller on or off |
| `statuslineTapInstalled` | `false` | not settable from the renderer | set by connect/disconnect |

- `island.js normalizeState` gets matching renderer defaults.
- `test/config.test.js` covers the defaults, the validation, the migration in §5.3, and that a bad
  `theme` or `limitThresholds` value falls back to its default.

---

## 2. STEP 1: Codex bridge (features A and 6)

Commit message: `Codex köprüsü: hook kurulumu, ajan rozeti, Codex onayları`.

### 2.1 Research results that this step relies on (Codex CLI 0.162.1)

- Hooks are on by default (`codex features list` shows `hooks stable true`), so `config.toml` does not
  need any change.
- The user file is `$CODEX_HOME/hooks.json`, where `$CODEX_HOME` defaults to `~/.codex`. Batu's file is
  `{}`. A `hooks.json.twocode-backup` file sits next to it; leave it alone.
- **Handler types.** There are `command`, `mcp_tool`, `prompt` and `agent` handlers. There is **no http
  handler**, so Vortex uses a `command` handler that runs `curl.exe`.
- **How Codex runs a command on Windows.** Codex runs `%COMSPEC% /C ""<command>""` with
  `CREATE_NO_WINDOW` and passes the event JSON on stdin.
  - `commandWindows` overrides `command` on Windows.
  - `timeout` defaults to 600 s. `SessionEnd` and `Interrupt` default to 1 s, with a maximum of 3 s.
  - Even async hooks have their stdout turned into context, so status hooks must print nothing.
- **Approving and denying is officially supported, so feature 6 gets real buttons.** It works through
  the `PermissionRequest` hook, which must be synchronous.
  - The hook's stdout must be
    `{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}`
    or the deny form, with `"message"`. This is the same shape as Claude's, so `decisionBody()` is
    reused.
  - Empty output means "no decision", and Codex then shows its own prompt.
  - Never return `updatedInput`, `updatedPermissions` or `interrupt`. Codex refuses those ("fail
    closed").
- **Trust.** Codex runs a hook only after Batu has reviewed and trusted it once, with `/hooks` in the CLI
  or **Settings › Hooks** in the Codex app.
  - Trust is stored in `config.toml` as `hooks.state.'<hooks.json path>:<event>:<groupIdx>:<handlerIdx>'`
    with `trusted_hash`.
  - The trust key depends on position, and editing a hook's definition changes its hash.
  - Therefore:
    - (a) Vortex appends its groups at the **end** of each event array.
    - (b) The hook command must **never contain the port or the token**. Both live in a curl config
      file (§2.3) so they can change without a new trust prompt.
    - (c) Vortex **never** writes trust itself. A programmatic `config/value/write` was proven to work,
      but it skips Batu's review, so it is not used.

### 2.2 `src/main/codex-installer.js` (new, Electron-free)

Its API mirrors `hook-installer.js`:

```js
install({ hooksPath, curlConfigPath, port, token, now })   -> { changed, backup?, path }
uninstall({ hooksPath, curlConfigPath, now })               -> { changed, backup?, path }
status({ hooksPath, curlConfigPath, port, token })          -> { installed, upToDate, events, error? }  // never throws
writeCurlConfig({ curlConfigPath, port, token })            -> { changed }
```

- **Default `hooksPath`.** `process.env.VORTEX_CODEX_HOOKS || path.join(process.env.CODEX_HOME || ~/.codex, 'hooks.json')`.
  Smoke mode forces `VORTEX_CODEX_HOOKS = userData/codex-hooks.smoke.json`, the same way
  `VORTEX_CLAUDE_SETTINGS` is forced today.
- **`curlConfigPath`.** `path.join(app.getPath('userData'), 'codex-hook.curl')`. Main passes it in.
- **Shared code.** Move `readSettings`, `serialize`, `writeAtomic`, `makeBackup` and `listBackups` out
  of `hook-installer.js` into `src/main/json-file.js`, keeping their behaviour unchanged.
  `hook-installer.js` re-imports them, and its tests must stay green unchanged.
  - Reading keeps BOM, CRLF and trailing-newline handling, rejects UTF-16, and treats an empty file as
    `{}`.
  - Writes are atomic, backups are named `<file>.vortex-backup-YYYYMMDD-HHMMSS[-n]`, and at most 5 are
    kept.

**The curl config file.** `<userData>/codex-hook.curl`. It holds the token and is rewritten whenever the
port or token changes, without touching `hooks.json`:
```
url = "http://127.0.0.1:<port>/vortex-hook/codex"
header = "X-Vortex-Token: <token>"
header = "Content-Type: application/json"
header = "Expect:"
```

**The hook commands.** These are written to `commandWindows`, and also to `command`, because Codex
requires `command`.
```
STATUS  : %SystemRoot%\System32\curl.exe -sf -o NUL --noproxy * --connect-timeout 1 -m 3 -A vortex-codex-hook -K "<curlConfigPath>" --data-binary @- || exit /b 0
END     : %SystemRoot%\System32\curl.exe -sf -o NUL --noproxy * --connect-timeout 1 -m 2 -A vortex-codex-hook -K "<curlConfigPath>" --data-binary @- || exit /b 0
PERMIT  : %SystemRoot%\System32\curl.exe -sf --noproxy * --connect-timeout 1 -m 55 -A vortex-codex-hook -K "<curlConfigPath>" --data-binary @- || exit /b 0
```

- The full System32 path matters, because Git Bash puts a different `curl.exe` on PATH.
- `-f` keeps a 401 or 500 body from ever being read as a decision.
- `|| exit /b 0` makes every failure "no output, exit 0", which Codex reads as "no decision".
- **Marker.** A hook belongs to Vortex when `type === 'command'` and its command contains
  `vortex-codex-hook`.
- **Check the `-K` file form first.** The research verified the `-H @file` form, not `-K`. Before
  building on `-K`, the implementer must check it with a Windows-only integration test (§2.7). If `-K`
  fails, use `-H @"<headersFile>"` and put the URL inside the command. In that case a port change also
  rewrites `hooks.json`, and Batu has to trust it again; say so in the Settings note.

**Groups that install writes.** One group per event, appended **last** in that event's array:

| Event | async | timeout | command |
|---|---|---|---|
| SessionStart | true | 5 | STATUS |
| UserPromptSubmit | true | 5 | STATUS |
| PreToolUse | true | 5 | STATUS |
| PostToolUse | true | 5 | STATUS |
| PermissionRequest | **false** | 60 | PERMIT |
| Stop | true | 5 | STATUS |
| SubagentStart | true | 5 | STATUS |
| SubagentStop | true | 5 | STATUS |
| Interrupt | true | 3 | END |
| SessionEnd | true | 3 | END |

- Each group is `{ "hooks": [ { "type":"command", "command":…, "commandWindows":…, "timeout":…, "async":… } ] }`.
- Leave out `matcher` (none means "match everything") and `statusMessage`.

**Install, uninstall and status.**
- Install and uninstall follow `hook-installer` exactly:
  - strip the Vortex hooks in place, keep everyone else's hooks, and drop only the groups this empties;
  - if the result equals the original text, report `{changed:false}` and write nothing (idempotent);
  - otherwise make a backup, then write atomically.
- Uninstall also deletes event keys that are now empty, and deletes `hooks` if it ends up empty. On
  Batu's file this restores `{}` byte for byte.
- `status.upToDate`: each event has exactly one Vortex group, at the **last** index of its array, with
  the exact command, timeout and async values above. The curl config file must also exist and match the
  port and token.

### 2.3 Hook server (`hook-server.js`)

- New route: `POST /vortex-hook/codex`. It uses the same token check, the same 1 MB limit and the same
  400/401/413 handling.
  - Before calling `store.handle`, the body passes through `normalizeCodexEvent()`
    (`src/main/codex-events.js`, new and pure), which adds `agent: 'codex'`.
  - `POST /vortex-hook` stays Claude-only and tags `agent: 'claude'`.
- `normalizeCodexEvent(body)`:
  - **Field names.** They already match Claude's: `session_id`, `cwd`, `hook_event_name`, `tool_name`,
    `tool_input`, `tool_use_id`, `last_assistant_message`, `model`, `source`, `agent_id`, `agent_type`.
  - **Tool mapping** for `toActivity`:
    - `apply_patch` becomes `Edit`.
    - For `apply_patch`, the target is the first `*** Update File:`, `*** Add File:` or
      `*** Delete File:` path in `tool_input.input` or `tool_input.patch`.
  - **Interrupt** becomes `{hook_event_name:'Stop'}`. It keeps `last_assistant_message: null` and sets
    `interrupted: true`, and the session status becomes `'idle'`, not `'done'`. sessions.js gets a small
    branch for this; Claude's own Stop behaviour does not change.
  - `SessionStart` with `source: 'compact'` is handled as it is for Claude.
  - `permission_mode`, `turn_id` and `transcript_path` are dropped.
- **Permission holding** (`holdPermission(body, res, {agent})`):
  - For Codex: `waitMs = min(permissionWaitSeconds, 50) * 1000`.
    - The hook timeout is 60 s and curl's limit is 55 s.
    - While Vortex holds the request, Codex's own prompt stays hidden, so the wait is kept short.
  - On timeout, send an empty 200 and call `resolvePending(id, {keepWaiting:true})`; Codex then shows
    its own prompt.
  - The decision body is `decisionBody(behavior)`. For Codex, the deny message is
    `'Denied in Vortex'`.
  - `answerPermissions=false` applies to both agents: send an empty 200 at once.
- **Health check.** `GET /vortex-health` adds `routes: ['claude','codex','statusline']` so connections
  can be diagnosed.

### 2.4 Main (`main.js`)

- `connectCodex()` / `disconnectCodex()` mirror `connectClaude`/`disconnectClaude`:
  - set `codexHooksInstalled`, write or remove the curl config file, then call `refreshConnection()`;
  - `ctx.connection` gains a `codex: {installed, upToDate, trust, error}` block.
- **Port or token change.** `startServer` (when the port changes) and the token heal **only** call
  `writeCurlConfig`. They never rewrite `hooks.json`, and therefore never trigger a new trust prompt.
- **Healing.** `healCodex()` runs at startup. It rewrites the curl config file, and reinstalls the hooks
  only when `status.installed && !upToDate` for a reason other than the port or token. It never runs in
  smoke, and never under a `VORTEX_DEV_DIR` instance that does not own the hooks.
- **Trust status** (`src/main/codex-rpc.js`, new).
  - It provides `runCodexRpc(calls, {bin, timeoutMs, spawnImpl})`: a one-shot stdio app-server client
    with `initialize`, `initialized`, then each call, and it closes stdin when done. See §3.3 for how
    `bin` is found.
  - `codexHookTrust()` calls `hooks/list` and returns `'trusted' | 'untrusted' | 'modified' | 'managed' | 'unknown'`
    for the Vortex entries.
  - It runs only after connect, when Settings opens, and at most once a minute. It is never polled in
    the background.
  - Its result goes into `ctx.connection.codex.trust`.
- **Keyboard and toggle.** `toggleIsland()` gets a new rule: if the island is expanded and visible
  **and** a permission is pending **and** the window does not have focus, then `focusIsland()` instead of
  collapsing it. This is what makes the keyboard Y/N in §5.2 reachable without a mouse.

### 2.5 Renderer

- **Agent badge.** Session cards, permission cards and history rows get an agent badge: a small chip
  showing `agent.claude` or `agent.codex`.
  - In the Calm theme the chip uses `--c-claude` for Claude and a new `--c-codex: #9fc3c9` for Codex.
  - In the Formal theme it is an outlined grey chip (see §6).
- **Tab text.** The `claude` tab keeps its internal id. Only its text changes:
  - `tab.claude` becomes "Agents" / "Ajanlar";
  - `head.claudeA`/`head.claudeB` become "Agent"/"activity" in EN and "Ajan"/"etkinliği" in TR.
- **Pill.** The pill title in claude mode shows the agent name when sessions from both agents are open
  (for example "Codex · vortex").
- **Codex connection row.** It sits in Settings › General, directly under the Claude connection row:
  `#codexStatus`, `#codexText`, `#codexNote`, `#btnCodex`, `#btnCodexUpdate`.
  - The note shows `settings.codexReview` while trust is not `trusted`/`managed`.
  - It shows `settings.codexMissing` when Codex cannot be found.
- **Notifications.** The `{agent}` placeholder is added to `notify.doneTitle`, `notify.permissionTitle`
  and `notify.errorTitle`. `notifyFor()` passes the agent's display name.

### 2.6 Preload, IPC and tray

- **Preload.** Add `codexConnect` and `codexDisconnect` (channels `vortex:codex-connect` and
  `vortex:codex-disconnect`, registered with `handleIsland`).
  - Add a `CODEX_BRIDGE` list to `shell.test.js`.
  - The invoke count goes from 27 to **29**.
- **Tray.** Add "Connect Codex" / "Disconnect Codex" (`tray.codexConnect`, `tray.codexDisconnect`) under
  the Claude item. The tray template test is updated to match.

### 2.7 Step 1 tests

- `test/codex-installer.test.js`, temp folders only:
  - Install into `{}`, into a file with foreign hooks, and into one with foreign groups in the same
    event. The Vortex groups end up last and foreign hooks are untouched.
  - The command strings are exact.
  - Install is idempotent (`changed:false`). Uninstall restores the original bytes exactly, both for
    `{}` with no newline and for a pretty file with CRLF.
  - Backups are rotated (at most 5, using a fake clock). Invalid JSON is refused and the file is left
    unchanged.
  - The curl config file is written, and a port change rewrites it while `hooks.json` stays the same.
  - `status`: `upToDate` is true; it turns false when a foreign group is appended after ours or a field
    was edited.
- `test/codex-events.test.js`: `apply_patch` maps to an edit with the right target; Interrupt makes the
  session idle; Stop sets `lastMessage`; the `agent` tag is set; Codex session payloads go through the
  real store.
- `test/hook-server.test.js` additions:
  - `/vortex-hook/codex` returns 401 on a bad token and 200 with an empty body for status events.
  - A Codex PermissionRequest is held and `decide('allow')` returns the exact JSON.
  - The 50 s cap is used (assert the `waitMs` given to the fake store).
  - `answerPermissions=false` gives an empty 200.
- `test/codex-cmd.test.js`, run only when `process.platform === 'win32'`:
  - Write the curl config for a test server on port 0, then run the exact PERMIT and STATUS commands
    through `cmd.exe /d /s /c` with JSON on stdin.
  - The decision JSON must come through byte for byte; with the server closed, the result is exit 0 and
    empty stdout in under 2 s.
  - A 401 also gives exit 0 and empty stdout.
  - This test decides between `-K` and `-H @file` (§2.2).
- `test/sessions.test.js`: the `agent` field, the history `agent` field, and reading history entries
  that have no agent.
- `test/codex-rpc.test.js`: a fake `spawnImpl` (a PassThrough child) covers the `hooks/list` parse,
  ENOENT reported as `codex-missing`, and the timeout.

### 2.8 Step 1 smoke scenes (EN and TR)

- `codex-cards`: the Agents tab with one working Claude session and one Codex session waiting on a Bash
  approval, both showing badges.
- `codex-permission`: a Codex PermissionRequest sent through the real `postHook` on the
  `/vortex-hook/codex` path, showing the card.

Update the smoke counter to `(37 + 12 + 2) * 2`.

---

## 3. STEP 2: Usage backend (B, 1, 2, 7 data, 9 logic)

Commit message: `Limit altyapısı: durum satırı musluğu, Codex limit okuyucu, uyarı motoru`.

### 3.1 The statusLine tap script (`src/helpers/statusline-tap.js`, plain Node with no requires outside node:)

- **Usage:**
  `"<node.exe>" <tapPath> <port> <token> <base64(original command) | -> [<bashPath>]`.
- **What it does:**
  1. Reads all of stdin. A 1.5 s guard handles a stdin that never closes.
  2. Starts a POST to `http://127.0.0.1:<port>/vortex-statusline` with the headers `X-Vortex-Token` and
     `Content-Type: application/json`, using `agent:false` and a hard 250 ms limit. It ignores every
     error and never prints or logs anything.
  3. At the same time it spawns `<bashPath> -c <original>` with `stdio: ['pipe','inherit','inherit']`,
     `windowsHide`. It writes the same stdin bytes to the original command and ignores EPIPE. Because
     the output is inherited, stdout stays byte-exact.
  4. It exits with the original command's exit code, after waiting at most 60 ms more for the POST.
  5. With `-` (there was no original status line) it prints the short line `<model.display_name> · ctx <n>%`.
- **Where it lives.** The installer copies it to `<dir of settings.json>/vortex-statusline-tap.js`, a
  stable path that does not move with the repo. The copy is updated whenever its hash differs.
- **Measured cost.** About 100 ms extra per run. Batu's real `statusline.sh` output was byte-identical
  through the tap.

### 3.2 `src/main/statusline-installer.js` (new, Electron-free, uses json-file.js)

```js
install({ settingsPath, port, token, nodePath, bashPath, allowNew = false, now }) -> { changed, state: 'installed'|'already-installed'|'refused-not-command'|'refused-no-statusline', backup? }
uninstall({ settingsPath, now }) -> { changed, state: 'restored'|'removed'|'left-user-command'|'not-installed', backup? }
status({ settingsPath, port, token, nodePath }) -> { installed, upToDate, hadOriginal, error? }
```

- **Default `settingsPath`.** The same as hook-installer: `VORTEX_CLAUDE_SETTINGS` or
  `~/.claude/settings.json`. Smoke already redirects it.
- **Sidecar file.** `<settingsDir>/vortex-statusline.json` holds
  `{ v:1, hadStatusLine, original /* exact statusLine value */, addedRefreshInterval, tapCommand, installedAt }`.
  It is written **before** settings.json.
- **Install:**
  - Refuse (`refused-not-command`) if `statusLine` exists but is not
    `{type:'command', command:<string>}`.
  - With no `statusLine` and `allowNew=false`, refuse (`refused-no-statusline`). The reason: a new
    status line hides Claude Code's footer hints, so it must be opt-in.
  - Otherwise replace **only** `statusLine.command`, in place, which keeps the key order,
    `refreshInterval`, `padding` and any unknown keys.
  - With `allowNew`, add `{type:'command', command, refreshInterval:3}` and record
    `addedRefreshInterval: true`.
  - Never add custom keys inside `statusLine`.
  - Make a backup before writing. A second install reports `already-installed` and writes nothing.
- **The tap command.**
  - It is `"<nodePath>" <tapPath> <port> <token> <base64(original.command)> "<bashPath>"`, with forward
    slashes everywhere.
  - The base64 alphabet is safe in both shells.
  - Claude Code runs status lines through Git Bash when it is installed, as it is here.
- **`nodePath`.** Found at install time from `where node` (it must exist), then
  `C:/Program Files/nodejs/node.exe`. As a last resort it falls back to Electron's `process.execPath`,
  with the bash-only prefix `ELECTRON_RUN_AS_NODE=1`.
- **`bashPath`.** Taken from `CLAUDE_CODE_GIT_BASH_PATH`, then `C:/Program Files/Git/usr/bin/bash.exe`,
  then `C:/Program Files/Git/bin/bash.exe`.
- **Uninstall:**
  - If the current command is ours, restore `original` exactly. If there was none, delete
    `statusLine`, and remove `refreshInterval` only if we added it.
  - If the sidecar is missing, recover the original by decoding the base64 argument.
  - If the user has replaced the command since, leave it alone (`left-user-command`) and delete only the
    sidecar.
  - Make a backup whenever something changes.
- **Byte check.** Batu's file is canonical 2-space JSON with LF line endings and a trailing newline, so
  install followed by uninstall must give **identical bytes**. A test checks this on a synthetic
  fixture with the same shape: his `statusLine` value plus hooks.
- **Main side:**
  - `connectStatusline()` and `disconnectStatusline()` set `statuslineTapInstalled`.
  - `healStatusline()` runs at startup and reinstalls when the port, token or node path is out of date.
    It never runs in smoke, and it uses the same `VORTEX_DEV_DIR` ownership rule as the hooks.
  - The Claude hook installer and the statusLine installer both edit settings.json. Main must call them
    one after the other (a simple promise queue), never in parallel.

### 3.3 Codex limits poller (`src/main/codex-usage.js`, new)

- **Finding the binary** (`resolveCodexBin()`, in `codex-rpc.js`):
  1. `process.env.VORTEX_CODEX_BIN`;
  2. `where codex.exe` (the first result ending in `.exe`);
  3. `%LOCALAPPDATA%\Programs\OpenAI\Codex\bin\codex.exe`.
  - The result is cached. If nothing is found, report `codex-missing`.
  - Spawn with `stdio:['pipe','pipe','ignore']`, `windowsHide:true` and no shell.
- **Reading the limits.**
  `readCodexLimits()` calls `runCodexRpc([{method:'account/rateLimits/read', params:{excludeResetCreditDetails:true}}])`.
  - Messages are newline-delimited JSON with no `jsonrpc` field. `initialize` sends `clientInfo`
    `{name:'vortex', title:'Vortex', version: package.json version}` and
    `capabilities {experimentalApi:false, requestAttestation:false}`.
  - The timeout is 15 s. Close stdin when done, and kill the child if it has not exited 3 s later.
  - Only one probe may be in flight at a time.
- **Parsing.**
  - Take the snapshot from `result.rateLimitsByLimitId.codex`, or else `result.rateLimits`.
  - Classify `primary`/`secondary` by `windowDurationMins` as in §1.2. `usedPct = usedPercent`,
    `resetsAt = resetsAt * 1000`.
  - `plan = planType`. `blocked = ordinaryUsageAllowed === false || rateLimitReachedType != null`.
- **Errors:**

| Error | Status |
|---|---|
| `-32600` message containing "chatgpt authentication" | `api-key-auth` |
| `-32600` message containing "authentication required" | `not-logged-in` |
| spawn ENOENT | `codex-missing` |
| no answer within the time limit | `timeout` |
| anything else | `error` |

- **Schedule.**
  - Read once 20 s after startup, then every 10 minutes.
  - Read again 5 s after a Codex `Stop` or `SessionEnd` hook event (debounced).
  - Read when the Limits page opens or `usageRefresh` is called, at most once per 60 s.
  - After `not-logged-in` or `api-key-auth`, back off to 1 hour.
  - After `codex-missing`, stop until the next app start or until Codex is connected.
  - `codexUsage=false` stops the timer.
  - Smoke and tests never start it.
- **Side effects to know about.** Each spawn briefly uses about 60–110 MB and writes Codex's own log and
  state SQLite files. That is harmless, and it is why the poller runs every 10 minutes and not every
  few seconds. No `account/rateLimits/updated` subscription: it never arrives for turns that run in
  other processes.

### 3.4 Statusline route (`hook-server.js`)

- `POST /vortex-statusline` uses the same token check (401) and a 256 KB body limit (413).
- It answers **204 immediately**, then calls `onStatusline(body)` asynchronously, wrapped in try/catch.
- `createHookServer` gets the new option `onStatusline`.
- In main, `onStatusline`:
  - drops a payload that is identical to the previous one for the same `session_id` (sha1 of the raw
    body) when it arrives within 30 s;
  - otherwise calls `usage.ingestClaude(body, now)` and
    `store.setExtras(body.session_id, {contextPct, costUsd, durationMs})`, then runs the alert engine.
- **Field mapping:**

| Statusline field | Vortex value |
|---|---|
| `context_window.used_percentage` | `contextPct` (null stays null) |
| `cost.total_cost_usd` | `costUsd` |
| `cost.total_duration_ms` | `durationMs` |
| `rate_limits.five_hour` | `fiveHour` |
| `rate_limits.seven_day` | `weekly` |
| `rate_limits.spend_limit` | `other[kind='spend']` |

### 3.5 Alert engine (`limit-alerts.js`, pure)

`evaluate(usage, state, {thresholds, now}) -> { state, alerts: [{agent, kind, windowMins, level /*1|2|3*/, threshold, usedPct, resetsAt}] }`

- Thresholds are `limitThresholds` (default `[60,80,90]`). Each threshold has a level: index 0 is
  level 1 (yellow), index 1 is level 2 (orange), index 2 is level 3 (red).
- For every fresh window of every agent, with key `agent:kind:windowMins`:
  1. **New window, so re-arm.** This applies when there is no stored entry, or the stored `resetsAt`
     differs from the current one by more than 60 s, or the stored `resetsAt` is past. Set
     `fired = []`, `peak = 0`, and `resetsAt = current`.
  2. **Fallback re-arm when a source gives no `resetsAt`.** If `usedPct` is at least 20 points below
     `peak` and below the lowest fired threshold, set `fired = []`.
  3. `peak = max(peak, usedPct)`.
  4. Let `t` be the **highest** threshold with `usedPct >= t` that is not yet in `fired`. If it exists,
     emit **one** alert at `t`'s level and mark `t` **and every lower threshold** as fired. A jump from
     50 to 85 therefore produces a single 80 alert and never a 60 alert afterwards.
- **Once per window.** A threshold never fires twice inside the same window, including across
  restarts, because `state` is saved to `userData/limit-alerts.json`. The file is debounced and written
  atomically, and never touched in smoke.
- **Threshold changes.** When the thresholds change, keep `fired` as it is, as a list of values. A new
  value that is already exceeded fires on the next evaluation. That is intended: Batu asked for it by
  changing the setting.
- **Startup.** If the app starts with usage already above thresholds and there is no stored state for
  that window, only the highest threshold fires.
- **When it runs.** After every `ingestClaude`/`ingestCodex`, and on a 60 s tick (for resets).
- **Delivery** (main `onLimitAlert(alert)`; the presentation itself comes in step 3):
  - Nothing happens when `limitAlerts` is false.
  - In focus mode, only level 3 is delivered (§5.3).
  - A delivered alert means:
    - a Windows toast (if `notifications` is on): `notify.limitTitle` / `notify.limitBody`;
    - `signalRenderer({type:'limit', level, agent, kind, windowMins, usedPct, resetsAt})`, which the
      renderer turns into a sound and island attention.

### 3.6 Lumo sleep rule (`usage.js` `sleepState(usage, {sleepAt, now})`)

- **When Lumo sleeps.** `sleeping = true` when any fresh window has `usedPct >= lumoSleepAt`, or when
  Codex `blocked` is true. Codex `blocked` has no window of its own, so its wake time is the Codex window
  with the latest `resetsAt`.
- **Wake time.** `wakeAt` is the latest `resetsAt` among the windows causing the sleep. Lumo wakes only
  when none of them are over the threshold any more.
- **Reason.** `reason` is `{agent, kind, windowMins, usedPct}` for the highest such window.
- **Timer.** Main schedules a timer at `wakeAt + 1 s` that re-evaluates and broadcasts. The 60 s tick is
  the backup.
- **State.** The broadcast state gains `limits: { usage, peak, sleep: {sleeping, wakeAt, reason}, thresholds, sleepAt }`.
  `buildState`, `island.js normalizeState` and `smokeBaseline` each get the field.

### 3.7 Preload, IPC and config

- **Preload.** Add `statuslineConnect`, `statuslineDisconnect` and `usageRefresh`. The invoke count
  goes from 29 to **32**, and `shell.test.js` gets a `LIMITS_BRIDGE` list.
- **Config.** Add the keys from §1.5: `limitAlerts`, `limitThresholds`, `lumoSleepAt`, `codexUsage` and
  `statuslineTapInstalled`. Changes take effect in `setSettings` as follows:

| Change | Side effect |
|---|---|
| threshold change | re-evaluate |
| `codexUsage` | start or stop the poller |
| `lumoSleepAt` | re-evaluate the sleep state |

### 3.8 Step 2 tests

- `test/statusline-tap.test.js` spawns the real tap script from a temp copy, against a fake original
  (`node fake-orig.js`, run through bash when Git Bash exists; otherwise the test is skipped):
  - stdout is byte-exact, including Turkish characters, and exit code 3 is kept;
  - the POST arrives with the token and the same bytes;
  - with the port refused, and with a server that accepts but never answers, the output is identical
    and the run takes under 1 s;
  - `-` prints the short line;
  - a stdin that never closes still exits by about 1.6 s.
- `test/statusline-installer.test.js`:
  - install then uninstall gives byte-identical files, both for Batu's statusLine shape and for the
    no-statusLine case with `allowNew`;
  - `refused-no-statusline` and `refused-not-command`;
  - a second install is idempotent;
  - recovery from a lost sidecar;
  - the user replaced the command, so it is left untouched;
  - backups are made and rotated;
  - key order is preserved.
- `test/codex-usage.test.js`:
  - fixtures parse correctly: the free plan (one 43200-minute window), Plus (300 + 10080), swapped
    slots, null windows, and the blocked flags;
  - errors map correctly: the two auth messages, ENOENT and timeout, using a fake `spawnImpl`;
  - single-flight, the schedule and the backoff, using fake timers.
- `test/usage.test.js`:
  - the Claude merge rules: past windows dropped, the newest window wins, max inside a window, 60 s
    jitter;
  - `no-data` vs `no-limits`;
  - staleness;
  - `peak()`;
  - persistence round-trip;
  - `sleepState` with the default 90 and a custom 80, the wake time, and Codex `blocked`.
- `test/limit-alerts.test.js`:
  - fires once per window;
  - a jump fires only the highest level;
  - re-arms after a reset;
  - the fallback re-arm on a drop;
  - custom thresholds `[50,75,85]`;
  - persistence across a reload;
  - starting up above the thresholds.
- `test/hook-server.test.js`: `/vortex-statusline` returns 204, 401 and 413, and `onStatusline` is
  called with the parsed body.
- `test/sessions.test.js`: `setExtras` before and after a session exists, no change event when the
  rounded values did not change, and pruning.
- `test/config.test.js`: the new keys.

Step 2 adds no smoke scenes, because there is no UI yet. It adds the `limits` field to `smokeBaseline`,
holding fake data that the later scenes use.

---

## 4. STEP 3: Limits UI (B, 1, 2, 7, 9)

Commit message: `Limit arayüzü: Limitler sayfası, pil rozeti, uyarılar, Lumo uykusu`.

### 4.1 Limits page (new tab `usage`)

- **Markup.** Add `div#viewUsage.view.view--usage[role=tabpanel][hidden]` before `#viewSettings`, and a
  dock button `#tabUsage[data-tab="usage"]` placed after `claude`, with a gauge SVG and
  `data-i18n="tab.usage"`.
- **JS.** Register it in `TABS`, `HEAD_NAMES` (`head.usageA`/`head.usageB`) and `VIEWS`, and add a
  `renderUsage()` dispatch.
  - Opening the page calls `api.usageRefresh()`, which is throttled in main.
  - The per-second tick updates the countdowns.
- **Dock width.** The Classic dock is 476 px wide and must fit 6 tabs. Check this in smoke. If it
  overflows, cut the inactive tab's horizontal padding from 10 to 7 px; never hide a tab.
- **Layout.** Two agent blocks, Claude first and Codex second. Each block has:
  - **Header row:** agent badge, plan (`limits.plan` when there is one), and on the right
    `limits.updated` with a relative age (`limits.justNow`, `limits.minAgo`, `limits.hoursAgo`).
  - **One row per window,** in the order fiveHour, weekly, days, spend:
    - the label: `limits.window.fiveHour`, `limits.window.weekly`, `limits.window.days {n}` or
      `limits.window.spend`;
    - a **4 px bar** filled to `usedPct` in the level colour;
    - the number `limits.used {pct}`;
    - the reset as `limits.resetsIn {time}` when under 24 h, or `limits.resetsAt {date}` otherwise
      (weekday plus HH:MM, in the locale);
    - a past window shows `limits.reset` instead.
  - **Status lines** in place of rows:

| Agent | Status | Text |
|---|---|---|
| Claude | `off` | `limits.tapOff` + a button that opens Settings › Limits |
| Claude | `no-data` | `limits.noData` |
| Claude | `no-limits` | `limits.claudeNoLimits` |
| Codex | `not-logged-in` | `limits.codexNotLoggedIn` |
| Codex | `api-key-auth` | `limits.codexApiKey` |
| Codex | `codex-missing` | `limits.codexMissing` |
| Codex | `timeout` / `error` | `limits.codexError` |
| Codex | `blocked` | `limits.blocked` chip |

  - **Stale note** in small grey text: `limits.stale`, with the agent name.
  - A refresh button (`limits.refresh`) for Codex.
- **Sleep banner.** When `sleep.sleeping`, show a banner at the top: a 22 px sleeping Lumo, then
  `limits.sleeping {time}` and `limits.sleepReason`.
- **Level colours.** Below the first threshold, use neutral `--text`/grey. At level 1 use `--c-lim-1`,
  at level 2 `--c-lim-2`, at level 3 `--c-lim-3` (defined in §6 and for Calm).

### 4.2 Pill % badge

- **Markup.** `<span id="pillPct" class="pill__pct" hidden><i class="pill__pct-dot"></i><b></b></span>`,
  placed after `#pillWeather` and before `#pillArtBtn`.
- **When it shows.** When `peak.usedPct >= thresholds[0]`, in the `idle`, `claude` and `music` modes.
  It is hidden in permission, OSD, peek and limit modes.
- **Text.** `Math.round(pct) + '%'` in EN and `'%' + Math.round(pct)` in TR (use `t('pill.pct', {pct})`).
  The dot uses the level colour, and `aria-label` comes from `pill.pctLabel {agent} {window} {pct}`.
- **Width.** The existing `sizePill` stretches the pill; the 340 px maximum still holds.

### 4.3 Alert presentation

- **Renderer.** `onSignal` handles `type:'limit'`.
  - It plays a sound (if `settings.sound`) from the new `sound.js` patterns, all original synthesis:
    - `limit1`: one soft 660 Hz sine, 140 ms;
    - `limit2`: two notes, 660 then 784 Hz;
    - `limit3`: three falling notes, 880, 740, 587 Hz, triangle wave.
  - It sets `limitFlash = {level, agent, kind, windowMins, usedPct, resetsAt, until: now + 6000}`.
- **Pill mode.** `computeMode` gets a new `limit` mode. It ranks after permission/waiting and user OSD,
  and before working. In this mode the pill shows:
  - `pill.limit {pct}` as the title;
  - `{agent} · {window} · {resetsIn}` as the subtitle;
  - `data-alert="1|2|3"` on `.island`. CSS draws a 1.5 px ring in the level colour that pulses three
    times, then stays thin until the flash ends. There are no large coloured areas.
- **Expanded island.** If the island is open, the matching window row on the Limits page pulses once.
- **No auto-expansion.** A limit alert never expands the island and never steals focus.

### 4.4 Lumo sleeping visuals

- `lumo.js` gets the new mood `sleeping`, added to `MOODS`. It has closed-eye lids (CSS on the existing
  eye elements: `scaleY(0.15)`), a slow 4 s breathing scale of 0.97 to 1.0, a dimmed core, and a small
  "z" glyph that floats up every 3 s. With reduced motion or `.no-anim`, these become a static
  closed-eyes pose with "z".
- **When it is used.** The renderer applies `sleeping` instead of the tone mood when `sleep.sleeping`
  **and** the tone is `idle` or `done`. Working, waiting and error moods always win, because Lumo still
  has to show live sessions.
- **Idle pill while sleeping.** The idle pill shows the sleeping Lumo, and `#pillSub` shows
  `pill.sleeping {time}` in place of the date. The clock stays.

### 4.5 Card extras (Agents tab)

- **Claude session cards** get a meta line: `card.context {pct}` · `{duration}` · `card.cost {cost}`.
  - Duration comes from `dur.min` / `dur.hm`. Cost uses 2 decimals, and the `≈` prefix marks it as an
    estimate. The title attribute is `card.costHint`.
  - Context % has a 3 px mini bar, coloured at level 2 from 80 % and at level 3 from 90 %.
  - Parts that are null are left out.
- **Codex cards** show only the duration, taken from `now - startedAt`.
- **Expanded card:** `card.thisSession {duration} {cost}`, for example "This session: 42 min · ≈ $1.80".
- **Last message preview** (feature 7): when `status === 'done'` and `lastMessage` is set, show the
  first non-empty lines, clamped to 2 lines with CSS and at most 160 characters.
  - Strip leading Markdown markers (`#`, `>`, `-`, `*`) and backticks.
  - Insert it with `textContent` only, never `innerHTML`.
  - The same preview appears in history rows (1 line).

### 4.6 Settings › Limits (new group `limits`)

- **Markup.** Add a nav button `data-group="limits"` (gauge icon, `settings.limits`) and
  `section.sgroup[data-group="limits"]` with these rows:
  1. `limitAlerts`: a switch (`settings.limitAlerts` / `settings.limitAlertsHint`).
  2. Three stepper rows (`settings.threshold1..3`), each `− [ 60 % ] +`, step 5, range 5..100.
     - If a change would break the ascending order, refuse it, show `settings.thresholdError` inline,
       and send nothing.
     - The level dot next to each row shows that level's colour.
  3. `lumoSleepAt`: a stepper, 50..100, step 5 (`settings.sleepAt` / `settings.sleepAtHint`).
  4. A Claude limits connection row (`settings.claudeLimits` / `settings.claudeLimitsHint`) with
     connect/disconnect, using `statuslineConnect` / `statuslineDisconnect`.
     - If install answers `refused-no-statusline`, show `settings.claudeLimitsNew` with a confirm
       button that calls install with `allowNew: true`.
  5. `codexUsage`: a switch (`settings.codexUsage` / `settings.codexUsageHint`).
- **Steppers.** They are real `<button>`s with `aria-label`s, and the value is `role="spinbutton"`
  with `aria-valuenow`. Arrow Up/Down on the focused value change it by 5.
- **Scroll hook.** Extend `__vortexTest.scrollSettings` with `limits`.

### 4.7 Step 3 tests

- `i18n.test.js` passes with every new key.
- A pure helper module `src/shared/limits-format.js` (window label, percent text, reset text, level for
  a value) gets `test/limits-format.test.js`, covering EN/TR percent order, the 24 h switch and the
  levels.
- `shell.test.js`: the `head.usage*` keys exist.

### 4.8 Step 3 smoke scenes (EN and TR)

| Scene | What it shows |
|---|---|
| `usage-limits` | Claude 5-hour 64 %, Claude weekly 31 %, Codex free plan 30-day 8 %, all fresh |
| `usage-stale` | Claude stale, updated 42 min ago; Codex not logged in |
| `pill-pct-64` | compact idle pill with a 64 % level-1 badge |
| `pill-pct-92` | compact idle pill at 92 % with the badge at level 3 and the sleeping Lumo with its wake time |
| `limit-alert` | compact pill in limit mode at 80 % (level 2) |
| `lumo-sleeping` | expanded Limits page with the sleep banner |
| `settings-limits` | Settings › Limits |

Update the counter to `(37 + 12 + 2 + 7) * 2`.

---

## 5. STEP 4: Daily summary, keyboard Y/N, focus mode (4, 5, 10)

Commit message: `Günlük özet, klavyeyle Y/N onayı ve odak modu`.

### 5.1 Daily summary (`daily-summary.js`)

`createDailySummary({file, now})` returns `{ onEvent(type, data), onDecision(agent, behavior), tick(), today(), days(), flush() }`.

- **`sessions`** counts the distinct session ids that got a `UserPromptSubmit` on that local day, per
  agent. A set of ids per day is kept in memory only; at most 200 entries.
- **`allowed` / `denied`** count the decisions made **in Vortex**, by click or keyboard, through
  `server.decide`. Timeouts are not counted. Answers given in the terminal cannot be seen. The UI says
  so with `summary.note`.
- **`activeMs`** is the time a session spends in `working` or `waiting`.
  - The store emits `'status'` (`{id, agent, from, to, at}`) on every status change. A new
    `emit('status', …)` in sessions.js does this.
  - The summary keeps the start time of each open interval and adds it up when the interval closes.
  - Intervals that cross local midnight are split between the two days.
  - The 60 s tick adds up open intervals, so a long session counts on the current day.
- **Day key.** The local date `YYYY-MM-DD`, computed from `now()` with the local timezone and not UTC.
  - At most **7 days** are kept; older ones are pruned when written.
  - "Resets at local midnight" simply means a new key. A timer set for the next local midnight triggers
    a broadcast.
- **Persistence.** The summary is written atomically, debounced by 5 s, and flushed on quit. It is never
  written in smoke.
- **State.** `limits.today = { claude:{…}, codex:{…} }` is added to the broadcast.
- **UI.** A "Today" card (`summary.title`) at the bottom of the Limits page, with one row per agent:
  `summary.sessions` · `summary.allowed` · `summary.denied` · `summary.active`. Below the rows comes
  `summary.note` in small grey text. With no activity, show `summary.empty`.

### 5.2 Keyboard Y/N (feature 5)

- **Rule: never take Y or N globally.** There is no `globalShortcut` for Y or N, and **no new global
  shortcut at all**.
- **How the island gets focus.** A permission request auto-expands the island without focus, as
  today. The island then gets focus in either of two ways:
  - Batu clicks it;
  - Batu presses the existing **Ctrl+Alt+V**. With the new step 1 rule, it now **focuses** the
    auto-expanded island while a permission is pending, instead of collapsing it.
- **Handling keys.** A document `keydown` handler in `island.js` passes keys through
  `src/shared/perm-keys.js` (pure, and tested):
  `keyDecision({key, repeat, ctrl, alt, meta, shift, targetTag, targetEditable, armed, allowDisabled, hasPending, focused})`
  returns `'allow' | 'deny' | null`.
  - It returns `'allow'` for `y`/`Y` and `'deny'` for `n`/`N`, comparing `key.toLocaleLowerCase('en')`.
  - It returns null when any of the following holds:
    - `repeat`, `ctrl`, `alt` or `meta` is true;
    - the key event's target is an editable element (input, textarea or contenteditable, such as the
      search fields);
    - there is nothing pending, or the window does not have focus;
    - the card is not armed yet;
    - `allowDisabled` is true (the input is cut off or contains suspicious characters) and the key is
      `y`. In that case the card shakes and stays undecided.
- **Which request it answers.** The key always acts on the **oldest pending** card, the first one in
  the rendered list. That card shows a 1 px white focus outline so it is clear which request the key
  will answer.
- **Arming.** The existing `ARM_MS = 700` also applies to keys. The timer restarts when the card
  appears **and** when the window gains focus (`window` `focus` event). A keydown that arrives earlier
  is ignored.
- **Hints.** Small `<kbd>` hints (`Y` / `N`) next to Allow and Deny, plus `perm.keysHint` under the
  card. They are visible only while `document.hasFocus()`.
  - `__vortexTest.setKeyHints(true)` forces them on for smoke.
- **Works for both agents.** Keyboard answers use the same `api.decide(id, behavior)` path, so Codex
  approvals work by keyboard too.

### 5.3 Focus mode (feature 10)

- **One switch replaces the old one.** `focusMode` replaces `doNotDisturb`, which today only silenced
  peeks of PC notifications. Two switches would confuse Batu.
- **Config migration.** In `config.load`: if the file has no `focusMode` key and
  `doNotDisturb === true`, set `focusMode = true`. Then delete `doNotDisturb` from the stored config.
  - `SETTABLE.doNotDisturb` stays one more release as an alias that sets `focusMode`.
  - `notifications.js readSettings` maps `dnd: cfg.focusMode`.
- **What it does while on:**

| Item | In focus mode |
|---|---|
| PC/app notifications | still collected and listed on the Notifications page; no peek, no sound |
| Agent `done` / `error` / `working` signals | no sound, no Windows toast, no pill flash; the status dot and lists still update |
| PC notifications, Codex/Claude statuses, limit alerts at levels 1–2 | stay **visible in lists, the pill badge and the Limits page**; muted only means no popup and no sound |
| Claude/Codex **permission requests** | unchanged: auto-expand, sound and toast still happen |
| **Level-3 limit alert** (default 90 %) | still delivered with sound, toast and island attention |

- **Toggles** all write the same key:
  - a tray checkbox item `tray.focus` (`type:'checkbox'`);
  - a switch in Settings › General (`focus.label` / `focus.hint`);
  - the existing switches in the Notifications page header and the Notifications settings group,
    re-pointed from `doNotDisturb` to `focusMode`, with the label changed to `focus.label`;
  - a small header chip on the Home page (`focus.on` when active; clicking it toggles).
- **Indicator.** While focus mode is on, the idle pill shows a 10 px focus glyph (a ring with a centre
  dot, monochrome) after the clock. The `notif.dnd` key is removed from both locales.

### 5.4 Step 4 tests

- `test/daily-summary.test.js` (fake clock):
  - counts sessions and decisions per agent, and a repeated prompt in the same session counts once;
  - active-time intervals, including the split across midnight;
  - 7-day pruning;
  - the local-date key;
  - the persistence round-trip;
  - the tick adding up open intervals.
- `test/perm-keys.test.js`: every rule in §5.2.
- `test/notifications.test.js`: `focusMode` suppresses the peek, and items are still stored.
- `test/config.test.js`: the `doNotDisturb` to `focusMode` migration and the alias.
- `test/limit-alerts.test.js` or the main-side gating helper `shouldDeliver(alert, cfg)`, exported
  from `limit-alerts.js`: focus mode passes only level 3, and `limitAlerts=false` passes nothing.
- `shell.test.js`: the tray template includes the focus checkbox.

### 5.5 Step 4 smoke scenes (EN and TR)

- `usage-today`: the Limits page scrolled to the Today card, with fake data: Claude 3 sessions,
  5 allowed, 1 denied, 1 h 12 min; Codex 1 session.
- `focus-on`: the compact idle pill with the focus glyph, plus the Home page with the chip on (use
  `capture` twice).
- `perm-keys`: a Claude permission card with the key hints forced on.

Update the counter to `(37 + 12 + 2 + 7 + 4) * 2`, where `focus-on` counts as 2.

---

## 6. STEP 5: Formal black theme as the default, theme selector, version 0.4.0

Commit message: `Resmi siyah tema varsayılan, tema seçici, sürüm 0.4.0`.

### 6.1 Mechanism

- **The `theme` attribute.** `config.theme` (default `'formal'`) is mirrored to
  `#island[data-theme]` and to `document.documentElement.dataset.theme` in `render()`, next to
  `data-fx` and `data-size`.
  - The current look is the `calm` theme. Its rules stay where they are.
- **One CSS section for Formal.** A single **last** section in `island.css`,
  `/* ===== Theme: Formal ===== */`, scopes everything as `.island[data-theme="formal"] …`. Put the
  `:root`-level tokens on `html[data-theme="formal"]`. Because it comes last, it wins the cascade.
- **Shader.**
  - `shader.js` adds `data-theme` to the MutationObserver `attributeFilter` and to its snapshot.
  - `effectsOn()` returns false when the theme is `formal`. The panel stays pure black, and the
    `.fx-static` fallback is not used in Formal.
  - The Settings `effects` switch is shown disabled in Formal, with the hint `settings.effectsFormal`.
  - The stored value is kept, so switching back to Calm restores it.
- **Calm theme tokens.** Calm gets `--c-lim-1: #dcc583`, `--c-lim-2: #e2a067` and `--c-lim-3: #e5877e`
  (on `:root`), and `--c-codex: #9fc3c9`.

### 6.2 Formal / Resmi tokens (exact values)

```css
html[data-theme="formal"], .island[data-theme="formal"] {
  --bg: #000000;
  --bg-2: #0a0a0a;
  --bg-3: #1f1f1f;
  --raised: #141414;
  --hover: #1c1c1c;
  --hover-2: #262626;
  --line: rgba(255, 255, 255, 0.08);
  --line-2: rgba(255, 255, 255, 0.12);
  --text: #ffffff;
  --dim: #b3b3b3;            /* 10.6:1 on #000 */
  --faint: #7a7a7a;          /* 4.9:1 on #000, ok for small text */
  --c-accent: #e6e6e6;       /* the single monochrome accent */
  --accent: #e6e6e6;
  --c-alert: #3a3a3a;        /* filled badges: graphite with white text */
  --c-violet: #e6e6e6; --c-sky: #e6e6e6; --c-pink: #e6e6e6; --c-blue: #e6e6e6; --c-purple: #e6e6e6;
  --c-claude: #e6e6e6; --c-codex: #e6e6e6;   /* agent chips are outlined, not coloured */
  /* State colours: dots, 1-1.5 px lines, small badges ONLY */
  --c-working: #8ab4f8;
  --c-amber: #f2c94c;  /* waiting */
  --c-green: #6fcf97;  /* done */
  --c-red: #eb5757;    /* error */
  --c-yellow: #f2c94c;
  --c-lim-1: #f2c94c;  /* 60 % */
  --c-lim-2: #f2994a;  /* 80 % */
  --c-lim-3: #eb5757;  /* 90 % */
  --glass: #0f0f0f;
  --glass-hover: #171717;
  --glass-edge: inset 0 0 0 1px rgba(255, 255, 255, 0.08);
  --glass-chip: #1a1a1a;
  --glass-pop: rgba(10, 10, 10, 0.96);
  --fx-tint: #000000;
}
.island[data-theme="formal"][data-tone="idle"]    { --tone: #e6e6e6; --tone-2: #ffffff; --glow: transparent; }
.island[data-theme="formal"][data-tone="working"] { --tone: #8ab4f8; --tone-2: #c6dafc; --glow: transparent; }
.island[data-theme="formal"][data-tone="waiting"] { --tone: #f2c94c; --tone-2: #f7dc8a; --glow: transparent; }
.island[data-theme="formal"][data-tone="done"]    { --tone: #6fcf97; --tone-2: #a9e3c1; --glow: transparent; }
.island[data-theme="formal"][data-tone="error"]   { --tone: #eb5757; --tone-2: #f39a9a; --glow: transparent; }
```

**Element rules** inside the Formal section. These override hard-coded colours found in the current
CSS:

- **Pill:** rings `#1a1a1a` and `#242424` (they replace `#232326` and `#2a2a2d`); `.pill__badge`
  background `#1f1f1f` with text `#e6e6e6`; the `.pill__date` colour `#b3b3b3`.
- **Tab dock:** the active capsule has background `#ededed`, and its icon and label are `#000000`.
  Inactive tabs are `#7a7a7a`, and `#ffffff` on hover.
- **Buttons:**
  - `.btn--allow` and `.btn--primary` have background `#ffffff`, text `#000000` and no gradient.
  - On hover the background is `#e6e6e6`.
  - When disabled: background `#2a2a2a`, text `#6a6a6a`.
  - `.btn--deny` and secondary buttons: transparent, with a 1 px `#3a3a3a` border and text `#ffffff`.
    On hover the background is `#1c1c1c`.
- **Round buttons** (`.round-btn`, the music controls): `#1a1a1a`. The main play button is `#ffffff`
  with a `#000000` glyph.
- **Switches:** the track is `#2a2a2a` when off and `#e6e6e6` when on, and the knob is `#000000` when
  on.
- **Progress bars** (music, limits, context): the track is `#1f1f1f`. The fill is `#e6e6e6` for
  neutral values; limit and context bars use the level colour.
- **Drawer:** replace the yellows with `#e6e6e6` outlines on a `#0f0f0f` background.
- **Cards and tiles:** background `#0f0f0f`, border `inset 0 0 0 1px rgba(255,255,255,0.08)`, and no
  coloured glow from below (`--glow: transparent`).
- **Agent badges:** a 1 px `#4a4a4a` border, text `#e6e6e6` and a transparent background.
- **Lumo in Formal:** core `#f2f2f2`, edge `#bdbdbd`, glow `rgba(255,255,255,0.14)`. Moods keep their
  animations, but `waiting`, `error` and `happy` are shown only by a 3 px dot in the state colour next
  to Lumo, not by recolouring Lumo. `sleeping` uses core `#8a8a8a`.
- **No large coloured areas.** Any element that today fills a large surface with `--tone`, `--c-*` or a
  gradient must, in Formal, use `--raised` or `--glass` with a 1–1.5 px line or a dot in the state
  colour.
  - Implementers must check every smoke page in Formal and list the selectors they overrode in the
    commit body.

### 6.3 Theme selector

- **Where.** Settings › General, first row: "Theme" (`settings.theme`), a `.segmented--preview`
  radiogroup `#themeSeg` with two tiles.
  - **Formal / Resmi:** a black tile with a white line and a grey dot.
  - **Calm / Sakin:** a tile in the current palette.
- **Behaviour.** It has the same click, arrow-key and `aria-checked` handling as `#sizeSeg`, and it
  calls `changeSetting({theme})`.
- **Default.** Existing installs have no `theme` key, so they get `formal`. This is intended; Batu asked
  for black as the default.
- **Scroll hook.** Extend `__vortexTest.scrollSettings` with `theme`.

### 6.4 Version

- `package.json` `"version": "0.4.0"`. `/vortex-health` and the Codex `clientInfo` read it from there.
- Add `docs/SPEC-v0.4.md` to the README's spec list, if the README has one.

### 6.5 Step 5 tests

- `config.test.js`: `theme` defaults to `formal`, a bad value falls back to `formal`, and `calm` is
  kept.
- A new `test/theme.test.js` (static CSS check):
  - `island.css` ends with the Formal section;
  - the section defines every token listed in §6.2 with exactly those hex values;
  - `shader.js` watches `data-theme`;
  - `index.html` has `#themeSeg` with both values.
- `i18n.test.js` passes.

### 6.6 Step 5 smoke scenes (EN and TR)

All existing scenes now render in Formal, because it is the default. Batu should compare these
screenshots. Added scenes:

- `settings-theme`: Settings › General with the theme selector;
- `calm-home`, `calm-agents` and `calm-compact`: the same views with `theme: 'calm'`, so the old look
  stays covered.

Update the counter to `(37 + 12 + 2 + 7 + 4 + 4) * 2 = 132`.

---

## 7. New and changed EN/TR strings

Each step adds the keys it uses. Placeholders must match.

| key | en | tr |
|---|---|---|
| agent.claude | Claude | Claude |
| agent.codex | Codex | Codex |
| tab.claude (changed) | Agents | Ajanlar |
| head.claudeA / head.claudeB (changed) | Agent / activity | Ajan / etkinliği |
| notify.doneTitle (changed) | {agent} is done | {agent} işini bitirdi |
| notify.permissionTitle (changed) | {agent} needs your OK | {agent} onayını bekliyor |
| notify.errorTitle (changed) | {agent} hit a problem | {agent} bir sorunla karşılaştı |
| settings.codex | Codex | Codex |
| settings.codexConnect | Connect Codex | Codex'i bağla |
| settings.codexDisconnect | Disconnect | Bağlantıyı kes |
| settings.codexUpdate | Update | Güncelle |
| settings.codexConnected | Connected | Bağlı |
| settings.codexNotConnected | Not connected | Bağlı değil |
| settings.codexTrusted | Approved in Codex | Codex'te onaylı |
| settings.codexReview | Approve Vortex once in Codex: run /hooks, or open Settings › Hooks in the Codex app. | Vortex'i Codex'te bir kez onayla: /hooks komutunu çalıştır ya da Codex uygulamasında Ayarlar › Hooks bölümünü aç. |
| settings.codexMissing | Codex was not found on this PC | Bu bilgisayarda Codex bulunamadı |
| tray.codexConnect | Connect Codex | Codex'i bağla |
| tray.codexDisconnect | Disconnect Codex | Codex bağlantısını kes |
| notify.limitTitle | {agent} limit at {pct}% | {agent} limiti %{pct} |
| notify.limitBody | {window} · resets {time} | {window} · {time} sıfırlanır |
| limits.window.fiveHour | 5-hour | 5 saatlik |
| limits.window.weekly | Weekly | Haftalık |
| limits.window.days | {n}-day | {n} günlük |
| limits.window.spend | Spend limit | Harcama limiti |
| tab.usage | Limits | Limitler |
| head.usageA / head.usageB | Usage / limits | Kullanım / limitleri |
| limits.plan | {plan} plan | {plan} planı |
| limits.updated | Updated {ago} | {ago} güncellendi |
| limits.justNow | just now | az önce |
| limits.minAgo | {n} min ago | {n} dk önce |
| limits.hoursAgo | {n} h ago | {n} sa önce |
| limits.stale | Old data: no {agent} session is open | Eski veri: açık {agent} oturumu yok |
| limits.noData | No data yet. Open a Claude Code session. | Henüz veri yok. Bir Claude Code oturumu aç. |
| limits.claudeNoLimits | Claude Code sends limits only on Pro and Max plans. | Claude Code limitleri yalnız Pro ve Max planlarında gönderir. |
| limits.tapOff | Turn on Claude limits in Settings. | Ayarlar'dan Claude limitlerini aç. |
| limits.codexNotLoggedIn | Sign in to Codex to see limits | Limitleri görmek için Codex'e giriş yap |
| limits.codexApiKey | Codex uses an API key, so there are no plan limits | Codex API anahtarı kullanıyor, plan limiti yok |
| limits.codexMissing | Codex was not found | Codex bulunamadı |
| limits.codexError | Could not read Codex limits | Codex limitleri okunamadı |
| limits.used | {pct}% used | %{pct} kullanıldı |
| limits.resetsIn | resets in {time} | {time} sonra sıfırlanır |
| limits.resetsAt | resets {date} | {date} sıfırlanır |
| limits.reset | Reset, waiting for new data | Sıfırlandı, yeni veri bekleniyor |
| limits.blocked | Limit reached | Limite ulaşıldı |
| limits.refresh | Refresh | Yenile |
| limits.sleeping | Lumo is sleeping until {time} | Lumo {time} saatine kadar uyuyor |
| limits.sleepReason | {agent} · {window} at {pct}% | {agent} · {window} %{pct} |
| pill.pct | {pct}% | %{pct} |
| pill.pctLabel | {agent} {window} limit: {pct}% used | {agent} {window} limiti: %{pct} kullanıldı |
| pill.limit | Limit {pct}% | Limit %{pct} |
| pill.sleeping | Sleeping · wakes {time} | Uyuyor · {time} uyanır |
| card.context | context {pct}% | bağlam %{pct} |
| card.cost | ≈ ${cost} | ≈ {cost} $ |
| card.costHint | Estimated by Claude Code, not your bill | Claude Code tahmini, gerçek fatura değil |
| card.thisSession | This session: {duration} · {cost} | Bu oturum: {duration} · {cost} |
| dur.min | {n} min | {n} dk |
| dur.hm | {h} h {m} min | {h} sa {m} dk |
| settings.limits | Limits | Limitler |
| settings.limitAlerts | Limit warnings | Limit uyarıları |
| settings.limitAlertsHint | Sound, notification and island colour when usage crosses a threshold | Kullanım bir eşiği geçince ses, bildirim ve ada rengi |
| settings.threshold1 | First warning | İlk uyarı |
| settings.threshold2 | Second warning | İkinci uyarı |
| settings.threshold3 | Last warning | Son uyarı |
| settings.thresholdError | Each warning must be higher than the one before it. | Her uyarı bir öncekinden yüksek olmalı. |
| settings.sleepAt | Lumo sleeps at | Lumo şu oranda uyur |
| settings.sleepAtHint | Lumo sleeps until the limit resets | Lumo limit sıfırlanana kadar uyur |
| settings.claudeLimits | Claude limits (status line) | Claude limitleri (durum satırı) |
| settings.claudeLimitsHint | Reads limits from Claude Code's status line. Your status line keeps working the same. | Limitleri Claude Code durum satırından okur. Durum satırın aynı şekilde çalışmaya devam eder. |
| settings.claudeLimitsNew | You have no status line. Adding one hides Claude Code's footer hints. Add it? | Durum satırın yok. Eklemek Claude Code'un alt ipuçlarını gizler. Eklensin mi? |
| settings.codexUsage | Check Codex limits | Codex limitlerini denetle |
| settings.codexUsageHint | Every 10 minutes, without using your Codex quota | 10 dakikada bir, Codex kotanı harcamadan |
| summary.title | Today | Bugün |
| summary.sessions | {n} sessions | {n} oturum |
| summary.allowed | {n} allowed | {n} izin |
| summary.denied | {n} denied | {n} ret |
| summary.active | {time} active | {time} etkin |
| summary.note | Only approvals given in Vortex are counted | Yalnız Vortex'te verilen onaylar sayılır |
| summary.empty | Nothing yet today | Bugün henüz bir şey yok |
| perm.keysHint | Y allow · N deny | Y izin ver · N reddet |
| focus.label | Focus mode | Odak modu |
| focus.hint | Only permission requests and the last limit warning get through | Yalnız izin istekleri ve son limit uyarısı geçer |
| focus.on | Focus on | Odak açık |
| tray.focus | Focus mode | Odak modu |
| settings.theme | Theme | Tema |
| theme.formal | Formal | Resmi |
| theme.calm | Calm | Sakin |
| settings.effectsFormal | The Formal theme keeps the light off | Resmi tema ışığı kapalı tutar |

The key `notif.dnd` is removed in step 4.

---

## 8. Summary of files by step

| Step | New files | Changed files |
|---|---|---|
| 1 | src/main/codex-installer.js, src/main/codex-events.js, src/main/codex-rpc.js, src/main/json-file.js, test/codex-installer.test.js, test/codex-events.test.js, test/codex-cmd.test.js, test/codex-rpc.test.js | hook-installer.js (imports json-file), hook-server.js, sessions.js, main.js, tray.js, preload.js, island.js, index.html, island.css, locales, shell.test.js, hook-server.test.js, sessions.test.js |
| 2 | src/helpers/statusline-tap.js, src/main/statusline-installer.js, src/main/codex-usage.js, src/main/usage.js, src/main/limit-alerts.js, tests for each | hook-server.js, sessions.js, main.js, config.js, preload.js, locales, shell.test.js, config.test.js |
| 3 | src/shared/limits-format.js, test/limits-format.test.js | index.html, island.js, island.css, lumo.js, sound.js, locales, main.js (smoke) |
| 4 | src/main/daily-summary.js, src/shared/perm-keys.js, tests | sessions.js (status event), hook-server.js (decision callback), main.js, notifications.js, config.js, tray.js, island.js, index.html, island.css, locales, tests |
| 5 | test/theme.test.js | island.css, island.js, shader.js, lumo.js (Formal palette hooks), index.html, config.js, main.js, locales, package.json |

## 9. Open risks and decisions for the main agent and Batu

1. **Codex hook trust is manual.** After connecting, Batu must approve the Vortex hooks once with
   `/hooks` in the Codex CLI, or under Settings › Hooks in the Codex app.
   - Trust depends on position. If he later adds hook groups *before* ours, Codex asks again.
   - Vortex deliberately does not auto-trust.
   - Hooks actually firing inside the Codex **desktop app** is unverified; it needs a real turn.
2. **curl `-K` is not verified yet.** If it fails, the fallback puts the port in the command, so a port
   change would require trusting the hooks again.
3. **Codex approvals hold Codex's own prompt** for up to 50 s while the island waits for an answer.
4. **Batu's Codex account is on the free plan.** It has a single 30-day window (8 % used at research
   time), so there are no 5-hour or weekly numbers for Codex.
5. **Claude limits arrive only through the status line.**
   - They appear only on Pro/Max plans, and only after the first API response in a session.
   - They go stale when no Claude Code session is open; the UI says so.
   - A project-level `statusLine` overrides the tap.
   - The tap adds about 100 ms per status-line run (every 3 s per open session).
6. **The real installs** (Codex hooks.json, the statusLine tap, and copying the tap to `~/.claude`) are
   done by the main agent after review. Batu's `statusline.sh` output must stay byte-identical.
7. **Focus mode replaces "Do not disturb"** and also silences agent done and error sounds and toasts.
   This changes behaviour for anyone who used DND.
8. **Formal becomes the default for everyone,** and the shader is off in Formal. Batu should review the
   Formal smoke screenshots of all the existing pages.
9. **A sixth dock tab in Classic size** (476 px) has to fit, and smoke must check it.
10. **TwoCode** may still answer Claude permissions alongside Vortex (a known conflict from earlier). A
    `hooks.json.twocode-backup` file sits in `~/.codex`, and Vortex leaves it alone.
11. **Keyboard Y/N needs the island to have focus.** No new global shortcut is added. While a permission
    is pending, Ctrl+Alt+V now focuses the island instead of collapsing it.
