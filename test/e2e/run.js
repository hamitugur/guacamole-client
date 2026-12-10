/**
 * End-to-end test (npm run e2e): drives the real app with playwright-core's
 * Electron support against test/e2e/fake-guacamole.js on 127.0.0.1.
 *
 * - The app gets a fresh temporary userData folder (GUAC_CLIENT_USERDATA) and
 *   analytics off (GUAC_CLIENT_ANALYTICS=0). Neither the dev folder nor the
 *   installed app's folders are touched. No real server, no network.
 * - "Save Data" is never ticked and the temp userData has no saved password,
 *   so safeStorage (the macOS Keychain) is never used (see password-store.js).
 * - The system clipboard is never written: clipboard.readText is stubbed in
 *   the main process for the paste scenarios.
 * - Native dialogs (only the certificate ones still are) are stubbed in the
 *   main process (answers per scenario and a record of every dialog). Every
 *   other question is the page's own modal: the test answers it with the
 *   keyboard (or Esc), like a user. window.confirm is replaced by a recorder:
 *   the app must not use it any more.
 * - Keyboard input for broadcast is given in the shape macOS Turkish Q
 *   produces for before-input-event, emitted on the source webview's real
 *   webContents, so main.js' real handler does the broadcasting.
 *
 * Screenshots and the report go to test-artifacts/ (gitignored).
 */
'use strict';

const {_electron: electron} = require('playwright-core');
const electronPath = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {execFileSync} = require('child_process');
const {createFakeGuacamole} = require('./fake-guacamole');

const ROOT = path.join(__dirname, '..', '..');
const ARTIFACTS = path.join(ROOT, 'test-artifacts');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'guac-e2e-'));

fs.mkdirSync(ARTIFACTS, {recursive: true});

// Interrupted run (Ctrl+C / kill): still remove the temp folder.
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    try { fs.rmSync(TMP, {recursive: true, force: true}); } catch (e) { /* ignore */ }
    process.exit(130);
  });
}

// ------------------------------------------------------------------ report
const steps = [];
let shotNo = 0;
let matrixRows = [];

function record(name, ok, detail = '') {
  steps.push({name, ok: !!ok, detail});
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}

async function check(name, fn) {
  try {
    const r = await fn();
    if (r === false || (r && r.ok === false)) record(name, false, r && r.detail ? r.detail : '');
    else record(name, true, r && r.detail ? r.detail : '');
  } catch (e) {
    record(name, false, String(e && e.message ? e.message : e).split('\n')[0].slice(0, 300));
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, {timeout = 15000, interval = 100, what = 'condition'} = {}) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) { last = e; }
    await sleep(interval);
  }
  throw new Error(`timeout waiting for ${what}`);
}

// ------------------------------------------------------------------ app
// Playwright's Electron evaluate sometimes fails with "Resulting promise was
// garbage collected". Only idempotent calls go through this retry; calls with
// side effects (menu clicks, key input) use a one-shot token (mainOnce).
async function mainEval(app, fn, arg) {
  for (let i = 0; ; i++) {
    try {
      return await app['evaluate'](fn, arg);
    } catch (e) {
      if (i < 4 && /garbage collected/.test(String(e && e.message))) {
        await sleep(150);
        continue;
      }
      throw e;
    }
  }
}

let onceSeq = 0;
/**
 * Runs `kind` once in the main process even if the evaluate call is retried:
 * the work is started under a token and the caller polls for its result.
 */
async function mainOnce(app, kind, arg) {
  const token = `t${process.pid}-${++onceSeq}`;
  await mainEval(app, (electronModule, {token, kind, arg}) => {
    global.__e2eOnce = global.__e2eOnce || {};
    if (global.__e2eOnce[token]) return; // already started by an earlier attempt
    global.__e2eOnce[token] = {state: 'running'};
    const done = (result, error) => { global.__e2eOnce[token] = {state: 'done', result, error}; };
    (async () => {
      if (kind === 'menu') {
        let items = electronModule.Menu.getApplicationMenu().items;
        let item = null;
        for (const l of arg) {
          item = items.find((i) => i.label === l);
          if (!item) throw new Error('menu item not found: ' + l);
          items = item.submenu ? item.submenu.items : [];
        }
        item.click();
        return true;
      }
      if (kind === 'emit') {
        const wc = electronModule.webContents.fromId(arg.id);
        let prevented = 0; // how many inputs main.js swallowed
        for (const input of arg.inputs) {
          wc.emit('before-input-event', {preventDefault() { prevented++; }}, input);
          if (arg.gap) await new Promise((r) => setTimeout(r, arg.gap));
        }
        return prevented;
      }
      throw new Error('unknown kind ' + kind);
    })().then((r) => done(r, null), (e) => done(null, String(e && e.message)));
  }, {token, kind, arg});
  const res = await waitFor(() => mainEval(app, (_, t) => {
    const s = global.__e2eOnce[t];
    return s && s.state === 'done' ? s : null;
  }, token), {timeout: 120000, interval: 50, what: `${kind} done`});
  if (res.error) throw new Error(res.error);
  return res.result;
}

async function launch(userData) {
  const env = {...process.env, GUAC_CLIENT_USERDATA: userData, GUAC_CLIENT_ANALYTICS: '0'};
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.GUAC_UPDATE_CHECK_DEV;
  const app = await electron.launch({executablePath: electronPath, args: [ROOT], env, cwd: ROOT, timeout: 60000});
  const page = await app.firstWindow();
  page.on('dialog', (d) => d.accept().catch(() => {}));
  dialogsSeen = 0; // new main process, new dialog record
  await installDialogStub(app);
  await page.waitForSelector('#login-form', {state: 'visible'});
  // The page fills (and clears the password field) only after it has read the
  // saved login info: typing before that would be wiped.
  await page.waitForFunction(() => document.getElementById('login-container').style.display === 'grid');
  // The app must not use window.confirm any more (its native box would not
  // be keyboard-friendly): record any call, answer "no".
  await page.evaluate(() => {
    window.__confirms = [];
    window.confirm = (m) => { window.__confirms.push(String(m)); return false; };
  });
  return {app, page};
}

async function confirms(page) {
  return page.evaluate(() => window.__confirms.splice(0));
}

// ---------------------------------------------------------------- modal
/** The page's confirmation modal, or null when closed. */
async function modalState(page) {
  return page.evaluate(() => {
    const m = document.getElementById('app-modal');
    if (!m.classList.contains('open')) return null;
    const btns = [...m.querySelectorAll('#app-modal-buttons button')];
    return {
      seq: m.dataset.seq,
      title: document.getElementById('app-modal-title').textContent,
      message: document.getElementById('app-modal-message').textContent,
      buttons: btns.map((b) => b.textContent),
      selected: btns.findIndex((b) => b.classList.contains('selected')),
      focused: btns.indexOf(document.activeElement),
    };
  });
}

async function waitModal(page, what = 'modal') {
  return waitFor(() => modalState(page), {timeout: 10000, what});
}

async function waitModalGone(page, seq) {
  return waitFor(async () => {
    const m = await modalState(page);
    return !m || m.seq !== seq;
  }, {timeout: 10000, what: 'modal closed'});
}

/** Answers the open modal with the keyboard (→ to the button, Enter) or Esc. */
async function answerModal(page, label) {
  const m = await waitModal(page);
  if (label === 'Esc') {
    await page.keyboard.press('Escape');
  } else {
    const idx = m.buttons.indexOf(label);
    if (idx < 0) throw new Error(`no "${label}" in ${JSON.stringify(m.buttons)}`);
    for (let sel = m.selected; sel !== idx; sel = (sel + 1) % m.buttons.length) {
      await page.keyboard.press('ArrowRight');
    }
    await page.keyboard.press('Enter');
  }
  await waitModalGone(page, m.seq);
  return m;
}

const shots = {};
const modalBoxes = {};

/** Geometry of the open modal: box size, button widths, hint below the buttons, colours. */
async function modalBox(page) {
  return page.evaluate(() => {
    const r = (el) => el.getBoundingClientRect();
    const box = document.querySelector('#app-modal .app-modal-box');
    const btns = [...document.querySelectorAll('#app-modal-buttons button')];
    const hint = document.querySelector('#app-modal .app-modal-hint');
    const b = r(box);
    const last = r(btns[btns.length - 1]);
    return {
      width: Math.round(b.width), height: Math.round(b.height),
      centred: Math.abs(b.left + b.width / 2 - innerWidth / 2) < 2 && Math.abs(b.top + b.height / 2 - innerHeight / 2) < 2,
      buttonWidths: btns.map((x) => Math.round(r(x).width)),
      buttonHeight: Math.round(r(btns[0]).height),
      rightGap: Math.round(b.right - last.right),
      hintBelow: r(hint).top >= last.bottom,
      action: ['btn-danger', 'btn-primary'].find((c) => btns[btns.length - 1].classList.contains(c)) || '?',
    };
  });
}

