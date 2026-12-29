import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const SCRATCH = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(SCRATCH, '..', '..');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };

const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const file = path.join(ROOT, p === '/' ? 'index.html' : p);
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const pageUrl = `http://127.0.0.1:${server.address().port}/`;

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'fgp-cdp2-'));
const cdpPort = 19334;
const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', `--user-data-dir=${profile}`,
  '--window-size=1280,900', '--hide-scrollbars',
  `--remote-debugging-port=${cdpPort}`, '--remote-debugging-address=127.0.0.1', 'about:blank'
], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let ws; const results = [];
function check(name, ok, extra = '') { results.push({ name, ok: !!ok, extra: String(extra).slice(0, 200) }); }

try {
  let target = null;
  for (let i = 0; i < 50 && !target; i++) {
    try { const l = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json(); target = l.find(t => t.type === 'page'); } catch (e) {}
    if (!target) await sleep(200);
  }
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let seq = 0; const pending = new Map(); const exceptions = [];
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result); }
    else if (m.method === 'Runtime.exceptionThrown') exceptions.push(JSON.stringify(m.params.exceptionDetails?.exception?.description || '').slice(0, 300));
    else if (m.method === 'Page.javascriptDialogOpening') send('Page.handleJavaScriptDialog', { accept: true });
  };
  const send = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); });
  const evaluate = async expr => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400)); return r.result.value; };
  const waitReady = async () => { for (let i = 0; i < 50; i++) { if (await evaluate('document.readyState') === 'complete') break; await sleep(200); } await sleep(700); };
  const reload = async () => { await send('Page.reload'); await waitReady(); };

  await send('Page.enable'); await send('Runtime.enable'); await send('DOM.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await send('Page.navigate', { url: pageUrl }); await waitReady();
  check('fresh load: compose visible', await evaluate(`!document.getElementById('panel-compose').hidden`));

  // Facebook welcome (first-visit login option)
  check('welcome: visible on fresh load', await evaluate(`!document.getElementById('fb-welcome').hidden`));
  check('welcome: connect-to-facebook link opens facebook.com in a new tab', await evaluate(`(() => { const a = document.getElementById('fb-welcome-open-facebook'); return !!a && a.href === 'https://www.facebook.com/' && a.target === '_blank' && a.textContent.includes('Connect to Facebook'); })()`));

  await evaluate(`(() => { window.__origSetItemWelcome = Storage.prototype.setItem; Storage.prototype.setItem = function () { throw new Error('quota'); }; return true; })()`);
  await evaluate(`document.getElementById('fb-welcome-continue').click()`);
  await sleep(300);
  check('welcome: failed dismiss save keeps panel + failure toast', await evaluate(`!document.getElementById('fb-welcome').hidden && document.getElementById('toast').textContent.includes('Could not remember')`), await evaluate(`document.getElementById('toast').textContent`));
  await evaluate(`Storage.prototype.setItem = window.__origSetItemWelcome`);
  await evaluate(`document.getElementById('fb-welcome-continue').click()`);
  await sleep(300);
  await reload();
  check('welcome: dismiss hides panel and persists across reload', await evaluate(`document.getElementById('fb-welcome').hidden === true`));

  await evaluate(`localStorage.removeItem('fgp-state-v1')`);
  await reload();
  check('welcome: visible again after state cleared', await evaluate(`!document.getElementById('fb-welcome').hidden`));
  await evaluate(`document.getElementById('fb-welcome-connect').click()`);
  await sleep(300);
  check('welcome: no-App-ID login routes to Groups setup with focus', await evaluate(`!document.getElementById('panel-groups').hidden && document.getElementById('fb-setup-help').open === true && document.activeElement.id === 'fb-app-id'`), await evaluate(`document.activeElement && document.activeElement.id`));

  await evaluate(`localStorage.setItem('fgp-state-v1', JSON.stringify({ fbAppId: 'abc123' }))`);
  await reload();
  check('welcome: visible with invalid saved App ID', await evaluate(`!document.getElementById('fb-welcome').hidden`));
  await evaluate(`document.getElementById('fb-welcome-connect').click()`);
  await sleep(300);
  check('welcome: invalid-App-ID login routes to Groups setup with focus', await evaluate(`!document.getElementById('panel-groups').hidden && document.getElementById('fb-setup-help').open === true && document.activeElement.id === 'fb-app-id'`), await evaluate(`document.activeElement && document.activeElement.id + '|' + document.getElementById('toast').textContent`));

  await evaluate(`localStorage.setItem('fgp-state-v1', JSON.stringify({ fbAppId: '12345' }))`);
  await reload();
  check('welcome: visible with saved App ID', await evaluate(`!document.getElementById('fb-welcome').hidden`));
  await evaluate(`(() => {
    window.__origFetchWelcome = window.fetch.bind(window);
    window.fetch = async (url, opts) => {
      const u = String(url);
      if (u.includes('graph.facebook.com')) {
        let body = {};
        if (u.includes('/me/groups')) body = { data: [] };
        else if (u.includes('/me')) body = { name: 'Test User' };
        return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return window.__origFetchWelcome(url, opts);
    };
    if (!document.getElementById('facebook-jssdk')) {
      const s = document.createElement('script');
      s.id = 'facebook-jssdk';
      document.head.appendChild(s);
    }
    window.__FGP_TEST_SEAM = true;
    const fakeAuth = { accessToken: 'fake-token', userID: '42', grantedScopes: 'public_profile,email', expiresIn: 3600 };
    const fakeFB = {
      init() {},
      login(cb) { cb({ status: 'connected', authResponse: fakeAuth }); },
      getLoginStatus(cb) { cb({ status: 'connected', authResponse: fakeAuth }); },
      logout(cb) { cb({}); }
    };
    try { Object.defineProperty(window, 'FB', { value: fakeFB, configurable: true, writable: true }); }
    catch (e) { window.FB = fakeFB; }
    return true;
  })()`);
  await evaluate(`document.getElementById('fb-welcome-connect').click()`);
  let welcomeLoginOk = false;
  for (let i = 0; i < 20 && !welcomeLoginOk; i++) {
    welcomeLoginOk = await evaluate(`document.getElementById('fb-welcome').hidden === true && document.getElementById('fb-status').textContent.includes('Test User')`);
    if (!welcomeLoginOk) await sleep(300);
  }
  check('welcome: login dismisses welcome even with 0 synced groups', welcomeLoginOk, await evaluate(`document.getElementById('fb-status').textContent`));

  // Final-review fix: a session restored by the SDK at boot (empty sessionStorage,
  // saved App ID, not dismissed) must hide the welcome; disconnect must not resurrect it.
  const bootSeam = await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.__FGP_TEST_SEAM = true;
    (function () {
      var fakeAuth = { accessToken: 'fake-token', userID: '42', grantedScopes: 'public_profile,email', expiresIn: 3600 };
      window.FB = {
        init: function () {},
        login: function (cb) { cb({ status: 'connected', authResponse: fakeAuth }); },
        getLoginStatus: function (cb) { cb({ status: 'connected', authResponse: fakeAuth }); },
        logout: function (cb) { cb({}); }
      };
      var origFetch = window.fetch.bind(window);
      window.fetch = function (url, opts) {
        var u = String(url);
        if (u.indexOf('graph.facebook.com') !== -1) {
          var body = u.indexOf('/me/groups') !== -1 ? { data: [] } : (u.indexOf('/me') !== -1 ? { name: 'Test User' } : {});
          return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }
        return origFetch(url, opts);
      };
    })();
  ` });
  await evaluate(`(() => { window.sessionStorage.removeItem('fgp-fb-session-v1'); localStorage.setItem('fgp-state-v1', JSON.stringify({ fbAppId: '12345' })); return true; })()`);
  await reload();
  let sdkRestored = false;
  for (let i = 0; i < 25 && !sdkRestored; i++) {
    sdkRestored = await evaluate(`document.getElementById('fb-status').textContent.includes('Test User')`);
    if (!sdkRestored) await sleep(200);
  }
  check('welcome: SDK-restored session at boot hides welcome', sdkRestored && await evaluate(`document.getElementById('fb-welcome').hidden === true`), await evaluate(`document.getElementById('fb-status').textContent`));
  await evaluate(`document.getElementById('fb-disconnect-btn').click()`);
  await sleep(400);
  check('welcome: disconnect after SDK boot does not resurrect welcome', await evaluate(`document.getElementById('fb-status').textContent === 'Not connected' && document.getElementById('fb-welcome').hidden === true`), await evaluate(`document.getElementById('fb-status').textContent`));
  await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: bootSeam.identifier });

  // Connect-to-Facebook must run the real FB login once an App ID is saved:
  // boot status is not_authorized (welcome visible, Not connected), login() succeeds.
  const connectSeam = await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.__FGP_TEST_SEAM = true;
    (function () {
      var fakeAuth = { accessToken: 'fake-token', userID: '42', grantedScopes: 'public_profile,email', expiresIn: 3600 };
      window.FB = {
        init: function () {},
        login: function (cb) { cb({ status: 'connected', authResponse: fakeAuth }); },
        getLoginStatus: function (cb) { cb({ status: 'not_authorized', authResponse: null }); },
        logout: function (cb) { cb({}); }
      };
      var origFetch = window.fetch.bind(window);
      window.fetch = function (url, opts) {
        var u = String(url);
        if (u.indexOf('graph.facebook.com') !== -1) {
          var body = u.indexOf('/me/groups') !== -1 ? { data: [] } : (u.indexOf('/me') !== -1 ? { name: 'Test User' } : {});
          return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }
        return origFetch(url, opts);
      };
    })();
  ` });
  await evaluate(`(() => { window.sessionStorage.removeItem('fgp-fb-session-v1'); localStorage.setItem('fgp-state-v1', JSON.stringify({ fbAppId: '12345' })); return true; })()`);
  await reload();
  await sleep(500);
  const preClickState = await evaluate(`document.getElementById('fb-status').textContent + '|' + document.getElementById('fb-welcome').hidden`);
  await evaluate(`document.getElementById('fb-welcome-open-facebook').click()`);
  let connectBtnOk = false;
  for (let i = 0; i < 25 && !connectBtnOk; i++) {
    connectBtnOk = await evaluate(`document.getElementById('fb-status').textContent.includes('Test User') && document.getElementById('fb-welcome').hidden === true`);
    if (!connectBtnOk) await sleep(200);
  }
  check('welcome: connect-to-facebook runs FB login when App ID saved', connectBtnOk && preClickState.startsWith('Not connected'), preClickState + ' -> ' + await evaluate(`document.getElementById('fb-status').textContent`));
  await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: connectSeam.identifier });

  // Clean up welcome fake-login state so the checks below start as on a fresh profile
  await evaluate(`(() => { window.sessionStorage.removeItem('fgp-fb-session-v1'); localStorage.removeItem('fgp-state-v1'); return true; })()`);
  await reload();

  // Corrupt storage boot (Task 2 deferred item)
  await evaluate(`localStorage.setItem('fgp-state-v1', '{corrupt json')`);
  await reload();
  check('corrupt storage reload boots with empty draft', await evaluate(`document.getElementById('post-text').value === ''`));

  // Facebook card: no-App-ID boot state, then App ID persistence
  check('fb card: not connected + sync disabled with no App ID', await evaluate(`document.getElementById('fb-status').textContent === 'Not connected' && document.getElementById('fb-sync-btn').disabled === true`));
  await evaluate(`document.getElementById('fb-app-id').value = '12345'`);
  await evaluate(`document.getElementById('fb-save-app-id').click()`);
  await sleep(300);
  await reload(); await sleep(500);
  check('fb App ID persists after reload', await evaluate(`document.getElementById('fb-app-id').value === '12345'`));

  // Compose + persistence
  await evaluate(`(() => { const t = document.getElementById('post-text'); t.value = 'Hello groups'; t.dispatchEvent(new Event('input', { bubbles: true })); const l = document.getElementById('post-link'); l.value = 'https://example.com/a-video'; l.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await evaluate(`window.dispatchEvent(new Event('pagehide'))`);
  check('draft flushes on pagehide without waiting for debounce', await evaluate(`JSON.parse(localStorage.getItem('fgp-state-v1')).postText === 'Hello groups'`), await evaluate(`(JSON.parse(localStorage.getItem('fgp-state-v1')) || {}).postText`));
  await sleep(500); await reload();
  check('draft text+link persist after reload', await evaluate(`document.getElementById('post-text').value === 'Hello groups' && document.getElementById('post-link').value === 'https://example.com/a-video'`));

  // Media via CDP file input
  const doc = await send('DOM.getDocument', { depth: 1 });
  const q = await send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#media-input' });
  fs.writeFileSync(path.join(os.tmpdir(), 'fgp-note.txt'), 'x');
  fs.writeFileSync(path.join(os.tmpdir(), 'fgp-data.csv'), 'x');
  await send('DOM.setFileInputFiles', { files: [path.join(os.tmpdir(), 'fgp-note.txt'), path.join(os.tmpdir(), 'fgp-data.csv')], nodeId: q.nodeId });
  await evaluate(`document.getElementById('media-input').dispatchEvent(new Event('change'))`);
  await sleep(800);
  check('picker failures summarized in one toast naming every skipped file', await evaluate(`document.getElementById('toast').textContent.includes('fgp-note.txt') && document.getElementById('toast').textContent.includes('fgp-data.csv') && document.querySelectorAll('#media-list .media-item').length === 0`), await evaluate(`document.getElementById('toast').textContent`));
  await send('DOM.setFileInputFiles', { files: [path.join(ROOT, 'icons/icon-192.png')], nodeId: q.nodeId });
  await evaluate(`document.getElementById('media-input').dispatchEvent(new Event('change'))`);
  await sleep(1000);
  check('media thumbnail rendered', await evaluate(`document.querySelectorAll('#media-list .media-item').length === 1 && !!document.querySelector('#media-list img')`));
  check('media item shows filename caption', await evaluate(`document.querySelector('#media-list .media-name')?.textContent === 'icon-192.png'`), await evaluate(`document.querySelector('#media-list .media-item')?.textContent`));
  check('media remove button is at least 40px', await evaluate(`(() => { const b = document.querySelector('#media-list .media-remove'); if (!b) return false; const r = b.getBoundingClientRect(); return r.width >= 40 && r.height >= 40; })()`), await evaluate(`(() => { const b = document.querySelector('#media-list .media-remove'); if (!b) return 'none'; const r = b.getBoundingClientRect(); return r.width + 'x' + r.height; })()`));
  await reload(); await sleep(500);
  check('media thumbnail persists after reload (IndexedDB)', await evaluate(`document.querySelectorAll('#media-list .media-item').length === 1`));

  // Groups: garbage rejected, valid added
  await evaluate(`document.querySelector('[data-tab="groups"]').click()`);
  await evaluate(`(() => { const u = document.getElementById('group-url'); u.value = 'not a group'; return true; })()`);
  await evaluate(`document.getElementById('group-add-btn').click()`);
  await sleep(300);
  check('garbage group rejected', await evaluate(`JSON.parse(localStorage.getItem('fgp-state-v1')).groups.length === 0`));
  await evaluate(`(() => { document.getElementById('group-name').value = 'Test Deals'; const u = document.getElementById('group-url'); u.value = 'https://www.facebook.com/groups/123456789/?ref=share'; return true; })()`);
  await evaluate(`document.getElementById('group-add-btn').click()`);
  await sleep(300);
  const g = await evaluate(`JSON.stringify(JSON.parse(localStorage.getItem('fgp-state-v1')).groups[0] || null)`);
  const gObj = JSON.parse(g);
  check('valid group added with parsed id/url', gObj && gObj.fbId === '123456789' && gObj.name === 'Test Deals' && gObj.url === 'https://www.facebook.com/groups/123456789%2F'.replace('%2F', '/'), g);
  check('group row rendered', await evaluate(`document.getElementById('group-list').textContent.includes('Test Deals')`));

  // Queue
  await evaluate(`document.querySelector('[data-tab="queue"]').click()`);
  await sleep(300);
  check('queue current group + progress', await evaluate(`document.getElementById('queue-current').textContent.includes('Test Deals') && document.getElementById('progress-text').textContent.includes('0 of 1 done')`));
  check('queue current card numbers the group (n of N)', await evaluate(`document.getElementById('queue-current').textContent.includes('Group 1 of 1')`), await evaluate(`document.getElementById('queue-current').textContent`));
  check('delay hint is not a live region (no per-second announcements)', await evaluate(`document.getElementById('delay-hint').getAttribute('aria-live') === null`));
  check('queue: not-on-timeline note visible', await evaluate(`document.getElementById('queue-timeline-note')?.textContent.includes('not on your timeline')`));
  check('open-group fallback link visible with href', await evaluate(`(() => { const a = document.getElementById('group-open-link'); return !a.hidden && a.href.includes('groups/123456789'); })()`));
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(os.tmpdir(), 'fgp-verify-queue-390.png'), Buffer.from(shot.data, 'base64'));

  // Fix pass: copy-only must guarantee a text copy (never the combined ClipboardItem write)
  await evaluate(`(() => { window.__clipCalls = []; const fake = { write: async () => { window.__clipCalls.push('write'); }, writeText: async t => { window.__clipCalls.push('text:' + t); } }; try { Object.defineProperty(window.navigator, 'clipboard', { value: fake, configurable: true }); } catch (e) { window.navigator.clipboard = fake; } return true; })()`);
  await evaluate(`document.getElementById('btn-copy-only').click()`);
  await sleep(600);
  check('copy-only uses text copy, never combined write', await evaluate(`window.__clipCalls.length === 1 && window.__clipCalls[0].startsWith('text:')`), await evaluate(`JSON.stringify(window.__clipCalls || [])`));

  // Fix pass: a failed save must not be overwritten by a success toast
  await evaluate(`(() => { window.__origSetItem = Storage.prototype.setItem; Storage.prototype.setItem = function () { throw new Error('quota'); }; return true; })()`);
  await evaluate(`document.getElementById('btn-posted').click()`);
  await sleep(300);
  check('save failure toast is not overwritten by success toast', await evaluate(`document.getElementById('toast').textContent.includes('Could not save')`), await evaluate(`document.getElementById('toast').textContent`));
  await evaluate(`Storage.prototype.setItem = window.__origSetItem`);

  // Fix pass: tapping the status chip clears a mistaken mark
  await evaluate(`document.querySelector('.chip-btn')?.click()`);
  await sleep(300);
  check('chip tap clears mistaken mark (undo)', await evaluate(`document.getElementById('progress-text').textContent.includes('0 of 1 done')`));

  await evaluate(`document.getElementById('btn-posted').click()`);
  await sleep(300);
  check('mark posted updates progress + storage', await evaluate(`document.getElementById('progress-text').textContent.includes('1 of 1 done') && Object.values(JSON.parse(localStorage.getItem('fgp-state-v1')).records)[0]?.status === 'posted'`));
  await reload(); await sleep(300);
  await evaluate(`document.querySelector('[data-tab="queue"]').click()`);
  check('queue progress persists mid-round reload', await evaluate(`document.getElementById('progress-text').textContent.includes('1 of 1 done')`));
  await evaluate(`document.getElementById('btn-reset-round').click()`);
  await sleep(300);
  check('reset round clears marks', await evaluate(`document.getElementById('progress-text').textContent.includes('0 of 1 done')`));
  await evaluate(`document.getElementById('btn-clear-media').click()`);
  await sleep(800);
  check('clear media empties media list + state', await evaluate(`document.querySelectorAll('#media-list .media-item').length === 0 && JSON.parse(localStorage.getItem('fgp-state-v1')).media.length === 0`));

  await evaluate(`(() => { const s = JSON.parse(localStorage.getItem('fgp-state-v1')); s.media = [{ uid: 'vid1', name: 'clip.mp4', kind: 'video', mime: 'video/mp4', size: 1 }]; localStorage.setItem('fgp-state-v1', JSON.stringify(s)); return true; })()`);
  await reload(); await sleep(500);
  check('one-video hint shows as soon as a video is attached', await evaluate(`!document.getElementById('media-note').hidden`));
  check('video item shows filename caption', await evaluate(`document.querySelector('#media-list .media-name')?.textContent === 'clip.mp4'`), await evaluate(`document.querySelector('#media-list .media-item')?.textContent`));

  await evaluate(`document.querySelector('[data-tab="compose"]').click()`);
  await sleep(200);
  check('compose: selected-groups link shows ticked count', await evaluate(`(document.getElementById('compose-groups-link')?.textContent || '').includes('1 group selected')`), await evaluate(`document.getElementById('compose-groups-link')?.textContent`));
  check('compose: send link enabled with a group selected', await evaluate(`document.getElementById('compose-send-link')?.disabled === false`));
  await evaluate(`(() => { window.__openedUrl = ''; window.__origOpen = window.open.bind(window); window.open = function (u) { window.__openedUrl = String(u); return {}; }; window.__clipCalls = []; const fake = { write: async () => { window.__clipCalls.push('write'); }, writeText: async t => { window.__clipCalls.push('text:' + t); } }; try { Object.defineProperty(window.navigator, 'clipboard', { value: fake, configurable: true }); } catch (e) { window.navigator.clipboard = fake; } return true; })()`);
  await evaluate(`document.getElementById('compose-send-link')?.click()`);
  await sleep(200);
  check('compose: send link opens queue', await evaluate(`!document.getElementById('panel-queue').hidden`));
  await evaluate(`document.querySelector('[data-tab="compose"]').click()`);
  await evaluate(`document.getElementById('compose-groups-link')?.click()`);
  await sleep(200);
  check('compose: groups link opens groups with checkmarks', await evaluate(`!document.getElementById('panel-groups').hidden && document.querySelectorAll('#group-list input[type=checkbox]:checked').length === 1`));
  check('compose: all groups listed with checkmarks', await evaluate(`document.querySelectorAll('#compose-group-list .compose-group-row').length === 1 && document.querySelector('#compose-group-list input[type=checkbox]:checked') !== null && document.querySelector('#compose-group-list').textContent.includes('Test Deals')`));
  await evaluate(`document.querySelector('#compose-group-list input[type=checkbox]')?.click()`);
  await sleep(300);
  check('compose: unticking a group syncs count, queue and groups tab', await evaluate(`document.getElementById('compose-groups-link').textContent.includes('0 groups selected') && document.getElementById('compose-send-link').disabled === true && document.querySelector('#group-list input[type=checkbox]').checked === false`));
  await evaluate(`document.querySelector('#compose-group-list input[type=checkbox]')?.click()`);
  await sleep(300);
  check('compose: re-ticking restores count 1 everywhere', await evaluate(`document.getElementById('compose-groups-link').textContent.includes('1 group selected') && document.querySelector('#group-list input[type=checkbox]').checked === true && document.querySelector('#queue-list').textContent.includes('Test Deals')`));
  check('queue: round list rows have per-group checkmarks', await evaluate(`document.querySelectorAll('#queue-list input[type=checkbox]').length === 1 && document.querySelector('#queue-list input[type=checkbox]').checked === true`));
  await evaluate(`document.querySelector('#queue-list input[type=checkbox]')?.click()`);
  await sleep(300);
  check('queue: unticking in round list syncs compose and groups tab', await evaluate(`document.getElementById('compose-groups-link').textContent.includes('0 groups selected') && document.querySelector('#compose-group-list input[type=checkbox]').checked === false && document.querySelector('#group-list input[type=checkbox]').checked === false`));
  await evaluate(`document.querySelector('#queue-list input[type=checkbox]')?.click()`);
  await sleep(300);
  check('queue: re-ticking in round list restores selection everywhere', await evaluate(`document.getElementById('compose-groups-link').textContent.includes('1 group selected') && document.querySelector('#compose-group-list input[type=checkbox]').checked === true && document.querySelector('#group-list input[type=checkbox]').checked === true`));
  check('compose: Publish button labels the action', await evaluate(`(document.getElementById('compose-send-link')?.textContent || '').includes('Publish') && (document.getElementById('btn-copy-open')?.textContent || '').includes('Publish')`));
  await evaluate(`document.querySelector('[data-tab="compose"]').click()`);
  await sleep(200);
  await evaluate(`window.__openedUrl = ''; window.__clipCalls = []; document.getElementById('compose-send-link').click()`);
  await sleep(800);
  check('compose: Publish copies post and opens next ticked group', await evaluate(`window.__openedUrl.includes('groups/123456789') && window.__clipCalls.length >= 1 && !document.getElementById('panel-queue').hidden`), await evaluate(`window.__openedUrl + '|' + JSON.stringify(window.__clipCalls || [])`));
  await evaluate(`window.open = window.__origOpen`);

  // Facebook Login + sync with a fake SDK and stubbed Graph fetch
  await evaluate(`document.querySelector('[data-tab="groups"]').click()`);
  await sleep(200);
  await evaluate(`(() => {
    window.__fbGroupsMode = 'data';
    window.__fbLoginMode = 'ok';
    window.__origFetch = window.fetch.bind(window);
    window.fetch = async (url, opts) => {
      const u = String(url);
      if (u.includes('graph.facebook.com')) {
        let body = {}; let status = 200;
        const mode = window.__fbGroupsMode;
        if (mode === 'error190') { status = 400; body = { error: { code: 190, message: 'Session expired' } }; }
        else if (u.includes('after=PAGE2')) {
          if (mode === 'page2error') { status = 400; body = { error: { code: 190, message: 'Session expired' } }; }
          else { body = { data: [{ id: '555000333', name: 'Page Two' }] }; }
        }
        else if (u.includes('/me/groups')) {
          if (mode === 'empty') body = { data: [] };
          else if (mode === 'paged') body = { data: [{ id: '555000111', name: 'Synced Cars' }], paging: { next: 'https://graph.facebook.com/v27.0/me/groups?after=PAGE2' } };
          else if (mode === 'page2error') body = { data: [{ id: '555000999', name: 'Should Not Merge' }], paging: { next: 'https://graph.facebook.com/v27.0/me/groups?after=PAGE2' } };
          else if (mode === 'evilnext') body = { data: [{ id: '555000777', name: 'Evil Next Page' }], paging: { next: 'https://evil.example/steal' } };
          else body = { data: [{ id: '555000111', name: 'Synced Cars' }, { id: '555000222', name: 'Synced Bikes' }] };
        }
        else if (u.includes('/me')) { body = { name: 'Test User' }; }
        return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
      }
      return window.__origFetch(url, opts);
    };
    if (!document.getElementById('facebook-jssdk')) {
      const s = document.createElement('script');
      s.id = 'facebook-jssdk';
      document.head.appendChild(s);
    }
    window.__FGP_TEST_SEAM = true;
    const fakeAuth = { accessToken: 'fake-token', userID: '42', grantedScopes: 'public_profile,email', expiresIn: 3600 };
    const fakeFB = {
      init() {},
      login(cb, opts) {
        window.__fbLoginScope = opts && opts.scope;
        if (window.__fbLoginMode === 'denied') { cb({ status: 'not_authorized', authResponse: null }); return; }
        if (window.__fbLoginMode === 'noscope') { cb({ status: 'connected', authResponse: Object.assign({}, fakeAuth, { grantedScopes: 'public_profile,email' }) }); return; }
        cb({ status: 'connected', authResponse: fakeAuth });
      },
      getLoginStatus(cb) { cb({ status: 'connected', authResponse: fakeAuth }); },
      logout(cb) { cb({}); }
    };
    try { Object.defineProperty(window, 'FB', { value: fakeFB, configurable: true, writable: true }); }
    catch (e) { window.FB = fakeFB; }
    return true;
  })()`);
  await evaluate(`document.getElementById('fb-connect-btn').click()`);
  await sleep(1200);
  const fbStored = await evaluate(`JSON.stringify(JSON.parse(localStorage.getItem('fgp-state-v1')).groups.map(g => g.fbId))`);
  check('fake FB connect: connected status + synced groups merged', await evaluate(`document.getElementById('fb-status').textContent.includes('Test User') && document.getElementById('group-list').textContent.includes('Synced Cars') && document.getElementById('group-list').textContent.includes('Synced Bikes')`), fbStored);
  check('fake FB connect: last-synced recorded', await evaluate(`!document.getElementById('fb-last-sync').textContent.includes('never') && JSON.parse(localStorage.getItem('fgp-state-v1')).groups.some(g => g.fbId === '555000111')`), fbStored);
  check('FB login requests only public_profile,email (groups scope unavailable)', await evaluate(`window.__fbLoginScope === 'public_profile,email'`), await evaluate(`String(window.__fbLoginScope)`));

  await evaluate(`window.__fbGroupsMode = 'empty'`);
  await evaluate(`document.getElementById('fb-sync-btn').click()`);
  await sleep(800);
  check('empty FB response: clear 0-groups message referencing existing groups, groups untouched', await evaluate(`document.getElementById('fb-sync-result').textContent.includes('Facebook API returned 0 groups') && document.getElementById('fb-sync-result').textContent.includes('Your 3 groups below are unaffected') && !document.getElementById('fb-sync-result').textContent.includes('may not be listed') && JSON.parse(localStorage.getItem('fgp-state-v1')).groups.filter(g => g.fbId.startsWith('555')).every(g => g.enabled === true)`), await evaluate(`document.getElementById('fb-sync-result').textContent`));

  await evaluate(`window.__fbGroupsMode = 'error190'`);
  await evaluate(`document.getElementById('fb-sync-btn').click()`);
  await sleep(800);
  check('FB 190 expiry: session-expired message, disconnected, groups unchanged', await evaluate(`document.getElementById('fb-sync-result').textContent.includes('session expired') && document.getElementById('fb-status').textContent === 'Not connected' && JSON.parse(localStorage.getItem('fgp-state-v1')).groups.length === 3`));

  await evaluate(`window.__fbGroupsMode = 'data'`);
  await evaluate(`document.getElementById('fb-connect-btn').click()`);
  await sleep(1200);
  check('fake FB reconnect after expiry', await evaluate(`document.getElementById('fb-status').textContent.includes('Test User')`));
  await evaluate(`document.getElementById('fb-disconnect-btn').click()`);
  await sleep(500);
  check('FB disconnect clears session token + status', await evaluate(`window.sessionStorage.getItem('fgp-fb-session-v1') === null && document.getElementById('fb-status').textContent === 'Not connected'`));

  // Review edge cases: denied login, missing scope, pagination, App ID changes, stale boot
  await evaluate(`window.__fbLoginMode = 'denied'`);
  await evaluate(`document.getElementById('fb-connect-btn').click()`);
  await sleep(800);
  check('denied login: not connected + sync disabled + toast', await evaluate(`document.getElementById('fb-status').textContent === 'Not connected' && document.getElementById('fb-sync-btn').disabled === true && document.getElementById('toast').textContent.includes('was not completed')`));
  await evaluate(`window.__fbLoginMode = 'ok'`);

  await evaluate(`window.__fbLoginMode = 'noscope'; window.__fbGroupsMode = 'data';`);
  await evaluate(`document.getElementById('fb-connect-btn').click()`);
  await sleep(1500);
  check('sync without groups scope: groups returned, no misleading permission guidance', await evaluate(`document.getElementById('fb-sync-result').textContent.includes('groups returned') && !document.getElementById('fb-sync-result').textContent.includes('Groups permission was not granted') && document.getElementById('fb-status').textContent.includes('Test User')`), await evaluate(`document.getElementById('fb-sync-result').textContent`));
  await evaluate(`window.__fbLoginMode = 'ok'`);
  await evaluate(`document.getElementById('fb-disconnect-btn').click()`);
  await sleep(400);

  await evaluate(`window.__fbGroupsMode = 'paged'`);
  await evaluate(`document.getElementById('fb-connect-btn').click()`);
  await sleep(1500);
  check('two-page sync merges page 2 groups', await evaluate(`document.getElementById('group-list').textContent.includes('Page Two') && JSON.parse(localStorage.getItem('fgp-state-v1')).groups.some(g => g.fbId === '555000333')`));

  await evaluate(`window.__fbBeforeCount = JSON.parse(localStorage.getItem('fgp-state-v1')).groups.length`);
  await evaluate(`window.__fbGroupsMode = 'page2error'`);
  await evaluate(`document.getElementById('fb-sync-btn').click()`);
  await sleep(1200);
  check('page-2 190: no half-merge, session cleared', await evaluate(`document.getElementById('fb-sync-result').textContent.includes('session expired') && document.getElementById('fb-status').textContent === 'Not connected' && JSON.parse(localStorage.getItem('fgp-state-v1')).groups.length === window.__fbBeforeCount && !JSON.parse(localStorage.getItem('fgp-state-v1')).groups.some(g => g.fbId === '555000999')`));

  await evaluate(`window.__fbGroupsMode = 'data'`);
  await evaluate(`document.getElementById('fb-connect-btn').click()`);
  await sleep(1200);
  await evaluate(`document.getElementById('fb-disconnect-btn').click()`);
  await sleep(400);
  await evaluate(`window.__fbGroupsMode = 'evilnext'`);
  await evaluate(`document.getElementById('fb-connect-btn').click()`);
  await sleep(1500);
  check('evil paging.next origin not followed; page 1 still merges', await evaluate(`document.getElementById('group-list').textContent.includes('Evil Next Page') && document.getElementById('fb-sync-result').textContent.includes('returned') && document.getElementById('fb-status').textContent.includes('Test User')`));

  await evaluate(`document.getElementById('fb-disconnect-btn').click()`);
  await sleep(400);
  await evaluate(`document.getElementById('fb-app-id').value = 'abc'`);
  await evaluate(`document.getElementById('fb-save-app-id').click()`);
  await sleep(300);
  check('invalid App ID rejected, saved ID unchanged', await evaluate(`document.getElementById('toast').textContent.includes('does not look like') && JSON.parse(localStorage.getItem('fgp-state-v1')).fbAppId === '12345'`));
  await evaluate(`document.getElementById('fb-app-id').value = '67890'`);
  await evaluate(`document.getElementById('fb-save-app-id').click()`);
  await sleep(300);
  check('changed App ID saved + session reset', await evaluate(`JSON.parse(localStorage.getItem('fgp-state-v1')).fbAppId === '67890' && window.sessionStorage.getItem('fgp-fb-session-v1') === null && document.getElementById('toast').textContent.includes('tap Connect Facebook')`));
  await evaluate(`document.getElementById('fb-app-id').value = '12345'`);
  await evaluate(`document.getElementById('fb-save-app-id').click()`);
  await sleep(300);

  await evaluate(`window.sessionStorage.setItem('fgp-fb-session-v1', JSON.stringify({ accessToken: 'stale-token', userID: '42', appId: '12345', grantedScopes: 'public_profile', name: 'Stale User', expiresAt: Date.now() + 3600000 }))`);
  await reload();
  let staleCleared = false;
  for (let i = 0; i < 60 && !staleCleared; i++) {
    staleCleared = await evaluate(`window.sessionStorage.getItem('fgp-fb-session-v1') === null`);
    if (!staleCleared) await sleep(300);
  }
  check('boot with stale session + denied status clears session', staleCleared && await evaluate(`document.getElementById('fb-status').textContent === 'Not connected'`));

  const inj = await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__FGP_TEST_SEAM = true; window.FB = { init() { throw new Error('blocked'); } };` });
  await reload();
  let blockedStatus = false;
  for (let i = 0; i < 60 && !blockedStatus; i++) {
    blockedStatus = await evaluate(`document.getElementById('fb-status').textContent.includes('could not check')`);
    if (!blockedStatus) await sleep(300);
  }
  check('blocked SDK boot: could-not-check status, app still renders', blockedStatus && await evaluate(`!!document.getElementById('group-add-btn') && !!document.getElementById('post-text')`));
  await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: inj.identifier });
  // Facebook page sync: bookmarklet copy, nonce-gated message import, paste imports
  await evaluate(`document.querySelector('[data-tab="groups"]').click()`);
  await sleep(200);
  await evaluate(`(() => { window.__bmCode = ''; Object.defineProperty(window.navigator, 'clipboard', { value: { writeText: async t => { window.__bmCode = t; }, readText: async () => window.__bmCode }, configurable: true }); return true; })()`);
  await evaluate(`document.getElementById('page-copy-bookmarklet-btn').click()`);
  await sleep(500);
  check('bookmarklet copy stores javascript: code with import payload', await evaluate(`window.__bmCode.startsWith('javascript:') && decodeURIComponent(window.__bmCode).includes('fgp-groups-import') && decodeURIComponent(window.__bmCode).includes('/groups/')`));
  check('bookmarklet code parses as JS', await evaluate(`(() => { try { new Function(decodeURIComponent(window.__bmCode).slice('javascript:'.length)); return true; } catch (e) { return false; } })()`));

  await evaluate(`window.__openedUrl = ''; window.open = u => { window.__openedUrl = String(u); return null; }; true`);
  await evaluate(`document.getElementById('page-open-fb-btn').click()`);
  await sleep(300);
  check('open Your Groups issues nonce-gated URL + pending nonce', await evaluate(`window.__openedUrl.startsWith('https://www.facebook.com/groups/joins/#fgp-sync=') && !!window.sessionStorage.getItem('fgp-page-sync-nonce')`));

  await evaluate(`window.dispatchEvent(new MessageEvent('message', { origin: 'https://www.facebook.com', data: { type: 'fgp-groups-import', version: 1, nonce: 'wrong-nonce', groups: [{ fbId: '999000', name: 'Wrong Nonce' }] } })); true`);
  await sleep(300);
  check('wrong-nonce message ignored', await evaluate(`!JSON.parse(localStorage.getItem('fgp-state-v1')).groups.some(g => g.fbId === '999000')`));

  const pendingNow1 = await evaluate(`JSON.parse(window.sessionStorage.getItem('fgp-page-sync-nonce')).nonce`);
  await evaluate(`window.dispatchEvent(new MessageEvent('message', { origin: 'https://evil.example', data: { type: 'fgp-groups-import', version: 1, nonce: ${JSON.stringify(pendingNow1)}, groups: [{ fbId: '999001', name: 'Wrong Origin' }] } })); true`);
  await sleep(300);
  check('wrong-origin message ignored even with correct nonce', await evaluate(`!JSON.parse(localStorage.getItem('fgp-state-v1')).groups.some(g => g.fbId === '999001')`));
  await evaluate(`window.dispatchEvent(new MessageEvent('message', { origin: 'https://www.facebook.com', data: { type: 'fgp-groups-import', version: 2, nonce: ${JSON.stringify(pendingNow1)}, groups: [{ fbId: '999002', name: 'Malformed Version' }] } })); true`);
  await sleep(300);
  check('malformed version message ignored', await evaluate(`!JSON.parse(localStorage.getItem('fgp-state-v1')).groups.some(g => g.fbId === '999002')`));
  await evaluate(`(() => { const p = JSON.parse(window.sessionStorage.getItem('fgp-page-sync-nonce')); p.expiresAt = Date.now() - 1000; window.sessionStorage.setItem('fgp-page-sync-nonce', JSON.stringify(p)); return true; })()`);
  await evaluate(`window.dispatchEvent(new MessageEvent('message', { origin: 'https://www.facebook.com', data: { type: 'fgp-groups-import', version: 1, nonce: ${JSON.stringify(pendingNow1)}, groups: [{ fbId: '999003', name: 'Expired Nonce' }] } })); true`);
  await sleep(300);
  check('expired nonce message ignored', await evaluate(`!JSON.parse(localStorage.getItem('fgp-state-v1')).groups.some(g => g.fbId === '999003')`));
  await evaluate(`document.getElementById('page-open-fb-btn').click()`);
  await sleep(300);

  await evaluate(`document.querySelector('[data-tab="queue"]').click()`);
  await sleep(300);
  await evaluate(`window.__postedUid = JSON.parse(localStorage.getItem('fgp-state-v1')).groups[0]?.uid`);
  await evaluate(`document.getElementById('btn-posted').click()`);
  await sleep(300);
  check('pre-import: posted record exists', await evaluate(`JSON.parse(localStorage.getItem('fgp-state-v1')).records[window.__postedUid]?.status === 'posted'`), await evaluate(`JSON.stringify({ progress: document.getElementById('progress-text').textContent, postedDisabled: document.getElementById('btn-posted').disabled, uid: window.__postedUid, enabled: JSON.parse(localStorage.getItem('fgp-state-v1')).groups.map(g => g.enabled) })`));

  const beforeZeroState = await evaluate(`localStorage.getItem('fgp-state-v1')`);
  const zeroNonce = await evaluate(`JSON.parse(window.sessionStorage.getItem('fgp-page-sync-nonce')).nonce`);
  await evaluate(`window.dispatchEvent(new MessageEvent('message', { origin: 'https://www.facebook.com', data: { type: 'fgp-groups-import', version: 1, nonce: ${JSON.stringify(zeroNonce)}, groups: [] } })); true`);
  await sleep(500);
  const afterZeroState = await evaluate(`localStorage.getItem('fgp-state-v1')`);
  check('zero-groups message changes nothing and keeps nonce', afterZeroState === beforeZeroState && await evaluate(`window.sessionStorage.getItem('fgp-page-sync-nonce') !== null && document.getElementById('page-import-result').textContent.includes('Found 0 groups')`));

  await evaluate(`document.querySelector('[data-tab="groups"]').click()`);
  const pageNonce = await evaluate(`JSON.parse(window.sessionStorage.getItem('fgp-page-sync-nonce') || 'null')?.nonce || ''`);
  await evaluate(`window.dispatchEvent(new MessageEvent('message', { origin: 'https://www.facebook.com', data: { type: 'fgp-groups-import', version: 1, nonce: ${JSON.stringify(pageNonce)}, groups: [{ fbId: '777000111', name: 'Page Imported Cars' }, { fbId: '123456789', name: 'Test Deals' }] } })); true`);
  await sleep(800);
  check('correct-nonce message merges + clears nonce + unticks absent', await evaluate(`window.sessionStorage.getItem('fgp-page-sync-nonce') === null && document.getElementById('page-import-result').textContent.includes('groups found on Facebook page') && JSON.parse(localStorage.getItem('fgp-state-v1')).groups.some(g => g.fbId === '777000111') && JSON.parse(localStorage.getItem('fgp-state-v1')).groups.filter(g => g.fbId === '555000111').every(g => g.enabled === false && g.notInLastSync === true)`));
  check('page import preserves posted record', await evaluate(`JSON.parse(localStorage.getItem('fgp-state-v1')).records[window.__postedUid]?.status === 'posted'`));

  await evaluate(`window.dispatchEvent(new MessageEvent('message', { origin: 'https://www.facebook.com', data: { type: 'fgp-groups-import', version: 1, nonce: ${JSON.stringify(pageNonce)}, groups: [{ fbId: '424242', name: 'Replay Should Not Add' }] } })); true`);
  await sleep(400);
  check('replayed correct-nonce message ignored', await evaluate(`!JSON.parse(localStorage.getItem('fgp-state-v1')).groups.some(g => g.fbId === '424242')`));

  await evaluate(`(() => { const box = document.getElementById('page-paste-box'); box.focus(); const dt = new DataTransfer(); dt.setData('text/html', '<a href="https://www.facebook.com/groups/888000222/">Pasted Bikes</a><a href="/groups/joins/">Joins</a>'); dt.setData('text/plain', 'ignored'); box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); return true; })()`);
  await sleep(200);
  await evaluate(`document.getElementById('page-import-btn').click()`);
  await sleep(500);
  check('paste HTML imports group, reserved joins excluded', await evaluate(`JSON.parse(localStorage.getItem('fgp-state-v1')).groups.some(g => g.fbId === '888000222' && g.name === 'Pasted Bikes') && !JSON.parse(localStorage.getItem('fgp-state-v1')).groups.some(g => g.fbId === 'joins')`));

  await evaluate(`(() => { const box = document.getElementById('page-paste-box'); box.focus(); const dt = new DataTransfer(); dt.setData('text/plain', JSON.stringify({ type: 'fgp-groups-import', version: 1, groups: [{ fbId: '999000333', name: 'Json Cars' }] })); box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); return true; })()`);
  await sleep(200);
  await evaluate(`document.getElementById('page-import-btn').click()`);
  await sleep(500);
  check('paste bookmarklet JSON imports groups missing opener', await evaluate(`JSON.parse(localStorage.getItem('fgp-state-v1')).groups.some(g => g.fbId === '999000333' && g.name === 'Json Cars')`));

  const beforeEmptyCount = await evaluate(`JSON.parse(localStorage.getItem('fgp-state-v1')).groups.length`);
  await evaluate(`(() => { const box = document.getElementById('page-paste-box'); box.focus(); const dt = new DataTransfer(); dt.setData('text/plain', 'hello no links'); dt.setData('text/html', ''); box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); return true; })()`);
  await sleep(200);
  await evaluate(`document.getElementById('page-import-btn').click()`);
  await sleep(400);
  check('empty paste imports nothing', await evaluate(`document.getElementById('page-import-result').textContent.includes('No group links found')`) && (await evaluate(`JSON.parse(localStorage.getItem('fgp-state-v1')).groups.length`)) === beforeEmptyCount, String(beforeEmptyCount));

  await evaluate(`(() => { const box = document.getElementById('page-paste-box'); box.focus(); const dt = new DataTransfer(); dt.setData('text/plain', 'javascript:(function()%7Breturn%201%7D)();'); dt.setData('text/html', ''); box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); return true; })()`);
  await sleep(200);
  await evaluate(`document.getElementById('page-import-btn').click()`);
  await sleep(400);
  check('paste of bookmarklet code explains itself', await evaluate(`document.getElementById('page-import-result').textContent.includes('bookmarklet code itself')`) && (await evaluate(`JSON.parse(localStorage.getItem('fgp-state-v1')).groups.length`)) === beforeEmptyCount, await evaluate(`document.getElementById('page-import-result').textContent`));

  // Bookmarklet execution against a fake Your Groups DOM (iframe)
  await evaluate(`(() => {
    const frame = document.createElement('iframe');
    frame.id = 'fake-fb-frame';
    frame.style.display = 'none';
    document.body.appendChild(frame);
    const doc = frame.contentDocument;
    doc.open();
    doc.write('<html><body>' +
      '<a href="https://www.facebook.com/groups/111000/?ref=share">Fake Cars</a>' +
      '<a href="/groups/222000/" aria-label="Fake Bikes"></a>' +
      '<div><a href="/groups/333000/"></a>Parent Named Group\\nsecond line</div>' +
      '<a href="/groups/JOINS/">Joins</a>' +
      '<a href="https://www.facebook.com/groups/111000/">Dup Cars</a>' +
      '<a href="/groups/444000/">UnreadSara Rao approved your post in Real Group Four.2h</a>' +
      '<a href="https://www.facebook.com/groups/444000/">Real Group Four</a>' +
      '<a href="/groups/555000/">UnreadTom Lee reacted to your photo in Only Notif Group.1h</a>' +
      '<a href="/groups/666000/">Real SixLast active 2 hours ago</a>' +
      '</body></html>');
    doc.close();
    const w = frame.contentWindow;
    w.location.hash = 'fgp-sync=TESTNONCE123';
    w.__posted = null; w.__postedOrigin = null; w.__clip = ''; w.__alertMsg = '';
    w.opener = { closed: false, postMessage: function (p, o) { w.__posted = p; w.__postedOrigin = o; } };
    w.alert = function (m) { w.__alertMsg = String(m); };
    w.scrollBy = function () {};
    try { Object.defineProperty(w.navigator, 'clipboard', { value: { writeText: async t => { w.__clip = t; } }, configurable: true }); } catch (e) {}
    return true;
  })()`);
  await evaluate(`document.getElementById('fake-fb-frame').contentWindow.eval(decodeURIComponent(window.__bmCode).slice('javascript:'.length))`);
  let bmPosted = false;
  for (let i = 0; i < 50 && !bmPosted; i++) {
    bmPosted = await evaluate(`!!(document.getElementById('fake-fb-frame').contentWindow.__posted)`);
    if (!bmPosted) await sleep(300);
  }
  check('bookmarklet fake-DOM run posts collected groups to app origin', bmPosted && await evaluate(`(() => { const w = document.getElementById('fake-fb-frame').contentWindow; const ids = (w.__posted.groups || []).map(g => g.fbId); return w.__posted.nonce === 'TESTNONCE123' && w.__postedOrigin === window.location.origin && ids.join(',') === '111000,222000,333000,444000,555000,666000' && w.__posted.groups[0].name === 'Fake Cars' && w.__posted.groups[1].name === 'Fake Bikes' && w.__posted.groups[2].name === 'Parent Named Group'; })()`));
  check('bookmarklet prefers real name link over notification text', bmPosted && await evaluate(`(() => { const g = (document.getElementById('fake-fb-frame').contentWindow.__posted.groups || []).find(x => x.fbId === '444000'); return !!g && g.name === 'Real Group Four'; })()`), await evaluate(`JSON.stringify((document.getElementById('fake-fb-frame').contentWindow.__posted.groups||[]).find(x=>x.fbId==='444000')||null)`));
  check('bookmarklet cleans Unread prefix and time suffix when only notification text exists', bmPosted && await evaluate(`(() => { const g = (document.getElementById('fake-fb-frame').contentWindow.__posted.groups || []).find(x => x.fbId === '555000'); return !!g && g.name === 'Tom Lee reacted to your photo in Only Notif Group'; })()`), await evaluate(`JSON.stringify((document.getElementById('fake-fb-frame').contentWindow.__posted.groups||[]).find(x=>x.fbId==='555000')||null)`));
  check('bookmarklet strips Last active suffix from group names', bmPosted && await evaluate(`(() => { const g = (document.getElementById('fake-fb-frame').contentWindow.__posted.groups || []).find(x => x.fbId === '666000'); return !!g && g.name === 'Real Six'; })()`), await evaluate(`JSON.stringify((document.getElementById('fake-fb-frame').contentWindow.__posted.groups||[]).find(x=>x.fbId==='666000')||null)`));
  check('bookmarklet always copies clipboard backup', await evaluate(`(() => { const w = document.getElementById('fake-fb-frame').contentWindow; let ids = []; try { ids = JSON.parse(w.__clip).groups.map(g => g.fbId); } catch (e) {} return ids.join(',') === '111000,222000,333000,444000,555000,666000' && w.__alertMsg.includes('Found 6 groups'); })()`));

  // Auto-poster bridge client (stubbed bridge at 127.0.0.1:17654)
  const seedAuto = async (extra) => {
    await evaluate(`localStorage.setItem('fgp-state-v1', JSON.stringify(Object.assign({ postText:'Hello', postLink:'', fbWelcomeDismissed:true, groups:[{uid:'u1',fbId:'111',name:'Alpha',enabled:true},{uid:'u2',fbId:'222',name:'Beta',enabled:true}], records:{}, media:[] }, ${JSON.stringify(extra || {})})))`);
    await reload();
  };
  let __persistScriptId = null;
  const installBridgeStub = async (mode, presetResults, stubOpts, persist) => {
    const src = `(() => {
    window.__bridgePosts = []; window.__bridgeStatusCalls = 0; window.__bridgeEvents = [];
    window.__bridgeResults = ${JSON.stringify(presetResults || null)};
    window.__bridgeOpts = ${JSON.stringify(stubOpts || null)};
    window.__origFetchAuto = window.fetch.bind(window);
    window.fetch = async (url, opts = {}) => {
      const u = String(url);
      if (!u.includes('127.0.0.1:17654')) return window.__origFetchAuto(url, opts);
      if ('${mode}' === 'offline') throw new TypeError('Failed to fetch');
      const path = u.split('17654')[1] || '';
      const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });
      if (path.startsWith('/health')) return json({ ok:true, version:1, config:{intervalSec:30,delayMinSec:30,delayMaxSec:30,maxGroupsPerRun:100000,cooldownSec:0,dryRun:true}, loggedIn:true, runActive:!!(window.__bridgeOpts && window.__bridgeOpts.healthRunActive), cooldownRemainingSec:0 });
      if (path === '/schedules') return json({ schedules: (window.__bridgeOpts && window.__bridgeOpts.helperSchedules) || [] });
      if (path.startsWith('/schedule')) { window.__schedulePosts = window.__schedulePosts || []; window.__scheduleDeletes = window.__scheduleDeletes || []; const m = (opts.method || 'GET').toUpperCase(); if (m === 'DELETE') window.__scheduleDeletes.push(path); else if (m === 'POST') { try { window.__schedulePosts.push(JSON.parse(opts.body)); } catch (e) {} } return json({ ok: true }); }
      if (path.startsWith('/round') && (opts.method || 'GET').toUpperCase() === 'POST') { window.__bridgeEvents.push('round'); window.__bridgePosts.push(JSON.parse(opts.body)); const seq = window.__bridgeOpts && window.__bridgeOpts.roundResultsList; window.__bridgeResults = seq ? (seq[Math.min(window.__bridgePosts.length - 1, seq.length - 1)] || []) : [{fbId:'111',outcome:'posted',at:'t1'},{fbId:'222',outcome:'uncertain',reason:'timeout',at:'t2'}]; return json({ runId:'run-test' }, 202); }
      if (path.startsWith('/status')) { window.__bridgeStatusCalls++; const o = window.__bridgeOpts || {}; const done = window.__bridgeStatusCalls > 1; return json({ runId:'run-test', state: o.statusState ? o.statusState : (done ? 'done' : 'running'), currentIndex:1, currentFbId:'111', total:2, message:o.statusMessage || '' }); }
      if (path.startsWith('/results')) { window.__bridgeEvents.push('results'); return json({ runId:'run-test', results: window.__bridgeResults || [] }); }
      if (path.startsWith('/cancel')) return json({ ok:true });
      return json({}, 404);
    };
    return true;
  })()`;
    if (persist) {
      const r = await send('Page.addScriptToEvaluateOnNewDocument', { source: src });
      __persistScriptId = r.identifier;
    }
    return evaluate(src);
  };

  await seedAuto();
  await installBridgeStub('offline');
  await evaluate(`document.querySelector('[data-tab="queue"]').click()`);
  await sleep(2500);
  check('auto-poster: offline helper shows guidance and disables Send', await evaluate(`document.getElementById('auto-status').textContent.includes('not running') && document.getElementById('btn-auto-send').disabled`), await evaluate(`document.getElementById('auto-status').textContent`));

  await seedAuto({ media: [{ uid:'m9', name:'big.mov', kind:'video', mime:'video/quicktime', size:30000000 }] });
  await installBridgeStub('online');
  await evaluate(`document.querySelector('[data-tab="queue"]').click()`);
  await sleep(1500);
  await evaluate(`document.getElementById('btn-auto-send').click()`);
  await sleep(600);
  check('auto-poster: oversize media blocks send with folder guidance, no POST', await evaluate(`window.__bridgePosts.length === 0 && (document.getElementById('auto-status').textContent + ' ' + document.getElementById('toast').textContent).toLowerCase().includes('folder')`), await evaluate(`document.getElementById('auto-status').textContent + '|' + document.getElementById('toast').textContent`));

  await seedAuto();
  await installBridgeStub('online');
  await evaluate(`document.querySelector('[data-tab="queue"]').click()`);
  await sleep(1500);
  check('auto-poster: online helper shows ready status', await evaluate(`document.getElementById('auto-status').textContent.includes('ready') && !document.getElementById('btn-auto-send').disabled`), await evaluate(`document.getElementById('auto-status').textContent`));
  check('auto-poster: status promises every ticked group every 30s', await evaluate(`document.getElementById('auto-status').textContent.includes('every 30s')`), await evaluate(`document.getElementById('auto-status').textContent`));
  await evaluate(`document.getElementById('btn-auto-send').click()`);
  let autoApplied = false;
  for (let i = 0; i < 40 && !autoApplied; i++) {
    autoApplied = await evaluate(`(() => { const s = JSON.parse(localStorage.getItem('fgp-state-v1')); return s.records.u1?.status === 'posted' && s.records.u2?.status === 'pending'; })()`);
    if (!autoApplied) await sleep(500);
  }
  check('auto-poster: send posts round (groups in order) and applies results', autoApplied && await evaluate(`window.__bridgePosts.length === 1 && window.__bridgePosts[0].groups.map(g => g.fbId).join(',') === '111,222'`), await evaluate(`JSON.stringify(window.__bridgePosts[0]?.groups || [])`));
  let toastDone = false;
  for (let i = 0; i < 30 && !toastDone; i++) {
    toastDone = await evaluate(`document.getElementById('toast').textContent.includes('nothing was posted')`);
    if (!toastDone) await sleep(500);
  }
  check('auto-poster: dry-run completion toast labelled', toastDone && await evaluate(`document.getElementById('toast').textContent.includes('needs check')`), await evaluate(`document.getElementById('toast').textContent`));

  await seedAuto();
  await installBridgeStub('online', [{fbId:'111',outcome:'posted',at:'t1'},{fbId:'222',outcome:'uncertain',reason:'timeout',at:'t2'}]);
  await evaluate(`document.querySelector('[data-tab="queue"]').click()`);
  await sleep(2500);
  check('auto-poster: results-on-open reconciliation applies without Send', await evaluate(`(() => { const s = JSON.parse(localStorage.getItem('fgp-state-v1')); return s.records.u1?.status === 'posted' && window.__bridgePosts.length === 0; })()`));

  // Results-before-round ordering: Send must fetch /results before POSTing /round.
  await seedAuto();
  await installBridgeStub('online');
  await evaluate(`document.querySelector('[data-tab="queue"]').click()`);
  await sleep(1500);
  await evaluate(`window.__bridgeEvents = []`);
  await evaluate(`document.getElementById('btn-auto-send').click()`);
  let roundPosted = false;
  for (let i = 0; i < 30 && !roundPosted; i++) {
    roundPosted = await evaluate(`(window.__bridgePosts || []).length === 1`);
    if (!roundPosted) await sleep(300);
  }
  check('auto-poster: Send fetches results before posting the round', roundPosted && await evaluate(`(() => { const e = window.__bridgeEvents; return e[0] === 'results' && e.indexOf('round') > 0; })()`), await evaluate(`JSON.stringify(window.__bridgeEvents || [])`));

  // Run-active adoption: health says a run is active (e.g. tab reopened mid-run)
  // with a terminal aborted/checkpoint status — UI must adopt, poll, and say why it stopped.
  await seedAuto();
  await installBridgeStub('online', [{fbId:'111',outcome:'posted',at:'t1'},{fbId:'222',outcome:'failed',reason:'checkpoint',at:'t2'}], { healthRunActive: true, statusState: 'aborted', statusMessage: 'checkpoint' });
  await evaluate(`document.querySelector('[data-tab="queue"]').click()`);
  let adoptOk = false;
  for (let i = 0; i < 40 && !adoptOk; i++) {
    adoptOk = await evaluate(`document.getElementById('toast').textContent.includes('stopped (checkpoint)') && document.getElementById('toast').textContent.includes('222 (checkpoint)')`);
    if (!adoptOk) await sleep(500);
  }
  check('auto-poster: reopened tab adopts active run and surfaces abort reason', adoptOk && await evaluate(`JSON.parse(localStorage.getItem('fgp-state-v1')).records.u1?.status === 'posted'`), await evaluate(`document.getElementById('toast').textContent`));

  // Scheduled posts: save -> persist across reload -> edit time -> cancel; reset cancels schedules.
  const setWhen = async (offsetMin) => evaluate(`(() => { const d = new Date(Date.now() + ${offsetMin} * 60000); const p = (n) => String(n).padStart(2, '0'); const el = document.getElementById('schedule-when'); if (el) el.value = d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes()); return el ? el.value : ''; })()`);
  await seedAuto();
  await installBridgeStub('online');
  await evaluate(`document.querySelector('[data-tab="queue"]').click()`);
  await sleep(1500);
  await setWhen(2);
  await evaluate(`document.getElementById('btn-schedule-save')?.click()`);
  await sleep(500);
  const schSaved = await evaluate(`(() => { const s = JSON.parse(localStorage.getItem('fgp-state-v1')); const list = document.getElementById('schedule-list'); return !!(s.schedules && s.schedules.length === 1 && list && list.textContent.includes('2 groups') && list.querySelector('[data-sch-action="post-now"]') && list.querySelector('[data-sch-action="edit"]') && list.querySelector('[data-sch-action="cancel"]')); })()`);
  check('schedules: save snapshots round and renders row with actions', schSaved, await evaluate(`document.getElementById('schedule-list')?.textContent || ''`));
  check('schedules: UI save registers with helper (helper-owned)', await evaluate(`(() => { const s = JSON.parse(localStorage.getItem('fgp-state-v1')); return s.schedules?.[0]?.helperOwned === true && (window.__schedulePosts || []).length >= 1; })()`), await evaluate(`JSON.stringify((window.__schedulePosts || []).map(p => p.id)) + '|' + (document.getElementById('schedule-status')?.textContent || '')`));
  await reload();
  await installBridgeStub('online');
  await evaluate(`document.querySelector('[data-tab="queue"]').click()`);
  await sleep(1200);
  check('schedules: saved schedule persists across reload', await evaluate(`(() => { const s = JSON.parse(localStorage.getItem('fgp-state-v1')); return !!(s.schedules && s.schedules.length === 1); })()`));
  const beforeEdit = await evaluate(`JSON.parse(localStorage.getItem('fgp-state-v1')).schedules?.[0]?.scheduledAt || ''`);
  await evaluate(`document.querySelector('[data-sch-action="edit"]')?.click()`);
  await sleep(300);
  await evaluate(`(() => { const d = new Date(Date.now() + 5 * 60000); const p = (n) => String(n).padStart(2, '0'); const el = document.querySelector('.sch-edit-input'); if (el) el.value = d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes()); })()`);
  await evaluate(`document.querySelector('[data-sch-action="save-edit"]')?.click()`);
  await sleep(400);
  const afterEdit = await evaluate(`JSON.parse(localStorage.getItem('fgp-state-v1')).schedules?.[0]?.scheduledAt || ''`);
  check('schedules: edit time updates scheduledAt', !!afterEdit && afterEdit > beforeEdit, beforeEdit + ' -> ' + afterEdit);
  await evaluate(`document.querySelector('[data-sch-action="cancel"]')?.click()`);
  await sleep(400);
  check('schedules: cancel removes the row', await evaluate(`(() => { const s = JSON.parse(localStorage.getItem('fgp-state-v1')); return !s.schedules || s.schedules.length === 0; })()`));
  // Reset cancels schedules (with count in the confirm text).
  await setWhen(3);
  await evaluate(`document.getElementById('btn-schedule-save')?.click()`);
  await sleep(400);
  await evaluate(`window.__confirmMsg = ''; window.confirm = (m) => { window.__confirmMsg = m; return true; }`);
  await evaluate(`document.getElementById('btn-reset-round')?.click()`);
  await sleep(400);
  check('schedules: start-new-round cancels schedules and says so', await evaluate(`(() => { const s = JSON.parse(localStorage.getItem('fgp-state-v1')); return (!s.schedules || s.schedules.length === 0) && /schedule/i.test(window.__confirmMsg || ''); })()`), await evaluate(`window.__confirmMsg || ''`));

  // Firing engine scenarios (stub bridge).
  const mkSch = (id, groups, whenISO, media = []) => ({
    id, createdAt: new Date().toISOString(), scheduledAt: whenISO, status: 'scheduled',
    failReason: null, finishedAt: null, nextChunkAt: null,
    round: { text: 'Hi', link: '', composed: 'Hi', groups, media },
  });
  const G1 = { uid: 'u1', fbId: '111', name: 'Alpha', url: 'https://www.facebook.com/groups/111/' };
  const G2 = { uid: 'u2', fbId: '222', name: 'Beta', url: 'https://www.facebook.com/groups/222/' };
  const seedAndArm = async (schedules, heartbeatMs, stubMode = 'online', stubOpts, presetResults) => {
    await seedAuto({ schedules });
    await evaluate(`localStorage.setItem('fgp-schedule-heartbeat', String(${heartbeatMs}))`);
    await reload();
    await installBridgeStub(stubMode, presetResults || null, stubOpts);
    await evaluate(`document.dispatchEvent(new Event('visibilitychange'))`);
  };
  const waitFor = async (expr, tries = 40) => {
    let ok = false;
    for (let i = 0; i < tries && !ok; i++) { ok = await evaluate(expr); if (!ok) await sleep(400); }
    return ok;
  };

  // Due schedule fires and completes.
  await seedAndArm([mkSch('sch-due', [G1, G2], new Date(Date.now() - 30000).toISOString())], Date.now());
  const dueDone = await waitFor(`(() => { const s = JSON.parse(localStorage.getItem('fgp-state-v1')); return s.schedules[0]?.status === 'done' && s.records.u1?.status === 'posted'; })()`);
  check('schedules: due schedule fires, applies results, marks done', dueDone && await evaluate(`(window.__bridgePosts || []).length === 1 && window.__bridgePosts[0].groups.map(g => g.fbId).join(',') === '111,222'`), await evaluate(`JSON.stringify((window.__bridgePosts || []).map(p => p.groups.map(g => g.fbId)))`));

  // Overdue: heartbeat stopped long before due -> never auto-fires.
  const odDue = Date.now() - 600000;
  await seedAndArm([mkSch('sch-od', [G1, G2], new Date(odDue).toISOString())], odDue - 600000);
  await sleep(1500);
  check('schedules: closed-through-due becomes overdue, zero POSTs', await evaluate(`(() => { const s = JSON.parse(localStorage.getItem('fgp-state-v1')); return s.schedules[0]?.status === 'overdue' && (window.__bridgePosts || []).length === 0; })()`));

  // Helper-owned row: tab engine never fires it; status syncs back from helper.
  await seedAndArm([{ ...mkSch('sch-help', [G1, G2], new Date(Date.now() - 30000).toISOString()), helperOwned: true }], Date.now(), 'online',
    { helperSchedules: [{ id: 'sch-help', status: 'done', finishedAt: new Date().toISOString() }] });
  const helpDone = await waitFor(`JSON.parse(localStorage.getItem('fgp-state-v1')).schedules[0]?.status === 'done'`);
  check('schedules: helper-owned row syncs done from helper without tab firing', helpDone && await evaluate(`(window.__bridgePosts || []).length === 0`), await evaluate(`JSON.parse(localStorage.getItem('fgp-state-v1')).schedules?.[0]?.status || ''`));

  // Chunk continuation after skipped-cap.
  await seedAndArm([mkSch('sch-chunk', [G1, G2], new Date(Date.now() - 30000).toISOString())], Date.now(), 'online',
    { roundResultsList: [[{ fbId: '111', outcome: 'posted', at: 't1' }, { fbId: '222', outcome: 'skipped-cap', at: 't1' }], [{ fbId: '222', outcome: 'posted', at: 't2' }]] });
  const chunkMid = await waitFor(`(window.__bridgePosts || []).length === 1`);
  await evaluate(`document.dispatchEvent(new Event('visibilitychange'))`);
  const chunkDone = chunkMid && await waitFor(`(() => { const s = JSON.parse(localStorage.getItem('fgp-state-v1')); return s.schedules[0]?.status === 'done' && (window.__bridgePosts || []).length === 2; })()`);
  check('schedules: skipped-cap chunk continues with remaining groups only', chunkDone && await evaluate(`window.__bridgePosts[1].groups.map(g => g.fbId).join(',') === '222'`), await evaluate(`JSON.stringify((window.__bridgePosts || []).map(p => p.groups.map(g => g.fbId)))`));

  // Two due schedules fire in scheduledAt order, sequentially.
  await seedAndArm([
    mkSch('sch-late', [G2], new Date(Date.now() - 10000).toISOString()),
    mkSch('sch-early', [G1], new Date(Date.now() - 60000).toISOString()),
  ], Date.now(), 'online',
    { roundResultsList: [[{ fbId: '111', outcome: 'posted', at: 't1' }], [{ fbId: '222', outcome: 'posted', at: 't2' }]] });
  await evaluate(`document.dispatchEvent(new Event('visibilitychange'))`);
  const orderDone = await waitFor(`(() => { const s = JSON.parse(localStorage.getItem('fgp-state-v1')); return (window.__bridgePosts || []).length === 2 && s.schedules.every(x => x.status === 'done'); })()`, 60);
  // (continued below)
  check('schedules: multiple due schedules fire in order, one at a time', orderDone && await evaluate(`window.__bridgePosts.map(p => p.groups.map(g => g.fbId).join(',')).join('|') === '111|222'`), await evaluate(`JSON.stringify((window.__bridgePosts || []).map(p => p.groups.map(g => g.fbId)))`));

  // Helper offline at due time: stays scheduled, never fails.
  await seedAndArm([mkSch('sch-off', [G1, G2], new Date(Date.now() - 30000).toISOString())], Date.now(), 'offline');
  await sleep(1500);
  check('schedules: helper offline at due time waits (stays scheduled)', await evaluate(`JSON.parse(localStorage.getItem('fgp-state-v1')).schedules[0]?.status === 'scheduled'`));

  // Missing media blob: fails with filename, zero POSTs.
  await seedAndArm([mkSch('sch-media', [G1], new Date(Date.now() - 30000).toISOString(),
    [{ uid: 'mX9', name: 'gone.jpg', kind: 'image', mime: 'image/jpeg', size: 10 }])], Date.now());
  const mediaFailed = await waitFor(`(() => { const s = JSON.parse(localStorage.getItem('fgp-state-v1')); return s.schedules[0]?.status === 'failed'; })()`, 25);
  check('schedules: missing media fails schedule with filename, no POST', mediaFailed && await evaluate(`(window.__bridgePosts || []).length === 0 && (JSON.parse(localStorage.getItem('fgp-state-v1')).schedules[0].failReason || '').includes('gone.jpg')`));

  // Critical regression: results fetch at fire time applies an uncertain
  // (interrupted) result — the POST must exclude that group.
  await seedAndArm([mkSch('sch-unc', [G1, G2], new Date(Date.now() - 30000).toISOString())], Date.now(), 'online',
    { roundResultsList: [[{ fbId: '222', outcome: 'posted', at: 't2' }]] },
    [{ fbId: '111', outcome: 'uncertain', reason: 'interrupted', at: 't1' }]);
  const uncDone = await waitFor(`(() => { const s = JSON.parse(localStorage.getItem('fgp-state-v1')); return s.schedules[0]?.status === 'done' && s.records.u1?.status === 'pending'; })()`);
  check('schedules: fire-time results fetch excludes uncertain group from POST', uncDone && await evaluate(`(window.__bridgePosts || []).length === 1 && window.__bridgePosts[0].groups.map(g => g.fbId).join(',') === '222'`), await evaluate(`JSON.stringify((window.__bridgePosts || []).map(p => p.groups.map(g => g.fbId)))`));

  // Dry-run outcomes settle to done (never "some groups failed"), chunks
  // continue with only not-yet-dry-run groups.
  await seedAndArm([mkSch('sch-dry', [G1, G2], new Date(Date.now() - 30000).toISOString())], Date.now(), 'online',
    { roundResultsList: [[{ fbId: '111', outcome: 'dry-run', at: 't1' }, { fbId: '222', outcome: 'skipped-cap', at: 't1' }], [{ fbId: '222', outcome: 'dry-run', at: 't2' }]] });
  const dryDone = await waitFor(`(() => { const s = JSON.parse(localStorage.getItem('fgp-state-v1')); return s.schedules[0]?.status === 'done' && (window.__bridgePosts || []).length === 2; })()`);
  check('schedules: dry-run chunk settles done and continues with remaining group only', dryDone && await evaluate(`window.__bridgePosts[1].groups.map(g => g.fbId).join(',') === '222'`), await evaluate(`JSON.stringify((window.__bridgePosts || []).map(p => p.groups.map(g => g.fbId)))`));

  // Post now during a manual run queues behind it (no parallel POST).
  await seedAuto({ schedules: [mkSch('sch-queue', [G2], new Date(Date.now() + 5 * 60000).toISOString())] });
  await installBridgeStub('online', null,
    { roundResultsList: [[{ fbId: '111', outcome: 'posted', at: 't1' }, { fbId: '222', outcome: 'failed', reason: 'media', at: 't1' }], [{ fbId: '222', outcome: 'posted', at: 't2' }]] });
  await evaluate(`document.querySelector('[data-tab="queue"]').click()`);
  await sleep(1500);
  await evaluate(`document.getElementById('btn-auto-send').click()`);
  const manualPosted = await waitFor(`(window.__bridgePosts || []).length === 1`);
  await evaluate(`document.querySelector('[data-sch-action="post-now"]')?.click()`);
  await evaluate(`document.dispatchEvent(new Event('visibilitychange'))`);
  await sleep(800);
  const postsDuringManual = await evaluate(`(window.__bridgePosts || []).length`);
  const queuedDone = manualPosted && await waitFor(`(() => { const s = JSON.parse(localStorage.getItem('fgp-state-v1')); return (window.__bridgePosts || []).length === 2 && s.schedules[0]?.status === 'done'; })()`, 60);
  check('schedules: Post now during manual run queues, then fires remaining group', postsDuringManual === 1 && queuedDone && await evaluate(`window.__bridgePosts[1].groups.map(g => g.fbId).join(',') === '222'`), await evaluate(`JSON.stringify((window.__bridgePosts || []).map(p => p.groups.map(g => g.fbId)))`));

  // Off-Queue settle: switching tabs mid-run must not wedge scheduling.
  await seedAndArm([mkSch('sch-offq', [G1], new Date(Date.now() - 30000).toISOString())], Date.now(), 'online',
    { roundResultsList: [[{ fbId: '111', outcome: 'posted', at: 't1' }]] });
  const offqPosted = await waitFor(`(window.__bridgePosts || []).length === 1`);
  await evaluate(`document.querySelector('[data-tab="compose"]').click()`);
  const offqDone = offqPosted && await waitFor(`JSON.parse(localStorage.getItem('fgp-state-v1')).schedules[0]?.status === 'done'`);
  check('schedules: run settles while user is on another tab', offqDone);

  // Edit-time rejects past datetimes.
  const futureIso = new Date(Date.now() + 5 * 60000).toISOString();
  await seedAuto({ schedules: [mkSch('sch-editpast', [G1], futureIso)] });
  await installBridgeStub('online');
  await evaluate(`document.querySelector('[data-tab="queue"]').click()`);
  await sleep(1200);
  await evaluate(`document.querySelector('[data-sch-action="edit"]')?.click()`);
  await sleep(300);
  await evaluate(`(() => { const d = new Date(Date.now() - 600000); const p = (n) => String(n).padStart(2, '0'); const el = document.querySelector('.sch-edit-input'); if (el) el.value = d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes()); })()`);
  await evaluate(`document.querySelector('[data-sch-action="save-edit"]')?.click()`);
  await sleep(400);
  check('schedules: edit-time rejects a past time', await evaluate(`JSON.parse(localStorage.getItem('fgp-state-v1')).schedules[0]?.scheduledAt === '${futureIso}' && document.getElementById('toast').textContent.includes('future')`));

  // Simple one-screen interface.
  const vis = (sel) => evaluate(`(() => { const el = document.querySelector('${sel}'); return !!(el && el.getClientRects().length > 0); })()`);
  await seedAuto({ postText: 'Hello simple' });
  await installBridgeStub('online');
  await sleep(1200);
  check('simple: one-screen visible, manual/tabbed clutter hidden', (await vis('#btn-simple-post')) && (await vis('#post-text')) && (await vis('#schedule-list')) && !(await vis('.tab-bar')) && !(await vis('#btn-copy-open')) && !(await vis('#panel-groups')) && !(await vis('#fb-welcome')) && !(await vis('#compose-send-link')) && (await vis('#compose-group-list')) && !(await vis('#queue-list')));
  await installBridgeStub('online', null, null, true);
  await reload();
  await sleep(1800);
  check('simple: helper status ready on load without tab click', await evaluate(`(document.getElementById('auto-status').textContent || '').includes('ready')`), await evaluate(`document.getElementById('auto-status').textContent`));
  if (__persistScriptId) { await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: __persistScriptId }); __persistScriptId = null; }
  await installBridgeStub('online');
  await evaluate(`document.getElementById('btn-simple-post')?.click()`);
  const simplePosted = await waitFor(`(window.__bridgePosts || []).length === 1`);
  check('simple: big button Post-now sends via existing path', simplePosted);

  await seedAuto({ postText: 'Hello simple' });
  await installBridgeStub('online');
  await sleep(1200);
  await evaluate(`(() => { const el = document.querySelector('input[name="simple-when"][value="at"]'); if (el) el.checked = true; })()`);
  await setWhen(2);
  await evaluate(`document.getElementById('btn-simple-post')?.click()`);
  await sleep(600);
  check('simple: Schedule-at big button saves schedule, no POST', await evaluate(`(() => { const s = JSON.parse(localStorage.getItem('fgp-state-v1')); return (s.schedules || []).length === 1 && (window.__bridgePosts || []).length === 0; })()`));

  await evaluate(`document.getElementById('btn-simple-sync')?.click()`);
  await sleep(400);
  const syncShown = await vis('#page-paste-box');
  const syncBtnVisibleWhileShown = await vis('#btn-simple-sync');
  await evaluate(`document.getElementById('btn-simple-sync')?.click()`);
  await sleep(400);
  const syncHidden = !(await vis('#page-paste-box'));
  check('simple: Sync toggle reveals then hides import panel', syncShown && syncHidden && syncBtnVisibleWhileShown);

  // Schedule-at with missing/past time via big button: no save, no POST.
  await seedAuto({ postText: 'Hello simple' });
  await installBridgeStub('online');
  await sleep(1200);
  await evaluate(`(() => { const el = document.querySelector('input[name="simple-when"][value="at"]'); if (el) el.checked = true; const w = document.getElementById('schedule-when'); if (w) w.value = ''; })()`);
  await evaluate(`document.getElementById('btn-simple-post')?.click()`);
  await sleep(400);
  const noTimeOk = await evaluate(`(() => { const s = JSON.parse(localStorage.getItem('fgp-state-v1')); return (s.schedules || []).length === 0 && (window.__bridgePosts || []).length === 0; })()`);
  await setWhen(-10);
  await evaluate(`document.getElementById('btn-simple-post')?.click()`);
  await sleep(400);
  check('simple: Schedule-at missing/past time neither saves nor posts', noTimeOk && await evaluate(`(() => { const s = JSON.parse(localStorage.getItem('fgp-state-v1')); return (s.schedules || []).length === 0 && (window.__bridgePosts || []).length === 0; })()`));

  check('no JS exceptions during interactions', exceptions.length === 0, exceptions.join(' | '));

  results.forEach(r => console.log((r.ok ? 'PASS' : 'FAIL'), '-', r.name, r.extra ? '(' + r.extra + ')' : ''));
  console.log('exceptions:', exceptions);
  if (results.some(r => !r.ok)) process.exitCode = 1;
} finally {
  try { if (ws) ws.close(); } catch (e) {}
  chrome.kill('SIGTERM'); server.close();
  setTimeout(() => fs.rmSync(profile, { recursive: true, force: true }), 500);
}
