import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const U = require('../group-utils.js');

test('parseGroupRef extracts id from full URL with query', () => {
  assert.deepEqual(U.parseGroupRef('https://www.facebook.com/groups/123456789/?ref=share'), { fbId: '123456789' });
});
test('parseGroupRef extracts slug', () => {
  assert.deepEqual(U.parseGroupRef('facebook.com/groups/desidealsmumbai/permalink/42/'), { fbId: 'desidealsmumbai' });
});
test('parseGroupRef accepts bare id and rejects garbage', () => {
  assert.deepEqual(U.parseGroupRef('98765'), { fbId: '98765' });
  assert.equal(U.parseGroupRef('not a group'), null);
  assert.equal(U.parseGroupRef(''), null);
});
test('composePostText appends link once', () => {
  assert.equal(U.composePostText('Hello', 'https://x.example'), 'Hello\nhttps://x.example');
  assert.equal(U.composePostText('Hello\nhttps://x.example', 'https://x.example'), 'Hello\nhttps://x.example');
  assert.equal(U.composePostText('  Hello ', ''), 'Hello');
  assert.equal(U.composePostText('', 'https://x.example'), 'https://x.example');
  assert.equal(U.composePostText('', ''), '');
});
test('mediaKind classifies by mime', () => {
  assert.equal(U.mediaKind('image/jpeg'), 'image');
  assert.equal(U.mediaKind('video/mp4'), 'video');
  assert.equal(U.mediaKind('application/pdf'), null);
});
test('createUid returns unique non-empty strings', () => {
  const seen = new Set();
  for (let i = 0; i < 100; i++) {
    const id = U.createUid();
    assert.equal(typeof id, 'string');
    assert.ok(id.length > 0);
    seen.add(id);
  }
  assert.equal(seen.size, 100);
});
test('normalizeState returns defaults for null/garbage', () => {
  const d = U.normalizeState(null);
  assert.deepEqual(d, { postText: '', postLink: '', groups: [], records: {}, media: [], delaySeconds: 30 });
  assert.deepEqual(U.normalizeState('junk'), d);
  assert.deepEqual(U.normalizeState(42), d);
});
test('normalizeState merges defaults and drops bad fields', () => {
  const s = U.normalizeState({
    postText: 123,
    postLink: 'https://x.example',
    groups: 'nope',
    records: null,
    media: [{ uid: 'm1', name: 'a.jpg', kind: 'image', mime: 'image/jpeg', size: 10 }, { bad: true }],
    delaySeconds: 999,
  });
  assert.equal(s.postText, '');
  assert.equal(s.postLink, 'https://x.example');
  assert.deepEqual(s.groups, []);
  assert.deepEqual(s.records, {});
  assert.deepEqual(s.media, [{ uid: 'm1', name: 'a.jpg', kind: 'image', mime: 'image/jpeg', size: 10 }]);
  assert.equal(s.delaySeconds, 30);
});
test('normalizeState preserves valid groups and delay choices', () => {
  const s = U.normalizeState({
    postText: 'Hi',
    groups: [{ uid: 'g1', fbId: '123' }],
    delaySeconds: 60,
  });
  assert.equal(s.postText, 'Hi');
  assert.equal(s.delaySeconds, 60);
  assert.equal(s.groups.length, 1);
  assert.equal(s.groups[0].enabled, true);
  assert.equal(s.groups[0].name, '123');
  assert.equal(s.groups[0].url, 'https://www.facebook.com/groups/123/');
});
test('mediaKind is null-safe for empty and non-string input', () => {
  assert.equal(U.mediaKind(''), null);
  assert.equal(U.mediaKind(undefined), null);
  assert.equal(U.mediaKind(null), null);
});
test('firstPendingGroup skips disabled and recorded groups', () => {
  const groups = [
    { uid: 'a', fbId: '1', enabled: false },
    { uid: 'b', fbId: '2', enabled: true },
    { uid: 'c', fbId: '3', enabled: true },
  ];
  const records = { b: { status: 'posted', at: '2026-12-28T00:00:00Z' } };
  assert.equal(U.firstPendingGroup(groups, records).uid, 'c');
});
test('progressSummary counts enabled only', () => {
  const groups = [{ uid: 'a', fbId: '1', enabled: false }, { uid: 'b', fbId: '2', enabled: true }];
  assert.deepEqual(U.progressSummary(groups, { b: { status: 'pending', at: 'x' } }),
    { enabled: 1, done: 1, posted: 0, pending: 1, skipped: 0 });
});
test('queue helpers handle empty input without crashing', () => {
  assert.deepEqual(U.progressSummary([], {}),
    { enabled: 0, done: 0, posted: 0, pending: 0, skipped: 0 });
  assert.equal(U.firstPendingGroup([], {}), null);
});
test('parseGroupRef rejects prose and non-Facebook hosts', () => {
  assert.equal(U.parseGroupRef('join groups/999 today'), null);
  assert.equal(U.parseGroupRef('https://example.com/groups/999/details'), null);
  assert.equal(U.parseGroupRef('https://evilfacebook.com/groups/999'), null);
  assert.equal(U.parseGroupRef('https://www.facebook.com/profile.php?id=groups/999'), null);
});
test('parseGroupRef accepts bare id with trailing slash and scheme-less www host', () => {
  assert.deepEqual(U.parseGroupRef('98765/'), { fbId: '98765' });
  assert.deepEqual(U.parseGroupRef('www.facebook.com/groups/555/?ref=x'), { fbId: '555' });
  assert.deepEqual(U.parseGroupRef('/groups/777'), { fbId: '777' });
});
test('normalizeState rebuilds group url from fbId, ignoring stored url', () => {
  const s = U.normalizeState({ groups: [{ uid: 'g1', fbId: '123', url: 'https://example.com/groups/999' }] });
  assert.equal(s.groups[0].url, 'https://www.facebook.com/groups/123/');
});
test('planCopyAttempts: copy-only never tries the combined clipboard write', () => {
  const attempts = U.planCopyAttempts({ allowCombined: false, hasPhoto: true, hasClipboardItem: true, hasWriteText: true });
  assert.equal(attempts[0], 'text');
  assert.ok(!attempts.includes('combined'));
});
test('planCopyAttempts: copy-and-open tries combined first only with photo + ClipboardItem', () => {
  assert.equal(U.planCopyAttempts({ allowCombined: true, hasPhoto: true, hasClipboardItem: true, hasWriteText: true })[0], 'combined');
  assert.equal(U.planCopyAttempts({ allowCombined: true, hasPhoto: false, hasClipboardItem: true, hasWriteText: true })[0], 'text');
  assert.equal(U.planCopyAttempts({ allowCombined: true, hasPhoto: true, hasClipboardItem: false, hasWriteText: false })[0], 'textarea');
});
