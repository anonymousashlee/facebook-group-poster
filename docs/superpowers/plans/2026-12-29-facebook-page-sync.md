# Facebook Page Sync Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a one-tap import from the user's logged-in Facebook "Your groups" page (bookmarklet `postMessage` + clipboard/paste fallbacks) that merges every joined group into the existing Groups list.

**Architecture:** Pure parsers/merge (`mergeImportedGroups`, `extractGroupsFromJson`, `extractGroupsFromText`, `isReservedGroupId`, `Group.notInLastSync`, `state.pageLastSyncAt`) in `group-utils.js` with Node tests; bookmarklet generation, nonce-gated message listener, paste capture, and import orchestration in one new section of `app.js`; import card markup in the Groups tab of `index.html`; login/API sync from the previous feature is unchanged.

**Tech Stack:** Vanilla JS, bookmarklet (`javascript:` URL) running only in the user's own facebook.com tab, `postMessage` + Clipboard/paste events, localStorage/IndexedDB as before, Node built-in tests, committed headless-Chrome harness in `tests/browser/`, GitHub Pages deployment.

**Spec:** `docs/superpowers/specs/2026-12-29-facebook-page-sync-design.md`

## Global Constraints

- No logging into Facebook on the user's behalf, no credential capture, no server-side scraping (account-risk automation).
- No background/polling sync claim; no direct posting change.
- No guarantee the bookmarklet survives Facebook page redesigns — selectors are limited to stable `/groups/<id>` hrefs, and failure must degrade to paste-import/manual add with a readable message.
- Group data never leaves the user's browser except the user's own postMessage/clipboard action between their two tabs.
- Message imports are accepted only with a facebook.com origin, validated shape, and the pending nonce issued by the app's Open button (30-minute expiry, one-time use).
- Absent-from-import groups are kept (unticked + `notInLastSync`), never deleted; queue records and group order are never touched by any import.
- Existing manual add, login sync, queue, storage keys, and static deployment remain unchanged.

## Review Focus

- Spoofed or stale `postMessage` imports (wrong origin, wrong/expired nonce, malformed payload): expect complete ignore — no merge, no toast spam. Pinned in Task 3 harness.
- Incomplete collection (virtualized Your Groups list not fully scrolled, layout change): expect the found count reported honestly, absent groups only unticked/badged (records intact), and a zero-found import changing nothing. Pinned in Tasks 1 and 3.
- Pasted HTML/text containing reserved routes (`/groups/joins`, `/groups/feed`, …) or non-Facebook group links: expect only real facebook.com group entries imported. Pinned in Tasks 1 and 3.
- Bookmarklet clipboard fallback when there is no opener app tab (app closed, or Facebook opened directly): expect the JSON payload pasted into the import box to merge identically. Pinned in Tasks 1 and 3.
- Import during an active round: found groups keep uid/enabled/order with refreshed names; absent groups keep their queue records even while unticked. Pinned in Tasks 1 and 3.

## File Structure

- `group-utils.js` — `mergeImportedGroups`, `extractGroupsFromJson`, `extractGroupsFromText`, `isReservedGroupId`; `Group.notInLastSync` in `normalizeState`/`mergeSyncedGroups`; state `pageLastSyncAt`.
- `app.js` — page-sync section: bookmarklet code generation + copy, Open Your Groups (nonce + `window.open`), validated message listener, paste capture (HTML/text) on the import box, `importPageGroups`, `renderPageSyncStatus`, groups-list badge + checkbox clearing `notInLastSync`.
- `index.html` — import card under the Connect card in the Groups panel (ids in Task 2).
- `styles.css` — import card + paste box styles reusing existing tokens.
- `tests/browser/interact-verify.mjs` — extend with fake-message/paste/bookmarklet-copy checks (committed harness from the previous feature).
- `README.md` — page-sync setup/usage section + manual checklist additions.

Shared shapes added:

- `Group` gains `notInLastSync:boolean` (default `false` everywhere it is constructed/preserved).
- State gains `pageLastSyncAt:string` (ISO or `''`, default `''`).
- Session key `fgp-page-sync-nonce`: `{ nonce:string, expiresAt:number }` in `sessionStorage`, 30-minute expiry, cleared after a successful message import.
- Import payload: `{ type:'fgp-groups-import', version:1, nonce:string, groups:[{fbId:string, name:string, url?:string}] }`.

---

### Task 1: Pure page-import parsers, merge, and state fields

**Files:**
- Modify: `group-utils.js`, `tests/group-utils.test.mjs`

