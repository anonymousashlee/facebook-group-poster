import { chromium } from 'playwright';
import { mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { isLoginPage, isLoggedInPage, waitForLogin } from './login.js';

const CHECKPOINT_RES = [
  /enter the code/i,
  /enter (the )?security code/i,
  /security code/i,
  /captcha/i,
  /security checkpoint/i,
  /confirm your identity/i,
  /verify your identity/i,
  /confirm your phone/i,
  /verify (your )?(phone number|identity)/i,
  /we (sent|texted) you a code/i,
  /we need to confirm/i,
  /unusual activity/i,
  /suspicious activity/i,
];
const RATE_LIMIT_RES = [
  /try again later/i,
  /you (can'?t|cannot) post right now/i,
  /please wait (a few|some) (minutes|hours)/i,
];
const PENDING_RES = [/pending approval/i, /waiting for admin approval/i, /post pending/i];

const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

// Upload wait scaled to media size (~256 KiB/s assumed uplink), floored at
// the configured base upload timeout and capped (default 10 min).
export function scaledUploadMs(config = {}, round = {}) {
  const base = timeouts(config).uploadMs;
  let total = 0;
  if (Array.isArray(round.media)) {
    for (const m of round.media) if (m && Number.isFinite(m.size)) total += m.size;
  }
  if (!total && Array.isArray(config.mediaPaths)) {
    for (const p of config.mediaPaths) {
      try { total += statSync(p).size; } catch { /* ignore */ }
    }
  }
  const cap = config.uploadMaxMs || (config.timeouts && config.timeouts.uploadMaxMs) || 600000;
  const est = total > 0 ? Math.ceil(total / (256 * 1024)) * 1000 : 0;
  return Math.min(cap, Math.max(base, est));
}

function timeouts(config) {
  return {
    actionMs: 5000,
    uploadMs: 60000,
    classifyMs: 30000,
    chooserMs: 5000,
    navMs: 30000,
    ...((config && config.timeouts) || {}),
  };
}

async function bodyText(page) {
  try {
    return await page.locator('body').innerText({ timeout: 2000 });
  } catch {
    return '';
  }
}

async function findVisible(page, candidates, timeoutMs) {
  for (const make of candidates) {
    const loc = make(page).first();
    try {
      await loc.waitFor({ state: 'visible', timeout: timeoutMs });
      return loc;
    } catch { /* try next candidate */ }
  }
  return null;
}

function editorCandidates(page) {
  return [
    () => page.getByRole('textbox', { name: /write something/i }),
    () => page.locator('[contenteditable="true"][aria-label*="write" i]'),
    () => page.locator('div[contenteditable="true"]'),
  ];
}

function openerCandidates(page) {
  return [
    () => page.getByRole('button', { name: /write something/i }),
    () => page.getByText(/write something/i),
  ];
}

function postButtonCandidates(page) {
  return [
    () => page.getByRole('button', { name: /^post$/i }),
    () => page.getByText(/^post$/i),
  ];
}

async function takeScreenshot(page, config, group, label) {
  if (!config.shotDir) return undefined;
  try {
    mkdirSync(config.shotDir, { recursive: true });
    const path = join(config.shotDir, `${group.fbId}-${Date.now()}-${label}.png`);
    await page.screenshot({ path });
    return path;
  } catch {
    return undefined;
  }
}

async function attachMedia(page, paths, t) {
  const btn = await findVisible(page, [
    (p) => p.getByRole('button', { name: /photo\/video/i }),
    (p) => p.getByText(/photo\/video/i),
  ], t.actionMs);
  if (!btn) return false;
  try {
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser', { timeout: t.chooserMs }),
      btn.click(),
    ]);
    await chooser.setFiles(paths);
    return true;
  } catch {
    try {
      await page.locator('input[type="file"]').first().setInputFiles(paths);
      return true;
    } catch {
      return false;
    }
  }
}

async function waitEnabled(loc, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      if (await loc.isEnabled()) return true;
    } catch { /* detached/not ready */ }
    if (Date.now() >= deadline) return false;
    await sleep(250);
  }
}

