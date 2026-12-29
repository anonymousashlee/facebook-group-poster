const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

export async function isLoginPage(page) {
  try {
    return await page.locator('input[type="password"]').first().isVisible();
  } catch {
    return false;
  }
}

export async function isLoggedInPage(page) {
  if (await isLoginPage(page)) return false;
  const candidates = [
    page.locator('a[href*="/groups/joins"]').first(),
    page.getByRole('navigation'),
    page.locator('#pagelet_comet_left_nav').first(),
  ];
  for (const loc of candidates) {
    try {
      if (await loc.first().isVisible()) return true;
    } catch { /* try next */ }
  }
  return false;
}

export async function waitForLogin(page, { timeoutMs = 600000, pollMs = 2000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await isLoggedInPage(page)) return true;
    if (Date.now() >= deadline) return false;
    await sleep(pollMs);
  }
}
