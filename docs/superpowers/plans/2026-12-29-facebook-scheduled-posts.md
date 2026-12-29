# Scheduled Posts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Finish the auto-poster review fixes, then let the partner save multiple scheduled posts in the app (post/link + media + selected groups + time) that fire by themselves from the open tab through the existing helper, in scheduled order, with duplicate-safe chunk continuation.

**Architecture:** Schedules are app-owned snapshots in `fgp-state-v1` (groups/text/media refs, no blobs). An app timer (15s + visibility return) with a localStorage heartbeat fires due schedules sequentially through the existing bridge client; the poll completion handler is generalized to own a schedule's chunk lifecycle (done / next-chunk-at-cooldown / failed-with-reason). Pure schedule logic lives in `group-utils.js`; DOM/bridge glue in `app.js`.

**Tech Stack:** Vanilla JS (app, no build), Node ≥20 ESM helper (Playwright), `node --test`, CDP browser harness.

**Spec:** `docs/superpowers/specs/2026-12-29-facebook-scheduled-posts-design.md` (approved; includes builder-check rulings 1–4) and, for the prerequisite fixes, `docs/superpowers/specs/2026-12-29-facebook-auto-poster-design.md` §4b/§5.

## Global Constraints

- Prerequisite first: the review-fix pass (Tasks below 1) must be fully green and committed before schedule code lands.
- App-owned schedules: firing requires the app tab open + helper running; UI copy must say so ("Keep this tab open and the helper running").
- Heartbeat rule (ruling 1): tick writes `fgp-schedule-heartbeat` every 15s; due row whose pre-due last heartbeat is >60s before `scheduledAt` (or none) → `overdue`, never auto-fired. Tab-open delays (manual run, helper offline) still fire on the next free tick.
- Single-tab assumption (ruling 2): no leader election in v1.
- Reset (ruling 3): "Start new round" also removes ALL schedules; its confirm text states the schedule count when >0.
- Action matrix (ruling 4): scheduled/overdue → Post now + Edit time + Cancel; firing → none; done → Delete; failed → Post now (retry, preflight re-runs) + Delete. Post now during an active run queues (earliest `scheduledAt` first), never parallel-POSTs.
- Duplicate safety unchanged: results fetched/applied before any send; recorded groups (incl. uncertain→pending) excluded at save and at every fire/chunk; bridge mid-run `/results` never reconciles an active run.
- Media cap unchanged: >25 MiB blocks app-button sends/schedules with folder-mode guidance; missing blob at fire time → schedule `failed`, zero POSTs.
- Helper ships `dryRun:true`; schedules obey the same config (test-mode firings post nothing and say so).
- No new app dependencies; no new storage keys beyond `schedules` in state + `fgp-schedule-heartbeat`.

## Review Focus

- Tab closed/Mac asleep through the due time → row becomes Overdue on reopen and nothing posts until the partner acts (heartbeat gap >60s) — owner: Task 4.
- Reload/crash mid-firing, group left uncertain → refire excludes it (uncertain is a record = Pending approval), no duplicate post — owner: Task 4.
- Helper offline at the due moment → schedule stays scheduled and retries each tick; it must not fail, fire text-only, or vanish — owner: Task 4.
- Media blob deleted after saving (or >25 MiB) → schedule fails with the filename/reason, zero POSTs, other schedules unaffected — owner: Task 4.
- Manual Send-now or another schedule running when a schedule becomes due / Post now is pressed → strict sequencing, earliest first, bridge 409 is only a backstop — owner: Task 4.

---

### Task 1: Finish and verify the review-fix pass (prerequisite)

The fix code + most regression tests are already in the working tree
(bridge slot reservation + guarded `/results`, origin/content-type,
persisted cooldown, `caffeinate` in bridge mode, store atomicity +
dry-run reconcile skip, session-before-`beginRun`, interruptible sleep,
ENTRY login wrapper, poster CAPTCHA/pre-Post login checks, scaled upload
wait, shotDir default, media containment, CLI validation, app
results-before-send gating + runActive adoption + terminal toasts).
Remaining: pin the two app behaviors in the harness, run everything,
fix docs that changed meaning, commit.

**Files:**
- Modify: `tests/browser/interact-verify.mjs` (add 2 checks)
- Modify: `auto-poster/README.md` (caffeinate now automatic in bridge mode; folder-mode missing file = fail-fast before any post)
- Verify-only: `auto-poster/src/{bridge,store,runner,poster,login,config,media,cli,keepawake}.js`, `app.js`

**Interfaces:**
- Consumes: working-tree fix implementation.
- Produces: green full suite + one commit `fix: bridge race and wiring review fixes` as the base schedules build on.

