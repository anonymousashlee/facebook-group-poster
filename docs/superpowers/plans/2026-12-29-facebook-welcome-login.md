# Facebook Welcome Login Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show a dismissible "login with Facebook first" welcome panel on first visit (until dismissed or connected), reusing the existing Connect flow.

**Architecture:** One pure helper + one state field in `group-utils.js`; welcome markup at the top of `index.html`; a small welcome section at the end of `app.js` that renders from `shouldShowFbWelcome(state, hasSession)`, routes the no-App-ID case into the existing Connect card setup, and delegates the saved-App-ID case to the existing connect handler refactored into `startFacebookConnect()`.

**Tech Stack:** Vanilla JS, existing Facebook JS SDK seam, localStorage state, committed headless-Chrome harness in `tests/browser/`, GitHub Pages deployment.

**Spec:** `docs/superpowers/specs/2026-12-29-facebook-welcome-login-design.md`

## Global Constraints

- The welcome is an option, never a wall: Continue manually must always work, including with no App ID, an invalid App ID, or blocked storage.
- No forced login, no auth wall, no account creation in this app.
- No change to login sync, page sync, queueing, or storage keys beyond the one new state field `fbWelcomeDismissed`.
- Login still happens only in Facebook's own dialog; App ID remains the only user-supplied config; token remains session-only.
- Manual group adding and all existing tabs/flows keep working exactly as before when the welcome is hidden.

## Review Focus

- Welcome must never block manual use: Continue with no App ID, and Continue when the dismiss-save fails, both leave the app fully usable (panel stays only when its own save failed, tabs below always work). Pinned in Task 3 harness.
- Login with no App ID saved must route to setup (Groups tab + open setup help + focused App ID field), never start a broken SDK login. Pinned in Task 3 harness.
- Successful login dismisses+persist the welcome even when the following sync returns 0 groups. Pinned in Task 3 harness (empty-groups fake sync).
- Returning connected session hides the welcome at boot; disconnecting later in the session never resurrects it. Pinned by the pure helper matrix (Task 1) plus harness boot checks (Task 3).
- Dismissal persists across reloads and returns only on cleared storage. Pinned in Task 3 harness.

## File Structure

- `group-utils.js` — `shouldShowFbWelcome(state, hasSession)`; `normalizeState` field `fbWelcomeDismissed`.
- `index.html` — `#fb-welcome` panel before the header with `#fb-welcome-connect` / `#fb-welcome-continue`.
- `styles.css` — `.fb-welcome` panel styles reusing existing tokens.
- `app.js` — welcome section (`renderFbWelcome`, `hideFbWelcome`, `dismissFbWelcome`, welcome button handlers); connect handler refactored into `startFacebookConnect()` and dismisses the welcome on successful login.
- `tests/browser/interact-verify.mjs` — welcome show/dismiss/persist/no-App-ID-routing/connected-dismiss checks.
- `README.md` — first-visit welcome note + manual checklist item.

---

### Task 1: Pure welcome visibility logic and state field

**Files:**
- Modify: `group-utils.js`, `tests/group-utils.test.mjs`

**Interfaces:**
- Produces: `GroupUtils.shouldShowFbWelcome(state, hasSession) -> boolean` (`true` only when state is an object, `state.fbWelcomeDismissed !== true`, and `hasSession` is falsy; null/non-object state -> `false`)
- Produces: `normalizeState` with `fbWelcomeDismissed` (`true` only when stored `=== true`, else `false`)

- [ ] **Step 1: Write the failing tests**

Update the defaults deep-equal expectation to add `fbWelcomeDismissed:false` and add:

```js
test('shouldShowFbWelcome matrix', () => {
  assert.equal(U.shouldShowFbWelcome({}, false), true);
  assert.equal(U.shouldShowFbWelcome({ fbWelcomeDismissed: true }, false), false);
  assert.equal(U.shouldShowFbWelcome({}, true), false);
  assert.equal(U.shouldShowFbWelcome(null, false), false);
  assert.equal(U.shouldShowFbWelcome(undefined, false), false);
});
test('normalizeState preserves fbWelcomeDismissed true only', () => {
  assert.equal(U.normalizeState({ fbWelcomeDismissed: true }).fbWelcomeDismissed, true);
  assert.equal(U.normalizeState({ fbWelcomeDismissed: 'yes' }).fbWelcomeDismissed, false);
  assert.equal(U.normalizeState({}).fbWelcomeDismissed, false);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/group-utils.test.mjs`
Expected: FAIL (helper missing; defaults mismatch)

