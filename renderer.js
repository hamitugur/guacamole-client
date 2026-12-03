window.addEventListener('DOMContentLoaded', async () => {
  let token = '';
  let menu_array = [];
  let tree_listener_active = false;
  // The saved password stays in the main process (encrypted); the page only
  // learns whether there is one. An empty password field means "use it".
  const loginInfo = await window.electronAPI.getLoginInfo();
  let GUACAMOLE_URL = loginInfo.url || 'http://localhost:8080/guacamole';
  let GUACAMOLE_TYPE = loginInfo.type || 'mysql';

  document.getElementById('url').value = GUACAMOLE_URL;
  document.getElementById('username').value = loginInfo.username || 'guacadmin';
  document.getElementById('password').value = '';
  document.getElementById('type').value = GUACAMOLE_TYPE;
  document.getElementById('save').checked = !!loginInfo.save;
  if (!loginInfo.canStorePassword) {
    document.getElementById('passwordNote').textContent = 'Parola şifreli saklanamıyor; yalnızca adres ve kullanıcı adı kaydedilir.';
  }
  showSavedPassword(loginInfo.hasPassword);

  // Warning only (no blocking): over plain http the password crosses the
  // network unencrypted, unless the server is this machine.
  function updateUrlNote() {
    let note = '';
    try {
      const u = new URL(document.getElementById('url').value.trim());
      const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
      if (u.protocol === 'http:' && !local) {
        note = 'Uyarı: bu adres şifresiz (http). Parolan ve oturum verilerin ağda açık metin gider; mümkünse https kullan.';
      }
    } catch (e) { /* incomplete URL while typing */ }
    document.getElementById('urlNote').textContent = note;
  }
  document.getElementById('url').addEventListener('input', updateUrlNote);
  updateUrlNote();

  function showSavedPassword(has) {
    document.getElementById('password').placeholder = has ? 'Kayıtlı parola kullanılacak (••••••)' : 'Password';
    document.getElementById('clearPasswordButton').style.display = has ? '' : 'none';
  }

  document.getElementById('clearPasswordButton').addEventListener('click', async () => {
    const r = await window.electronAPI.clearSavedPassword();
    showSavedPassword(r.hasPassword);
  });

  document.getElementById('login-container').style.display = 'grid';
  document.getElementById('main-container').style.display = 'none';

  document.getElementById('loading').style.display = 'none';

  function setScrollableHeight() {
    const scrollableDiv = document.getElementById('tree');
    const searchDiv = document.getElementById('search_bar');

    const windowHeight = window.innerHeight;
    const searchHeight = searchDiv.offsetHeight;
    const scrollableHeight = windowHeight - searchHeight - 15;

    // Set the height of the scrollable div
    scrollableDiv.style.height = `${scrollableHeight}px`;
  }

  // Set height on page load and window resize
  window.addEventListener('load', setScrollableHeight);
  window.addEventListener('resize', setScrollableHeight);


  document.getElementById('refreshButton').addEventListener("click", async () => {
    await createMenu(() => window.electronAPI.guacamoleRelogin());
  });

  document.getElementById('collapseButton').addEventListener("click", async (e) => {
    if (e.target.className === "glyphicon glyphicon-eye-open") {
      document.getElementById('eye').className = "glyphicon glyphicon-eye-close";
      $('#tree').jstree(true).open_all();
    } else {
      $('#tree').jstree(true).close_all();
      document.getElementById('eye').className = "glyphicon glyphicon-eye-open";

    }
  });

  // Broadcast (write to several panes) is implemented in the main process
  // (before-input-event + sendInputEvent); the renderer only owns the
  // selection and reports it, see "broadcast" below.
  document.getElementById('writeButton').addEventListener("click", () => toggleBroadcast());
  document.getElementById('broadcastSelectAll').addEventListener("click", () => {
    selectAllBroadcast();
  });
  document.getElementById('broadcastClear').addEventListener("click", () => {
    clearBroadcastSelection();
  });

  document.getElementById('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();

    const passwordInput = document.getElementById('password');
    const credentials = {
      url: document.getElementById('url').value,
      username: document.getElementById('username').value,
      password: passwordInput.value,
      type: document.getElementById('type').value,
      save: document.getElementById('save').checked,
    };
    passwordInput.value = '';
    await createMenu(async () => {
      const r = await window.electronAPI.guacamoleLogin(credentials);
      showSavedPassword(r.hasPassword);
      return r;
    });
  });

  async function createMenuArray(obj, parent_name) {
    const prefix_group = 'conn_group_';
    const prefix = 'conn_';
    obj.forEach((group) => {
      if (group.hasOwnProperty('childConnectionGroups')) {
        menu_array.push({
          'id': prefix_group + group.identifier,
          'identifier': group.identifier,
          'parent': parent_name,
          'text': group.name,
          'a_attr': {'title': group.name}
        });
        createMenuArray(group.childConnectionGroups, prefix_group + group.identifier);
      } else {
        menu_array.push({
          'id': prefix_group + group.identifier,
          'identifier': group.identifier,
          'parent': parent_name,
          'text': group.name,
          'a_attr': {'title': group.name}
        });
        group.childConnections.forEach((conn) => {
          menu_array.push({
            'id': prefix + conn.identifier,
            'parent': prefix_group + group.identifier,
            'identifier': conn.identifier,
            'protocol': typeof conn.protocol === 'string' ? conn.protocol : undefined,
            'text': conn.name,
            'a_attr': {'title': conn.name},
            "type": "file"
          });
        });

      }
    });
  }

  // doLogin: () => Promise<{token, baseUrl}> (first login or relogin).
  async function createMenu(doLogin) {
    try {
      showLoading(true);
      const result = await doLogin();
      token = result.token;
      GUACAMOLE_URL = result.baseUrl;
      GUACAMOLE_TYPE = result.type;

      await window.electronAPI.sendAEvent();

      let menu = await window.electronAPI.getConnectionGroups();
      menu_array = [];
      await createMenuArray(menu[4], '#');

      document.getElementById('login-container').style.display = 'none';
      document.getElementById('main-container').style.display = 'grid';

      $('#tree').jstree({
        'core': {
          'data': menu_array,
          // Connection names come from the server: render them as text, never HTML.
          'force_text': true,
          // No blob: worker (the page CSP has no worker-src).
          'worker': false
        },
        "types": {
          "default": {"valid_children": ["default", "file"]},
          "file": {"icon": "glyphicon glyphicon-log-in", "valid_children": []}
        },
        "plugins": [
          "contextmenu", "dnd", "search",
          "state", "types", "wholerow"
        ],
        "search": {
          "show_only_matches": true
        }
      });
      if (!tree_listener_active) {

        $('#tree').one('keydown.jstree', function (e) {
          if (e.key === 'Enter') {
            e.preventDefault();
            e.stopPropagation();
          }
        });

        $('#tree').on("activate_node.jstree", function (e, data) {
          if (data.hasOwnProperty('node')) {
            if (data.node.id === 'conn_' + data.node.original.identifier) {
              if (data.event.originalEvent instanceof PointerEvent) {
                openWebview(data.node.original);
                data.instance.deselect_node(data.node);
              }
            }
          }
        });
        tree_listener_active = true;

      }
      setScrollableHeight();
      showLoading(false);
      offerRestore();
    } catch (error) {
      showError(error.message);
      showLoading(false);
    }
  }

  document.getElementById('searchBox').addEventListener('input', function () {
    const box = document.getElementById('searchBox');
    const searchQuery = box.value.toLowerCase();
    $('#tree').jstree(true).search(searchQuery);
  });


  // ---------- pane layer ----------
  // All webviews live in a flat #pane-layer as absolutely positioned wrappers.
  // They are NEVER moved in the DOM (that would reload the page and drop the
  // RDP/SSH session): the layout model decides each wrapper's rectangle and
  // only left/top/width/height styles change. Add = append, close = remove.

  const GUTTER = 4;
  const DRAG_THRESHOLD = 4; // px a divider must move before it resizes / turns Auto off
  // One layout tree per tab (tabs themselves are out of scope for now).
  // autoTile: while on, opening/closing panes re-tiles all of them into a
  // balanced grid. Manual layout actions (divider drag, pane drag & drop,
  // keyboard splits, layout presets) switch it off.
  const state = {tabs: [{tree: null, focusId: null, zoomId: null, autoTile: true}], active: 0};
  const currentTab = () => state.tabs[state.active];
  const panes = new Map(); // paneId -> {el, webview, connection}
  const paneLayer = document.getElementById('pane-layer');
  let paneSeq = 0;
  let lastRects = {};
  const dividerEls = [];
  let lastDividers = [];
  let saveTimer = null; // debounced persistence, see "persistence" below
  let lastSavedJson = '';

  // Disable webview mouse capture while dragging (webviews swallow mouse
  // events, so the drag would stall as soon as the cursor enters one).
  // onEnd(mouseupEvent | null): null when the drag ended without a mouseup
  // (window lost focus).
  function beginDrag(cursorClass, onMove, onEnd) {
    document.body.classList.add('resizing', cursorClass);
    let raf = 0;
    let lastEvent = null;
    const move = (ev) => {
      lastEvent = ev;
      if (!raf) {
        raf = requestAnimationFrame(() => {
          raf = 0;
          onMove(lastEvent);
        });
      }
    };
    const end = (ev) => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', end);
      window.removeEventListener('blur', end);
      if (raf) cancelAnimationFrame(raf);
      document.body.classList.remove('resizing', cursorClass);
      if (onEnd) onEnd(ev && ev.type === 'mouseup' ? ev : null);
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', end);
    window.addEventListener('blur', end);
  }

  // Balanced grid for n panes: cols = ceil(sqrt(n)), rows = ceil(n / cols),
  // filled row-major in the given order (the last row fills the full width).
  function tileIds(ids) {
    if (!ids.length) return null;
    const cols = Math.ceil(Math.sqrt(ids.length));
    const rows = Math.ceil(ids.length / cols);
    return Layout.grid(rows, cols, ids);
  }

  function setAutoTile(on) {
    currentTab().autoTile = on;
    const b = document.getElementById('autoTileButton');
    b.classList.toggle('btn-primary', on);
    b.classList.toggle('btn-outline-secondary', !on);
    b.classList.toggle('auto-off', !on);
    b.textContent = on ? 'Auto: açık' : 'Auto: kapalı';
    b.title = on ? 'Auto-tile is ON: panes are kept in a balanced grid'
                 : 'Auto-tile is OFF: click to re-tile into a balanced grid';
  }

  document.getElementById('autoTileButton').addEventListener('click', (e) => {
    const tab = currentTab();
    setAutoTile(true);
    // Model change only: wrappers get new rectangles, webviews stay put.
    tab.tree = tileIds(Layout.paneIds(tab.tree));
    applyLayout();
    e.currentTarget.blur();
  });

  function startDividerDrag(e, d) {
    if (e.button !== 0) return;
    e.preventDefault();
    const tab = currentTab();
    const startTree = tab.tree;
    const horizontal = d.dir === 'row';
    const start = horizontal ? e.clientX : e.clientY;
    let active = false; // a plain click or a 1-3 px slip is not a drag
    beginDrag(horizontal ? 'resizing-col' : 'resizing-row', (ev) => {
      const pos = horizontal ? ev.clientX : ev.clientY;
      if (!active) {
        if (Math.abs(pos - start) < DRAG_THRESHOLD) return;
        active = true;
        if (tab.autoTile) setAutoTile(false);
      }
      // Always resize from the tree at drag start: no accumulated drift, and
      // the minimum pane size clamp stays exact.
      tab.tree = Layout.resize(startTree, d.splitPath, d.index, (pos - start) / d.length, {length: d.length});
      applyLayout();
    });
  }

  // ---------- drag a pane by its title bar: swap / move to edge ----------
  // Purely a model change (swapPanes / movePaneToEdge) followed by applyLayout:
  // wrappers get new rectangles, webviews are never re-parented or reloaded.

  let dropHighlight = null;

  function showDropHighlight(rect) {
    if (!dropHighlight) {
      dropHighlight = document.createElement('div');
      dropHighlight.id = 'drop-highlight';
      paneLayer.appendChild(dropHighlight);
    }
    if (!rect) {
      dropHighlight.style.display = 'none';
      return;
    }
    dropHighlight.style.display = 'block';
    dropHighlight.style.left = rect.x + 'px';
    dropHighlight.style.top = rect.y + 'px';
    dropHighlight.style.width = rect.width + 'px';
    dropHighlight.style.height = rect.height + 'px';
  }

  function startPaneDrag(e, paneId) {
    if (e.button !== 0 || currentTab().zoomId) return;
    const startX = e.clientX;
    const startY = e.clientY;
    const source = panes.get(paneId);
    let active = false;
    let cancelled = false;
    let drop = null;

    const targetAt = (ev) => {
      const box = paneLayer.getBoundingClientRect();
      const t = Layout.dropTarget(lastRects, ev.clientX - box.left, ev.clientY - box.top);
      return t && t.paneId !== paneId ? t : null; // dropping on itself = nothing
    };

    const onKey = (ev) => {
      if (ev.key === 'Escape') {
        cancelled = true;
        showDropHighlight(null);
      }
    };
    document.addEventListener('keydown', onKey);

    beginDrag('dragging-pane', (ev) => {
      if (!active) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 5) return;
        active = true;
        source.el.classList.add('pane-drag-source');
      }
      if (cancelled) return;
      drop = targetAt(ev);
      showDropHighlight(drop ? Layout.dropRect(lastRects[drop.paneId], drop.zone) : null);
    }, (upEvent) => {
      document.removeEventListener('keydown', onKey);
      source.el.classList.remove('pane-drag-source');
      showDropHighlight(null);
      if (active && !cancelled && upEvent) {
        drop = targetAt(upEvent); // use the final pointer position
        if (drop) {
          const tab = currentTab();
          setAutoTile(false);
          if (drop.zone === 'center') {
            tab.tree = Layout.swapPanes(tab.tree, paneId, drop.paneId);
          } else {
            tab.tree = Layout.movePaneToEdge(tab.tree, paneId, drop.paneId, drop.zone);
          }
          tab.focusId = paneId;
          applyLayout();
        }
      }
      if (panes.has(paneId)) focusPaneWebview(paneId);
    });
  }

  function renderDividers(dividers) {
    const list = currentTab().zoomId ? [] : dividers;
    while (dividerEls.length < list.length) {
      const el = document.createElement('div');
      el.addEventListener('mousedown', (e) => startDividerDrag(e, el._d));
      el.addEventListener('dblclick', () => {
        const tab = currentTab();
        tab.tree = Layout.equalize(tab.tree, el._d.splitPath);
        applyLayout();
      });
      paneLayer.appendChild(el);
      dividerEls.push(el);
    }
    while (dividerEls.length > list.length) dividerEls.pop().remove();
    list.forEach((d, i) => {
      const el = dividerEls[i];
      el._d = d;
      el.className = 'divider divider-' + d.dir;
      el.style.left = d.rect.x + 'px';
      el.style.top = d.rect.y + 'px';
      el.style.width = d.rect.width + 'px';
      el.style.height = d.rect.height + 'px';
    });
  }

  function applyPreset(rows, cols) {
    const tab = currentTab();
    setAutoTile(false);
    const ids = Layout.paneIds(tab.tree);
    if (!ids.length) return;
    // Pure model change: wrappers only get new rectangles, no webview moves.
    tab.tree = Layout.grid(rows, cols, ids);
    tab.zoomId = null;
    applyLayout();
  }

  document.querySelectorAll('#layout-presets button').forEach((b) => {
    b.addEventListener('click', () => applyPreset(+b.dataset.rows, +b.dataset.cols));
  });

  document.getElementById('custom-layout').addEventListener('submit', (e) => {
    e.preventDefault();
    const clamp = (v) => Math.max(1, Math.min(20, parseInt(v, 10) || 1));
    const rows = clamp(document.getElementById('customRows').value);
    const cols = clamp(document.getElementById('customCols').value);
    document.getElementById('customRows').value = rows;
    document.getElementById('customCols').value = cols;
    applyPreset(rows, cols);
  });

  // ---------- sidebar: collapse + drag to resize ----------
  document.getElementById('sidebarToggle').addEventListener('click', () => {
    document.body.classList.toggle('sidebar-collapsed');
    document.getElementById('sidebarToggle').blur();
    scheduleSave();
    // pane-layer's ResizeObserver recomputes the layout
  });

  document.getElementById('sidebar-resizer').addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const sidebar = document.getElementById('sidebar');
    const resizer = document.getElementById('sidebar-resizer');
    const left = sidebar.getBoundingClientRect().left;
    resizer.classList.add('active');
    beginDrag('resizing-col', (ev) => {
      setSidebarWidth(ev.clientX - left);
    }, () => resizer.classList.remove('active'));
  });

  // Sidebar width: at least 120px, at most window width - 300px.
  function setSidebarWidth(px) {
    const max = Math.max(120, window.innerWidth - 300);
    const width = Math.max(120, Math.min(max, px));
    document.documentElement.style.setProperty('--sidebar-w', width + 'px');
    scheduleSave();
  }

  // Shrinking the window must not leave the sidebar wider than the limit.
  window.addEventListener('resize', () => {
    const current = parseFloat(document.documentElement.style.getPropertyValue('--sidebar-w'));
    if (current) setSidebarWidth(current);
  });

  function applyLayout() {
    const tab = currentTab();
    const w = paneLayer.clientWidth;
    const h = paneLayer.clientHeight;
    if (!w || !h) return;
    const computed = Layout.computeRects(tab.tree, w, h, GUTTER);
    lastRects = computed.panes;
    lastDividers = computed.dividers;
    renderDividers(computed.dividers);
    panes.forEach((p, id) => {
      let r = lastRects[id];
      if (!r) return;
      let hidden = false;
      let z = '';
      if (tab.zoomId) {
        if (id === tab.zoomId) {
          r = {x: 0, y: 0, width: w, height: h};
          z = '10';
        } else {
          hidden = true; // keep size, just hide: the webview must not reload
        }
      }
      const st = p.el.style;
      st.left = r.x + 'px';
      st.top = r.y + 'px';
      st.width = r.width + 'px';
      st.height = r.height + 'px';
      st.visibility = hidden ? 'hidden' : 'visible';
      st.zIndex = z;
      p.el.classList.toggle('pane-focused', id === tab.focusId);
      p.el.classList.toggle('pane-zoomed', id === tab.zoomId);
    });
    scheduleSave();
  }

  new ResizeObserver(() => applyLayout()).observe(paneLayer);

  function setFocus(id) {
    const tab = currentTab();
    if (tab.focusId === id) return;
    tab.focusId = id;
    applyLayout();
  }

  function toggleZoom(id) {
    const tab = currentTab();
    tab.zoomId = tab.zoomId === id ? null : id;
    if (tab.zoomId) tab.focusId = id;
    applyLayout();
  }

  function closePane(id) {
    const tab = currentTab();
    const p = panes.get(id);
    if (!p) return;
    const before = Layout.paneIds(tab.tree);
    const idx = before.indexOf(id);
    tab.tree = Layout.removePane(tab.tree, id);
    if (tab.autoTile) tab.tree = tileIds(Layout.paneIds(tab.tree));
    const rest = Layout.paneIds(tab.tree);
    if (tab.zoomId === id) tab.zoomId = null;
    if (tab.focusId === id) {
      tab.focusId = rest.length ? rest[Math.min(idx, rest.length - 1)] : null;
    }
    p.el.remove();
    panes.delete(id);
    broadcast.selected.delete(id); // closed panes leave the selection
    updateBroadcastUI();
    applyLayout();
  }

  function paneButton(className, glyph, title, onClick) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'pane-btn ' + className;
    b.title = title;
    if (glyph.startsWith('glyphicon')) {
      const i = document.createElement('i');
      i.className = glyph;
      b.appendChild(i);
    } else {
      b.textContent = glyph;
    }
    b.addEventListener('mousedown', (e) => e.stopPropagation());
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      onClick(e);
    });
    return b;
  }

  // forcedDir ('row' | 'col'): explicit split of the FOCUSED pane (keyboard
  // shortcuts). Otherwise, with auto-tile off, the LARGEST pane is split along
  // its long edge (splitting the focused pane made new panes spiral down).
  function openWebview(connection, forcedDir) {
    const tab = currentTab();
    const paneId = `pane-${++paneSeq}`;

    if (forcedDir) setAutoTile(false); // keyboard split = manual layout
    tab.zoomId = null;
    if (tab.autoTile) {
      // Balanced grid of all panes in their current order, new one last.
      tab.tree = tileIds(Layout.paneIds(tab.tree).concat(paneId));
    } else if (forcedDir && tab.tree && tab.focusId && panes.has(tab.focusId)) {
      tab.tree = Layout.splitPane(tab.tree, tab.focusId, forcedDir, paneId, 'after');
    } else if (tab.tree) {
      const target = Layout.largestPane(tab.tree, lastRects);
      tab.tree = Layout.splitPane(tab.tree, target, forcedDir || Layout.longEdgeDir(lastRects[target]), paneId, 'after');
    } else {
      tab.tree = Layout.pane(paneId);
    }
    tab.focusId = paneId;
    hideRestoreBanner();
    createPane(paneId, connection);
    applyLayout(); // new panes are NOT part of the broadcast selection
    updateBroadcastUI();
  }

  // Builds the wrapper + webview and appends it. The layout model, layout
  // application and broadcast UI are the caller's job.
  function createPane(paneId, connection) {
    const el = document.createElement('div');
    el.className = 'pane';
    el.id = paneId;

    const header = document.createElement('div');
    header.className = 'pane-header';
    const title = document.createElement('span');
    title.className = 'pane-title';
    title.textContent = connection.text;
    title.title = connection.text;
    header.appendChild(title);
    // Broadcast selection toggle (Alt+click on the title bar does the same).
    const bcast = paneButton('pane-btn-broadcast', 'glyphicon glyphicon-signal',
      'Include in broadcast', () => toggleBroadcastSelection(paneId));
    header.appendChild(bcast);
    // Appears when the text size changed after this pane connected.
    const reloadBtn = paneButton('pane-btn-reload', '↻',
      'Yazı boyutu değişti: yeni boyut için yeniden bağlan', () => reloadPane(paneId));
    header.appendChild(reloadBtn);
    header.appendChild(paneButton('pane-btn-zoom', 'glyphicon glyphicon-resize-full', 'Full screen / restore', () => toggleZoom(paneId)));
    header.appendChild(paneButton('pane-btn-close', '×', 'Close', () => closePane(paneId)));

    const webview = document.createElement('webview');
    webview.className = 'pane-webview';
    webview.setAttribute('partition', 'persist:guacamole');
    const base64Encoded = btoa(`${connection.identifier}\0c\0${GUACAMOLE_TYPE}`);
    const base64WithoutPadding = base64Encoded.replace(/=/g, '');
    webview.src = `${GUACAMOLE_URL}/#/client/${base64WithoutPadding}?token=${token}`;
    webview.setAttribute('disableblinkfeatures', 'Autofill');

    header.addEventListener('mousedown', (e) => {
      if (e.altKey && e.button === 0) { // Alt+click: add/remove from broadcast
        e.preventDefault();
        toggleBroadcastSelection(paneId);
        return;
      }
      // Keyboard focus goes to the webview only once the drag ends: while the
      // host document owns it, Esc can cancel the drag.
      startPaneDrag(e, paneId);
      setFocus(paneId);
    });

    webview.addEventListener('focus', () => setFocus(paneId));

    // The guest's webContents id is what the main process needs to route
    // broadcast keystrokes. Report it as soon as it exists.
    webview.addEventListener('dom-ready', () => {
      const p = panes.get(paneId);
      if (!p) return;
      applyTextZoom(webview);
      if (p.wcId) return;
      try {
        p.wcId = webview.getWebContentsId();
      } catch (e) {
        return;
      }
      sendBroadcastState();
    });

    webview.addEventListener('did-fail-load', (e) => {
      // A blocked/aborted sub-request (-3 = ERR_ABORTED) or sub-frame must not
      // replace a running session with the error page.
      if (!e.isMainFrame || e.errorCode === -3) return;
      console.error('Webview load error:', e.errorCode, e.errorDescription);
      webview.loadURL('data:text/plain;charset=utf-8,' +
        encodeURIComponent(`Connection Error: ${e.errorDescription} (${e.errorCode})`));
    });

    el.appendChild(header);
    el.appendChild(webview);
    paneLayer.appendChild(el);
    panes.set(paneId, {el, webview, connection, wcId: null, bcastBtn: bcast, reloadBtn, loadedZoom: textZoom});
  }

  // ---------- broadcast selection ----------
  // Mode on/off + the set of selected panes. The renderer reports it to the
  // main process (webContents ids), which replays the keystrokes.

  const broadcast = {enabled: false, selected: new Set()};

  // Text terminals paste Guacamole's clipboard on right-click; RDP/VNC would
  // get a real right-click on the remote desktop, so ⌘V stays untouched there.
  const RIGHT_CLICK_PASTE = new Set(['ssh', 'telnet', 'kubernetes']);

  // Protocol of a pane's connection, always from the current connection tree
  // (never from a saved layout: the server side may have changed it).
  function protocolOf(connection) {
    const node = connection && menu_array.find((n) => n.id === 'conn_' + connection.identifier);
    return node && typeof node.protocol === 'string' ? node.protocol : null;
  }

  function isRightClickPaste(p) {
    return RIGHT_CLICK_PASTE.has(protocolOf(p.connection));
  }

  function sendBroadcastState() {
    const ids = [];
    broadcast.selected.forEach((paneId) => {
      const p = panes.get(paneId);
      if (p && p.wcId) ids.push(p.wcId);
    });
    const rightClickPaste = [];
    panes.forEach((p) => { if (p.wcId && isRightClickPaste(p)) rightClickPaste.push(p.wcId); });
    window.electronAPI.broadcastState({enabled: broadcast.enabled, ids, rightClickPaste});
  }

  function updateBroadcastUI() {
    const button = document.getElementById('writeButton');
    button.blur();
    button.classList.remove('active');
    const total = panes.size;
    const count = broadcast.selected.size;
    button.innerHTML = (broadcast.enabled
      ? '<i class="glyphicon glyphicon-pause"></i>'
      : '<i class="glyphicon glyphicon-play-circle"></i>') + `Broadcast: ${count}/${total}`;
    button.className = broadcast.enabled ? 'btn btn-danger' : 'btn btn-success';
    button.title = broadcast.enabled
      ? 'Broadcast ON: typing in a selected pane goes to all selected panes'
      : 'Broadcast OFF (selection is kept)';
    document.body.classList.toggle('broadcast-on', broadcast.enabled);
    panes.forEach((p, id) => {
      const on = broadcast.selected.has(id);
      p.el.classList.toggle('pane-broadcast', on);
      p.bcastBtn.classList.toggle('active', on);
    });
    sendBroadcastState();
    scheduleSave();
  }

  function toggleBroadcast() {
    broadcast.enabled = !broadcast.enabled;
    updateBroadcastUI();
  }

  function toggleBroadcastSelection(paneId) {
    if (!panes.has(paneId)) return;
    if (broadcast.selected.has(paneId)) broadcast.selected.delete(paneId);
    else broadcast.selected.add(paneId);
    updateBroadcastUI();
  }

  function selectAllBroadcast() {
    panes.forEach((p, id) => broadcast.selected.add(id));
    updateBroadcastUI();
  }

  function clearBroadcastSelection() {
    broadcast.selected.clear();
    updateBroadcastUI();
  }

  // ---------- application shortcuts (menu accelerators, see main.js) ----------

  function focusPaneWebview(id) {
    const p = panes.get(id);
    if (p) {
      try { p.webview.focus(); } catch (e) { /* not ready yet */ }
    }
  }

  // Connection for a keyboard split: the connection selected in the tree,
  // else the focused pane's connection.
  function connectionForSplit() {
    const treeInst = $('#tree').jstree(true);
    if (treeInst) {
      const selected = treeInst.get_selected(true).find((n) => n.id === 'conn_' + n.original.identifier);
      if (selected) return selected.original;
    }
    const tab = currentTab();
    const p = tab.focusId && panes.get(tab.focusId);
    return p ? p.connection : null;
  }

  function navigatePane(dir) {
    const tab = currentTab();
    if (tab.zoomId || !tab.tree) return;
    let target;
    if (!tab.focusId || !panes.has(tab.focusId)) {
      target = Layout.paneIds(tab.tree)[0];
    } else {
      target = Layout.neighbor(tab.tree, lastRects, tab.focusId, dir);
    }
    if (!target) return;
    setFocus(target);
    focusPaneWebview(target);
  }

  // Move the divider on the focused pane's `dir` side in that direction
  // (grows the pane when it has a neighbour that way). A pane on the outer edge
  // has no divider on that side, so its opposite divider moves instead (shrinks it).
  function resizePane(dir) {
    const tab = currentTab();
    const id = tab.focusId;
    if (tab.zoomId || !tab.tree || !id) return;
    const path = Layout.findPane(tab.tree, id);
    if (!path || !path.length) return;
    const axis = (dir === 'left' || dir === 'right') ? 'row' : 'col';
    const positive = dir === 'right' || dir === 'down';

    const find = (wantAfter) => {
      for (let k = path.length - 1; k >= 0; k--) {
        const splitPath = path.slice(0, k);
        const node = Layout.getNode(tab.tree, splitPath);
        if (node.dir !== axis) continue;
        const i = path[k];
        if (wantAfter && i < node.children.length - 1) return {splitPath, index: i};
        if (!wantAfter && i > 0) return {splitPath, index: i - 1};
      }
      return null;
    };
    const hit = find(positive) || find(!positive);
    if (!hit) return;
    const div = lastDividers.find((d) => d.index === hit.index &&
      d.splitPath.length === hit.splitPath.length && d.splitPath.every((v, j) => v === hit.splitPath[j]));
    if (!div) return;
    const step = 40 / div.length;
    tab.tree = Layout.resize(tab.tree, hit.splitPath, hit.index, positive ? step : -step, {length: div.length});
    applyLayout();
  }

  window.electronAPI.onAppCommand((cmd, arg) => {
    const tab = currentTab();
    switch (cmd) {
      case 'split': {
        const connection = connectionForSplit();
        if (connection) openWebview(connection, arg);
        break;
      }
      case 'close-pane':
        if (tab.focusId) {
          closePane(tab.focusId);
          if (tab.focusId) focusPaneWebview(tab.focusId);
        }
        break;
      case 'toggle-broadcast':
        toggleBroadcast();
        break;
      case 'toggle-zoom':
        if (tab.focusId) toggleZoom(tab.focusId);
        break;
      case 'navigate':
        navigatePane(arg);
        break;
      case 'resize':
        resizePane(arg);
        break;
      case 'preset':
        applyPreset(arg.rows, arg.cols);
        break;
      case 'close-all':
        confirmCloseAll();
        break;
      case 'text-zoom':
        setTextZoom(arg === 0 ? TextZoom.DEFAULT : TextZoom.step(textZoom, arg));
        break;
      case 'paste-right-click':
        rightClickPane(arg);
        break;
    }
  });

  // ---------- terminal text size (webview zoom) ----------
  // One value for every pane; saved as 'ui_zoom'. Applied with setZoomFactor
  // (no reload, no DOM moves) and again on each pane's dom-ready.
  let textZoom = TextZoom.DEFAULT;

  function applyTextZoom(webview) {
    try {
      webview.setZoomFactor(textZoom);
    } catch (e) {
      // not attached yet: dom-ready applies it
    }
  }

  function setTextZoom(z, save = true) {
    if (!TextZoom.isValid(z)) return;
    textZoom = z;
    panes.forEach((p) => {
      applyTextZoom(p.webview);
      updateReloadButton(p);
    });
    document.getElementById('textZoomButton').textContent = TextZoom.label(z);
    if (save) {
      window.electronAPI.storeSet('ui_zoom', z).catch((e) => console.error('Saving text size failed:', e));
    }
  }

  // Guacamole sizes its display when it connects, so a pane opened with another
  // text size shows the new one only after reconnecting. Never automatic.
  function updateReloadButton(p) {
    p.reloadBtn.classList.toggle('visible', p.loadedZoom !== textZoom);
  }

  function reloadPane(paneId) {
    const p = panes.get(paneId);
    if (!p) return;
    if (!confirm('Bu pane\'in oturumu kesilip yeniden bağlanacak. Devam edilsin mi?')) return;
    p.loadedZoom = textZoom;
    updateReloadButton(p);
    p.webview.reload(); // same element, same place: no DOM move
  }

  document.getElementById('textZoomButton').addEventListener('click', (e) => {
    e.currentTarget.blur();
    setTextZoom(TextZoom.DEFAULT);
  });

  (async () => {
    try {
      setTextZoom(await window.electronAPI.storeGet('ui_zoom'), false);
    } catch (e) {
      console.error('Reading text size failed:', e);
    }
  })();

  // ⌘V without broadcast (macOS): Guacamole's terminal pastes its own
  // clipboard on right-click. The main process has already checked the
  // clipboard and asked about multi-line text; no text comes through here.
  function rightClickPane(wcId) {
    for (const p of panes.values()) {
      if (p.wcId !== wcId || !isRightClickPaste(p)) continue;
      const x = Math.max(0, Math.floor(p.webview.clientWidth / 2));
      const y = Math.max(0, Math.floor(p.webview.clientHeight / 2));
      p.webview.focus();
      p.webview.sendInputEvent({type: 'mouseDown', x, y, button: 'right', clickCount: 1});
      p.webview.sendInputEvent({type: 'mouseUp', x, y, button: 'right', clickCount: 1});
      return;
    }
  }

  // ---------- persistence: last layout, sidebar, named layouts ----------
  // Saved in electron-store through the existing store IPC. The layout is only
  // OFFERED back after login (never auto-opened: that could start many
  // RDP sessions unasked). The last non-empty layout is kept: closing every
  // pane does not erase it.

  const SAVE_DELAY = 500;

  // Plain, JSON-safe description of the current layout.
  function snapshotLayout() {
    const tab = currentTab();
    if (!tab.tree) return null;
    const connections = {};
    Layout.paneIds(tab.tree).forEach((id) => {
      const c = panes.get(id).connection;
      connections[id] = {identifier: c.identifier, text: c.text};
    });
    return {
      version: 1,
      tree: tab.tree,
      panes: connections,
      autoTile: !!tab.autoTile,
      broadcast: Array.from(broadcast.selected).filter((id) => panes.has(id)),
    };
  }

  function sidebarState() {
    const w = parseFloat(document.documentElement.style.getPropertyValue('--sidebar-w'));
    return {width: w > 0 ? w : null, collapsed: document.body.classList.contains('sidebar-collapsed')};
  }

  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flushSave, SAVE_DELAY);
  }

  async function flushSave() {
    clearTimeout(saveTimer);
    const layout = snapshotLayout();
    const sidebar = sidebarState();
    const json = JSON.stringify({layout, sidebar});
    if (json === lastSavedJson) return;
    lastSavedJson = json;
    try {
      if (layout) await window.electronAPI.storeSet('layout_last', layout);
      await window.electronAPI.storeSet('ui_sidebar', sidebar);
    } catch (e) {
      console.error('Saving layout failed:', e);
    }
  }

  window.addEventListener('beforeunload', () => { flushSave(); });

  function closeAllPanes() {
    const tab = currentTab();
    panes.forEach((p) => p.el.remove()); // wrapper removal only, no webview moves
    panes.clear();
    broadcast.selected.clear();
    tab.tree = null;
    tab.focusId = null;
    tab.zoomId = null;
  }

  // Toolbar "Tümünü kapat" and View > Tüm pane'leri kapat (⌘⌥W).
  // The last saved layout is kept (an empty layout is never saved).
  function confirmCloseAll() {
    const n = panes.size;
    if (!n) return;
    if (!confirm(`${n} pane kapatılacak ve oturumları kesilecek. Devam edilsin mi?`)) return;
    closeAllPanes();
    broadcast.enabled = false; // nothing left to broadcast to
    setAutoTile(true);
    applyLayout();
    updateBroadcastUI(); // mode off, selection empty: 0/0
  }

  document.getElementById('closeAllButton').addEventListener('click', (e) => {
    e.currentTarget.blur();
    confirmCloseAll();
  });

  // Rebuilds panes from a saved layout (fresh pane ids; the webviews are new
  // sessions, there is nothing to move). Returns true on success.
  function restoreLayout(layout) {
    let tree;
    try {
      tree = Layout.deserialize(layout && layout.tree);
      const ids = Layout.paneIds(tree);
      if (!ids.length) throw new Error('no panes');
      ids.forEach((id) => {
        const c = layout.panes && layout.panes[id];
        if (!c || typeof c.identifier !== 'string' || typeof c.text !== 'string') {
          throw new Error('missing connection for a pane');
        }
      });
    } catch (e) {
      showError('Kayıtlı düzen geçersiz: ' + e.message);
      return false;
    }
    if (panes.size && !confirm('Açık tüm pane\'ler kapatılacak ve oturumları kesilecek. Devam edilsin mi?')) {
      return false;
    }

    closeAllPanes();
    const tab = currentTab();
    const idMap = {};
    Layout.paneIds(tree).forEach((id) => { idMap[id] = `pane-${++paneSeq}`; });
    tab.tree = Layout.mapPaneIds(tree, (id) => idMap[id]);
    Layout.paneIds(tree).forEach((id) => createPane(idMap[id], layout.panes[id]));
    // Older saves have no autoTile field: treat that as ON (it used to turn
    // auto-tile off silently, and later openings then split the focused pane).
    setAutoTile(typeof layout.autoTile === 'boolean' ? layout.autoTile : true);
    tab.focusId = Layout.paneIds(tab.tree)[0];
    (Array.isArray(layout.broadcast) ? layout.broadcast : []).forEach((id) => {
      if (idMap[id]) broadcast.selected.add(idMap[id]);
    });
    hideRestoreBanner();
    applyLayout();
    updateBroadcastUI();
    return true;
  }

  // -- restore offer after login --
  const restoreBanner = document.getElementById('restore-banner');
  let offeredLayout = null;

  function hideRestoreBanner() {
    restoreBanner.style.display = 'none';
    offeredLayout = null;
  }

  async function offerRestore() {
    try {
      if (panes.size) return;
      const layout = await window.electronAPI.storeGet('layout_last');
      if (!layout || !layout.tree) return;
      const names = Object.values(layout.panes || {}).map((c) => c.text);
      if (!names.length) return;
      offeredLayout = layout;
      document.getElementById('restore-text').textContent =
        `Son düzen: ${names.length} pane (${names.slice(0, 4).join(', ')}${names.length > 4 ? ', …' : ''})`;
      restoreBanner.style.display = 'flex';
    } catch (e) {
      console.error('Reading last layout failed:', e);
    }
  }

  document.getElementById('restoreLayoutButton').addEventListener('click', () => {
    if (offeredLayout) restoreLayout(offeredLayout);
  });
  document.getElementById('restoreDismissButton').addEventListener('click', hideRestoreBanner);

  // -- named layouts: stored as [{name, layout}] --
  const layoutsPanel = document.getElementById('layouts-panel');
  const layoutSelect = document.getElementById('layoutSelect');

  async function getNamedLayouts() {
    const list = await window.electronAPI.storeGet('layouts_named');
    return Array.isArray(list) ? list : [];
  }

  async function refreshLayoutSelect(selectName) {
    const list = await getNamedLayouts();
    layoutSelect.innerHTML = '';
    list.forEach((item) => {
      const opt = document.createElement('option');
      opt.value = item.name;
      opt.textContent = item.name;
      layoutSelect.appendChild(opt);
    });
    if (selectName) layoutSelect.value = selectName;
  }

  document.getElementById('layoutsButton').addEventListener('click', async (e) => {
    e.stopPropagation();
    const open = layoutsPanel.style.display !== 'none';
    layoutsPanel.style.display = open ? 'none' : 'block';
    if (!open) await refreshLayoutSelect();
  });
  layoutsPanel.addEventListener('click', (e) => e.stopPropagation());
  document.addEventListener('click', () => { layoutsPanel.style.display = 'none'; });

  document.getElementById('layoutSaveButton').addEventListener('click', async () => {
    const input = document.getElementById('layoutName');
    const name = input.value.trim().slice(0, 60);
    if (!name) {
      showError('Düzen için bir ad yaz.');
      return;
    }
    const layout = snapshotLayout();
    if (!layout) {
      showError('Kaydedilecek açık pane yok.');
      return;
    }
    const list = await getNamedLayouts();
    const existing = list.findIndex((item) => item.name === name);
    if (existing >= 0) {
      if (!confirm(`"${name}" zaten var. Üzerine yazılsın mı?`)) return;
      list[existing] = {name, layout};
    } else {
      list.push({name, layout});
    }
    await window.electronAPI.storeSet('layouts_named', list);
    input.value = '';
    await refreshLayoutSelect(name);
  });

  document.getElementById('layoutLoadButton').addEventListener('click', async () => {
    const list = await getNamedLayouts();
    const item = list.find((i) => i.name === layoutSelect.value);
    if (item && restoreLayout(item.layout)) layoutsPanel.style.display = 'none';
  });

  document.getElementById('layoutDeleteButton').addEventListener('click', async () => {
    const name = layoutSelect.value;
    if (!name || !confirm(`"${name}" silinsin mi?`)) return;
    const list = (await getNamedLayouts()).filter((i) => i.name !== name);
    await window.electronAPI.storeSet('layouts_named', list);
    await refreshLayoutSelect();
  });

  document.getElementById('layoutRestoreLastButton').addEventListener('click', async () => {
    const layout = await window.electronAPI.storeGet('layout_last');
    if (!layout) {
      showError('Kayıtlı son düzen yok.');
      return;
    }
    if (restoreLayout(layout)) layoutsPanel.style.display = 'none';
  });

  // Sidebar width / collapsed state are plain UI preferences: applied at start.
  (async () => {
    try {
      const s = await window.electronAPI.storeGet('ui_sidebar');
      if (s && typeof s === 'object') {
        if (typeof s.width === 'number') setSidebarWidth(s.width);
        if (s.collapsed) document.body.classList.add('sidebar-collapsed');
      }
    } catch (e) {
      console.error('Reading sidebar state failed:', e);
    }
  })();

  function showLoading(show) {
    document.getElementById('loading').style.display = show ? 'flex' : 'none';
  }

  function showError(message) {
    const errorDiv = document.getElementById('error-message');
    errorDiv.textContent = message;
    errorDiv.style.display = 'block';
    setTimeout(() => (errorDiv.style.display = 'none'), 5000);
  }
});
