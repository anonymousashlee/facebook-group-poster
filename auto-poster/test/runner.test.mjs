import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createResultStore } from '../src/store.js';
import { runRound, randomDelaySec } from '../src/runner.js';
import { loadConfig } from '../src/config.js';

const GROUP = (fbId) => ({ uid: 'u' + fbId, fbId, name: 'G' + fbId, url: 'https://www.facebook.com/groups/' + fbId + '/' });
const ROUND = (ids) => ({ version: 1, text: 'Hi', link: '', composed: 'Hi', groups: ids.map(GROUP), media: [] });

function setup(t, scripted) {
  const dir = mkdtempSync(join(tmpdir(), 'fgp-runner-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = createResultStore(dir);
  const visited = [];
  const delays = [];
  const events = [];
  const origMark = store.markStarted.bind(store);
  store.markStarted = (runId, fbId) => { events.push('start:' + fbId); return origMark(runId, fbId); };
  const origAppend = store.appendResult.bind(store);
  store.appendResult = (runId, r) => { events.push('result:' + r.fbId + ':' + r.outcome); return origAppend(runId, r); };
  const config = loadConfig({ delayMinSec: 45, delayMaxSec: 90, maxGroupsPerRun: 5, cooldownSec: 0 });
  const deps = {
    store,
    sleep: async (ms) => { delays.push(ms); },
    random: () => 0.5,
    nowIso: () => '2026-12-29T00:00:00.000Z',
    signal: { cancelled: false },
    onProgress: () => {},
    sessionFactory: async () => ({
      async postToGroup(group) {
        visited.push(group.fbId);
        events.push('visit:' + group.fbId);
        return scripted[group.fbId] || { outcome: 'posted' };
      },
      async close() {},
    }),
  };
  return { store, visited, delays, events, config, deps };
}

test('randomDelaySec midpoint and bounds', () => {
  assert.equal(randomDelaySec({ delayMinSec: 45, delayMaxSec: 90 }, () => 0.5), 67.5);
  assert.equal(randomDelaySec({ delayMinSec: 45, delayMaxSec: 90 }, () => 0), 45);
  assert.equal(randomDelaySec({ delayMinSec: 45, delayMaxSec: 90 }, () => 1), 90);
});

test('cap: visits first N, skipped-cap rows for the rest', async (t) => {
  const { visited, config, deps } = setup(t, {});
  config.maxGroupsPerRun = 2;
  const out = await runRound(ROUND(['111', '222', '333']), config, deps);
  assert.deepEqual(visited, ['111', '222']);
  assert.equal(out.state, 'done');
  assert.equal(out.results.length, 3);
  assert.deepEqual(out.results[2], { fbId: '333', outcome: 'skipped-cap', at: '2026-12-29T00:00:00.000Z' });
});

test('delay applied between visits only', async (t) => {
  const { delays, config, deps } = setup(t, {});
  await runRound(ROUND(['111', '222', '333']), config, deps);
  assert.deepEqual(delays, [67500, 67500]);
});

test('checkpoint aborts: later groups unvisited and get no rows', async (t) => {
  const { visited, config, deps } = setup(t, { '222': { outcome: 'failed', reason: 'checkpoint' } });
  const out = await runRound(ROUND(['111', '222', '333']), config, deps);
  assert.deepEqual(visited, ['111', '222']);
  assert.equal(out.state, 'aborted');
  assert.deepEqual(out.results.map((r) => r.fbId), ['111', '222']);
  assert.equal(out.results[1].reason, 'checkpoint');
});

test('cancel between groups stops before next visit', async (t) => {
  const { visited, config, deps } = setup(t, {});
  deps.onProgress = (r) => { if (r.fbId === '111') deps.signal.cancelled = true; };
  const out = await runRound(ROUND(['111', '222']), config, deps);
  assert.deepEqual(visited, ['111']);
  assert.equal(out.state, 'cancelled');
});

test('store marks started before the visit outcome', async (t) => {
  const { events, config, deps } = setup(t, {});
  await runRound(ROUND(['111']), config, deps);
  assert.deepEqual(events, ['start:111', 'visit:111', 'result:111:posted']);
});

test('sessionFactory failure does not clobber the previous run state', async (t) => {
  const { store, config, deps } = setup(t, {});
  store.beginRun('old-run', {});
  store.markStarted('old-run', '999');
  deps.sessionFactory = async () => { throw new Error('browser launch failed'); };
  const out = await runRound(ROUND(['111']), config, deps);
  assert.equal(out.state, 'error');
  const last = store.loadLastRun();
  assert.equal(last.runId, 'old-run');
  assert.deepEqual(last.started, ['999']);
});

test('loadConfig defaults shotDir under resultsDir', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'fgp-config-shot-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const c = loadConfig({ resultsDir: join(dir, 'results') }, { configPath: join(dir, 'absent.json') });
  assert.equal(c.shotDir, join(dir, 'results', 'shots'));
});

test('loadConfig reads config.json when present (below explicit overrides)', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'fgp-config-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { writeFileSync } = await import('node:fs');
  const p = join(dir, 'config.json');
  writeFileSync(p, JSON.stringify({ dryRun: false, maxGroupsPerRun: 9, delayMinSec: 10 }));
  const c = loadConfig({}, { configPath: p });
  assert.equal(c.dryRun, false);
  assert.equal(c.maxGroupsPerRun, 9);
  assert.equal(c.delayMinSec, 10);
  assert.equal(c.delayMaxSec, 90); // untouched default survives
  const overridden = loadConfig({ maxGroupsPerRun: 3 }, { configPath: p });
  assert.equal(overridden.maxGroupsPerRun, 3);
  const isolatedDir = mkdtempSync(join(tmpdir(), 'fgp-config-iso-'));
  t.after(() => rmSync(isolatedDir, { recursive: true, force: true }));
  assert.equal(loadConfig({}, { configPath: join(isolatedDir, 'absent.json') }).dryRun, true);
});

test('loadConfig defaults and validation', () => {
  const c = loadConfig({}, { configPath: join(tmpdir(), 'fgp-no-such-config.json') });
  assert.equal(c.port, 17654);
  assert.equal(c.delayMinSec, 45);
  assert.equal(c.delayMaxSec, 90);
  assert.equal(c.maxGroupsPerRun, 5);
  assert.equal(c.cooldownSec, 60);
  assert.equal(c.dryRun, true);
  assert.equal(c.mediaMaxBytes, 26214400);
  assert.throws(() => loadConfig({ delayMinSec: 90, delayMaxSec: 45 }), /delayMinSec/);
  assert.throws(() => loadConfig({ maxGroupsPerRun: 0 }), /maxGroupsPerRun/);
  assert.throws(() => loadConfig({ port: 0 }), /port/);
});
