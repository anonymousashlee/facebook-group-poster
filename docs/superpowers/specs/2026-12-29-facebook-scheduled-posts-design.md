# Scheduled Posts Design — Facebook Group Poster

Status: approved by partner (approach + the four builder-check rulings
below, 2026-12-29). Approach: **app-owned schedules** (browser tab), over
helper-owned and cron/launchd.

## Intent

The partner's flow, in their words: a post or link is ready, they select
all groups, choose a publish time, save the post — and it posts by itself
at that time. Multiple saved scheduled posts must be supported.

Today the app + desktop helper can send a composed round to all ticked
groups *now* (Queue → Send to auto-poster, helper ships in dry-run test
mode). There is no scheduling. This design adds saved, timed posts on top
of that send path.

## Prerequisite (no scheduling on a broken bridge)

The whole-branch review of the auto-poster branch found 2 Critical bridge
defects (mid-run `/results` reconciliation corrupting a watched run;
concurrent-round race during media preparation) plus Important wiring gaps
(screenshots never produced, terminal state hidden, weak pre-Post
login/CAPTCHA scan, unscaled upload wait, mutation origin checks, no
`caffeinate` in bridge mode). Their regression tests are written and red.
**Step zero of this work is finishing those fixes test-first** (one fix
pass, ledgered), then building schedules on the corrected send path.
Deploy (push to GitHub Pages) happens only after both are green.

## User flow

In the Queue tab, under the existing auto-poster controls, a new
**Scheduled posts** section:

```
┌ Queue ─────────────────────────────────────────────┐
│ [existing manual queue + Send to auto-poster]      │
│                                                    │
│ Scheduled posts                                    │
│ Publish at: [2026-12-29T18:30]  [Save schedule]    │
│ Uses the current Compose post + ticked groups.     │
│ Keep this tab open and the helper running —        │
│ scheduled posts fire from this tab.                │
│                                                    │
│ • Today 18:30 · “Big sale…” · 44 groups · photo    │
│   Scheduled            [Post now] [Edit time] [X]  │
│ • Today 09:00 · “Morning…” · 44 groups             │
│   Done — 44 posted · 0 needs check   [Delete]      │
└────────────────────────────────────────────────────┘
```

1. Tick groups, compose post/link (+ media) as today.
2. Pick date/time, tap **Save schedule**. The current round is snapshotted
   (groups, text/link, composed text, media references).
3. At the chosen time, while this tab is open, the schedule fires by
   itself through the same helper send path (same pacing, batch cap,
   cooldown, dry-run safeguards, results → queue marks).
4. The user can save many schedules; they fire in scheduled-time order,
   one run at a time. Each row shows status and offers **Post now**,
   **Edit time**, **Cancel** (scheduled) / **Delete** (finished/failed).

## Goals

- Save multiple named-by-content scheduled posts (post/link + media +
  selected groups + time), persisted across tab reloads in this browser.
- Fire due schedules automatically while the tab is open, sending exactly
  like Send-now: one paced run to the snapshotted groups, results applied
  to queue marks, chunk continuation across the helper batch cap.
- Never silently post late: a schedule whose time passed while the tab
  was closed becomes **Overdue** for the user to post now or retime.
- Never silently drop anything: helper offline at due time retries while
  the tab stays open; missing/oversize media fails the schedule with a
  reason and touches no group.
- Duplicate safety identical to Send-now: results fetched/applied before
  any send; already-recorded groups are excluded at save time and
  re-checked at fire/chunk time; uncertain groups are never auto-resent.

## Non-goals / accepted limits (stated in the UI)

- **The tab must stay open** (partner chose app-owned over helper-owned).
  Closing the tab pauses firing; reopening yields Overdue rows, not late
  posts. Helper terminal must also be running (existing requirement).
- No recurrence (daily/weekly). No cloud/server scheduling. No posting
  from iPhone timers beyond the existing Mac-helper requirement.
- Schedule-time editing only — content/groups/media of a saved schedule
  are fixed; to change them, delete and re-save. (Keeps snapshots honest.)
- App-button media cap unchanged: >25 MiB media cannot be scheduled from
  the app (folder-mode scheduling is a later CLI idea, out of scope).
- Timezone handling is the device's local time (`datetime-local` → ISO);
  no timezone picker in v1.

## Data model

App state (`fgp-state-v1`) gains `schedules[]`, added via the existing
pure `normalizeState` in `group-utils.js` (malformed entries dropped,
cap 50 schedules, newest-created kept simple: drop beyond cap):

```js
{
  id: 'sch-<uid>',
  createdAt: ISO, scheduledAt: ISO,
  status: 'scheduled' | 'firing' | 'overdue' | 'done' | 'failed',
  failReason: string | null,          // when status=failed
  finishedAt: ISO | null,
  round: {                            // snapshot, no blobs/base64
    text, link, composed,
    groups: [{ uid, fbId, name, url }],        // as buildAutoRound made it
    media:  [{ uid, name, kind, mime, size }]  // blobs stay in IndexedDB
  }
}
```

A separate tiny localStorage key (`fgp-schedule-heartbeat`) stores the
last timer-tick timestamp while the tab is open — used only to tell
"tab was closed at due time" (→ Overdue) from "tab open but timer
throttled" (safe to fire on next tick).

Builder-check rulings (partner-approved 2026-12-29):

1. **Heartbeat rule (precise):** ticks every 15s update the heartbeat. If
   the last heartbeat **before** a schedule's due time is more than 60s
   earlier (tab closed, or Mac asleep, through the due time) → `overdue`,
   never auto-fire. If the heartbeat proves the tab was open at/after the
   due time — including delays caused by a manual run in progress or the
   helper being offline — fire on the next tick. Laptop sleep during the
   wait stops the heartbeat, so wake-up lands in Overdue.
