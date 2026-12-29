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
  assert.deepEqual(d, { postText: '', postLink: '', groups: [], records: {}, media: [], delaySeconds: 30, fbAppId: '', fbAutoSync: true, fbLastSyncAt: '', pageLastSyncAt: '', fbWelcomeDismissed: false, schedules: [] });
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
test('parseGroupRef extracts facebook group URL from surrounding copied text', () => {
  assert.deepEqual(U.parseGroupRef('Join us https://www.facebook.com/groups/505333566499386/ today'), { fbId: '505333566499386' });
  assert.deepEqual(U.parseGroupRef('Delhi NCR\nhttps://www.facebook.com/groups/123456789\n2h ago'), { fbId: '123456789' });
  assert.deepEqual(U.parseGroupRef('"https://m.facebook.com/groups/9926188922brahman/?ref=share"'), { fbId: '9926188922brahman' });
});
test('parseGroupRef still rejects prose and non-Facebook group urls in text', () => {
  assert.equal(U.parseGroupRef('see https://example.com/groups/999/details'), null);
  assert.equal(U.parseGroupRef('join https://evilfacebook.com/groups/999 today'), null);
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
test('normalizeState preserves fb fields and defaults bad ones', () => {
  const s = U.normalizeState({ fbAppId: ' 12345 ', fbAutoSync: false, fbLastSyncAt: '2026-12-29T00:00:00Z' });
  assert.equal(s.fbAppId, '12345'); assert.equal(s.fbAutoSync, false); assert.equal(s.fbLastSyncAt, '2026-12-29T00:00:00Z');
  const d = U.normalizeState({ fbAppId: 123, fbAutoSync: 'yes', fbLastSyncAt: 9 });
  assert.equal(d.fbAppId, ''); assert.equal(d.fbAutoSync, true); assert.equal(d.fbLastSyncAt, '');
});
test('normalizeApiGroups maps, coerces and dedupes Graph entries', () => {
  assert.deepEqual(
    U.normalizeApiGroups([{ id: '111', name: ' Cars ' }, { id: '222' }, { id: '111', name: 'Dup' }, { name: 'noid' }, 'junk', { id: 333, name: 'Num' }]),
    [{ fbId: '111', name: 'Cars' }, { fbId: '222', name: '222' }, { fbId: '333', name: 'Num' }]);
  assert.deepEqual(U.normalizeApiGroups(null), []);
});
test('mergeSyncedGroups adds new, refreshes matched, leaves absent untouched', () => {
  let n = 0; const makeUid = () => 'new' + (++n);
  const existing = [
    { uid: 'u1', name: 'Old Name', fbId: '111', url: 'https://www.facebook.com/groups/111/', enabled: false },
    { uid: 'u2', name: 'Keep', fbId: '999', url: 'https://www.facebook.com/groups/999/', enabled: true },
  ];
  const r = U.mergeSyncedGroups(existing, [{ fbId: '111', name: 'Cars' }, { fbId: '222', name: 'Bikes' }], makeUid);
  assert.equal(r.returned, 2); assert.equal(r.added, 1); assert.equal(r.updated, 1);
  assert.equal(r.groups.length, 3);
  assert.deepEqual(r.groups[0], { uid: 'u1', name: 'Cars', fbId: '111', url: 'https://www.facebook.com/groups/111/', enabled: false, notInLastSync: false });
  assert.deepEqual(r.groups[1], existing[1]);
  assert.deepEqual(r.groups[2], { uid: 'new1', name: 'Bikes', fbId: '222', url: 'https://www.facebook.com/groups/222/', enabled: true, notInLastSync: false });
});
test('mergeSyncedGroups with empty fetch changes nothing', () => {
  const existing = [{ uid: 'u1', name: 'Keep', fbId: '9', url: 'https://www.facebook.com/groups/9/', enabled: true }];
  const r = U.mergeSyncedGroups(existing, [], U.createUid);
  assert.deepEqual(r, { groups: existing, returned: 0, added: 0, updated: 0 });
});
test('hasGrantedScope handles string, array and null', () => {
  assert.equal(U.hasGrantedScope('public_profile,email', 'groups_access_member_info'), false);
  assert.equal(U.hasGrantedScope('public_profile, groups_access_member_info', 'groups_access_member_info'), true);
  assert.equal(U.hasGrantedScope(['email'], 'email'), true);
  assert.equal(U.hasGrantedScope(null, 'email'), false);
});
test('facebook defaults on empty state (Task 2 regression pin)', () => {
  const s = U.normalizeState({});
  assert.equal(s.fbAutoSync, true);
  assert.equal(s.fbLastSyncAt, '');
  assert.equal(s.fbAppId, '');
});
test('isValidFbAppId accepts numeric Meta app ids only', () => {
  assert.equal(U.isValidFbAppId('12345'), true);
  assert.equal(U.isValidFbAppId(' 123456789012345 '), true);
  assert.equal(U.isValidFbAppId(''), false);
  assert.equal(U.isValidFbAppId('abc'), false);
  assert.equal(U.isValidFbAppId('12 34'), false);
  assert.equal(U.isValidFbAppId(12345), false);
  assert.equal(U.isValidFbAppId(null), false);
});
test('normalizeState preserves notInLastSync and pageLastSyncAt', () => {
  const s = U.normalizeState({ pageLastSyncAt: '2026-12-29T01:00:00Z', groups: [{ uid: 'g1', fbId: '111', notInLastSync: true }, { uid: 'g2', fbId: '222' }] });
  assert.equal(s.pageLastSyncAt, '2026-12-29T01:00:00Z');
  assert.equal(s.groups[0].notInLastSync, true);
  assert.equal(s.groups[1].notInLastSync, false);
  assert.equal(U.normalizeState({ pageLastSyncAt: 5 }).pageLastSyncAt, '');
});
test('isReservedGroupId flags FB utility routes only', () => {
  assert.equal(U.isReservedGroupId('joins'), true);
  assert.equal(U.isReservedGroupId('feed'), true);
  assert.equal(U.isReservedGroupId('123456'), false);
  assert.equal(U.isReservedGroupId('my-group-slug'), false);
});
test('mergeImportedGroups merges found, adds new, unticks absent', () => {
  let n = 0; const makeUid = () => 'new' + (++n);
  const existing = [
    { uid: 'u1', name: 'Old', fbId: '111', url: 'https://www.facebook.com/groups/111/', enabled: true, notInLastSync: true },
    { uid: 'u2', name: 'Gone', fbId: '999', url: 'https://www.facebook.com/groups/999/', enabled: true, notInLastSync: false },
  ];
  const r = U.mergeImportedGroups(existing, [{ fbId: '111', name: 'Cars' }, { fbId: '222', name: 'Bikes' }, { fbId: 'joins', name: 'Joins' }], makeUid);
  assert.equal(r.found, 2); assert.equal(r.added, 1); assert.equal(r.updated, 1); assert.equal(r.missing, 1);
  assert.deepEqual(r.groups[0], { uid: 'u1', name: 'Cars', fbId: '111', url: 'https://www.facebook.com/groups/111/', enabled: true, notInLastSync: false });
  assert.deepEqual(r.groups[1], { uid: 'u2', name: 'Gone', fbId: '999', url: 'https://www.facebook.com/groups/999/', enabled: false, notInLastSync: true });
  assert.deepEqual(r.groups[2], { uid: 'new1', name: 'Bikes', fbId: '222', url: 'https://www.facebook.com/groups/222/', enabled: true, notInLastSync: false });
});
test('extractGroupsFromJson accepts bookmarklet payload and bare arrays', () => {
  const payload = JSON.stringify({ type: 'fgp-groups-import', version: 1, groups: [{ fbId: '111', name: 'Cars' }, { id: 222, name: 'Bikes' }, { fbId: 'joins', name: 'No' }] });
  assert.deepEqual(U.extractGroupsFromJson(payload), [{ fbId: '111', name: 'Cars' }, { fbId: '222', name: 'Bikes' }]);
  assert.deepEqual(U.extractGroupsFromJson('[]'), []);
  assert.equal(U.extractGroupsFromJson('not json'), null);
  assert.equal(U.extractGroupsFromJson('{"x":1}'), null);
});
test('extractGroupsFromText finds facebook group URLs only', () => {
  const text = 'see https://www.facebook.com/groups/111/?ref=x and m.facebook.com/groups/222/members plus https://example.com/groups/333 and facebook.com/groups/joins and again www.facebook.com/groups/111/';
  assert.deepEqual(U.extractGroupsFromText(text), [{ fbId: '111', name: '111' }, { fbId: '222', name: '222' }]);
  assert.deepEqual(U.extractGroupsFromText(null), []);
});
test('mergeImportedGroups keeps custom name when imported name is the fbId placeholder', () => {
  const existing = [{ uid: 'u1', name: 'Pune Deals', fbId: '111', url: 'https://www.facebook.com/groups/111/', enabled: true, notInLastSync: false }];
  const r = U.mergeImportedGroups(existing, [{ fbId: '111', name: '111' }], U.createUid);
  assert.equal(r.groups[0].name, 'Pune Deals');
  assert.equal(r.updated, 0);
  assert.equal(r.found, 1);
});
test('normalizeApiGroups caps and collapses imported names', () => {
  const long = '  A\n  B\t ' + 'x'.repeat(250);
  const out = U.normalizeApiGroups([{ id: '111', name: long }]);
  assert.ok(out[0].name.length <= 200);
  assert.ok(!out[0].name.includes('\n'));
  assert.ok(out[0].name.startsWith('A B'));
});
test('extractGroupsFromText rejects lookalike hosts, reserved case variants, imports prototype-named slugs', () => {
  const text = 'evilfacebook.com/groups/111 https://example.com/facebook.com/groups/555 facebook.com/groups/constructor facebook.com/groups/toString facebook.com/groups/JOINS';
  assert.deepEqual(U.extractGroupsFromText(text), [{ fbId: 'constructor', name: 'constructor' }, { fbId: 'toString', name: 'toString' }]);
});
test('shouldShowFbWelcome matrix', () => {
  assert.equal(U.shouldShowFbWelcome({}, false), true);
  assert.equal(U.shouldShowFbWelcome({ fbWelcomeDismissed: true }, false), false);
  assert.equal(U.shouldShowFbWelcome({}, true), false);
  assert.equal(U.shouldShowFbWelcome(null, false), false);
  assert.equal(U.shouldShowFbWelcome(undefined, false), false);
});
test('normalizeState preserves fbWelcomeDismissed true only', () => {
  assert.equal(U.normalizeState({ fbWelcomeDismissed: true }).fbWelcomeDismissed, true);
  assert.equal(U.normalizeState({ fbWelcomeDismissed: 'yes' }).fbWelcomeDismissed, false);
  assert.equal(U.normalizeState({}).fbWelcomeDismissed, false);
});
test('queueOrdinal numbers the current group among enabled groups', () => {
  const groups = [
    { uid: 'a', enabled: true },
    { uid: 'b', enabled: false },
    { uid: 'c', enabled: true },
    { uid: 'd', enabled: true }
  ];
  assert.deepEqual(U.queueOrdinal(groups, { a: { status: 'posted' } }), { position: 2, total: 3 });
  assert.deepEqual(U.queueOrdinal(groups, {}), { position: 1, total: 3 });
  assert.equal(U.queueOrdinal(groups, { a: { status: 'posted' }, c: { status: 'pending' }, d: { status: 'skipped' } }), null);
  assert.equal(U.queueOrdinal([], {}), null);
  assert.equal(U.queueOrdinal(null, {}), null);
});
test('buildAutoRound collects ticked unmarked groups, media, composed text', () => {
  const s = U.normalizeState({ postText: 'Hi', postLink: 'https://x.example',
    groups: [{uid:'u1',fbId:'111',name:'A',enabled:true},{uid:'u2',fbId:'222',name:'B',enabled:false},{uid:'u3',fbId:'333',name:'C',enabled:true}],
    records: { u3: {status:'posted', at:'2026-01-01T00:00:00.000Z'} },
    media: [{uid:'m1',name:'p.jpg',kind:'image',mime:'image/jpeg',size:10}] });
  assert.deepEqual(U.buildAutoRound(s), { version:1, text:'Hi', link:'https://x.example',
    composed:'Hi\nhttps://x.example',
    groups:[{uid:'u1',fbId:'111',name:'A',url:'https://www.facebook.com/groups/111/'}],
    media:[{uid:'m1',name:'p.jpg',kind:'image',mime:'image/jpeg',size:10}] });
});
test('buildAutoRound null when empty post or no eligible groups', () => {
  assert.equal(U.buildAutoRound(U.normalizeState({ groups:[{uid:'u1',fbId:'1',enabled:true}] })), null);
  assert.equal(U.buildAutoRound(U.normalizeState({ postText:'x', groups:[{uid:'u1',fbId:'1',enabled:false}] })), null);
  assert.equal(U.buildAutoRound(null), null);
});
test('applyAutoResults maps outcomes by fbId without overwriting or mutating', () => {
  const s = U.normalizeState({ groups:[{uid:'u1',fbId:'111',enabled:true},{uid:'u2',fbId:'222',enabled:true}],
    records:{ u2:{status:'skipped', at:'t0'} } });
  const before = JSON.stringify(s.records);
  const out = U.applyAutoResults(s, [
    {fbId:'111', outcome:'posted', at:'t1'},
    {fbId:'222', outcome:'posted', at:'t2'},
    {fbId:'999', outcome:'posted', at:'t3'},
    {fbId:'111', outcome:'failed', reason:'media', at:'t4'} ]);
  assert.deepEqual(out.records.u1, {status:'posted', at:'t1'});
  assert.deepEqual(out.records.u2, {status:'skipped', at:'t0'});
  assert.equal(out.posted, 1); assert.equal(out.pending, 0); assert.equal(out.changed, true);
  assert.equal(JSON.stringify(s.records), before);
});
test('applyAutoResults maps uncertain/pending to pending status', () => {
  const s = U.normalizeState({ groups:[{uid:'u1',fbId:'111',enabled:true},{uid:'u2',fbId:'222',enabled:true}] });
  const out = U.applyAutoResults(s, [{fbId:'111',outcome:'uncertain',at:'t1'},{fbId:'222',outcome:'pending'}]);
  assert.deepEqual(out.records.u1, {status:'pending', at:'t1'});
  assert.deepEqual(out.records.u2, {status:'pending', at:''});
  assert.equal(out.pending, 2);
});

// --- Scheduled posts (pure logic) ---
const SCHED = (extra = {}) => Object.assign({
  id: 'sch-1', createdAt: '2026-12-29T00:00:00.000Z', scheduledAt: '2026-12-29T10:00:00.000Z',
  status: 'scheduled', failReason: null, finishedAt: null, nextChunkAt: null,
  round: { text: 'Hi', link: '', composed: 'Hi',
    groups: [{uid:'u1',fbId:'111',name:'A',url:'https://www.facebook.com/groups/111/'},{uid:'u2',fbId:'222',name:'B',url:'https://www.facebook.com/groups/222/'}],
    media: [{uid:'m1',name:'p.jpg',kind:'image',mime:'image/jpeg',size:10}] },
}, extra);

test('normalizeState carries valid schedules and drops malformed rows', () => {
  const s = U.normalizeState({ schedules: [
    SCHED(),
    { scheduledAt: '2026-12-29T10:00:00.000Z', round: { groups: [] } }, // no id
    { id: 'x2', round: { groups: [] } }, // no scheduledAt
    { id: 'x3', scheduledAt: 'not-a-date', round: { groups: [] } }, // bad date
    { id: 'x4', scheduledAt: '2026-12-29T10:00:00.000Z', round: { groups: [] } }, // empty groups
    'garbage', null,
  ] });
  assert.equal(s.schedules.length, 1);
  assert.equal(s.schedules[0].id, 'sch-1');
  assert.deepEqual(s.schedules[0].round.groups.map(g => g.fbId), ['111', '222']);
  assert.equal(s.schedules[0].nextChunkAt, null);
  assert.equal(s.schedules[0].failReason, null);
});

test('normalizeSchedules: firing from a previous session returns to scheduled; unknown status defaults', () => {
  const out = U.normalizeSchedules([
    SCHED({ id: 'a', status: 'firing' }),
    SCHED({ id: 'b', status: 'bogus' }),
    SCHED({ id: 'c', status: 'done', finishedAt: '2026-12-29T11:00:00.000Z' }),
  ]);
  assert.deepEqual(out.map(x => x.status), ['scheduled', 'scheduled', 'done']);
  assert.equal(out[2].finishedAt, '2026-12-29T11:00:00.000Z');
});

test('normalizeSchedules caps at 50 rows', () => {
  const rows = Array.from({ length: 55 }, (_, i) => SCHED({ id: 's' + i }));
  assert.equal(U.normalizeSchedules(rows).length, 50);
});

test('scheduleRemainingGroups excludes recorded groups (posted/pending), keeps unmarked', () => {
  const sch = U.normalizeSchedules([SCHED()])[0];
  assert.deepEqual(U.scheduleRemainingGroups(sch, {}).map(g => g.fbId), ['111', '222']);
  assert.deepEqual(U.scheduleRemainingGroups(sch, { u1: { status: 'posted', at: 't' } }).map(g => g.fbId), ['222']);
  assert.deepEqual(U.scheduleRemainingGroups(sch, { u1: { status: 'pending', at: 't' }, u2: { status: 'skipped', at: 't' } }), []);
  assert.deepEqual(U.scheduleRemainingGroups(null, {}), []);
  assert.deepEqual(U.scheduleRemainingGroups(sch, null).map(g => g.fbId), ['111', '222']);
});

test('completedFbIds (dry-run progress) survives normalize and excludes from remaining', () => {
  const sch = U.normalizeSchedules([SCHED({ completedFbIds: ['111', 42, null] })])[0];
  assert.deepEqual(sch.completedFbIds, ['111']);
  assert.deepEqual(U.scheduleRemainingGroups(sch, {}).map(g => g.fbId), ['222']);
  assert.deepEqual(U.normalizeSchedules([SCHED()])[0].completedFbIds, []);
});

test('applyHeartbeatRule: open-at-due stays scheduled, closed-through-due becomes overdue', () => {
  const due = Date.parse('2026-12-29T10:00:00.000Z');
  const past = [SCHED()];
  // Heartbeat 30s before due -> tab was open at due time -> stays scheduled.
  let out = U.applyHeartbeatRule(past, due - 30000, due + 60000);
  assert.equal(out.schedules[0].status, 'scheduled');
  assert.equal(out.changed, false);
  // Heartbeat 10min before due (tab closed/asleep through due) -> overdue.
  out = U.applyHeartbeatRule(past, due - 600000, due + 60000);
  assert.equal(out.schedules[0].status, 'overdue');
  assert.equal(out.changed, true);
  // No heartbeat at all -> overdue.
  out = U.applyHeartbeatRule(past, null, due + 60000);
  assert.equal(out.schedules[0].status, 'overdue');
  // Future row untouched even with no heartbeat.
  out = U.applyHeartbeatRule(past, null, due - 60000);
  assert.equal(out.schedules[0].status, 'scheduled');
  assert.equal(out.changed, false);
  // Done rows untouched.
  out = U.applyHeartbeatRule([SCHED({ status: 'done' })], null, due + 60000);
  assert.equal(out.schedules[0].status, 'done');
});

test('helper-owned schedules survive normalize and are never overdue', () => {
  const sch = U.normalizeSchedules([SCHED({ helperOwned: true })])[0];
  assert.equal(sch.helperOwned, true);
  const due = Date.parse('2026-12-29T10:00:00.000Z');
  const out = U.applyHeartbeatRule([sch], null, due + 60000);
  assert.equal(out.schedules[0].status, 'scheduled');
  assert.equal(out.changed, false);
});