/** Host page: which pane's webview has keyboard focus (null: none / not a webview). */
async function focusedPane(page) {
  return page.evaluate(() => {
    const a = document.activeElement;
    return a && a.tagName === 'WEBVIEW' ? a.closest('.pane').id : null;
  });
}

// Native dialogs: answered by rules, every one recorded.
async function installDialogStub(app) {
  await mainEval(app,({dialog}) => {
    global.__e2eDialogs = [];
    global.__e2eAnswers = {trust: 1};
    const answer = (opts) => {
      const o = opts || {};
      global.__e2eDialogs.push({title: o.title || '', message: o.message || '', detail: o.detail || '',
        buttons: o.buttons || []});
      const b = o.buttons || [];
      if (b.includes('Bu sertifikaya güven')) return global.__e2eAnswers.trust;
      return typeof o.cancelId === 'number' ? o.cancelId : 0;
    };
    dialog.showMessageBox = async (a, b) => ({response: answer(b || a), checkboxChecked: false});
    dialog.showMessageBoxSync = (a, b) => answer(b || a);
  });
}

// Dialogs recorded since the last call. Safe to retry: the read position is
// kept here, nothing is cleared in the main process.
let dialogsSeen = 0;
async function dialogs(app) {
  const all = await mainEval(app, () => global.__e2eDialogs.slice());
  const fresh = all.slice(dialogsSeen);
  dialogsSeen = all.length;
  return fresh;
}

async function screenshot(app, name) {
  shotNo += 1;
  const file = path.join(ARTIFACTS, `${String(shotNo).padStart(2, '0')}-${name}.png`);
  const b64 = await mainEval(app,async ({BrowserWindow}) => {
    const w = BrowserWindow.getAllWindows()[0];
    const img = await w.capturePage();
    return img.toPNG().toString('base64');
  });
  fs.writeFileSync(file, Buffer.from(b64, 'base64'));
  return file;
}

async function login(page, baseUrl, password) {
  await page.fill('#url', baseUrl);
  await page.fill('#username', 'e2e-user');
  await page.fill('#password', password);
  await page.selectOption('#type', 'mysql');
  const save = await page.isChecked('#save');
  if (save) await page.uncheck('#save', {force: true});
  await page.evaluate(() => { document.getElementById('error-message').textContent = ''; });
  await page.click('#login-form button[type="submit"]');
}

async function treeVisible(page) {
  return page.evaluate(() => getComputedStyle(document.getElementById('main-container')).display !== 'none' &&
    document.querySelectorAll('#tree li').length > 0);
}

async function openAllGroups(page) {
  await page.evaluate(() => window.jQuery('#tree').jstree(true).open_all());
  await sleep(200);
}

async function openConnection(page, identifier) {
  await page.click(`#conn_${identifier}_anchor`);
}

async function paneInfo(page) {
  return page.evaluate(() => [...document.querySelectorAll('#pane-layer .pane')].map((el) => {
    const r = el.getBoundingClientRect();
    const wv = el.querySelector('webview');
    let wcId = null;
    try { wcId = wv.getWebContentsId(); } catch (e) { /* not ready */ }
    return {id: el.id, title: el.querySelector('.pane-title').textContent, wcId,
      x: r.x, y: r.y, w: r.width, h: r.height,
      focused: el.classList.contains('pane-focused'), zoomed: el.classList.contains('pane-zoomed'),
      bcast: el.classList.contains('pane-broadcast'),
      reloadVisible: el.querySelector('.pane-btn-reload').classList.contains('visible')};
  }));
}

async function inPane(page, paneId, code) {
  return page.evaluate(({paneId, code}) => document.querySelector(`#${paneId} webview`).executeJavaScript(code),
    {paneId, code});
}

async function waitPanesReady(page, n) {
  return waitFor(async () => {
    const ps = await paneInfo(page);
    if (ps.length !== n || ps.some((p) => !p.wcId)) return false;
    for (const p of ps) {
      const ok = await inPane(page, p.id, 'typeof window.__take === "function"').catch(() => false);
      if (!ok) return false;
    }
    return ps;
  }, {timeout: 30000, what: `${n} panes ready`});
}

async function loadIds(page) {
  const out = {};
  for (const p of await paneInfo(page)) out[p.id] = await inPane(page, p.id, 'window.__loadId');
  return out;
}

async function clickMenu(app, labelPath) {
  return mainOnce(app, 'menu', labelPath);
}

function overlaps(a, b) {
  return a.x < b.x + b.w - 1 && b.x < a.x + a.w - 1 && a.y < b.y + b.h - 1 && b.y < a.y + a.h - 1;
}

// ------------------------------------------------------------------ keyboard model
const KS_NAMES = {0xff0d: '\n', 0xff09: '\t', 0xff08: '\b', 0xff1b: '<Esc>', 0xff51: '<Left>', 0xff52: '<Up>',
  0xff53: '<Right>', 0xff54: '<Down>', 0xffff: '<Del>'};
const MODIFIER_KS = new Set([0xffe1, 0xffe2, 0xffe3, 0xffe4, 0xffe5, 0xffe7, 0xffe8, 0xffe9, 0xffea, 0xffeb,
  0xffec, 0xffed, 0xffee, 0xfe03]);

function ksChar(ks) {
  if (KS_NAMES[ks]) return KS_NAMES[ks];
  if ((ks >= 0x20 && ks <= 0x7e) || (ks >= 0xa0 && ks <= 0xff)) return String.fromCharCode(ks);
  if ((ks & 0xff000000) === 0x01000000) return String.fromCodePoint(ks & 0xffffff);
  return `<0x${ks.toString(16)}>`;
}

/** Text a Guacamole server would receive, from the recorded keysym log. */
function typedText(log) {
  let s = '';
  for (const e of log) {
    if (e.t !== 'down' || MODIFIER_KS.has(e.ks)) continue;
    const c = ksChar(e.ks);
    if (e.mods.includes('C')) s += '^' + c.toUpperCase();
    else if (e.mods.includes('A') || e.mods.includes('M')) s += `{${e.mods}:${c}}`;
    else s += c;
  }
  return s;
}

// before-input-event shapes of macOS Turkish Q.
const SHIFTED = new Set('ABCDEFGHIJKLMNOPQRSTUVWXYZÇĞIİÖŞÜ!\'^+%&/()=?_>;:'.split(''));
const OPTION = new Set('@#${}[]|\\~'.split(''));
const NAMED = {'\n': 'Enter', '\t': 'Tab', '\b': 'Backspace'};

function base(type, key, m = {}) {
  return {type, key, code: '', shift: !!m.shift, control: !!m.control, alt: !!m.alt, meta: !!m.meta, isAutoRepeat: false};
}

function press(key, m = {}) {
  const out = [];
  if (m.shift) out.push(base('keyDown', 'Shift', {shift: true}));
  if (m.alt) out.push(base('keyDown', 'Alt', {alt: true, shift: m.shift}));
  if (m.control) out.push(base('keyDown', 'Control', {control: true}));
  out.push(base('keyDown', key, m), base('keyUp', key, m));
  if (m.control) out.push(base('keyUp', 'Control', {}));
  if (m.alt) out.push(base('keyUp', 'Alt', {shift: m.shift}));
  if (m.shift) out.push(base('keyUp', 'Shift', {}));
  return out;
}

function typeChar(c) {
  if (NAMED[c]) return press(NAMED[c]);
  if (OPTION.has(c)) return press(c, {alt: true});
  if (SHIFTED.has(c)) return press(c, {shift: true});
  return press(c);
}

const typeText = (s) => [...s].flatMap(typeChar);

// Dead key (e.g. Option+6 / Shift+3) then a letter: macOS reports key 'Dead'
// for the dead key and the composed character for the next key.
function dead(composed, m = {}) {
  return [base('keyDown', 'Dead', m), base('keyUp', 'Dead', m), ...press(composed)];
}