- [ ] **Step 1: Add harness check — run-active adoption + aborted toast.**

Extend `installBridgeStub(mode, presetResults, opts)` with optional
`opts = { healthRunActive, statusState, statusMessage }`: health returns
`runActive: !!opts.healthRunActive`; `/status` returns
`{state: opts.statusState || (second call ? 'done':'running'), message: opts.statusMessage||'', total:2, currentIndex:1}`.
New scenario after the existing reconciliation check: `seedAuto()`,
stub with `presetResults=[{fbId:'111',outcome:'posted',at:'t1'},{fbId:'222',outcome:'failed',reason:'checkpoint',at:'t2'}]`,
`opts={healthRunActive:true, statusState:'aborted', statusMessage:'checkpoint'}`;
open Queue, wait for toast; assert toast includes `stopped (checkpoint)`
and `222 (checkpoint)`, u1 record posted, and Stop button was shown
during the adopted run (poll `btn-auto-cancel` not hidden before terminal).

- [ ] **Step 2: Add harness check — results fetched before the round POST.**

Track `window.__bridgeEvents`: push `'results'` in `/results`,
`'round'` in POST `/round`. After the ready state in the existing
online scenario, reset `__bridgeEvents=[]`, click Send, wait for the
POST; assert `events[0]==='results'` and `events.indexOf('round')>0`.

- [ ] **Step 3: Run poster tests.**

Run: `cd auto-poster && node --test test/poster.test.mjs`
Expected: PASS incl. late-checkpoint, late-login, scaledUploadMs.

- [ ] **Step 4: Update docs whose meaning changed.**

`auto-poster/README.md`: bridge mode now spawns `caffeinate` itself for
live runs (remove "keep lid open" as the mechanism; still say don't
close the lid mid-run); folder mode: a missing file stops the CLI
before anything posts (never text-only) — fail-fast is deliberate.

- [ ] **Step 5: Full verification.**

Run: `node --test tests/group-utils.test.mjs && node tests/browser/interact-verify.mjs && node tests/browser/cdp-verify.mjs && (cd auto-poster && node --test test/*.test.mjs)`
Expected: all exit 0 (unit 42, harness ≥99 checks, CDP clean, helper ≥44).

- [ ] **Step 6: Commit.**

```bash
git add -A -- app.js auto-poster tests/browser/interact-verify.mjs
git commit -m "fix: bridge races, reconciliation guard, and review wiring"
```

### Task 2: Pure schedule logic in group-utils.js

**Files:**
- Modify: `group-utils.js` (normalizeState + new pure helpers + exports)
- Test: `tests/group-utils.test.mjs`

**Interfaces:**
- Consumes: existing `normalizeState`, `buildAutoRound(state)` snapshot shape.
- Produces:
  - `state.schedules` — normalized array, cap 50.
  - `normalizeSchedules(src)` → valid rows only: `{id (string), createdAt, scheduledAt (ISO strings), status ∈ scheduled|firing|overdue|done|failed (default scheduled), failReason (string|null), finishedAt (string|null), nextChunkAt (string|null), round:{text,link,composed, groups:[{uid,fbId,name,url}], media:[{uid,name,kind,mime,size}]}}`; malformed rows dropped; a `firing` row from a previous session normalizes back to `scheduled` (its remaining groups recompute; recorded groups excluded).
  - `scheduleRemainingGroups(schedule, records)` → snapshot groups with no `records[uid]` (existing record shapes as in `buildAutoRound`).
  - `applyHeartbeatRule(schedules, lastHeartbeatMs)` → `{schedules, changed}`: rows with `status==='scheduled'`, `scheduledAt <= now` are NOT transitioned here (timer owns firing); only used at startup classification — rows past due with `lastHeartbeatMs == null || lastHeartbeatMs < scheduledAtMs - 60000` become `overdue`. (Timer path Task 4 calls the same fn with the pre-tick heartbeat before overwriting it.)

- [ ] **Step 1: Write failing unit tests.**

Cases: normalize drops rows missing id/scheduledAt/round/groups and
clamps >50; `firing` → `scheduled` on normalize; unknown status →
`scheduled`; `nextChunkAt`/`failReason` default null;
`scheduleRemainingGroups` excludes posted+pending records and keeps
failed/unmarked; `applyHeartbeatRule`: heartbeat 30s before due → stays
scheduled; heartbeat 10min before due (or null) → overdue; future rows
untouched; already-done rows untouched.

- [ ] **Step 2: Run to verify RED.**

Run: `node --test tests/group-utils.test.mjs` — Expected: FAIL (helpers missing / schedules stripped).

- [ ] **Step 3: Implement in `group-utils.js`, export in the api object.**

