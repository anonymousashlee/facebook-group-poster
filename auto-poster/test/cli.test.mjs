import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../src/cli.js';
import { createResultStore } from '../src/store.js';

function setup(t, round, files = { 'a.jpg': 'jpg' }) {
  const dir = mkdtempSync(join(tmpdir(), 'fgp-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const mediaDir = join(dir, 'media');
  mkdirSync(mediaDir, { recursive: true });
  for (const [name, bytes] of Object.entries(files)) writeFileSync(join(mediaDir, name), bytes);
  const roundPath = join(dir, 'round.json');
  writeFileSync(roundPath, JSON.stringify(round));
  return { dir, mediaDir, roundPath, store: createResultStore(join(dir, 'results')) };
}

const ROUND = (extra = {}) => ({
  version: 1, text: 'Hi', link: '', composed: 'Hi',
  groups: [{ uid: 'u1', fbId: '111', name: 'G111', url: 'https://www.facebook.com/groups/111/' }],
  media: [{ uid: 'm1', name: 'a.jpg', kind: 'photo', mime: 'image/jpeg', size: 3 }],
  ...extra,
});

function fakeFactory({ loggedIn = true, visited } = {}) {
  return async () => ({
    async ensureLoggedIn() { return loggedIn; },
    async postToGroup(group) { visited.push(group.fbId); return { outcome: 'posted' }; },
    async close() {},
  });
}

test('CLI main: dry-run with fake session posts and exits 0', async (t) => {
  const { dir, mediaDir, roundPath, store } = setup(t, ROUND());
  const visited = [];
  const code = await main(['--round', roundPath, '--media-dir', mediaDir], { store, sessionFactory: fakeFactory({ visited }) });
  assert.equal(code, 0);
  assert.deepEqual(visited, ['111']);
  assert.ok(dir);
});

test('CLI main: ensureLoggedIn false refuses to visit any group (exit 1)', async (t) => {
  const { mediaDir, roundPath, store } = setup(t, ROUND());
  const visited = [];
  const code = await main(['--round', roundPath, '--media-dir', mediaDir], { store, sessionFactory: fakeFactory({ loggedIn: false, visited }) });
  assert.equal(code, 1);
  assert.deepEqual(visited, []);
});

test('CLI main: invalid round is rejected before any session is created', async (t) => {
  const { mediaDir, roundPath, store } = setup(t, ROUND({ groups: [] }));
  let factoryCalls = 0;
  await assert.rejects(
    main(['--round', roundPath, '--media-dir', mediaDir], {
      store,
      sessionFactory: async () => { factoryCalls += 1; throw new Error('must not be called'); },
    }),
    /invalid round/
  );
  assert.equal(factoryCalls, 0);
});
