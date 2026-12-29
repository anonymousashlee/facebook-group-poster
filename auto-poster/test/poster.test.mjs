import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { postToGroupOnPage, scaledUploadMs } from '../src/poster.js';

// Synthetic minimal group-composer fixture (not Facebook markup):
// "Write something..." opener -> contenteditable editor -> Photo/video ->
// hidden file input -> Post button that clears the editor on click.
// Variants: pending (shows pending text after Post), checkpoint (banner
// from the start), ratelimit (error text after Post, editor kept).
function fixtureHtml(variant = 'normal') {
  return `<!doctype html><html><body>
  ${variant === 'checkpoint' ? '<div>Enter the code we sent you to confirm your identity</div>' : ''}
  ${variant === 'checkpoint-late' ? '<div id="lateBanner" hidden></div>' : ''}
  ${variant === 'login-late' ? '<input id="latePw" type="password" hidden>' : ''}
  <button id="opener">Write something...</button>
  <div id="dialog" hidden>
    <div id="editor" contenteditable="true" role="textbox" aria-label="Write something..."></div>
    <button id="photoBtn">Photo/video</button>
    <input id="fileInput" type="file" accept="image/*,video/*" multiple hidden>
    <div id="preview"></div>
    <button id="postBtn" disabled>Post</button>
  </div>
  <div id="after"></div>
  <script>
    window.__postClicks = 0; window.__files = [];
    var editor = document.getElementById('editor');
    var postBtn = document.getElementById('postBtn');
    function refresh() {
      var hasText = editor.innerText.trim().length > 0;
      postBtn.disabled = !(hasText || window.__files.length > 0);
    }
    document.getElementById('opener').addEventListener('click', function () {
      document.getElementById('dialog').hidden = false;
    });
    editor.addEventListener('input', refresh);
    if (${JSON.stringify(variant)} === 'checkpoint-late') {
      editor.addEventListener('input', function () {
        var b = document.getElementById('lateBanner');
        b.hidden = false; b.textContent = 'Enter the security code we sent you';
      });
    }
    if (${JSON.stringify(variant)} === 'login-late') {
      editor.addEventListener('input', function () {
        document.getElementById('latePw').hidden = false;
      });
    }
    document.getElementById('photoBtn').addEventListener('click', function () {
      document.getElementById('fileInput').click();
    });
    document.getElementById('fileInput').addEventListener('change', function (e) {
      window.__files = Array.prototype.slice.call(e.target.files).map(function (f) { return f.name; });
      document.getElementById('preview').textContent = window.__files.join(',');
      refresh();
    });
    postBtn.addEventListener('click', function () {
      window.__postClicks++;
      var after = document.getElementById('after');
      if (${JSON.stringify(variant)} === 'ratelimit') {
        after.textContent = "You can't post right now. Please try again later.";
        return;
      }
      editor.innerText = '';
      document.getElementById('dialog').hidden = true;
      if (${JSON.stringify(variant)} === 'pending') {
        after.textContent = 'Your post is pending approval.';
      }
    });
  </script></body></html>`;
}

let browser;
before(async () => { browser = await chromium.launch({ headless: true }); });
after(async () => { await browser.close(); });

const GROUP = { uid: 'u1', fbId: '111', name: 'Test Group', url: 'https://www.facebook.com/groups/111/' };
const CFG = (extra = {}) => ({
  dryRun: false,
  mediaPaths: [],
  timeouts: { actionMs: 3000, uploadMs: 5000, classifyMs: 4000, chooserMs: 1500 },
  ...extra,
});

async function freshPage(html) {
  const page = await browser.newPage();
  await page.setContent(html);
  return page;
}

test('text post: fills composer and posts', async () => {
  const page = await freshPage(fixtureHtml());
  const out = await postToGroupOnPage(page, GROUP, { composed: 'Hello groups' }, CFG());
  assert.equal(out.outcome, 'posted');
  assert.equal(await page.evaluate(() => window.__postClicks), 1);
  await page.close();
});

test('link-only post fills just the link', async () => {
  const page = await freshPage(fixtureHtml());
  const out = await postToGroupOnPage(page, GROUP, { composed: 'https://example.com/deal' }, CFG());
  assert.equal(out.outcome, 'posted');
  await page.close();
});

