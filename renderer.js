window.addEventListener('DOMContentLoaded', async () => {
  let token = '';
  let menu_array = [];
  let tree_listener_active = false;
  let GUACAMOLE_URL = (await window.electronAPI.storeGet('url')) || 'http://localhost:8080/guacamole';
  let GUACAMOLE_TYPE = (await window.electronAPI.storeGet('type')) || 'mysql';
  let GUACAMOLE_USERNAME = (await window.electronAPI.storeGet('username')) || 'guacadmin';
  let GUACAMOLE_PASSWORD = (await window.electronAPI.storeGet('password')) || 'guacadmin';
  let GUACAMOLE_SAVE = (await window.electronAPI.storeGet('save')) || false;


  document.getElementById('url').value = GUACAMOLE_URL;
  document.getElementById('username').value = GUACAMOLE_USERNAME;
  document.getElementById('password').value = GUACAMOLE_PASSWORD;
  document.getElementById('type').value = GUACAMOLE_TYPE;
  document.getElementById('save').checked = GUACAMOLE_SAVE;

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
    await createMenu();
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

    GUACAMOLE_USERNAME = document.getElementById('username').value;
    GUACAMOLE_PASSWORD = document.getElementById('password').value;
    GUACAMOLE_TYPE = document.getElementById('type').value;
    GUACAMOLE_URL = document.getElementById('url').value;
    GUACAMOLE_SAVE = document.getElementById('save').checked;


    if (GUACAMOLE_SAVE) {
      await window.electronAPI.storeSet('url', GUACAMOLE_URL);
      await window.electronAPI.storeSet('username', GUACAMOLE_USERNAME);
      await window.electronAPI.storeSet('password', GUACAMOLE_PASSWORD);
      await window.electronAPI.storeSet('type', GUACAMOLE_TYPE);
      await window.electronAPI.storeSet('save', GUACAMOLE_SAVE);
    }


    await createMenu();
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
            'text': conn.name,
            'a_attr': {'title': conn.name},
            "type": "file"
          });
        });

      }
    });
  }

  async function createMenu() {
    try {
      showLoading(true);
      token = await window.electronAPI.guacamoleLogin({
        "url": GUACAMOLE_URL,
        "type": GUACAMOLE_TYPE,
        "username": GUACAMOLE_USERNAME,
        "password": GUACAMOLE_PASSWORD
      });


      await window.electronAPI.sendAEvent();

      let menu = await window.electronAPI.getConnectionGroups({"url": GUACAMOLE_URL, "type": GUACAMOLE_TYPE, token});
      menu_array = [];
      await createMenuArray(menu[4], '#');

      document.getElementById('login-container').style.display = 'none';
      document.getElementById('main-container').style.display = 'grid';

      $('#tree').jstree({
        'core': {
          'data': menu_array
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
    beginDrag(horizontal ? 'resizing-col' : 'resizing-row', (ev) => {
      if (tab.autoTile) setAutoTile(false); // a real drag (not a plain click)
      const pos = horizontal ? ev.clientX : ev.clientY;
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

  // forcedDir ('row' | 'col'): explicit split direction (keyboard shortcuts);
  // otherwise the focused pane is split along its long edge.
  function openWebview(connection, forcedDir) {
    const tab = currentTab();
    const paneId = `pane-${++paneSeq}`;

    if (forcedDir) setAutoTile(false); // keyboard split = manual layout
    tab.zoomId = null;
    if (tab.autoTile) {
      // Balanced grid of all panes in their current order, new one last.
      tab.tree = tileIds(Layout.paneIds(tab.tree).concat(paneId));
    } else if (tab.tree && tab.focusId && panes.has(tab.focusId)) {
      const r = lastRects[tab.focusId];
      const dir = forcedDir || (r && r.height > r.width ? 'col' : 'row');
      tab.tree = Layout.splitPane(tab.tree, tab.focusId, dir, paneId, 'after');
    } else if (tab.tree) {
      const ids = Layout.paneIds(tab.tree);
      tab.tree = Layout.splitPane(tab.tree, ids[ids.length - 1], 'row', paneId, 'after');
    } else {
      tab.tree = Layout.pane(paneId);
    }
    tab.focusId = paneId;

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
    header.appendChild(paneButton('pane-btn-zoom', 'glyphicon glyphicon-resize-full', 'Full screen / restore', () => toggleZoom(paneId)));
    header.appendChild(paneButton('pane-btn-close', '×', 'Close', () => closePane(paneId)));

    const webview = document.createElement('webview');
    webview.className = 'pane-webview';
    webview.setAttribute('partition', 'persist:guacamole');
    webview.setAttribute('allowpopups', '');
    const base64Encoded = btoa(`${connection.identifier}\0c\0${GUACAMOLE_TYPE}`);
    const base64WithoutPadding = base64Encoded.replace(/=/g, '');
    webview.src = `${GUACAMOLE_URL}/#/client/${base64WithoutPadding}?token=${token}`;
    webview.setAttribute('disableblinkfeatures', 'Autofill');
    webview.setAttribute('disablewebsecurity', 'on');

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
      if (!p || p.wcId) return;
      try {
        p.wcId = webview.getWebContentsId();
      } catch (e) {
        return;
      }
      sendBroadcastState();
    });

    webview.addEventListener('did-fail-load', (e) => {
      console.error('Webview load error:', e);
      webview.loadURL(
        `data:text/html,<h1 style="padding:20px">Connection Error: ${e.errorDescription}</h1>`
      );
    });

    el.appendChild(header);
    el.appendChild(webview);
    paneLayer.appendChild(el);
    panes.set(paneId, {el, webview, connection, wcId: null, bcastBtn: bcast});

    applyLayout(); // new panes are NOT part of the broadcast selection
    updateBroadcastUI();
  }

  // ---------- broadcast selection ----------
  // Mode on/off + the set of selected panes. The renderer reports it to the
  // main process (webContents ids), which replays the keystrokes.

  const broadcast = {enabled: false, selected: new Set()};

  function sendBroadcastState() {
    const ids = [];
    broadcast.selected.forEach((paneId) => {
      const p = panes.get(paneId);
      if (p && p.wcId) ids.push(p.wcId);
    });
    window.electronAPI.broadcastState({enabled: broadcast.enabled, ids});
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
    }
  });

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
