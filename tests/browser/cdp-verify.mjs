import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SHOT = path.join(os.tmpdir(), 'fgp-verify-cdp-390.png');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };

const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const file = path.join(ROOT, urlPath === '/' ? 'index.html' : urlPath);
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const pageUrl = `http://127.0.0.1:${port}/`;

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'fgp-cdp-'));
const cdpPort = 19333;
const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', `--user-data-dir=${profile}`,
  '--window-size=390,844', '--hide-scrollbars',
  `--remote-debugging-port=${cdpPort}`, '--remote-debugging-address=127.0.0.1', 'about:blank'
], { stdio: 'ignore' });

const sleep = ms => new Promise(r => setTimeout(r, ms));
let ws;
try {
  let target = null;
  for (let i = 0; i < 50 && !target; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
      target = list.find(t => t.type === 'page');
    } catch (e) { /* not up yet */ }
    if (!target) await sleep(200);
  }
  if (!target) throw new Error('no CDP page target found');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

  let seq = 0; const pending = new Map();
  const exceptions = []; const consoleErrors = [];
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id); pending.delete(m.id);
      m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result);
    } else if (m.method === 'Runtime.exceptionThrown') {
      exceptions.push(JSON.stringify(m.params.exceptionDetails?.exception?.description || m.params).slice(0, 400));
    } else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      consoleErrors.push(m.params.args.map(a => a.value || a.description || '').join(' ').slice(0, 300));
    }
  };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const id = ++seq; pending.set(id, { res, rej });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
    if (r.exceptionDetails) throw new Error('evaluate failed: ' + JSON.stringify(r.exceptionDetails).slice(0, 400));
    return r.result.value;
  };
  const waitReady = async () => {
    for (let i = 0; i < 50; i++) {
      const state = await evaluate('document.readyState');
      if (state === 'complete') break;
      await sleep(200);
    }
    await sleep(600);
  };

  await send('Page.enable'); await send('Runtime.enable'); await send('Log.enable');
  await send('Page.navigate', { url: pageUrl }); await waitReady();
  const plainMetrics = await evaluate(`JSON.stringify({innerWidth, innerHeight, scrollWidth: document.documentElement.scrollWidth})`);

  // True 390px mobile emulation — the layout a phone actually gets.
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await send('Page.navigate', { url: pageUrl }); await waitReady();
  const emuMetrics = await evaluate(`JSON.stringify({innerWidth, innerHeight, scrollWidth: document.documentElement.scrollWidth, bodyScrollWidth: document.body.scrollWidth})`);
  const offenders = await evaluate(`(() => { const w = innerWidth; const out = []; document.querySelectorAll('*').forEach(el => { const r = el.getBoundingClientRect(); if (r.right > w + 1 || r.left < -1) { out.push({ tag: el.tagName, id: el.id || '', cls: typeof el.className === 'string' ? el.className : '', left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width) }); } }); return JSON.stringify(out.slice(0, 15)); })()`);
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(SHOT, Buffer.from(shot.data, 'base64'));

  console.log(JSON.stringify({
    plainWindowSize390: JSON.parse(plainMetrics),
    emulated390: JSON.parse(emuMetrics),
    offendersAt390: JSON.parse(offenders),
    exceptions, consoleErrors,
    screenshot: SHOT, screenshotBytes: fs.statSync(SHOT).size
  }, null, 2));
} finally {
  try { if (ws) ws.close(); } catch (e) {}
  chrome.kill('SIGTERM');
  server.close();
  setTimeout(() => fs.rmSync(profile, { recursive: true, force: true }), 500);
}
