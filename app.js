(function () {
  'use strict';

  var U = window.GroupUtils;
  var STATE_KEY = 'fgp-state-v1';
  var DB_NAME = 'fgp-media-v1';
  var STORE = 'media';

  var toastTimer = null;
  function showToast(message) {
    var el = document.getElementById('toast');
    if (!el) return;
    el.textContent = message;
    el.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.hidden = true; }, 3800);
  }

  function loadState() {
    try {
      var raw = window.localStorage.getItem(STATE_KEY);
      return U.normalizeState(raw ? JSON.parse(raw) : null);
    } catch (e) {
      // Corrupt JSON or blocked storage must never crash startup.
      return U.normalizeState(null);
    }
  }

  function saveState(nextState) {
    try {
      window.localStorage.setItem(STATE_KEY, JSON.stringify(nextState || state));
    } catch (e) {
      showToast('Could not save on this device (storage full or blocked). Your post is still on screen — copy it before leaving.');
    }
  }

  var state = loadState();

  var dbPromise = null;
  function openMediaDb() {
    if (!('indexedDB' in window)) return Promise.reject(new Error('IndexedDB is not available in this browser'));
    if (!dbPromise) {
      dbPromise = new Promise(function (resolve, reject) {
        var req = window.indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = function () {
          var db = req.result;
          if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
        };
        req.onsuccess = function () { resolve(req.result); };
        req.onerror = function () { reject(req.error || new Error('Could not open media storage')); };
      });
      dbPromise.catch(function () { dbPromise = null; });
    }
    return dbPromise;
  }

  function requestToPromise(req) {
    return new Promise(function (resolve, reject) {
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error || new Error('Media storage failed')); };
    });
  }

  function mediaPut(uid, blob, name, kind) {
    return openMediaDb().then(function (db) {
      var store = db.transaction(STORE, 'readwrite').objectStore(STORE);
      return requestToPromise(store.put({ blob: blob, name: name, kind: kind }, uid));
    }).then(function () { return undefined; });
  }

  function mediaGet(uid) {
    // Rendering treats a missing/unreadable blob as a placeholder, so this resolves null instead of throwing.
    return openMediaDb().then(function (db) {
      var store = db.transaction(STORE, 'readonly').objectStore(STORE);
      return requestToPromise(store.get(uid));
    }).then(function (rec) {
      return rec && rec.blob ? rec.blob : null;
    }).catch(function () { return null; });
  }

  function mediaDelete(uid) {
    return openMediaDb().then(function (db) {
      var store = db.transaction(STORE, 'readwrite').objectStore(STORE);
      return requestToPromise(store.delete(uid));
    }).then(function () { return undefined; });
  }

  function mediaClearAll() {
    return openMediaDb().then(function (db) {
      var store = db.transaction(STORE, 'readwrite').objectStore(STORE);
      return requestToPromise(store.clear());
    }).then(function () { return undefined; });
  }

  /* UI sections are added in Tasks 3-5. */
})();
