# Facebook Login + Group Sync Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a Connect Facebook card (user's own Meta App ID + Facebook Login) that syncs whatever groups `GET /me/groups` returns into the existing Groups list, honestly reporting when Meta returns none.

**Architecture:** Pure helpers (`normalizeApiGroups`, `mergeSyncedGroups`, `hasGrantedScope`, new state fields) in `group-utils.js` with Node tests; all Facebook SDK/network code isolated in one new section of `app.js` (SDK load/login/status/logout, paginated Graph fetch with bearer token, session-only token storage); Connect card markup in `index.html` Groups tab; no backend or client secret anywhere.

**Tech Stack:** Vanilla JS + Facebook JS SDK v27.0, Graph API v27.0 over `fetch`, localStorage state + sessionStorage token, Node built-in test runner, GitHub Pages deployment (already live).

**Spec:** `docs/superpowers/specs/2026-12-28-facebook-login-sync-design.md`

## Global Constraints

- No direct posting to groups in this change (separate future design; `publish_to_groups` no longer exists for new apps).
- No server, no client secret, no long-lived token storage: access token lives in `sessionStorage` only for the browser session; the SDK may use its own Facebook cookie for login status.
- No creating/configuring the user's Meta app for them (requires logging into developers.facebook.com as the user).
- No scraping of facebook.com, no bookmarklet/page-import in this change (proposed earlier, not chosen by the user now).
- No Facebook password is ever handled by this app — login happens only in Facebook's own dialog/SDK.
- Existing manual add/groups/queue behaviour, storage keys (`fgp-state-v1`, `fgp-media-v1`), and no-backend static deployment remain unchanged.
- Absence from a sync response is never authoritative: sync never disables, deletes, or reorders existing groups and never touches queue records.

## Review Focus

- Login denied or incomplete (`not_authorized`/`unknown`, groups scope not granted): expect a clear not-connected state and no sync attempt against a missing token. Pinned in Task 3 harness.
- `/me/groups` returns 0 groups (Meta app-created-only restriction): expect the exact honest message, last-synced still recorded, and every existing manual group left enabled/untouched. Pinned in Task 1 (merge) and Task 3 (empty-response harness check).
- Token expires mid-pagination (Graph error 190): expect the session cleared, a reconnect prompt, and no half-merged state (fetch completes fully before any merge/save). Pinned in Task 3 harness.
- SDK script blocked (adblock/network) or App ID invalid/missing: expect a readable message, and the app must boot and manual add must keep working with no App ID set (SDK is never loaded without one). Pinned in Task 3 harness (no-App-ID boot) and Task 2 load-failure handling.
- Sync while a round is in progress: existing enabled flags, order, uids and queue records are preserved; only names/urls refresh and genuinely new groups append. Pinned in Task 1 merge tests.

## File Structure

- `group-utils.js` — add `normalizeApiGroups`, `mergeSyncedGroups`, `hasGrantedScope`; extend `normalizeState` with `fbAppId`, `fbAutoSync`, `fbLastSyncAt`.
- `app.js` — new Facebook section: SDK loader, login/logout/status, session-token storage, paginated `/me/groups` fetch + error mapping, sync orchestration, Connect-card rendering/handlers, boot-time silent status check.
- `index.html` — Connect Facebook card at top of Groups panel with ids in Task 2.
- `styles.css` — status/result text styles for the card (reuse existing tokens).
- `README.md` — Connect Facebook setup section (Meta app steps, redirect URIs, honest limitation) + manual checklist additions.
- `tests/group-utils.test.mjs` — new pure-helper and state-field tests.

Shared shapes added:

- State (`fgp-state-v1`): existing fields plus `fbAppId:string`, `fbAutoSync:boolean` (default `true`), `fbLastSyncAt:string` (ISO or `''`).
- Session (`sessionStorage` key `fgp-fb-session-v1`): `{ accessToken:string, userID:string, grantedScopes:string, name:string, expiresAt:number }`.
- `ApiGroup = { fbId:string, name:string }` (from Graph `{id, name}`).

---

### Task 1: Pure sync helpers and state fields

**Files:**
- Modify: `group-utils.js`, `tests/group-utils.test.mjs`

