# Facebook Auto-Poster Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One button in the app posts the composed post/link (+media) to all ticked groups in one paced run via a local desktop helper, with outcomes written back to the existing queue marks.

**Architecture:** Pure payload/results logic in `group-utils.js`; the static app gains a fetch bridge client (health/send/poll/cancel/export) in the Queue panel. A new local Node helper (`auto-poster/`, Playwright + `node:http` on 127.0.0.1:17654) drives a headed persistent-profile Chrome through each group's composer, with a transport-free runner core (batch cap, delays, cooldown, abort rules, durable results) shared by bridge and CLI modes.

**Tech Stack:** Vanilla JS static app (no build/deps), Node ≥20 built-in test runner, Playwright (helper's only runtime dependency), existing headless-Chrome harnesses, macOS `sips`/`caffeinate` (built-in), GitHub Pages.

**Spec:** `docs/superpowers/specs/2026-12-29-facebook-auto-poster-design.md`

## Global Constraints

- Helper binds 127.0.0.1 only, default port 17654; CORS origins exactly `https://anonymousashlee.github.io`, `http://localhost:8000`, `http://127.0.0.1:8000`.
- Defaults verbatim from spec: `delayMinSec:45`, `delayMaxSec:90`, `maxGroupsPerRun:5`, `cooldownSec:60`, bridge `mediaMaxBytes:26214400` (25 MiB/file), HTTP body cap 64 MiB, max 200 groups/round, max 10 media files (existing app limit).
- Outcomes enum (helper→app): `posted`, `pending`, `uncertain`, `failed`, `dry-run`, `skipped-cap`; failure reasons: `checkpoint`, `login-required`, `rate-limited`, `composer-not-found`, `media`, `media-too-large`, `timeout`, `navigation`, `interrupted`.
- The helper never asks for, types, or stores a Facebook password; login happens on facebook.com in the helper's headed window, session cookies stay in `auto-poster/.poster-profile/` (gitignored, never committed).
- No stealth/evasion (no fingerprint spoofing, CAPTCHA solving, proxies, rotation). Checkpoint/login/rate-limit signals abort the run; they are never fought.
- Composed text parity: helper inserts exactly `GroupUtils.composePostText(text, link)` (trim, link appended with single `\n`, link-only = link alone).
- Records are keyed by group `uid` (`state.records[uid] = {status:'posted'|'pending'|'skipped', at}`); helper results are keyed by `fbId`. Mapping lives only in `applyAutoResults`.
- Manual flow (Copy/Publish/mark) is unchanged; the helper is additive. iOS/manual remains the path when the helper is unreachable.
- `auto-poster/.poster-profile/`, `auto-poster/results/`, `auto-poster/node_modules/` are gitignored. Static app stays zero-dependency (no new app deps, no build step).

## Review Focus

- Helper dies after Post is clicked but before the outcome is recorded → that group must come back as `uncertain`/`interrupted` and be marked Pending approval, never auto-resent (duplicate-post hazard). Pinned in Task 2 (store reconciliation) and Task 4 (bridge serves interrupted results).
- Oversize phone video (>25 MiB) in a bridge round → app must block pre-flight with folder-mode guidance; never a silent text-only send. Pinned in Task 6 harness (preflight block) and Task 5 (`media-too-large` cases).
- Checkpoint/login-wall at group k → run aborts, no Post click on that group, earlier marks intact, later groups untouched. Pinned in Task 2 (abort loop) and Task 3 (checkpoint scan fixture).
- Resend after a partial/capped run → only ticked groups with no record are sent, continuation respects the live-run cooldown. Pinned in Task 1 (payload exclusion) and Task 4 (cooldown gate).
- HEIC photo in a real round → converted via `sips` before upload; conversion failure falls back to the original file, and a Facebook rejection is that group's `failed-media`, not a run abort. Pinned in Task 5.

## File Structure

- `group-utils.js` — `buildAutoRound(state)`, `applyAutoResults(state, results)` pure helpers (+ exports).
- `tests/group-utils.test.mjs` — payload/mapping unit tests (Task 1).
- `auto-poster/package.json`, `auto-poster/src/config.js` — helper scaffold + config (Task 2).
- `auto-poster/src/store.js` — durable run state, results.jsonl, interrupted reconciliation (Task 2).
- `auto-poster/src/runner.js` — orchestration loop: cap, delays, cooldown hook, cancel, abort, outcomes (Task 2).
- `auto-poster/test/runner.test.mjs`, `auto-poster/test/store.test.mjs` (Task 2).
- `auto-poster/src/poster.js` — Playwright session, composer locators, media attach, outcome classification (Task 3).
- `auto-poster/src/login.js` — logged-in detection + headed login wait (Task 3, used by poster session).
- `auto-poster/test/poster.test.mjs` — synthetic-composer fixture tests (Task 3).
- `auto-poster/src/bridge.js` — loopback HTTP API (Task 4) + `auto-poster/test/bridge.test.mjs`.
- `auto-poster/src/media.js` — media resolution (bridge temp files / --media-dir), HEIC conversion (Task 5).
- `auto-poster/src/cli.js` — file-mode entrypoint (Task 5) + `auto-poster/test/media.test.mjs`.
- `index.html` — Queue panel auto-poster controls (`#auto-status`, `#btn-auto-send`, `#btn-auto-cancel`, `#btn-auto-export`) (Task 6).
- `app.js` — bridge client section (health/poll/send/cancel/export, preflight) (Task 6); `styles.css` — minimal additions (Task 6).
- `tests/browser/interact-verify.mjs` — stubbed-bridge harness cases (Task 6).
- `.gitignore`, `auto-poster/README.md`, `README.md` — ignore rules, helper docs, risks + manual checklist (Task 7).

---

### Task 1: Pure payload builder and results mapping

**Files:**
- Modify: `group-utils.js` (append helpers + export), `tests/group-utils.test.mjs`

**Interfaces:**
- Consumes: existing `normalizeState` state shape, `composePostText(text, link)`, records keyed by `uid`.
- Produces: `GroupUtils.buildAutoRound(state) -> round|null` — `null` unless `composePostText(state.postText, state.postLink)` is non-empty AND at least one eligible group exists. Eligible = `g.enabled && !state.records[g.uid]`, in list order. Round: `{version:1, text, link, composed, groups:[{uid,fbId,name,url}], media:[{uid,name,kind,mime,size}]}` (media from `state.media`, order preserved).
- Produces: `GroupUtils.applyAutoResults(state, results) -> {records, posted, pending, changed}` — does not mutate input; copies `state.records`; for each result `{fbId,outcome,at}`: resolve fbId→uid via `state.groups` (first match); `posted`→`{status:'posted',at}`, `pending`/`uncertain`→`{status:'pending',at}`; all other outcomes ignored; existing record for a uid is never overwritten; unknown fbId ignored. `at` defaults to `''` when not a string. Returns counts applied this call.

- [ ] **Step 1: Write the failing tests**

Append to `tests/group-utils.test.mjs`:

```js
test('buildAutoRound collects ticked unmarked groups, media, composed text', () => {
  const s = U.normalizeState({ postText: 'Hi', postLink: 'https://x.example',
    groups: [{uid:'u1',fbId:'111',name:'A',enabled:true},{uid:'u2',fbId:'222',name:'B',enabled:false},{uid:'u3',fbId:'333',name:'C',enabled:true}],
    records: { u3: {status:'posted', at:'2026-01-01T00:00:00.000Z'} },
    media: [{uid:'m1',name:'p.jpg',kind:'image',mime:'image/jpeg',size:10}] });
  assert.deepEqual(U.buildAutoRound(s), { version:1, text:'Hi', link:'https://x.example',
    composed:'Hi\nhttps://x.example',
    groups:[{uid:'u1',fbId:'111',name:'A',url:'https://www.facebook.com/groups/111/'}],
    media:[{uid:'m1',name:'p.jpg',kind:'image',mime:'image/jpeg',size:10}] });
});
test('buildAutoRound null when empty post or no eligible groups', () => {
  assert.equal(U.buildAutoRound(U.normalizeState({ groups:[{uid:'u1',fbId:'1',enabled:true}] })), null);
  assert.equal(U.buildAutoRound(U.normalizeState({ postText:'x', groups:[{uid:'u1',fbId:'1',enabled:false}] })), null);
  assert.equal(U.buildAutoRound(null), null);
});
test('applyAutoResults maps outcomes by fbId without overwriting or mutating', () => {
  const s = U.normalizeState({ groups:[{uid:'u1',fbId:'111',enabled:true},{uid:'u2',fbId:'222',enabled:true}],
    records:{ u2:{status:'skipped', at:'t0'} } });
  const before = JSON.stringify(s.records);
  const out = U.applyAutoResults(s, [
    {fbId:'111', outcome:'posted', at:'t1'},
    {fbId:'222', outcome:'posted', at:'t2'},           // existing record wins
    {fbId:'999', outcome:'posted', at:'t3'},           // unknown ignored
    {fbId:'111', outcome:'failed', reason:'media', at:'t4'} ]); // no overwrite, failed ignored
  assert.deepEqual(out.records.u1, {status:'posted', at:'t1'});
  assert.deepEqual(out.records.u2, {status:'skipped', at:'t0'});
  assert.equal(out.posted, 1); assert.equal(out.pending, 0); assert.equal(out.changed, true);
  assert.equal(JSON.stringify(s.records), before);
});
test('applyAutoResults maps uncertain/pending to pending status', () => {
  const s = U.normalizeState({ groups:[{uid:'u1',fbId:'111',enabled:true},{uid:'u2',fbId:'222',enabled:true}] });
  const out = U.applyAutoResults(s, [{fbId:'111',outcome:'uncertain',at:'t1'},{fbId:'222',outcome:'pending'}]);
  assert.deepEqual(out.records.u1, {status:'pending', at:'t1'});
  assert.deepEqual(out.records.u2, {status:'pending', at:''});
  assert.equal(out.pending, 2);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/group-utils.test.mjs`
Expected: FAIL — `U.buildAutoRound is not a function` (and applyAutoResults).

- [ ] **Step 3: Implement in `group-utils.js`**

Add `buildAutoRound` and `applyAutoResults` beside `progressSummary` (ES5 style to match file), export both in the `api` object. `buildAutoRound` reuses `composePostText` and `buildGroupUrl`; no state copying beyond new arrays/objects.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/group-utils.test.mjs`
Expected: PASS (all prior tests still green).

- [ ] **Step 5: Commit**

```bash
git add group-utils.js tests/group-utils.test.mjs
git commit -m "feat: pure auto-poster round payload and results mapping"
```

---

### Task 2: Helper scaffold, config, durable store, runner core

**Files:**
- Create: `auto-poster/package.json`, `auto-poster/src/config.js`, `auto-poster/src/store.js`, `auto-poster/src/runner.js`, `auto-poster/test/store.test.mjs`, `auto-poster/test/runner.test.mjs`
- Modify: `.gitignore` (append helper dirs — full docs pass is Task 7, ignore rules land here so no run artifacts can be committed mid-feature)

**Interfaces:**
- Produces: `loadConfig(overrides) -> config` with defaults `{port:17654, delayMinSec:45, delayMaxSec:90, maxGroupsPerRun:5, cooldownSec:60, dryRun:true, mediaMaxBytes:26214400, profileDir:'.poster-profile', resultsDir:'results'}` (dryRun default true in shipped config; `--live`/bridge sends may override only via explicit config/flag, never silently), numeric validation (integers ≥0, delayMin≤delayMax, cap≥1), paths resolved relative to `auto-poster/`.
- Produces: `createResultStore(resultsDir)` → `{beginRun(runId, meta), markStarted(runId, fbId), appendResult(runId, result), loadLastRun() -> {runId, started:[fbId], results:[result]}|null, reconcileInterrupted() -> result[]}`. `reconcileInterrupted` returns one `{fbId, outcome:'uncertain', reason:'interrupted', at}` per started fbId with no result row in the last run (Review Focus pin).
- Produces: `runRound(round, config, deps) -> Promise<{runId, results, state, message}>` where `deps = {sessionFactory, sleep, random, nowIso, store, signal, onProgress}`; `sessionFactory() -> session` with `session.postToGroup(group, round, config) -> Promise<{outcome, reason?}>` and `session.close()`. Behaviour: runId from `nowIso`+counter; groups beyond `maxGroupsPerRun` → `{outcome:'skipped-cap'}` rows without visiting; between visited groups `sleep(randomDelay)` (random()∈[0,1) injected); `signal.cancelled` checked between groups only; outcomes `failed` with reason `checkpoint|login-required|rate-limited` abort (no further visits, those groups get no rows); `store.markStarted` before each visit, `appendResult` after; `onProgress(result)` per group. Dry-run still visits via `config.dryRun` passed to poster.
- Produces: `randomDelaySec(config, random) -> number` (exported for tests).

- [ ] **Step 1: Write the failing tests**

`auto-poster/test/store.test.mjs`: tmp dir per test; beginRun+markStarted+appendResult round-trip; `reconcileInterrupted` returns started-without-result as uncertain/interrupted and excludes completed ones.
`auto-poster/test/runner.test.mjs`: fake session recording visited fbIds with scripted outcomes; injected sleep records durations, random=()=>0.5. Cases: (a) cap: 3 groups cap 2 → 2 visited + 1 skipped-cap row; (b) delay applied between visits only (delays recorded = visits-1, each within [45,90] midpoint 67.5 at random 0.5); (c) checkpoint abort: group2 checkpoint → group3 never visited, no row for group3; (d) cancel between groups: signal flipped in onProgress after group1 → group2 unvisited; (e) store marks started before outcome (assert via store spy order).

- [ ] **Step 2: Run test to verify it fails**

Run: `cd auto-poster && npm install --ignore-scripts && node --test test/`
Expected: FAIL — modules not found (playwright install scripts skipped here; dependency itself is added in Task 3 — this task's tests must not import playwright).

- [ ] **Step 3: Implement scaffold, config, store, runner**

`package.json`: `{"type":"module","engines":{"node":">=20"},"scripts":{"test":"node --test test/"},"dependencies":{"playwright":"latest-pinned-by-install"}}` — pin by installing in Task 3; this task declares the dependency without importing it in tested code. Runner is transport-free: no fs/network except through `store`; `sleep`/`random`/`nowIso` injected with real defaults wired in Task 4/5 entrypoints. JSONL append uses `fs.appendFileSync` (results must be durable before the next group starts).

- [ ] **Step 4: Run test to verify it passes**

Run: `cd auto-poster && node --test test/`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add auto-poster/package.json auto-poster/src/config.js auto-poster/src/store.js auto-poster/src/runner.js auto-poster/test .gitignore
git commit -m "feat: auto-poster runner core with durable results store"
```

---

### Task 3: Playwright poster session and login detection

**Files:**
- Create: `auto-poster/src/poster.js`, `auto-poster/src/login.js`, `auto-poster/test/poster.test.mjs` (synthetic composer fixture)
- Modify: `auto-poster/package.json` (pin playwright version resolved by install)

**Interfaces:**
- Consumes: Task 2 outcomes/reasons; `config.dryRun`, `config.shotDir`, timeouts `{navTimeoutMs:30000}` defaults overridable in tests.
- Produces: `createPosterSession({profileDir, channel, headless:false}) -> Promise<session>`; `session.postToGroup(group, round, config) -> Promise<{outcome, reason?, screenshot?}>`; `session.ensureLoggedIn() -> Promise<boolean>` (headed login wait, delegates to login.js); `session.close()`.
- Produces: `postToGroupOnPage(page, group, round, config) -> Promise<outcome>` — core logic on an already-navigated page (goto is session's job to the group URL), exported for fixture tests. Locator fallback chains live in this file as ordered candidate lists (composer opener, editor, photo/video button, Post button).
- Produces (login.js): `isLoginPage(page) -> Promise<boolean>`, `isLoggedInPage(page) -> Promise<boolean>`, `waitForLogin(page, {timeoutMs, pollMs})`.

Behaviour pinned: checkpoint/login scan before fill and before Post (abort-class reasons); fill via editor click + `keyboard.insertText(round.composed)`; media via filechooser/`input[type=file]` with `config.mediaPaths` (absolute paths prepared by Task 5; poster only consumes); dryRun → screenshot, discard composer, return `{outcome:'dry-run'}` and never click Post; Post click only when enabled; classification cleared→`posted`, pending-text→`pending`, rate-limit dialog text ("try again later" class)→`failed`/`rate-limited` (runner aborts remaining groups), timeout→`uncertain`; screenshots via `page.screenshot` to `config.shotDir/<fbId>-<ts>.png` on failure/uncertain/dry-run.

- [ ] **Step 1: Write the failing tests**

`poster.test.mjs` launches Chromium (headed=false in tests), `page.setContent(fixtureHtml)` where the fixture is a minimal synthetic group composer: a "Write something…" button opening a contenteditable div (`role=textbox`, aria-label contains "Write something"), a Photo/video button wired to a hidden file input, a Post button that clears the editor on click (and, with `?pending=1` variant markup, renders "Your post is pending approval"), and a checkpoint variant rendering "Enter the code…". Cases: text fill+posted; link-only composed text; photo attach (temp file) then posted; dry-run leaves editor unposted (Post click count 0 via fixture counter); checkpoint fixture → outcome failed/checkpoint and Post never clicked; pending fixture → `pending`. Run with small timeouts via config overrides.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd auto-poster && npm install && npx playwright install chromium && node --test test/poster.test.mjs`
Expected: FAIL — poster module missing / outcomes wrong.

- [ ] **Step 3: Implement poster.js + login.js**

Session: `chromium.launchPersistentContext(profileDir, {headless, channel})` — channel resolution (installed Chrome preferred, bundled Chromium fallback) in one helper, documented. `postToGroup`: goto `group.url`, login check → `login-required`; then `postToGroupOnPage`. All waits visible-state based with configured timeouts; no fixed sleeps except 250ms settle after composer open. Screenshots best-effort (failure to screenshot never masks the outcome).

- [ ] **Step 4: Run test to verify it passes**

Run: `cd auto-poster && node --test test/`
Expected: PASS (Task 2 suites still green).

- [ ] **Step 5: Commit**

```bash
git add auto-poster/package.json auto-poster/src/poster.js auto-poster/src/login.js auto-poster/test/poster.test.mjs
git commit -m "feat: playwright group poster with composer fallbacks"
```

---

### Task 4: Loopback bridge API

**Files:**
- Create: `auto-poster/src/bridge.js`, `auto-poster/test/bridge.test.mjs`
- Modify: `auto-poster/src/runner.js` only if a seam is missing (prefer none)

**Interfaces:**
- Consumes: Task 2 `runRound/createResultStore/loadConfig`, Task 3 session factory (injected).
- Produces: `createBridge({config, store, sessionFactory, runnerDeps}) -> {listen() -> Promise<{port}>, close()}` bound to 127.0.0.1. Endpoints per spec §2 (health/status/results/cancel/round) with status codes: 202 accepted, 409 run-active or cooldown (`{error:'cooldown', retryAfterSec}`), 413 body>64MiB, 422 validation (field reasons). CORS: exact origin allowlist from Global Constraints + `Access-Control-Allow-Private-Network: true`; disallowed origins get no ACAO header. `POST /round` validation: version===1, composed non-empty, groups 1..200 unique fbIds, media ≤10 each ≤`config.mediaMaxBytes` (bridge), base64 decodable length check.
- Produces: cooldown gate — a `POST /round` with `config.dryRun===false` within `cooldownSec` of the last live run's end → 409 cooldown; `/health` always reports `cooldownRemainingSec`. Dry-run rounds are exempt and do not start a cooldown.
- Produces: results reconciliation — `GET /results` returns last run results **plus** `store.reconcileInterrupted()` entries (group started, no outcome) as `uncertain/interrupted` (Review Focus pin).

- [ ] **Step 1: Write the failing tests**

`bridge.test.mjs`: real server on ephemeral port, stub sessionFactory returning scripted outcomes, injected fast sleep. Cases: health shape (config echo, cooldownRemainingSec 0 initially); round happy path → poll status done → results match script; second POST during active run → 409; validation failures (empty composed, 201 groups, dup fbId, bad base64, media over cap → `media-too-large`422); CORS header present for github.io origin, absent for evil origin; cooldown: live round then immediate second live round → 409 with retryAfterSec>0, dry-run round in between → allowed; interrupted: pre-seed store with started-no-outcome, GET /results contains uncertain/interrupted row.

- [ ] **Step 2: Run test to verify it fails**

Run: `cd auto-poster && node --test test/bridge.test.mjs`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement bridge.js**

`node:http` only; JSON body read with byte cap counted before parse; runner invoked fire-and-forget with `.catch` → status error state + store row per group not started (message preserved); single active-run lock in memory (disk truth remains the store). Export `createBridge` with injected deps (no imports of poster.js at module load beyond the factory default).

- [ ] **Step 4: Run test to verify it passes**

Run: `cd auto-poster && node --test test/`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add auto-poster/src/bridge.js auto-poster/test/bridge.test.mjs
git commit -m "feat: loopback bridge API for the auto-poster"
```

---

### Task 5: Media resolution, HEIC conversion, CLI mode

**Files:**
- Create: `auto-poster/src/media.js`, `auto-poster/src/cli.js`, `auto-poster/test/media.test.mjs`; modify `auto-poster/src/poster.js` media step only via `config.mediaPaths` already pinned in Task 3.
- Modify: `auto-poster/package.json` (add `run` script).

**Interfaces:**
- Produces: `resolveMedia(round, {mediaDir, bridgeMedia, maxBytes, tmpDir}) -> Promise<{paths:[absPath], cleanup()}>` — bridge entries decoded to tmp files (oversize → throw `{code:'media-too-large', names}`); folder entries resolved by `name` inside mediaDir (missing → throw `{code:'media-missing', names}`); `.heic/.heif` converted via sips into tmp JPEGs; conversion failure keeps original path. `cleanup()` deletes tmp copies (never originals).
- Produces: `buildSipsArgs(inputPath, outputPath) -> string[]` (pure, exported for tests): `['-s','format','jpeg',inputPath,'--out',outputPath]`.
- Produces: `isHeicPath(p) -> boolean`.
- Produces CLI: `node src/cli.js --round round.json [--media-dir DIR] [--dry-run|--live] [--max-groups N] [--delay-min S --delay-max S] [--port N (unused, accepted for parity)]` wiring real session/store/caffeinate (`caffeinate -i` spawned for live runs, killed at end; skipped if spawn fails). Exit 0 iff no failed/aborted groups. Bridge entrypoint is `node src/bridge-main.js`? — No: Tasks 4–5 keep one entrypoint file `auto-poster/src/main.js` created here: no args → bridge listen; `--round` → CLI mode. (Created in this task, bridge tests import bridge.js directly.)

- [ ] **Step 1: Write the failing tests**

`media.test.mjs`: bridge decode happy path (bytes round-trip, cleanup removes tmp); oversize entry → media-too-large naming the file; folder missing file → media-missing; `buildSipsArgs`/`isHeicPath` tables (`.HEIC`, `.heif`, `.jpg`, no ext); HEIC conversion with a real tiny fixture only if `sips` exists (skip-guard), else assert resolveMedia falls back to original path on conversion throw (inject converter).

- [ ] **Step 2: Run test to verify it fails**

Run: `cd auto-poster && node --test test/media.test.mjs`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement media.js, cli.js, main.js**

Poster receives `config.mediaPaths` from runner via round enrichment: runner calls resolveMedia once per run (bridge: from round.media base64 (bridge strips base64 before runner, passes entries); CLI: from --media-dir) and passes paths into poster config; cleanup in runner finally. CLI prints one line per group outcome; bridge mode prints listen line + shutdown on SIGINT (close browser, no mid-group kill).

- [ ] **Step 4: Run test to verify it passes**

Run: `cd auto-poster && node --test test/`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add auto-poster/src/media.js auto-poster/src/cli.js auto-poster/src/main.js auto-poster/test/media.test.mjs auto-poster/package.json
git commit -m "feat: folder-mode media, HEIC conversion, CLI entrypoint"
```

---

### Task 6: App bridge client in the Queue panel

**Files:**
- Modify: `index.html` (Queue panel controls after `#queue-timeline-note`), `app.js` (new auto-poster section at end, mirroring existing FB-section patterns), `styles.css` (status text reuse `.fb-result`-style + button row), `tests/browser/interact-verify.mjs` (stubbed-bridge cases)

**Interfaces:**
- Consumes: Task 1 `buildAutoRound`/`applyAutoResults`; media blobs via existing `mediaGet(uid)`; save flow via existing `saveState()`/`showToast()`.
- Produces DOM: `#auto-status` (aria-live polite), `#btn-auto-send`, `#btn-auto-cancel` (hidden unless run active), `#btn-auto-export`; constant `AUTO_BRIDGE_URL = 'http://127.0.0.1:17654'` in app.js.
- Produces behaviour: health check on Queue render (debounced, AbortController 1500ms) → status line text (ready + config summary / offline guidance / cooldown remaining); Send: `buildAutoRound` null→existing guidance toast+Compose focus; oversize preflight (any `state.media.size > 26214400`) → block with folder-mode guidance toast + status text (Review Focus pin); blobs→base64 (`FileReader.readAsDataURL` strip prefix) → POST /round; 409 cooldown → status shows retry seconds; poll /status+/results every 2s while panel visible & run active → `applyAutoResults` + `saveState()` + `renderQueue()` (only when changed), completion toast counts (dry-run labelled “test run — nothing was posted”); Cancel → POST /cancel. GET /results fetched+applied on Queue open (reconciliation). Export: downloads `round.json` (payload minus base64; media names only) via blob URL.
- Fetch failures never throw into page console as unhandled rejections (all paths caught → status guidance), matching existing boot resilience.

- [ ] **Step 1: Write the failing harness cases**

Extend `tests/browser/interact-verify.mjs` with a stubbed bridge (intercept fetch via page evaluate installing `window.fetch` wrapper keyed by URL): offline (reject) → guidance text, Send disabled-or-guidance; oversize media in state → Send blocked, folder guidance, no POST observed; happy path: health ok → Send posts round (assert payload groups order via captured body) → status polling applies posted+uncertain results → records set, toast text; results-on-open reconciliation applies without Send. Cases print PASS/FAIL in existing harness style, zero JS exceptions required.

- [ ] **Step 2: Run harness to verify it fails**

Run: `node tests/browser/interact-verify.mjs`
Expected: FAIL — new cases report missing elements/behaviour.

- [ ] **Step 3: Implement UI + bridge client**

Markup mirrors existing Queue actions; JS section follows the file's existing patterns (element guards, `saveState` gating toasts, `switchTab` for guidance). Blob→base64 helper local to the section. Poll timer cleared on tab switch away from Queue and on completion (clearInterval discipline matching existing delay-hint timers). No new storage keys.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test tests/group-utils.test.mjs && node tests/browser/interact-verify.mjs && node tests/browser/cdp-verify.mjs`
Expected: PASS, no JS exceptions, no console errors (CDP).

- [ ] **Step 5: Commit**

```bash
git add index.html app.js styles.css tests/browser/interact-verify.mjs
git commit -m "feat: queue auto-poster controls with bridge client"
```

---

### Task 7: Docs, ignore rules check, full verification

**Files:**
- Create: `auto-poster/README.md`
- Modify: `README.md` (auto-poster section after the bookmarklet section + verification checklist items), `.gitignore` (verify Task 2 entries complete)

**Interfaces:**
- Consumes: Tasks 1–6 as built (document actual flags/ports/defaults, don't copy spec prose blindly).
- Produces: helper README — install (`cd auto-poster && npm install`, Chrome channel vs bundled Chromium note), first login (headed window, log in on facebook.com yourself), dry-run then live steps, config table (all Task 2 defaults), folder-mode steps with export, results/screenshots locations, `caffeinate` note, and the risks paragraph verbatim in substance from spec §5 (Meta automation rules, restriction risk, small batches/slow pace, own groups first, never share `.poster-profile/`).
- Produces: main README section “Auto-post to ticked groups (desktop helper)” — app-side steps (tick → compose → Send → watch marks), offline/Safari-iOS guidance (export + CLI on Mac), link to auto-poster/README, and manual real-Facebook checklist items (dry-run 2 groups, live 2 where user manages, photo/link-only, mixed HEIC + >25MiB video via folder mode, batch cap+cooldown continuation, recovery drill, cancel drill) left **unchecked** for the partner's live run, with spec §6 phase order.

- [ ] **Step 1: Write docs**

Create `auto-poster/README.md`; edit `README.md` (new section + checklist items under “Checks to run in your real browser + Facebook app”); confirm `.gitignore` covers `auto-poster/node_modules/`, `auto-poster/.poster-profile/`, `auto-poster/results/` via `git check-ignore`.

- [ ] **Step 2: Full automated verification**

Run: `node --test tests/group-utils.test.mjs && node tests/browser/interact-verify.mjs && node tests/browser/cdp-verify.mjs && (cd auto-poster && node --test test/)`
Expected: all PASS, zero JS exceptions.
Run: `git status --porcelain` → clean (no profile/results/node_modules tracked); `git check-ignore auto-poster/.poster-profile auto-poster/results x` spot-check.

- [ ] **Step 3: Commit**

```bash
git add README.md auto-poster/README.md .gitignore
git commit -m "docs: auto-poster usage, risks, and live verification checklist"
```

---

## Self-review notes (run at write time, fix inline)

- Spec coverage: app payload/results (T1,T6), bridge endpoints incl. cooldown/interrupted (T4, §4b), runner cap/delay/abort/cancel (T2), poster locators/classification/dry-run (T3), login (T3), media two-path + HEIC (T5,T6 preflight), CLI mode (T5), export fallback (T6), cancel (T4+T6), durable recovery (T2+T4+T6), docs/honesty (T7 + in-app copy T6), tests incl. fixture poster (T3) and harness (T6), rollout phases = manual checklist (T7). Non-goals (iOS, cloud, stealth, scheduling) have no tasks — intentional.
- Type consistency: outcomes/reasons spellings match spec §4 everywhere; `runRound` deps shape is defined in T2 and consumed unchanged in T4/T5; `buildAutoRound` round shape defined in T1 is consumed verbatim in T4 validation and T5 media resolution.
- Known deliberate simplifications vs spec: results import button for CLI mode deferred (export only in v1, stated in T6); pending detection is heuristic (spec §2/T3 classification + manual checklist phase-gates it).