**Interfaces:**
- Produces: `GroupUtils.isReservedGroupId(fbId:string) -> boolean` (true for `joins`, `feed`, `search`, `discover`, `create`)
- Produces: `GroupUtils.mergeImportedGroups(existing:Group[], imported:ApiGroup[], makeUid:Function) -> {groups:Group[], found:number, added:number, updated:number, missing:number}` (dedupe/filter imported like `normalizeApiGroups` plus reserved filtering; matched: refresh name/url, `notInLastSync:false`, preserve uid/enabled/order, `updated` counts name changes; new: appended `enabled:true, notInLastSync:false`; absent existing: `enabled:false, notInLastSync:true`, all else preserved; `found` = valid deduped imported count, `missing` = absent existing count)
- Produces: `GroupUtils.extractGroupsFromJson(text:string) -> ApiGroup[] | null` (bookmarklet payload object with `groups` array, or a bare array; entries accept `fbId` or `id`, numeric coercion, name defaults to fbId, reserved dropped, deduped; invalid JSON or wrong shape -> `null`; valid shape with no valid entries -> `[]`)
- Produces: `GroupUtils.extractGroupsFromText(text:string) -> ApiGroup[]` (facebook.com `/groups/<segment>` URLs only — optional scheme, any `*.facebook.com` host — segment decoded, reserved dropped, deduped, name = fbId; non-string -> `[]`)
- Produces: `normalizeState` with `pageLastSyncAt` (string or `''`) and per-group `notInLastSync` (true only when stored `=== true`); `mergeSyncedGroups` outputs now include `notInLastSync:false` on matched/new groups (existing tests updated accordingly)

- [ ] **Step 1: Write the failing tests**

Update the defaults deep-equal expectation to add `pageLastSyncAt:''`, update the two `mergeSyncedGroups` expected group objects to include `notInLastSync:false`, and add:

```js
test('normalizeState preserves notInLastSync and pageLastSyncAt', () => {
  const s = U.normalizeState({ pageLastSyncAt: '2026-12-29T01:00:00Z', groups: [{ uid: 'g1', fbId: '111', notInLastSync: true }, { uid: 'g2', fbId: '222' }] });
  assert.equal(s.pageLastSyncAt, '2026-12-29T01:00:00Z');
  assert.equal(s.groups[0].notInLastSync, true);
  assert.equal(s.groups[1].notInLastSync, false);
  assert.equal(U.normalizeState({ pageLastSyncAt: 5 }).pageLastSyncAt, '');
});
test('isReservedGroupId flags FB utility routes only', () => {
  assert.equal(U.isReservedGroupId('joins'), true);
  assert.equal(U.isReservedGroupId('feed'), true);
  assert.equal(U.isReservedGroupId('123456'), false);
  assert.equal(U.isReservedGroupId('my-group-slug'), false);
});
test('mergeImportedGroups merges found, adds new, unticks absent', () => {
  let n = 0; const makeUid = () => 'new' + (++n);
  const existing = [
    { uid: 'u1', name: 'Old', fbId: '111', url: 'https://www.facebook.com/groups/111/', enabled: true, notInLastSync: true },
    { uid: 'u2', name: 'Gone', fbId: '999', url: 'https://www.facebook.com/groups/999/', enabled: true, notInLastSync: false },
  ];
  const r = U.mergeImportedGroups(existing, [{ fbId: '111', name: 'Cars' }, { fbId: '222', name: 'Bikes' }, { fbId: 'joins', name: 'Joins' }], makeUid);
  assert.equal(r.found, 2); assert.equal(r.added, 1); assert.equal(r.updated, 1); assert.equal(r.missing, 1);
  assert.deepEqual(r.groups[0], { uid: 'u1', name: 'Cars', fbId: '111', url: 'https://www.facebook.com/groups/111/', enabled: true, notInLastSync: false });
  assert.deepEqual(r.groups[1], { uid: 'u2', name: 'Gone', fbId: '999', url: 'https://www.facebook.com/groups/999/', enabled: false, notInLastSync: true });
  assert.deepEqual(r.groups[2], { uid: 'new1', name: 'Bikes', fbId: '222', url: 'https://www.facebook.com/groups/222/', enabled: true, notInLastSync: false });
});
test('extractGroupsFromJson accepts bookmarklet payload and bare arrays', () => {
  const payload = JSON.stringify({ type: 'fgp-groups-import', version: 1, groups: [{ fbId: '111', name: 'Cars' }, { id: 222, name: 'Bikes' }, { fbId: 'joins', name: 'No' }] });
  assert.deepEqual(U.extractGroupsFromJson(payload), [{ fbId: '111', name: 'Cars' }, { fbId: '222', name: 'Bikes' }]);
  assert.deepEqual(U.extractGroupsFromJson('[]'), []);
  assert.equal(U.extractGroupsFromJson('not json'), null);
  assert.equal(U.extractGroupsFromJson('{"x":1}'), null);
});
test('extractGroupsFromText finds facebook group URLs only', () => {
  const text = 'see https://www.facebook.com/groups/111/?ref=x and m.facebook.com/groups/222/members plus https://example.com/groups/333 and facebook.com/groups/joins and again www.facebook.com/groups/111/';
  assert.deepEqual(U.extractGroupsFromText(text), [{ fbId: '111', name: '111' }, { fbId: '222', name: '222' }]);
  assert.deepEqual(U.extractGroupsFromText(null), []);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/group-utils.test.mjs`
