# Facebook Group Poster

Compose a post once — text, a link to share, and/or photos/videos — then
step through your Facebook groups one by one. For each group the app
copies your post and opens the group; you paste, attach the same
photos/video, and tap **Post** in Facebook. Back in the app you mark
the group Posted, Pending approval, or Skipped, and it moves to the
next group. Progress is saved, so you can stop and resume any time.

For the groups **you are a member of** (not just groups you admin).

## How it works

1. **Compose** — Write your text (optional), paste a photo/video/page
   link to share (optional; may be the whole post), and/or add up to
   10 photos/videos. Picked media are shown as ordered thumbnails.
2. **Groups** — Paste each Facebook group link (or its id), give it a
   name if you like, and tick the groups to include in this round.
3. **Queue** — Tap **Copy & open group**. The post text (plus your
   link) goes to the clipboard and the group opens in Facebook.
   Paste it, attach the same photos/video, and post. Return here and
   tap **Posted**, **Pending approval**, or **Skipped**. A suggested
   wait between groups (30s by default, changeable) is shown as a
   hint — it never locks you out.

## Connect Facebook (optional)

The Groups tab has a **Connect Facebook** card. It logs you in with
Facebook (in Facebook's own dialog — this app never sees your
password) and syncs groups via the Graph API into the same list:

1. Create a free app at [developers.facebook.com](https://developers.facebook.com)
   (My Apps → Create App), logged in as you.
2. Add the **Facebook Login** product, then set **Valid OAuth
   Redirect URIs** to exactly these, one per line:
   - `https://anonymousashlee.github.io/facebook-group-poster/`
   - `http://localhost:8000/`
3. Paste the app's **App ID** into the card → Save App ID →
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
  groups are untouched. Manual adding below always works.

## Important limits (by design)

- **No password handling and no automated posting.** The optional
  login above uses Facebook's own dialog — this app never sees or
  stores your password. Facebook
  does not allow member-only groups to be posted to silently by an
  app, and accounts get flagged for mass automation. You always tap
  Post yourself in Facebook; the app only sequences and tracks.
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

## Verification checklist

Automated/headless checks (run by the developer):

- [x] `node --test tests/group-utils.test.mjs` passes.
- [x] App serves over HTTP with all assets returning 200.
- [x] Fresh load renders with no JavaScript errors (Compose tab,
      empty Groups/Queue states visible).
- [x] Mobile viewport (390px) shows all three tabs without
      horizontal scrolling.
- [x] Headless Chrome interaction checks at 390px emulation:
      corrupt-storage boot, draft and media persistence across
      reload, garbage group rejected / valid group added, queue
      progress + fallback link, mark Posted, mid-round reload,
      Reset round, Delete saved media — all pass, no JS errors.

Checks to run in your real browser + Facebook app (cannot be
automated here):

- [ ] Compose text + link + 1 photo + 1 video, reload the page:
      draft and thumbnails are still there.
- [ ] Link-only post (empty text + a photo/video link): Copy puts
      just the link on the clipboard. Copy with both empty shows
      guidance instead of copying nothing.
- [ ] Add groups via a full URL, a slug URL, a bare id, and a garbage
      string (the last should be rejected with a message).
- [ ] Queue round: Copy only; Copy & open (in Facebook: paste, attach
      media, post, return); mark Posted / Pending / Skipped and watch
      progress update; reload mid-round and resume; Reset round;
      Delete saved photos/videos.
- [ ] On iOS Safari: Copy & open opens the Facebook app; if a popup
      is ever blocked, the "Open group in Facebook" button works.
- [ ] Create your Meta app, add both redirect URIs above, paste the
      App ID, reload — it should still be there.
- [ ] Connect Facebook (grant on Facebook's dialog), tap Sync now
      and read the result line — including the "returned 0 groups"
      case, where your manual groups must remain untouched.
- [ ] Reload with Auto-sync on (syncs once, no popup); Disconnect —
      status returns to Not connected and the session token is gone.
