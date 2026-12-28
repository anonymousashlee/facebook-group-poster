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
