import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { loadConfig } from './config.js';
import { startKeepAwake } from './keepawake.js';
import { runRound } from './runner.js';

const ALLOWED_ORIGINS = new Set([
  'https://anonymousashlee.github.io',
  'http://localhost:8000',
  'http://127.0.0.1:8000',
]);
const MAX_BODY_BYTES = 64 * 1024 * 1024;
const MAX_GROUPS = 200;
const MAX_MEDIA = 10;

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function isValidBase64(s) {
  if (typeof s !== 'string' || !s) return false;
  const cleaned = s.replace(/\s/g, '');
  if (!/^[A-Za-z0-9+/=_-]+$/.test(cleaned)) return false;
  try {
    return Buffer.from(cleaned, 'base64').toString('base64').replace(/=+$/, '') === cleaned.replace(/=+$/, '').replace(/-/g, '+').replace(/_/g, '/');
  } catch {
    return false;
  }
}

export function validateRound(round, config) {
  const reasons = [];
  if (!isPlainObject(round)) return ['round-not-object'];
  if (round.version !== 1) reasons.push('version');
  const composed = typeof round.composed === 'string' && round.composed.trim()
    ? round.composed
    : [round.text, round.link].filter((x) => typeof x === 'string' && x.trim()).join('\n');
  if (!composed.trim()) reasons.push('composed-empty');
  const groups = Array.isArray(round.groups) ? round.groups : [];
  if (groups.length < 1 || groups.length > MAX_GROUPS) reasons.push('groups-count');
  const seen = new Set();
  groups.forEach((g, i) => {
    if (!isPlainObject(g) || typeof g.fbId !== 'string' || !g.fbId) { reasons.push(`groups[${i}]-fbid`); return; }
    if (seen.has(g.fbId)) reasons.push(`duplicate-fbid:${g.fbId}`);
    seen.add(g.fbId);
  });
  const media = Array.isArray(round.media) ? round.media : [];
  if (media.length > MAX_MEDIA) reasons.push('media-count');
  media.forEach((m) => {
    if (!isPlainObject(m)) { reasons.push('media-shape'); return; }
    if (typeof m.size === 'number' && m.size > config.mediaMaxBytes) reasons.push('media-too-large');
    if (m.base64 !== undefined) {
      if (!isValidBase64(m.base64)) reasons.push('media-bad-base64');
      else if (Buffer.from(m.base64, 'base64').length > config.mediaMaxBytes) reasons.push('media-too-large');
    }
  });
  return reasons;
}