2. **Single-tab assumption:** one tab/window only; the UI warns "keep this
   tab open". No leader election in v1; opening the app twice while
   schedules are pending is unsupported.
3. **Reset interaction:** "Start new round" (clears Posted/Pending/
   Skipped marks) also cancels **all** schedules in any status; its
   confirmation states how many schedules will be removed. No stale
   snapshot can survive a reset.
4. **Action matrix:** `scheduled`/`overdue` → Post now, Edit time, Cancel.
   `firing` → no row actions (Stop run is the brake). `done` → Delete
   only. `failed` → Post now (retry; preflight re-runs, so restoring a
   deleted media blob or bringing the helper back makes it succeed) +
   Delete. Post now pressed while any run is active **queues** behind it
   (earliest scheduledAt first) instead of erroring.

## Firing engine (app.js)

- A 15s interval + `visibilitychange` return + Queue-open check calls
  `checkSchedules()`:
  - update heartbeat;
  - loaded/restarted tab: apply the heartbeat rule (ruling 1) — heartbeat
    stopped >60s before due time (or no heartbeat) → `overdue`;
  - due `scheduled` rows (heartbeat proves the tab was open at due time)
    fire **in scheduledAt order, one at a time**; while a run (manual or
    scheduled) is active, due rows wait as `scheduled` (ruling 4).
- Firing a schedule (`fireSchedule(schedule)`):
  1. Recompute remaining groups = snapshot groups with no record in
     current state. None left → mark `done` (all already recorded).
  2. Preflight: every snapshot media blob must exist (`mediaGet`) and be
     ≤25 MiB, else schedule → `failed` with reason, no POST.
  3. `fetchAutoResults()` must succeed (helper online) — if the helper is
     unreachable, leave the schedule `scheduled` with a "waiting for
     helper" status line and retry next tick (never fail for this).
  4. POST the round (snapshot groups remaining, blobs → base64) with the
     long `/round` timeout; poll `/status` (existing poll generalized
     with the owning schedule id) applying results as today.
  5. On completion: if results contain `skipped-cap` rows and remaining
     groups exist, schedule stays `firing` with next-chunk time =
     now + helper cooldown (dry-run: immediate next tick); the timer
     sends the next chunk until complete. Terminal states from the poll
     (`aborted`/`cancelled`/`error`, surfaced per the review fix) mark
     the schedule `failed` with that reason; groups already marked stay
     marked, unvisited groups keep no record (resendable via Post now).
  6. Full completion → `done` (finishedAt set), toast with counts.
- **Post now** = fire immediately regardless of time (also the Overdue
  and failed-retry remedy; queues behind an active run per ruling 4).
  **Edit time** = inline datetime-local + save (status back to
  `scheduled`, clears fail state). **Cancel** (scheduled/overdue) and
  **Delete** (done/failed) remove the row. A schedule cannot be edited
  or deleted while `firing` (Stop run remains the brake). "Start new
  round" removes all schedules (ruling 3).

## Pure logic placement

Schedule shape validation/normalization and due/remaining computations
live in `group-utils.js` beside `buildAutoRound`/`applyAutoResults`
(e.g. `normalizeSchedules`, `scheduleRemainingGroups(schedule, records)`)
so they are unit-testable without a browser; timer/DOM/bridge glue stays
in `app.js` beside the existing bridge client, covered by the browser
harness with a stubbed bridge (same pattern as Send-now tests).

## Error / edge cases pinned

- Reload mid-`firing`: heartbeat was recent → row returns to due/`scheduled`
  and refires only groups with no record (interrupted group reconciles to
  Pending via the existing results path before any refire; uncertain is
  a record, so it is never resent).
- Two schedules due together: sequential, earliest first; second waits
  for the first's run + cooldown chunks.
- Manual Send-now pressed while a schedule is due: manual run goes
  (existing user action), schedule waits for the next tick.
- Media deleted in Compose after saving: fire-time preflight fails the
  schedule with the filename; other schedules unaffected.
- Clock changes / invalid datetime: picker enforces future-or-now at
  save; a saved time in the past at save is rejected with guidance.

## Testing

- Unit (`group-utils.test.mjs`): schedule normalization (drops malformed,
  caps, defaults), remaining-groups exclusion, snapshot round-trip
  through `buildAutoRound`.
- Harness (`interact-verify.mjs`, stub bridge): save persists across
  reload; due schedule fires exactly one POST with snapshot groups/media
  and applies results; tab-closed overdue classification via heartbeat;
  two due schedules fire in order; chunk continuation after cap;
  helper-offline at due time retries without failing; missing media
  fails without POST; Post now / Edit time / Cancel / Delete.
- Prerequisite fix pass suites all green; full verification command from
  the plan (unit + harness + CDP + helper) before deploy.
- Manual live checklist (unchecked until the partner runs it): schedule
  a dry-run 2 minutes out with 2 groups, watch it fire untouched; then
  a live 2-group schedule; then an overdue drill (close tab past due,
  reopen, confirm Overdue → Post now).

## Risks inherited

Unchanged from the auto-poster design: browser automation breaks Meta's
rules, account-restriction risk, dry-run ships on, groups-you-manage
first. Scheduling adds one paragraph of honesty: an unattended firing
cannot react to a checkpoint beyond the helper's stop — the run stops,
the schedule is marked failed with the reason, and nothing further
sends until the partner acts.
