# Facebook Group Poster — Web App Design

Date: 2026-12-28
Status: Approved by user ("ok build the web version")

## Intent and why

The user is a member of many Facebook groups and repeatedly posts the
same text/photo/video content to them one by one. This app removes the
repeat work of re-composing and re-finding groups: compose once, then
step through a saved group list in order, copying the post and opening
each group, tracking what is posted / pending / skipped.

## Goals

- Compose a post once: optional text, an optional photo/video/page
  link to share (may be the whole post — paste a link copied from
  anywhere; Facebook previews it on paste), ordered photos/videos
  (up to 10 items; Facebook allows 1 video per post, user attaches
  whichever video they choose per group).
- Maintain a group list on-device: add by pasting a Facebook group
  URL, parsed to a group id/name; enable/disable per round.
- Guided queue: for the current group, copy the text to the clipboard
  and open the group; user pastes, attaches the same media, and posts
  in Facebook; back in the app mark Posted / Pending / Skipped and
  advance. Progress and timestamps persist across reloads.
- Mobile-first web app usable in iPhone Safari/Chrome, installable
  via Add to Home Screen (PWA manifest/icons).
- Static deployment: no backend, no account, no build step required
  to deploy (Netlify / Vercel / GitHub Pages / any static host).

## Non-goals / anti-goals

- No silent/automated posting to Facebook, no Facebook login or
  password handling, no scraping, no bypassing Facebook limits.
  Automated mass posting is a failure mode even if it works —
  it gets accounts flagged and does not work for member-only groups.
- No cross-device sync in v1 (local browser storage only).
- No injecting media into Facebook's picker (impossible from a
  browser app); media picked in-app is an ordered visual reference.

## Constraints

- User is a *member*, not admin, of the target groups. The official
  Graph API `publish_to_groups` path requires Meta app review and
  group/API eligibility, so it is not viable for this use.
- Browser clipboard: `navigator.clipboard.writeText` needs a user
  gesture + secure context; image clipboard (`ClipboardItem`) is
  best-effort and unsupported in some browsers (notably iOS Safari
  for video). Text copy must always work, with a textarea fallback,
  and the group link must be tappable if a popup is blocked.
- Browser file picker: `<input type="file" accept="image/*,video/*">`
  opens the iOS photo library/camera.
- Opening a group URL (`https://www.facebook.com/groups/<id>/`)
  routes to the Facebook app on iOS via universal links when installed.
- Storage: localStorage for text/groups/queue state; IndexedDB for
  media blobs so previews survive reloads. Data never leaves the device.

## Approaches considered

1. **Graph API direct posting** — Rejected: needs reviewed Meta
   permissions and eligible/admin groups; user is member-only.
2. **Native iOS app** — Viable (SwiftUI) but user pivoted:
   "deploy on browser". No Xcode/TestFlight/App Store wanted.
3. **In-browser Facebook automation (WebView/headless)** — Rejected:
   brittle against login challenges/CAPTCHAs, violates platform
   terms, and cannot run sensibly as a deployed web app.
4. **Hybrid browser queue (chosen)** — App holds the post and group
   list; per group it copies text and opens the group; the human
   pastes, attaches media, and taps Post in Facebook; the app tracks
   status and advances. Works for any member group, no credentials.

## Decided design

Three mobile-first tabs:

- **Compose**: optional-text textarea, optional link field labelled
  "Photo / video link to share" (appended to copied text, or the
  entire copied post when text is empty), file picker for photos/videos, ordered thumbnails
  numbered 1..n with remove buttons and a note that Facebook allows
  one video per post. Media blobs persisted in IndexedDB.
- **Groups**: Add form (name optional — derived from URL slug/id if
  blank — plus group URL/path/id), enable checkboxes, delete,
  empty-state guidance. Group id parsed from
  `groups/<id-or-slug>`; open URL is `https://www.facebook.com/groups/<id>/`.
- **Queue**: Enabled groups in list order with position `n of N`.
  Current-group card with: Copy & Open Group (copies composed text;
  best-effort first-photo ClipboardItem; opens group), Copy Text
  Only, Open Group fallback link. Status buttons: Posted / Pending
  approval / Skipped. Progress bar, per-group timestamps, suggested
  delay reminder (selectable 0/30/60/120s, shown as a countdown
  hint, not a hard lock), Reset round, Delete saved media.

Persistence keys and IndexedDB schema are builder details; defaults:
delay 30s, sample/seed groups: none.

## Deployment

Plain static files at project root: `index.html`, `styles.css`,
`app.js`, `manifest.webmanifest`, icons. Servable by any static
host or a local static server; a README documents local run and
Netlify/Vercel/GitHub Pages deploy steps.

## Verification

Manual/browser checks: load app, compose text + photo + video,
add groups from realistic URLs, run queue through copy statuses,
reload persistence, check mobile viewport and console errors.
