import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export function buildSipsArgs(inputPath, outputPath) {
  return ['-s', 'format', 'jpeg', inputPath, '--out', outputPath];
}

export function isHeicPath(p) {
  return /\.(heic|heif)$/i.test(String(p || ''));
}

async function defaultConvert(inputPath, outputPath) {
  await execFileAsync('sips', buildSipsArgs(inputPath, outputPath));
}

function mediaError(code, names) {
  return Object.assign(new Error(`${code}: ${names.join(', ')}`), { code, names });
}

function sanitizeName(name, index) {
  return `${index}-${String(name).replace(/[^A-Za-z0-9._-]/g, '_')}`;
}

export async function resolveMedia(round, { mediaDir, bridgeMedia, maxBytes = Infinity, tmpDir, convert } = {}) {
  const media = Array.isArray(round && round.media) ? round.media : [];
  if (!media.length) return { paths: [], cleanup: async () => {} };
  const dir = tmpDir || join(tmpdir(), 'fgp-auto-poster');
  mkdirSync(dir, { recursive: true });
  const created = [];
  const doConvert = convert || defaultConvert;

  async function maybeConvert(filePath, index) {
    if (!isHeicPath(filePath)) return filePath;
    const base = basename(filePath).replace(/\.(heic|heif)$/i, '');
    const out = join(dir, `${index}-${base}.jpg`);
    try {
      await doConvert(filePath, out);
      created.push(out);
      return out;
    } catch {
      return filePath; // conversion failure: upload original, FB decides
    }
  }

  let paths;
  if (Array.isArray(bridgeMedia)) {
    const byName = new Map();
    for (const b of bridgeMedia) if (b && typeof b.name === 'string') byName.set(b.name, b);
    const tooLarge = [];
    const missing = [];
    const decoded = media.map((entry, i) => {
      const bm = byName.get(entry.name) || entry;
      if (!bm || typeof bm.base64 !== 'string' || !bm.base64) { missing.push(entry.name); return null; }
      const buf = Buffer.from(bm.base64, 'base64');
      if ((typeof entry.size === 'number' && entry.size > maxBytes) || buf.length > maxBytes) tooLarge.push(entry.name);
      return { entry, buf, i };
    });
    if (tooLarge.length) throw mediaError('media-too-large', tooLarge);
    if (missing.length) throw mediaError('media-missing', missing);
    paths = [];
    for (const d of decoded) {
      const p = join(dir, sanitizeName(d.entry.name, d.i));
      writeFileSync(p, d.buf);
      created.push(p);
      paths.push(await maybeConvert(p, d.i));
    }
  } else {
    if (!mediaDir) throw mediaError('media-missing', media.map((m) => m.name));
    const missing = [];
    const dirAbs = resolve(mediaDir);
    const resolved = media.map((entry) => {
      // Containment: entry.name must stay inside --media-dir ('../' escapes count as missing).
      const p = resolve(dirAbs, String(entry.name || ''));
      if (p !== dirAbs && !p.startsWith(dirAbs + sep)) { missing.push(entry.name); return p; }
      if (!existsSync(p)) missing.push(entry.name);
      return p;
    });
    if (missing.length) throw mediaError('media-missing', missing);
    paths = [];
    for (let i = 0; i < resolved.length; i++) {
      paths.push(await maybeConvert(resolved[i], i));
    }
  }

  return {
    paths,
    cleanup: async () => {
      for (const f of created) {
        try { rmSync(f, { force: true }); } catch { /* best effort */ }
      }
    },
  };
}
