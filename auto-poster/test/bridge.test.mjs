import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.js';
import { createResultStore } from '../src/store.js';
import { createBridge, createBridgeState } from '../src/bridge.js';

let tmp, store, config, bridge, base, visited, scripted;

const ROUND = (ids, extra = {}) => ({
  version: 1, text: 'Hi', link: '', composed: 'Hi',
  groups: ids.map((fbId) => ({ uid: 'u' + fbId, fbId, name: 'G' + fbId, url: 'https://www.facebook.com/groups/' + fbId + '/' })),
  media: [],
  ...extra,
});

async function postRound(round, headers = {}) {
  return fetch(base + '/round', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(round),
  });
}

async function waitDone() {
  for (let i = 0; i < 100; i++) {
    const r = await fetch(base + '/status');
    const s = await r.json();
    if (s.state !== 'running') return s;
    await new Promise((res) => setTimeout(res, 20));
  }
  throw new Error('run did not finish');
}

before(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'fgp-bridge-'));
  store = createResultStore(join(tmp, 'results'));
  config = loadConfig({ intervalSec: 0, delayMinSec: 0, delayMaxSec: 0, cooldownSec: 60, dryRun: true, resultsDir: join(tmp, 'results'), profileDir: join(tmp, 'profile') });
  bridge = createBridge({
    config,
    store,
    keepAwakeFactory: () => null,
    sessionFactory: async () => ({
      async postToGroup(group) {
        visited.push(group.fbId);
        const s = scripted[group.fbId];
        if (typeof s === 'function') return s();
        return s || { outcome: 'posted' };
      },
      async close() {},
    }),
    runnerDeps: { sleep: async () => {} },
  });
  const { port } = await bridge.listen(0);
  base = `http://127.0.0.1:${port}`;
});

after(async () => {
  await bridge.close();
  rmSync(tmp, { recursive: true, force: true });
});

beforeEach(() => { visited = []; scripted = {}; });

test('health shape with cooldown 0 initially', async () => {
  const r = await fetch(base + '/health');
  assert.equal(r.status, 200);
  const h = await r.json();
  assert.equal(h.ok, true);
  assert.equal(h.config.intervalSec, 0);
  assert.equal(h.config.cooldownSec, 60);
  assert.equal(h.config.dryRun, true);
  // No live run has happened in this process yet (dry-run default), so 0.
  assert.equal(h.cooldownRemainingSec, 0);
  assert.equal(h.runActive, false);
});

test('round happy path: 202, poll to done, results match', async () => {
  scripted = { '222': { outcome: 'pending' } };
  const r = await postRound(ROUND(['111', '222']));
  assert.equal(r.status, 202);
  const accepted = await r.json();
  assert.ok(accepted.runId);
  const status = await waitDone();
  assert.equal(status.state, 'done');
  assert.equal(status.runId, accepted.runId);
  const results = await (await fetch(base + '/results')).json();
  assert.deepEqual(results.results.map((x) => x.fbId + ':' + x.outcome), ['111:posted', '222:pending']);
});

test('second POST while running -> 409', async () => {
  let release;
  const gate = new Promise((res) => { release = res; });
  scripted = { '111': async () => { await gate; return { outcome: 'posted' }; } };
  const p1 = postRound(ROUND(['111', '222']));
  const first = await p1;
  assert.equal(first.status, 202);
  // Wait until the runner is actually inside the gated first group.
  for (let i = 0; i < 100 && visited.length === 0; i++) await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(visited, ['111']);
  const r2 = await postRound(ROUND(['333']));
  assert.equal(r2.status, 409);
  release();
  await waitDone();
});