- [ ] **Step 3: Implement in `group-utils.js`**

Add `shouldShowFbWelcome` and the `fbWelcomeDismissed` field in `normalizeState` (exact semantics above); export the helper.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/group-utils.test.mjs`
Expected: PASS (all tests including previous features')

- [ ] **Step 5: Commit**

```bash
git add group-utils.js tests/group-utils.test.mjs docs/superpowers/specs/2026-12-29-facebook-welcome-login-design.md docs/superpowers/plans/2026-12-29-facebook-welcome-login.md
git commit -m "feat: pure facebook welcome visibility logic"
```

### Task 2: Welcome panel UI and login wiring

**Files:**
- Modify: `index.html`, `styles.css`, `app.js`

**Interfaces:**
- Consumes: Task 1 helper/field, `state.fbAppId`, `loadSession`, `saveState(nextState, failureMessage)`, `switchTab`, existing connect flow
- Produces DOM ids: `#fb-welcome`, `#fb-welcome-connect`, `#fb-welcome-continue`
- Produces in `app.js`: `startFacebookConnect() -> void` (the existing Connect-button handler body, callable from card and welcome), `renderFbWelcome() -> void`, `hideFbWelcome() -> void`, `dismissFbWelcome() -> void` (sets+persist flag with custom failure message, hides panel)

- [ ] **Step 1: Regression pin**

Run: `node --test tests/group-utils.test.mjs` → PASS expected (DOM behaviour is harness-verified in Task 3; documented deviation as in previous features).

- [ ] **Step 2: Implement welcome markup in `index.html` + `styles.css`**

Insert before `<header class="app-header">`: `<section id="fb-welcome" class="fb-welcome" hidden aria-labelledby="fb-welcome-title">` containing `<h2 id="fb-welcome-title">Welcome — login with Facebook first?</h2>`, text `Connect Facebook to sync your groups automatically. Or continue manually — adding groups yourself always works.`, actions column with `#fb-welcome-connect` (btn-primary, "Login with Facebook") and `#fb-welcome-continue` (btn-secondary, "Continue manually"), and hint `You can connect anytime later in the Groups tab.` Styles: white card, blue border, `max-width:640px`, margin `14px auto 0`, padding 16px, reusing existing tokens; actions reuse `.fb-actions` column layout.

- [ ] **Step 3: Refactor connect handler and add welcome section in `app.js`**

Extract the current Connect click handler body into `function startFacebookConnect() { ... }` (verbatim logic incl. App-ID validation/apply, `fbConnecting` guard, login, no-token guard); the card button listener becomes `startFacebookConnect`. In the login-success branch, immediately after `saveSession(session)` and `fbUnverified=false`, call `dismissFbWelcome()`. Add `dismissFbWelcome()`: set `state.fbWelcomeDismissed=true`, `saveState(null, 'Could not remember that choice on this device.')`, then hide. Add `hideFbWelcome()` (sets `hidden=true`). Add `renderFbWelcome()`: `var show = U.shouldShowFbWelcome(state, !!(fbSession && fbSession.accessToken)); if (fbWelcomeEl) fbWelcomeEl.hidden = !show;`. Welcome connect handler: if no saved App ID → `switchTab('groups')`, set `#fb-setup-help` `open=true`, focus `#fb-app-id`, `scrollIntoView({block:'center'})`, return; else set `#fb-app-id` value to the saved ID and call `startFacebookConnect()`. Welcome continue handler: `state.fbWelcomeDismissed=true; var savedWelcome = saveState(null, 'Could not remember that choice on this device.'); if (savedWelcome) hideFbWelcome();`. Call `renderFbWelcome()` once at boot in the welcome section (after `loadSession()` has run in the Facebook section init).

- [ ] **Step 4: Run syntax + unit tests**

