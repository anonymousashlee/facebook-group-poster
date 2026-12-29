import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve as pathResolve, relative as pathRelative, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { startKeepAwake } from './keepawake.js';
import { runRound } from './runner.js';

const APP_ROOT = pathResolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..');

const ALLOWED_ORIGINS = new Set([
  'https://anonymousashlee.github.io',
  'http://localhost:8000',
  'http://127.0.0.1:8000',
  'http://127.0.0.1:17654',
  'http://localhost:17654',
]);
const MAX_BODY_BYTES = 64 * 1024 * 1024;
const MAX_GROUPS = 200;
const MAX_MEDIA = 10;

// Serve the app itself from the helper so a local tab and a GitHub Pages tab
// both talk to http://127.0.0.1:17654 same-origin. Chrome blocks public-HTTPS
// pages from reaching localhost (Local Network Access), which broke
// post-to-all and schedules when the app was only hosted on Pages.
const STATIC_FILES = new Map(Object.entries({
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/group-utils.js': ['group-utils.js', 'text/javascript; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json; charset=utf-8'],
  '/privacy.html': ['privacy.html', 'text/html; charset=utf-8'],
  '/terms.html': ['terms.html', 'text/html; charset=utf-8'],
  '/data-deletion.html': ['data-deletion.html', 'text/html; charset=utf-8'],
  '/icons/icon-180.png': ['icons/icon-180.png', 'image/png'],
  '/icons/icon-192.png': ['icons/icon-192.png', 'image/png'],
  '/icons/icon-512.png': ['icons/icon-512.png', 'image/png'],
  '/icons/icon-1024.png': ['icons/icon-1024.png', 'image/png'],
}));

// MIME type for a whitelisted static file path.
function contentTypeFor(filePath) {
  const ext = extname(filePath).toLowerCase();
  if (ext === '.html') return 'text/html; charset=utf-8';
  if (ext === '.js') return 'text/javascript; charset=utf-8';
  if (ext === '.css') return 'text/css; charset=utf-8';
  if (ext === '.png') return 'image/png';
  if (ext === '.webmanifest') return 'application/manifest+json; charset=utf-8';
  return 'application/octet-stream';
}

function resolveStatic(pathname) {
  const entry = STATIC_FILES.get(pathname);
  if (!entry) return null;
  const abs = pathResolve(APP_ROOT, entry[0]);
  // Only files that actually live under APP_ROOT (blocks ../ traversal).
  const rel = pathRelative(APP_ROOT, abs);
  if (!rel || rel.startsWith('..') || rel === '.') return null;
  if (!existsSync(abs)) return null;
  return { path: abs, contentType: entry[1] };
}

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

export function createBridgeState({ store } = {}) {
  return {
    server: null,
    active: null, // {runId, signal, promise}
    lastLiveEndAt: store && store.getLastLiveEndAt ? (store.getLastLiveEndAt() || 0) : 0,
    statusState: { runId: null, state: 'idle', currentIndex: 0, currentFbId: null, total: 0, message: '' },
  };
}