Expected: FAIL (new helpers missing; defaults/mergeSynced expectations mismatch)

- [ ] **Step 3: Implement in `group-utils.js`**

Add `isReservedGroupId` with the exact reserved set above; factor the shared dedupe/validation used by `mergeSyncedGroups`, `normalizeApiGroups`, and `mergeImportedGroups` into one internal helper (behaviour of the existing two must not change — their tests pin it); implement the two extractors; extend `normalizeState` (group field + `pageLastSyncAt`) and both merge outputs (`notInLastSync:false` on matched/new). Export all new helpers.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/group-utils.test.mjs`
Expected: PASS (all tests including the previous feature's 25, with updated expectations)

- [ ] **Step 5: Commit**

```bash
git add group-utils.js tests/group-utils.test.mjs docs/superpowers/specs/2026-12-29-facebook-page-sync-design.md docs/superpowers/plans/2026-12-29-facebook-page-sync.md
git commit -m "feat: pure facebook page import parsers and merge"
```

### Task 2: Page-sync card, bookmarklet, message listener, and paste import

**Files:**
- Modify: `index.html` (import card under Connect card), `styles.css`, `app.js` (new page-sync section; badge/checkbox tweaks in Groups rendering; `notInLastSync:false` in manual add)
- Test: `tests/group-utils.test.mjs` (regression only; DOM/message behaviour verified in Task 3)

**Interfaces:**
- Consumes: Task 1 helpers, `parseGroupRef`, `saveState` (boolean), `showToast`, `renderGroups`, `renderQueue`, `switchTab`, `fallbackTextareaCopy`, `formatRecordTime`
- Produces DOM ids: `#page-open-fb-btn`, `#page-copy-bookmarklet-btn`, `#page-sync-help`, `#page-paste-box` (contenteditable), `#page-import-btn`, `#page-import-result`, `#page-last-sync`
- Produces in `app.js`: `bookmarkletCode() -> string` (`javascript:` + encoded standalone collector: scoped anchor collection over `a[href*="/groups/"]`, reserved-route skip, `fbId` decode, name from anchor text/aria-label/parent first line, stepwise `scrollBy` every 450ms until 3 stable rounds or 40 rounds, then `postMessage` to opener with fragment nonce when present else clipboard JSON copy, `alert` feedback with found count), `importPageGroups(imported:ApiGroup[]) -> void`, `renderPageSyncStatus()`, validated `message` listener (origins `https://www.facebook.com`, `https://m.facebook.com`, `https://web.facebook.com`; payload shape + pending unexpired nonce; clears nonce on success)

- [ ] **Step 1: Write the failing test**

Regression pin only (DOM wiring is harness-verified in Task 3, as before): extend `tests/group-utils.test.mjs` with `normalizeState({}).pageLastSyncAt === ''` explicit assertion if not already covered by the Task 1 defaults test, then run `node --test tests/group-utils.test.mjs` → PASS expected before UI work.

- [ ] **Step 2: Implement the import card in `index.html` + `styles.css`**

