import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isLoginPage, isLoggedInPage, waitForLogin } from '../src/login.js';

// Minimal page stub: locator(sel).first().isVisible() / getByRole().first().isVisible()
function stubPage({ password = false, joinsLink = false, nav = false, leftNav = false } = {}) {
  const loc = (visible) => { const o = { first: () => o, isVisible: async () => visible }; return o; };
  return {
    locator(sel) {
      if (String(sel).includes('password')) return loc(password);
      if (String(sel).includes('/groups/joins')) return loc(joinsLink);
      if (String(sel).includes('pagelet_comet_left_nav')) return loc(leftNav);
      return loc(false);
    },
    getByRole(role) {
      return loc(role === 'navigation' ? nav : false);
    },
  };
}

test('isLoginPage detects a visible password field only', async () => {
  assert.equal(await isLoginPage(stubPage({ password: true })), true);
  assert.equal(await isLoginPage(stubPage({}), ), false);
});

test('a generic <nav> alone is not proof of login', async () => {
  assert.equal(await isLoggedInPage(stubPage({ nav: true })), false);
  assert.equal(await isLoggedInPage(stubPage({ joinsLink: true })), true);
  assert.equal(await isLoggedInPage(stubPage({ leftNav: true })), true);
  assert.equal(await isLoggedInPage(stubPage({ password: true, joinsLink: true })), false);
});

test('waitForLogin times out false when never logged in', async () => {
  const ok = await waitForLogin(stubPage({ nav: true }), { timeoutMs: 30, pollMs: 5 });
  assert.equal(ok, false);
});
