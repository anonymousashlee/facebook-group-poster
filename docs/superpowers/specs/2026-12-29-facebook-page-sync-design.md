# Facebook Page Sync (Import All Joined Groups) — Short Design

Date: 2026-12-29
Status: Approved in chat ("ok" to building page sync after the login review); written design to be followed by a plan before code
Amends: 2026-12-28-facebook-login-sync-design.md (login sync unchanged)

## Intent

User request: "can you auto add all the groups i am in" — after being
shown that Meta's Graph API no longer lists a user's joined groups
for new apps. This adds the only channel that can list *all* joined
groups: the user's own logged-in Facebook "Your groups" page, tapped
once by the user. No password, no server-side scraping by this app.

## What "auto" can honestly mean here

- No background/live sync exists: Facebook does not notify web apps
  of joins/leaves, and the API permission was removed after v3.2.
- "Sync" = one user-initiated import from the Your Groups page,
  repeatable in seconds whenever memberships change. The app shows
  the last-import time/count; it never claims live connection.

## Goals

- **Bookmarklet (primary):** one-time install from the app (Copy
  bookmarklet code button + desktop/iOS install steps). On
  `facebook.com/groups/joins` (or mobile-web equivalent) it:
  collects every group anchor (`/groups/<id-or-slug>` links with
  visible names), scrolling stepwise until no new groups appear
  (capped rounds), dedupes by fbId, then sends
  `{type:'fgp-groups-import', nonce, groups:[{fbId,name,url}]}` to
  the opener app tab via `postMessage` when a nonce is present in
  the page URL fragment (`#fgp-sync=<nonce>`, set by the app's
  "Open Your Groups" button), otherwise copies the same JSON to the
  clipboard for paste-import.
- **Paste import (fallback, same merge):** an import box in the
  Groups tab accepting (a) bookmarklet JSON, (b) pasted page HTML
  (anchors parsed in-app), or (c) plain text containing
  facebook.com group URLs. Pure parsers live in `group-utils.js`.
- **Merge (page-import rules, distinct from login merge):** match by
  fbId; found groups refresh name/url and clear `notInLastSync`
  (existing enabled choice preserved; new groups found are added
  enabled); groups absent from this import stay in the list with
  `enabled=false` and `notInLastSync=true` (badge in list; user can
  re-tick or delete). Queue records and order are never touched.
  Login/API merge keeps its absence-untouched rule.
- Result line with counts: "N groups found on Facebook page · M new · K not in this import".

## Non-goals / anti-goals

- No logging into Facebook on the user's behalf, no credential
  capture, no server-side scraping (account-risk automation).
- No background/polling sync claim; no direct posting change.
- No guarantee the bookmarklet survives Facebook page redesigns —
  selectors are limited to stable `/groups/<id>` hrefs, and failure
  must degrade to paste-import/manual add with a readable message.
- Group data never leaves the user's browser except the user's own
  postMessage/clipboard action between their two tabs.

## Constraints

- Bookmarklet execution on facebook.com may vary by browser:
  desktop Chrome is the reference target; iOS Safari install is
  manual (copy code → new bookmark → paste as URL) and its
  clipboard/postMessage behaviour must be checked on-device.
- The Your Groups page virtualizes its list — collection must
  scroll and re-collect until stable, capped, and must dedupe.
- `postMessage` is accepted only with `event.origin` being a
  facebook.com origin, matching structure validation, and the
  pending nonce issued by the app's Open button (expires with the
  pending state; manual paste import needs no nonce).

## Approaches

1. **Bookmarklet + paste import (chosen)** — lists every joined
   group from the user's own session; zero setup beyond installing
   the bookmarklet once; no Meta app/review needed for this channel.
2. **Official API only (already built)** — kept for identity/app-
   created groups; cannot list joined groups (documented removal).
3. **Automated logged-in scraping by the app/agent** — rejected:
   credential/account risk and platform-terms violation.

## Decided design (builder's calls, correctable)

- UI: second card under the Connect card on the Groups tab,
  "Import all my groups from Facebook page": status/result line,
  [Open Your Groups] (sets pending nonce, opens the page),
  [Copy bookmarklet code], collapsible install steps, paste box +
  [Import pasted groups].
- New state: `Group.notInLastSync:boolean` (default false, preserved
  by `normalizeState`); last page-import result is display-only text,
  not persisted beyond re-render (last-import time reuses a
  `pageLastSyncAt` state string, default `''`).
- Pure helpers in `group-utils.js`: `mergeImportedGroups(existing,
  imported, makeUid) -> {groups, found, added, updated, missing}`,
  `extractGroupsFromJson(text) -> ApiGroup[] | null`,
  `extractGroupsFromText(text) -> ApiGroup[]` (facebook-host URLs
  only, deduped). HTML anchor parsing stays in `app.js` (DOMParser,
  `parseGroupRef` on each href) feeding the same merge.
- Message listener validates origin/shape/nonce before merging and
  toasts gated on `saveState()` exactly like other writes.

## Verification limits

Real facebook.com execution cannot be automated in this environment
(no Facebook login by design). Verifiable here: pure parsers/merges
(Node tests), fake `postMessage` + paste flows in headless Chrome,
390px layout. The bookmarklet against the real Your Groups page
(desktop Chrome first, then iOS Safari) is a manual checklist item
in the README, honestly unchecked until the user runs it.
