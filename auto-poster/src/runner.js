const ABORT_REASONS = new Set(['checkpoint', 'login-required', 'rate-limited']);
let runCounter = 0;

// Fixed start-to-start interval: whatever time the previous group's post
// took counts toward the interval, so posts begin every intervalSec seconds.
export function groupIntervalDelayMs(config, elapsedMs) {
  const intervalSec = config.intervalSec ?? config.delayMinSec ?? 30;
  return Math.max(0, Math.round(intervalSec * 1000) - Math.max(0, elapsedMs || 0));
}

export async function runRound(round, config, deps = {}) {
  const signalRef = deps.signal || { cancelled: false };
  const defaultSleep = (ms) => new Promise((res) => {
    const end = Date.now() + ms;
    const tick = () => {
      if (signalRef.cancelled || Date.now() >= end) res();
      else setTimeout(tick, Math.min(100, end - Date.now()));
    };
    tick();
  });
  const sleep = deps.sleep || defaultSleep;
  const nowMs = deps.nowMs || Date.now;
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

  let session;
  try {
    session = await deps.sessionFactory();
  } catch (e) {
    // No beginRun yet: a browser-launch failure must not clobber the
    // previous run's state (its interrupted groups still need serving).
    return { runId, results, state: 'error', message: String((e && e.message) || e) };
  }
  store.beginRun(runId, { groupCount: groups.length, dryRun: Boolean(config.dryRun) });

  const record = (row) => {
    store.appendResult(runId, row);
    results.push(row);
    onProgress(row);
  };

  try {
    const visited = groups.slice(0, cap);
    let lastStartMs = null;
    for (let i = 0; i < visited.length; i++) {
      if (signal.cancelled) { state = 'cancelled'; break; }
      if (i > 0) {
        const waitMs = groupIntervalDelayMs(config, nowMs() - lastStartMs);
        if (waitMs > 0) await sleep(waitMs);
        if (signal.cancelled) { state = 'cancelled'; break; }
      }
      lastStartMs = nowMs();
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