test('validation failures are 422 with reasons', async () => {
  let r = await postRound(ROUND(['111'], { composed: '', text: '', link: '' }));
  assert.equal(r.status, 422);
  assert.ok((await r.json()).reasons.some((x) => x.includes('composed')));

  r = await postRound(ROUND(Array.from({ length: 201 }, (_, i) => String(i + 1))));
  assert.equal(r.status, 422);

  r = await postRound(ROUND(['111', '111']));
  assert.equal(r.status, 422);
  assert.ok((await r.json()).reasons.some((x) => x.includes('duplicate')));

  r = await postRound(ROUND(['111'], { media: [{ name: 'a.jpg', mime: 'image/jpeg', base64: '!!!not-base64!!!' }] }));
  assert.equal(r.status, 422);
  assert.ok((await r.json()).reasons.some((x) => x.includes('base64')));

  r = await postRound(ROUND(['111'], { media: [{ name: 'big.mov', mime: 'video/quicktime', size: 26214401, base64: 'AAAA' }] }));
  assert.equal(r.status, 422);
  assert.ok((await r.json()).reasons.some((x) => x.includes('media-too-large')));

  r = await postRound({ version: 2, composed: 'x', groups: ROUND(['1']).groups, media: [] });
  assert.equal(r.status, 422);
});

test('CORS: allowed origin gets ACAO, evil origin does not', async () => {
  const ok = await fetch(base + '/health', { headers: { Origin: 'https://anonymousashlee.github.io' } });
  assert.equal(ok.headers.get('access-control-allow-origin'), 'https://anonymousashlee.github.io');
  assert.equal(ok.headers.get('access-control-allow-private-network'), 'true');
  const evil = await fetch(base + '/health', { headers: { Origin: 'https://evil.example' } });
  assert.equal(evil.headers.get('access-control-allow-origin'), null);
});

test('cooldown gate: live run then immediate live resend -> 409 cooldown; dry-run exempt', async () => {
  // config.dryRun is true by default; a live round needs dryRun:false config.
  // This bridge shares config, so flip it for this test and restore after.
  const prev = config.dryRun;
  config.dryRun = false;
  try {
    let r = await postRound(ROUND(['111']));
    assert.equal(r.status, 202);
    await waitDone();
    r = await postRound(ROUND(['222']));
    if (r.status === 202) { await waitDone(); }
    assert.equal(r.status, 409);
    const body = await r.json();
    assert.equal(body.error, 'cooldown');
    assert.ok(body.retryAfterSec > 0 && body.retryAfterSec <= 60);
    const h = await (await fetch(base + '/health')).json();
    assert.ok(h.cooldownRemainingSec > 0);
    // Dry-run round is exempt from the gate.
    config.dryRun = true;
    r = await postRound(ROUND(['222']));
    assert.equal(r.status, 202);
    await waitDone();
  } finally {
    config.dryRun = prev;
  }
});

test('polling /results mid-run does not reconcile the in-flight group', async () => {
  let release;
  const gate = new Promise((res) => { release = res; });
  scripted = { '111': async () => { await gate; return { outcome: 'posted' }; } };
  const r = await postRound(ROUND(['111']));
  assert.equal(r.status, 202);
  for (let i = 0; i < 100 && visited.length === 0; i++) await new Promise((res) => setTimeout(res, 20));
  assert.deepEqual(visited, ['111']);
  const mid = await (await fetch(base + '/results')).json();
  assert.deepEqual(mid.results, [], 'no spurious uncertain row while group is in flight');
  release();
  await waitDone();
  const fin = await (await fetch(base + '/results')).json();
  assert.deepEqual(fin.results.map((x) => x.fbId + ':' + x.outcome), ['111:posted']);
});

test('mutations reject disallowed origins and non-JSON content types', async () => {
  let r = await fetch(base + '/round', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
    body: JSON.stringify(ROUND(['111'])),
  });
  assert.equal(r.status, 403);
  r = await fetch(base + '/round', {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: JSON.stringify(ROUND(['111'])),
  });
  assert.equal(r.status, 415);
  r = await fetch(base + '/cancel', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
    body: '{}',
  });
  assert.equal(r.status, 403);
  r = await fetch(base + '/cancel', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
  assert.equal(r.status, 200);
});