test('photo attach: file reaches the composer and post enables', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fgp-media-'));
  const file = join(dir, 'photo.jpg');
  writeFileSync(file, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  const page = await freshPage(fixtureHtml());
  const out = await postToGroupOnPage(page, GROUP, { composed: 'Look' }, CFG({ mediaPaths: [file] }));
  assert.equal(out.outcome, 'posted');
  assert.deepEqual(await page.evaluate(() => window.__files), ['photo.jpg']);
  await page.close();
  rmSync(dir, { recursive: true, force: true });
});

test('dry-run fills but never clicks Post, saves screenshot', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'fgp-shots-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const page = await freshPage(fixtureHtml());
  const out = await postToGroupOnPage(page, GROUP, { composed: 'Draft only' }, CFG({ dryRun: true, shotDir: dir }));
  assert.equal(out.outcome, 'dry-run');
  assert.equal(await page.evaluate(() => window.__postClicks), 0);
  assert.ok(out.screenshot && existsSync(out.screenshot), 'screenshot saved');
  await page.close();
});

test('checkpoint page: failed/checkpoint, Post never clicked', async () => {
  const page = await freshPage(fixtureHtml('checkpoint'));
  const out = await postToGroupOnPage(page, GROUP, { composed: 'Hi' }, CFG());
  assert.equal(out.outcome, 'failed');
  assert.equal(out.reason, 'checkpoint');
  assert.equal(await page.evaluate(() => window.__postClicks), 0);
  await page.close();
});

test('pending-approval text after Post classifies pending', async () => {
  const page = await freshPage(fixtureHtml('pending'));
  const out = await postToGroupOnPage(page, GROUP, { composed: 'Hi' }, CFG());
  assert.equal(out.outcome, 'pending');
  await page.close();
});

test('rate-limit text after Post classifies failed/rate-limited', async () => {
  const page = await freshPage(fixtureHtml('ratelimit'));
  const out = await postToGroupOnPage(page, GROUP, { composed: 'Hi' }, CFG());
  assert.equal(out.outcome, 'failed');
  assert.equal(out.reason, 'rate-limited');
  await page.close();
});

test('late checkpoint after fill: failed/checkpoint, Post never clicked', async () => {
  const page = await freshPage(fixtureHtml('checkpoint-late'));
  const out = await postToGroupOnPage(page, GROUP, { composed: 'Hi' }, CFG());
  assert.equal(out.outcome, 'failed');
  assert.equal(out.reason, 'checkpoint');
  assert.equal(await page.evaluate(() => window.__postClicks), 0);
  await page.close();
});

test('late login wall after fill: failed/login-required, Post never clicked', async () => {
  const page = await freshPage(fixtureHtml('login-late'));
  const out = await postToGroupOnPage(page, GROUP, { composed: 'Hi' }, CFG());
  assert.equal(out.outcome, 'failed');
  assert.equal(out.reason, 'login-required');
  assert.equal(await page.evaluate(() => window.__postClicks), 0);
  await page.close();
});

test('scaledUploadMs: 60s floor, size-scaled above it, capped', () => {
  assert.equal(scaledUploadMs({}, { media: [] }), 60000);
  const big = scaledUploadMs({}, { media: [{ size: 100 * 1024 * 1024 }] });
  assert.ok(big > 60000 && big <= 600000, '100MB scales above floor, within cap: ' + big);
  assert.equal(scaledUploadMs({ uploadMaxMs: 90000 }, { media: [{ size: 100 * 1024 * 1024 }] }), 90000);
  assert.equal(scaledUploadMs({ timeouts: { uploadMs: 5000 } }, { media: [] }), 5000, 'configured base respected');
});

test('no composer on page: failed/composer-not-found', async () => {
  const page = await freshPage('<!doctype html><html><body><p>Nothing here</p></body></html>');
  const out = await postToGroupOnPage(page, GROUP, { composed: 'Hi' }, CFG());
  assert.equal(out.outcome, 'failed');
  assert.equal(out.reason, 'composer-not-found');
  await page.close();
});
