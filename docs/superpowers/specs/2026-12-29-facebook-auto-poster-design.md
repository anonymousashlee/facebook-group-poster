# Facebook Auto-Poster (Desktop Helper) — Design

- Date: 2026-12-29
- Status: Approved by partner 2026-12-29 (design sketch approved; builder-check resolutions folded in same day — see Resolutions)
- Repo/branch: FacebookGroupPoster, `feature/facebook-group-poster` (GitHub Pages deploys from this branch)
- Predecessors: `2026-12-28-facebook-group-poster-design.md` (manual one-by-one queue),
  `2026-12-28-facebook-login-sync-design.md`, `2026-12-29-facebook-page-sync-design.md`,
  `2026-12-29-facebook-welcome-login-design.md`

## Intent and why

The shipped app composes a post once, then steps the user through ticked groups
one by one: copy/open, paste, attach media, tap Post in Facebook, return,
mark Posted. The partner's real requirement, stated repeatedly, is different:
**one post/link posted to all selected groups in a single run, without
one-by-one manual posting.** The partner approved a desktop auto-poster with
safeguards over the safe-manual fallback after seeing the trade-offs below.

## Goals

- One button in the app ("Send to auto-poster") posts the composed text/link
  and selected media to **all ticked groups in the current round**, in order,
  from the partner's own desktop browser session — no per-group copy/paste.
- In-between-group pacing (random delay in a configured range), a per-run
  batch cap, a fill-only dry-run mode, and immediate stop on any Facebook
  security check (checkpoint, CAPTCHA, login wall, code entry).
- Every group's outcome is recorded back into the app's existing queue marks:
  submitted → Posted, uncertain/pending-approval → Pending approval (for the
  user to verify — see honest limits), failed → unmarked with a reason shown.
- Failures never silently skip or retry: screenshot per failed/uncertain
  group, structured results log, run summary in the app.
- Works for text-only, link-only, text+link, and text/link + photos/video posts
  (Facebook allows one video per post — the existing one-video rule applies).
- Everything runs locally on the partner's Mac. No server, no uploads anywhere
  except facebook.com itself, no credential handling: the helper never sees,
  asks for, or stores the Facebook password.

## Non-goals

