(function (global) {
  'use strict';

  function parseGroupRef(raw) {
    if (typeof raw !== 'string') return null;
    var s = raw.trim();
    if (!s) return null;
    var match = s.match(/^(?:https?:\/\/)?(?:[a-z0-9-]+\.)*facebook\.com\/groups\/([^\s\/?#"<>)\]]+)/i)
      || s.match(/^\/?groups\/([^\s\/?#"<>)\]]+)/i)
      || s.match(/^([A-Za-z0-9][A-Za-z0-9._-]*)\/?$/);
    if (!match) {
      var found = extractGroupsFromText(s);
      return found && found.length ? { fbId: found[0].fbId } : null;
    }
    var fbId = match[1];
    try { fbId = decodeURIComponent(fbId); } catch (e) { /* keep raw segment */ }
    if (/^\d+\.$/.test(fbId)) fbId = fbId.slice(0, -1);
    return fbId ? { fbId: fbId } : null;
  }

  function buildGroupUrl(fbId) {
    return 'https://www.facebook.com/groups/' + encodeURIComponent(fbId) + '/';
  }

  function composePostText(text, link) {
    var t = (text || '').trim();
    var l = (link || '').trim();
    if (!l) return t;
    if (!t) return l;
    if (t === l || t.indexOf(l) !== -1) return t;
    return t + '\n' + l;
  }

  function mediaKind(mime) {
    if (typeof mime !== 'string' || !mime) return null;
    if (mime.startsWith('image/')) return 'image';
    if (mime.startsWith('video/')) return 'video';
    return null;
  }

  var ALLOWED_DELAYS = [0, 30, 60, 120];
  var STATUSES = ['posted', 'pending', 'skipped'];

  function isPlainObject(v) {
    return !!v && typeof v === 'object' && !Array.isArray(v);
  }

  function normalizeState(raw) {
    var src = isPlainObject(raw) ? raw : {};
    var groups = [];
    if (Array.isArray(src.groups)) {
      src.groups.forEach(function (g) {
        if (!isPlainObject(g)) return;
        if (typeof g.uid !== 'string' || !g.uid) return;
        if (typeof g.fbId !== 'string' || !g.fbId) return;
        groups.push({
          uid: g.uid,
          name: (typeof g.name === 'string' && g.name.trim()) ? g.name : g.fbId,
          fbId: g.fbId,
          url: buildGroupUrl(g.fbId),
          enabled: g.enabled === undefined ? true : Boolean(g.enabled),
          notInLastSync: g.notInLastSync === true
        });
      });
    }
    var records = {};
    if (isPlainObject(src.records)) {
      Object.keys(src.records).forEach(function (k) {
        var r = src.records[k];
        if (isPlainObject(r) && STATUSES.indexOf(r.status) !== -1) {
          records[k] = { status: r.status, at: typeof r.at === 'string' ? r.at : '' };
        }
      });
    }
    var media = [];
    if (Array.isArray(src.media)) {
      src.media.forEach(function (m) {
        if (!isPlainObject(m)) return;
        if (typeof m.uid !== 'string' || !m.uid) return;
        if (m.kind !== 'image' && m.kind !== 'video') return;
        media.push({
          uid: m.uid,
          name: typeof m.name === 'string' && m.name ? m.name : m.uid,
          kind: m.kind,
          mime: typeof m.mime === 'string' && m.mime ? m.mime : (m.kind === 'image' ? 'image/jpeg' : 'video/mp4'),
          size: typeof m.size === 'number' && isFinite(m.size) ? m.size : 0
        });
      });
    }
    return {
      postText: typeof src.postText === 'string' ? src.postText : '',
      postLink: typeof src.postLink === 'string' ? src.postLink : '',
      groups: groups,
      records: records,
      media: media,
      delaySeconds: ALLOWED_DELAYS.indexOf(src.delaySeconds) !== -1 ? src.delaySeconds : 30,
      fbAppId: typeof src.fbAppId === 'string' ? src.fbAppId.trim() : '',
      fbAutoSync: typeof src.fbAutoSync === 'boolean' ? src.fbAutoSync : true,
      fbLastSyncAt: typeof src.fbLastSyncAt === 'string' ? src.fbLastSyncAt : '',
      pageLastSyncAt: typeof src.pageLastSyncAt === 'string' ? src.pageLastSyncAt : '',
      fbWelcomeDismissed: src.fbWelcomeDismissed === true,
      schedules: normalizeSchedules(src.schedules)
    };
  }

  var RESERVED_GROUP_IDS = ['joins', 'feed', 'search', 'discover', 'create'];

  function isReservedGroupId(fbId) {
    return typeof fbId === 'string' && RESERVED_GROUP_IDS.indexOf(fbId.toLowerCase()) !== -1;
  }

  function dedupeApiEntries(list, filterReserved) {
    var out = [];
    var seen = Object.create(null);
    if (!Array.isArray(list)) return out;
    list.forEach(function (e) {
      if (!isPlainObject(e)) return;
      var fbId = (typeof e.fbId === 'string' && e.fbId.trim()) ? e.fbId.trim()
        : (typeof e.id === 'string' && e.id.trim()) ? e.id.trim()
        : (typeof e.fbId === 'number' && isFinite(e.fbId)) ? String(e.fbId)
        : (typeof e.id === 'number' && isFinite(e.id)) ? String(e.id) : '';
      if (!fbId || seen[fbId]) return;
      if (filterReserved && isReservedGroupId(fbId)) return;
      seen[fbId] = true;
      var rawName = (typeof e.name === 'string') ? e.name.replace(/\s+/g, ' ').trim().slice(0, 200).trim() : '';
      var name = rawName || fbId;
      out.push({ fbId: fbId, name: name });
    });
    return out;
  }

  function normalizeApiGroups(list) {
    return dedupeApiEntries(list, false);
  }

  function mergeSyncedGroups(existing, fetched, makeUid) {
    var groups = Array.isArray(existing) ? existing.slice() : [];
    var uidFn = typeof makeUid === 'function' ? makeUid : createUid;
    var valid = dedupeApiEntries(fetched, false);
    var added = 0;
    var updated = 0;
    valid.forEach(function (f) {
      var idx = -1;
      for (var i = 0; i < groups.length; i++) {
        if (groups[i] && groups[i].fbId === f.fbId) { idx = i; break; }
      }
      if (idx === -1) {
        groups.push({ uid: uidFn(), name: f.name, fbId: f.fbId, url: buildGroupUrl(f.fbId), enabled: true, notInLastSync: false });
        added++;
      } else {
        var g = groups[idx];
        var matchedName = (f.name === f.fbId) ? g.name : f.name;
        if (matchedName !== g.name) updated++;
        groups[idx] = { uid: g.uid, name: matchedName, fbId: g.fbId, url: buildGroupUrl(g.fbId), enabled: g.enabled, notInLastSync: false };
      }
    });
    return { groups: groups, returned: valid.length, added: added, updated: updated };
  }

  function mergeImportedGroups(existing, imported, makeUid) {
    var groups = Array.isArray(existing) ? existing.slice() : [];
    var uidFn = typeof makeUid === 'function' ? makeUid : createUid;
    var valid = dedupeApiEntries(imported, true);
    var foundIds = Object.create(null);
    valid.forEach(function (f) { foundIds[f.fbId] = true; });
    var added = 0;
    var updated = 0;
    valid.forEach(function (f) {
      var idx = -1;
      for (var i = 0; i < groups.length; i++) {
        if (groups[i] && groups[i].fbId === f.fbId) { idx = i; break; }
      }
      if (idx === -1) {
        groups.push({ uid: uidFn(), name: f.name, fbId: f.fbId, url: buildGroupUrl(f.fbId), enabled: true, notInLastSync: false });
        added++;
      } else {
        var g = groups[idx];
        var matchedName = (f.name === f.fbId) ? g.name : f.name;
        if (matchedName !== g.name) updated++;
        groups[idx] = { uid: g.uid, name: matchedName, fbId: g.fbId, url: buildGroupUrl(g.fbId), enabled: g.enabled, notInLastSync: false };
      }
    });
    var missing = 0;
    groups = groups.map(function (g) {
      if (g && g.fbId && !foundIds[g.fbId]) {
        missing++;
        return { uid: g.uid, name: g.name, fbId: g.fbId, url: buildGroupUrl(g.fbId), enabled: false, notInLastSync: true };
      }
      return g;
    });
    return { groups: groups, found: valid.length, added: added, updated: updated, missing: missing };
  }

  function extractGroupsFromJson(text) {
    if (typeof text !== 'string') return null;
    var parsed;
    try { parsed = JSON.parse(text); } catch (e) { return null; }
    var list = null;
    if (Array.isArray(parsed)) list = parsed;
    else if (isPlainObject(parsed) && Array.isArray(parsed.groups)) list = parsed.groups;
    else return null;
    return dedupeApiEntries(list, true);
  }

  function extractGroupsFromText(text) {
    if (typeof text !== 'string' || !text) return [];
    var out = [];
    var seen = Object.create(null);
    var re = /(?:^|[\s"'<(\[])((?:https?:\/\/)?(?:[a-z0-9-]+\.)*facebook\.com\/groups\/([^/?#\s"'<>]+))/gi;
    var m;
    while ((m = re.exec(text)) !== null) {
      var fbId = m[2];
      try { fbId = decodeURIComponent(fbId); } catch (e) { /* keep raw segment */ }
      if (!fbId || seen[fbId] || isReservedGroupId(fbId)) continue;
      seen[fbId] = true;
      out.push({ fbId: fbId, name: fbId });
    }
    return out;
  }

  function hasGrantedScope(granted, scope) {
    if (!scope) return false;
    var list = [];
    if (typeof granted === 'string') list = granted.split(',');
    else if (Array.isArray(granted)) list = granted;
    else return false;
    return list.some(function (s) { return typeof s === 'string' && s.trim() === scope; });
  }

  function isValidFbAppId(id) {
    return typeof id === 'string' && /^\d{5,20}$/.test(id.trim());
  }

  function shouldShowFbWelcome(state, hasSession) {
    return isPlainObject(state) && state.fbWelcomeDismissed !== true && !hasSession;
  }

  function planCopyAttempts(opts) {
    var o = isPlainObject(opts) ? opts : {};
    var attempts = [];
    if (o.allowCombined && o.hasPhoto && o.hasClipboardItem) attempts.push('combined');
    if (o.hasWriteText) attempts.push('text');
    attempts.push('textarea', 'manual');
    return attempts;
  }

  function firstPendingGroup(groups, records) {
    if (!Array.isArray(groups)) return null;
    var recs = isPlainObject(records) ? records : {};
    for (var i = 0; i < groups.length; i++) {
      var g = groups[i];
      if (g && g.enabled && !recs[g.uid]) return g;
    }
    return null;
  }

  function queueOrdinal(groups, records) {
    if (!Array.isArray(groups)) return null;
    var recs = isPlainObject(records) ? records : {};
    var total = 0;
    var position = null;
    groups.forEach(function (g) {
      if (!g || !g.enabled) return;
      total += 1;
      if (position === null && !recs[g.uid]) position = total;
    });
    return position === null ? null : { position: position, total: total };
  }

  function progressSummary(groups, records) {
    var recs = isPlainObject(records) ? records : {};
    var summary = { enabled: 0, done: 0, posted: 0, pending: 0, skipped: 0 };
    if (!Array.isArray(groups)) return summary;
    groups.forEach(function (g) {
      if (!g || !g.enabled) return;
      summary.enabled += 1;
      var r = recs[g.uid];
      if (r && STATUSES.indexOf(r.status) !== -1) {
        summary[r.status] += 1;
        summary.done += 1;
      }
    });
    return summary;
  }

  function buildAutoRound(state) {
    if (!isPlainObject(state)) return null;
    var composed = composePostText(state.postText, state.postLink);
    if (!composed) return null;
    var recs = isPlainObject(state.records) ? state.records : {};
    var groups = [];
    if (Array.isArray(state.groups)) {
      state.groups.forEach(function (g) {
        if (!g || !g.enabled || recs[g.uid]) return;
        groups.push({ uid: g.uid, fbId: g.fbId, name: g.name, url: buildGroupUrl(g.fbId) });
      });
    }
    if (!groups.length) return null;
    var media = [];
    if (Array.isArray(state.media)) {
      state.media.forEach(function (m) {
        if (!isPlainObject(m)) return;
        media.push({ uid: m.uid, name: m.name, kind: m.kind, mime: m.mime, size: m.size });
      });
    }
    return {
      version: 1,
      text: typeof state.postText === 'string' ? state.postText : '',
      link: typeof state.postLink === 'string' ? state.postLink : '',
      composed: composed,
      groups: groups,
      media: media
    };
  }

  function applyAutoResults(state, results) {
    var records = {};
    var posted = 0;
    var pending = 0;
    if (!isPlainObject(state)) return { records: records, posted: 0, pending: 0, changed: false };
    var src = isPlainObject(state.records) ? state.records : {};
    Object.keys(src).forEach(function (k) {
      if (isPlainObject(src[k])) records[k] = { status: src[k].status, at: src[k].at };
    });
    if (!Array.isArray(results)) return { records: records, posted: 0, pending: 0, changed: false };
    var uidByFbId = Object.create(null);
    if (Array.isArray(state.groups)) {
      state.groups.forEach(function (g) {
        if (g && g.fbId && !uidByFbId[g.fbId]) uidByFbId[g.fbId] = g.uid;
      });
    }
    results.forEach(function (r) {
      if (!isPlainObject(r) || typeof r.fbId !== 'string' || !r.fbId) return;
      var uid = uidByFbId[r.fbId];
      if (!uid || records[uid]) return;
      var at = typeof r.at === 'string' ? r.at : '';
      if (r.outcome === 'posted') { records[uid] = { status: 'posted', at: at }; posted += 1; }
      else if (r.outcome === 'pending' || r.outcome === 'uncertain') { records[uid] = { status: 'pending', at: at }; pending += 1; }
    });
    return { records: records, posted: posted, pending: pending, changed: posted + pending > 0 };
  }

  var SCHEDULE_STATUSES = ['scheduled', 'firing', 'overdue', 'done', 'failed'];

  function validDateString(v) {
    return typeof v === 'string' && v && !isNaN(Date.parse(v)) ? v : null;
  }

  function normalizeSchedules(src) {
    var out = [];
    if (!Array.isArray(src)) return out;
    for (var i = 0; i < src.length && out.length < 50; i++) {
      var r = src[i];
      if (!isPlainObject(r)) continue;
      if (typeof r.id !== 'string' || !r.id) continue;
      var scheduledAt = validDateString(r.scheduledAt);
      if (!scheduledAt) continue;
      if (!isPlainObject(r.round) || !Array.isArray(r.round.groups)) continue;
      var groups = [];
      r.round.groups.forEach(function (g) {
        if (!isPlainObject(g)) return;
        if (typeof g.uid !== 'string' || !g.uid || typeof g.fbId !== 'string' || !g.fbId) return;
        groups.push({
          uid: g.uid,
          fbId: g.fbId,
          name: typeof g.name === 'string' && g.name ? g.name : g.fbId,
          url: typeof g.url === 'string' && g.url ? g.url : buildGroupUrl(g.fbId)
        });
      });
      if (!groups.length) continue;
      var media = [];
      if (Array.isArray(r.round.media)) {
        r.round.media.forEach(function (m) {
          if (!isPlainObject(m)) return;
          if (typeof m.uid !== 'string' || !m.uid) return;
          if (m.kind !== 'image' && m.kind !== 'video') return;
          media.push({
            uid: m.uid,
            name: typeof m.name === 'string' && m.name ? m.name : m.uid,
            kind: m.kind,
            mime: typeof m.mime === 'string' && m.mime ? m.mime : (m.kind === 'image' ? 'image/jpeg' : 'video/mp4'),
            size: typeof m.size === 'number' && isFinite(m.size) ? m.size : 0
          });
        });
      }
      var status = SCHEDULE_STATUSES.indexOf(r.status) !== -1 ? r.status : 'scheduled';
      // A 'firing' row is from a previous page session: nothing is running
      // now, so it returns to scheduled (remaining groups recompute, and
      // recorded/uncertain groups are excluded at fire time).
      if (status === 'firing') status = 'scheduled';
      out.push({
        id: r.id,
        createdAt: validDateString(r.createdAt) || '',
        scheduledAt: scheduledAt,
        status: status,
        helperOwned: r.helperOwned === true,
        failReason: typeof r.failReason === 'string' && r.failReason ? r.failReason : null,
        finishedAt: validDateString(r.finishedAt),
        nextChunkAt: validDateString(r.nextChunkAt),
        completedFbIds: Array.isArray(r.completedFbIds)
          ? r.completedFbIds.filter(function (v) { return typeof v === 'string' && v; })
          : [],
        round: {
          text: typeof r.round.text === 'string' ? r.round.text : '',
          link: typeof r.round.link === 'string' ? r.round.link : '',
          composed: typeof r.round.composed === 'string' ? r.round.composed : '',
          groups: groups,
          media: media
        }
      });
    }
    return out;
  }

  function scheduleRemainingGroups(schedule, records) {
    if (!isPlainObject(schedule) || !isPlainObject(schedule.round) || !Array.isArray(schedule.round.groups)) return [];
    var recs = isPlainObject(records) ? records : {};
    var doneFb = {};
    (Array.isArray(schedule.completedFbIds) ? schedule.completedFbIds : []).forEach(function (f) { doneFb[f] = true; });
    var out = [];
    schedule.round.groups.forEach(function (g) {
      if (!isPlainObject(g) || typeof g.uid !== 'string' || !g.uid || recs[g.uid] || doneFb[g.fbId]) return;
      out.push({ uid: g.uid, fbId: g.fbId, name: g.name, url: typeof g.url === 'string' && g.url ? g.url : buildGroupUrl(g.fbId) });
    });
    return out;
  }

  // Heartbeat rule (spec ruling 1): rows past due whose last pre-tick
  // heartbeat is >60s before their due time (or absent) were missed while
  // the tab was closed/asleep -> overdue, never auto-fired late. Rows the
  // heartbeat proves were open at due time stay scheduled for the timer.
  function applyHeartbeatRule(schedules, lastHeartbeatMs, nowMs) {
    var now = typeof nowMs === 'number' && isFinite(nowMs) ? nowMs : Date.now();
    var hb = typeof lastHeartbeatMs === 'number' && isFinite(lastHeartbeatMs) ? lastHeartbeatMs : null;
    var changed = false;
    var out = (Array.isArray(schedules) ? schedules : []).map(function (r) {
      var row = isPlainObject(r) ? Object.assign({}, r) : r;
      // Helper-owned rows fire from the desktop helper on time even with
      // this tab closed, so the heartbeat rule never applies to them.
      if (!isPlainObject(row) || row.status !== 'scheduled' || row.helperOwned) return row;
      var dueMs = Date.parse(row.scheduledAt);
      if (isNaN(dueMs) || dueMs > now) return row;
      if (hb === null || hb < dueMs - 60000) {
        row.status = 'overdue';
        changed = true;
      }
      return row;
    });
    return { schedules: out, changed: changed };
  }

  function createUid() {
    if (global.crypto && typeof global.crypto.randomUUID === 'function') {
      return global.crypto.randomUUID();
    }
    if (global.crypto && typeof global.crypto.getRandomValues === 'function') {
      var bytes = new Uint8Array(16);
      global.crypto.getRandomValues(bytes);
      return Array.from(bytes).map(function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
    }
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  }

  var api = {
    parseGroupRef: parseGroupRef,
    buildGroupUrl: buildGroupUrl,
    composePostText: composePostText,
    mediaKind: mediaKind,
    normalizeState: normalizeState,
    normalizeApiGroups: normalizeApiGroups,
    mergeSyncedGroups: mergeSyncedGroups,
    isReservedGroupId: isReservedGroupId,
    mergeImportedGroups: mergeImportedGroups,
    extractGroupsFromJson: extractGroupsFromJson,
    extractGroupsFromText: extractGroupsFromText,
    hasGrantedScope: hasGrantedScope,
    isValidFbAppId: isValidFbAppId,
    shouldShowFbWelcome: shouldShowFbWelcome,
    planCopyAttempts: planCopyAttempts,
    firstPendingGroup: firstPendingGroup,
    queueOrdinal: queueOrdinal,
    progressSummary: progressSummary,
    buildAutoRound: buildAutoRound,
    applyAutoResults: applyAutoResults,
    normalizeSchedules: normalizeSchedules,
    scheduleRemainingGroups: scheduleRemainingGroups,
    applyHeartbeatRule: applyHeartbeatRule,
    createUid: createUid
  };

  global.GroupUtils = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
