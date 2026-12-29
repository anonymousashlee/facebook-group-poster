import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { loadConfig } from './config.js';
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

function validateRound(round, config) {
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

export function createBridge({ config = loadConfig(), store, sessionFactory, runnerDeps = {}, prepareRound } = {}) {
  if (!store) throw new Error('createBridge requires a store');
  let server = null;
  let active = null; // {runId, signal, promise}
  let lastLiveEndAt = 0;
  let statusState = { runId: null, state: 'idle', currentIndex: 0, currentFbId: null, total: 0, message: '' };

  const cooldownRemainingSec = () => {
    if (!config.cooldownSec || !lastLiveEndAt) return 0;
    return Math.max(0, Math.ceil((lastLiveEndAt + config.cooldownSec * 1000 - Date.now()) / 1000));
  };

  function defaultSessionFactory() {
    return {
      async create() {
        const { createPosterSession } = await import('./poster.js');
        const session = await createPosterSession({ profileDir: config.profileDir });
        await session.ensureLoggedIn();
        return session;
      },
    };
  }

  async function startRun(round) {
    const runId = 'run-' + randomUUID();
    const runConfig = { ...config };
    let cleanup = null;
    if (typeof prepareRound === 'function') {
      const prepared = await prepareRound(round, runConfig);
      if (prepared && prepared.mediaPaths) runConfig.mediaPaths = prepared.mediaPaths;
      if (prepared && typeof prepared.cleanup === 'function') cleanup = prepared.cleanup;
    }
    const signal = { cancelled: false };
    statusState = { runId, state: 'running', currentIndex: 0, currentFbId: null, total: round.groups.length, message: '' };
    const promise = runRound(round, runConfig, {
      ...runnerDeps,
      runId,
      store,
      signal,
      sessionFactory: sessionFactory || (() => defaultSessionFactory().create()),
      onProgress: (row) => {
        statusState.currentIndex = statusState.currentIndex + 1;
        statusState.currentFbId = row.fbId;
        if (typeof runnerDeps.onProgress === 'function') runnerDeps.onProgress(row);
      },
    }).then((out) => {
      statusState = { ...statusState, state: out.state, message: out.message || '' };
      if (!runConfig.dryRun) lastLiveEndAt = Date.now();
      return out;
    }).catch((e) => {
      statusState = { ...statusState, state: 'error', message: String((e && e.message) || e) };
      if (!runConfig.dryRun) lastLiveEndAt = Date.now();
      return null;
    }).finally(async () => {
      active = null;
      if (cleanup) { try { await cleanup(); } catch { /* best effort */ } }
    });
    active = { runId, signal, promise };
    return runId;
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
        store.reconcileInterrupted();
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
        let runId;
        try {
          runId = await startRun(round);
        } catch (e) {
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
      if (active) active.signal.cancelled = true;
      if (server) {
        const s = server;
        await new Promise((res) => { s.close(res); if (typeof s.closeIdleConnections === 'function') s.closeIdleConnections(); });
      }
      server = null;
    },
  };
}
