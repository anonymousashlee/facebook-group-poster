# Simple One-Screen Interface Design

Status: approved by partner (approach chosen 2026-12-29 from presented sketch).

## Intent

The partner's only job: post or link → all selected groups → now or at a
saved time → done. The current tabbed interface (Compose / Groups /
Queue, manual one-by-one controls, Facebook-login card, sync block,
delay picker) buries that flow. Replace the *visible* interface with one
screen; keep the proven engine (state, records, schedules, bridge
client, helper) unchanged underneath.

## The one screen (top to bottom)

```
┌─────────────────────────────────┐
│ Post message (textarea)         │
│ Link (optional)                 │
│ [ Add photos or video ]  thumbs │
│ Groups (44 selected)            │
│ ☑ Alpha ☑ Beta …   [Change ▾]   │
│ ○ Post now   ○ At [date/time]  │
│ [  POST TO ALL GROUPS  ]        │
│ Status: …                       │
│ Scheduled: …rows…               │
│ Sync groups · Start new round   │
└─────────────────────────────────┘
```

- One big primary button. `Post now` → existing Send path.
  `At [time]` → existing Save-schedule path (same validation/messages).
- Groups list (existing queue-list checkboxes) always visible or one
  tap away; default all synced groups ticked.
- Saved schedules list (existing rows/actions) below status.
- `Sync groups` toggles the existing Groups panel (import paste box)
  on demand; `Start new round` stays a small text button near
  schedules (reset-cancels-schedules ruling unchanged).

## Removed from the interface

Tab bar; separate Compose/Groups/Queue screens; manual one-by-one
controls (Publish to this group / Copy post only / Open group link,
Posted/Pending/Skipped mark buttons, queue-current card); wait-between-
groups delay picker; timeline note; Facebook-login/welcome card;
sync instructions block (behind the Sync toggle only); progress bar
(counts text stays). Elements/mechanisms needed by the engine stay in
the DOM (hidden) where handlers/state depend on them — this is a
presentation removal, not a data-model change. No state keys change;
`fgp-state-v1` and schedules remain compatible.

## Constraints unchanged

Helper must run on this Mac; localhost page (not https GitHub page) is
the auto-posting surface in Safari (mixed-content); dry-run ships on;
tab must stay open for schedules; reset cancels schedules.

## Testing

Browser harness updated to the simple screen: compose+media visible,
groups toggle, Post-now big button sends (stub bridge), Schedule radio
+ time saves and fires (existing schedule scenarios re-pointed at the
simple controls), Sync toggle shows import box, manual controls absent
from view (`checkVisibility`-style asserts), full suites green, then
deploy like before (push → Pages compare → Safari verify on both
localhost and GitHub origins).

## Approaches considered

1. **One-screen presentation mode (chosen):** CSS/DOM restructure of the
   existing panels into one stacked screen; engine untouched. Lowest
   risk, all tests re-point rather than rewrite.
2. Tidy tabs: rejected — still tap-heavy, partner asked simple.
3. Full minimal rewrite deleting manual-flow code: rejected — breaks
   the manual fallback and sync import for no user gain.
