# Simple One-Screen Interface Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the tabbed interface with one screen — post box, media, groups, Post now / Schedule choice, one big POST button, status, saved schedules — without changing the proven engine underneath.

**Architecture:** Presentation-only restructure: `body.simple-ui` CSS stacks the existing Compose panel over the Queue panel as one screen, hides tabs/manual controls/Facebook-login card/Groups panel, and a new `#btn-simple-post` dispatches to the existing `sendAutoRound()` (now) or `saveScheduleFromCompose()` (at-time). A Sync toggle (`body.show-sync`) reveals the existing Groups panel/import on demand. All ids/handlers/state stay; harness checks re-point at the simple controls.

**Tech Stack:** Vanilla JS/CSS/HTML, existing `node --test` + CDP browser harness, GitHub Pages deploy.

**Spec:** `docs/superpowers/specs/2026-12-29-facebook-simple-ui-design.md` (approved approach).

## Global Constraints

- No state-shape, schedule, bridge, or helper changes; `fgp-state-v1` compatibility preserved.
- Removed-from-view means hidden (CSS), not deleted, where app.js handlers still reference the elements.
- Helper/localhost/dry-run/tab-open constraints unchanged; copy must not promise posting from the https GitHub tab.
- Reset still cancels schedules (existing handler untouched).

## Review Focus

- Simple POST with "Post now" must reach the exact existing send path (results-before-send, oversize block, 409 handling) — owner: Task 1 harness check.
- "Schedule at" with missing/past time must not silently send now or save — owner: Task 1.
- Sync toggle must reveal the import panel without losing its paste/import handlers — owner: Task 1.
- Routes that call `switchTab('compose'|'queue')` internally (guidance, queue renders) must not blank the simple screen — owner: Task 1 (CSS display wins over `hidden` for the two stacked panels).
- Long group names / 44 ticked groups must not overflow at 390px — owner: Task 2 CDP offenders check.

---

### Task 1: One-screen structure + simple POST dispatch + sync toggle

**Files:**
- Modify: `index.html` (body class, simple-when radios + big button in auto-panel, move `#schedule-when` label+input up into auto-panel, Sync toggle button)
- Modify: `styles.css` (`body.simple-ui` rules)
- Modify: `app.js` (simple POST click handler, sync toggle handler)
- Test: `tests/browser/interact-verify.mjs`

**Interfaces:**
- Consumes: `sendAutoRound()`, `saveScheduleFromCompose()`, `fromLocalInputValue()` (existing, same IIFE).
- Produces: `#btn-simple-post`, `input[name="simple-when"][value="now"|"at"]`, `#btn-simple-sync`; `body.simple-ui` visibility contract: `#panel-compose` + `#panel-queue` always shown stacked, `#panel-groups` shown only under `body.show-sync`, `.tab-bar`/`#fb-welcome`/manual queue controls/`#delay-select`/`#btn-auto-send`/`#btn-schedule-save` hidden.

- [ ] **Step 1: Write failing harness checks.**

Append after the schedules scenarios (before the no-exceptions check):

```js
check('simple: one-screen visible, manual/tabbed clutter hidden', await evaluate(`(() => {
  const vis = (sel) => { const el = document.querySelector(sel); return el && el.getClientRects().length > 0; };
  return vis('#btn-simple-post') && vis('#post-text') && vis('#schedule-list') && !vis('.tab-bar') && !vis('#btn-copy-open') && !vis('#panel-groups') && !vis('#fb-welcome');
})()`));
```

Simple Post-now: seed + online stub, set `#post-text` value via state seed (`seedAuto({postText:'Hello simple'})`), click `#btn-simple-post`, wait POST recorded → assert 1 POST. Schedule-at: seed, check radio `at`, set `#schedule-when` +2min, click `#btn-simple-post`, assert schedule saved (state.schedules length 1) and zero POSTs. Sync toggle: click `#btn-simple-sync`, assert `body.show-sync` and `#page-paste-box` rects >0; click again → hidden.

- [ ] **Step 2: Run harness to verify RED** (simple checks FAIL).

- [ ] **Step 3: Implement.**

`index.html`: `<body class="simple-ui">`; in auto-panel replace the buttons row's visible primaries context: add radios + `#btn-simple-post` + `#btn-simple-sync` (small ghost button), and move the `label[for=schedule-when]` + `#schedule-when` input from schedule-panel into the simple-when block (ids unchanged). `styles.css`: simple-ui rules per Interfaces + `.simple-post-btn` full-width large. `app.js`: click handler — radio `at` → `saveScheduleFromCompose()`; else `sendAutoRound()`. Sync toggle flips `document.body.classList.toggle('show-sync')` and swaps button text Sync groups / Hide sync.

- [ ] **Step 4: Run harness + unit to verify GREEN.**

Run: `node --test tests/group-utils.test.mjs && node tests/browser/interact-verify.mjs`

- [ ] **Step 5: Commit** `feat: one-screen simple interface`.

### Task 2: Re-point harness expectations + responsive check

**Files:**
- Modify: `tests/browser/interact-verify.mjs` (only if Task 1 broke existing checks)
- Test: `tests/browser/cdp-verify.mjs` (run, no change expected)

**Interfaces:**
- Consumes: Task 1 visibility contract.
- Produces: full green suite on the simple UI.

- [ ] **Step 1: Run the full verification command.**

Run: `node --test tests/group-utils.test.mjs && node tests/browser/interact-verify.mjs && node tests/browser/cdp-verify.mjs && (cd auto-poster && node --test test/*.test.mjs)`
Expected: all exit 0, CDP offenders empty at 390px.

- [ ] **Step 2: Fix any harness fallout from hidden tabs/buttons** (prefer harness-side fixes: click via JS still works on hidden elements; only change harness where it asserts layout/visibility of removed views).

- [ ] **Step 3: Re-run full command to GREEN.**

- [ ] **Step 4: Commit** `test: harness on simple one-screen UI` (skip if no changes).

### Task 3: Docs, final review, deploy + live verify

**Files:**
- Modify: `README.md` (Simple screen paragraph in Scheduled/auto section)

- [ ] **Step 1: Docs.** State the one-screen flow, Sync toggle location, and that manual tabbed flow is hidden (manual fallback = Export round file / folder mode on the helper). Keep honest limits.

- [ ] **Step 2: Full verification** (same command as Task 2 Step 1). Commit docs.

- [ ] **Step 3: Final review.** Fresh reviewer subagent over `8c5d31b..HEAD` against the spec + Review Focus; Critical/Important fixed test-first in one pass if any.

- [ ] **Step 4: Deploy.** Push `feature/facebook-group-poster`, wait for Pages, byte-compare `index.html`/`app.js`/`styles.css` live vs local. Verify in Safari: GitHub tab shows simple screen; localhost tab (the posting surface) shows simple screen, 44 groups ticked, helper status ready/test-run, no marks changed.

- [ ] **Step 5: Report** live status + the exact posting steps (localhost tab → compose → Post now or Schedule at → big button; first-send helper Chrome login).

## Self-review notes (run at write time, fix inline)

- Spec coverage: one-screen layout → T1; removed-from-view list → T1 CSS + T1 visibility check; sync on demand → T1 toggle; reset unchanged → no code touch (guarded by existing harness reset check); docs → T3; deploy → T3. No gaps.
- Type consistency: new ids `#btn-simple-post`, `#btn-simple-sync`, `name="simple-when"` defined in T1 Interfaces and used in T1 harness steps verbatim.
- Proportion: plan ≈ spec length; presentation-only change, no engine bodies prescribed.