Card contents in order: heading "Import all my groups from Facebook page", `#page-last-sync` ("Last imported: never"), Open Your Groups button, Copy bookmarklet code button, `<details id="page-sync-help">` with desktop-Chrome steps (copy code → bookmark any page → edit bookmark URL → paste code) and iPhone Safari steps (copy code → new bookmark → paste as the bookmark's URL), paste label + `#page-paste-box` (empty-state placeholder via CSS `:empty:before`), Import button, `#page-import-result` (`aria-live="polite"`). Reuse `.fb-card`-like styling via a shared class or new `.page-sync-card` rules; paste box min-height ~90px, bordered, white background.

- [ ] **Step 3: Implement Groups-list badge and manual-add field**

In `renderGroups`: meta text appends ` · Not in last import` when `g.notInLastSync`; checkbox change sets `g.notInLastSync = false` when re-ticked (before save/render). In `addGroupFromInputs`: set `notInLastSync:false` on the new group literal.

- [ ] **Step 4: Implement the page-sync section in `app.js`**

Nonce helpers: `savePendingNonce()` writes `{nonce:U.createUid(), expiresAt:Date.now()+30*60000}` to `sessionStorage['fgp-page-sync-nonce']` (try/catch, in-memory mirror var); `loadPendingNonce()` validates shape/expiry (expired → clear, null); `clearPendingNonce()`. Open button: save nonce, `window.open('https://www.facebook.com/groups/joins/#fgp-sync=' + nonce, '_blank')`, result text `Opened Your Groups — tap the sync bookmarklet there, then come back to this tab.` Copy button: `navigator.clipboard.writeText(bookmarkletCode())` catch → `fallbackTextareaCopy(...)`; success toast `Bookmarklet code copied — create a bookmark and paste it as the bookmark URL (see steps).`, failure toast `Could not copy the bookmarklet code automatically — your browser blocked it. Manual adding still works.` Message listener: ignore unless origin in the set above, `data.type==='fgp-groups-import'`, `data.version===1`, `Array.isArray(data.groups)`, pending nonce exists and `data.nonce===pending.nonce`; then map validated entries through `U.mergeImportedGroups` input shaping (accept `fbId` or `id`), clear pending nonce, call `importPageGroups`. Paste capture: on `#page-paste-box` `paste` event store `lastPastedHtml = clipboardData.getData('text/html')` and `lastPastedText = clipboardData.getData('text/plain')` (do not preventDefault). Import button: `fromJson = U.extractGroupsFromJson(lastPastedText || box text)`; if null and `lastPastedHtml`, parse anchors with `DOMParser` (`a[href]`, `parseGroupRef` on the raw href attribute, `isReservedGroupId` skip, name = collapsed anchor text or fbId, dedupe); if still empty, `U.extractGroupsFromText(lastPastedText || box text)`; empty overall → result `No group links found in that paste. Run the bookmarklet on Your Groups, or paste the copied JSON/links here.` and change nothing. `importPageGroups`: merge, set `state.pageLastSyncAt`, `saveState()` gated toast/result exactly as `${found} groups found on Facebook page · ${added} new · ${missing} not in this import.` (+ ` Could not save on this device.` when save fails; toast only when saved), then `renderGroups(); renderQueue(); renderPageSyncStatus();`. Boot: `renderPageSyncStatus()` renders `Last imported: <formatted>` or `Last imported: never` from `state.pageLastSyncAt`.

- [ ] **Step 5: Run syntax + unit tests**

Run: `node --check app.js && node --test tests/group-utils.test.mjs`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add index.html styles.css app.js tests/group-utils.test.mjs
git commit -m "feat: import all groups from facebook your-groups page"
```

### Task 3: Headless page-sync verification and README

**Files:**
- Modify: `README.md`
- Modify (committed harness): `tests/browser/interact-verify.mjs`

**Interfaces:**
- Consumes: Task 2 DOM ids, pending-nonce storage key, `mergeImportedGroups` semantics
- Produces: harness checks for bookmarklet copy, nonce-gated message import (wrong nonce ignored, correct nonce merged, records preserved), paste HTML/JSON imports, empty-paste no-op; README page-sync section + manual checklist; defects fixed in owning Task 1–2 files and re-run

- [ ] **Step 1: Extend the harness (checks first, then run)**

Append checks before the final exceptions check: goto Groups tab; stub `navigator.clipboard` capture and assert Copy bookmarklet stores a string starting `javascript:` whose decoded form contains `fgp-groups-import`; stub `window.open` capture, click Open Your Groups, assert URL starts `https://www.facebook.com/groups/joins/#fgp-sync=` and a pending nonce exists in sessionStorage; dispatch a `MessageEvent` with `origin:'https://www.facebook.com'` and a wrong nonce carrying a group — assert that fbId is absent from stored groups; mark the current queue group Posted (via existing Queue flow) so a record exists; dispatch the correct-nonce message with groups `[{fbId:'777000111',name:'Page Imported Cars'},{fbId:'123456789',name:'Test Deals'}]` — assert 777000111 stored, pending nonce cleared, result contains `groups found on Facebook page`, an absent pre-existing group is stored `enabled:false, notInLastSync:true`, and the Posted record for the current group still exists in stored records; dispatch a paste event on `#page-paste-box` with `text/html` containing `<a href="https://www.facebook.com/groups/888000222/">Pasted Bikes</a><a href="/groups/joins/">Joins</a>`, click Import — assert 888000222 stored and no group with fbId `joins` exists; dispatch a text-only paste carrying bookmarklet JSON for fbId `999000333`, import — assert stored; dispatch an empty paste, import — assert stored group count unchanged. Run: `node tests/browser/interact-verify.mjs` → all PASS including previous checks.

- [ ] **Step 2: Run full verification**

Run: `node --test tests/group-utils.test.mjs && node tests/browser/interact-verify.mjs && node tests/browser/cdp-verify.mjs`
Expected: unit PASS; harness PASS; CDP `scrollWidth == innerWidth` at 390px, no exceptions/offenders.

- [ ] **Step 3: Update README**

Add "Import all my groups from the Facebook page" section: why (API cannot list joined groups), desktop steps (install bookmarklet once → open Your Groups via the app button or facebook.com/groups/joins → tap bookmarklet → wait for its confirmation → return to the app tab), iPhone Safari steps (copy code → new bookmark → paste as URL → open mobile Your Groups → tap bookmarklet), paste fallback description, merge behaviour (found ticked/kept, missing unticked + badged “Not in last import”, never deleted, records preserved), and honest limits (one tap per sync; Facebook layout changes may need an update; test on desktop Chrome first). Add manual checklist items: run the bookmarklet on the real Your Groups page and confirm the count matches the visible list; re-run after joining a test group; try the iPhone Safari path; confirm a left group shows “Not in last import”.

- [ ] **Step 4: Commit**

```bash
git add README.md group-utils.js app.js index.html styles.css tests/browser/interact-verify.mjs
git commit -m "docs: facebook page sync setup and verification"
```

### Task 4: Push and verify the live deployment

**Files:**
- Modify: none unless verification finds a defect (fix in owning file, re-run Task 3 checks, new fix commit + push)

**Interfaces:**
- Consumes: committed Tasks 1–3 on `feature/facebook-group-poster`; GitHub Pages already enabled on this branch
- Produces: live site serving page-sync at `https://anonymousashlee.github.io/facebook-group-poster/`

- [ ] **Step 1: Push the branch**

Run: `git push origin feature/facebook-group-poster`
Expected: push succeeds (Pages redeploys from this branch automatically)

- [ ] **Step 2: Wait for the new bundle to go live (bounded)**

Run: loop up to 30 tries, 6s apart: `curl -s https://anonymousashlee.github.io/facebook-group-poster/group-utils.js | grep -q mergeImportedGroups && echo LIVE`
Expected: `LIVE` printed (Pages rebuild takes roughly a minute)

- [ ] **Step 3: Verify deployed assets and open the site**

Run: homepage HTTP 200 + title grep as before, plus `curl -sf https://anonymousashlee.github.io/facebook-group-poster/ | grep -c "Import all my groups"` → at least 1. Then `open https://anonymousashlee.github.io/facebook-group-poster/`.

- [ ] **Step 4: Commit (only if Step 3 found a defect)**

```bash
git add -A
git commit -m "fix: deployed page sync corrections"
git push origin feature/facebook-group-poster
```

---

## Self-Review

- **Spec coverage:** bookmarklet collect/scroll/send (Task 2), nonce-gated listener + clipboard fallback (Tasks 2–3), paste JSON/HTML/text imports (Tasks 1–2), page-merge rules incl. `notInLastSync` badge (Tasks 1–2), last-import time/counts (Task 2), degrade-to-manual on failure (Task 2 messages), setup docs both platforms (Tasks 2–3), honest manual-verification limits (Task 3 README). Login sync, posting behaviour, and storage architecture untouched.
- **Step scan:** Every step names exact helpers, ids, strings, or counts; the bookmarklet algorithm is fully determined (selectors, scroll cadence, stop conditions, payload shape, fallbacks) without transcribing its body.
- **Type consistency:** `mergeImportedGroups` stats `{groups, found, added, updated, missing}`, `notInLastSync`, `pageLastSyncAt`, payload `{type:'fgp-groups-import', version:1, nonce, groups}`, session key `fgp-page-sync-nonce`, and all `#page-*` ids match across tasks.
- **Review Focus:** All five lines pinned — spoofed messages (Task 3 wrong-nonce), incomplete collection (Task 1 absent-handling + Task 3 count/record assertions), reserved/non-FB paste links (Tasks 1+3), clipboard-fallback JSON (Tasks 1+3), mid-round import preservation (Tasks 1+3).
- **Proportion:** Four tasks for one card + one app section + pure helpers; test code blocks carry the exact values the spec pins.