// ------------------------------------------------------------------ main
async function main() {
  // ---------------------------------------------------- http fake server
  const fake = createFakeGuacamole();
  const {baseUrl, port} = await fake.listen();
  const userData = path.join(TMP, 'userData');
  console.log(`fake Guacamole: ${baseUrl}\ntemp userData: ${userData}\n`);

  let {app, page} = await launch(userData);

  // ================= 1. login
  await check('1a. wrong password shows an error', async () => {
    await login(page, baseUrl, 'wrong-password');
    const msg = await waitFor(() => page.evaluate(() => document.getElementById('error-message').textContent),
      {what: 'error message'});
    return {ok: !(await treeVisible(page)), detail: msg};
  });
  await check('1b. special-character password logs in, tree opens', async () => {
    await login(page, baseUrl, fake.PASSWORD);
    await waitFor(() => treeVisible(page), {what: 'tree'});
    const okLogin = fake.logins.find((l) => l.ok);
    return {ok: !!okLogin && okLogin.contentType === 'application/x-www-form-urlencoded',
      detail: `server saw ${fake.logins.length} logins, ok=${!!okLogin}`};
  });
  await screenshot(app, 'login-tree');

  // ================= 2. tree, search, glyphicons
  await check('2a. tree lists the groups and connections', async () => {
    await openAllGroups(page);
    const ids = await page.evaluate(() => [...document.querySelectorAll('#tree li')].map((li) => li.id));
    const expected = ['conn_1', 'conn_5', 'conn_8', 'conn_10', 'conn_12'];
    const missing = expected.filter((i) => !ids.includes(i));
    return {ok: !missing.length, detail: `${ids.length} nodes${missing.length ? ', missing ' + missing : ''}`};
  });
  await check('2b. tree shows connections of a group that also has sub-groups', async () => {
    const ids = await page.evaluate(() => [...document.querySelectorAll('#tree li')].map((li) => li.id));
    // group "Ops" has a sub-group AND its own connections ops-01/ops-02
    const opsConns = Object.entries(fake.names).filter(([, n]) => /^ops-0/.test(n)).map(([i]) => 'conn_' + i);
    const missing = opsConns.filter((i) => !ids.includes(i));
    return {ok: !missing.length, detail: missing.length ? `missing ${missing.join(',')}` : 'ok'};
  });
  await check('2b2. a connection directly under ROOT is listed at the top level and opens', async () => {
    const rootConn = fake.tree.childConnections[0];
    const parent = await page.evaluate((id) => {
      const li = document.getElementById(id);
      if (!li) return 'missing';
      const up = li.parentElement.closest('li');
      return up ? up.id : null; // null = top level
    }, `conn_${rootConn.identifier}`);
    if (parent === 'missing') return {ok: false, detail: `${rootConn.name} not in tree`};
    await openConnection(page, rootConn.identifier);
    const ps = await waitPanesReady(page, 1);
    const title = ps[0].title;
    await page.click(`#${ps[0].id} .pane-btn-close`);
    await waitFor(async () => (await paneInfo(page)).length === 0, {what: 'pane closed'});
    return {ok: parent === null && title === rootConn.name, detail: `${rootConn.name}, top level=${parent === null}`};
  });
  await check('2c. search filters the tree', async () => {
    await page.fill('#searchBox', 'db-');
    await sleep(400);
    const visible = await page.evaluate(() => [...document.querySelectorAll('#tree li')]
      .filter((li) => li.offsetParent !== null && /^conn_\d+$/.test(li.id)).map((li) => li.textContent.trim()));
    await page.fill('#searchBox', '');
    await page.evaluate(() => window.jQuery('#tree').jstree(true).search(''));
    await openAllGroups(page);
    return {ok: visible.length === 3 && visible.every((t) => t.startsWith('db-')), detail: visible.join(', ')};
  });
  await check('2d. glyphicon font loaded', async () => {
    const ok = await page.evaluate(async () => {
      await document.fonts.ready;
      return [...document.fonts].some((f) => /Glyphicons/i.test(f.family) && f.status === 'loaded');
    });
    return ok;
  });

  // ================= 3. open 1..6, auto-tile grid, no reloads
  const sshIds = Object.entries(fake.names).filter(([, n]) => /^(web|db|ops)-/.test(n)).map(([i]) => i);
  let marks;
  await check('3a. open 1..6 connections; auto-tile grid without overlap', async () => {
    const details = [];
    for (let n = 1; n <= 6; n++) {
      await openConnection(page, sshIds[n - 1]);
      const ps = await waitPanesReady(page, n);
      const cols = Math.ceil(Math.sqrt(n));
      const rows = Math.ceil(n / cols);
      const distinctRows = new Set(ps.map((p) => Math.round(p.y))).size;
      for (let i = 0; i < ps.length; i++) {
        for (let j = i + 1; j < ps.length; j++) if (overlaps(ps[i], ps[j])) throw new Error(`overlap at n=${n}`);
      }
      if (distinctRows !== rows) throw new Error(`n=${n}: ${distinctRows} rows, expected ${rows}`);
      details.push(`${n}:${rows}x${cols}`);
    }
    return {detail: details.join(' ')};
  });
  await check('3b. sessions are not reloaded while opening more panes', async () => {
    for (const p of await paneInfo(page)) await inPane(page, p.id, 'window.__keep = "k-" + window.__loadId');
    marks = await loadIds(page);
    await openConnection(page, sshIds[6]);
    await waitPanesReady(page, 7);
    const after = await loadIds(page);
    const lost = Object.keys(marks).filter((id) => after[id] !== marks[id]);
    await page.click(`#${(await paneInfo(page)).slice(-1)[0].id} .pane-btn-close`);
    await waitFor(async () => (await paneInfo(page)).length === 6, {what: '6 panes'});
    return {ok: !lost.length, detail: lost.length ? `reloaded: ${lost}` : '6 kept'};
  });
  await screenshot(app, 'six-panes');

  // ================= 4. dividers, presets, sidebar
  await check('4a. divider drag resizes, double-click equalizes, no reload', async () => {
    const before = await paneInfo(page);
    const d = await page.evaluate(() => {
      const el = document.querySelector('#pane-layer .divider-row') || document.querySelector('#pane-layer .divider');
      const r = el.getBoundingClientRect();
      return {x: r.x + r.width / 2, y: r.y + r.height / 2, row: el.classList.contains('divider-row')};
    });
    await page.mouse.move(d.x, d.y);
    await page.mouse.down();
    await page.mouse.move(d.x + (d.row ? 80 : 0), d.y + (d.row ? 0 : 60), {steps: 8});
    await page.mouse.up();
    await sleep(200);
    const mid = await paneInfo(page);
    const changed = mid.some((p, i) => Math.abs(p.w - before[i].w) > 20 || Math.abs(p.h - before[i].h) > 20);
    await page.mouse.dblclick(d.x + (d.row ? 80 : 0), d.y + (d.row ? 0 : 60));
    await sleep(200);
    const after = await loadIds(page);
    const lost = Object.keys(marks).filter((id) => after[id] !== marks[id]);
    return {ok: changed && !lost.length, detail: `resized=${changed}, reloaded=${lost.length}`};
  });
  await check('4b. presets 2x3 and 3x3 and custom 1x6, Auto re-tiles', async () => {
    await page.click('#layout-presets button[data-rows="2"][data-cols="3"]');
    await sleep(150);
    const r23 = new Set((await paneInfo(page)).map((p) => Math.round(p.y))).size;
    await page.fill('#customRows', '1');
    await page.fill('#customCols', '6');
    await page.click('#custom-layout button[type="submit"]');
    await sleep(150);
    const r16 = new Set((await paneInfo(page)).map((p) => Math.round(p.y))).size;
    const autoOff = await page.textContent('#autoTileButton');
    await page.click('#autoTileButton');
    await sleep(150);
    const autoOn = await page.textContent('#autoTileButton');
    const after = await loadIds(page);
    const lost = Object.keys(marks).filter((id) => after[id] !== marks[id]);
    return {ok: r23 === 2 && r16 === 1 && /kapalı/.test(autoOff) && /açık/.test(autoOn) && !lost.length,
      detail: `2x3 rows=${r23}, 1x6 rows=${r16}, ${autoOff} -> ${autoOn}`};
  });
  await check('4c. sidebar resize and collapse', async () => {
    const r = await page.evaluate(() => {
      const b = document.getElementById('sidebar-resizer').getBoundingClientRect();
      return {x: b.x + b.width / 2, y: b.y + b.height / 2};
    });
    const w0 = await page.evaluate(() => document.getElementById('sidebar').getBoundingClientRect().width);
    await page.mouse.move(r.x, r.y);
    await page.mouse.down();
    await page.mouse.move(r.x + 60, r.y, {steps: 6});
    await page.mouse.up();
    await sleep(150);
    const w1 = await page.evaluate(() => document.getElementById('sidebar').getBoundingClientRect().width);
    await page.click('#sidebarToggle');
    const collapsed = await page.evaluate(() => document.body.classList.contains('sidebar-collapsed'));
    await page.click('#sidebarToggle');
    const back = !(await page.evaluate(() => document.body.classList.contains('sidebar-collapsed')));
    return {ok: w1 > w0 + 30 && collapsed && back, detail: `width ${Math.round(w0)} -> ${Math.round(w1)}`};
  });

  // ================= 5. menu shortcuts (menu items, as the accelerators do)
  await check('5a. split / navigate / resize / full screen / close via menu', async () => {
    const n0 = (await paneInfo(page)).length;
    await clickMenu(app, ['Pane', 'Split Vertically']);
    await waitPanesReady(page, n0 + 1);
    const f1 = (await paneInfo(page)).find((p) => p.focused);
    await clickMenu(app, ['Pane', 'Select Pane', 'Left']);
    await sleep(150);
    const f2 = (await paneInfo(page)).find((p) => p.focused);
    const w0 = f2.w;
    await clickMenu(app, ['Pane', 'Resize Pane', 'Right']);
    await sleep(150);
    const w1 = (await paneInfo(page)).find((p) => p.id === f2.id).w;
    await clickMenu(app, ['Pane', 'Toggle Full Screen Pane']);
    await sleep(150);
    const zoomed = (await paneInfo(page)).find((p) => p.zoomed);
    await clickMenu(app, ['Pane', 'Toggle Full Screen Pane']);
    await clickMenu(app, ['Pane', 'Select Pane', 'Right']);
    await clickMenu(app, ['Pane', 'Close Pane']);
    await waitFor(async () => (await paneInfo(page)).length === n0, {what: 'pane closed'});
    return {ok: f1 && f2 && f1.id !== f2.id && Math.abs(w1 - w0) > 5 && !!zoomed,
      detail: `focus ${f1 && f1.id}->${f2 && f2.id}, width ${Math.round(w0)}->${Math.round(w1)}, zoomed=${!!zoomed}`};
  });
  await check('5b. ⌘R is "Girişi yenile" only; Reload / Force Reload have no shortcut, no reload role', async () => {
    const items = await mainEval(app,({Menu}) => {
      const out = [];
      const walk = (list) => list.forEach((i) => {
        out.push({label: i.label, acc: i.accelerator ? String(i.accelerator) : '', role: i.role || ''});
        if (i.submenu) walk(i.submenu.items);
      });
      walk(Menu.getApplicationMenu().items);
      return out;
    });
    const r = items.filter((i) => /^(CmdOrCtrl|Cmd|Ctrl|Command|Control)\+(Shift\+)?R$/i.test(i.acc));
    const roles = items.filter((i) => /^(reload|forcereload)$/i.test(i.role));
    const reloads = items.filter((i) => /^(Force )?Reload$/.test(i.label));
    const relogin = items.find((i) => i.label === 'Girişi yenile');
    // macOS: ⌘R. Elsewhere Ctrl+Alt+R (Ctrl+R is the shell's history search).
    const rOk = process.platform === 'darwin'
      ? r.length === 1 && r[0].label === 'Girişi yenile' && r[0].acc === 'Cmd+R'
      : !r.length && relogin && relogin.acc === 'Ctrl+Alt+R';
    const ok = rOk && !roles.length && reloads.length === 2 && reloads.every((i) => !i.acc);
    return {ok, detail: `⌘R: ${r.map((i) => `${i.label}=${i.acc}`).join(',')}; reload items: ${
      reloads.map((i) => `${i.label}(${i.acc || 'no shortcut'})`).join(', ')}`};
  });
  await check('5c. View > Reload asks in the page modal (İptal selected); Esc keeps every session', async () => {
    const before = await loadIds(page);
    await clickMenu(app, ['View', 'Reload']);
    const m = await answerModal(page, 'Esc');
    await sleep(300);
    const after = await loadIds(page);
    const lost = Object.keys(before).filter((id) => after[id] !== before[id]);
    const native = (await dialogs(app)).filter((d) => /Reload/.test(d.title));
    return {ok: /tüm oturumlar kapanacak/.test(m.message) && m.buttons[m.selected] === 'İptal' &&
      m.focused === m.selected && !lost.length && !native.length,
    detail: `"${m.message}" [${m.buttons}] selected=${m.buttons[m.selected]}, reloaded=${lost.length}`};
  });

  // ================= 6. drag and drop
  await check('6a. drag a title bar onto another pane centre swaps them', async () => {
    const ps = await paneInfo(page);
    const a = ps[0];
    const b = ps[1];
    await page.mouse.move(a.x + 40, a.y + 8);
    await page.mouse.down();
    await page.mouse.move(b.x + b.w / 2, b.y + b.h / 2, {steps: 10});
    await page.mouse.up();
    await sleep(200);
    const after = await paneInfo(page);
    const a2 = after.find((p) => p.id === a.id);
    const b2 = after.find((p) => p.id === b.id);
    const swapped = Math.abs(a2.x - b.x) < 3 && Math.abs(b2.x - a.x) < 3 && Math.abs(a2.y - b.y) < 3;
    return {ok: swapped, detail: `${a.title} <-> ${b.title}`};
  });
  await check('6b. drag to the right edge of a pane moves it there', async () => {
    const ps = await paneInfo(page);
    const a = ps[2];
    const b = ps[0];
    await page.mouse.move(a.x + 40, a.y + 8);
    await page.mouse.down();
    await page.mouse.move(b.x + b.w - 6, b.y + b.h / 2, {steps: 10});
    await page.mouse.up();
    await sleep(200);
    const after = await paneInfo(page);
    const a2 = after.find((p) => p.id === a.id);
    const b2 = after.find((p) => p.id === b.id);
    const moved = a2.x >= b2.x + b2.w - 3 && Math.abs(a2.y - b2.y) < b2.h;
    return {ok: moved, detail: `${a.title} -> right of ${b.title}`};
  });
  await check('6c. no session reloaded by drag and drop', async () => {
    const after = await loadIds(page);
    const lost = Object.keys(marks).filter((id) => after[id] && after[id] !== marks[id]);
    return {ok: !lost.length, detail: lost.length ? `reloaded ${lost}` : 'ok'};
  });
  await page.click('#autoTileButton');
  await screenshot(app, 'after-drag');

  // ================= 7. broadcast character matrix
  const ps4 = (await paneInfo(page)).slice(0, 4);
  // keep exactly 4 panes: close the rest
  for (const p of (await paneInfo(page)).slice(4)) await page.click(`#${p.id} .pane-btn-close`);
  await waitFor(async () => (await paneInfo(page)).length === 4, {what: '4 panes'});
  await page.click('#broadcastSelectAll');
  await page.click('#writeButton');
  await sleep(200);
  const [src, ...targets] = ps4;

  async function resetAll() {
    for (const p of ps4) await inPane(page, p.id, 'window.__reset()');
  }

  // -> how many of the inputs main.js swallowed (preventDefault)
  async function emit(sourceWcId, inputs, gap = 0) {
    return mainOnce(app, 'emit', {id: sourceWcId, inputs, gap});
  }

  async function takeAll(list) {
    const out = {};
    for (const p of list) out[p.id] = await inPane(page, p.id, 'window.__take()');
    return out;
  }

  async function matrixCase(label, inputs, expected, {gap = 0, wait = 400} = {}) {
    await resetAll();
    await emit(src.wcId, inputs, gap);
    await sleep(wait);
    const got = await takeAll(targets);
    const texts = targets.map((t) => typedText(got[t.id].log));
    const stuck = targets.map((t) => got[t.id].pressed.filter((k) => !MODIFIER_KS.has(k)));
    const ok = texts.every((t) => t === expected) && stuck.every((s) => !s.length);
    matrixRows.push({label, expected, texts, stuck: stuck.map((s) => s.map((k) => k.toString(16)).join(' ')), ok});
    record(`7. broadcast: ${label}`, ok, ok ? '' : `expected ${JSON.stringify(expected)} got ${JSON.stringify(texts)}${
      stuck.some((s) => s.length) ? ' stuck ' + JSON.stringify(stuck) : ''}`);
  }

  await check('7a. broadcast mode on, 4/4 selected', async () => {
    const ps = await paneInfo(page);
    const label = await page.textContent('#writeButton');
    return {ok: ps.every((p) => p.bcast) && /4\/4/.test(label), detail: label.trim()};
  });

  const lower = 'abcdefghijklmnopqrstuvwxyz';
  const upper = lower.toUpperCase();
  await matrixCase('a-z', typeText(lower), lower);
  await matrixCase('A-Z (Shift)', typeText(upper), upper);
  await matrixCase('Ahmet', typeText('Ahmet'), 'Ahmet');
  await matrixCase('Türkçe küçük çğıiöşü', typeText('çğıiöşü'), 'çğıiöşü');
  await matrixCase('Türkçe büyük ÇĞIİÖŞÜ', typeText('ÇĞIİÖŞÜ'), 'ÇĞIİÖŞÜ');
  await matrixCase('Shift simgeleri', typeText('!\'^+%&/()=?_"<>;:,'), '!\'^+%&/()=?_"<>;:,');
  await matrixCase('Option simgeleri', typeText('@#${}[]|\\~'), '@#${}[]|\\~');
  await matrixCase('boşluk/Tab/Enter/Backspace', typeText('a b\tc\nd\b'), 'a b\tc\nd\b');
  await matrixCase('oklar, Esc', [...press('ArrowLeft'), ...press('ArrowUp'), ...press('ArrowRight'),
    ...press('ArrowDown'), ...press('Escape')], '<Left><Up><Right><Down><Esc>');
  await matrixCase('Ctrl+C/D/L/U', ['c', 'd', 'l', 'u'].flatMap((k) => press(k, {control: true})), '^C^D^L^U');
  await matrixCase('ölü tuşlar ^e ~n ´a `a ¨u', [...dead('ê', {shift: true}), ...dead('ñ', {alt: true}),
    ...dead('á', {alt: true}), ...dead('à', {alt: true}), ...dead('ü', {alt: true})], 'êñáàü');
  await matrixCase('ölü tuş + boşluk (^ )', [...dead('^', {shift: true})], '^');
  await matrixCase('Caps Lock: abi -> ABİ', [base('keyDown', 'CapsLock'), base('keyUp', 'CapsLock'),
    ...press('A'), ...press('B'), ...press('İ'), base('keyDown', 'CapsLock'), base('keyUp', 'CapsLock')], 'ABİ');
  const fast = 'Hızlı yazım ÇĞİÖŞÜ çğıöşü @#$ {}[] 0123456789 '.repeat(5).slice(0, 200);
  await matrixCase('200 karakter, 1-2 ms aralık', typeText(fast), fast, {gap: 1, wait: 1500});
  const longLine = 'echo \'Ünlü İşçi: ğüşıöç ĞÜŞİÖÇ @#$ {a}[b] |\\~ "x" 100%\' && ls -la /tmp';
  await matrixCase('uzun karışık satır', typeText(longLine), longLine, {wait: 800});

  await check('7b. no Alt/Meta reaches a target for printable characters', async () => {
    const bad = matrixRows.filter((r) => r.texts.some((t) => /\{[^}]*[AM][^}]*:/.test(t)));
    return {ok: !bad.length, detail: bad.map((r) => r.label).join(', ') || 'none'};
  });

  await check('7c. a deselected pane gets nothing', async () => {
    const off = targets[2];
    await page.click(`#${off.id} .pane-btn-broadcast`);
    await sleep(150);
    await resetAll();
    await emit(src.wcId, typeText('Xyz'));
    await sleep(400);
    const got = await takeAll(targets);
    const offText = typedText(got[off.id].log);
    const others = targets.filter((t) => t !== off).map((t) => typedText(got[t.id].log));
    await page.click(`#${off.id} .pane-btn-broadcast`);
    return {ok: offText === '' && others.every((t) => t === 'Xyz'), detail: `deselected="${offText}" others=${others}`};
  });

  await check('7d. broadcast paste (multi-line asks, Türkçe/özel) types into all selected panes', async () => {
    const text = 'Ahmet P@ss#Wörd1$\nÜnlü İşçi {a}[b] |\\~ "x" 100%';
    await mainEval(app,({clipboard}, t) => {
      global.__e2eClipboard = t;
      if (!clipboard.__e2eOrig) clipboard.__e2eOrig = clipboard.readText;
      clipboard.readText = () => global.__e2eClipboard;
    }, text);
    await resetAll();
    await emit(src.wcId, press('v', {meta: true}));
    const m = await waitModal(page, 'paste question');
    // A made-up answer id is ignored: nothing may be typed yet.
    await page.evaluate(() => window.electronAPI.confirmAnswer('forged-id', 1));
    await sleep(400);
    const early = await takeAll(ps4);
    const typedEarly = ps4.map((p) => typedText(early[p.id].log)).join('');
    await answerModal(page, 'Yapıştır');
    await sleep(1500);
    const got = await takeAll(ps4);
    const texts = ps4.map((p) => typedText(got[p.id].log));
    const native = (await dialogs(app)).filter((d) => d.buttons.includes('Yapıştır'));
    const ok = /2 satır/.test(m.message) && m.buttons[m.selected] === 'İptal' && !typedEarly && !native.length &&
      texts.every((t) => t === text);
    matrixRows.push({label: 'yapıştır (broadcast)', expected: text, texts: texts.slice(1), stuck: [], ok});
    return {ok, detail: `modal: ${m.message} (selected ${m.buttons[m.selected]}); before answer "${typedEarly}"; ` +
      `got ${JSON.stringify(texts)}`};
  });

  await check('7d2. a question queued behind the paste question stops the paste: nothing is typed', async () => {
    await resetAll();
    await emit(src.wcId, press('v', {meta: true}));
    const m = await waitModal(page, 'paste question');
    await clickMenu(app, ['View', 'Reload']); // queued behind it in the page
    await sleep(300);
    await answerModal(page, 'Yapıştır'); // the Reload question comes up at once
    const r = await waitModal(page, 'queued Reload question');
    await sleep(600);
    const during = await takeAll(ps4);
    await answerModal(page, 'Esc');
    await sleep(800);
    const after = await takeAll(ps4);
    const typed = ps4.map((p) => typedText(during[p.id].log) + typedText(after[p.id].log));
    const ok = /2 satır/.test(m.message) && /Reload/.test(r.title) && typed.every((t) => t === '');
    return {ok, detail: `paste "${m.message.slice(0, 22)}…", then "${r.title}"; typed ${JSON.stringify(typed)}`};
  });

  await check('7d3. 3-line paste question: fixed 420px box, blue action button (screenshot), Esc types nothing', async () => {
    await mainEval(app, (_, t) => { global.__e2eClipboard = t; }, 'echo bir\necho iki\necho üç');
    await resetAll();
    await emit(src.wcId, press('v', {meta: true}));
    const m = await waitModal(page, '3-line paste question');
    const box = await modalBox(page);
    shots.paste = await screenshot(app, 'modal-paste-3-lines');
    modalBoxes.paste = box;
    await answerModal(page, 'Esc');
    await sleep(400);
    const got = await takeAll(ps4);
    const typed = ps4.map((p) => typedText(got[p.id].log)).join('');
    return {ok: /3 satır/.test(m.message) && Math.abs(box.width - 420) < 1 && box.action === 'btn-primary' && !typed,
      detail: `"${m.message}"; box ${JSON.stringify(box)}`};
  });

  await check('7e. broadcast mode off: nothing is replayed', async () => {
    await page.click('#writeButton');
    await sleep(150);
    await resetAll();
    await emit(src.wcId, typeText('nope'));
    await sleep(300);
    const got = await takeAll(targets);
    const texts = targets.map((t) => typedText(got[t.id].log));
    return {ok: texts.every((t) => t === ''), detail: JSON.stringify(texts)};
  });
  await screenshot(app, 'broadcast');

  // ================= 7f. Cmd+V right-click paste (broadcast off)
  if (process.platform === 'darwin') {
    await check('7f. ⌘V in an SSH pane right-clicks (one line: no dialog; two lines: asks, Cancel = nothing)', async () => {
      const p = src;
      await mainEval(app,(_, t) => { global.__e2eClipboard = t; }, 'echo tek-satir');
      await inPane(page, p.id, 'window.__mouse = []');
      await emit(p.wcId, press('v', {meta: true}));
      await sleep(500);
      const m1 = await inPane(page, p.id, 'window.__mouse');
      const q1 = await modalState(page);
      await mainEval(app,(_, t) => { global.__e2eClipboard = t; }, 'a\nb');
      await inPane(page, p.id, 'window.__mouse = []');
      await emit(p.wcId, press('v', {meta: true}));
      const q2 = await answerModal(page, 'Esc');
      await sleep(400);
      const m2 = await inPane(page, p.id, 'window.__mouse');
      await mainEval(app,(_, t) => { global.__e2eClipboard = t; }, 'ls\n');
      await emit(p.wcId, press('v', {meta: true}));
      const q3 = await answerModal(page, 'Esc');
      const native = (await dialogs(app)).filter((d) => d.buttons.includes('Yapıştır'));
      const ok = m1.some((e) => e.type === 'right-down') && !q1 &&
        !m2.length && /2 satır/.test(q2.message) && /Enter ile bitiyor/.test(q3.message) && !native.length;
      return {ok, detail: `1 line: ${m1.length} mouse/${q1 ? 'asked' : 'no question'}; 2 lines: ${m2.length} mouse, ` +
        `"${q2.message}"; "ls\\n": "${q3.message}"`};
    });
    await check('7g. ⌘V in an RDP pane does nothing (no right-click, no dialog)', async () => {
      await page.evaluate(() => window.jQuery('#tree').jstree(true).search(''));
      const rdpId = Object.entries(fake.names).find(([, n]) => n === 'win-rdp-01')[0];
      await openConnection(page, rdpId);
      const ps = await waitPanesReady(page, 5);
      const rdp = ps.find((x) => x.title === 'win-rdp-01');
      await sleep(300);
      await mainEval(app,(_, t) => { global.__e2eClipboard = t; }, 'echo x');
      await inPane(page, rdp.id, 'window.__mouse = []');
      await emit(rdp.wcId, press('v', {meta: true}));
      await sleep(500);
      const m = await inPane(page, rdp.id, 'window.__mouse');
      const q = await modalState(page);
      await page.click(`#${rdp.id} .pane-btn-close`);
      await waitFor(async () => (await paneInfo(page)).length === 4, {what: '4 panes'});
      return {ok: !m.length && !q, detail: `${m.length} mouse, ${q ? 'asked' : 'no question'}`};
    });
  }
  await mainEval(app,({clipboard}) => { if (clipboard.__e2eOrig) clipboard.readText = clipboard.__e2eOrig; });

  // ================= text size (7c)
  await check('7h. text size: menu changes all panes, ↻ appears, ↻ reloads only that pane', async () => {
    const before = await loadIds(page);
    await clickMenu(app, ['View', 'Yazıyı küçült']);
    await sleep(200);
    const label = (await page.textContent('#textZoomButton')).trim();
    const ps = await paneInfo(page);
    const zooms = [];
    for (const p of ps) zooms.push(await page.evaluate((id) => document.querySelector(`#${id} webview`).getZoomFactor(), p.id));
    await page.click(`#${ps[0].id} .pane-btn-reload`);
    const asked = await answerModal(page, 'Yeniden bağlan');
    if (!/yeniden bağlanacak/.test(asked.message)) throw new Error('no reconnect confirmation');
    await waitFor(async () => {
      const id = await inPane(page, ps[0].id, 'window.__loadId').catch(() => null);
      return id && id !== before[ps[0].id];
    }, {what: 'pane reload'});
    await waitPanesReady(page, 4);
    const after = await loadIds(page);
    const reloaded = Object.keys(before).filter((id) => after[id] !== before[id]);
    const ps2 = await paneInfo(page);
    await clickMenu(app, ['View', 'Yazı boyutunu sıfırla']);
    await sleep(200);
    const reset = (await page.textContent('#textZoomButton')).trim();
    return {ok: label === 'Yazı %90' && zooms.every((z) => Math.abs(z - 0.9) < 0.001) &&
      ps.every((p) => p.reloadVisible) && reloaded.length === 1 && reloaded[0] === ps[0].id &&
      !ps2.find((p) => p.id === ps[0].id).reloadVisible && reset === 'Yazı %100',
    detail: `${label}, zooms=${zooms.join('/')}, reloaded=${reloaded}, reset=${reset}`};
  });
  marks = await loadIds(page);

  // ================= 11. stage 9b: modal keyboard, broadcast auto-focus, ⌘R
  await check('11a. modal: takes focus from the pane, İptal selected; Tab/Shift+Tab/←/→ move; ' +
    'no key reaches a pane; Esc / Enter on İptal change nothing; focus goes back to the pane', async () => {
    const target = (await paneInfo(page))[1];
    // Broadcast on, all selected: a key leaking into a pane would also be replayed.
    await page.click('#broadcastSelectAll');
    if (!(await page.evaluate(() => document.body.classList.contains('broadcast-on')))) await page.click('#writeButton');
    await page.evaluate((id) => document.querySelector(`#${id} webview`).focus(), target.id);
    const before = await focusedPane(page);
    await clickMenu(app, ['View', 'Tüm pane\'leri kapat']);
    const m = await waitModal(page, 'close-all question');
    const sel = async () => {
      const s = await modalState(page);
      return s.buttons[s.selected] + (s.focused === s.selected ? '' : '(not focused)');
    };
    const walk = [await sel()];
    for (const key of ['Tab', 'Tab', 'Shift+Tab', 'ArrowLeft', 'ArrowRight', 'ArrowLeft']) {
      await page.keyboard.press(key);
      walk.push(await sel());
    }
    const box = await modalBox(page);
    modalBoxes.closeAll = box;
    shots.closeAll = await screenshot(app, 'modal-close-all');
    await page.keyboard.type('xyz q'); // host keys: swallowed
    await resetAll();
    const inputs = typeText('abc');
    const prevented = await emit(target.wcId, inputs); // keys arriving at a pane: swallowed by main
    await sleep(300);
    const got = await takeAll(ps4);
    const leaked = ps4.map((p) => typedText(got[p.id].log)).join('');
    const still = await modalState(page);
    await page.keyboard.press('Escape');
    await waitModalGone(page, m.seq);
    const n1 = (await paneInfo(page)).length;
    const back = await focusedPane(page);
    await clickMenu(app, ['View', 'Tüm pane\'leri kapat']);
    const m2 = await waitModal(page);
    await page.keyboard.press('Enter'); // İptal is selected
    await waitModalGone(page, m2.seq);
    const n2 = (await paneInfo(page)).length;
    const keyDowns = inputs.filter((i) => i.type === 'keyDown').length;
    const ok = before === target.id && m.buttons.join() === 'İptal,Kapat' && box.action === 'btn-danger' &&
      Math.abs(box.width - 420) < 1 &&
      walk.join() === 'İptal,Kapat,İptal,Kapat,İptal,Kapat,İptal' && !!still && still.seq === m.seq &&
      prevented === keyDowns && !leaked && n1 === 4 && n2 === 4 && back === target.id;
    return {ok, detail: `box ${JSON.stringify(box)}; walk ${walk.join('>')}; pane keys swallowed ${prevented}/${keyDowns}, leaked "${leaked}"; ` +
      `panes ${n1}/${n2}; focus ${before} -> ${back}`};
  });

  await check('11b. broadcast on / Tümünü seç move keyboard focus to a selected pane', async () => {
    // auto-tile grid: geometric order = layout order
    const ordered = (await paneInfo(page)).sort((a, b) => (Math.round(a.y) - Math.round(b.y)) || (a.x - b.x));
    const [p0, p1, p2] = ordered;
    // Like a user: click the pane's title bar (focuses it and its webview).
    // A scripted webview.focus() alone fires no focus event while the test
    // window is not the active OS window.
    const focusOn = async (id) => {
      await page.click(`#${id} .pane-title`);
      await sleep(100);
    };
    const isOn = () => page.evaluate(() => document.body.classList.contains('broadcast-on'));
    const toggleMenu = async () => { await clickMenu(app, ['Pane', 'Toggle Broadcast']); await sleep(200); };
    const res = [];
    if (await isOn()) await page.click('#writeButton');
    await page.click('#broadcastClear');
    await page.click(`#${p2.id} .pane-btn-broadcast`);
    await page.click(`#${p1.id} .pane-btn-broadcast`);
    // a) focused pane not selected: first selected in layout order
    await focusOn(p0.id);
    await page.click('#writeButton');
    res.push(['a button, focused not selected', await focusedPane(page), p1.id]);
    // b) focused pane selected: it keeps the focus (⌘⇧I)
    await toggleMenu();
    await focusOn(p2.id);
    await toggleMenu();
    res.push(['b ⌘⇧I, focused selected', await focusedPane(page), p2.id]);
    // c) nothing selected: focus unchanged (⌘⇧I)
    await toggleMenu();
    await page.click('#broadcastClear');
    await focusOn(p0.id);
    await toggleMenu();
    res.push(['c ⌘⇧I, nothing selected', await focusedPane(page), p0.id]);
    await toggleMenu();
    // d) button, nothing selected: focus does not stay on the button
    await page.click('#writeButton');
    const onButton = await page.evaluate(() => !!document.activeElement && document.activeElement.id === 'writeButton');
    res.push(['d button, nothing selected', onButton ? 'button' : 'not on button', 'not on button']);
    await page.click('#writeButton');
    // e) Tümünü seç: the focused pane is now selected and keeps the focus
    await focusOn(p1.id);
    await page.click('#broadcastSelectAll');
    res.push(['e Tümünü seç', await focusedPane(page), p1.id]);
    // f) Tümünü seç with the focus outside the panes: the focused pane (p1) gets it
    await page.evaluate(() => document.getElementById('searchBox').focus());
    await page.click('#broadcastClear');
    await page.click('#broadcastSelectAll');
    res.push(['f Tümünü seç, focus in sidebar', await focusedPane(page), p1.id]);
    const bad = res.filter(([, got, want]) => got !== want);
    return {ok: !bad.length, detail: res.map(([n, got, want]) => `${n}: ${got}${got === want ? '' : ' (want ' + want + ')'}`).join('; ')};
  });

  await check('11c. ⌘R = Girişi yenile: asks first (Esc = nothing); Yenile = new login + new tree, ' +
    'sessions, layout and broadcast kept; green button asks the same', async () => {
    fake.tree.childConnections.push({name: 'added-later-01', identifier: '99', parentIdentifier: 'ROOT',
      protocol: 'ssh', attributes: {}, activeConnections: 0});
    const okLogins = () => fake.logins.filter((l) => l.ok).length;
    const before = await paneInfo(page);
    const loads = await loadIds(page);
    const bcastBefore = await page.evaluate(() => document.body.classList.contains('broadcast-on'));
    const had99 = await page.evaluate(() => !!document.getElementById('conn_99'));
    const l0 = okLogins();
    await clickMenu(app, ['View', 'Girişi yenile']);
    const q = await answerModal(page, 'Esc');
    await sleep(300);
    const l1 = okLogins();
    await clickMenu(app, ['View', 'Girişi yenile']);
    await answerModal(page, 'Yenile');
    await waitFor(() => page.evaluate(() => !!document.getElementById('conn_99')), {what: 'new connection in tree'});
    const l2 = okLogins();
    const after = await paneInfo(page);
    const loadsAfter = await loadIds(page);
    const reloaded = Object.keys(loads).filter((id) => loadsAfter[id] !== loads[id]);
    const near = (a, b) => Math.abs(a - b) < 1;
    const same = after.length === before.length && after.every((p, i) => p.id === before[i].id &&
      near(p.x, before[i].x) && near(p.y, before[i].y) && near(p.w, before[i].w) && near(p.h, before[i].h) &&
      p.bcast === before[i].bcast);
    const bcastAfter = await page.evaluate(() => document.body.classList.contains('broadcast-on'));
    await page.click('#refreshButton');
    const q2 = await answerModal(page, 'Esc');
    // Best effort: a real ⌘R key press in the page (the menu accelerator).
    let viaKey = 'no question';
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+R' : 'Control+R');
    await sleep(400);
    if (await modalState(page)) {
      viaKey = (await answerModal(page, 'Esc')).title;
    }
    const ok = /yeniden giriş yapılacak/.test(q.message) && /Açık oturumlar kapanmaz/.test(q.message) &&
      q.buttons[q.selected] === 'İptal' && l1 === l0 && l2 === l0 + 1 && !had99 && !reloaded.length && same &&
      bcastAfter === bcastBefore && q2.message === q.message;
    return {ok, detail: `logins ${l0}/${l1}/${l2}; new node: ${!had99}; reloaded ${reloaded.length}; layout kept ${same}; ` +
      `broadcast ${bcastBefore}->${bcastAfter}; green button asks: ${q2.message === q.message}; key ⌘R in page: ${viaKey}`};
  });

  await check('11d. ⌘R / ⌘⇧I typed in a pane with broadcast on are not replayed', async () => {
    await page.click('#broadcastSelectAll');
    if (!(await page.evaluate(() => document.body.classList.contains('broadcast-on')))) await page.click('#writeButton');
    await resetAll();
    await emit(src.wcId, [...press('r', {meta: true}), ...press('I', {meta: true, shift: true})]);
    await sleep(300);
    const got = await takeAll(targets);
    const texts = targets.map((t) => typedText(got[t.id].log));
    await page.click('#writeButton'); // off
    return {ok: texts.every((t) => t === ''), detail: JSON.stringify(texts)};
  });

  await check('11g. a key held while a modal closes: its auto-repeats are dropped until released', async () => {
    await page.click('#broadcastSelectAll');
    if (!(await page.evaluate(() => document.body.classList.contains('broadcast-on')))) await page.click('#writeButton');
    await clickMenu(app, ['View', 'Tüm pane\'leri kapat']);
    const q = await waitModal(page);
    // Close with the mouse: a real Esc release would (rightly) end the guard.
    await page.click('#app-modal-buttons button:first-child');
    await waitModalGone(page, q.seq);
    await resetAll();
    const repeat =Object.assign(base('keyDown', 'Enter'), {isAutoRepeat: true});
    const dropped = await emit(src.wcId, [repeat, repeat, repeat]);
    const passed = await emit(src.wcId, [base('keyUp', 'Enter'), ...press('x')]);
    await sleep(300);
    const got = await takeAll(targets);
    const texts = targets.map((t) => typedText(got[t.id].log));
    await page.click('#writeButton'); // off
    return {ok: dropped === 3 && passed === 0 && texts.every((t) => t === 'x'),
      detail: `repeats dropped ${dropped}/3, after release swallowed ${passed}; targets ${JSON.stringify(texts)}`};
  });
  marks = await loadIds(page);

  // ================= 9. network lock (before restart, while panes are open)
  await check('9a. pages cannot reach example.com (fetch/img), GA, GitHub or another port', async () => {
    const r = await inPane(page, src.id, 'window.__netProbe()');
    const reached = Object.entries(r).filter(([, v]) => v === 'reached');
    return {ok: !reached.length, detail: JSON.stringify(r)};
  });
  await check('9b. main window renderer cannot reach example.com', async () => {
    const r = await page.evaluate(async () => {
      try { await fetch('https://example.com/'); return 'reached'; } catch (e) { return 'blocked'; }
    });
    return r === 'blocked';
  });
  await check('9c. fake server saw only Guacamole paths', async () => {
    const bad = fake.requests.filter((q) => !/^\/guacamole(\/|$)|^\/favicon\.ico$/.test(q.path));
    const hosts = [...new Set(fake.requests.map((q) => q.host))];
    return {ok: !bad.length && hosts.every((h) => h === `127.0.0.1:${port}`), detail: `${fake.requests.length} requests, hosts ${hosts}`};
  });
  await check('9d. log: blocked hosts logged, analytics only "would have been sent", no secrets', async () => {
    const logFile = path.join(userData, 'logs', 'main.log');
    const text = await waitFor(() => fs.existsSync(logFile) && fs.readFileSync(logFile, 'utf8'), {what: 'log file'});
    const blocked = /egress: blocked example\.com/.test(text);
    const dry = /analytics: app_start would have been sent/.test(text);
    const secrets = [fake.PASSWORD, 'P@ss#Wörd1$', 'echo tek-satir', 'Ünlü İşçi'].filter((s) => text.includes(s));
    return {ok: blocked && dry && !secrets.length, detail: `blocked=${blocked}, analytics-dry=${dry}, secrets=${secrets.length}`};
  });

  // ================= 8. persistence
  await check('8a. close all asks, empties panes, broadcast off', async () => {
    await page.click('#broadcastSelectAll');
    await page.click('#writeButton');
    await clickMenu(app, ['View', 'Tüm pane\'leri kapat']);
    const asked = await answerModal(page, 'Kapat');
    await waitFor(async () => (await paneInfo(page)).length === 0, {what: 'no panes'});
    const label = (await page.textContent('#writeButton')).trim();
    const on = await page.evaluate(() => document.body.classList.contains('broadcast-on'));
    return {ok: !on && /0\/0/.test(label) && /^4 pane kapatılıp oturumları kesilecek\. Devam edilsin mi\?$/.test(asked.message),
      detail: `${label}; asked: ${asked.message}`};
  });
  await check('11e. no window.confirm and no native yes/no box except certificates', async () => {
    const c = await confirms(page);
    const all = await mainEval(app, () => global.__e2eDialogs.slice());
    const native = all.filter((d) => d.buttons.length > 1 && !d.buttons.includes('Bu sertifikaya güven'));
    return {ok: !c.length && !native.length, detail: `confirm: ${c.length}, native: ${native.map((d) => d.title)}`};
  });
  // open 3 for the saved layout
  for (const id of sshIds.slice(0, 3)) await openConnection(page, id);
  await waitPanesReady(page, 3);
  await page.click('#layout-presets button[data-rows="1"][data-cols="2"]').catch(() => {});
  await sleep(900); // debounced save
  await app.close();

  // Older versions saved the broadcast selection with the layout. Put one
  // back into the saved layout: restoring must ignore it.
  let savedHadNoSelection = false;
  {
    const cfgFile = path.join(userData, 'config.json');
    const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
    savedHadNoSelection = !!cfg.layout_last && !('broadcast' in cfg.layout_last);
    if (cfg.layout_last) cfg.layout_last.broadcast = Object.keys(cfg.layout_last.panes || {});
    fs.writeFileSync(cfgFile, JSON.stringify(cfg, null, '\t'));
  }

  // Broadcast mode on/off and the "Broadcast: n/m" counter.
  const broadcastUi = async (p) => ({
    on: await p.evaluate(() => document.body.classList.contains('broadcast-on')),
    label: (await p.textContent('#writeButton')).trim(),
  });

  ({app, page} = await launch(userData));
  await login(page, baseUrl, fake.PASSWORD);
  await waitFor(() => treeVisible(page), {what: 'tree after restart'});
  await check('8b. after restart "Son düzeni geri yükle" restores 3 panes, broadcast off, nothing selected', async () => {
    await page.waitForSelector('#restore-banner', {state: 'visible', timeout: 10000});
    await page.click('#restoreLayoutButton');
    const ps = await waitPanesReady(page, 3);
    const b = await broadcastUi(page);
    return {ok: savedHadNoSelection && !b.on && /0\/3/.test(b.label),
      detail: `${ps.map((p) => p.title).join(', ')}; saved without selection=${savedHadNoSelection}; ${b.label}, on=${b.on}`};
  });
  await check('8c. loading a layout while broadcasting turns broadcast off and clears the selection', async () => {
    await page.click('#broadcastSelectAll');
    if (!(await page.evaluate(() => document.body.classList.contains('broadcast-on')))) await page.click('#writeButton');
    const before = await broadcastUi(page);
    await page.click('#layoutsButton');
    await page.fill('#layoutName', 'e2e broadcast');
    await page.click('#layoutSaveButton');
    await sleep(300);
    await page.click('#layoutLoadButton');
    const load = await answerModal(page, 'Devam');
    await waitPanesReady(page, 3);
    const after = await broadcastUi(page);
    // a key typed now reaches only the focused pane
    const ps = await paneInfo(page);
    for (const p of ps) await inPane(page, p.id, 'window.__reset()');
    const focused = await focusedPane(page);
    const src = ps.find((p) => p.id === focused) || ps[0];
    await mainOnce(app, 'emit', {id: src.wcId, inputs: press('x'), gap: 0});
    await sleep(400);
    const typed = [];
    for (const p of ps) typed.push(typedText((await inPane(page, p.id, 'window.__take()')).log));
    const others = typed.filter((t, i) => ps[i].id !== src.id && t);
    await page.click('#layoutsButton');
    await page.selectOption('#layoutSelect', 'e2e broadcast');
    await page.click('#layoutDeleteButton');
    await answerModal(page, 'Sil');
    await sleep(300);
    // Delete leaves the panel open; close it so the next check starts closed.
    if (await page.isVisible('#layouts-panel')) await page.click('#layoutsButton');
    return {ok: before.on && /3\/3/.test(before.label) && /kapatılacak/.test(load.message) &&
      !after.on && /0\/3/.test(after.label) && ps.every((p) => !p.bcast) && !others.length,
    detail: `before: ${before.label} on=${before.on}; after load: ${after.label} on=${after.on}, ` +
      `marked ${ps.filter((p) => p.bcast).length}; ` +
      `other panes got "${others.join('')}"`};
  });
  await check('8d. named layout: save, load, delete', async () => {
    await page.click('#layoutsButton');
    await page.fill('#layoutName', 'e2e 3 pane');
    await page.click('#layoutSaveButton');
    await sleep(300);
    const opts = await page.evaluate(() => [...document.querySelectorAll('#layoutSelect option')].map((o) => o.value));
    // same name again: asks to overwrite; Esc keeps it and the focus goes back to the pane
    await page.fill('#layoutName', 'e2e 3 pane');
    await page.click('#layoutSaveButton');
    const over = await answerModal(page, 'Esc');
    const backInPane = !!(await focusedPane(page));
    // load with 3 panes open: asks first
    await page.click('#layoutLoadButton');
    const load = await answerModal(page, 'Devam');
    const ps = await waitPanesReady(page, 3);
    await page.click('#layoutsButton');
    await page.selectOption('#layoutSelect', 'e2e 3 pane');
    await page.click('#layoutDeleteButton');
    const del = await answerModal(page, 'Sil');
    await sleep(300);
    const after = await page.evaluate(() => [...document.querySelectorAll('#layoutSelect option')].map((o) => o.value));
    return {ok: opts.includes('e2e 3 pane') && /zaten var/.test(over.message) && backInPane &&
      /kapatılacak/.test(load.message) && ps.length === 3 && /silinsin mi/.test(del.message) && !after.includes('e2e 3 pane'),
    detail: `saved=${opts.includes('e2e 3 pane')}, overwrite asked=${/zaten var/.test(over.message)} (focus back in a pane ${backInPane}), ` +
      `load asked=${/kapatılacak/.test(load.message)}, deleted=${!after.includes('e2e 3 pane')}`};
  });
  await check('11f. no window.confirm after restart either', async () => {
    const c = await confirms(page);
    return {ok: !c.length, detail: `confirm: ${c.length}`};
  });
  // Last in this session: after a page-started navigation (even a blocked
  // one) Playwright's page.click no longer works, so only keys / evaluate here.
  await check('11h. a blocked main-window navigation (like a dropped link) keeps the questions working', async () => {
    const ps = await paneInfo(page);
    await page.click('#broadcastSelectAll');
    if (!(await page.evaluate(() => document.body.classList.contains('broadcast-on')))) await page.click('#writeButton');
    await mainEval(app, ({clipboard}) => { clipboard.readText = () => 'echo a\necho b'; });
    const url0 = await page.evaluate(() => location.href);
    await page.evaluate(() => { location.href = 'https://example.com/'; });
    await sleep(600);
    const url1 = await page.evaluate(() => location.href);
    for (const p of ps) await inPane(page, p.id, 'window.__reset()');
    await mainOnce(app, 'emit', {id: ps[0].wcId, inputs: press('v', {meta: true}), gap: 0});
    const m = await waitModal(page, 'paste question after the blocked navigation');
    await answerModal(page, 'Esc');
    await sleep(400);
    let typed = '';
    for (const p of ps) typed += typedText((await inPane(page, p.id, 'window.__take()')).log);
    return {ok: url1 === url0 && /2 satır/.test(m.message) && !typed,
      detail: `stayed on index.html: ${url1 === url0}; then asked "${m.message.slice(0, 22)}…"; typed "${typed}"`};
  });
  await screenshot(app, 'restored');
  await app.close();
  await fake.close();

  // ================= 10. TLS: self-signed, pin, changed certificate
  await tlsScenario();

  // ------------------------------------------------------------------ report
  writeReport();
}