Run: `node --check app.js && node --test tests/group-utils.test.mjs`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add index.html styles.css app.js tests/group-utils.test.mjs
git commit -m "feat: first-visit facebook login welcome option"
```

### Task 3: Headless welcome verification and README

**Files:**
- Modify: `tests/browser/interact-verify.mjs`, `README.md`
- Modify only if defects found: `app.js`, `index.html`, `styles.css`, `group-utils.js`

**Interfaces:**
- Consumes: Task 2 DOM ids and the fake `window.FB`/fetch seam pattern already in the harness
- Produces: harness welcome checks + README welcome note/checklist item; defects fixed in owning files and re-run

- [ ] **Step 1: Extend the harness (checks first, then run)**

Insert after the `fresh load: compose visible` check: (a) welcome visible on fresh profile (`#fb-welcome` not hidden); (b) stub `Storage.prototype.setItem` to throw, click Continue — welcome still visible and toast contains `Could not remember`; restore `setItem`, click Continue — hidden; reload — still hidden; (c) `localStorage.removeItem('fgp-state-v1')`, reload — welcome visible again; click welcome Login with no App ID — Groups panel shown, `#fb-setup-help` open, focus on `#fb-app-id`; (d) seed state `{fbAppId:'12345'}` in localStorage, reload — welcome visible; define fake FB (script-element seam) + fetch stub (`/me` → Test User, `/me/groups` → empty data), click welcome Login — welcome hidden and `#fb-status` contains Test User (proving dismissal on login success even with 0 sync groups). Run: `node tests/browser/interact-verify.mjs` → all PASS including previous checks.

- [ ] **Step 2: Run full verification**

Run: `node --test tests/group-utils.test.mjs && node tests/browser/interact-verify.mjs && node tests/browser/cdp-verify.mjs`
Expected: unit PASS; harness PASS; CDP `scrollWidth == innerWidth` at 390px, no exceptions/offenders.

- [ ] **Step 3: Update README**

In the Connect Facebook section, add a first paragraph: on a first visit a welcome panel offers **Login with Facebook** first (it sends you to App-ID setup if none is saved yet) or **Continue manually**; it disappears once dismissed or connected and can be re-accessed anytime via the Groups tab card. Add automated-checklist bullet for the welcome checks and a manual item: fresh profile (clear site data) → welcome shows → Continue hides it across reloads → clear data → Login with Facebook from the welcome reaches Facebook's dialog after App-ID setup.

- [ ] **Step 4: Commit**

```bash
git add README.md app.js index.html styles.css group-utils.js tests/browser/interact-verify.mjs
git commit -m "docs: welcome login verification and setup notes"
```

### Task 4: Push and verify the live deployment

**Files:**
- Modify: none unless verification finds a defect (fix in owning file, re-run Task 3 checks, new fix commit + push)

**Interfaces:**
- Consumes: committed Tasks 1–3 on `feature/facebook-group-poster`; GitHub Pages already enabled on this branch
- Produces: live site serving the welcome option at `https://anonymousashlee.github.io/facebook-group-poster/`

- [ ] **Step 1: Push the branch**

Run: `git push origin feature/facebook-group-poster`
Expected: push succeeds (Pages redeploys from this branch automatically)

- [ ] **Step 2: Wait for the new bundle to go live (bounded)**

Run: loop up to 30 tries, 6s apart: `curl -s https://anonymousashlee.github.io/facebook-group-poster/group-utils.js | grep -q shouldShowFbWelcome && echo LIVE`
Expected: `LIVE` printed (Pages rebuild takes roughly a minute)

- [ ] **Step 3: Verify deployed assets and open the site**

Run: homepage HTTP 200 + title grep as before, plus `curl -sf https://anonymousashlee.github.io/facebook-group-poster/ | grep -c "Login with Facebook"` → at least 1. Then `open https://anonymousashlee.github.io/facebook-group-poster/`.

- [ ] **Step 4: Commit (only if Step 3 found a defect)**

```bash
git add -A
git commit -m "fix: deployed welcome login corrections"
git push origin feature/facebook-group-poster
```

---

## Self-Review

- **Spec coverage:** welcome visibility rule (Task 1), panel markup/copy/buttons (Task 2), no-App-ID routing to setup (Task 2), saved-App-ID login via shared flow (Task 2), dismiss-on-login-success (Task 2), Continue persistence + failure behaviour (Tasks 2–3), boot render without resurrecting after disconnect (Task 2), docs (Task 3), deployment (Task 4). Non-goals respected by construction (no wall, no new auth, no storage-key changes beyond the named field).
- **Step scan:** Every step names exact helpers, ids, strings, or counts; the connect refactor is verbatim-move plus three named insertions (dismiss call, welcome handlers, boot render).
- **Type consistency:** `fbWelcomeDismissed`, `shouldShowFbWelcome(state, hasSession)`, `#fb-welcome*` ids, and `startFacebookConnect()` match across tasks.
- **Review Focus:** All five lines pinned — manual path always works (Task 3 b/c), no-App-ID routing (Task 3 c), login-success dismissal incl. 0-groups sync (Task 3 d), connected-session hiding (Task 1 matrix), dismissal persistence (Task 3 b).
- **Proportion:** Four tasks for one panel + one helper; test blocks carry the exact values the spec pins.