Mirror `buildAutoRound`'s plain-object discipline; `normalizeState`
includes `schedules: normalizeSchedules(src.schedules)`.

- [ ] **Step 4: Run to verify GREEN** (full unit file).

- [ ] **Step 5: Commit** `feat: pure schedule state logic`.

### Task 3: Schedule UI, save/list/actions, reset integration

**Files:**
- Modify: `index.html` (Scheduled section inside `.auto-panel` after export hint)
- Modify: `styles.css` (schedule rows, small)
- Modify: `app.js` (render list, save/edit/cancel/delete/post-now queue marking, reset handler)
- Test: `tests/browser/interact-verify.mjs`

**Interfaces:**
- Consumes: Task 2 `U.normalizeSchedules` via state; `U.buildAutoRound(state)` snapshot; `saveState()`; existing `mediaGet` not needed here.
- Produces DOM ids: `#schedule-when` (datetime-local), `#btn-schedule-save`, `#schedule-list`, `#schedule-empty`, `#schedule-status` (hint line). Render function `renderSchedules()` called from `renderQueue()` and after every mutation + `saveState()`.
- Row actions use `data-sch-action` + `data-sch-id`; per ruling 4 matrix. Edit time swaps the row's time cell for an inline `datetime-local` input + Save (re-render on save). Post now sets `scheduledAt=now, status='scheduled'` (engine Task 4 fires when free, incl. queueing behind active runs). Cancel/Delete remove the row. While `firing`, no buttons.
- Save validation: datetime required and > now−60s (reject past with toast "Pick a future time…"); round required via `buildAutoRound` else existing `autoNoRoundGuidance()`; >25MiB media blocks with the existing folder-mode message. Snapshot stored verbatim from `buildAutoRound`.
- Reset (existing `btnResetRoundEl` handler, app.js:733): confirm text appends ` This also removes N saved schedule(s).` when schedules exist; handler sets `state.schedules=[]` before `saveState()`.

- [ ] **Step 1: Write failing harness checks.**

Seed 2 enabled groups + stub bridge online; open Queue; set
`#schedule-when` to now+2min (locale string via JS), click Save; assert:
reload → row still listed with group count 2 and buttons
Post now/Edit time/Cancel; click Edit time → set +5min → Save → row time
updated; click Cancel → row gone. Reset check: save one schedule,
click Start new round (confirm stubbed true per existing harness
pattern), assert schedules empty after reload and confirm text included
the count (capture via stubbed `window.confirm` arg).

- [ ] **Step 2: Run harness to verify RED** (`node tests/browser/interact-verify.mjs`, new checks FAIL).

- [ ] **Step 3: Implement markup + render + actions + reset change.**

- [ ] **Step 4: Run harness + unit to verify GREEN.**

- [ ] **Step 5: Commit** `feat: schedule save/list UI in queue panel`.

### Task 4: Firing engine (heartbeat, queue, chunk continuation)

**Files:**
- Modify: `app.js` (bridge-client section: generalize send/poll, add engine)
- Test: `tests/browser/interact-verify.mjs`

**Interfaces:**
- Consumes: Tasks 2–3 (`state.schedules`, `U.scheduleRemainingGroups`, `U.applyHeartbeatRule`, `mediaGet`, `blobToBase64`, existing `autoFetch/fetchAutoResults/startAutoPoll`).
- Produces:
  - Refactor: `postAutoRound(roundLike)` extracted from `doSendAutoRound` (media encode chain + POST /round 30s timeout + 202 handling); manual Send calls it with `U.buildAutoRound(state)`; returns promise resolving `true` when a run started, `false` on preflight/POST failure. `autoActiveScheduleId` (null for manual) set by the caller before `startAutoPoll()`.
  - `checkSchedules()` — heartbeat classify (ruling 1) → if `autoRunActive` return; pick earliest due/queued row: `scheduled` with `scheduledAt<=now`, or `firing` with `nextChunkAt<=now`, or a Post-now-queued row (its `scheduledAt` was set to now by Task 3) → `fireSchedule(row)`.
  - `fireSchedule(schedule)` — remaining groups recompute; none → `done`. Media preflight: every snapshot media `mediaGet(uid)` exists and `size<=AUTO_MEDIA_MAX` else `failed`+`failReason` (filename), no POST. `fetchAutoResults()` must return true else leave `scheduled` (status line "waiting for helper") and return. Set `status='firing'`, save, render; call `postAutoRound({...snapshot, groups: remaining})`; on `false` return (422 preflight already messaged) → back to `scheduled` unless failure reason is media (handled above).
  - Poll terminal (generalized `pollAutoOnce`): after applying results, if `autoActiveScheduleId` set: remaining-after-results empty & state done → `done`+finishedAt; remaining non-empty & skipped-cap present & state done → stay `firing`, `nextChunkAt = now + cooldown` (from `autoHealth.config.cooldownSec` when live, else now), toast "chunk done"; state aborted/cancelled/error → `failed` + `failReason=state+message`. Clear `autoActiveScheduleId`.
  - Timer: `setInterval(checkSchedules,15000)` started at app init; `visibilitychange` visible → immediate `checkSchedules()`; startup: read prev heartbeat → `applyHeartbeatRule` → then interval writes heartbeat each tick (`localStorage.setItem('fgp-schedule-heartbeat', String(Date.now()))` wrapped in try). Queue-open also calls `checkSchedules()`.

