import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveMedia, buildSipsArgs, isHeicPath } from '../src/media.js';
import { parseCliArgs } from '../src/cli.js';

function tmp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'fgp-media-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const ROUND = (media) => ({ version: 1, composed: 'x', groups: [], media });

test('bridge decode happy path: bytes round-trip, cleanup removes tmp', async (t) => {
  const dir = tmp(t);
  const bytes = Buffer.from([1, 2, 3, 4, 5]);
  const round = ROUND([{ name: 'a.jpg', mime: 'image/jpeg', base64: bytes.toString('base64') }]);
  const r = await resolveMedia(round, { bridgeMedia: round.media, maxBytes: 1000, tmpDir: dir });
  assert.equal(r.paths.length, 1);
  assert.deepEqual(readFileSync(r.paths[0]), bytes);
  const p = r.paths[0];
  await r.cleanup();
  assert.equal(existsSync(p), false);
});

test('bridge oversize entry -> media-too-large naming the file', async (t) => {
  const dir = tmp(t);
  const round = ROUND([{ name: 'big.mov', mime: 'video/quicktime', base64: Buffer.alloc(300).toString('base64') }]);
  await assert.rejects(
    resolveMedia(round, { bridgeMedia: round.media, maxBytes: 100, tmpDir: dir }),
    (e) => e.code === 'media-too-large' && e.names.includes('big.mov')
  );
});

test('folder mode resolves by name; missing -> media-missing', async (t) => {
  const dir = tmp(t);
  const mediaDir = join(dir, 'media');
  const { mkdirSync } = await import('node:fs');
  mkdirSync(mediaDir);
  writeFileSync(join(mediaDir, 'x.jpg'), 'jpg');
  const round = ROUND([{ name: 'x.jpg' }, { name: 'gone.jpg' }]);
  await assert.rejects(
    resolveMedia(round, { mediaDir, tmpDir: join(dir, 'tmp') }),
    (e) => e.code === 'media-missing' && e.names.includes('gone.jpg') && !e.names.includes('x.jpg')
  );
  const ok = await resolveMedia(ROUND([{ name: 'x.jpg' }]), { mediaDir, tmpDir: join(dir, 'tmp') });
  assert.deepEqual(ok.paths, [join(mediaDir, 'x.jpg')]);
  await ok.cleanup();
  assert.equal(existsSync(join(mediaDir, 'x.jpg')), true, 'originals never deleted');
});

test('buildSipsArgs and isHeicPath tables', () => {
  assert.deepEqual(buildSipsArgs('/a/in.heic', '/b/out.jpg'), ['-s', 'format', 'jpeg', '/a/in.heic', '--out', '/b/out.jpg']);
  assert.equal(isHeicPath('/a/PHOTO.HEIC'), true);
  assert.equal(isHeicPath('/a/p.heif'), true);
  assert.equal(isHeicPath('/a/p.jpg'), false);
  assert.equal(isHeicPath('/a/p'), false);
  assert.equal(isHeicPath('/a/heic-notes.txt'), false);
});

test('HEIC conversion runs via injected converter; failure keeps original', async (t) => {
  const dir = tmp(t);
  const mediaDir = join(dir, 'media');
  const { mkdirSync } = await import('node:fs');
  mkdirSync(mediaDir);
  writeFileSync(join(mediaDir, 'p.heic'), 'heic-bytes');
  const converted = join(dir, 'tmp', '0-p.jpg');
  let seenArgs = null;
  const fakeConvert = async (input, output) => {
    seenArgs = [input, output];
    const { mkdirSync: mk } = await import('node:fs');
    mk(join(dir, 'tmp'), { recursive: true });
    writeFileSync(output, 'jpeg-bytes');
  };
  const r = await resolveMedia(ROUND([{ name: 'p.heic' }]), { mediaDir, tmpDir: join(dir, 'tmp'), convert: fakeConvert });
  assert.deepEqual(r.paths, [converted]);
  assert.deepEqual(seenArgs, [join(mediaDir, 'p.heic'), converted]);

  const failing = async () => { throw new Error('sips failed'); };
  const r2 = await resolveMedia(ROUND([{ name: 'p.heic' }]), { mediaDir, tmpDir: join(dir, 'tmp'), convert: failing });
  assert.deepEqual(r2.paths, [join(mediaDir, 'p.heic')]);
});

test('folder mode never resolves outside --media-dir (../ traversal)', async (t) => {
  const dir = tmp(t);
  const mediaDir = join(dir, 'media');
  const { mkdirSync } = await import('node:fs');
  mkdirSync(mediaDir);
  writeFileSync(join(dir, 'secret.jpg'), 'secret');
  await assert.rejects(
    resolveMedia(ROUND([{ name: '../secret.jpg' }]), { mediaDir, tmpDir: join(dir, 'tmp') }),
    (e) => e.code === 'media-missing'
  );
});

test('real sips conversion smoke (skip-guarded)', async (t) => {
  const { execFileSync } = await import('node:child_process');
  try { execFileSync('sips', ['--version'], { stdio: 'ignore' }); } catch { t.skip('sips unavailable'); return; }
  const dir = tmp(t);
  const mediaDir = join(dir, 'media');
  const { mkdirSync } = await import('node:fs');
  mkdirSync(mediaDir);
  // 1x1 PNG bytes named .heic: sips sniffs content and converts to JPEG.
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');
  writeFileSync(join(mediaDir, 'p.heic'), png);
  const r = await resolveMedia(ROUND([{ name: 'p.heic' }]), { mediaDir, tmpDir: join(dir, 'tmp') });
  assert.match(r.paths[0], /\.jpg$/);
  const out = readFileSync(r.paths[0]);
  assert.equal(out[0], 0xff);
  assert.equal(out[1], 0xd8);
  await r.cleanup();
});

test('parseCliArgs defaults to dry-run, --live flips, rejects unknown-ish usage', () => {
  const a = parseCliArgs(['--round', 'r.json']);
  assert.equal(a.roundPath, 'r.json');
  assert.equal(a.dryRun, true);
  const b = parseCliArgs(['--round', 'r.json', '--live', '--max-groups', '3', '--delay-min', '10', '--delay-max', '20', '--media-dir', '/tmp/m', '--port', '9999']);
  assert.equal(b.dryRun, false);
  assert.equal(b.maxGroups, 3);
  assert.equal(b.delayMinSec, 10);
  assert.equal(b.delayMaxSec, 20);
  assert.equal(b.intervalSec, 10); // legacy --delay-min maps onto the interval
  const c = parseCliArgs(['--round', 'r.json', '--live', '--interval', '30']);
  assert.equal(c.intervalSec, 30);
  assert.equal(b.mediaDir, '/tmp/m');
  assert.throws(() => parseCliArgs([]), /--round/);
});