**Interfaces:**
- Produces: `GroupUtils.normalizeApiGroups(list) -> ApiGroup[]` (accepts Graph `{id,name}` entries; coerces numeric ids; name defaults to fbId; invalid entries dropped; dedupe by fbId, first wins; non-array -> `[]`)
- Produces: `GroupUtils.mergeSyncedGroups(existing:Group[], fetched:ApiGroup[], makeUid:Function) -> {groups:Group[], returned:number, added:number, updated:number}` (matched by fbId: refresh name/url, preserve uid/enabled/order; unmatched existing untouched; new appended `enabled:true`; `updated` counts matched groups whose name changed; `returned` counts valid deduped fetched)
- Produces: `GroupUtils.hasGrantedScope(grantedScopes:string|string[]|null, scope:string) -> boolean`
- Produces: `normalizeState` with `fbAppId` (trimmed string or `''`), `fbAutoSync` (boolean or default `true`, stored `false` preserved), `fbLastSyncAt` (string or `''`)

- [ ] **Step 1: Write the failing tests**

Update the existing defaults deep-equal test in `tests/group-utils.test.mjs` to include `fbAppId:'', fbAutoSync:true, fbLastSyncAt:''`, and add:

```js
test('normalizeState preserves fb fields and defaults bad ones', () => {
  const s = U.normalizeState({ fbAppId: ' 12345 ', fbAutoSync: false, fbLastSyncAt: '2026-12-29T00:00:00Z' });
  assert.equal(s.fbAppId, '12345'); assert.equal(s.fbAutoSync, false); assert.equal(s.fbLastSyncAt, '2026-12-29T00:00:00Z');
  const d = U.normalizeState({ fbAppId: 123, fbAutoSync: 'yes', fbLastSyncAt: 9 });
  assert.equal(d.fbAppId, ''); assert.equal(d.fbAutoSync, true); assert.equal(d.fbLastSyncAt, '');
});
test('normalizeApiGroups maps, coerces and dedupes Graph entries', () => {
  assert.deepEqual(
    U.normalizeApiGroups([{ id: '111', name: ' Cars ' }, { id: '222' }, { id: '111', name: 'Dup' }, { name: 'noid' }, 'junk', { id: 333, name: 'Num' }]),
    [{ fbId: '111', name: 'Cars' }, { fbId: '222', name: '222' }, { fbId: '333', name: 'Num' }]);
  assert.deepEqual(U.normalizeApiGroups(null), []);
});
test('mergeSyncedGroups adds new, refreshes matched, leaves absent untouched', () => {
  let n = 0; const makeUid = () => 'new' + (++n);
  const existing = [
    { uid: 'u1', name: 'Old Name', fbId: '111', url: 'https://www.facebook.com/groups/111/', enabled: false },
    { uid: 'u2', name: 'Keep', fbId: '999', url: 'https://www.facebook.com/groups/999/', enabled: true },
  ];
  const r = U.mergeSyncedGroups(existing, [{ fbId: '111', name: 'Cars' }, { fbId: '222', name: 'Bikes' }], makeUid);
  assert.equal(r.returned, 2); assert.equal(r.added, 1); assert.equal(r.updated, 1);
  assert.equal(r.groups.length, 3);
  assert.deepEqual(r.groups[0], { uid: 'u1', name: 'Cars', fbId: '111', url: 'https://www.facebook.com/groups/111/', enabled: false });
  assert.deepEqual(r.groups[1], existing[1]);
  assert.deepEqual(r.groups[2], { uid: 'new1', name: 'Bikes', fbId: '222', url: 'https://www.facebook.com/groups/222/', enabled: true });
});
test('mergeSyncedGroups with empty fetch changes nothing', () => {
  const existing = [{ uid: 'u1', name: 'Keep', fbId: '9', url: 'https://www.facebook.com/groups/9/', enabled: true }];
  const r = U.mergeSyncedGroups(existing, [], U.createUid);
  assert.deepEqual(r, { groups: existing, returned: 0, added: 0, updated: 0 });
});
test('hasGrantedScope handles string, array and null', () => {
  assert.equal(U.hasGrantedScope('public_profile,email', 'groups_access_member_info'), false);
  assert.equal(U.hasGrantedScope('public_profile, groups_access_member_info', 'groups_access_member_info'), true);
  assert.equal(U.hasGrantedScope(['email'], 'email'), true);
  assert.equal(U.hasGrantedScope(null, 'email'), false);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/group-utils.test.mjs`
