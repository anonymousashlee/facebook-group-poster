# Facebook Group Poster Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a mobile-first static web app where the user composes a text/photo/video post once, keeps a list of their Facebook groups, and steps through them one by one (copy + open group, mark Posted/Pending/Skipped) with on-device persistence.

**Architecture:** Plain static files, no backend and no build step: `index.html` shell, `styles.css` mobile-first styling, `group-utils.js` pure helpers shared by browser and Node tests, and `app.js` for state (localStorage), media blobs (IndexedDB), rendering, clipboard, and queue logic.

**Tech Stack:** HTML/CSS/vanilla JS (ES2020), PWA manifest + PNG icons, Node built-in test runner (`node --test`) for pure helpers, any static host for deployment.

**Spec:** `docs/superpowers/specs/2026-12-28-facebook-group-poster-design.md`

## Global Constraints

- User is a *member*, not admin, of the target groups; Graph API posting is not used.
- No silent/automated posting to Facebook, no Facebook login or password handling, no scraping.
- Static deployment: no backend, no account, no build step required to deploy.
- Media picked in-app is an ordered visual reference; the user re-selects the same media in Facebook's picker (browser apps cannot inject media into Facebook, and video clipboard paste is unreliable).
- Up to 10 media items per post; note in UI that Facebook allows 1 video per post.
- All data stays on-device: localStorage for state, IndexedDB for media blobs.
- Default suggested delay between groups: 30 seconds (selectable 0/30/60/120, a hint with countdown, not a hard lock).
- No seed/sample groups preloaded.

## Review Focus

- Async clipboard copy then `window.open` on iOS Safari may be popup-blocked: expect text still copied (or textarea fallback used) and a visible tappable "Open Group" link; queue must not auto-advance on open/copy, only on a status tap. Pinned in Task 5.
- Clipboard permission denied / non-secure origin: expect textarea fallback plus a "copy it yourself" message, never a silent failure. Pinned in Task 5.
- Messy group input (full URL with query string, `groups/<slug>`, bare numeric id, trailing slash, garbage): expect the correct id extracted or a clear validation error — never open a wrong group silently. Pinned in Task 1.
- Reload mid-queue with saved media: expect text, groups, statuses, and thumbnails restored; a missing blob shows a placeholder, not a crash. Pinned in Tasks 2 and 4.
- Multiple/large videos and IndexedDB quota errors: expect a one-video-per-post warning, file errors surfaced to the user, and the text draft never lost. Pinned in Task 4.

## File Structure

- `index.html` — app shell: header, three tab panels (Compose/Groups/Queue), toast; loads `group-utils.js` then `app.js`; PWA meta tags.
- `styles.css` — mobile-first layout, tab bar, cards, thumbnails, progress bar, safe-area padding.
- `group-utils.js` — pure helpers on `window.GroupUtils` (and `module.exports` for Node): `parseGroupRef`, `buildGroupUrl`, `composePostText`, `mediaKind`, `firstPendingGroup`, `progressSummary`, `createUid`.
- `app.js` — state load/save, IndexedDB media store, all rendering and event handlers, clipboard + open-group flow, queue status handling, delay countdown.
- `manifest.webmanifest`, `icons/icon-180.png`, `icons/icon-192.png`, `icons/icon-512.png` — installability on iOS/Android home screens.
- `tests/group-utils.test.mjs` — Node tests for the pure helpers.
- `README.md` — what it is, local run, deploy steps (Netlify/Vercel/GitHub Pages), usage flow.

Shared shapes (all tasks use these exact names):

- `Group = { uid:string, name:string, fbId:string, url:string, enabled:boolean }`
- `Record = { status:'posted'|'pending'|'skipped', at:string }` keyed by group `uid` in `state.records`
- `MediaRef = { uid:string, name:string, kind:'image'|'video', mime:string, size:number }` in `state.media`
- State persisted under localStorage key `fgp-state-v1`: `{ postText, postLink, groups:Group[], records:{[uid]:Record}, media:MediaRef[], delaySeconds:number }`
- IndexedDB `fgp-media-v1`, object store `media`: `uid -> { blob:Blob, name:string, kind:string }`

