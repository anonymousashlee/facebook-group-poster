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

  /* ---- Tabs (shared by all panels) ---- */
  function switchTab(name) {
    document.querySelectorAll('.tab-btn').forEach(function (btn) {
      btn.classList.toggle('is-active', btn.getAttribute('data-tab') === name);
    });
    ['compose', 'groups', 'queue'].forEach(function (n) {
      var panel = document.getElementById('panel-' + n);
      if (panel) panel.hidden = n !== name;
    });
    if (name === 'groups' && typeof renderGroups === 'function') renderGroups();
    if (name === 'queue' && typeof renderQueue === 'function') renderQueue();
  }
  document.querySelectorAll('.tab-btn').forEach(function (btn) {
    btn.addEventListener('click', function () { switchTab(btn.getAttribute('data-tab')); });
  });

  /* ---- Compose ---- */
  var postTextEl = document.getElementById('post-text');
  var postLinkEl = document.getElementById('post-link');
  var mediaInputEl = document.getElementById('media-input');
  var mediaAddBtnEl = document.getElementById('media-add-btn');
  var mediaListEl = document.getElementById('media-list');
  var mediaNoteEl = document.getElementById('media-note');
  var MEDIA_LIMIT = 10;
  var mediaObjectUrls = [];
  var mediaRenderSeq = 0;
  var saveTimer = null;

  function queueSave() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(function () { saveState(); }, 250);
  }

  if (postTextEl) {
    postTextEl.value = state.postText || '';
    postTextEl.addEventListener('input', function () {
      state.postText = postTextEl.value;
      queueSave();
    });
  }
  if (postLinkEl) {
    postLinkEl.value = state.postLink || '';
    postLinkEl.addEventListener('input', function () {
      state.postLink = postLinkEl.value;
      queueSave();
    });
  }

  function renderMedia() {
    var seq = ++mediaRenderSeq;
    mediaObjectUrls.forEach(function (u) { URL.revokeObjectURL(u); });
    mediaObjectUrls = [];
    if (!mediaListEl) return Promise.resolve();
    mediaListEl.innerHTML = '';
    var videoCount = state.media.filter(function (m) { return m.kind === 'video'; }).length;
    if (mediaNoteEl) mediaNoteEl.hidden = videoCount <= 1;

    var chain = Promise.resolve();
    state.media.forEach(function (ref, idx) {
      chain = chain.then(function () {
        return mediaGet(ref.uid).then(function (blob) {
          if (seq !== mediaRenderSeq) return;
          var item = document.createElement('div');
          item.className = 'media-item';

          var num = document.createElement('span');
          num.className = 'media-num';
          num.textContent = String(idx + 1);
          item.appendChild(num);

          var thumb;
          if (blob) {
            var url = URL.createObjectURL(blob);
            mediaObjectUrls.push(url);
            if (ref.kind === 'video') {
              thumb = document.createElement('video');
              thumb.src = url;
              thumb.muted = true;
              thumb.setAttribute('playsinline', '');
              thumb.preload = 'metadata';
            } else {
              thumb = document.createElement('img');
              thumb.src = url;
              thumb.alt = ref.name;
            }
          } else {
            thumb = document.createElement('div');
            thumb.className = 'media-missing';
            thumb.textContent = 'Missing file';
          }
          item.appendChild(thumb);

          var removeBtn = document.createElement('button');
          removeBtn.type = 'button';
          removeBtn.className = 'media-remove';
          removeBtn.textContent = '×';
          removeBtn.setAttribute('aria-label', 'Remove ' + ref.name);
          removeBtn.addEventListener('click', function () {
            state.media = state.media.filter(function (m) { return m.uid !== ref.uid; });
            saveState();
            mediaDelete(ref.uid).catch(function () {
              showToast('Removed it from this post, but the file copy could not be deleted on this device.');
            }).then(function () { renderMedia(); });
          });
          item.appendChild(removeBtn);
          mediaListEl.appendChild(item);
        });
      });
    });
    return chain;
  }

  if (mediaAddBtnEl && mediaInputEl) {
    mediaAddBtnEl.addEventListener('click', function () { mediaInputEl.click(); });
    mediaInputEl.addEventListener('change', function () {
      var files = Array.prototype.slice.call(mediaInputEl.files || []);
      mediaInputEl.value = '';
      var chain = Promise.resolve();
      var capToastShown = false;
      files.forEach(function (file) {
        chain = chain.then(function () {
          if (state.media.length >= MEDIA_LIMIT) {
            if (!capToastShown) {
              capToastShown = true;
              showToast('This post can hold up to ' + MEDIA_LIMIT + ' photos/videos here — remove one first.');
            }
            return null;
          }
          var kind = U.mediaKind(file.type);
          if (!kind) {
            showToast('Skipped "' + file.name + '" — Facebook posts here support photos and videos only.');
            return null;
          }
          var uid = U.createUid();
          return mediaPut(uid, file, file.name, kind).then(function () {
            state.media.push({ uid: uid, name: file.name, kind: kind, mime: file.type, size: file.size });
            saveState();
          }).catch(function () {
            showToast('Could not save "' + file.name + '" on this device. Your text/link post is unchanged.');
          });
        });
      });
      chain.then(function () { renderMedia(); });
    });
  }

  renderMedia();

  /* Groups and Queue sections are added in Tasks 4-5. */
})();
