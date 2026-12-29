import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const DEFAULTS = {
  port: 17654,
  intervalSec: 30,
  maxGroupsPerRun: 100000,
  cooldownSec: 0,
  dryRun: true,
  mediaMaxBytes: 26214400,
  profileDir: '.poster-profile',
  resultsDir: 'results',
};

function intInRange(name, value, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

export function loadConfig(overrides = {}, opts = {}) {
  const configPath = opts.configPath || join(ROOT, 'config.json');
  let fileCfg = {};
  if (existsSync(configPath)) {
    try {
      fileCfg = JSON.parse(readFileSync(configPath, 'utf8'));
    } catch (e) {
      throw new Error(`config.json is not valid JSON (${configPath}): ${e.message}`);
    }
    if (!fileCfg || typeof fileCfg !== 'object' || Array.isArray(fileCfg)) {
      throw new Error(`config.json must contain a JSON object (${configPath})`);
    }
  }
  const cfg = { ...DEFAULTS, ...fileCfg, ...overrides };
  cfg.port = intInRange('port', cfg.port, 1, 65535);
  // Back-compat: legacy delayMinSec/delayMaxSec (random gap) now mean a fixed
  // start-to-start interval. An explicit intervalSec always wins.
  if (cfg.delayMinSec !== undefined && cfg.delayMaxSec !== undefined
    && !(cfg.delayMinSec <= cfg.delayMaxSec)) {
    throw new Error('delayMinSec must be <= delayMaxSec');
  }
  const intervalSec = overrides.intervalSec !== undefined ? overrides.intervalSec
    : overrides.delayMinSec !== undefined ? overrides.delayMinSec
    : fileCfg.intervalSec !== undefined ? fileCfg.intervalSec
    : fileCfg.delayMinSec !== undefined ? fileCfg.delayMinSec
    : DEFAULTS.intervalSec;
  cfg.intervalSec = intInRange('intervalSec', intervalSec, 0, 86400);
  cfg.delayMinSec = cfg.intervalSec;
  cfg.delayMaxSec = cfg.intervalSec;
  cfg.maxGroupsPerRun = intInRange('maxGroupsPerRun', cfg.maxGroupsPerRun, 1, 100000);
  cfg.cooldownSec = intInRange('cooldownSec', cfg.cooldownSec, 0, 86400);
  cfg.mediaMaxBytes = intInRange('mediaMaxBytes', cfg.mediaMaxBytes, 1, 2147483647);
  cfg.dryRun = cfg.dryRun === undefined ? true : Boolean(cfg.dryRun);
  cfg.profileDir = resolve(ROOT, String(cfg.profileDir));
  cfg.resultsDir = resolve(ROOT, String(cfg.resultsDir));
  cfg.shotDir = cfg.shotDir ? resolve(ROOT, String(cfg.shotDir)) : join(cfg.resultsDir, 'shots');
  return cfg;
}