export async function postToGroupOnPage(page, group, round, config = {}) {
  const t = timeouts(config);
  const fail = async (reason, label) => ({ outcome: 'failed', reason, screenshot: await takeScreenshot(page, config, group, label || reason) });

  if (await isLoginPage(page)) return fail('login-required');
  const initialText = await bodyText(page);
  if (CHECKPOINT_RES.some((re) => re.test(initialText))) return fail('checkpoint');

  let editor = await findVisible(page, editorCandidates(page), Math.min(2000, t.actionMs));
  if (!editor) {
    const opener = await findVisible(page, openerCandidates(page), t.actionMs);
    if (!opener) return fail('composer-not-found');
    try {
      await opener.click();
    } catch {
      return fail('composer-not-found');
    }
    await sleep(250);
    editor = await findVisible(page, editorCandidates(page), t.actionMs);
    if (!editor) return fail('composer-not-found');
  }

  try {
    await editor.click();
    await page.keyboard.insertText(round.composed || '');
  } catch {
    return fail('composer-not-found');
  }

  const mediaPaths = Array.isArray(config.mediaPaths) ? config.mediaPaths : [];
  if (mediaPaths.length && !(await attachMedia(page, mediaPaths, t))) {
    return fail('media');
  }

  if (await isLoginPage(page)) return fail('login-required');
  const prePostText = await bodyText(page);
  if (CHECKPOINT_RES.some((re) => re.test(prePostText))) return fail('checkpoint');

  if (config.dryRun) {
    const screenshot = await takeScreenshot(page, config, group, 'dry-run');
    await page.keyboard.press('Escape').catch(() => {});
    const cancel = await findVisible(page, [
      (p) => p.getByRole('button', { name: /cancel|discard|close/i }),
    ], 800);
    if (cancel) await cancel.click().catch(() => {});
    return { outcome: 'dry-run', screenshot };
  }

  const postBtn = await findVisible(page, postButtonCandidates(page), t.actionMs);
  if (!postBtn) return fail('composer-not-found');
  const enabled = await waitEnabled(postBtn, mediaPaths.length ? scaledUploadMs(config, round) : t.actionMs);
  if (!enabled) return fail(mediaPaths.length ? 'media' : 'timeout');

  try {
    await postBtn.click();
  } catch {
    return fail('timeout');
  }

  const deadline = Date.now() + t.classifyMs;
  for (;;) {
    const text = await bodyText(page);
    if (RATE_LIMIT_RES.some((re) => re.test(text))) return fail('rate-limited');
    if (CHECKPOINT_RES.some((re) => re.test(text))) return fail('checkpoint');
    let cleared = false;
    try {
      const visible = await editor.isVisible();
      const editorText = visible ? await editor.innerText({ timeout: 1000 }) : '';
      cleared = !visible || editorText.trim() === '';
    } catch {
      cleared = true; // editor detached after submit
    }
    if (cleared) {
      return PENDING_RES.some((re) => re.test(text)) ? { outcome: 'pending' } : { outcome: 'posted' };
    }
    if (Date.now() >= deadline) break;
    await sleep(250);
  }
  return { outcome: 'uncertain', reason: 'timeout', screenshot: await takeScreenshot(page, config, group, 'uncertain') };
}

export async function createPosterSession({ profileDir, channel, headless = false } = {}) {
  const channels = channel ? [channel] : ['chrome', undefined];
  let context = null;
  let lastErr;
  for (const ch of channels) {
    try {
      context = await chromium.launchPersistentContext(profileDir, {
        headless,
        ...(ch ? { channel: ch } : {}),
        viewport: { width: 1280, height: 900 },
      });
      break;
    } catch (e) {
      lastErr = e;
    }
  }
  if (!context) throw lastErr || new Error('could not launch browser');
  const page = context.pages()[0] || (await context.newPage());

  return {
    async ensureLoggedIn() {
      await page.goto('https://www.facebook.com/', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
      if (await isLoggedInPage(page)) return true;
      return waitForLogin(page, {});
    },
    async postToGroup(group, round, config = {}) {
      const t = timeouts(config);
      try {
        await page.goto(group.url, { waitUntil: 'domcontentloaded', timeout: t.navMs });
      } catch {
        return { outcome: 'failed', reason: 'navigation' };
      }
      return postToGroupOnPage(page, group, round, config);
    },
    async close() {
      await context.close().catch(() => {});
    },
  };
}