export function createBridge({ config = loadConfig(), store, sessionFactory, runnerDeps = {}, prepareRound, keepAwakeFactory } = {}) {
  if (!store) throw new Error('createBridge requires a store');
  let server = null;
  let active = null; // {runId, signal, promise}
  let lastLiveEndAt = store.getLastLiveEndAt ? (store.getLastLiveEndAt() || 0) : 0;
  let statusState = { runId: null, state: 'idle', currentIndex: 0, currentFbId: null, total: 0, message: '' };
  const makeKeepAwake = keepAwakeFactory === undefined ? () => startKeepAwake() : keepAwakeFactory;

  const cooldownRemainingSec = () => {
    if (!config.cooldownSec || !lastLiveEndAt) return 0;
    return Math.max(0, Math.ceil((lastLiveEndAt + config.cooldownSec * 1000 - Date.now()) / 1000));
  };

  function rememberLiveEnd(cfg) {
    lastLiveEndAt = Date.now();
    if (store.setLastLiveEndAt) {
      try { store.setLastLiveEndAt(lastLiveEndAt); } catch { /* best effort */ }
    }
    void cfg;
  }

  function defaultSessionFactory() {
    return {
      async create() {
        const { createPosterSession } = await import('./poster.js');
        return createPosterSession({ profileDir: config.profileDir });
      },
    };
  }

  // Reserve the active slot synchronously (no awaits), then prepare media,
  // then launch the run without awaiting it. A second POST during
  // preparation therefore sees `active` and gets 409.
  async function startRunReserved(round, reserved) {
    const { runId, signal } = reserved;
    const runConfig = { ...config };
    statusState = { runId, state: 'running', currentIndex: 0, currentFbId: null, total: round.groups.length, message: '' };
    let cleanup = null;
    if (typeof prepareRound === 'function') {
      const prepared = await prepareRound(round, runConfig);
      if (prepared && prepared.mediaPaths) runConfig.mediaPaths = prepared.mediaPaths;
      if (prepared && typeof prepared.cleanup === 'function') cleanup = prepared.cleanup;
    }
    const keepAwake = runConfig.dryRun ? null : (makeKeepAwake ? makeKeepAwake() : null);
    const promise = runRound(round, runConfig, {
      ...runnerDeps,
      runId,
      store,
      signal,
      sessionFactory: async () => {
        const factory = sessionFactory || (() => defaultSessionFactory().create());
        const session = await factory();
        if (session && typeof session.ensureLoggedIn === 'function') {
          const loggedIn = await session.ensureLoggedIn();
          if (loggedIn === false) {
            const e = new Error('login-required: not logged in to Facebook in the helper browser');
            e.code = 'login-required';
            throw e;
          }
        }
        return session;
      },
      onProgress: (row) => {
        statusState.currentIndex = statusState.currentIndex + 1;
        statusState.currentFbId = row.fbId;
        if (typeof runnerDeps.onProgress === 'function') runnerDeps.onProgress(row);
      },
    }).then((out) => {
      statusState = { ...statusState, state: out.state, message: out.message || '' };
      if (!runConfig.dryRun) rememberLiveEnd(runConfig);
      return out;
    }).catch((e) => {
      statusState = { ...statusState, state: 'error', message: String((e && e.message) || e) };
      if (!runConfig.dryRun) rememberLiveEnd(runConfig);
      return null;
    }).finally(async () => {
      if (keepAwake) { try { keepAwake.kill(); } catch { /* best effort */ } }
      if (active && active.runId === runId) active = null;
      if (cleanup) { try { await cleanup(); } catch { /* best effort */ } }
    });
    reserved.promise = promise;
    return runId; // do not return the promise: caller must not await the run
  }

  function sendJson(res, code, body) {
    const payload = JSON.stringify(body);
    res.writeHead(code, { 'Content-Type': 'application/json' });
    res.end(payload);
  }

  async function readBody(req) {
    const chunks = [];
    let total = 0;
    for await (const chunk of req) {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        const err = new Error('body-too-large');
        err.code = 'body-too-large';
        throw err;
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString('utf8');
  }

  const serverHandler = async (req, res) => {
    const origin = req.headers.origin || '';
    const allowed = ALLOWED_ORIGINS.has(origin);
    if (allowed) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      res.setHeader('Vary', 'Origin');
    }
    const url = new URL(req.url, 'http://127.0.0.1');
    try {
      if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
      // Mutations from a disallowed browser origin are refused outright
      // (simple cross-origin POSTs have no preflight to rely on).
      // No-Origin local clients (curl, tests) keep working.
      const isMutation = req.method === 'POST' && (url.pathname === '/round' || url.pathname === '/cancel');
      if (isMutation && origin && !allowed) { sendJson(res, 403, { error: 'origin-not-allowed' }); return; }
      if (isMutation) {
        const ct = String(req.headers['content-type'] || '').toLowerCase();
        if (!ct.includes('application/json')) { sendJson(res, 415, { error: 'content-type-not-json' }); return; }
      }
      if (req.method === 'GET' && url.pathname === '/health') {
        sendJson(res, 200, {
          ok: true,
          version: 1,
          config: {
            delayMinSec: config.delayMinSec, delayMaxSec: config.delayMaxSec,
            maxGroupsPerRun: config.maxGroupsPerRun, cooldownSec: config.cooldownSec,
            dryRun: config.dryRun,
          },
          loggedIn: null,
          runActive: !!active,
          cooldownRemainingSec: cooldownRemainingSec(),
        });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/status') { sendJson(res, 200, statusState); return; }
      if (req.method === 'GET' && url.pathname === '/results') {
        // Never reconcile an active run: its in-flight group has no outcome
        // yet, and a spurious uncertain row would shadow the real outcome.
        if (!active) store.reconcileInterrupted();
        const last = store.loadLastRun();
        sendJson(res, 200, { runId: last ? last.runId : null, results: last ? last.results : [] });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/cancel') {
        if (active) active.signal.cancelled = true;
        sendJson(res, 200, { ok: true });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/round') {
        let text;
        try {
          text = await readBody(req);
        } catch (e) {
          if (e.code === 'body-too-large') { sendJson(res, 413, { error: 'body-too-large' }); return; }
          throw e;
        }
        let round;
        try {
          round = JSON.parse(text);
        } catch {
          sendJson(res, 422, { error: 'validation', reasons: ['invalid-json'] });
          return;
        }
        if (active) { sendJson(res, 409, { error: 'run-active' }); return; }
        if (!config.dryRun && cooldownRemainingSec() > 0) {
          sendJson(res, 409, { error: 'cooldown', retryAfterSec: cooldownRemainingSec() });
          return;
        }
        const reasons = validateRound(round, config);
        if (reasons.length) { sendJson(res, 422, { error: 'validation', reasons }); return; }
        // Normalize groups so downstream always has a URL.
        round.groups = round.groups.map((g) => ({
          ...g,
          url: typeof g.url === 'string' && g.url ? g.url : `https://www.facebook.com/groups/${g.fbId}/`,
        }));
        if (!round.composed || !String(round.composed).trim()) {
          round.composed = [round.text, round.link].filter((x) => typeof x === 'string' && x.trim()).join('\n');
        }
        // Preserve the previous run's interrupted rows before a new run
        // overwrites run-state (crash-after-Post evidence must survive).
        if (!active) store.reconcileInterrupted();
        // Reserve the slot synchronously — from here to `active =` there is
        // no await, so a concurrent POST cannot slip between check and set.
        const runId = 'run-' + randomUUID();
        const signal = { cancelled: false };
        const reserved = { runId, signal, promise: null };
        active = reserved;
        try {
          await startRunReserved(round, reserved);
        } catch (e) {
          if (active === reserved) active = null;
          if (e && (e.code === 'media-too-large' || e.code === 'media-missing')) {
            sendJson(res, 422, { error: 'validation', reasons: [e.code] });
            return;
          }
          throw e;
        }
        sendJson(res, 202, { runId });
        return;
      }
      sendJson(res, 404, { error: 'not-found' });
    } catch (e) {
      if (!res.headersSent) sendJson(res, 500, { error: 'internal', message: String((e && e.message) || e) });
      else res.end();
    }
  };

  return {
    async listen(port = config.port) {
      server = createServer(serverHandler);
      await new Promise((resolveListen, rejectListen) => {
        server.once('error', rejectListen);
        server.listen(port, '127.0.0.1', resolveListen);
      });
      return { port: server.address().port };
    },
    async close() {
      if (active) {
        active.signal.cancelled = true;
        if (active.promise) {
          await Promise.race([
            active.promise.catch(() => {}),
            new Promise((res) => setTimeout(res, 15000)),
          ]);
        }
      }
      if (server) {
        const s = server;
        await new Promise((res) => { s.close(res); if (typeof s.closeIdleConnections === 'function') s.closeIdleConnections(); });
      }
      server = null;
    },
  };
}
