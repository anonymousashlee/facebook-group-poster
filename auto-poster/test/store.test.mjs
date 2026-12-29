import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createResultStore } from '../src/store.js';

function tmpStore(t) {
  const dir = mkdtempSync(join(tmpdir(), 'fgp-store-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return createResultStore(dir);
}

test('store round-trips beginRun, markStarted, appendResult', (t) => {
  const store = tmpStore(t);
  store.beginRun('run-1', { groups: 2 });
  store.markStarted('run-1', '111');
  store.appendResult('run-1', { fbId: '111', outcome: 'posted', at: 't1' });
  const last = store.loadLastRun();
  assert.equal(last.runId, 'run-1');
  assert.deepEqual(last.started, ['111']);
  assert.deepEqual(last.results, [{ fbId: '111', outcome: 'posted', at: 't1' }]);
});

test('loadLastRun is null before any run', (t) => {
  const store = tmpStore(t);
  assert.equal(store.loadLastRun(), null);
  assert.deepEqual(store.reconcileInterrupted(), []);
});

test('reconcileInterrupted skips dry-run runs (no Post was ever clicked)', (t) => {
  const store = tmpStore(t);
  store.beginRun('run-dry', { dryRun: true });
  store.markStarted('run-dry', '111');
  assert.deepEqual(store.reconcileInterrupted(), []);
  assert.equal(store.loadLastRun().results.length, 0);
});

test('lastLiveEndAt persists across store instances (cooldown survives restart)', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'fgp-store-cd-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const a = createResultStore(dir);
  assert.equal(a.getLastLiveEndAt(), 0);
  a.setLastLiveEndAt(123456789);
  const b = createResultStore(dir);
  assert.equal(b.getLastLiveEndAt(), 123456789);
});

test('reconcileInterrupted reports started-without-result as uncertain/interrupted, excludes completed, idempotent', (t) => {
  const store = tmpStore(t);
  store.beginRun('run-2', {});
  store.markStarted('run-2', '111');
  store.markStarted('run-2', '222');
  store.appendResult('run-2', { fbId: '111', outcome: 'posted', at: 't1' });
  const rows = store.reconcileInterrupted();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].fbId, '222');
  assert.equal(rows[0].outcome, 'uncertain');
  assert.equal(rows[0].reason, 'interrupted');
  assert.equal(typeof rows[0].at, 'string');
  // Persisted: a second reconcile finds nothing new, and the row is in results.
  assert.deepEqual(store.reconcileInterrupted(), []);
  assert.equal(store.loadLastRun().results.length, 2);
});