---

### Task 1: Static shell, PWA manifest, and pure group/text helpers

**Files:**
- Create: `index.html`, `styles.css`, `manifest.webmanifest`, `icons/icon-180.png`, `icons/icon-192.png`, `icons/icon-512.png`
- Create: `group-utils.js`
- Test: `tests/group-utils.test.mjs`

**Interfaces:**
- Produces: `GroupUtils.parseGroupRef(raw:string) -> {fbId:string} | null` (accepts full facebook.com/groups URL with query, `groups/<slug>/`, bare numeric or slug id; null on garbage/empty)
- Produces: `GroupUtils.buildGroupUrl(fbId:string) -> string` (`https://www.facebook.com/groups/<fbId>/`)
- Produces: `GroupUtils.composePostText(text:string, link:string) -> string` (trimmed text; link appended on its own line only if non-empty and not already present)
- Produces: `GroupUtils.mediaKind(mime:string) -> 'image'|'video'|null`
- Produces: `GroupUtils.createUid() -> string`

- [ ] **Step 1: Write the failing tests**

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const U = require('../group-utils.js');

test('parseGroupRef extracts id from full URL with query', () => {
  assert.deepEqual(U.parseGroupRef('https://www.facebook.com/groups/123456789/?ref=share'), { fbId: '123456789' });
});
test('parseGroupRef extracts slug', () => {
  assert.deepEqual(U.parseGroupRef('facebook.com/groups/desidealsmumbai/permalink/42/'), { fbId: 'desidealsmumbai' });
});
test('parseGroupRef accepts bare id and rejects garbage', () => {
  assert.deepEqual(U.parseGroupRef('98765'), { fbId: '98765' });
  assert.equal(U.parseGroupRef('not a group'), null);
  assert.equal(U.parseGroupRef(''), null);
});
test('composePostText appends link once', () => {
  assert.equal(U.composePostText('Hello', 'https://x.example'), 'Hello\nhttps://x.example');
  assert.equal(U.composePostText('Hello\nhttps://x.example', 'https://x.example'), 'Hello\nhttps://x.example');
  assert.equal(U.composePostText('  Hello ', ''), 'Hello');
  assert.equal(U.composePostText('', 'https://x.example'), 'https://x.example');
  assert.equal(U.composePostText('', ''), '');
});
test('mediaKind classifies by mime', () => {
  assert.equal(U.mediaKind('image/jpeg'), 'image');
  assert.equal(U.mediaKind('video/mp4'), 'video');
  assert.equal(U.mediaKind('application/pdf'), null);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/group-utils.test.mjs`
Expected: FAIL (cannot find `../group-utils.js`)

- [ ] **Step 3: Implement `group-utils.js`, `index.html`, `styles.css`, manifest and icons**

`group-utils.js` exports the five helpers above and attaches to `window.GroupUtils` in browsers and `module.exports` under Node. `index.html` contains header, tab bar (`data-tab="compose|groups|queue"`), three panels (`#panel-compose`, `#panel-groups`, `#panel-queue`) with the control ids listed in Tasks 3–5, and `#toast`. Generate three simple PNG icons (180/192/512) from one drawn source image.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/group-utils.test.mjs`
Expected: PASS (5 tests)

- [ ] **Step 5: Commit**

```bash
git init -q 2>/dev/null || true
git add index.html styles.css group-utils.js manifest.webmanifest icons tests/group-utils.test.mjs docs
git commit -m "feat: static shell, PWA manifest, pure helpers"
```

### Task 2: State persistence and IndexedDB media store

**Files:**
- Create: `app.js` (state + media sections; UI rendering added by later tasks)
- Test: `tests/group-utils.test.mjs` (extended), plus manual reload check in Task 6

**Interfaces:**
- Consumes: `GroupUtils.createUid()`
- Produces: `loadState() -> state`, `saveState(state) -> void` (localStorage `fgp-state-v1`; defaults `{postText:'', postLink:'', groups:[], records:{}, media:[], delaySeconds:30}`)
- Produces: `mediaPut(uid, blob, name, kind) -> Promise<void>`, `mediaGet(uid) -> Promise<Blob|null>`, `mediaDelete(uid) -> Promise<void>`, `mediaClearAll() -> Promise<void>`

- [ ] **Step 1: Write the failing test**

Add to `tests/group-utils.test.mjs`: a test that `progressSummary` and `firstPendingGroup` (Task 5 helpers) are not yet needed here — instead pin the state shape contract by testing `GroupUtils` default-capable helpers only if present. Minimal check: assert `createUid()` returns unique non-empty strings across 100 calls.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/group-utils.test.mjs`
Expected: FAIL if helpers missing; adjust Step 1 to a genuinely failing assertion about the module before implementing.

- [ ] **Step 3: Implement state and media store in `app.js`**

`loadState` parses localStorage with try/catch and deep-merges defaults so a corrupt/old value can never crash startup. IndexedDB helpers wrap `fgp-media-v1`/`media` in promises; all IndexedDB errors are caught and surfaced via `showToast(message)` (defined here, used by later tasks), never thrown into rendering.

- [ ] **Step 4: Run tests and a reload sanity check**

Run: `node --test tests/group-utils.test.mjs` → PASS. Then serve (`python3 -m http.server 8000`), set `fgp-state-v1` in devtools, reload: app must boot with defaults intact on empty/corrupt storage.

- [ ] **Step 5: Commit**

```bash
git add app.js tests/group-utils.test.mjs
git commit -m "feat: localStorage state and IndexedDB media store"
```

### Task 3: Compose tab (text, link, media picker)

**Files:**
- Modify: `index.html` (compose panel controls), `app.js` (render/handlers)

**Interfaces:**
- Consumes: `state.postText/postLink/media`, `mediaPut/mediaDelete`, `GroupUtils.composePostText`, `GroupUtils.mediaKind`, `saveState`
- Produces DOM ids: `#post-text`, `#post-link`, `#media-input` (hidden file input, `accept="image/*,video/*" multiple`), `#media-add-btn`, `#media-list`, `#media-note`

- [ ] **Step 1: Write the failing test**

Extend `tests/group-utils.test.mjs`: `composePostText('Sale today', 'https://shop.example')` equals `'Sale today\nhttps://shop.example'` (already pinned in Task 1 — instead add: media limit constant behaviour via `GroupUtils.mediaKind('') === null` and `mediaKind(undefined) === null` without throwing).

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/group-utils.test.mjs`
Expected: FAIL on the new null-safety assertions until `mediaKind` guards non-strings.

- [ ] **Step 3: Implement Compose tab**

Text/link inputs update state on `input` (debounced save is fine). The link field is labelled "Photo / video link to share (optional)" with hint "Paste a photo, video, or page link to share it — Facebook previews the link when you paste it in the group. Text is optional when sharing a link." Add-media picks files, filters via `mediaKind`, enforces the 10-item cap with a toast, stores each blob via `mediaPut`, appends `MediaRef`s, renders numbered thumbnails (object URL for images; `<video>` element for videos; placeholder box if blob missing) each with a remove button that deletes state + blob. Show the one-video-per-post note when more than one video is present. Wrap each `mediaPut` so a quota/private-browsing error toasts and does not drop the text draft.

- [ ] **Step 4: Run tests**

Run: `node --test tests/group-utils.test.mjs` → PASS. Manual check comes in Task 6.

- [ ] **Step 5: Commit**

```bash
git add index.html app.js tests/group-utils.test.mjs
git commit -m "feat: compose tab with text, link, and media picker"
```

### Task 4: Groups tab (add, enable, delete)

**Files:**
- Modify: `index.html` (groups panel controls), `app.js` (render/handlers)

**Interfaces:**
- Consumes: `state.groups`, `GroupUtils.parseGroupRef`, `GroupUtils.buildGroupUrl`, `saveState`
- Produces: `GroupUtils.firstPendingGroup(groups, records) -> Group|null` and `GroupUtils.progressSummary(groups, records) -> {enabled:number, done:number, posted:number, pending:number, skipped:number}` (add these to `group-utils.js` in this task; Task 5 consumes them)
- Produces DOM ids: `#group-name`, `#group-url`, `#group-add-btn`, `#group-list`, `#group-empty`

- [ ] **Step 1: Write the failing tests**

```js
test('firstPendingGroup skips disabled and recorded groups', () => {
  const groups = [
    { uid: 'a', fbId: '1', enabled: false },
    { uid: 'b', fbId: '2', enabled: true },
    { uid: 'c', fbId: '3', enabled: true },
  ];
  const records = { b: { status: 'posted', at: '2026-12-28T00:00:00Z' } };
  assert.equal(U.firstPendingGroup(groups, records).uid, 'c');
});
test('progressSummary counts enabled only', () => {
  const groups = [{ uid: 'a', fbId: '1', enabled: false }, { uid: 'b', fbId: '2', enabled: true }];
  assert.deepEqual(U.progressSummary(groups, { b: { status: 'pending', at: 'x' } }),
    { enabled: 1, done: 1, posted: 0, pending: 1, skipped: 0 });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/group-utils.test.mjs`
Expected: FAIL (`firstPendingGroup is not a function`)

- [ ] **Step 3: Implement helpers and Groups tab**

Add-bar: name optional (fall back to fbId-derived label when blank), URL/id parsed with `parseGroupRef`; on null show toast `Could not read a group from that link — paste the group URL or id` and add nothing. New groups appended enabled with `url` from `buildGroupUrl`. List rows: enable checkbox, name, fbId, Open link, Delete (also removes its record). Empty state explains how to find a group link.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test tests/group-utils.test.mjs` → PASS

- [ ] **Step 5: Commit**

```bash
git add index.html app.js group-utils.js tests/group-utils.test.mjs
git commit -m "feat: groups tab with add, enable, delete"
```

### Task 5: Queue tab (copy, open, statuses, delay, reset)

**Files:**
- Modify: `index.html` (queue panel controls), `app.js` (queue rendering/handlers), `styles.css` (progress/current card)

**Interfaces:**
- Consumes: `state.groups/records/delaySeconds`, `GroupUtils.composePostText`, `GroupUtils.firstPendingGroup`, `GroupUtils.progressSummary`, `saveState`, `showToast`
- Produces DOM ids: `#queue-current`, `#queue-list`, `#progress-bar`, `#progress-text`, `#btn-copy-open`, `#btn-copy-only`, `#group-open-link`, `#btn-posted`, `#btn-pending`, `#btn-skipped`, `#delay-select`, `#delay-hint`, `#btn-reset-round`, `#btn-clear-media`

- [ ] **Step 1: Write the failing test**

Extend `tests/group-utils.test.mjs`: `progressSummary([], {})` returns all zeros, and `firstPendingGroup([], {})` returns `null` (queue-complete state must render, not crash).

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/group-utils.test.mjs`
Expected: FAIL until helpers handle empty inputs (adjust if Task 4 already covers it — then this step is the regression pin and must pass before UI work).

- [ ] **Step 3: Implement Queue tab**

Current card = `firstPendingGroup`. `copyPostText()`: try `navigator.clipboard.writeText(composePostText(state.postText, state.postLink))`; on rejection/absence fall back to a temporary textarea + `document.execCommand('copy')`; if both fail, select the text into `#post-text`, switch to Compose tab, toast `Copy blocked — long-press to copy, then come back`. Best-effort first-photo copy via `ClipboardItem` only when `window.ClipboardItem` exists; failure is silent (text is the contract). Copy & Open then attempts `window.open(group.url, '_blank')`; `#group-open-link` is always shown for the current group as the guaranteed fallback (Review Focus 1–2). Status buttons write `records[uid] = {status, at: new Date().toISOString()}`, save, re-render, and show the delay hint countdown from `state.delaySeconds` (hint only). Group list shows per-group status chips + times. Reset round clears `records` (confirm). Clear media deletes blobs + `state.media` (confirm).

- [ ] **Step 4: Run tests**

Run: `node --test tests/group-utils.test.mjs` → PASS

- [ ] **Step 5: Commit**

```bash
git add index.html app.js styles.css tests/group-utils.test.mjs
git commit -m "feat: queue tab with copy, open, statuses, delay hint"
```

### Task 6: README, verification, and deploy-ready check

**Files:**
- Create: `README.md`
- Modify: any file only to fix defects found during verification

**Interfaces:**
- Consumes: all previous tasks
- Produces: documented local run (`python3 -m http.server 8000` from project root, or any static server — needed for clipboard/secure-context and IndexedDB), deploy steps for Netlify Drop / Vercel / GitHub Pages, usage walkthrough matching the spec flow

- [ ] **Step 1: Write the verification checklist (as README section + run it)**

Checklist: fresh load has no console errors; compose text+link+1 photo+1 video and reload (draft + thumbnails persist, Review Focus 4); link-only post (empty text + photo/video link) is what Copy puts on the clipboard, and copying with both empty shows guidance instead of copying nothing; add groups via full URL, slug URL, bare id, and garbage (Review Focus 3); run queue: copy-only, copy+open (fallback link visible), mark Posted/Pending/Skipped, progress updates, delay hint counts, reload mid-round, Reset round, Clear media (Review Focus 1, 2, 5); mobile viewport 390px shows all three tabs without horizontal scroll.

- [ ] **Step 2: Run automated tests and serve**

Run: `node --test tests/group-utils.test.mjs` → PASS. Serve locally and run the checklist in a browser at `http://localhost:8000`; record any defect, fix in the owning task's files, re-run.

- [ ] **Step 3: Finalize README and confirm project contents**

`README.md` states: member-only hybrid flow, media-reference limitation, no Facebook password/automation, on-device storage, local run command, and one-paragraph deploy instructions per host. Confirm root contains deployable static files (`index.html`, `styles.css`, `app.js`, `group-utils.js`, `manifest.webmanifest`, `icons/`).

- [ ] **Step 4: Commit**

```bash
git add README.md
git commit -m "docs: README with run and deploy instructions"
```

---

## Self-Review

- **Spec coverage:** Compose (Task 3), Groups (Task 4), Queue copy/open/statuses/delay/reset (Task 5), localStorage + IndexedDB (Task 2), PWA installability (Task 1), static deployment + README (Task 6), mobile-first (Tasks 1, 3–6 verification). Non-goals enforced by absence of any Facebook auth/network posting code.
- **Step scan:** Every implementation step names exact functions/ids/files from the Interfaces; no step requires inventing a name. Test steps carry exact assertions from the spec's parsing/linking rules.
- **Type consistency:** `Group`, `Record`, `MediaRef`, state key `fgp-state-v1`, DB `fgp-media-v1`, and helper names (`parseGroupRef`, `buildGroupUrl`, `composePostText`, `mediaKind`, `createUid`, `firstPendingGroup`, `progressSummary`) are identical across tasks.
- **Review Focus:** All five lines map to pinned tests or checklist items in Tasks 1–6 as noted in each line.
- **Proportion:** Six tasks for a small static app; code bodies appear only in test steps where the assertion is the decision.
