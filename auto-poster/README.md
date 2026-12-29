# Facebook Group Auto-Poster (desktop helper)

Posts one composed post/link (+ photos/video) to all ticked groups in one
paced run, from a headed Chrome window on this Mac that is logged into
Facebook as you. The web app sends it the round over a localhost bridge;
results come back into the app's queue marks.

## Risks — read this first

- **This breaks Meta's automation rules.** Automated posting can get the
  account checkpointed or restricted, especially the same post sent to many
  groups. Slow pacing (default 45–90s between groups), a 5-group default
  batch cap, and stop-on-security-check reduce the risk; they do not remove
  it. Start with groups you manage, small batches, and read-only dry-runs.
- The helper never sees or stores your password. You log in on facebook.com
  in the helper's own Chrome window; the session lives in
  `.poster-profile/` on this Mac. **Never commit, copy, or share that
  folder** — it is a logged-in browser profile. It is gitignored.
- No stealth tricks, CAPTCHA solving, or evasion. If Facebook shows a
  security check, the run stops with a screenshot instead of fighting it.
- Groups with post approval will hold submissions as pending; the helper
  reports *submitted*, and the app marks those “Pending approval” for you
  to verify in Facebook.

## Install

Requires Node ≥ 20 on macOS.

```bash
cd auto-poster
npm install
npx playwright install chromium   # skip if it should use installed Chrome
```

The helper tries your installed Google Chrome first, then the bundled
Chromium from Playwright. Either works; login happens in whichever window
opens.

## Configure

```bash
cp config.example.json config.json
```

| Key | Default | Meaning |
|---|---|---|
| `port` | 17654 | Bridge port on 127.0.0.1 (app button uses the same default) |
| `delayMinSec` / `delayMaxSec` | 45 / 90 | Random gap between groups |
| `maxGroupsPerRun` | 5 | Chunk size per run (re-send for the next chunk) |
| `cooldownSec` | 60 | Wait between live runs (0 disables; dry-runs exempt) |
| `dryRun` | true | **Test mode: fills composers, posts nothing.** Set `false` only after dry-run checks pass |
| `mediaMaxBytes` | 26214400 | Per-file cap for app-button sends (25 MiB; folder mode below is uncapped) |

`config.json` is gitignored and local to this Mac. Invalid JSON or values
fail loudly at startup/start of run with the field named.

## Run it (app button, recommended)

1. Start the helper and leave its terminal open:

   ```bash
   npm start
   ```

   It prints `auto-poster bridge listening on http://127.0.0.1:17654`.
   Keep the Mac awake while a run is active (don't close the lid).

2. First ever send: the helper's Chrome window opens at facebook.com.
   Log in there yourself (including any 2FA prompt). The helper waits up
   to 10 minutes for login, then continues. Later sends reuse the saved
   session.

3. In the web app → **Queue** tab: tick groups, compose the post, press
   **Send to auto-poster**. Watch progress in the status line; marks
   (Posted / Pending / Failed reasons) appear in the queue list. Closing
   the app tab mid-run loses nothing — reopen the Queue tab and results
   reconcile from the helper's disk log. **Stop run** finishes the current
   group, then halts.

With `dryRun: true` a send is a test run: composers are filled and
screenshotted (`results/shots/`), nothing is posted, and the app says so.

## Run it (folder mode, for big phone videos)

The app button caps files at 25 MiB. For larger videos (the normal case
for phone clips), send from files on disk instead:

1. In the app, tap **Export round file** (gets `round.json` in Downloads).
2. Put the original photos/videos in a folder (e.g. AirDrop them to
   `~/Pictures/post-media`), keeping the same filenames shown in Compose.
3. Run a test first, then live:

   ```bash
   npm run run -- --round ~/Downloads/round.json --media-dir ~/Pictures/post-media --dry-run
   npm run run -- --round ~/Downloads/round.json --media-dir ~/Pictures/post-media --live --delay-min 45 --delay-max 90 --max-groups 5
   ```

   HEIC/HEIF photos are converted to JPEG automatically (macOS `sips`);
   MOV/MP4 pass through. One video per post (Facebook's rule). Originals
   are never modified or deleted. If a listed file is missing from the
   folder, the CLI stops **before posting anything** (deliberate
   fail-fast — never a silent text-only send); fix the folder and re-run.
   CLI mode does not write back into the app — mark groups manually from
   its printed results.

Scheduled posts are app-side (saved in the browser, fired by the open
tab through this bridge) — the helper itself is unchanged and needs no
schedule configuration.

## Results and screenshots

- `results/results-<runId>.jsonl` — one JSON line per group outcome,
  written before the next group starts (survives crashes/restarts).
- `results/run-state.json` — last run's started groups; a group caught
  mid-post by a crash comes back as “uncertain — interrupted” and is
  marked Pending approval in the app, never auto-resent.
- `results/shots/` — screenshots for failed/uncertain/dry-run groups.

## Behaviour notes

- Checkpoint, login wall, or rate-limit text at any point aborts the whole
  run immediately; later groups are untouched and can be resent.
- A group whose composer can't be found fails that one group; the run
  continues with the next.
- Oversize (>25 MiB) files block the app-button send with guidance to use
  folder mode — text is never silently sent alone.
- Live runs keep the Mac awake via `caffeinate` automatically (both CLI
  and bridge mode spawn it for the run's duration). Still don't close the
  lid mid-run — lid-close sleeps the Mac regardless.

## Tests

```bash
npm test   # node --test test/*.test.mjs (poster tests drive a synthetic composer)
```

Live-Facebook verification (dry-run → 2 managed groups → batches) is the
manual checklist in the main README — automated tests use a fake composer
and never touch your account.
