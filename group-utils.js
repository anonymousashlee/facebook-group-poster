(function (global) {
  'use strict';

  function parseGroupRef(raw) {
    if (typeof raw !== 'string') return null;
    var s = raw.trim();
    if (!s) return null;
    var match = s.match(/groups\/([^/?#\s]+)/i);
    if (match) {
      var fbId = match[1];
      try { fbId = decodeURIComponent(fbId); } catch (e) { /* keep raw segment */ }
      return fbId ? { fbId: fbId } : null;
    }
    if (/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(s)) return { fbId: s };
    return null;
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
    if (mime.startsWith('image/')) return 'image';
    if (mime.startsWith('video/')) return 'video';
    return null;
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
    createUid: createUid
  };

  global.GroupUtils = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