Expected: FAIL (new helpers missing; defaults deep-equal mismatch)

- [ ] **Step 3: Implement in `group-utils.js`**

Add the three helpers, extend `normalizeState` with the three fields (exact defaults above), export all three. `mergeSyncedGroups` defensively dedupes/filters `fetched` the same way `normalizeApiGroups` does and falls back to `createUid` when `makeUid` is not a function.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/group-utils.test.mjs`
Expected: PASS (all tests, including the 18 from the previous feature)

- [ ] **Step 5: Commit**

```bash
git add group-utils.js tests/group-utils.test.mjs docs/superpowers/specs/2026-12-28-facebook-login-sync-design.md docs/superpowers/plans/2026-12-29-facebook-login-sync.md
git commit -m "feat: pure facebook group sync helpers and state fields"
```

### Task 2: Connect card UI and Facebook SDK sync wiring

**Files:**
- Modify: `index.html` (Connect card at top of Groups panel), `styles.css`, `app.js` (new Facebook section)
- Test: `tests/group-utils.test.mjs` (regression only; DOM behaviour verified in Task 3)

**Interfaces:**
- Consumes: Task 1 helpers, `state.fbAppId/fbAutoSync/fbLastSyncAt`, `saveState` (boolean), `showToast`, `renderGroups`, `renderQueue`, `switchTab`
- Produces DOM ids: `#fb-app-id`, `#fb-save-app-id`, `#fb-connect-btn`, `#fb-disconnect-btn` (hidden until connected), `#fb-status`, `#fb-sync-btn` (disabled until connected), `#fb-autosync`, `#fb-last-sync`, `#fb-sync-result`, `#fb-setup-help`
- Produces in `app.js`: `loadFacebookSdk() -> Promise<void>` (uses existing `window.FB` if present — the Task 3 test seam — else injects `https://connect.facebook.net/en_US/sdk.js`, `FB.init({appId, cookie:true, xfbml:false, version:'v27.0'})`, 10s timeout), `fbLogin()`, `fbLogout()`, `fbGetLoginStatus()`, `fetchAllFbGroups(accessToken) -> Promise<rawEntry[]>` (Bearer header, follows `paging.next`, max 10 pages, errors carry `.fbCode`/`.fbMessage`), `syncFacebookGroups({auto}) -> Promise<void>`, `renderFbStatus()`

- [ ] **Step 1: Write the failing test**

Extend `tests/group-utils.test.mjs` with one pinning test for the copy the UI must use is not unit-testable in Node; instead pin the state contract Task 2 relies on: `normalizeState({})` yields `fbAutoSync === true` and `fbLastSyncAt === ''` (already covered in Task 1 — this step is the regression pin: add an explicit assertion test so a future defaults change fails here first). Run: `node --test tests/group-utils.test.mjs` → PASS expected before UI work (documented deviation: DOM wiring is verified by the Task 3 harness, as in the previous feature).

- [ ] **Step 2: Implement the Connect card in `index.html` + `styles.css`**

Card order: heading "Connect Facebook", status line `#fb-status` ("Not connected"), App ID input + Save button, Connect / Disconnect buttons, Sync now button + auto-sync checkbox + `#fb-last-sync`, `#fb-sync-result` (aria-live polite), and a `<details id="fb-setup-help">` listing: create app at developers.facebook.com → add Facebook Login → Valid OAuth Redirect URIs exactly `https://anonymousashlee.github.io/facebook-group-poster/` and `http://localhost:8000/` → paste App ID here. Styles reuse existing tokens; status/result use `.hint`-like muted text.

- [ ] **Step 3: Implement the Facebook section in `app.js`**

