import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { validateRound } from './bridge.js';
import { loadConfig } from './config.js';
import { startKeepAwake } from './keepawake.js';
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
      interval: { type: 'string' },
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
    intervalSec: num(values.interval) ?? num(values['delay-min']),
    port: num(values.port),
  };
}

export async function main(argv = process.argv.slice(2), deps = {}) {
  const args = parseCliArgs(argv);
  const round = JSON.parse(readFileSync(args.roundPath, 'utf8'));
  const overrides = { dryRun: args.dryRun };
  if (args.maxGroups !== undefined) overrides.maxGroupsPerRun = args.maxGroups;
  if (args.intervalSec !== undefined) overrides.intervalSec = args.intervalSec;
  if (args.delayMinSec !== undefined) overrides.delayMinSec = args.delayMinSec;
  if (args.delayMaxSec !== undefined) overrides.delayMaxSec = args.delayMaxSec;
  const config = loadConfig(overrides);
  // Validate before launching any browser or resolving media.
  const reasons = validateRound(round, config);
  if (reasons.length) throw new Error(`invalid round: ${reasons.join(', ')}`);
  const store = deps.store || createResultStore(config.resultsDir);

  const media = await resolveMedia(round, {
    mediaDir: args.mediaDir,
    tmpDir: join(config.resultsDir, 'tmp'),
  });
  config.mediaPaths = media.paths;

  const keepAwake = args.dryRun ? null : startKeepAwake();
  try {
    const baseFactory = deps.sessionFactory || (async () => {
      const { createPosterSession } = await import('./poster.js');
      return createPosterSession({ profileDir: config.profileDir });
    });
    // Honor ensureLoggedIn===false for every factory: a session that ends
    // the login wait logged-out must never visit a group.
    const sessionFactory = async () => {
      const session = await baseFactory();
      if (session && typeof session.ensureLoggedIn === 'function') {
        const loggedIn = await session.ensureLoggedIn();
        if (loggedIn === false) {
          const e = new Error('login-required: not logged in to Facebook in the helper browser');
          e.code = 'login-required';
          throw e;
        }
      }
      return session;
    };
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
