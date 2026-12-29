import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { loadConfig } from './config.js';
import { resolveMedia } from './media.js';
import { runRound } from './runner.js';
import { createResultStore } from './store.js';

export function parseCliArgs(argv = []) {
  const { values } = parseArgs({
    args: argv,
    options: {
      round: { type: 'string' },
      'media-dir': { type: 'string' },
      'dry-run': { type: 'boolean' },
      live: { type: 'boolean' },
      'max-groups': { type: 'string' },
      'delay-min': { type: 'string' },
      'delay-max': { type: 'string' },
      port: { type: 'string' },
      help: { type: 'boolean' },
    },
    allowPositionals: false,
  });
  if (values.help || !values.round) {
    throw new Error('--round <file> is required (add --live to actually post; default is dry-run)');
  }
  const num = (v) => (v === undefined ? undefined : Number(v));
  return {
    roundPath: values.round,
    mediaDir: values['media-dir'],
    dryRun: values['dry-run'] ? true : values.live ? false : true,
    maxGroups: num(values['max-groups']),
    delayMinSec: num(values['delay-min']),
    delayMaxSec: num(values['delay-max']),
    port: num(values.port),
  };
}

function startKeepAwake() {
  try {
    const child = spawn('caffeinate', ['-i'], { stdio: 'ignore' });
    child.on('error', () => {});
    return child;
  } catch {
    return null;
  }
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const args = parseCliArgs(argv);
  const round = JSON.parse(readFileSync(args.roundPath, 'utf8'));
  const overrides = { dryRun: args.dryRun };
  if (args.maxGroups !== undefined) overrides.maxGroupsPerRun = args.maxGroups;
  if (args.delayMinSec !== undefined) overrides.delayMinSec = args.delayMinSec;
  if (args.delayMaxSec !== undefined) overrides.delayMaxSec = args.delayMaxSec;
  const config = loadConfig(overrides);
  const store = deps.store || createResultStore(config.resultsDir);

  const media = await resolveMedia(round, {
    mediaDir: args.mediaDir,
    tmpDir: join(config.resultsDir, 'tmp'),
  });
  config.mediaPaths = media.paths;

  const keepAwake = args.dryRun ? null : startKeepAwake();
  try {
    const sessionFactory = deps.sessionFactory || (async () => {
      const { createPosterSession } = await import('./poster.js');
      const session = await createPosterSession({ profileDir: config.profileDir });
      await session.ensureLoggedIn();
      return session;
    });
    const out = await runRound(round, config, {
      store,
      sessionFactory,
      onProgress: (row) => {
        console.log(`${row.fbId}: ${row.outcome}${row.reason ? ' (' + row.reason + ')' : ''}`);
      },
    });
    console.log(`run ${out.runId}: ${out.state}${out.message ? ' — ' + out.message : ''}`);
    const failed = out.results.some((r) => r.outcome === 'failed');
    return out.state === 'done' && !failed ? 0 : 1;
  } finally {
    await media.cleanup().catch(() => {});
    if (keepAwake) { try { keepAwake.kill(); } catch { /* best effort */ } }
  }
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  main()
    .then((code) => { process.exitCode = code; })
    .catch((e) => { console.error(String((e && e.message) || e)); process.exitCode = 1; });
}