Session helpers read/write `sessionStorage['fgp-fb-session-v1']` in try/catch (storage may be blocked; in-memory `fbSession` variable mirrors it). Connect handler: read+trim `#fb-app-id` into `state.fbAppId` and `saveState()`; empty App ID → toast `Paste your Facebook App ID first — see the setup steps below.` and focus the input, no SDK load. Then `loadFacebookSdk()` (failure → toast `Could not load Facebook login (script blocked or network down). Manual group adding still works.`), `FB.login` with scope exactly `public_profile,email,groups_access_member_info`; on `status==='connected'` store session, fetch `/me` name via Graph fetch, render status, then `syncFacebookGroups({})`; otherwise status stays not-connected (no toast spam beyond `Facebook login was not completed.`). Disconnect: `FB.logout`, clear session + in-memory, render status. Boot: only if `state.fbAppId` is non-empty, silently load SDK + `getLoginStatus`; if connected store session and, when `state.fbAutoSync`, run `syncFacebookGroups({auto:true})` once; any boot failure only updates `#fb-status` text, never toasts. `syncFacebookGroups`: no token → result text `Connect Facebook first, then tap Sync now.`; busy-disable the sync button; fetch all pages; `normalizeApiGroups` + `mergeSyncedGroups(state.groups, fetched, U.createUid)`; set `state.fbLastSyncAt` now; `var savedSync = saveState()`; `renderGroups(); renderQueue(); renderFbStatus();` Result text: returned 0 → exactly `Facebook returned 0 groups. Meta only returns groups created by this app with this API, so your joined groups may not be listed — groups you added manually are untouched.`; otherwise `${returned} groups returned · ${added} new · ${updated} updated` plus, when `hasGrantedScope` says the groups scope was not granted, ` Groups permission was not granted.`; when `savedSync` is false append ` Could not save on this device.` Manual sync toasts the same result text only when `savedSync` is true. Graph error mapping: code 190 → clear session, render status, result `Facebook session expired — tap Connect Facebook again.`; code 10 → `Facebook did not grant the groups permission. You can grant it in Facebook's login dialog, but Meta only returns groups created by this app with this API.`; other → `Facebook sync failed: <message truncated to 180 chars>`. Scope constant: `var FB_GROUP_SCOPE = 'groups_access_member_info';` used by login and the scope check.

- [ ] **Step 4: Run syntax + unit tests**

Run: `node --check app.js && node --test tests/group-utils.test.mjs`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add index.html styles.css app.js tests/group-utils.test.mjs
git commit -m "feat: facebook login connect card and groups sync"
```

### Task 3: Headless verification with a fake Facebook SDK, and README

**Files:**
- Modify: `README.md`
- Scratch only (git-ignored SDD workspace, not committed): extend `interact-verify.mjs`

**Interfaces:**
- Consumes: Task 2 DOM ids and the `window.FB` seam from `loadFacebookSdk`
- Produces: harness checks + README "Connect Facebook (optional)" section and manual checklist additions; any defect found is fixed in the owning file from Tasks 1–2 and the harness re-run

- [ ] **Step 1: Extend the harness (write checks first, run against Task 2 code)**

Add to `interact-verify.mjs` before the existing queue-marking steps: (a) no-App-ID boot — `#fb-status` shows not connected, `#fb-sync-btn` disabled, no page exceptions; (b) type App ID `12345`, click Save, reload, input value persists; (c) define fake `window.FB` (`init` noop, `login` cb with `status:'connected'` + fake authResponse incl. `grantedScopes:'public_profile,email,groups_access_member_info'`, `getLoginStatus` same, `logout` cb `{}`) and stub `window.fetch` for `graph.facebook.com` URLs only (`/me` → `{name:'Test User'}`, `/me/groups` → `{data:[{id:'555000111',name:'Synced Cars'},{id:'555000222',name:'Synced Bikes'}]}` controlled by `window.__fbGroupsMode`, errors for mode `'error190'` → `{error:{code:190,message:'Session expired'}}` with HTTP 400), passing other URLs to the captured original fetch; click Connect; assert status contains `Test User`, groups list contains both synced names, stored groups have those fbIds, `#fb-last-sync` non-empty; (d) set mode `empty`, click Sync now, assert result contains `returned 0 groups` and both synced groups are still listed and still enabled; (e) set mode `error190`, click Sync now, assert result contains `session expired`, status back to not connected, groups unchanged; (f) reconnect via fake login (mode back to data), click Disconnect, assert sessionStorage key `fgp-fb-session-v1` is null and status not connected. Run: `node .superpowers/sdd/2026-12-28-facebook-group-poster/interact-verify.mjs` → all PASS including the 18 previous checks.

- [ ] **Step 2: Run full verification**

Run: `node --test tests/group-utils.test.mjs && node .superpowers/sdd/2026-12-28-facebook-group-poster/cdp-verify.mjs`
Expected: unit PASS; harness PASS; CDP metrics show `scrollWidth == innerWidth` at 390px with no exceptions/offenders.