test('concurrent POST during delayed prepareRound -> second is 409; prepare failure releases slot (422)', async () => {
  const dir2 = mkdtempSync(join(tmpdir(), 'fgp-bridge2-'));
  const store2 = createResultStore(join(dir2, 'results'));
  const cfg2 = loadConfig({ delayMinSec: 0, delayMaxSec: 0, cooldownSec: 0, resultsDir: join(dir2, 'results'), profileDir: join(dir2, 'profile') }, { configPath: join(dir2, 'none.json') });
  const visited2 = [];
  let prepareCalls = 0;
  const bridge2 = createBridge({
    config: cfg2,
    store: store2,
    keepAwakeFactory: () => null,
    prepareRound: async () => {
      prepareCalls += 1;
      if (prepareCalls === 1) {
        const e = new Error('media-too-large: big.mov'); e.code = 'media-too-large'; throw e;
      }
      await new Promise((res) => setTimeout(res, 300));
      return { mediaPaths: [], cleanup: async () => {} };
    },
    sessionFactory: async () => ({
      async postToGroup(group) { visited2.push(group.fbId); return { outcome: 'posted' }; },
      async close() {},
    }),
    runnerDeps: { sleep: async () => {} },
  });
  const { port } = await bridge2.listen(0);
  const base2 = `http://127.0.0.1:${port}`;
  const post2 = (round) => fetch(base2 + '/round', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(round) });
  try {
    // Prepare failure: 422 and the slot is released for a retry.
    let r = await post2(ROUND(['111']));
    assert.equal(r.status, 422);
    // Delayed prepare (300ms): second POST during preparation must 409.
    const p1 = post2(ROUND(['111', '222']));
    await new Promise((res) => setTimeout(res, 60));
    const r2 = await post2(ROUND(['333']));
    assert.equal(r2.status, 409, 'second POST during prepare is rejected');
    const first = await p1;
    assert.equal(first.status, 202);
    for (let i = 0; i < 100; i++) {
      const s = await (await fetch(base2 + '/status')).json();
      if (s.state !== 'running') break;
      await new Promise((res) => setTimeout(res, 20));
    }
    assert.deepEqual(visited2, ['111', '222'], 'only the first round visited groups');
    const results = await (await fetch(base2 + '/results')).json();
    assert.deepEqual(results.results.map((x) => x.fbId), ['111', '222']);
  } finally {
    await bridge2.close();
    rmSync(dir2, { recursive: true, force: true });
  }
});

test('helper schedule fires at due time with no app tab involved', async () => {
  const r = await fetch(base + '/schedule', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'sch-test-1', scheduledAt: new Date(Date.now() - 1000).toISOString(), round: ROUND(['111', '222']) }),
  });
  assert.equal(r.status, 200);
  let rec = null;
  for (let i = 0; i < 50; i++) {
    const b = await (await fetch(base + '/schedules')).json();
    rec = b.schedules.find((s) => s.id === 'sch-test-1');
    if (rec && rec.status === 'done') break;
    await new Promise((res) => setTimeout(res, 100));
  }
  assert.equal(rec && rec.status, 'done');
  assert.deepEqual(visited, ['111', '222']);
  const results = await (await fetch(base + '/results')).json();
  assert.deepEqual(results.results.map((x) => x.fbId), ['111', '222']);
});

test('helper schedule delete cancels before due', async () => {
  const r = await fetch(base + '/schedule', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'sch-test-2', scheduledAt: new Date(Date.now() + 400).toISOString(), round: ROUND(['333']) }),
  });
  assert.equal(r.status, 200);
  const del = await fetch(base + '/schedule/sch-test-2', { method: 'DELETE' });
  assert.equal(del.status, 200);
  await new Promise((res) => setTimeout(res, 1300));
  assert.equal(visited.includes('333'), false);
  const b = await (await fetch(base + '/schedules')).json();
  assert.equal(b.schedules.find((s) => s.id === 'sch-test-2').status, 'cancelled');
});

test('helper schedule missed by >6h fails loudly instead of firing late', async () => {
  const r = await fetch(base + '/schedule', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'sch-test-4', scheduledAt: new Date(Date.now() - 7 * 3600 * 1000).toISOString(), round: ROUND(['444']) }),
  });
  assert.equal(r.status, 200);
  let rec = null;
  for (let i = 0; i < 50; i++) {
    const b = await (await fetch(base + '/schedules')).json();
    rec = b.schedules.find((s) => s.id === 'sch-test-4');
    if (rec && rec.status === 'failed') break;
    await new Promise((res) => setTimeout(res, 100));
  }
  assert.equal(rec && rec.status, 'failed');
  assert.match(rec.failReason || '', /missed/);
  assert.equal(visited.includes('444'), false);
});