function makeCert(dir, name) {
  const key = path.join(dir, `${name}.key`);
  const cert = path.join(dir, `${name}.crt`);
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert,
    '-days', '2', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1'], {stdio: 'ignore'});
  const out = {key: fs.readFileSync(key, 'utf8'), cert: fs.readFileSync(cert, 'utf8')};
  // Kept in memory only: the files go away at once.
  fs.rmSync(key, {force: true});
  fs.rmSync(cert, {force: true});
  return out;
}

async function tlsScenario() {
  const certDir = path.join(TMP, 'certs');
  fs.mkdirSync(certDir);
  let c1;
  let c2;
  try {
    c1 = makeCert(certDir, 'one');
    c2 = makeCert(certDir, 'two');
  } catch (e) {
    record('10. TLS certificates generated (openssl)', false, e.message);
    return;
  }
  const userData = path.join(TMP, 'userData-tls');
  const s1 = createFakeGuacamole({tls: c1});
  const {port, baseUrl} = await s1.listen();
  let {app, page} = await launch(userData);

  await check('10a. self-signed: trust dialog shows the fingerprint; trusting pins it and logs in', async () => {
    await login(page, baseUrl, s1.PASSWORD);
    await waitFor(() => treeVisible(page), {timeout: 30000, what: 'tree over https'});
    const ds = await dialogs(app);
    const trust = ds.find((d) => d.buttons.includes('Bu sertifikaya güven'));
    const cfg = JSON.parse(fs.readFileSync(path.join(userData, 'config.json'), 'utf8'));
    const pins = cfg.cert_pins || [];
    return {ok: !!trust && /[0-9A-F]{2}(:[0-9A-F]{2}){31}/i.test(trust.detail + trust.message) &&
      pins.some((p) => p.host === '127.0.0.1'), detail: `pins=${pins.map((p) => p.host)}`};
  });
  await check('10b. pinned server: webview session loads over https', async () => {
    await page.evaluate(() => window.jQuery('#tree').jstree(true).open_all());
    await sleep(200);
    await page.click('#conn_1_anchor');
    const ps = await waitPanesReady(page, 1);
    return {detail: ps[0].title};
  });
  await screenshot(app, 'tls-pinned');
  await app.close();
  await s1.close();

  const s2 = createFakeGuacamole({tls: c2});
  await s2.listen(port);
  ({app, page} = await launch(userData));
  await check('10c. changed certificate: login refused with "değişti" warning, no trust offered', async () => {
    await login(page, baseUrl, s2.PASSWORD);
    const msg = await waitFor(() => page.evaluate(() => document.getElementById('error-message').textContent),
      {timeout: 30000, what: 'error'});
    const ds = await dialogs(app);
    const offered = ds.some((d) => d.buttons.includes('Bu sertifikaya güven'));
    const warned = ds.some((d) => /değişti/.test(d.title + d.message));
    return {ok: /değişti/.test(msg) && warned && !offered && !(await treeVisible(page)),
      detail: msg.split('\n')[0]};
  });
  await screenshot(app, 'tls-changed');
  await app.close();
  await s2.close();
}