- [ ] **Step 1: Write failing harness checks** (stub bridge, opts from Task 1):

  1. *Due fires:* schedule at now+1s (set heartbeat fresh), wait ≤20s → exactly 1 POST with snapshot fbIds `111,222`, results applied, row `Done`.
  2. *Overdue on reopen:* seed schedule past-due + heartbeat key = due−10min; reload → row shows Overdue, zero POSTs.
  3. *Two due in order:* two schedules past-due (fresh heartbeat), stub status cycles done per run → POSTs in scheduledAt order, never parallel (second POST only after first terminal).
  4. *Chunk continuation:* stub `/results` includes `skipped-cap` for group 222 on first run and cooldown 0 → second POST with only group 222, then Done. (Stub: after first POST, results `[{111 posted},{222 skipped-cap}]` and status done; second POST sets results `[{222 posted}]`.)
  5. *Helper offline at due:* stub offline → row remains Scheduled (not failed), zero POSTs, status line mentions helper; (no recovery leg needed).
  6. *Missing media:* schedule with media uid whose blob is absent (seed media meta without blob via existing media seed pattern) → row Failed with filename, zero POSTs.

- [ ] **Step 2: Run harness to verify RED.**

- [ ] **Step 3: Implement engine + poll generalization.**

- [ ] **Step 4: Run harness + unit + CDP to verify GREEN.**

- [ ] **Step 5: Commit** `feat: scheduled firing engine with heartbeat rule`.

### Task 5: Docs + full verification

**Files:**
- Modify: `README.md` (Scheduled posts section + manual checklist items, unchecked)
- Modify: `auto-poster/README.md` (one line: schedules are app-side; helper unchanged)

**Interfaces:**
- Consumes: Tasks 1–4 as built (document actual ids/flows).
- Produces: honest docs — tab-open requirement, heartbeat/overdue behavior, single-tab assumption, reset cancels schedules, dry-run still governs firings.

- [ ] **Step 1: Write the docs.**

- [ ] **Step 2: Full verification.**

Run: `node --test tests/group-utils.test.mjs && node tests/browser/interact-verify.mjs && node tests/browser/cdp-verify.mjs && (cd auto-poster && node --test test/*.test.mjs)`
Expected: all exit 0.

- [ ] **Step 3: Commit** `docs: scheduled posts usage and checklist`.

### Task 6: Final review, deploy, live verification

**Files:** none (process task; fixes if review demands them get their own TDD commit).

- [ ] **Step 1: Whole-branch review.** Fresh reviewer subagent over `e6a08af..HEAD` with the two specs as requirements and Review Focus lines as checks. Critical/Important → TDD fix pass + ledger; Minor → ledger as deferred.
- [ ] **Step 2: Push** `feature/facebook-group-poster` (GitHub Pages deploys from it); wait for live assets; byte-compare live vs local for `index.html`, `app.js`, `group-utils.js`, `styles.css`.
- [ ] **Step 3: Verify in Safari**: reload the app tab
  (`https://anonymousashlee.github.io/facebook-group-poster/`), confirm
  Scheduled section renders, 44 synced groups intact, no marks changed.
- [ ] **Step 4: Report** deploy done + partner's manual next steps (replace draft → start helper → dry-run schedule → live schedule), per README checklist (left unchecked).

## Self-review notes (run at write time, fix inline)

- Spec coverage: heartbeat rule → T4 (+T2 pure fn); single-tab → UI copy T3/T5; reset → T3; action matrix → T3/T4; chunk continuation → T4; overdue → T2/T4; media preflight → T4; docs/checklist → T5; prerequisite fixes → T1; deploy gate → T6. No gaps found.
- Type consistency: `schedules` fields (`id, createdAt, scheduledAt, status, failReason, finishedAt, nextChunkAt, round`) defined once in T2 and used verbatim in T3/T4; DOM ids defined in T3, consumed in T4 harness.
- Proportion: plan ≈ spec length; code steps name signatures, tests carry assertions.
