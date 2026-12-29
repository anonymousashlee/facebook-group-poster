import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

function sanitize(runId) {
  return String(runId).replace(/[^A-Za-z0-9._-]/g, '-');
}

export function createResultStore(resultsDir) {
  mkdirSync(resultsDir, { recursive: true });
  const statePath = join(resultsDir, 'run-state.json');
  const resultsPath = (runId) => join(resultsDir, `results-${sanitize(runId)}.jsonl`);

  function readState() {
    if (!existsSync(statePath)) return null;
    try {
      const parsed = JSON.parse(readFileSync(statePath, 'utf8'));
      return parsed && typeof parsed.runId === 'string' ? parsed : null;
    } catch {
      return null;
    }
  }

  function writeState(state) {
    state.updatedAt = new Date().toISOString();
    writeFileSync(statePath, JSON.stringify(state, null, 2) + '\n');
  }

  return {
    beginRun(runId, meta = {}) {
      writeState({ runId, meta, started: [] });
    },
    markStarted(runId, fbId) {
      let state = readState();
      if (!state || state.runId !== runId) state = { runId, meta: {}, started: [] };
      if (!Array.isArray(state.started)) state.started = [];
      if (!state.started.includes(fbId)) state.started.push(fbId);
      writeState(state);
    },
    appendResult(runId, result) {
      appendFileSync(resultsPath(runId), JSON.stringify(result) + '\n');
    },
    loadLastRun() {
      const state = readState();
      if (!state) return null;
      const results = [];
      const p = resultsPath(state.runId);
      if (existsSync(p)) {
        for (const line of readFileSync(p, 'utf8').split('\n')) {
          if (!line.trim()) continue;
          try { results.push(JSON.parse(line)); } catch { /* skip corrupt line */ }
        }
      }
      return { runId: state.runId, started: Array.isArray(state.started) ? state.started : [], results };
    },
    reconcileInterrupted() {
      const last = this.loadLastRun();
      if (!last) return [];
      const done = new Set(last.results.map((r) => r.fbId));
      const rows = last.started
        .filter((fbId) => !done.has(fbId))
        .map((fbId) => ({ fbId, outcome: 'uncertain', reason: 'interrupted', at: new Date().toISOString() }));
      for (const row of rows) this.appendResult(last.runId, row);
      return rows;
    },
  };
}