test('helper schedule rejects an invalid round', async () => {
  const r = await fetch(base + '/schedule', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'sch-test-3', scheduledAt: new Date(Date.now() + 60000).toISOString(), round: ROUND([]) }),
  });
  assert.equal(r.status, 422);
});

test('static app is served from the helper (same origin) and blocks traversal', async () => {
  const state = createBridgeState();
  const mkRes = () => {
    const r = {
      headers: {},
      statusCode: 0,
      body: '',
      setHeader(k, v) { this.headers[k.toLowerCase()] = String(v); },
      writeHead(c, h) { this.statusCode = c; if (h) for (const [k, v] of Object.entries(h)) this.headers[k.toLowerCase()] = String(v); },
      write(chunk) { this.body += chunk; return true; },
      end(chunk) { if (chunk) this.body += chunk; this.ended = true; },
    };
    return r;
  };
  const handle = async (method, url, headers = {}) => {
    const res = mkRes();
    await bridge.serverHandler({ method, url, headers, on: () => {} }, res);
    return res;
  };

  const index = await handle('GET', '/', { origin: 'http://127.0.0.1:17654' });
  assert.equal(index.statusCode, 200);
  assert.match(index.body, /<html/);
  assert.equal(index.headers['content-type'], 'text/html; charset=utf-8');
  assert.equal(index.headers['cache-control'], 'no-store');
  assert.equal(index.headers['access-control-allow-origin'], '*');

  const js = await handle('GET', '/app.js', { origin: 'http://127.0.0.1:17654' });
  assert.equal(js.statusCode, 200);
  assert.equal(js.headers['content-type'], 'text/javascript; charset=utf-8');
  assert.match(js.body, /AUTO_BRIDGE_URL/);

  const head = await handle('HEAD', '/', { origin: 'http://127.0.0.1:17654' });
  assert.equal(head.statusCode, 200);
  assert.equal(head.body, '');

  const manifest = await handle('GET', '/manifest.webmanifest', { origin: 'http://127.0.0.1:17654' });
  assert.equal(manifest.statusCode, 200);
  assert.equal(manifest.headers['content-type'], 'application/manifest+json; charset=utf-8');
  assert.match(manifest.body, /Facebook Group Poster/);

  const terms = await handle('GET', '/terms.html', { origin: 'http://127.0.0.1:17654' });
  assert.equal(terms.statusCode, 200);
  assert.equal(terms.headers['content-type'], 'text/html; charset=utf-8');
  assert.match(terms.body, /Terms of Service/);

  const icon = await handle('GET', '/icons/icon-192.png', { origin: 'http://127.0.0.1:17654' });
  assert.equal(icon.statusCode, 200);
  assert.equal(icon.headers['content-type'], 'image/png');
  assert.ok(icon.body.length > 0);

  const missing = await handle('GET', '/no-such-page.html', { origin: 'http://127.0.0.1:17654' });
  assert.equal(missing.statusCode, 404);
  assert.equal(JSON.parse(missing.body).error, 'app-not-found');

  for (const evil of ['/..%2f..%2fpackage.json', '/%2e%2e/package.json']) {
    const r = await handle('GET', evil, { origin: 'http://127.0.0.1:17654' });
    assert.equal(r.statusCode, 404);
    assert.equal(JSON.parse(r.body).error, 'app-not-found');
  }

  // Unknown API routes still 404 with the API error shape (static serving
  // only applies to non-/api paths).
  const api = await handle('GET', '/api/does-not-exist', { origin: 'http://127.0.0.1:17654' });
  assert.equal(api.statusCode, 404);
  assert.match(api.body, /not found/i);
});

test('interrupted group appears in GET /results as uncertain/interrupted', async () => {
  store.beginRun('seeded-run', {});
  store.markStarted('seeded-run', '999');
  const r = await fetch(base + '/results');
  const body = await r.json();
  const row = body.results.find((x) => x.fbId === '999');
  assert.ok(row, 'interrupted row present');
  assert.equal(row.outcome, 'uncertain');
  assert.equal(row.reason, 'interrupted');
});