- iPhone/iOS automation of any kind (iOS cannot drive a desktop browser
  profile; the app on iOS keeps today's manual flow and can export rounds).
- Cloud/server hosting, scheduled/cron runs, multi-account support.
- Posting to the personal timeline, Pages (via API or browser), or comments.
- Stealth/evasion: no fingerprint spoofing, CAPTCHA solving, proxy rotation,
  or rate-limit circumvention. When Facebook blocks automation, the helper
  stops — it does not fight the block.
- Guaranteeing group-admin approval: groups with post approval will hold a
  submitted post as pending; the helper reports submission, not approval.
- Replacing the manual flow: Copy/Publish/marking stays exactly as_is for
  browsers/devices where the helper cannot run.

## Anti-goals (failure even if it "works")

- A run that posts to all 44 groups as fast as possible (instant mass posting
  is the pattern most likely to get the account restricted).
- A run that continues after a checkpoint/CAPTCHA/login wall.
- Any design that stores or transmits the Facebook password, session cookies
  to anywhere but the local profile directory, or group/post content to a
  third party.
- Claims in UI/README that automated posting is safe, undetectable, or
  compliant with Meta's terms. It is not; the docs say so plainly.

## Constraints (verified 2026-12-29)

- **No official group-posting API exists.** Meta's current Graph API reference
  has no Group node (only `Group Doc`/`Group Message`), `/docs/groups-api/`
  redirects to the docs index, and the permissions reference contains no
  `publish_to_groups` or `groups_*` permissions (verified by fetching
  developers.facebook.com/docs/permissions/reference/publish_to_groups —
  grep count 0). `pages_manage_posts` covers creating posts on the user's own
  Page timeline only, not groups.
- **Browser automation is therefore the only way** to remove the per-group
  Post tap, and it violates Meta's automation/platform rules. Account
  checkpoint/restriction risk is real and increases with volume, identical
  content across groups, and speed. The partner accepted this risk explicitly
  after being told; pacing, batch caps, and stop-on-checkpoint reduce but do
  not remove it.
- Facebook's composer DOM is undocumented and changes without notice.
  Locators must be role/text-based with ordered fallbacks; breakage is a
  maintenance reality handled by locator updates + new fixtures, not by
  scraping internal APIs.
- The existing app is a zero-build static site (GitHub Pages, no dependencies,
  Node's built-in test runner). The helper must not compromise that: it lives
  in a new `auto-poster/` folder with its own `package.json`, and the static
  app gains only a fetch-based bridge client using platform APIs.
- Login state lives in a browser profile. Driving the partner's daily Chrome
  profile while Chrome is running locks the profile; a dedicated persistent
  profile owned by the helper avoids the clash (the partner logs in once in
  the helper's headed Chrome window).
- Media already lives in the app's IndexedDB as blobs. Transferring large
  videos into a local helper has real size limits (see Media below).

## Approaches considered

### A. Official Graph API posting to groups — rejected (impossible)
No Group node, no publish permission, Groups API docs gone (evidence above).
Historically this also required App Review and an admin-installed app per
group. Not buildable for arbitrary member groups at any effort level.

### B. Local Playwright helper + localhost bridge — CHOSEN
A Node program (`auto-poster/`) using Playwright drives a headed Chrome with
its own persistent profile (`launchPersistentContext`, profile dir
`auto-poster/.poster-profile/`, gitignored). It also runs a tiny
`node:http` bridge on 127.0.0.1 (default port 17654, configurable) that the
static app talks to: health check, submit round, poll status/results.
One runner core serves both the bridge and a CLI file mode
(`--round round.json --media-dir DIR`) for browsers that cannot reach
localhost (e.g. Safari on iOS exporting a file the partner carries to the Mac).
Chosen because: it is the only approach that makes the app button real
(one tap → all ticked groups), it reuses the partner's normal Facebook login
session model (log in on facebook.com itself, cookies stay in the local
profile), Playwright's file-upload and keyboard APIs handle Facebook's
React/Lexical composer and media picker, and the whole loop (fill/delay/
classify/abort) is unit-testable with a fake page. Costs: an `npm install`
(Playwright + browser download or use installed Chrome via `channel`), a
one-time manual Facebook login in the helper window, and ongoing locator
maintenance.

### C. Chrome extension in the daily browser — rejected for v1
A Manifest V3 extension could orchestrate tabs in the partner's everyday
Chrome (no second profile/login), messaging the app page. Rejected for v1:
unpackaged-extension install friction (developer mode), service-worker
lifecycle complexity for hour-long runs across 44 tabs, and media transfer
through extension messaging. Revisit only if B's separate-profile login
proves unacceptable in testing.

### D. Selenium/WebDriver or CDP attach to daily Chrome — rejected
Same profile-lock/clash problem as attaching to a running Chrome, worse
tooling than Playwright, no advantage.

### E. Fastest safe manual (auto-advance + composer-fill bookmarklet) — kept as fallback, not built now
The app already supports copy/publish/mark; auto-advance (marking a group
copies+opens the next) plus a fill-composer bookmarklet would cut taps but
still requires one Post tap per group in Facebook. The partner explicitly
rejected this as the main flow. It remains available by simply not running
the helper; no code in this design removes it.

## The parts decided by the partner

- One post/link (+ media) to **all ticked/selected groups in one run** —
  this replaces the one-by-one manual stepping as the primary desktop flow.
- Desktop Mac + Chrome only for sending; iPhone keeps manual flow.
- Safeguards are mandatory, not optional: test/dry-run first, delays between
  groups, batch cap, stop-on-security-check.
- Full automation includes clicking Post in Facebook on the partner's behalf
  (the earlier specs' "user always taps Post" anti-goal is superseded by this
  design, with the risk documented above and in-app).

## Design

### 1. App side (static site, existing files)

New Queue-panel controls (index.html/app.js/styles.css), all feature-detected
so a missing/unreachable helper degrades to guidance text, never errors:

- **Status line**: on Queue view, `fetch(http://127.0.0.1:<port>/health)`
  with a short timeout (AbortController ~1.5s). Online → "Auto-poster ready
  (helper vX)". Offline/refused/mixed-content failure → "Auto-poster not
  running — start it on this Mac (see README) or post manually below."
  Port is a single constant in app.js matching the helper default (17654);
  README documents changing both together.
- **"Send to auto-poster" button + run config summary** returned by /health
  (delay range, batch cap, dry-run on/off, logged-in or login-needed).
  Disabled with explanation when: no ticked groups, both text and link empty
  (existing guidance), helper offline, or a run is already active.
  Dry-run setting lives in the helper config; the app shows it, does not set
  it (settings split decided below).
- **Round payload builder** (pure part in `group-utils.js` for unit tests):
  from current state build
  `{ version:1, text, link, groups:[{fbId,name,url}], media:[{name,mime}] }`
  for ticked groups in queue order. Media blob → base64 encoding happens in
  app.js (IndexedDB read), each file capped (see Media).
- **Submit + poll**: POST /round (JSON). On 202, poll GET /status every 2s
  while Queue is visible; render helper progress (`Posting to group k of n…`,
  current group name, ETA unknown — no fake ETAs). GET /results on completion
  (or on each poll — helper returns cumulative results) applies outcomes via
  a new pure helper `applyAutoResults(state, results)` in group-utils.js:
  `posted → Posted record`, `pending/uncertain → Pending approval record`,
  `failed/skipped → no record change`, unknown fbIds ignored, records for
  already-marked groups never overwritten by a later duplicate result.
  Success/failure toast counts ("Auto-posted 4 · needs check 1 · failed 1")
  through the existing toast/save-failure conventions.
- **Cancel button** while a run is active → POST /cancel; helper finishes
  the current group (never mid-post) then stops; unvisited groups untouched.
- **Export round (fallback)**: "Export round file" downloads the same payload
  as JSON (media excluded, names listed) for CLI mode on a browser/device
  that cannot reach the bridge. Helper CLI mode does not write back into the
  app; its results.jsonl is the record, and the user marks groups manually.
  (Import-results button is out of v1 scope.)

### 2. Helper side (`auto-poster/`, new)

Node ≥ 20 (repo dev machine is v22; package.json engines states ≥20),
dependencies: `playwright` only. Zero other runtime deps (bridge is
`node:http`; multipart is avoided by JSON+base64 — see Media).

Files:
- `auto-poster/package.json` — scripts: `start` (bridge), `run` (CLI file
  mode), `test`.
- `auto-poster/src/config.js` — defaults + CLI/env overrides:
  `{ port:17654, delayMinSec:45, delayMaxSec:90, maxGroupsPerRun:5,
  cooldownSec:60, dryRun:false, mediaMaxBytes:26214400 (25 MiB, bridge
  mode only), profileDir:'.poster-profile', resultsDir:'results' }`. First run starts in dry-run unless config says
  otherwise (builder call: `dryRun:true` default in shipped config example,
  flipped by the user after their test).
- `auto-poster/src/bridge.js` — http server bound to 127.0.0.1 only.
  CORS: allow origins `https://anonymousashlee.github.io` and
  `http://localhost:8000`/`http://127.0.0.1:8000` (the documented local dev
  origin), `Access-Control-Allow-Private-Network: true` for Chrome PNA
  preflights. Endpoints:
  - `GET /health` → `{ok, version, config:{delayMinSec,delayMaxSec,
    maxGroupsPerRun,cooldownSec,dryRun}, loggedIn:<bool|null>, runActive,
    cooldownRemainingSec}`
  - `POST /round` → validate (version, ≤200 groups, text-or-link present,
    media count ≤10, each ≤ mediaMaxBytes, base64 decodable) → 202
    `{runId}`; 409 if a run is active; 413/422 with field reasons otherwise.
    Starts the runner asynchronously; browser launches headed Chrome.
  - `GET /status` → `{runId, state:'running'|'done'|'aborted'|'error',
    currentIndex, currentFbId, total, message}` (message = human reason for
    abort/error, e.g. checkpoint detected).
  - `GET /results` → `{runId, results:[{fbId,outcome,reason?,at}]}` cumulative.
  - `POST /cancel` → cooperative stop after current group.
  Request body cap at the HTTP layer (e.g. 64 MiB) before JSON parse.
- `auto-poster/src/runner.js` — transport-free orchestration, unit-testable
  with a fake page object:
  `runRound(round, config, pageFactory, hooks)` loops groups in order,
  honours batch cap (groups beyond cap → outcome `skipped-cap`… reported as
  results with reason `batch-cap`, app leaves them unmarked), dry-run
  (fill + screenshot, outcome `dry-run`, app ignores), cancel-between-groups,
  random delay `delayMin + rand*(max-min)` between groups (seedable RNG
  injected for tests), per-group try/catch → outcome classification, abort
  run on checkpoint-class errors, appends one JSON line per group to
  `results/results-<runId>.jsonl` and screenshots to
  `results/shots/<fbId>-<timestamp>.png` on failure/uncertain/dry-run.
- `auto-poster/src/poster.js` — Playwright concretion per group:
  1. `page.goto(groupUrl)` (timeout 30s), wait for composer affordance.
  2. Login-wall check: password input / login form visible → throw
     `login-required` (runner aborts run, leaves browser open on the login
     page headed; user logs in, re-sends round — the payload builder sends
     only ticked groups with **no queue record yet**, so already-marked
     groups are never resent; see §4b recovery rules).
  3. Checkpoint scan (pre- and post-fill): body text matches for checkpoint /
     "Enter the code" / CAPTCHA / "suspicious activity" / phone-confirm →
     throw `checkpoint` → run aborts, screenshot, no further groups.
  4. Open composer (fallback locator chain, in order): textbox by role with
     accessible name matching /write something/i; button/text matching
     /write something/i; the group "Start a discussion"-style entry if
     present. Click, wait for editable region (role=textbox or
     `[contenteditable=true]` with the composer dialog/form visible).
  5. Fill: click editor, `keyboard.insertText(composedText)` where
     composedText mirrors `composePostText(text, link)` semantics exactly
     (both-empty already rejected upstream; link-only = link alone).
     Keyboard insert (not locator.fill) because Facebook's Lexical editor
     ignores naive value sets.
  6. Media (if any): click "Photo/video" button in composer → expect
     filechooser (with hidden `input[type=file accept]` fallback) →
     `setInputFiles(tempPaths)` (bridge base64 decoded, or --media-dir
     paths; HEIC/HEIF converted to JPEG via `sips` first — see Media;
     temp copies cleaned after) → wait for upload previews & Post enabled
     (timeout scales with file size: max(60s, size-based estimate);
     timeout → `failed-media`).
  7. Dry-run: screenshot, outcome `dry-run`, close composer without posting
     (Escape / discard if dialog offers it; never click Post).
  8. Post: `getByRole('button', {name:/^post$/i})` enabled → click → wait
     for composer cleared/editor empty or navigation/toast (timeout 30s).
     Classify: cleared+pending-text ("pending approval"/"waiting for admin
     approval" visible in feed region) → `pending`; cleared → `posted`;
     timeout with composer still holding text → `uncertain` (+screenshot);
     error dialogs (rate-limit/"try again later" text) → `failed-rate-limited`
     and abort remaining groups (Facebook is signalling a limit).
  9. Locators are data (ordered candidate lists per step) in one module so
     breakage fixes touch one file. All waits are visible-state waits, no
     fixed sleeps except the inter-group pacing delay and small settle waits.
- `auto-poster/src/login.js` — first-run/headed login support:
  `ensureLoggedIn(page)`: goto facebook.com, if login form present, leave
  browser open and poll every 2s (up to 10 min) for logged-in state
  (news-feed/groups markers, no password field); used by bridge runs too
  (status `message:'login-required — log in in the helper window'`). The
  helper never types credentials.
- `auto-poster/src/cli.js` — `npm run run -- --round round.json
  [--media-dir DIR] [--dry-run|--live] [--max-groups N] [--delay-min S
  --delay-max S]`: same runner, terminal progress per group, exit code
  non-zero if any group failed/aborted. Media resolved by filename from
  --media-dir (missing file → that group `failed-media`, run continues).
- `auto-poster/README.md` — install (`npm install`, browser choice:
  use installed Google Chrome via channel when present — `npx playwright
  install chrome` fallback note), first login, dry-run, live run, config,
  results/screenshots locations, and the risk/limits section (see Docs).

### 3. Media transfer

Partner's real posts are **mixed photos and videos from a phone** (confirmed
2026-12-29) — large MOV/MP4 clips and HEIC photos are the normal case, not
an edge. Transfer therefore has two paths:

- **Bridge mode (text/link and small photos):** payload media entries
  `{name, mime, base64}`; helper enforces `mediaMaxBytes` (default
  25 MiB/file). The app pre-flights sizes before POST: if any selected file
  exceeds the cap, Send is blocked with guidance to use folder mode for
  this round (exact steps named), never a silent partial send.
- **Folder mode (the normal path for video/big rounds):** the partner puts
  the original files in a Mac folder (AirDrop/Downloads), exports the round
  JSON from the app, and runs the CLI with `--media-dir`. Files are read
  from disk — no base64, no size cap beyond Facebook's own upload limits —
  and Playwright uploads from filesystem paths. Folder mode is presented in
  the app's blocked-oversize guidance and README as a first-class path, not
  a fallback.
- **HEIC/HEIF:** helper converts `.heic`/`.heif` inputs to JPEG temp files
  with macOS `sips` (built-in, zero dependency) before upload; conversion
  failure falls back to uploading the original, and a Facebook rejection
  surfaces as that group's `failed-media`. MOV/MP4 pass through unchanged.
- Helper temp copies (bridge-decoded or converted) are deleted after each
  group; originals in --media-dir are never modified.

### 4. Results semantics (shared contract)

Outcomes (helper → app):
`posted` | `pending` | `uncertain` | `failed` (reason: `checkpoint`,
`login-required`, `rate-limited`, `composer-not-found`, `media`,
`media-too-large`, `timeout`, `navigation`) | `dry-run` | `skipped-cap`.
App mapping (in `applyAutoResults`): posted→Posted; pending/uncertain→
Pending approval (user verifies in Facebook — the app must not claim these
are live); dry-run/skipped/failed→no mark. `checkpoint`/`login-required`/
`rate-limited` additionally abort the run (later groups get no result rows
at all, so the app leaves them untouched — resend resumes them).

### 4b. Supervision, recovery, and batching (builder-check resolutions)

Settled 2026-12-29 from the builder-check (see Resolutions below); these are
builder calls the partner can override at doc approval:

- **You do not need to watch every group.** The helper persists run state
  (`results/run-state.json`: runId, per-group `started` markers) and appends
  each outcome to `results/results-<runId>.jsonl` *before* moving to the
  next group. Results survive helper/app/Mac restarts.
- **Marks reconcile on return.** Whenever the Queue panel is shown and the
  helper is online, the app fetches the last run's results and applies them
  idempotently (`applyAutoResults` never overwrites an existing record), so
  closing the tab mid-run loses nothing. The app fetches/applies *before*
  enabling Send on a fresh view, which closes the duplicate-post hole.
- **Crash-after-Post rule:** a group with a `started` marker but no outcome
  in the last run is reported by the helper as outcome `uncertain` with
  reason `interrupted` when its results are fetched. The app marks it
  Pending approval (verify in Facebook) and the payload builder excludes
  recorded groups, so it is never auto-resent — duplicates are prevented by
  construction, at the cost of one manual verification.
- **Keep-awake:** while a live run is active the helper spawns macOS
  `caffeinate -i` and kills it at run end (sleeping mid-run stalls uploads
  and risks the interrupted case above). Recommended anyway: stay nearby
  for the first runs — a checkpoint/login screen may need you in the helper
  window; subsequent batches can run unattended.
- **`maxGroupsPerRun` is a chunk size, not a ceiling.** After a capped run
  the partner may immediately re-send the remaining ticked groups (the
  partner's core goal is all selected groups per round). Between live runs
  the helper enforces a configurable cooldown (default `cooldownSec: 60`,
  0 disables; dry-runs exempt) and reports `cooldownRemainingSec` via
  /health so the app can show "ready in Xs" instead of failing the send.
  No per-day ceiling in v1.
- **Group formats are uniform** (partner-confirmed: all normal discussion
  groups she can post in). One composer flow is assumed; a missing composer
  in any single group is that group's `failed-composer` outcome and the run
  continues — it does not abort the run. Checkpoint-class signals still
  abort everything.

### 5. Docs and in-app honesty

- README section "Auto-post to ticked groups (desktop helper)": what it is,
  install/first-login/dry-run steps, config knobs, and a plain risks
  paragraph (violates Meta automation rules; account may be checkpointed or
  restricted; use small batches, slow pace, your own/managed groups first;
  identical cross-posts are spam-shaped — don't blast all 44 at once).
- In-app: button area shows helper config (delays/cap/dry-run) whenever
  online; dry-run runs are labelled "test run — nothing was posted" in the
  completion toast; Pending-approval mapping copy says "submitted — check
  in Facebook".
- `.gitignore` additions: `auto-poster/node_modules/`,
  `auto-poster/.poster-profile/`, `auto-poster/results/`.
  The profile dir contains Facebook session cookies — README states never
  commit/share it; treat like a logged-in browser.

### 6. Testing

- **Unit (existing runner, no new deps app-side)**: `buildAutoRound` +
  `applyAutoResults` in group-utils tests (payload shape/order, empty
  guards, mapping incl. no-overwrite, unknown fbId, dry-run/skipped no-ops);
  parity cases for composed text (reuse composePostText cases).
- **Helper unit tests** (`node --test` in auto-poster/): runner loop with a
  fake page factory — order, batch cap, cancel-between-groups, delay RNG
  bounds (injected), abort-on-checkpoint (no later groups attempted),
  outcome classification mapping, results.jsonl append shape; bridge tests
  against a real loopback server on an ephemeral port with a stub runner
  (health, 409 busy, validation 422s, CORS headers, body cap).
- **App browser harness**: extend existing CDP/interact harnesses with a
  stubbed `fetch` bridge — offline guidance, online status, submit→poll→
  marks applied, cancel path, oversize-media preflight warning. (Fetch to
  127.0.0.1 from the http://localhost test origin is same-class as production
  https→loopback; the harness stubs fetch, so no network dependency.)
- **Manual/Live verification (README checklist, user-run)**:
  1. Install helper, first login in its Chrome window.
  2. Dry-run 2 groups (fill-only screenshots look right; nothing posted).
  3. Live-run those 2 groups (prefer groups the user manages); verify posts
     appear (or sit in pending approval), app marks match reality.
  4. Photo post + link-only post live runs (2 groups each).
  5. Mixed-media run incl. one HEIC photo and one >25 MiB phone video via
     folder mode; confirm conversion, upload, and that bridge mode correctly
     blocks oversize with guidance.
  6. Batch run at cap=5 with default delays; confirm pacing + marks; resend
     immediately to confirm the cooldown gate, then after it expires.
  7. Recovery drill: start a run, close the app tab (and restart the helper),
     reopen — marks reconcile, no group is posted twice; simulate an
     interrupted group (kill helper mid-post in a test run) and confirm it
     lands as Pending approval, not resent.
  8. Kill-switch drill: cancel mid-run; checkpoint behaviour is observed,
     not provoked deliberately.
  Success criteria in order: dry-run fidelity → 2-group live correctness →
  batch correctness. Scaling beyond tested batches is the user's manual
  call, documented as such.

## What is left to the builder

- Exact locator candidate lists/order per composer step and their fixture
  HTML (synthetic minimal replicas, not scraped Facebook markup in-repo).
- Exact Queue UX wording for send/cooldown/oversize-blocked states (the
  behaviours themselves are decided in §4b/§3).
- Bridge port conflict handling (clear error message if 17654 is taken;
  `--port` override documented alongside the app constant).
- Pending-detection heuristics tuning against the live test groups.
- Whether `channel:'chrome'` (installed Google Chrome) or bundled Chromium
  is the default when both exist (either is acceptable; document the choice
  and the fallback command).
- Screenshot retention/cleanup niceties; results file naming details.

## Builder-check resolutions (2026-12-29)

Independent builder-check raised four questions; disposition:

1. *Supervision/recovery* — **settled by builder** (§4b): durable helper
   state, idempotent re-apply on app view, interrupted→uncertain rule,
   `caffeinate` while live. Partner need not watch the run; nearby
   recommended for first runs only.
2. *Batch cap semantics* — **settled by builder** (§4b): chunk, not ceiling;
   60s inter-run cooldown (configurable, 0 disables); no daily ceiling v1.
3. *Real media* — **partner answered**: mixed phone photos + videos →
   folder mode is a first-class path, bridge cap retained for small media
   only, HEIC conversion via `sips` (§3).
4. *Group formats* — **partner answered**: all normal discussion groups she
   can post in → uniform composer assumed; missing composer = per-group
   failure, run continues (§4b).

## Rollout

1. Helper + bridge land behind the existing manual flow; app button is
   inert guidance until the helper is installed/running.
2. Partner runs the manual checklist phases (dry-run → 2 groups → batch 5).
3. Only after (2) is README's verification section ticked; raising the
   batch cap or shortening delays is a config change by the user, never a
   code default change snuck into a fix commit.
