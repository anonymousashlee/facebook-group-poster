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
      return true;
    } catch (e) {
      showToast('Could not save on this device (storage full or blocked). Your post is still on screen — copy it before leaving.');
      return false;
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

  /* ---- Groups ---- */
  var groupNameEl = document.getElementById('group-name');
  var groupUrlEl = document.getElementById('group-url');
  var groupAddBtnEl = document.getElementById('group-add-btn');
  var groupListEl = document.getElementById('group-list');
  var groupEmptyEl = document.getElementById('group-empty');

  function renderGroups() {
    if (!groupListEl) return;
    groupListEl.innerHTML = '';
    if (groupEmptyEl) groupEmptyEl.hidden = state.groups.length > 0;
    state.groups.forEach(function (g) {
      var row = document.createElement('li');
      row.className = 'group-row';

      var checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = !!g.enabled;
      checkbox.setAttribute('aria-label', 'Include ' + g.name + ' in this round');
      checkbox.addEventListener('change', function () {
        g.enabled = checkbox.checked;
        saveState();
        if (typeof renderQueue === 'function') renderQueue();
      });
      row.appendChild(checkbox);

      var grow = document.createElement('div');
      grow.className = 'grow';
      var nameEl = document.createElement('div');
      nameEl.className = 'group-name';
      nameEl.textContent = g.name;
      var metaEl = document.createElement('div');
      metaEl.className = 'queue-meta';
      metaEl.textContent = 'facebook.com/groups/' + g.fbId;
      grow.appendChild(nameEl);
      grow.appendChild(metaEl);
      row.appendChild(grow);

      var openLink = document.createElement('a');
      openLink.className = 'row-btn';
      openLink.href = g.url;
      openLink.target = '_blank';
      openLink.rel = 'noopener';
      openLink.textContent = 'Open';
      row.appendChild(openLink);

      var delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'row-btn danger';
      delBtn.textContent = 'Delete';
      delBtn.addEventListener('click', function () {
        state.groups = state.groups.filter(function (x) { return x.uid !== g.uid; });
        delete state.records[g.uid];
        saveState();
        renderGroups();
        if (typeof renderQueue === 'function') renderQueue();
      });
      row.appendChild(delBtn);

      groupListEl.appendChild(row);
    });
  }

  function addGroupFromInputs() {
    var parsed = U.parseGroupRef(groupUrlEl ? groupUrlEl.value : '');
    if (!parsed) {
      showToast('Could not read a group from that link — paste the group URL or id');
      if (groupUrlEl) groupUrlEl.focus();
      return;
    }
    var already = state.groups.some(function (g) { return g.fbId === parsed.fbId; });
    if (already) {
      showToast('That group is already in your list.');
      if (groupUrlEl) groupUrlEl.focus();
      return;
    }
    var name = ((groupNameEl && groupNameEl.value) || '').trim() || parsed.fbId;
    var group = {
      uid: U.createUid(),
      name: name,
      fbId: parsed.fbId,
      url: U.buildGroupUrl(parsed.fbId),
      enabled: true
    };
    state.groups.push(group);
    var savedGroup = saveState();
    if (groupNameEl) groupNameEl.value = '';
    if (groupUrlEl) groupUrlEl.value = '';
    renderGroups();
    if (savedGroup) showToast('Added "' + name + '"');
  }

  if (groupAddBtnEl) groupAddBtnEl.addEventListener('click', addGroupFromInputs);
  [groupNameEl, groupUrlEl].forEach(function (el) {
    if (!el) return;
    el.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') { ev.preventDefault(); addGroupFromInputs(); }
    });
  });

  renderGroups();

  /* ---- Queue ---- */
  var queueCurrentEl = document.getElementById('queue-current');
  var queueListEl = document.getElementById('queue-list');
  var progressBarEl = document.getElementById('progress-bar');
  var progressFillEl = document.getElementById('progress-fill');
  var progressTextEl = document.getElementById('progress-text');
  var btnCopyOpenEl = document.getElementById('btn-copy-open');
  var btnCopyOnlyEl = document.getElementById('btn-copy-only');
  var groupOpenLinkEl = document.getElementById('group-open-link');
  var btnPostedEl = document.getElementById('btn-posted');
  var btnPendingEl = document.getElementById('btn-pending');
  var btnSkippedEl = document.getElementById('btn-skipped');
  var delaySelectEl = document.getElementById('delay-select');
  var delayHintEl = document.getElementById('delay-hint');
  var btnResetRoundEl = document.getElementById('btn-reset-round');
  var btnClearMediaEl = document.getElementById('btn-clear-media');
  var delayTimer = null;

  function currentGroup() {
    return U.firstPendingGroup(state.groups, state.records);
  }

  function formatRecordTime(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    return isNaN(d.getTime()) ? '' : d.toLocaleString();
  }

  function stopDelayHint() {
    if (delayTimer) { clearInterval(delayTimer); delayTimer = null; }
  }

  function startDelayHint() {
    stopDelayHint();
    if (!delayHintEl) return;
    var seconds = state.delaySeconds || 0;
    if (!seconds) {
      delayHintEl.textContent = 'No wait selected — post to the next group when ready.';
      return;
    }
    var deadline = Date.now() + seconds * 1000;
    var tick = function () {
      var remaining = Math.ceil((deadline - Date.now()) / 1000);
      if (remaining <= 0) {
        delayHintEl.textContent = 'You can post to the next group now.';
        stopDelayHint();
      } else {
        delayHintEl.textContent = 'Suggested wait before the next group: ' + remaining + 's';
      }
    };
    tick();
    delayTimer = setInterval(tick, 500);
  }

  function renderQueue() {
    var summary = U.progressSummary(state.groups, state.records);
    var pct = summary.enabled ? Math.round((summary.done / summary.enabled) * 100) : 0;
    if (progressTextEl) {
      progressTextEl.textContent = summary.enabled
        ? summary.done + ' of ' + summary.enabled + ' done · ' + summary.posted + ' posted · ' + summary.pending + ' pending · ' + summary.skipped + ' skipped'
        : 'No groups selected yet — add groups and tick at least one.';
    }
    if (progressFillEl) progressFillEl.style.width = pct + '%';
    if (progressBarEl) progressBarEl.setAttribute('aria-valuenow', String(pct));

    var current = currentGroup();
    var hasCurrent = !!current;
    [btnCopyOpenEl, btnCopyOnlyEl, btnPostedEl, btnPendingEl, btnSkippedEl].forEach(function (b) {
      if (b) b.disabled = !hasCurrent;
    });

    if (queueCurrentEl) {
      queueCurrentEl.innerHTML = '';
      var msg = document.createElement('div');
      if (current) {
        var label = document.createElement('div');
        label.className = 'now-label';
        label.textContent = 'Now posting to';
        var name = document.createElement('div');
        name.className = 'now-name';
        name.textContent = current.name;
        var meta = document.createElement('div');
        meta.className = 'queue-meta';
        meta.textContent = 'facebook.com/groups/' + current.fbId;
        msg.appendChild(label);
        msg.appendChild(name);
        msg.appendChild(meta);
      } else {
        msg.textContent = summary.enabled
          ? 'Round complete — every selected group is marked. Start a new round to go again.'
          : 'No group to post to yet. Add groups in the Groups tab and tick at least one.';
      }
      queueCurrentEl.appendChild(msg);
    }
    if (groupOpenLinkEl) {
      groupOpenLinkEl.hidden = !hasCurrent;
      if (hasCurrent) groupOpenLinkEl.href = current.url;
    }

    if (queueListEl) {
      queueListEl.innerHTML = '';
      if (!state.groups.length) {
        var empty = document.createElement('li');
        empty.className = 'queue-row';
        empty.textContent = 'No groups yet.';
        queueListEl.appendChild(empty);
      }
      state.groups.forEach(function (g) {
        var row = document.createElement('li');
        row.className = 'queue-row';
        var grow = document.createElement('div');
        grow.className = 'grow';
        var nameEl = document.createElement('div');
        nameEl.className = 'queue-name';
        nameEl.textContent = g.name;
        var rec = state.records[g.uid];
        var metaEl = document.createElement('div');
        metaEl.className = 'queue-meta';
        var when = rec ? formatRecordTime(rec.at) : '';
        metaEl.textContent = 'facebook.com/groups/' + g.fbId + (when ? ' · ' + when : '');
        grow.appendChild(nameEl);
        grow.appendChild(metaEl);
        row.appendChild(grow);

        var chip;
        if (!g.enabled) {
          chip = document.createElement('span');
          chip.className = 'chip';
          chip.textContent = 'Not in round';
        } else if (rec) {
          var statusLabel = rec.status === 'posted' ? 'Posted' : rec.status === 'pending' ? 'Pending' : 'Skipped';
          chip = document.createElement('button');
          chip.type = 'button';
          chip.className = 'chip chip-' + rec.status + ' chip-btn';
          chip.textContent = statusLabel;
          chip.title = 'Tap to clear this mark';
          chip.setAttribute('aria-label', 'Clear ' + statusLabel + ' mark for ' + g.name);
          chip.addEventListener('click', function () {
            if (!window.confirm('Clear the ' + statusLabel.toLowerCase() + ' mark for ' + g.name + '? It will go back to unmarked in this round.')) return;
            delete state.records[g.uid];
            var savedUndo = saveState();
            renderQueue();
            if (savedUndo) showToast(g.name + ' is unmarked — you can mark it again.');
          });
        } else {
          chip = document.createElement('span');
          chip.className = 'chip';
          chip.textContent = g === current ? 'Up next' : 'Not done';
        }
        row.appendChild(chip);
        queueListEl.appendChild(row);
      });
    }
  }

  function fallbackTextareaCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, text.length);
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    ta.remove();
    return ok;
  }

  function copyPostText(allowCombined) {
    var text = U.composePostText(state.postText, state.postLink);
    if (!text) {
      showToast('Add a post text or a photo/video link in Compose first.');
      switchTab('compose');
      if (postTextEl) postTextEl.focus();
      return Promise.resolve(false);
    }

    var attempts = U.planCopyAttempts({
      allowCombined: !!allowCombined,
      hasPhoto: state.media.filter(function (m) { return m.kind === 'image'; }).length > 0,
      hasClipboardItem: typeof ClipboardItem !== 'undefined' && !!(navigator.clipboard && typeof navigator.clipboard.write === 'function'),
      hasWriteText: !!(navigator.clipboard && typeof navigator.clipboard.writeText === 'function')
    });

    var tryCombined = function () {
      if (attempts[0] !== 'combined') {
        return Promise.reject(new Error('Combined copy not planned for this action'));
      }
      if (typeof ClipboardItem === 'undefined' || !navigator.clipboard || typeof navigator.clipboard.write !== 'function') {
        return Promise.reject(new Error('ClipboardItem unavailable'));
      }
      var firstPhoto = state.media.filter(function (m) { return m.kind === 'image'; })[0];
      if (!firstPhoto) return Promise.reject(new Error('No photo to copy'));
      return mediaGet(firstPhoto.uid).then(function (blob) {
        if (!blob) throw new Error('Photo blob missing');
        var item = {};
        item['text/plain'] = new Blob([text], { type: 'text/plain' });
        item[blob.type || firstPhoto.mime || 'image/jpeg'] = blob;
        return navigator.clipboard.write([new ClipboardItem(item)]);
      });
    };

    var tryWriteText = function () {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        return navigator.clipboard.writeText(text);
      }
      return Promise.reject(new Error('Clipboard API unavailable'));
    };

    return tryCombined()
      .catch(function () { return tryWriteText(); })
      .then(function () { return true; })
      .catch(function () {
        if (fallbackTextareaCopy(text)) return true;
        // Last resort: put the composed text (link included) in the visible
        // Compose box and select it. State/save are untouched, so a reload
        // restores the draft; typing after this could save the composed text,
        // which is still a valid post (the link is de-duplicated on copy).
        if (postTextEl) postTextEl.value = text;
        switchTab('compose');
        if (postTextEl) { postTextEl.focus(); postTextEl.select(); }
        showToast('Copy blocked — long-press to copy, then come back');
        return false;
      });
  }

  if (btnCopyOnlyEl) {
    btnCopyOnlyEl.addEventListener('click', function () {
      // Text-guaranteed path: never the combined ClipboardItem write.
      copyPostText(false).then(function (ok) {
        if (ok) showToast('Post copied — paste it into the group composer.');
      });
    });
  }

  if (btnCopyOpenEl) {
    btnCopyOpenEl.addEventListener('click', function () {
      var group = currentGroup();
      if (!group) return;
      copyPostText(true).then(function (ok) {
        if (!ok) return;
        var opened = window.open(group.url, '_blank');
        showToast(opened
          ? 'Copied — in Facebook, paste and check your text/link is there, attach photos/video if needed, then tap Post.'
          : 'Copied — if Facebook did not open, tap "Open group in Facebook".');
      });
    });
  }

  function markStatus(status, label) {
    var group = currentGroup();
    if (!group) return;
    state.records[group.uid] = { status: status, at: new Date().toISOString() };
    var savedStatus = saveState();
    renderQueue();
    startDelayHint();
    if (savedStatus) showToast('Saved: ' + group.name + ' — ' + label + '.');
  }
  if (btnPostedEl) btnPostedEl.addEventListener('click', function () { markStatus('posted', 'Posted'); });
  if (btnPendingEl) btnPendingEl.addEventListener('click', function () { markStatus('pending', 'Pending approval'); });
  if (btnSkippedEl) btnSkippedEl.addEventListener('click', function () { markStatus('skipped', 'Skipped'); });

  if (delaySelectEl) {
    delaySelectEl.value = String(state.delaySeconds);
    delaySelectEl.addEventListener('change', function () {
      var v = parseInt(delaySelectEl.value, 10);
      state.delaySeconds = [0, 30, 60, 120].indexOf(v) !== -1 ? v : 30;
      saveState();
      stopDelayHint();
      if (delayHintEl) delayHintEl.textContent = '';
    });
  }

  if (btnResetRoundEl) {
    btnResetRoundEl.addEventListener('click', function () {
      if (!window.confirm('Clear all Posted / Pending / Skipped marks and start the round again?')) return;
      state.records = {};
      var savedReset = saveState();
      stopDelayHint();
      if (delayHintEl) delayHintEl.textContent = '';
      renderQueue();
      if (savedReset) showToast('New round started — all groups are unmarked.');
    });
  }

  if (btnClearMediaEl) {
    btnClearMediaEl.addEventListener('click', function () {
      if (!window.confirm('Delete the saved photos/videos from this app? Your text and link stay.')) return;
      mediaClearAll().then(function () {
        state.media = [];
        var savedMedia = saveState();
        renderMedia();
        if (savedMedia) showToast('Saved photos/videos deleted from this app.');
      }).catch(function () {
        showToast('Could not delete the saved media on this device. Try again from this browser.');
      });
    });
  }

  renderQueue();
})();