export function createBridge({ config = loadConfig(), store, sessionFactory, runnerDeps = {}, prepareRound, keepAwakeFactory } = {}) {
  if (!store) throw new Error('createBridge requires a store');
  const bridgeState = createBridgeState({ store });
  let server = bridgeState.server;
  let active = bridgeState.active;
  let lastLiveEndAt = bridgeState.lastLiveEndAt;
  let statusState = bridgeState.statusState;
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

  // --- Helper-owned persisted schedules ---
  // The app registers a schedule (with its media bytes) here at save time;
  // this tick fires it at the due time whether or not any browser tab is
  // open. Records survive helper restarts (results/schedules.json).
  const schedulesPath = join(config.resultsDir, 'schedules.json');
  const scheduleMediaDir = join(config.resultsDir, 'schedule-media');
  function loadScheduleRecords() {
    try {
      const parsed = JSON.parse(readFileSync(schedulesPath, 'utf8'));
      if (!parsed || !Array.isArray(parsed.schedules)) return [];
      return parsed.schedules.filter((r) => r && typeof r.id === 'string' && r.round && Array.isArray(r.round.groups));
    } catch {
      return [];
    }
  }
  let scheduleRecords = loadScheduleRecords();
  function saveScheduleRecords() {
    try {
      mkdirSync(config.resultsDir, { recursive: true });
      const tmp = schedulesPath + '.tmp';
      writeFileSync(tmp, JSON.stringify({ schedules: scheduleRecords }, null, 2));
      renameSync(tmp, schedulesPath);
    } catch { /* best effort: app-owned fallback still covers tab-open firing */ }
  }
  function cleanupScheduleMedia(rec) {
    try { rmSync(join(scheduleMediaDir, rec.id), { recursive: true, force: true }); } catch { /* best effort */ }
  }
  function publicSchedule(rec) {
    const { mediaFiles, ...rest } = rec;
    void mediaFiles;
    return rest;
  }
  let schedulerTimer = null;
  let schedulerFiring = false;

  async function fireDueSchedule(rec) {
    const runId = 'run-' + randomUUID();
    const signal = { cancelled: false };
    const reserved = { runId, signal, promise: null };
    active = reserved;
    rec.status = 'firing';
    rec.failReason = null;
    saveScheduleRecords();
    const doneIds = new Set(Array.isArray(rec.completedFbIds) ? rec.completedFbIds : []);
    const groups = rec.round.groups.filter((g) => !doneIds.has(g.fbId));
    const media = [];
    let mediaMissing = false;
    (rec.round.media || []).forEach((m, i) => {
      const p = (rec.mediaFiles || [])[i];
      try {
        media.push({ ...m, base64: readFileSync(p).toString('base64') });
      } catch {
        mediaMissing = true;
      }
    });
    if (mediaMissing) {
      if (active === reserved) active = null;
      rec.status = 'failed';
      rec.failReason = 'media: saved file missing on this Mac';
      rec.finishedAt = new Date().toISOString();
      saveScheduleRecords();
      cleanupScheduleMedia(rec);
      return;
    }
    const round = {
      version: 1, text: rec.round.text || '', link: rec.round.link || '',
      composed: rec.round.composed || '', groups, media,
    };
    try {
      await startRunReserved(round, reserved);
    } catch (e) {
      if (active === reserved) active = null;
      rec.status = 'failed';
      rec.failReason = String((e && (e.code || e.message)) || e);
      rec.finishedAt = new Date().toISOString();
      saveScheduleRecords();
      cleanupScheduleMedia(rec);
      return;
    }
    const out = await reserved.promise;
    const results = (out && out.results) || [];
    const completed = new Set(doneIds);
    const failedRows = [];
    for (const row of results) {
      if (row.outcome === 'posted' || row.outcome === 'pending' || row.outcome === 'dry-run') completed.add(row.fbId);
      else if (row.outcome === 'failed') failedRows.push(row);
    }
    rec.completedFbIds = [...completed];
    const skippedCap = results.some((r) => r.outcome === 'skipped-cap');
    const failedIds = new Set(failedRows.map((f) => f.fbId));
    const remaining = rec.round.groups.filter((g) => !completed.has(g.fbId) && !failedIds.has(g.fbId));
    if (out && out.state === 'done' && skippedCap && remaining.length > 0) {
      rec.status = 'pending';
      const waitMs = config.dryRun ? 0 : (config.cooldownSec || 0) * 1000;
      rec.nextAt = new Date(Date.now() + waitMs).toISOString();
    } else if (out && out.state === 'done' && remaining.length === 0) {
      rec.status = failedRows.length ? 'failed' : 'done';
      rec.finishedAt = new Date().toISOString();
      if (failedRows.length) rec.failReason = failedRows.map((f) => f.fbId + ' (' + (f.reason || 'failed') + ')').join(', ');
    } else {
      rec.status = 'failed';
      rec.finishedAt = new Date().toISOString();
      rec.failReason = (out && (out.message || out.state)) || 'error';
    }
    if (rec.status === 'done' || rec.status === 'failed') cleanupScheduleMedia(rec);
    saveScheduleRecords();
  }

  const MISSED_GRACE_MS = 6 * 3600 * 1000;
  function scheduleTick() {
    if (active || schedulerFiring) return;
    const now = Date.now();
    // A schedule the Mac/helper slept through by >6h fails loudly instead
    // of posting hours/days late on wake.
    let expiredAny = false;
    for (const rec of scheduleRecords) {
      if (rec.status !== 'pending') continue;
      const dueMs = Date.parse(rec.nextAt || rec.scheduledAt);
      if (!isNaN(dueMs) && dueMs <= now && now - dueMs > MISSED_GRACE_MS) {
        rec.status = 'failed';
        rec.failReason = 'missed: helper/Mac was off at the scheduled time';
        rec.finishedAt = new Date(now).toISOString();
        cleanupScheduleMedia(rec);
        expiredAny = true;
      }
    }
    if (expiredAny) saveScheduleRecords();
    const rec = scheduleRecords.find((s) => s.status === 'pending' && Date.parse(s.nextAt || s.scheduledAt) <= now);
    if (!rec) return;
    if (!config.dryRun && cooldownRemainingSec() > 0) return;
    schedulerFiring = true;
    fireDueSchedule(rec).catch(() => {}).finally(() => { schedulerFiring = false; });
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
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      res.setHeader('Vary', 'Origin');
    }
    const url = new URL(req.url, 'http://127.0.0.1');
    try {
      if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
      // Mutations from a disallowed browser origin are refused outright
      // (simple cross-origin POSTs have no preflight to rely on).
      // No-Origin local clients (curl, tests) keep working.
      const isMutation = (req.method === 'POST' && (url.pathname === '/round' || url.pathname === '/cancel' || url.pathname === '/schedule'))
        || (req.method === 'DELETE' && url.pathname.startsWith('/schedule/'));
      if (isMutation && origin && !allowed) { sendJson(res, 403, { error: 'origin-not-allowed' }); return; }
      if (isMutation && req.method === 'POST') {
        const ct = String(req.headers['content-type'] || '').toLowerCase();
        if (!ct.includes('application/json')) { sendJson(res, 415, { error: 'content-type-not-json' }); return; }
      }
      if (req.method === 'GET' && url.pathname === '/health') {
        sendJson(res, 200, {
          ok: true,
          version: 1,
          config: {
            intervalSec: config.intervalSec ?? config.delayMinSec ?? 30,
            delayMinSec: config.intervalSec ?? config.delayMinSec ?? 30,
            delayMaxSec: config.intervalSec ?? config.delayMinSec ?? 30,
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
      if (req.method === 'GET' && url.pathname === '/schedules') {
        sendJson(res, 200, { schedules: scheduleRecords.map(publicSchedule) });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/schedule') {
        let text;
        try {
          text = await readBody(req);
        } catch (e) {
          if (e.code === 'body-too-large') { sendJson(res, 413, { error: 'body-too-large' }); return; }
          throw e;
        }
        let body;
        try {
          body = JSON.parse(text);
        } catch {
          sendJson(res, 422, { error: 'validation', reasons: ['invalid-json'] });
          return;
        }
        const reasons = [];
        const id = body && typeof body.id === 'string' ? body.id.trim() : '';
        if (!id || id.length > 128) reasons.push('id');
        const scheduledAt = body && typeof body.scheduledAt === 'string' ? body.scheduledAt : '';
        if (!scheduledAt || isNaN(Date.parse(scheduledAt))) reasons.push('scheduledAt');
        const round = body && body.round;
        reasons.push(...validateRound(round, config));
        if (reasons.length) { sendJson(res, 422, { error: 'validation', reasons }); return; }
        const existing = scheduleRecords.find((s) => s.id === id);
        if (existing && existing.status === 'firing') { sendJson(res, 409, { error: 'schedule-firing' }); return; }
        const mediaDir = join(scheduleMediaDir, id);
        mkdirSync(mediaDir, { recursive: true });
        const mediaFiles = [];
        const mediaMeta = [];
        (Array.isArray(round.media) ? round.media : []).forEach((m, i) => {
          mediaMeta.push({ uid: m.uid, name: m.name, kind: m.kind, mime: m.mime, size: m.size });
          if (m.base64) {
            const safe = String(m.name || ('file' + i)).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80) || ('file' + i);
            const p = join(mediaDir, i + '-' + safe);
            writeFileSync(p, Buffer.from(m.base64, 'base64'));
            mediaFiles.push(p);
          }
        });
        const rec = {
          id,
          scheduledAt: new Date(scheduledAt).toISOString(),
          nextAt: new Date(scheduledAt).toISOString(),
          status: 'pending',
          failReason: null,
          finishedAt: null,
          completedFbIds: existing && Array.isArray(existing.completedFbIds) ? existing.completedFbIds : [],
          round: {
            text: typeof round.text === 'string' ? round.text : '',
            link: typeof round.link === 'string' ? round.link : '',
            composed: typeof round.composed === 'string' && round.composed.trim()
              ? round.composed
              : [round.text, round.link].filter((x) => typeof x === 'string' && x.trim()).join('\n'),
            groups: round.groups.map((g) => ({
              uid: g.uid, fbId: g.fbId, name: g.name,
              url: typeof g.url === 'string' && g.url ? g.url : `https://www.facebook.com/groups/${g.fbId}/`,
            })),
            media: mediaMeta,
          },
          mediaFiles,
        };
        scheduleRecords = scheduleRecords.filter((s) => s.id !== id).concat([rec]);
        saveScheduleRecords();
        sendJson(res, 200, { ok: true, id, status: rec.status });
        return;
      }
      if (req.method === 'DELETE' && url.pathname.startsWith('/schedule/')) {
        const id = decodeURIComponent(url.pathname.slice('/schedule/'.length));
        const rec = scheduleRecords.find((s) => s.id === id);
        if (!rec) { sendJson(res, 404, { error: 'not-found' }); return; }
        if (rec.status === 'firing') { sendJson(res, 409, { error: 'schedule-firing' }); return; }
        rec.status = 'cancelled';
        rec.finishedAt = new Date().toISOString();
        saveScheduleRecords();
        cleanupScheduleMedia(rec);
        sendJson(res, 200, { ok: true, id, status: rec.status });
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
      // Static app serving (same-origin forever-fix): when this helper is opened
      // directly (http://127.0.0.1:17654/), the app lives on the SAME origin as the
      // bridge — so Post-to-all / schedules never cross the browser's Local Network
      // Access wall that blocks public HTTPS pages (GitHub Pages) from reaching
      // 127.0.0.1. Only a fixed whitelist of files is served, and any path that
      // escapes the repo root is rejected outright.
      if (req.method === 'GET' || req.method === 'HEAD') {
        const pathname = url.pathname === '/' ? '/index.html' : url.pathname;
        const staticFile = resolveStatic(pathname);
        if (staticFile) {
          let body = null;
          let readError = null;
          try {
            body = readFileSync(staticFile.path);
          } catch (err) {
            readError = err;
          }
          if (body !== null) {
            const headers = {
              'Content-Type': staticFile.contentType || contentTypeFor(staticFile.path),
              'Cache-Control': 'no-store',
              'Access-Control-Allow-Origin': '*',
            };
            res.writeHead(200, headers);
            if (req.method === 'HEAD') res.end();
            else res.end(body);
            return;
          }
          sendJson(res, 500, {
            error: 'app-read-failed',
            detail: String((readError && readError.message) || readError)
          });
          return;
        }
        if (!pathname.startsWith('/api/')) {
          sendJson(res, 404, { error: 'app-not-found' });
          return;
        }
      }
      sendJson(res, 404, { error: 'not found' });
    } catch (e) {
      if (!res.headersSent) sendJson(res, 500, { error: 'internal', message: String((e && e.message) || e) });
      else res.end();
    }
  };

  return {
    serverHandler,
    async listen(port = config.port) {
      server = createServer(serverHandler);
      await new Promise((resolveListen, rejectListen) => {
        server.once('error', rejectListen);
        server.listen(port, '127.0.0.1', resolveListen);
      });
      schedulerTimer = setInterval(scheduleTick, 1000);
      if (typeof schedulerTimer.unref === 'function') schedulerTimer.unref();
      return { port: server.address().port };
    },
    async close() {
      if (schedulerTimer) { clearInterval(schedulerTimer); schedulerTimer = null; }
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
