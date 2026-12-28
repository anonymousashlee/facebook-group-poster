(function (global) {
  'use strict';

  function parseGroupRef(raw) {
    if (typeof raw !== 'string') return null;
    var s = raw.trim();
    if (!s || /\s/.test(s)) return null;
    var match = s.match(/^(?:https?:\/\/)?(?:[a-z0-9-]+\.)*facebook\.com\/groups\/([^/?#]+)/i)
      || s.match(/^\/?groups\/([^/?#]+)/i)
      || s.match(/^([A-Za-z0-9][A-Za-z0-9._-]*)\/?$/);
    if (!match) return null;
    var fbId = match[1];
    try { fbId = decodeURIComponent(fbId); } catch (e) { /* keep raw segment */ }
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
          enabled: g.enabled === undefined ? true : Boolean(g.enabled)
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
      delaySeconds: ALLOWED_DELAYS.indexOf(src.delaySeconds) !== -1 ? src.delaySeconds : 30
    };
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

  function createUid() {
    if (global.crypto && typeof global.crypto.randomUUID === 'function') {
      return global.crypto.randomUUID();
    }
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  }

  var api = {
    parseGroupRef: parseGroupRef,
    buildGroupUrl: buildGroupUrl,
    composePostText: composePostText,
    mediaKind: mediaKind,
    normalizeState: normalizeState,
    planCopyAttempts: planCopyAttempts,
    firstPendingGroup: firstPendingGroup,
    progressSummary: progressSummary,
    createUid: createUid
  };

  global.GroupUtils = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