- [ ] **Step 3: Update README**

Add "Connect Facebook (optional)" section after "How it works": what it does (identity + `/me/groups` sync into the Groups list, auto-sync on load when connected), the honest limitation (Meta only returns groups created by the connecting app; your joined groups may return 0 — manual add and the queue are unaffected), the 4 setup steps from the spec with both exact redirect URIs, where the App ID is stored (this browser only, not a secret; no client secret anywhere; token session-only), and how to disconnect/revoke (Disconnect button + Facebook Settings → Apps and websites). Add manual checklist items: create Meta app + redirect URIs; paste App ID; Connect and grant; Sync now and read the result line (including the 0-groups case); reload with auto-sync on; Disconnect clears the session.

- [ ] **Step 4: Commit**

```bash
git add README.md group-utils.js app.js index.html styles.css
git commit -m "docs: facebook connect setup and verification"
```

### Task 4: Push and verify the live deployment

**Files:**
- Modify: none unless verification finds a defect (fix in owning file, re-run Task 3 checks, amend into a new fix commit)

**Interfaces:**
- Consumes: committed Tasks 1–3 on branch `feature/facebook-group-poster`, remote `origin` (github.com/anonymousashlee/facebook-group-poster), GitHub Pages already enabled on this branch
- Produces: live site serving the new code at `https://anonymousashlee.github.io/facebook-group-poster/`

- [ ] **Step 1: Push the branch**

Run: `git push origin feature/facebook-group-poster`
Expected: push succeeds (Pages redeploys from this branch automatically)

- [ ] **Step 2: Wait for the new bundle to go live (bounded)**

Run: loop up to 30 tries, 6s apart: `curl -s https://anonymousashlee.github.io/facebook-group-poster/app.js | grep -q groups_access_member_info && echo LIVE`
Expected: `LIVE` printed (Pages rebuild takes roughly a minute)

- [ ] **Step 3: Verify deployed assets and open the site**

Run: `curl -sf -o /dev/null -w "%{http_code}\n" https://anonymousashlee.github.io/facebook-group-poster/` → 200; `curl -sf https://anonymousashlee.github.io/facebook-group-poster/ | grep -o "<title>[^<]*</title>"` → Facebook Group Poster. Then `open https://anonymousashlee.github.io/facebook-group-poster/`.

- [ ] **Step 4: Commit (only if Step 3 found a defect)**

```bash
git add -A
git commit -m "fix: deployed facebook sync corrections"
git push origin feature/facebook-group-poster
```

---

## Self-Review

- **Spec coverage:** Connect card + App ID (Task 2), FB.login with the exact scope (Task 2), connected-as identity (Tasks 2–3), paginated `/me/groups` merge with the exact merge rules (Tasks 1–2), auto-sync once per load + Sync now (Task 2), last-synced/counts (Task 2), honest 0-groups/denied/expired/SDK-failure messages (Tasks 2–3), session-only token + no secret (Task 2), setup steps with both redirect URIs (Tasks 2–3 README), manual fallback untouched (all tasks). Non-goals (posting, server, app creation, scraping/bookmarklet) are absent by construction.
- **Step scan:** Every implementation step names exact functions, ids, strings, or error mappings; test steps carry exact assertions. The one documented deviation (Task 2 Step 1 regression pin instead of a RED test for DOM wiring) is stated in the plan and covered by the Task 3 harness, mirroring the previous feature.
- **Type consistency:** `fbAppId/fbAutoSync/fbLastSyncAt`, `ApiGroup`, session key `fgp-fb-session-v1`, scope string `groups_access_member_info`, and helper names (`normalizeApiGroups`, `mergeSyncedGroups`, `hasGrantedScope`, `loadFacebookSdk`, `syncFacebookGroups`, `renderFbStatus`) are identical across tasks.
- **Review Focus:** All five lines are pinned — denied login (Task 3 fake login), 0-groups honesty (Tasks 1+3), token expiry mid-sync (Task 3 error190 mode), SDK/App-ID failure (Task 2 handling + Task 3 no-App-ID boot), sync-during-round preservation (Task 1 merge tests).
- **Proportion:** Four tasks for one card + one SDK section; code bodies appear only in test steps where assertions are the decisions.
