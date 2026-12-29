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

  function saveState(nextState, failureMessage) {
    try {
      window.localStorage.setItem(STATE_KEY, JSON.stringify(nextState || state));
      return true;
    } catch (e) {
      showToast(failureMessage || 'Could not save on this device (storage full or blocked). Your post is still on screen — copy it before leaving.');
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
    // Simple UI: the Groups panel is the sync surface, shown on demand.
    if (document.body.classList.contains('simple-ui')) {
      document.body.classList.toggle('show-sync', name === 'groups');
      if (typeof btnSimpleSyncEl !== 'undefined' && btnSimpleSyncEl) {
        btnSimpleSyncEl.textContent = name === 'groups' ? 'Hide sync' : 'Sync groups';
      }
    }
    if (name === 'groups' && typeof renderGroups === 'function') renderGroups();
    if (name === 'queue' && typeof renderQueue === 'function') renderQueue();
    if (name === 'queue' && typeof checkSchedules === 'function') checkSchedules();
    // Don't stop polling while a schedule owns the run: chunk settle and
    // continuation must proceed even when the user is on another tab.
    if (name !== 'queue' && !autoActiveScheduleId && typeof stopAutoPoll === 'function') stopAutoPoll();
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
    saveTimer = setTimeout(function () { saveTimer = null; saveState(); }, 250);
  }

  function flushPendingSave() {
    if (!saveTimer) return;
    clearTimeout(saveTimer);
    saveTimer = null;
    saveState();
  }

  // A tab closed/killed inside the 250ms debounce window must not lose the last keystrokes.
  window.addEventListener('pagehide', flushPendingSave);
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') flushPendingSave();
  });

  var composeGroupsLinkEl = document.getElementById('compose-groups-link');
  var composeSendLinkEl = document.getElementById('compose-send-link');
  var composeGroupListEl = document.getElementById('compose-group-list');

  function renderComposeGroupsLink() {
    var count = state.groups.filter(function (g) { return g.enabled; }).length;
    if (composeGroupsLinkEl) {
      composeGroupsLinkEl.textContent = '✓ ' + count + (count === 1 ? ' group' : ' groups') + ' selected — choose groups';
    }
    if (composeSendLinkEl) composeSendLinkEl.disabled = count === 0;
    renderComposeGroupList();
  }

  function renderComposeGroupList() {
    if (!composeGroupListEl) return;
    composeGroupListEl.innerHTML = '';
    if (!state.groups.length) {
      var empty = document.createElement('li');
      empty.className = 'compose-group-row queue-row';
      empty.textContent = 'No groups yet — add groups in the Groups tab.';
      composeGroupListEl.appendChild(empty);
      return;
    }
    state.groups.forEach(function (g) {
      var row = document.createElement('li');
      row.className = 'compose-group-row group-row';
      var checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = !!g.enabled;
      checkbox.setAttribute('aria-label', 'Include ' + g.name + ' in this round');
      checkbox.addEventListener('change', function () {
        g.enabled = checkbox.checked;
        if (checkbox.checked) g.notInLastSync = false;
        saveState();
        renderGroups();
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
      metaEl.textContent = 'facebook.com/groups/' + g.fbId + (g.notInLastSync ? ' · Not in last import' : '');
      grow.appendChild(nameEl);
      grow.appendChild(metaEl);
      row.appendChild(grow);
      composeGroupListEl.appendChild(row);
    });
  }

  if (composeGroupsLinkEl) {
    composeGroupsLinkEl.addEventListener('click', function () { switchTab('groups'); });
  }
  if (composeSendLinkEl) {
    composeSendLinkEl.addEventListener('click', function () {
      switchTab('queue');
      if (btnCopyOpenEl) btnCopyOpenEl.click();
    });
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
    if (mediaNoteEl) mediaNoteEl.hidden = videoCount === 0;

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

          var caption = document.createElement('div');
          caption.className = 'media-name';
          caption.textContent = ref.name;
          caption.title = ref.name;
          item.appendChild(caption);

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
      var failedNames = [];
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
            failedNames.push(file.name);
            return null;
          }
          var uid = U.createUid();
          return mediaPut(uid, file, file.name, kind).then(function () {
            state.media.push({ uid: uid, name: file.name, kind: kind, mime: file.type, size: file.size });
            saveState();
          }).catch(function () {
            failedNames.push(file.name);
          });
        });
      });
      chain.then(function () {
        renderMedia();
        if (failedNames.length) {
          var shown = failedNames.slice(0, 3).map(function (n) { return '"' + n + '"'; }).join(', ');
          if (failedNames.length > 3) shown += ' and ' + (failedNames.length - 3) + ' more';
          showToast('Could not add ' + shown + ' — only photos and videos that save on this device can be attached. Your text/link post is unchanged.');
        }
      });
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
        if (checkbox.checked) g.notInLastSync = false;
        metaEl.textContent = 'facebook.com/groups/' + g.fbId + (g.notInLastSync ? ' · Not in last import' : '');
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
      metaEl.textContent = 'facebook.com/groups/' + g.fbId + (g.notInLastSync ? ' · Not in last import' : '');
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
    renderComposeGroupsLink();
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
      enabled: true,
      notInLastSync: false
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
        var ordinal = U.queueOrdinal(state.groups, state.records);
        meta.textContent = 'facebook.com/groups/' + current.fbId + (ordinal ? ' · Group ' + ordinal.position + ' of ' + ordinal.total : '');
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
        var checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = !!g.enabled;
        checkbox.setAttribute('aria-label', 'Include ' + g.name + ' in this round');
        checkbox.addEventListener('change', function () {
          g.enabled = checkbox.checked;
          if (checkbox.checked) g.notInLastSync = false;
          saveState();
          renderGroups();
          renderQueue();
        });
        row.appendChild(checkbox);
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
    renderComposeGroupsLink();
    if (typeof renderSchedules === 'function') renderSchedules();
    if (typeof refreshAutoBridge === 'function') refreshAutoBridge(false);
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
      var schCount = (state.schedules || []).length;
      var resetMsg = 'Clear all Posted / Pending / Skipped marks and start the round again?'
        + (schCount > 0 ? ' This also removes ' + schCount + ' saved schedule(s).' : '');
      if (!window.confirm(resetMsg)) return;
      (state.schedules || []).forEach(function (s) { if (s.helperOwned) deregisterHelperSchedule(s); });
      state.records = {};
      state.schedules = [];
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

  /* ---- Facebook Login + group sync ---- */
  // Only grantable scopes are requested: groups_access_member_info needs a separate
  // Groups use case + Meta review and is rejected as invalid on a plain login app.
  var FB_SDK_VERSION = 'v27.0';
  var FB_SESSION_KEY = 'fgp-fb-session-v1';
  var fbSession = null;
  var fbSdkReady = false;
  var fbSdkPromise = null;
  var fbSdkAppId = null;
  var fbUnverified = false;
  var fbGeneration = 0;
  var fbSyncPromise = null;
  var fbConnecting = false;

  var fbAppIdEl = document.getElementById('fb-app-id');
  var fbSaveAppIdBtnEl = document.getElementById('fb-save-app-id');
  var fbConnectBtnEl = document.getElementById('fb-connect-btn');
  var fbDisconnectBtnEl = document.getElementById('fb-disconnect-btn');
  var fbSyncBtnEl = document.getElementById('fb-sync-btn');
  var fbStatusEl = document.getElementById('fb-status');
  var fbAutosyncEl = document.getElementById('fb-autosync');
  var fbLastSyncEl = document.getElementById('fb-last-sync');
  var fbSyncResultEl = document.getElementById('fb-sync-result');

  function loadSession() {
    try {
      var raw = window.sessionStorage.getItem(FB_SESSION_KEY);
      fbSession = raw ? JSON.parse(raw) : null;
      if (fbSession && fbSession.expiresAt && Date.now() > fbSession.expiresAt) {
        fbSession = null;
        window.sessionStorage.removeItem(FB_SESSION_KEY);
      }
    } catch (e) { fbSession = null; }
    return fbSession;
  }

  function saveSession(session) {
    fbSession = session || null;
    try {
      if (session) window.sessionStorage.setItem(FB_SESSION_KEY, JSON.stringify(session));
      else window.sessionStorage.removeItem(FB_SESSION_KEY);
    } catch (e) { /* in-memory session still applies */ }
  }

  function sessionFromAuth(auth) {
    if (!auth || !auth.accessToken) return null;
    return {
      accessToken: auth.accessToken,
      userID: String(auth.userID || ''),
      appId: (state && state.fbAppId) || '',
      grantedScopes: String(auth.grantedScopes || ''),
      name: (fbSession && auth.userID && String(auth.userID) === String(fbSession.userID || '') && fbSession.name) ? fbSession.name : '',
      expiresAt: Date.now() + ((auth.expiresIn || 3600) * 1000)
    };
  }

  function hasTrustedFb() {
    return !!(window.FB && typeof window.FB.init === 'function' &&
      (document.getElementById('facebook-jssdk') || window.__FGP_TEST_SEAM === true));
  }

  function loadFacebookSdk() {
    var appId = (state.fbAppId || '').trim();
    if (!appId) return Promise.reject(new Error('Missing App ID'));
    if (fbSdkReady && fbSdkAppId && fbSdkAppId !== appId) {
      fbSdkReady = false;
      fbSdkPromise = null;
      fbSdkAppId = null;
      fbGeneration++;
      saveSession(null);
    }
    if (fbSdkReady && window.FB && fbSdkAppId === appId) return Promise.resolve();
    if (fbSdkPromise) return fbSdkPromise;
    fbSdkPromise = new Promise(function (resolve, reject) {
      var settled = false;
      var poll = null;
      var timer = setTimeout(function () {
        if (poll) clearInterval(poll);
        fail('timed out');
      }, 10000);
      function fail(msg) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (poll) clearInterval(poll);
        fbSdkPromise = null;
        reject(new Error(msg));
      }
      function initSdk() {
        if (settled) {
          if (poll) clearInterval(poll);
          return;
        }
        if ((state.fbAppId || '').trim() !== appId) {
          fail('app-id-changed');
          return;
        }
        try {
          window.FB.init({ appId: appId, cookie: true, xfbml: false, version: FB_SDK_VERSION });
        } catch (e) {
          fail('init failed');
          return;
        }
        settled = true;
        clearTimeout(timer);
        if (poll) clearInterval(poll);
        fbSdkReady = true;
        fbSdkAppId = appId;
        resolve();
      }
      if (hasTrustedFb()) { initSdk(); return; }
      window.fbAsyncInit = initSdk;
      if (!document.getElementById('facebook-jssdk')) {
        var js = document.createElement('script');
        js.id = 'facebook-jssdk';
        js.async = true;
        js.src = 'https://connect.facebook.net/en_US/sdk.js';
        js.onerror = function () { fail('script load failed'); };
        var first = document.getElementsByTagName('script')[0];
        first.parentNode.insertBefore(js, first);
      }
      poll = setInterval(function () {
        if (!settled && hasTrustedFb()) initSdk();
      }, 100);
    });
    return fbSdkPromise;
  }

  function withSdkCallback(invoke, timeoutMs, fallback) {
    return new Promise(function (resolve) {
      var settled = false;
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        resolve(fallback);
      }, timeoutMs);
      try {
        invoke(function (resp) {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(resp || fallback);
        });
      } catch (e) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(fallback);
      }
    });
  }

  function fbGetLoginStatus() {
    return withSdkCallback(function (cb) { window.FB.getLoginStatus(cb); }, 10000, { status: 'unknown' });
  }

  function fbLogin() {
    return withSdkCallback(function (cb) {
      window.FB.login(cb, { scope: 'public_profile,email' });
    }, 120000, { status: 'unknown' });
  }

  function fbLogout() {
    return withSdkCallback(function (cb) { window.FB.logout(cb); }, 10000, {}).then(function () {});
  }

  function graphFetchUrl(url, accessToken) {
    var controller = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    var timer = controller ? setTimeout(function () { controller.abort(); }, 20000) : null;
    var opts = { headers: { Authorization: 'Bearer ' + accessToken } };
    if (controller) opts.signal = controller.signal;
    return fetch(url, opts).then(function (resp) {
      return resp.json().catch(function () { return {}; }).then(function (json) {
        var fbErr = json && json.error;
        if (!resp.ok || fbErr) {
          var err = new Error((fbErr && (fbErr.message || fbErr.error_message)) || ('Facebook HTTP ' + resp.status));
          err.fbCode = fbErr ? fbErr.code : 0;
          err.fbMessage = err.message;
          throw err;
        }
        return json;
      });
    }).then(function (json) {
      if (timer) clearTimeout(timer);
      return json;
    }, function (err) {
      if (timer) clearTimeout(timer);
      if (err && err.name === 'AbortError') {
        var timeoutErr = new Error('Facebook request timed out');
        timeoutErr.fbCode = 0;
        timeoutErr.fbMessage = timeoutErr.message;
        throw timeoutErr;
      }
      throw err;
    });
  }

  function graphGet(path, accessToken) {
    return graphFetchUrl('https://graph.facebook.com/' + FB_SDK_VERSION + path, accessToken);
  }

  function fetchAllFbGroups(accessToken) {
    var all = [];
    var pages = 0;
    var firstUrl = 'https://graph.facebook.com/' + FB_SDK_VERSION + '/me/groups?fields=id,name,privacy&limit=100';
    function nextPage(url) {
      return graphFetchUrl(url, accessToken).then(function (json) {
        if (Array.isArray(json.data)) all = all.concat(json.data);
        pages++;
        var next = json.paging && json.paging.next;
        if (next && pages < 10) {
          var nextOk = false;
          try { nextOk = new URL(next).origin === 'https://graph.facebook.com'; } catch (e) { nextOk = false; }
          if (nextOk) return nextPage(next);
        }
        return all;
      });
    }
    return nextPage(firstUrl);
  }

  function setSyncResult(text) {
    if (fbSyncResultEl) fbSyncResultEl.textContent = text || '';
  }

  function renderFbStatus() {
    if (!fbStatusEl) return;
    var connected = !!(fbSession && fbSession.accessToken);
    fbStatusEl.textContent = connected
      ? ('Connected' + (fbSession.name ? (' as ' + fbSession.name) : '') + (fbUnverified ? ' (could not verify login)' : ''))
      : 'Not connected';
    if (fbDisconnectBtnEl) fbDisconnectBtnEl.hidden = !connected;
    if (fbSyncBtnEl) fbSyncBtnEl.disabled = !connected || !!fbSyncPromise;
    if (fbConnectBtnEl) fbConnectBtnEl.disabled = connected || fbConnecting;
    if (fbLastSyncEl) {
      fbLastSyncEl.textContent = state.fbLastSyncAt
        ? ('Last synced: ' + formatRecordTime(state.fbLastSyncAt))
        : 'Last synced: never';
    }
    if (fbAutosyncEl) fbAutosyncEl.checked = !!state.fbAutoSync;
  }

  function syncFacebookGroups(opts) {
    if (fbSyncPromise) return fbSyncPromise;
    var auto = !!(opts && opts.auto);
    var session = fbSession || loadSession();
    if (!session || !session.accessToken) {
      setSyncResult('Connect Facebook first, then tap Sync now.');
      return Promise.resolve(false);
    }
    var gen = fbGeneration;
    var tokenAtStart = session.accessToken;
    if (fbSyncBtnEl) fbSyncBtnEl.disabled = true;
    setSyncResult('Syncing groups from Facebook…');
    fbSyncPromise = fetchAllFbGroups(session.accessToken).then(function (raw) {
      if (gen !== fbGeneration || !fbSession || fbSession.accessToken !== tokenAtStart) {
        setSyncResult('Sync cancelled — Facebook was disconnected.');
        renderFbStatus();
        return false;
      }
      var fetched = U.normalizeApiGroups(raw);
      var merged = U.mergeSyncedGroups(state.groups, fetched, U.createUid);
      state.groups = merged.groups;
      state.fbLastSyncAt = new Date().toISOString();
      fbUnverified = false;
      var savedSync = saveState();
      renderGroups();
      renderQueue();
      renderFbStatus();
      var result;
      if (merged.returned === 0) {
        result = merged.groups.length
          ? 'Facebook API returned 0 groups — expected, since Meta only lists groups created by this app. Your ' + merged.groups.length + ' groups below are unaffected.'
          : 'Facebook API returned 0 groups — expected, since Meta only lists groups created by this app. Add your groups manually or import them from your groups page below.';
      } else {
        result = merged.returned + ' groups returned · ' + merged.added + ' new · ' + merged.updated + ' updated.';
      }
      if (!savedSync) result += ' Could not save on this device.';
      setSyncResult(result);
      if (!auto && savedSync) showToast(result);
      return true;
    }).catch(function (err) {
      if (gen !== fbGeneration) {
        renderFbStatus();
        return false;
      }
      var code = err && err.fbCode;
      if (code === 190) {
        fbGeneration++;
        saveSession(null);
        fbUnverified = false;
        renderFbStatus();
        setSyncResult('Facebook session expired — tap Connect Facebook again.');
      } else if (code === 10) {
        renderFbStatus();
        setSyncResult('Facebook did not allow the groups request. Meta only returns groups created by this app with this API — use Import from your groups page to add all your joined groups.');
      } else {
        renderFbStatus();
        var msg = String((err && err.message) || 'Unknown error').slice(0, 180);
        setSyncResult('Facebook sync failed: ' + msg);
      }
      return false;
    }).then(function (result) {
      fbSyncPromise = null;
      renderFbStatus();
      return result;
    }, function (err) {
      fbSyncPromise = null;
      renderFbStatus();
      throw err;
    });
    return fbSyncPromise;
  }

  function resetFbSdkState() {
    fbGeneration++;
    fbSdkReady = false;
    fbSdkPromise = null;
    fbSdkAppId = null;
    fbUnverified = false;
    saveSession(null);
  }

  function applyFbAppId(rawValue) {
    var v = (rawValue || '').trim();
    if (!v) {
      var had = !!state.fbAppId;
      state.fbAppId = '';
      resetFbSdkState();
      var savedClear = saveState();
      renderFbStatus();
      return { ok: savedClear, changed: had, cleared: true, invalid: false };
    }
    if (!U.isValidFbAppId(v)) return { ok: false, changed: false, cleared: false, invalid: true };
    var changed = v !== state.fbAppId;
    if (changed) resetFbSdkState();
    state.fbAppId = v;
    var saved = saveState();
    renderFbStatus();
    return { ok: saved, changed: changed, cleared: false, invalid: false };
  }

  if (fbSaveAppIdBtnEl) {
    fbSaveAppIdBtnEl.addEventListener('click', function () {
      var v = (fbAppIdEl && fbAppIdEl.value || '').trim();
      var res = applyFbAppId(v);
      if (res.invalid) {
        showToast('That does not look like a Facebook App ID (numbers only — copy it from your app dashboard).');
        if (fbAppIdEl) fbAppIdEl.focus();
        return;
      }
      if (!res.ok) return;
      showToast(res.cleared
        ? 'App ID removed from this device.'
        : (res.changed ? 'App ID saved — tap Connect Facebook to log in with this app.' : 'App ID saved on this device.'));
    });
  }

  if (fbAutosyncEl) {
    fbAutosyncEl.addEventListener('change', function () {
      state.fbAutoSync = !!fbAutosyncEl.checked;
      saveState();
    });
  }

  function startFacebookConnect() {
      if (fbConnecting) return;
      var appId = (fbAppIdEl && fbAppIdEl.value || '').trim();
      if (!appId) {
        showToast('Paste your Facebook App ID first — see the setup steps below.');
        if (fbAppIdEl) fbAppIdEl.focus();
        return;
      }
      if (!U.isValidFbAppId(appId)) {
        showToast('That does not look like a Facebook App ID (numbers only — copy it from your app dashboard).');
        if (fbAppIdEl) fbAppIdEl.focus();
        return;
      }
      if (appId !== state.fbAppId) applyFbAppId(appId);
      fbConnecting = true;
      renderFbStatus();
      loadFacebookSdk().then(function () {
        return fbLogin();
      }).then(function (resp) {
        fbConnecting = false;
        if (resp && resp.status === 'connected' && resp.authResponse) {
          var session = sessionFromAuth(resp.authResponse);
          if (!session) {
            renderFbStatus();
            showToast('Facebook login was not completed.');
            return null;
          }
          fbUnverified = false;
          saveSession(session);
          dismissFbWelcome();
          return graphGet('/me?fields=name', session.accessToken).then(function (me) {
            if (me && me.name) { session.name = me.name; saveSession(session); }
            renderFbStatus();
            return syncFacebookGroups({});
          }).catch(function () {
            renderFbStatus();
            return syncFacebookGroups({});
          });
        }
        renderFbStatus();
        showToast('Facebook login was not completed. If Facebook said “App not active”, complete/reactivate your Meta app (Settings → Basic, then Live) and add this page’s address to Valid OAuth Redirect URIs — see the setup steps below.');
        return null;
      }).catch(function (err) {
        fbConnecting = false;
        renderFbStatus();
        if (err && err.message === 'app-id-changed') {
          showToast('App ID changed — tap Connect Facebook again to use the new app.');
        } else {
          showToast('Could not load Facebook login (script blocked or network down). Manual group adding still works.');
        }
      });
  }

  if (fbConnectBtnEl) {
    fbConnectBtnEl.addEventListener('click', startFacebookConnect);
  }

  if (fbDisconnectBtnEl) {
    fbDisconnectBtnEl.addEventListener('click', function () {
      function done() {
        fbGeneration++;
        fbUnverified = false;
        saveSession(null);
        renderFbStatus();
        setSyncResult('');
        showToast('Disconnected from Facebook in this app. To revoke the app entirely, use Facebook Settings > Apps and websites.');
      }
      if (window.FB && fbSdkReady) fbLogout().then(done);
      else done();
    });
  }

  if (fbSyncBtnEl) {
    fbSyncBtnEl.addEventListener('click', function () { syncFacebookGroups({}); });
  }

  loadSession();
  if (fbAppIdEl) fbAppIdEl.value = state.fbAppId || '';
  renderFbStatus();

  if (state.fbAppId) {
    var bootGen = fbGeneration;
    loadFacebookSdk().then(function () {
      if (bootGen !== fbGeneration) return null;
      return fbGetLoginStatus();
    }).then(function (resp) {
      if (bootGen !== fbGeneration) return null;
      if (resp && resp.status === 'connected' && resp.authResponse) {
        var session = sessionFromAuth(resp.authResponse);
        if (!session) {
          saveSession(null);
          fbUnverified = false;
          renderFbStatus();
          return null;
        }
        fbUnverified = false;
        saveSession(session);
        // Restored connected session: dismiss welcome (fn hoisted; el bound in sync boot pass).
        dismissFbWelcome();
        return graphGet('/me?fields=name', session.accessToken).then(function (me) {
          if (bootGen !== fbGeneration) return null;
          if (me && me.name) { session.name = me.name; saveSession(session); }
          renderFbStatus();
          if (state.fbAutoSync) return syncFacebookGroups({ auto: true });
          return null;
        }).catch(function () {
          if (bootGen !== fbGeneration) return null;
          renderFbStatus();
          if (state.fbAutoSync) return syncFacebookGroups({ auto: true });
          return null;
        });
      }
      // Facebook says not authorized / not logged in: that is authoritative.
      saveSession(null);
      fbUnverified = false;
      renderFbStatus();
      return null;
    }).catch(function () {
      if (bootGen !== fbGeneration) return;
      if (fbSession) {
        fbUnverified = true;
        renderFbStatus();
      } else if (fbStatusEl) {
        fbStatusEl.textContent = 'Not connected (could not check Facebook login)';
      }
    });
  }

  /* ---- Facebook page sync (import all joined groups) ---- */
  var pageOpenFbBtnEl = document.getElementById('page-open-fb-btn');
  var pageCopyBookmarkletBtnEl = document.getElementById('page-copy-bookmarklet-btn');
  var pagePasteBoxEl = document.getElementById('page-paste-box');
  var pageImportBtnEl = document.getElementById('page-import-btn');
  var pageImportResultEl = document.getElementById('page-import-result');
  var pageLastSyncEl = document.getElementById('page-last-sync');
  var pendingPageNonce = null;
  var lastPastedHtml = '';
  var lastPastedText = '';

  function savePendingNonce() {
    pendingPageNonce = { nonce: U.createUid(), expiresAt: Date.now() + 30 * 60000 };
    try { window.sessionStorage.setItem('fgp-page-sync-nonce', JSON.stringify(pendingPageNonce)); } catch (e) { /* in-memory mirror still applies */ }
    return pendingPageNonce.nonce;
  }

  function clearPendingNonce() {
    pendingPageNonce = null;
    try { window.sessionStorage.removeItem('fgp-page-sync-nonce'); } catch (e) { /* ignore */ }
  }

  function loadPendingNonce() {
    var raw = null;
    try { raw = window.sessionStorage.getItem('fgp-page-sync-nonce'); } catch (e) { raw = null; }
    if (raw !== null) {
      // A stored entry (even expired) is authoritative over the memory mirror.
      try {
        var parsed = JSON.parse(raw);
        if (parsed && parsed.nonce && parsed.expiresAt > Date.now()) {
          pendingPageNonce = parsed;
          return parsed;
        }
      } catch (e) { /* fall through to clear */ }
      clearPendingNonce();
      return null;
    }
    if (pendingPageNonce && pendingPageNonce.expiresAt > Date.now()) return pendingPageNonce;
    clearPendingNonce();
    return null;
  }

  function setPageResult(text) {
    if (pageImportResultEl) pageImportResultEl.textContent = text || '';
  }

  function renderPageSyncStatus() {
    if (!pageLastSyncEl) return;
    pageLastSyncEl.textContent = state.pageLastSyncAt
      ? ('Last imported: ' + formatRecordTime(state.pageLastSyncAt))
      : 'Last imported: never';
  }

  function importPageGroups(imported) {
    var merged = U.mergeImportedGroups(state.groups, imported, U.createUid);
    if (merged.found === 0) {
      setPageResult('Found 0 groups — nothing changed. Try again, or paste the bookmarklet JSON / group links here.');
      return false;
    }
    state.groups = merged.groups;
    state.pageLastSyncAt = new Date().toISOString();
    var savedImport = saveState(null, 'Could not save imported groups on this device (storage full or blocked). Your imported list is on screen — copy group links before leaving.');
    renderGroups();
    renderQueue();
    renderPageSyncStatus();
    lastPastedHtml = '';
    lastPastedText = '';
    var result = merged.found + ' groups found on Facebook page · ' + merged.added + ' new · ' + merged.missing + ' not in this import.';
    if (!savedImport) result += ' Could not save on this device.';
    setPageResult(result);
    if (savedImport) showToast(result);
    return true;
  }

  var PAGE_SYNC_BOOKMARKLET_SOURCE = [
    '(function(){',
    'var APP_ORIGIN="__APP_ORIGIN__";',
    'var seen={},order=[],rounds=0,stable=0,last=-1;',
    'function collect(){',
    'var anchors=document.querySelectorAll("a[href*=\\"/groups/\\"]");',
    'for(var i=0;i<anchors.length;i++){',
    'var a=anchors[i],href=a.href||a.getAttribute("href")||"",m=href.match(/\\/groups\\/([^\\/?#]+)/);',
    'if(!m)continue;',
    'var fbId=m[1];try{fbId=decodeURIComponent(fbId);}catch(e){}',
    'if(/^(joins|feed|search|discover|create)$/i.test(fbId))continue;',
    'var name=(a.textContent||a.getAttribute("aria-label")||"").trim().replace(/\\s+/g," ");',
    'if(!name&&a.parentElement){var t=(a.parentElement.innerText||"").split("\\n")[0].trim();if(t&&t.length<120)name=t;}',
    'if(!seen[fbId]){seen[fbId]={fbId:fbId,url:"https://www.facebook.com/groups/"+fbId+"/",names:[]};order.push(seen[fbId]);}',
    'if(name&&seen[fbId].names.indexOf(name)===-1)seen[fbId].names.push(name);',
    '}',
    '}',
    'function fbNonce(){var m=location.hash.match(/fgp-sync=([A-Za-z0-9_-]+)/);return m?m[1]:"";}',
    'function fallbackCopy(text){var ta=document.createElement("textarea");ta.value=text;ta.style.position="fixed";ta.style.opacity="0";document.body.appendChild(ta);ta.select();try{document.execCommand("copy");}catch(e){}ta.remove();}',
    'function cleanName(n){n=(n||"").replace(/^Unread(?=\\S)/,"").trim();n=n.replace(/\\s*-?\\s*Last active.*$/i,"").trim();n=n.replace(/\\s*-?\\.\\d+[mhd]$/i,"").trim();n=n.replace(/[-.]\\s*$/,"").trim();return n;}',
    'function isNotif(n){return /approved your post|reacted to your|commented on your/i.test(n);}',
    'function pickName(list){var clean=[];for(var i=0;i<list.length;i++){var c=cleanName(list[i]);if(c&&clean.indexOf(c)===-1)clean.push(c);}var good=clean.filter(function(n){return !isNotif(n);});var pool=good.length?good:clean;return pool.length?pool[0]:"";}',
    'function send(){',
    'var finalGroups=order.map(function(g){return {fbId:g.fbId,name:pickName(g.names)||g.fbId,url:g.url};});',
    'var payload={type:"fgp-groups-import",version:1,nonce:fbNonce(),groups:finalGroups};',
    'var text=JSON.stringify(payload),how="copied";',
    'if(fbNonce()&&window.opener&&!window.opener.closed){try{window.opener.postMessage(payload,APP_ORIGIN);how="sent to the app tab if it is still open";}catch(e){}}',
    'if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(text).catch(function(){fallbackCopy(text);});}else{fallbackCopy(text);}',
    'alert("Found "+finalGroups.length+" groups — "+how+". If nothing appears in Group Poster, paste the copied JSON there.");',
    '}',
    'function step(){collect();if(order.length===last){stable++;}else{stable=0;}last=order.length;rounds++;if(stable>=3||rounds>=40){send();return;}window.scrollBy(0,Math.floor(window.innerHeight*0.9));setTimeout(step,450);}',
    'step();',
    '})();'
  ].join('\n');

  function bookmarkletCode() {
    return 'javascript:' + encodeURIComponent(PAGE_SYNC_BOOKMARKLET_SOURCE.replace('__APP_ORIGIN__', window.location.origin));
  }

  if (pageOpenFbBtnEl) {
    pageOpenFbBtnEl.addEventListener('click', function () {
      var nonce = savePendingNonce();
      window.open('https://www.facebook.com/groups/joins/#fgp-sync=' + nonce, '_blank');
      setPageResult('Opened Your Groups — tap the sync bookmarklet there, then come back to this tab.');
    });
  }

  if (pageCopyBookmarkletBtnEl) {
    pageCopyBookmarkletBtnEl.addEventListener('click', function () {
      var code = bookmarkletCode();
      function okToast() { showToast('Bookmarklet code copied — create a bookmark and paste it as the bookmark URL (see steps).'); }
      function failToast() { showToast('Could not copy the bookmarklet code automatically — your browser blocked it. Manual adding still works.'); }
      function useFallback() { if (fallbackTextareaCopy(code)) okToast(); else failToast(); }
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        navigator.clipboard.writeText(code).then(okToast).catch(useFallback);
      } else {
        useFallback();
      }
    });
  }

  window.addEventListener('message', function (event) {
    var origin = event.origin || '';
    if (['https://www.facebook.com', 'https://m.facebook.com', 'https://web.facebook.com'].indexOf(origin) === -1) return;
    var data = event.data;
    if (!data || typeof data !== 'object' || data.type !== 'fgp-groups-import' || data.version !== 1 || !Array.isArray(data.groups)) return;
    var pending = loadPendingNonce();
    if (!pending || data.nonce !== pending.nonce) return;
    if (importPageGroups(data.groups)) clearPendingNonce();
  });

  var suppressPasteInputClear = false;

  if (pagePasteBoxEl) {
    pagePasteBoxEl.addEventListener('paste', function (ev) {
      var cd = ev.clipboardData;
      if (!cd) return;
      try { lastPastedHtml = cd.getData('text/html') || ''; } catch (e) { lastPastedHtml = ''; }
      try { lastPastedText = cd.getData('text/plain') || ''; } catch (e) { lastPastedText = ''; }
      // Never insert clipboard HTML into the live DOM: keep it only for DOMParser in parsePastedHtmlGroups.
      ev.preventDefault();
      var plain = lastPastedText || '';
      if (!plain) return;
      suppressPasteInputClear = true;
      var inserted = false;
      try { inserted = document.execCommand('insertText', false, plain); } catch (e) { inserted = false; }
      if (!inserted) {
        var sel = window.getSelection();
        if (sel && sel.rangeCount) {
          var range = sel.getRangeAt(0);
          range.deleteContents();
          var node = document.createTextNode(plain);
          range.insertNode(node);
          range.setStartAfter(node);
          range.collapse(true);
          sel.removeAllRanges();
          sel.addRange(range);
        } else {
          pagePasteBoxEl.appendChild(document.createTextNode(plain));
        }
      }
      suppressPasteInputClear = false;
    });
    pagePasteBoxEl.addEventListener('input', function (ev) {
      if (suppressPasteInputClear) return;
      if (ev.inputType && ev.inputType === 'insertFromPaste') return;
      lastPastedHtml = '';
      lastPastedText = '';
      if (!(pagePasteBoxEl.textContent || '').trim()) pagePasteBoxEl.innerHTML = '';
    });
  }

  function parsePastedHtmlGroups(html) {
    var out = [];
    var seen = Object.create(null);
    try {
      var doc = new DOMParser().parseFromString(html, 'text/html');
      var anchors = doc.querySelectorAll('a[href]');
      anchors.forEach(function (a) {
        var parsed = U.parseGroupRef(a.getAttribute('href') || '');
        if (!parsed) return;
        var fbId = parsed.fbId;
        if (U.isReservedGroupId(fbId) || seen[fbId]) return;
        seen[fbId] = true;
        var name = (a.textContent || '').trim().replace(/\s+/g, ' ');
        out.push({ fbId: fbId, name: name || fbId });
      });
    } catch (e) {
      return [];
    }
    return out;
  }

  if (pageImportBtnEl) {
    pageImportBtnEl.addEventListener('click', function () {
      var boxText = pagePasteBoxEl ? (pagePasteBoxEl.textContent || '') : '';
      var text = lastPastedText || boxText;
      if (/^\s*javascript:/i.test(text || '')) {
        setPageResult('That is the bookmarklet code itself — paste it as a bookmark URL (see steps above), then run the bookmarklet on Your Groups. Or paste the JSON it copies there.');
        return;
      }
      var imported = U.extractGroupsFromJson(text);
      if (!imported && lastPastedHtml) imported = parsePastedHtmlGroups(lastPastedHtml);
      if (!imported || !imported.length) imported = U.extractGroupsFromText(text);
      if (!imported || !imported.length) {
        setPageResult('No group links found in that paste. Run the bookmarklet on Your Groups, or paste the copied JSON/links here.');
        return;
      }
      importPageGroups(imported);
    });
  }

  renderPageSyncStatus();

  /* ---- Facebook welcome (first-visit login option) ---- */
  var fbWelcomeEl = document.getElementById('fb-welcome');
  var fbWelcomeConnectEl = document.getElementById('fb-welcome-connect');
  var fbWelcomeContinueEl = document.getElementById('fb-welcome-continue');
  var fbWelcomeOpenFbEl = document.getElementById('fb-welcome-open-facebook');

  function hideFbWelcome() {
    if (fbWelcomeEl) fbWelcomeEl.hidden = true;
  }

  function dismissFbWelcome() {
    state.fbWelcomeDismissed = true;
    saveState(null, 'Could not remember that choice on this device.');
    hideFbWelcome();
  }

  function renderFbWelcome() {
    var show = U.shouldShowFbWelcome(state, !!(fbSession && fbSession.accessToken));
    if (fbWelcomeEl) fbWelcomeEl.hidden = !show;
  }

  if (fbWelcomeConnectEl) {
    fbWelcomeConnectEl.addEventListener('click', function () {
      var savedAppId = (state.fbAppId || '').trim();
      if (!U.isValidFbAppId(savedAppId)) {
        switchTab('groups');
        var setupHelpEl = document.getElementById('fb-setup-help');
        if (setupHelpEl) setupHelpEl.open = true;
        if (fbAppIdEl) {
          fbAppIdEl.focus();
          fbAppIdEl.scrollIntoView({ block: 'center' });
        }
        return;
      }
      if (fbAppIdEl) fbAppIdEl.value = savedAppId;
      startFacebookConnect();
    });
  }

  if (fbWelcomeContinueEl) {
    fbWelcomeContinueEl.addEventListener('click', function () {
      state.fbWelcomeDismissed = true;
      var savedWelcome = saveState(null, 'Could not remember that choice on this device.');
      if (savedWelcome) hideFbWelcome();
    });
  }

  if (fbWelcomeOpenFbEl) {
    fbWelcomeOpenFbEl.addEventListener('click', function (ev) {
      var savedAppId = (state.fbAppId || '').trim();
      // No/invalid saved App ID: let the link open facebook.com to log in there.
      if (!U.isValidFbAppId(savedAppId)) return;
      // App ID saved: connect through Facebook's own login dialog instead.
      ev.preventDefault();
      if (fbAppIdEl) fbAppIdEl.value = savedAppId;
      startFacebookConnect();
    });
  }

  /* ---- Auto-poster bridge (desktop helper) ----
     When the helper serves this app (http://127.0.0.1:17654) we are on the
     same origin as the API, so the bridge URL resolves to '' and fetch()
     uses relative URLs - zero CORS and zero Local Network Access issues.
     Served from GitHub Pages (public https) Chrome blocks calls to 127.0.0.1
     regardless of headers, so we still fall back to the helper URL there and
     tell the user exactly what to open. */
  var AUTO_BRIDGE_URL =
    location.port === '17654'
      ? ''
      : 'http://127.0.0.1:17654';
  var AUTO_MEDIA_MAX = 26214400;
  var autoStatusEl = document.getElementById('auto-status');
  var btnAutoSendEl = document.getElementById('btn-auto-send');
  var btnAutoCancelEl = document.getElementById('btn-auto-cancel');
  var btnAutoExportEl = document.getElementById('btn-auto-export');
  var autoHealth = null;
  var autoResultsSynced = false;
  var autoRunActive = false;
  var autoActiveScheduleId = null;
  var autoEngineBusy = false;
  var autoDryRun = true;
  var autoPollTimer = null;
  var autoLastHealthAt = 0;

  function setAutoStatus(text) {
    if (autoStatusEl) autoStatusEl.textContent = text;
  }

  function autoFetch(path, opts) {
    var o = {};
    var src = opts || {};
    Object.keys(src).forEach(function (k) { o[k] = src[k]; });
    var ctrl = null;
    var timer = null;
    var timeoutMs = typeof src.timeoutMs === 'number' ? src.timeoutMs : 2500;
    delete o.timeoutMs;
    if (typeof AbortController !== 'undefined') {
      ctrl = new AbortController();
      o.signal = ctrl.signal;
      timer = setTimeout(function () { try { ctrl.abort(); } catch (e) { /* ignore */ } }, timeoutMs);
    }
    return fetch(AUTO_BRIDGE_URL + path, o).then(function (r) {
      if (timer) clearTimeout(timer);
      return r;
    }, function (e) {
      if (timer) clearTimeout(timer);
      throw e;
    });
  }

  function updateAutoButtons() {
    if (btnAutoSendEl) {
      var cooling = !!(autoHealth && autoHealth.config && !autoHealth.config.dryRun && autoHealth.cooldownRemainingSec > 0);
      btnAutoSendEl.disabled = !autoHealth || !autoResultsSynced || autoRunActive || cooling;
    }
    if (btnAutoCancelEl) btnAutoCancelEl.hidden = !autoRunActive;
  }

  function autoEverySec() {
    var cfg = (autoHealth && autoHealth.config) || {};
    if (cfg.intervalSec != null) return cfg.intervalSec;
    if (cfg.delayMinSec != null) return cfg.delayMinSec;
    return 30;
  }

  function autoCapSuffix() {
    var cfg = (autoHealth && autoHealth.config) || {};
    return cfg.maxGroupsPerRun && cfg.maxGroupsPerRun < 100000 ? ', max ' + cfg.maxGroupsPerRun + ' per run' : '';
  }

  function renderAutoStatus() {
    if (autoRunActive) return;
    if (!autoHealth) {
      setAutoStatus('Auto-poster not running — start the helper on this Mac, then open http://127.0.0.1:17654 (see README).');
    } else if (!autoHealth.config.dryRun && autoHealth.cooldownRemainingSec > 0) {
      setAutoStatus('Auto-poster ready — next live run in ' + autoHealth.cooldownRemainingSec + 's.');
    } else if (autoHealth.config.dryRun) {
      setAutoStatus('Auto-poster ready (test run — nothing will be posted). Posts to every ticked group, one every ' + autoEverySec() + 's' + autoCapSuffix() + '.');
    } else {
      setAutoStatus('Auto-poster ready — posts to every ticked group, one every ' + autoEverySec() + 's' + autoCapSuffix() + '.');
    }
    updateAutoButtons();
  }

  function applyAutoResultsToState(results) {
    if (!Array.isArray(results) || !results.length) return { posted: 0, pending: 0, changed: false };
    var out = U.applyAutoResults(state, results);
    if (out.changed) {
      state.records = out.records;
      saveState();
      renderQueue();
    }
    return out;
  }

  function fetchAutoResults() {
    return autoFetch('/results').then(function (r) {
      return r.ok ? r.json() : null;
    }).then(function (body) {
      if (body && Array.isArray(body.results)) {
        applyAutoResultsToState(body.results);
        autoResultsSynced = true;
        updateAutoButtons();
        return true;
      }
      autoResultsSynced = false;
      updateAutoButtons();
      return false;
    }).catch(function () {
      autoResultsSynced = false;
      updateAutoButtons();
      return false; /* helper unreachable: manual flow unaffected */
    });
  }

  function refreshAutoBridge(force) {
    var panel = document.getElementById('panel-queue');
    // In simple mode the queue panel is visually stacked even while its
    // `hidden` property is set — only skip the refresh off simple screen.
    if (!force && panel && panel.hidden && !document.body.classList.contains('simple-ui')) return Promise.resolve();
    var now = Date.now();
    if (!force && now - autoLastHealthAt < 5000) {
      if (autoRunActive && !autoPollTimer) startAutoPoll();
      return Promise.resolve();
    }
    autoLastHealthAt = now;
    return autoFetch('/health').then(function (r) {
      if (!r.ok) throw new Error('health ' + r.status);
      return r.json();
    }).then(function (h) {
      autoHealth = h;
      autoDryRun = !!(h.config && h.config.dryRun);
      // Adopt a run the helper says is active (e.g. tab reopened mid-run):
      // sync the local flag so Cancel shows and polling resumes.
      if (h.runActive) autoRunActive = true;
      else if (autoRunActive && !autoPollTimer && !autoEngineBusy) autoRunActive = false;
      updateAutoButtons();
      renderAutoStatus();
      if (autoRunActive && !autoPollTimer) startAutoPoll();
      return fetchAutoResults();
    }).catch(function () {
      autoHealth = null;
      autoResultsSynced = false;
      autoLastHealthAt = 0; // a failed fetch must not throttle the next retry
      renderAutoStatus();
    });
  }

  function blobToBase64(blob) {
    return new Promise(function (resolveB64, rejectB64) {
      var reader = new FileReader();
      reader.onload = function () { resolveB64(String(reader.result).split(',')[1] || ''); };
      reader.onerror = function () { rejectB64(new Error('media read failed')); };
      reader.readAsDataURL(blob);
    });
  }

  function autoNoRoundGuidance() {
    if (!U.composePostText(state.postText, state.postLink)) {
      showToast('Add a post text or a photo/video link in Compose first.');
      switchTab('compose');
      if (postTextEl) postTextEl.focus();
    } else {
      showToast('No ticked, unmarked groups to send — tick groups in the list above.');
    }
  }

  function sendAutoRound() {
    // Reconcile helper results BEFORE building/sending a round: a group the
    // helper already posted (or left uncertain) must never be re-sent.
    return fetchAutoResults().then(function (synced) {
      if (!synced) {
        updateAutoButtons();
        setAutoStatus('Auto-poster not running — start the helper on this Mac, then open http://127.0.0.1:17654 (see README).');
        return false;
      }
      return doSendAutoRound();
    });
  }

  function doSendAutoRound() {
    if (autoEngineBusy) {
      setAutoStatus('Auto-poster: a scheduled post is sending — wait for it to finish.');
      showToast('A scheduled post is sending right now.');
      return Promise.resolve(false);
    }
    var round = U.buildAutoRound(state);
    if (!round) {
      autoNoRoundGuidance();
      return Promise.resolve(false);
    }
    var big = state.media.filter(function (m) { return m.size > AUTO_MEDIA_MAX; });
    if (big.length) {
      var msg = 'A selected photo/video is over 25 MB — use folder mode: tap Export round file, then run the helper with --media-dir (see README).';
      setAutoStatus(msg);
      showToast(msg);
      return Promise.resolve(false);
    }
    return postAutoRound(round, null);
  }

  function postAutoRound(round, opts) {
    var scheduleId = (opts && opts.scheduleId) || null;
    autoEngineBusy = true;
    if (btnAutoSendEl) btnAutoSendEl.disabled = true;
    setAutoStatus('Auto-poster: sending round…');
    var mediaPayload = [];
    var chain = Promise.resolve();
    round.media.forEach(function (m) {
      chain = chain.then(function () {
        return mediaGet(m.uid).then(function (blob) {
          if (!blob) throw new Error('Saved media missing on this device: ' + m.name);
          return blobToBase64(blob).then(function (b64) {
            mediaPayload.push({ uid: m.uid, name: m.name, kind: m.kind, mime: m.mime, size: m.size, base64: b64 });
          });
        });
      });
    });
    return chain.then(function () {
      var payload = { version: 1, text: round.text, link: round.link, composed: round.composed, groups: round.groups, media: mediaPayload };
      return autoFetch('/round', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), timeoutMs: 30000 });
    }).then(function (r) {
      if (r.status === 202) {
        autoRunActive = true;
        autoActiveScheduleId = scheduleId;
        updateAutoButtons();
        setAutoStatus('Auto-poster: run started…');
        startAutoPoll();
        return true;
      }
      updateAutoButtons();
      if (r.status === 409) {
        return r.json().catch(function () { return {}; }).then(function (body) {
          autoEngineBusy = false;
          if (body && body.error === 'cooldown') setAutoStatus('Auto-poster cooling down — next live run in ' + (body.retryAfterSec || '') + 's.');
          else setAutoStatus('Auto-poster: a run is already in progress.');
          refreshAutoBridge(true);
          return false;
        });
      }
      if (r.status === 422) {
        return r.json().catch(function () { return {}; }).then(function (body) {
          var reasons = body.reasons || [];
          if (reasons.indexOf('media-too-large') !== -1) {
            setAutoStatus('A selected photo/video is over 25 MB — use folder mode: tap Export round file, then run the helper with --media-dir (see README).');
          } else {
            setAutoStatus('Auto-poster rejected the round: ' + (reasons.join(', ') || 'invalid round'));
          }
          autoEngineBusy = false;
          return false;
        });
      }
      autoEngineBusy = false;
      setAutoStatus('Auto-poster could not start the run (HTTP ' + r.status + ').');
      return false;
    }).catch(function (e) {
      autoEngineBusy = false;
      updateAutoButtons();
      setAutoStatus('Auto-poster not running — start the helper on this Mac, then open http://127.0.0.1:17654 (see README).');
      return false;
    });
  }

  function startAutoPoll() {
    stopAutoPoll();
    autoPollTimer = setInterval(pollAutoOnce, 2000);
  }

  function stopAutoPoll() {
    if (autoPollTimer) {
      clearInterval(autoPollTimer);
      autoPollTimer = null;
    }
  }

  function pollAutoOnce() {
    return autoFetch('/status').then(function (r) {
      return r.ok ? r.json() : null;
    }).then(function (st) {
      if (!st) return;
      if (st.state === 'running') {
        var n = Math.min(st.total || 0, (st.currentIndex || 0) + 1);
        setAutoStatus('Auto-poster: working on group ' + n + ' of ' + (st.total || 0) + '…');
        return fetchAutoResults();
      }
      stopAutoPoll();
      autoRunActive = false;
      return autoFetch('/results').then(function (r) {
        return r.ok ? r.json() : null;
      }).then(function (body) {
        var results = (body && body.results) || [];
        applyAutoResultsToState(results);
        var p = results.filter(function (x) { return x.outcome === 'posted'; }).length;
        var q = results.filter(function (x) { return x.outcome === 'pending' || x.outcome === 'uncertain'; }).length;
        var failedRows = results.filter(function (x) { return x.outcome === 'failed'; });
        var f = failedRows.length;
        var counts = 'Auto-posted ' + p + ' · needs check ' + q + ' · failed ' + f;
        if (failedRows.length) counts += ' (' + failedRows.map(function (x) { return x.fbId + ' (' + (x.reason || 'failed') + ')'; }).join(', ') + ')';
        var heading;
        if (st.state === 'aborted') heading = 'Auto-poster stopped (' + (st.message || 'checkpoint') + '). ';
        else if (st.state === 'cancelled') heading = 'Auto-poster cancelled. ';
        else if (st.state === 'error') heading = 'Auto-poster error: ' + (st.message || 'unknown') + '. ';
        else heading = autoDryRun ? 'Test run finished — nothing was posted. ' : 'Auto-post finished. ';
        setAutoStatus(heading + counts);
        showToast(heading + counts);
        var schId = autoActiveScheduleId;
        autoActiveScheduleId = null;
        autoEngineBusy = false;
        if (schId && typeof settleScheduleRun === 'function') settleScheduleRun(schId, st, results);
        var refreshed = refreshAutoBridge(true);
        if (schId && typeof checkSchedules === 'function') checkSchedules();
        return refreshed;
      });
    }).catch(function () { /* keep polling; next tick retries */ });
  }

  function exportAutoRound() {
    var round = U.buildAutoRound(state);
    if (!round) {
      autoNoRoundGuidance();
      return;
    }
    var blob = new Blob([JSON.stringify(round, null, 2)], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'round.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
    showToast('Round file exported — run the helper with --round round.json --media-dir <folder>.');
  }

  if (btnAutoSendEl) btnAutoSendEl.addEventListener('click', function () { sendAutoRound(); });

  var btnSimplePostEl = document.getElementById('btn-simple-post');
  if (btnSimplePostEl) btnSimplePostEl.addEventListener('click', function () {
    var atEl = document.querySelector('input[name="simple-when"][value="at"]');
    if (atEl && atEl.checked) saveScheduleFromCompose();
    else sendAutoRound();
  });

  var btnSimpleSyncEl = document.getElementById('btn-simple-sync');
  if (btnSimpleSyncEl) btnSimpleSyncEl.addEventListener('click', function () {
    var on = document.body.classList.toggle('show-sync');
    btnSimpleSyncEl.textContent = on ? 'Hide sync' : 'Sync groups';
    // Returning goes through switchTab so render/refresh/poll resume.
    if (!on && typeof switchTab === 'function') switchTab('queue');
  });
  if (btnAutoCancelEl) btnAutoCancelEl.addEventListener('click', function () {
    autoFetch('/cancel', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(function () {});
    setAutoStatus('Auto-poster: stopping after the current group…');
  });
  if (btnAutoExportEl) btnAutoExportEl.addEventListener('click', exportAutoRound);

  // --- Scheduled posts (app-owned; firing engine below in Task 4 wires
  // checkSchedules — declared there, hoisted for Post-now taps here) ---
  var scheduleWhenEl = document.getElementById('schedule-when');
  var btnScheduleSaveEl = document.getElementById('btn-schedule-save');
  var scheduleListEl = document.getElementById('schedule-list');
  var scheduleEmptyEl = document.getElementById('schedule-empty');
  var scheduleStatusEl = document.getElementById('schedule-status');
  var editingScheduleId = null;

  function setScheduleStatus(text) {
    if (scheduleStatusEl) scheduleStatusEl.textContent = text || '';
  }

  function pad2(n) { return String(n).padStart(2, '0'); }

  function toLocalInputValue(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + 'T' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  function fromLocalInputValue(v) {
    if (!v) return null;
    var t = Date.parse(v);
    return isNaN(t) ? null : new Date(t).toISOString();
  }

  function scheduleStatusLabel(sch) {
    if (sch.status === 'firing') return 'Posting…';
    if (sch.status === 'overdue') return 'Overdue — its time passed while this tab was closed. Post now or pick a new time.';
    if (sch.status === 'done') return 'Done' + (sch.finishedAt ? ' · ' + new Date(sch.finishedAt).toLocaleString() : '');
    if (sch.status === 'failed') return 'Failed — ' + (sch.failReason || 'unknown reason');
    if (sch.helperOwned) return 'Scheduled — helper will post (this tab can close)';
    return 'Scheduled';
  }

  function renderSchedules() {
    if (!scheduleListEl) return;
    var schedules = Array.isArray(state.schedules) ? state.schedules : [];
    scheduleListEl.innerHTML = '';
    if (scheduleEmptyEl) scheduleEmptyEl.hidden = schedules.length > 0;
    schedules.forEach(function (sch) {
      var row = document.createElement('li');
      row.className = 'schedule-row';
      row.setAttribute('data-sch-row', sch.id);

      if (editingScheduleId === sch.id) {
        var input = document.createElement('input');
        input.type = 'datetime-local';
        input.className = 'sch-edit-input';
        input.value = toLocalInputValue(sch.scheduledAt);
        input.setAttribute('aria-label', 'New publish time');
        row.appendChild(input);
      } else {
        var timeEl = document.createElement('div');
        timeEl.className = 'sch-time';
        timeEl.textContent = new Date(sch.scheduledAt).toLocaleString();
        row.appendChild(timeEl);
      }

      var meta = document.createElement('div');
      meta.className = 'sch-meta';
      var preview = String((sch.round && sch.round.composed) || '').split('\n')[0].slice(0, 60);
      var mediaNote = (sch.round && sch.round.media && sch.round.media.length)
        ? ' · ' + sch.round.media.map(function (m) { return m.name; }).join(', ')
        : '';
      meta.textContent = (sch.round ? sch.round.groups.length : 0) + ' groups · ' + preview + mediaNote;
      row.appendChild(meta);

      var statusEl = document.createElement('div');
      statusEl.className = 'sch-status';
      statusEl.textContent = scheduleStatusLabel(sch);
      row.appendChild(statusEl);

      var actions = document.createElement('div');
      actions.className = 'sch-actions';
      function addBtn(action, label) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn btn-secondary';
        b.setAttribute('data-sch-action', action);
        b.setAttribute('data-sch-id', sch.id);
        b.textContent = label;
        actions.appendChild(b);
      }
      if (editingScheduleId === sch.id) {
        addBtn('save-edit', 'Save time');
        addBtn('cancel-edit', 'Cancel edit');
      } else if (sch.status === 'scheduled' || sch.status === 'overdue') {
        addBtn('post-now', 'Post now');
        addBtn('edit', 'Edit time');
        addBtn('cancel', 'Cancel');
      } else if (sch.status === 'failed') {
        addBtn('post-now', 'Post now');
        addBtn('delete', 'Delete');
      } else if (sch.status === 'done') {
        addBtn('delete', 'Delete');
      }
      row.appendChild(actions);
      scheduleListEl.appendChild(row);
    });
  }

  function findSchedule(id) {
    return (state.schedules || []).filter(function (s) { return s.id === id; })[0] || null;
  }

  function saveSchedules() {
    // normalizeSchedules maps 'firing' -> 'scheduled' (previous-session
    // semantics); preserve a live in-memory firing row across the normalize.
    var firingIds = {};
    (state.schedules || []).forEach(function (s) { if (s.status === 'firing') firingIds[s.id] = true; });
    state.schedules = U.normalizeSchedules(state.schedules || []);
    state.schedules.forEach(function (s) { if (firingIds[s.id]) s.status = 'firing'; });
    saveState();
    renderSchedules();
  }

  function saveScheduleFromCompose() {
    var round = U.buildAutoRound(state);
    if (!round) { autoNoRoundGuidance(); return; }
    var big = state.media.filter(function (m) { return m.size > AUTO_MEDIA_MAX; });
    if (big.length) {
      var msg = 'A selected photo/video is over 25 MB — use folder mode: tap Export round file, then run the helper with --media-dir (see README).';
      setScheduleStatus(msg);
      showToast(msg);
      return;
    }
    var whenIso = fromLocalInputValue(scheduleWhenEl ? scheduleWhenEl.value : '');
    if (!whenIso || Date.parse(whenIso) <= Date.now() - 60000) {
      showToast('Pick a future publish time for this schedule.');
      if (scheduleWhenEl) scheduleWhenEl.focus();
      return;
    }
    if ((state.schedules || []).length >= 50) {
      showToast('Maximum 50 saved schedules — delete one first.');
      return;
    }
    var sch = {
      id: 'sch-' + U.createUid(),
      createdAt: new Date().toISOString(),
      scheduledAt: whenIso,
      status: 'scheduled',
      helperOwned: false,
      failReason: null,
      finishedAt: null,
      nextChunkAt: null,
      completedFbIds: [],
      round: { text: round.text, link: round.link, composed: round.composed, groups: round.groups, media: round.media }
    };
    state.schedules = (state.schedules || []).concat([sch]);
    saveSchedules();
    setScheduleStatus('Saved — registering with the helper for ' + new Date(whenIso).toLocaleString() + '…');
    registerHelperSchedule(sch);
  }

  // Preferred owner is the desktop helper: it persists the schedule (with
  // media bytes) and fires on time even if this tab is closed. If the
  // helper is unreachable the row stays tab-owned and fires only while
  // this tab is open — said out loud, never silently.
  function registerHelperSchedule(sch) {
    var media = (sch.round && sch.round.media) || [];
    var payloadMedia = [];
    var chain = Promise.resolve();
    media.forEach(function (m) {
      chain = chain.then(function () {
        return mediaGet(m.uid).then(function (blob) {
          if (!blob) throw new Error('Saved media missing on this device: ' + m.name);
          return blobToBase64(blob).then(function (b64) {
            payloadMedia.push({ uid: m.uid, name: m.name, kind: m.kind, mime: m.mime, size: m.size, base64: b64 });
          });
        });
      });
    });
    return chain.then(function () {
      return autoFetch('/schedule', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        timeoutMs: 30000,
        body: JSON.stringify({
          id: sch.id,
          scheduledAt: sch.scheduledAt,
          round: {
            version: 1, text: sch.round.text, link: sch.round.link, composed: sch.round.composed,
            groups: sch.round.groups, media: payloadMedia
          }
        })
      });
    }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      var row = findSchedule(sch.id) || sch;
      row.helperOwned = true;
      saveSchedules();
      setScheduleStatus('Saved — the helper will post ' + new Date(sch.scheduledAt).toLocaleString() + ' to ' + sch.round.groups.length + ' groups, even if this tab is closed.');
      showToast('Schedule saved — helper will post it on time.');
      return true;
    }).catch(function () {
      var row = findSchedule(sch.id) || sch;
      row.helperOwned = false;
      saveSchedules();
      setScheduleStatus('Saved in this tab only — the helper is not running, so this fires only while this tab stays open. Start the helper (it auto-starts on this Mac) to make it permanent.');
      showToast('Schedule saved in this tab only — helper not running.');
      return false;
    });
  }

  function deregisterHelperSchedule(sch) {
    if (!sch || !sch.helperOwned) return Promise.resolve(false);
    return autoFetch('/schedule/' + encodeURIComponent(sch.id), { method: 'DELETE' })
      .then(function (r) { return r.ok; })
      .catch(function () { return false; });
  }

  var helperSyncBusy = false;
  function syncHelperSchedules() {
    if (helperSyncBusy) return Promise.resolve(false);
    helperSyncBusy = true;
    return autoFetch('/schedules').then(function (r) {
      return r.ok ? r.json() : null;
    }).then(function (body) {
      var list = (body && body.schedules) || [];
      var changed = false;
      list.forEach(function (hs) {
        var sch = findSchedule(hs.id);
        if (!sch || !sch.helperOwned) return;
        if (hs.status === 'done' && sch.status !== 'done') {
          sch.status = 'done';
          sch.finishedAt = hs.finishedAt || new Date().toISOString();
          sch.failReason = null;
          changed = true;
        } else if (hs.status === 'failed' && sch.status !== 'failed') {
          sch.status = 'failed';
          sch.finishedAt = hs.finishedAt || sch.finishedAt;
          sch.failReason = hs.failReason || 'helper run failed';
          changed = true;
        } else if (hs.status === 'firing' && sch.status === 'scheduled') {
          sch.status = 'firing';
          changed = true;
        }
      });
      if (changed) {
        saveState();
        renderSchedules();
        fetchAutoResults();
      }
      return changed;
    }).catch(function () {
      return false;
    }).then(function (v) {
      helperSyncBusy = false;
      return v;
    });
  }

  if (btnScheduleSaveEl) btnScheduleSaveEl.addEventListener('click', saveScheduleFromCompose);

  if (scheduleListEl) scheduleListEl.addEventListener('click', function (ev) {
    var btn = ev.target && ev.target.closest ? ev.target.closest('[data-sch-action]') : null;
    if (!btn) return;
    var action = btn.getAttribute('data-sch-action');
    var id = btn.getAttribute('data-sch-id');
    var sch = findSchedule(id);
    if (!sch) return;
    if (action === 'post-now') {
      if (sch.helperOwned) { sch.helperOwned = false; deregisterHelperSchedule(sch); }
      sch.scheduledAt = new Date().toISOString();
      sch.status = 'scheduled';
      sch.failReason = null;
      saveState();
      renderSchedules();
      if (typeof checkSchedules === 'function') checkSchedules();
    } else if (action === 'edit') {
      editingScheduleId = id;
      renderSchedules();
      var inp = scheduleListEl.querySelector('.sch-edit-input');
      if (inp) inp.focus();
    } else if (action === 'cancel-edit') {
      editingScheduleId = null;
      renderSchedules();
    } else if (action === 'save-edit') {
      var row = btn.closest('[data-sch-row]') || scheduleListEl;
      var editInput = row.querySelector('.sch-edit-input');
      var iso = fromLocalInputValue(editInput ? editInput.value : '');
      if (!iso) { showToast('Pick a valid publish time.'); return; }
      if (Date.parse(iso) <= Date.now() - 60000) { showToast('Pick a future publish time.'); return; }
      sch.scheduledAt = iso;
      sch.status = 'scheduled';
      sch.failReason = null;
      sch.nextChunkAt = null;
      editingScheduleId = null;
      saveState();
      renderSchedules();
      if (sch.helperOwned) registerHelperSchedule(sch);
    } else if (action === 'cancel' || action === 'delete') {
      deregisterHelperSchedule(sch);
      state.schedules = (state.schedules || []).filter(function (s) { return s.id !== id; });
      if (editingScheduleId === id) editingScheduleId = null;
      saveState();
      renderSchedules();
      showToast('Schedule removed.');
    }
  });

  // --- Scheduled firing engine ---
  // Heartbeat: written every tick while the tab is open. Classification
  // (ruling 1) reads the PREVIOUS heartbeat before overwriting it, so a
  // tab closed/asleep through a due time yields Overdue, never a late post.
  var HEARTBEAT_KEY = 'fgp-schedule-heartbeat';

  function readHeartbeat() {
    try {
      var v = parseInt(window.localStorage.getItem(HEARTBEAT_KEY) || '', 10);
      return isFinite(v) ? v : null;
    } catch (e) { return null; }
  }

  function writeHeartbeat() {
    try { window.localStorage.setItem(HEARTBEAT_KEY, String(Date.now())); } catch (e) { /* storage blocked: classification falls back to overdue */ }
  }

  function settleScheduleRun(schId, st, results) {
    var sch = findSchedule(schId);
    if (!sch) return;
    // Dry-run outcomes create no queue records; track their fbIds on the
    // schedule itself so chunk continuation and the done check see progress.
    var dryRows = (results || []).filter(function (x) { return x.outcome === 'dry-run'; });
    if (dryRows.length) {
      var doneSet = {};
      (sch.completedFbIds || []).forEach(function (f) { doneSet[f] = true; });
      dryRows.forEach(function (x) { doneSet[x.fbId] = true; });
      sch.completedFbIds = Object.keys(doneSet);
    }
    var remaining = U.scheduleRemainingGroups(sch, state.records);
    var skippedCap = (results || []).some(function (x) { return x.outcome === 'skipped-cap'; });
    if (st.state === 'done' && remaining.length === 0) {
      sch.status = 'done';
      sch.finishedAt = new Date().toISOString();
      sch.nextChunkAt = null;
    } else if (st.state === 'done' && skippedCap) {
      sch.status = 'firing';
      var live = !!(autoHealth && autoHealth.config && !autoHealth.config.dryRun);
      var cd = live ? (autoHealth.config.cooldownSec || 0) : 0;
      sch.nextChunkAt = new Date(Date.now() + cd * 1000).toISOString();
      setScheduleStatus('Schedule chunk done — next chunk ' + (cd > 0 ? 'in ' + cd + 's' : 'next') + ' (' + remaining.length + ' groups left).');
    } else if (st.state === 'done') {
      sch.status = 'failed';
      sch.failReason = 'some groups failed: ' + remaining.map(function (g) { return g.fbId; }).join(', ');
      sch.nextChunkAt = null;
    } else {
      sch.status = 'failed';
      sch.failReason = (st.state || 'error') + (st.message ? ': ' + st.message : '');
      sch.nextChunkAt = null;
    }
    saveState();
    renderSchedules();
  }

  function fireSchedule(sch) {
    if (sch.helperOwned) return Promise.resolve(false);
    if (autoRunActive || autoEngineBusy) return Promise.resolve(false);
    autoEngineBusy = true;
    var remaining = U.scheduleRemainingGroups(sch, state.records);
    if (!remaining.length) {
      autoEngineBusy = false;
      sch.status = 'done';
      sch.finishedAt = new Date().toISOString();
      sch.nextChunkAt = null;
      saveState();
      renderSchedules();
      return Promise.resolve(true);
    }
    var media = (sch.round && sch.round.media) || [];
    var chain = Promise.resolve(null);
    media.forEach(function (m) {
      chain = chain.then(function (fail) {
        if (fail) return fail;
        return mediaGet(m.uid).then(function (blob) {
          if (!blob) return m.name;
          if (typeof m.size === 'number' && m.size > AUTO_MEDIA_MAX) return m.name;
          return null;
        });
      });
    });
    return chain.then(function (fail) {
      if (fail) {
        autoEngineBusy = false;
        sch.status = 'failed';
        sch.failReason = 'media: ' + fail;
        sch.nextChunkAt = null;
        saveState();
        renderSchedules();
        setScheduleStatus('Schedule failed — media missing or over 25 MB: ' + fail + '. No groups were posted.');
        return false;
      }
      return fetchAutoResults().then(function (synced) {
        if (!synced) {
          autoEngineBusy = false;
          setScheduleStatus('Auto-poster not running — schedule waits for the helper (keep the helper terminal running).');
          updateAutoButtons();
          return false;
        }
        // Health first (dry-run/cooldown truth), then RECOMPUTE remaining:
        // the results fetch just applied may have recorded groups
        // (e.g. an interrupted group's uncertain) that must not be re-sent.
        return refreshAutoBridge(true).then(function () {
          if (!autoHealth) {
            autoEngineBusy = false;
            sch.status = 'scheduled';
            saveState();
            renderSchedules();
            setScheduleStatus('Auto-poster not running — schedule waits for the helper (keep the helper terminal running).');
            return false;
          }
          var remainingNow = U.scheduleRemainingGroups(sch, state.records);
          if (!remainingNow.length) {
            autoEngineBusy = false;
            sch.status = 'done';
            sch.finishedAt = new Date().toISOString();
            sch.nextChunkAt = null;
            saveState();
            renderSchedules();
            return true;
          }
          sch.status = 'firing';
          sch.failReason = null;
          saveState();
          renderSchedules();
          var roundLike = {
            text: sch.round.text, link: sch.round.link, composed: sch.round.composed,
            groups: remainingNow, media: media
          };
          return postAutoRound(roundLike, { scheduleId: sch.id }).then(function (started) {
            if (!started) {
              autoEngineBusy = false;
              sch.status = 'scheduled';
              saveState();
              renderSchedules();
            }
            return started;
          });
        });
      });
    });
  }

  function checkSchedules() {
    syncHelperSchedules();
    var prevHeartbeat = readHeartbeat();
    var classified = U.applyHeartbeatRule(state.schedules || [], prevHeartbeat, Date.now());
    if (classified.changed) {
      state.schedules = classified.schedules;
      saveState();
      renderSchedules();
    }
    writeHeartbeat();
    if (autoRunActive || autoEngineBusy) return;
    var now = Date.now();
    var due = (state.schedules || []).filter(function (s) {
      if (s.helperOwned) return false;
      if (s.status === 'scheduled') return Date.parse(s.scheduledAt) <= now;
      if (s.status === 'firing') return s.nextChunkAt && Date.parse(s.nextChunkAt) <= now;
      return false;
    }).sort(function (a, b) { return Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt); })[0];
    if (due) fireSchedule(due);
  }

  setInterval(checkSchedules, 15000);
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) checkSchedules();
  });

  renderFbWelcome();

  renderQueue();
  if (typeof checkSchedules === 'function') checkSchedules();
})();
