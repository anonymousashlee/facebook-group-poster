# Facebook Group Auto-Poster (desktop helper)

Posts one composed post/link (+ photos/video) to all ticked groups in one
paced run, from a headed Chrome window on this Mac that is logged into
Facebook as you. The web app sends it the round over a localhost bridge;
results come back into the app's queue marks.

## Risks — read this first

- **This breaks Meta's automation rules.** Automated posting can get the
  account checkpointed or restricted, especially the same post sent to many
  groups. Fixed 30-second start-to-start pacing with no default batch cap
  posts to every ticked group in one run — that pace raises checkpoint and
  restriction risk; stop-on-security-check limits the damage but does not
  remove it. Start with groups you manage, small batches, and read-only
  dry-runs (set `dryRun: true` for test mode).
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
| `intervalSec` | 30 | Seconds between group post **starts** (work time counts toward it; legacy `delayMinSec` is accepted as this value) |
| `maxGroupsPerRun` | 100000 | Chunk size per run (default: every ticked group in one run) |
| `cooldownSec` | 0 | Wait between live runs (0 disables; dry-runs exempt) |
| `dryRun` | true | **Test mode: fills composers, posts nothing.** Set `false` only after dry-run checks pass. This Mac's `config.json` is live (`false`) |
| `mediaMaxBytes` | 26214400 | Per-file cap for app-button sends (25 MiB; folder mode below is uncapped) |

`config.json` is gitignored and local to this Mac. Invalid JSON or values
fail loudly at startup/start of run with the field named.

## Always-on service (recommended on this Mac)

```bash
./install-service.sh              # launchd: starts at login, restarts on crash
./install-service.sh --uninstall  # remove it
```

Logs go to `results/helper.log` / `results/helper.err.log`. With the
service installed you never start the helper by hand: the app button
Post now works any time, and schedules saved in the app are registered
with the helper (persisted in `results/schedules.json` with their media)
and fire at their due time **even if the browser tab is closed**. A
schedule the Mac slept through by more than 6 hours fails loudly
("missed") instead of posting late on wake. If the helper is down at
save time, the app says the schedule is tab-only (fires only while the
tab stays open).

## Run it (app button, recommended)

1. Start the helper (or install the service above and skip this):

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
   npm run run -- --round ~/Downloads/round.json --media-dir ~/Pictures/post-media --live --interval 30
   ```

   HEIC/HEIF photos are converted to JPEG automatically (macOS `sips`);
   MOV/MP4 pass through. One video per post (Facebook's rule). Originals
   are never modified or deleted. If a listed file is missing from the
   folder, the CLI stops **before posting anything** (deliberate
   fail-fast — never a silent text-only send); fix the folder and re-run.
   CLI mode does not write back into the app — mark groups manually from
   its printed results.

Scheduled posts are registered with this helper at save time (see
"Always-on service" above): the bridge persists and fires them itself.
Tab-owned fallback only if the helper was unreachable when saving.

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
