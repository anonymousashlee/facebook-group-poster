import {
  appendFileSync, closeSync, existsSync, fsyncSync, mkdirSync,
  openSync, readFileSync, renameSync, writeFileSync, writeSync,
} from 'node:fs';
import { join } from 'node:path';

function sanitize(runId) {
  return String(runId).replace(/[^A-Za-z0-9._-]/g, '-');
}

export function createResultStore(resultsDir) {
  mkdirSync(resultsDir, { recursive: true });
  const statePath = join(resultsDir, 'run-state.json');
  const cooldownPath = join(resultsDir, 'cooldown.json');
  const resultsPath = (runId) => join(resultsDir, `results-${sanitize(runId)}.jsonl`);

  // Atomic write: temp file + fsync + rename, so a power loss cannot tear state.
  function writeJsonAtomic(path, value) {
    const tmp = `${path}.tmp-${process.pid}`;
    writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n');
    const fd = openSync(tmp, 'r');
    try { fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(tmp, path);
  }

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
    writeJsonAtomic(statePath, state);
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
      const p = resultsPath(runId);
      const fd = openSync(p, 'a');
      try {
        writeSync(fd, JSON.stringify(result) + '\n');
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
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
      return {
        runId: state.runId,
        meta: state.meta && typeof state.meta === 'object' ? state.meta : {},
        started: Array.isArray(state.started) ? state.started : [],
        results,
      };
    },
    reconcileInterrupted() {
      const last = this.loadLastRun();
      if (!last) return [];
      // A dry-run never clicks Post, so interrupted is certainly wrong there.
      if (last.meta && last.meta.dryRun) return [];
      const done = new Set(last.results.map((r) => r.fbId));
      const rows = last.started
        .filter((fbId) => !done.has(fbId))
        .map((fbId) => ({ fbId, outcome: 'uncertain', reason: 'interrupted', at: new Date().toISOString() }));
      for (const row of rows) this.appendResult(last.runId, row);
      return rows;
    },
    getLastLiveEndAt() {
      try {
        if (!existsSync(cooldownPath)) return 0;
        const parsed = JSON.parse(readFileSync(cooldownPath, 'utf8'));
        return parsed && Number.isFinite(parsed.lastLiveEndAt) ? parsed.lastLiveEndAt : 0;
      } catch {
        return 0;
      }
    },
    setLastLiveEndAt(ts) {
      writeJsonAtomic(cooldownPath, { lastLiveEndAt: ts });
    },
  };
}
