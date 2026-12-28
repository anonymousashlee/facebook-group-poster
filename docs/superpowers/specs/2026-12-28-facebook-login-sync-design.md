# Facebook Login + Group Sync — Short Design

Date: 2026-12-28
Status: Awaiting user approval
Amends: 2026-12-28-facebook-group-poster-design.md (hybrid queue unchanged)

## Intent

User request: "give a facebook login so that we can sync groups" — list
the user's Facebook groups automatically via a direct Facebook
connection, keeping the existing Compose/Groups/Queue workflow.

## Verified constraint (Meta docs checked 2026-12-28)

- `GET /me/groups` with a normal user token only returns groups
  **created by the requesting app**; seeing all other member groups
  required the old `user_groups` permission, and that feature was
  removed after Graph API v3.2.
  (developers.facebook.com/docs/graph-api/reference/user/groups/)
- The current Permissions Reference contains no
  `groups_access_member_info` or `publish_to_groups` entry at all.
  (developers.facebook.com/docs/facebook-login/permissions)

Consequence: Login can be built for real, and sync can be built for
real, but Meta may return zero of the user's actual joined groups.
The app must therefore report exactly what Facebook returned and
never pretend a sync succeeded when it returned nothing. Manual add
stays fully working as the fallback. No password is ever handled by
this app — login happens only in Facebook's own dialog/SDK.

## Goals

- "Connect Facebook" card at the top of the Groups tab:
  - Facebook App ID field (user creates a free Meta developer app
    themselves and pastes its public App ID; stored in localStorage,
    it is not a secret). In-app setup steps list the exact Valid
    OAuth Redirect URIs to allowlist (deployed origin + localhost).
  - Connect button loads the Facebook JS SDK (`FB.login`) requesting
    `public_profile,email,groups_access_member_info`; status line
    shows "Connected as <name>" via `/me`; Disconnect logs out and
    clears the session token.
  - **Sync now** button and **auto-sync on load** (when login status
    is connected and the toggle is on): `GET /me/groups` paginated,
    merging returned groups into the list.
- Merge rules: match by fbId; returned groups update name/url;
  brand-new groups are added enabled; **absence is never treated as
  authoritative** (API may return only a subset) — existing groups
  are never disabled or deleted by a sync, and queue records are
  untouched. Last-synced time + counts ("N groups returned · M new")
  are shown.
- Honest outcomes, each with its own plain message: connected +
  groups returned; connected but Facebook returned 0 groups (explain
  the app-created-only restriction, manual groups untouched);
  permission not granted; App ID missing/invalid SDK load failure;
  API error. No failure state looks like success.

## Non-goals

- No direct posting to groups in this change (separate future design;
  `publish_to_groups` no longer exists for new apps).
- No server, no client secret, no long-lived token storage: access
  token lives in `sessionStorage` only for the browser session;
  the SDK may use its own Facebook cookie for login status.
- No creating/configuring the user's Meta app for them (requires
  logging into developers.facebook.com as the user).
- No scraping of facebook.com, no bookmarklet/page-import in this
  change (proposed earlier, not chosen by the user now).

## Approaches

1. **Official Facebook Login + Graph API sync (chosen by user)** —
   real connection, real identity, real `/me/groups` call; likely
   returns few/no joined groups due to the removed permission, handled
   honestly above. Needs the user's own Meta App ID.
2. **Sync from the logged-in "Your Groups" page (bookmarklet/paste)** —
   proposed by builder, would list every joined group, but user chose
   login instead; can be added later as a second import channel.
3. **In-app Facebook login + scraping** — rejected: credential risk,
   account-risk automation, brittle, against platform terms.

## Decided design (builder's calls, correctable)

- Connect card lives at the top of the Groups tab (no 4th tab).
- SDK version `v27.0` (current in Meta docs); `cookie:true, xfbml:false`.
- Auto-sync toggle defaults on; sync runs once per page load when
  connected, never on a timer and never in the background.
- Disconnect = `FB.logout` + clear session token (does not revoke the
  app's authorization inside Facebook; a note says where to revoke).
- Pure merge logic (`mergeSyncedGroups`) goes in `group-utils.js`
  with Node tests, matching the existing TDD pattern; all Facebook
  SDK/API calls stay in `app.js` and fail soft to toasts/messages.

## Setup the user must do once (in-app steps will list these)

1. developers.facebook.com → My Apps → Create App (their account).
2. Add Facebook Login; Valid OAuth Redirect URIs: the deployed
   `https://anonymousashlee.github.io/facebook-group-poster/` and
   `http://localhost:8000/` (exact strings shown in the card).
3. Copy the App ID into the card → Connect Facebook → grant/skip
   permissions on Facebook's dialog → Sync now.
