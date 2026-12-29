const ABORT_REASONS = new Set(['checkpoint', 'login-required', 'rate-limited']);
let runCounter = 0;

export function randomDelaySec(config, random) {
  const r = typeof random === 'function' ? random() : Math.random();
  return config.delayMinSec + r * (config.delayMaxSec - config.delayMinSec);
}

export async function runRound(round, config, deps = {}) {
  const sleep = deps.sleep || ((ms) => new Promise((res) => setTimeout(res, ms)));
  const random = deps.random || Math.random;
  const nowIso = deps.nowIso || (() => new Date().toISOString());
  const signal = deps.signal || { cancelled: false };
  const onProgress = deps.onProgress || (() => {});
  const store = deps.store;
  if (!store) throw new Error('runRound requires deps.store');
  if (typeof deps.sessionFactory !== 'function') throw new Error('runRound requires deps.sessionFactory');

  runCounter += 1;
  const runId = deps.runId || `${nowIso().replace(/[^0-9A-Za-z-]/g, '')}-${runCounter}`;
  const groups = Array.isArray(round && round.groups) ? round.groups : [];
  const cap = config.maxGroupsPerRun;
  const results = [];
  let state = 'done';
  let message = '';

  store.beginRun(runId, { groupCount: groups.length, dryRun: Boolean(config.dryRun) });

  let session;
  try {
    session = await deps.sessionFactory();
  } catch (e) {
    return { runId, results, state: 'error', message: String((e && e.message) || e) };
  }

  const record = (row) => {
    store.appendResult(runId, row);
    results.push(row);
    onProgress(row);
  };

  try {
    const visited = groups.slice(0, cap);
    for (let i = 0; i < visited.length; i++) {
      if (signal.cancelled) { state = 'cancelled'; break; }
      if (i > 0) {
        await sleep(Math.round(randomDelaySec(config, random) * 1000));
        if (signal.cancelled) { state = 'cancelled'; break; }
      }
      const group = visited[i];
      store.markStarted(runId, group.fbId);
      let outcome;
      try {
        outcome = await session.postToGroup(group, round, config);
      } catch (e) {
        outcome = { outcome: 'failed', reason: (e && e.code) || 'timeout' };
      }
      const row = { fbId: group.fbId, outcome: outcome.outcome, at: nowIso() };
      if (outcome.reason) row.reason = outcome.reason;
      record(row);
      if (outcome.outcome === 'failed' && ABORT_REASONS.has(outcome.reason)) {
        state = 'aborted';
        message = outcome.reason;
        break;
      }
    }
    if (state === 'done' && !signal.cancelled) {
      for (const group of groups.slice(cap)) {
        record({ fbId: group.fbId, outcome: 'skipped-cap', at: nowIso() });
      }
    } else if (state === 'done' && signal.cancelled) {
      state = 'cancelled';
    }
  } catch (e) {
    state = 'error';
    message = String((e && e.message) || e);
  } finally {
    try { await session.close(); } catch { /* best effort */ }
  }
  return { runId, results, state, message };
}
