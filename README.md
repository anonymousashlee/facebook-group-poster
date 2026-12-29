# Facebook Group Poster

**One simple screen:** write a post once — text, a link to share,
and/or photos/videos — tick your groups (all synced groups start
ticked), choose **Post now** or **Schedule at** a time, and tap the big
**POST TO ALL GROUPS** button. With the desktop helper running (below),
it posts to every selected group by itself, one every 30s; scheduled
posts are registered with the helper at save time and fire at their
saved times even if this tab is closed (the helper auto-starts at login
on this Mac — see `auto-poster/install-service.sh`). The older
manual flow (copy per group, paste in Facebook, mark Posted/Pending/
Skipped) still exists in the code as a fallback but is hidden from the
simple interface.

For the groups **you are a member of** (not just groups you admin).

## How it works

1. **Compose** — Write your text (optional), paste a photo/video/page
   link to share (optional; may be the whole post), and/or add up to
   10 photos/videos. Picked media are shown as ordered thumbnails
   with their filenames underneath.
2. **Groups** — Synced groups are ticked by default in the simple
   screen's "All groups in this round" list; untick any to skip them.
   Tap **Sync groups** to reveal the Groups panel for adding/importing
   more (paste a group link/id, or the sync bookmarklet import below).
3. **Post** — Tap the big **POST TO ALL GROUPS** button (now), or pick
   **Schedule at** + a time first. (Manual fallback, hidden: **Publish to this group** (or **Publish to selected
   groups** in Compose). The post text (plus your
   link) goes to the clipboard and the group opens in Facebook.
   Paste it, attach the same photos/video, and post — each post
   appears only inside that group, not on your personal timeline
   (in Facebook's composer, don't share it to your profile). The
   Queue card numbers the group you're on ("Group 2 of 5").
   Return here and
   tap **Posted**, **Pending approval**, or **Skipped**. A suggested
   wait between groups (30s by default, changeable) is shown as a
   hint — it never locks you out.

## Connect Facebook (optional)

On a first visit, a welcome panel at the top of the page offers
**Login with Facebook** first (if no App ID is saved yet, it takes you
to the App-ID setup in the Groups tab), **Connect to Facebook (log in
on facebook.com)** — which opens facebook.com in a new tab so you type
your ID/password on Facebook itself, or connects through Facebook's
own login dialog when a valid App ID is saved — then come back and
import your groups from the Facebook page — or **Continue manually**. The
panel is only an option, never a wall: it disappears once you dismiss
it or connect, and you can connect anytime later via the Connect
Facebook card in the Groups tab.

The Groups tab has a **Connect Facebook** card. It logs you in with
Facebook (in Facebook's own dialog — this app never sees your
password) and syncs groups via the Graph API into the same list:

1. Create a free app at [developers.facebook.com](https://developers.facebook.com)
   (My Apps → Create App), logged in as you.
2. Add the **Facebook Login** product, then set **Valid OAuth
   Redirect URIs** to exactly these, one per line:
   - `https://anonymousashlee.github.io/facebook-group-poster/`
   - `http://localhost:8000/`
   - `http://127.0.0.1:17654/` (the helper-served tab on this Mac)
   - `http://localhost:17654/`
3. **“App not active” fix:** a new Meta app starts in Development mode
   with incomplete basic settings, and Facebook's login dialog refuses
   it (“This app is not accessible right now… when the app is
   reactivated”). Open your app at
   [developers.facebook.com/apps](https://developers.facebook.com/apps)
   → **Settings → Basic** and fill in: Display name (without
   “Facebook”/“FB” in it, per Meta's guidelines), Contact email,
   Privacy Policy URL
   `https://anonymousashlee.github.io/facebook-group-poster/privacy.html`,
   Terms of Service URL
   `https://anonymousashlee.github.io/facebook-group-poster/terms.html`,
   User Data Deletion URL
   `https://anonymousashlee.github.io/facebook-group-poster/data-deletion.html`,
   upload `icons/icon-1024.png` from this project as the App Icon,
   Category, and App Purpose — then switch the app from
   **Development to Live** (top of the dashboard). If you stay in
   Development mode, saving the dashboard is enough only when you log
   in with the same Facebook account listed under
   **Roles → Administrators** for that app; other accounts are refused.
4. Paste the app's **App ID** into the card → Save App ID →
   **Connect Facebook** → **Sync groups now** (or leave
   **Auto-sync** on: it syncs once when the page loads while connected).

- The App ID is not a secret — it is stored only in this browser.
  There is no App Secret or client secret anywhere, and the access
  token lives only in session storage. **Disconnect** clears it;
  to revoke the app entirely, use Facebook Settings → Apps and
  websites.
- **Honest limitation:** Meta's API only returns groups created by
  the connecting app; the old permission to list all joined groups
  was removed after Graph API v3.2. A sync may therefore return
  **0 groups** — the app says so plainly and your manually added
  groups are untouched. Manual adding below always works. The
  login itself requests only `public_profile` and `email`: on a
  plain login app, Meta rejects `groups_access_member_info` as an
  invalid scope (it needs a separate Groups use case with review),
  so asking for it would break the dialog entirely.

## Import all my groups from the Facebook page

Meta's API cannot list the groups you have joined (that permission
was removed after Graph API v3.2), so this is the channel that can
add **all** of them — from your own logged-in Facebook page, in
your own browser. This app never sees your password and nothing is
scraped server-side.

**Desktop Chrome (try this first):**

1. In the Groups tab, tap **Copy bookmarklet code**.
2. Bookmark any page (Ctrl+D), edit the bookmark, and replace its
   URL with the copied code (one-time install — see the in-app
   steps for the exact clicks).
3. Tap **Open Your Groups page** in the app (or go to
   facebook.com/groups/joins yourself).
4. On that page, tap your sync bookmarklet once and wait for its
   confirmation popup ("Found N groups…"), scrolling happens
   automatically.
5. Switch back to the app tab — new groups are merged in ticked,
   and tick choices for groups already listed are kept.

**iPhone Safari:** copy the bookmarklet code in the app → Share →
Add Bookmark → edit the bookmark and paste the code as its URL →
open facebook.com/groups/joins in Safari → tap the bookmark. If
the bookmarklet path misbehaves on your iOS version, use the paste
fallback below.

**Paste fallback (any browser):** with the bookmarklet JSON on your
clipboard (it also copies when there is no app tab to send to), or
after copying the Your Groups page itself, paste into the import
box in the Groups tab and tap **Import pasted groups**.

Merge behaviour: groups found on the page are added/refreshed and
ticked; groups **not** found in this import stay in your list
unticked with a “Not in last import” badge (never deleted, and
their queue marks are preserved) — re-tick or delete them yourself.
Re-run the sync any time your memberships change; there is no
background sync, because Facebook does not notify web apps.

Honest limits: one tap per sync; if Facebook redesigns the Your
Groups page, the bookmarklet may need an update (paste/manual
adding still work); test on desktop Chrome before relying on the
iPhone path.

## Auto-post to ticked groups (desktop helper, optional)

On a desktop Mac, a local helper can post the composed round to **all
ticked groups in one paced run** instead of one-by-one: tick groups →
compose → Queue tab → **Send to auto-poster**. The helper
(`auto-poster/`, see its README for setup, config, and folder mode for
large phone videos) opens each group in its own logged-into-Chrome window,
fills the post/link, attaches the same media, posts, and begins the next
group every 30s (`intervalSec`, configurable), recording each outcome back
into the queue (Posted / Pending approval / failed with reason). One click
posts to **every** ticked group (no batch cap or cooldown by default).
This Mac's `auto-poster/config.json` is **live** (`dryRun: false`): set
`dryRun: true` there for test mode, where sends fill composers and
screenshot them but post nothing. Oversize (>25 MB) media blocks the button with folder-mode
guidance — text is never sent alone by accident. If the helper is not
running (or you're on iPhone/Safari), the button shows guidance and the
manual flow below is unchanged; **Export round file** + the helper's CLI
mode is the path for sending from a phone-composed round on the Mac.

**On this Mac, open the app from the helper itself:
<http://127.0.0.1:17654>** — the helper serves the app same-origin as its
API, so Post-to-all and schedules work with no CORS/Local Network Access
block. (From the public GitHub Pages `https://` address, Chrome blocks
calls to `127.0.0.1` outright; that tab can only use the manual flow
until you switch to the `127.0.0.1:17654` tab. The helper auto-starts at
login via launchd; if it is down, `./auto-poster/install-service.sh`
reinstalls/restarts it.)

Honest limits: automation breaks Meta's rules and can get the account
checkpointed/restricted (the 30s pace across every ticked group raises
that risk; the run stops on any security check, and groups you manage
first are safest); groups with post approval hold submissions as pending; Facebook
page changes can break the helper's composer steps until locators are
updated. Full details: [`auto-poster/README.md`](auto-poster/README.md).

### Scheduled posts (save now, publish later — fires even if the tab closes)

In the Queue tab under **Scheduled posts**: tick groups → compose
post/link (+ media) → pick **Publish at** → **Save schedule**. Save as
many as you like; each snapshots the current post, groups, and media.
At save time the app registers the schedule **and its media bytes** with
the desktop helper, which persists them on disk
(`auto-poster/results/schedules.json`) and fires **by itself** at the
chosen time (same 30s pacing and live/test mode; with a batch cap
configured it sends chunk-by-chunk, by default every snapshotted group
in one run). The tab syncs the row's status/results back next time it
is open. If the helper is unreachable at save time the schedule falls
back to tab-owned with a loud warning (see limits). Rows offer **Post now**,
**Edit time**, and **Cancel/Delete** (all also update the helper copy);
failed schedules show the reason and can be retried with **Post now**
once fixed. "Start new round" also deregisters every helper schedule.

Honest limits of scheduling:

- **Helper-owned schedules need this Mac awake/on** at the due time (the
  helper is a launchd service — `./auto-poster/install-service.sh` —
  auto-starting at login). If the Mac was off/asleep more than 6 hours
  past the due time, the schedule **fails loudly** ("missed") instead of
  posting hours/days late on wake; within 6 hours it fires when the Mac
  wakes. Nothing ever posts silently many-hours late.
- **Tab-owned fallback** (only when the helper was down at save time,
  and the app says so): the schedule lives in this browser, fires only
  while this tab stays open, and if the tab was closed through the due
  time the row becomes **Overdue** for you to Post now or retime.
- “Start new round” also removes all saved schedules (it says how many
  in the confirmation), so a stale snapshot can never re-post later.
- The helper's `dryRun` setting governs scheduled firings too: with
  test mode on, a due schedule fills composers and screenshots them but
  posts nothing, exactly like a manual test send.

## Important limits (by design)

- **No password handling. Automated posting only via the opt-in desktop
  helper.** The optional login above uses Facebook's own dialog — this
  app never sees or stores your password. Facebook does not allow
  member-only groups to be posted to silently by an app, and accounts get
  flagged for mass automation. In the manual flow you always tap Post
  yourself in Facebook. The desktop helper (above) is the deliberate
  exception: it automates that tap in your own browser session, breaks
  Meta's automation rules, and carries account-restriction risk — it
  ships in dry-run test mode and its README spells out the limits.
- **Media is a reference, not an upload.** A browser app cannot put
  your photos/videos into Facebook's picker (and video does not paste
  reliably from a clipboard). The thumbnails in Compose show you in
  order which files to re-select in Facebook. Facebook allows one
  video per post, so attach one video per group.
- **Link posts:** when you paste a link into a group, Facebook
  previews it (works best for video/page links). A direct image-file
  URL may paste as plain text — in that case attach the photo in
  Facebook as usual.
- **Everything stays on this device/browser.** Groups, progress, and
  media copies are stored in this browser's local storage/IndexedDB.
  They do not sync between browsers or devices, and clearing browser
  data deletes them. Use **Delete saved photos/videos** in the Queue
  tab to remove the media copies when a round is done.
- **Privacy / terms / data deletion pages:** `privacy.html`,
  `terms.html`, and `data-deletion.html` (linked in the app footer when
  deployed) — the URLs to enter in the Meta app's Basic settings
  (`https://anonymousashlee.github.io/facebook-group-poster/privacy.html`,
  `https://anonymousashlee.github.io/facebook-group-poster/terms.html`,
  and `https://anonymousashlee.github.io/facebook-group-poster/data-deletion.html`),
  with `icons/icon-1024.png` for the 1024×1024 app icon. Meta requires
  the Terms URL (with the other Basic fields) to switch an app to
  Live; without it the login dialog reports the app as not active.

## Run it locally

Serve the folder over HTTP (clipboard and storage need a secure
context; `localhost` counts, opening the files directly may not):

```bash
cd FacebookGroupPoster
python3 -m http.server 8000
```

Then open <http://localhost:8000> in your browser (works in desktop
browsers and iPhone Safari).

## Put it on your iPhone home screen

Deploy it (below) so it has an `https://` address, open that address
in Safari on your iPhone, tap Share → **Add to Home Screen**. It then
launches like an app, full-screen, with its own icon.

## Deploy (free static hosting, no build step)

The app is plain static files: `index.html`, `styles.css`, `app.js`,
`group-utils.js`, `manifest.webmanifest`, and `icons/`. Host the
folder's contents as-is:

- **Netlify Drop:** go to <https://app.netlify.com/drop> and drag the
  project folder onto the page. You get an `https://` URL in seconds.
- **Vercel:** run `npx vercel` inside the folder (or import the repo
  at vercel.com) — accept the defaults; no framework/build settings
  are needed because there is no build step.
- **GitHub Pages:** push this folder to a GitHub repo, then enable
  Settings → Pages with the branch/folder containing `index.html`.

## Tests

Pure helper logic (group-link parsing, post-text/link composing,
state normalisation, queue progress) is covered by Node's built-in
test runner — no dependencies to install:

```bash
node --test tests/group-utils.test.mjs
```

Browser behaviour (compose/groups/queue flows, clipboard chains,
the fake-Facebook-SDK login/sync edge cases, persistence, and the
390px layout check) is covered by a headless-Chrome harness that
needs Google Chrome installed (the scripts expect it at
`/Applications/Google Chrome.app`):

```bash
node tests/browser/interact-verify.mjs
node tests/browser/cdp-verify.mjs
```

Helper logic (runner/store/bridge/media) is covered by its own suite —
see `auto-poster/README.md`:

```bash
cd auto-poster && npm test
```

## Verification checklist

Automated/headless checks (run by the developer):

- [x] `node --test tests/group-utils.test.mjs` passes.
- [x] App serves over HTTP with all assets returning 200.
- [x] Fresh load renders with no JavaScript errors (Compose tab,
      empty Groups/Queue states visible).
- [x] Mobile viewport (390px) shows all three tabs without
      horizontal scrolling.
- [x] Welcome checks: panel visible on fresh load, a failed dismiss
      save keeps it with the failure toast, dismissal persists across
      reloads, clearing state brings it back, Login with no App ID
      routes to Groups setup with focus, and a saved-App-ID login
      dismisses it even when the sync returns 0 groups.
- [x] Headless Chrome interaction checks at 390px emulation:
      corrupt-storage boot, draft and media persistence across
      reload, garbage group rejected / valid group added, queue
      progress + fallback link, mark Posted, mid-round reload,
      Reset round, Delete saved media — all pass, no JS errors.
- [x] Polish checks: draft flushes on pagehide (no debounce tail
      loss), welcome with an invalid saved App ID routes to Groups
      setup, queue card "Group n of N", media filename captions,
      40px media-remove targets, one toast naming every skipped
      picker file, one-video hint shown with the first video, and
      the delay hint is not a live region.

Checks to run in your real browser + Facebook app (cannot be
automated here):

- [ ] Compose text + link + 1 photo + 1 video, reload the page:
      draft and thumbnails are still there.
- [ ] Link-only post (empty text + a photo/video link): Copy puts
      just the link on the clipboard. Copy with both empty shows
      guidance instead of copying nothing.
- [ ] Add groups via a full URL, a slug URL, a bare id, and a garbage
      string (the last should be rejected with a message).
- [ ] Queue round: Copy only; Publish (in Facebook: paste, attach
      media, post, return); mark Posted / Pending / Skipped and watch
      progress update; reload mid-round and resume; Reset round;
      Delete saved photos/videos.
- [ ] On iOS Safari: Publish opens the Facebook app; if a popup
      is ever blocked, the "Open group in Facebook" button works.
- [ ] Create your Meta app, add all redirect URIs above, complete
      Settings → Basic (privacy/terms/data-deletion URLs + icon) and
      switch it to Live — or stay in Development only as an app
      Administrator — then paste the App ID, reload — it should
      still be there.
- [ ] Connect Facebook (grant on Facebook's dialog), tap Sync now
      and read the result line — including the "Facebook API
      returned 0 groups" case, where your existing groups below
      must remain untouched.
- [ ] Fresh profile (clear site data): the welcome panel shows →
      Continue manually hides it across reloads → clear site data
      again → Login with Facebook from the welcome reaches
      Facebook's dialog after App-ID setup.
- [ ] Reload with Auto-sync on (syncs once, no popup); Disconnect —
      status returns to Not connected and the session token is gone.
- [ ] Run the bookmarklet on the real Your Groups page (desktop
      Chrome first): the imported count should match the visible
      group list, and every group appears ticked in the app.
- [ ] Join a test group, re-run the sync — it appears; leave a test
      group, re-run — it shows “Not in last import” and unticked,
      with any queue mark preserved.
- [ ] Try the iPhone Safari bookmarklet path (or the paste
      fallback) and confirm the same merged result.
- [ ] Auto-poster dry-run on 2 groups: helper screenshots show the filled
      composer (text/link/media), nothing is posted, app says “test run”.
- [ ] Auto-poster live on 2 groups you manage: posts appear (or sit in
      pending approval), app marks match reality.
- [ ] Auto-poster photo post and link-only post (2 groups each).
- [ ] Mixed media via folder mode: one HEIC photo and one >25 MB phone
      video; confirm conversion/upload, and that the app button blocks
      oversize with folder guidance instead of sending text alone.
- [ ] Batch cap + cooldown (optional config): with `maxGroupsPerRun`
      small and `cooldownSec` set, a capped run sends the first chunk
      only, an immediate live resend is blocked by the cooldown, then
      the next chunk sends after it expires. Defaults (no cap, no
      cooldown): one run posts to every ticked group, 30s apart.
- [ ] Recovery drill: close the app tab / restart the helper mid-run,
      reopen — marks reconcile with no duplicate posts; cancel drill
      stops after the current group.
- [ ] Scheduled dry-run: save a schedule ~2 minutes out for 2 groups
      (helper in test mode) — it fires untouched even with the tab
      closed, screenshots show the filled composer, nothing posts,
      row shows Done when the tab next syncs.
- [ ] Scheduled live on 2 groups you manage: post appears (or sits in
      pending approval) at the chosen time without touching anything.
- [ ] Overdue drill: save a schedule, close the tab past its time,
      reopen — row shows Overdue and nothing posted; Post now sends it.
- [ ] Two schedules back-to-back fire in time order; deleting the saved
      media before a due time fails that schedule with the filename and
      posts nothing.