function writeReport() {
  const pass = steps.filter((s) => s.ok).length;
  const lines = [];
  lines.push(`# E2E report (${new Date().toISOString()})`, '');
  lines.push(`${pass}/${steps.length} passed`, '');
  lines.push('| # | Step | Result | Detail |', '|---|---|---|---|');
  steps.forEach((s, i) => lines.push(`| ${i + 1} | ${s.name} | ${s.ok ? 'PASS' : 'FAIL'} | ${String(s.detail).replace(/\|/g, '\\|')} |`));
  lines.push('', '## Broadcast character matrix (source → targets)', '');
  lines.push('| Case | Source (expected) | Target B | Target C | Target D | Stuck keys | Result |', '|---|---|---|---|---|---|---|');
  const show = (t) => '`' + JSON.stringify(t).slice(1, -1).replace(/\|/g, '\\|').replace(/`/g, '\\`') + '`';
  matrixRows.forEach((r) => lines.push(`| ${r.label} | ${show(r.expected)} | ${r.texts.map(show).join(' | ')} | ${
    r.stuck.filter(Boolean).join('; ') || '-'} | ${r.ok ? 'PASS' : 'FAIL'} |`));
  const file = path.join(ARTIFACTS, 'e2e-report.md');
  fs.writeFileSync(file, lines.join('\n') + '\n');
  console.log(`\n${pass}/${steps.length} passed. Report: ${file}`);
}

main()
  .catch((e) => {
    record('runner', false, e && e.stack ? e.stack.split('\n').slice(0, 3).join(' ') : String(e));
    writeReport();
  })
  .finally(() => {
    try { fs.rmSync(TMP, {recursive: true, force: true}); } catch (e) { /* ignore */ }
    const failed = steps.some((s) => !s.ok);
    process.exitCode = failed ? 1 : 0;
    setTimeout(() => process.exit(process.exitCode), 500);
  });
