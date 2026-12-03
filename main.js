const {app, BrowserWindow, ipcMain, webContents, dialog, Menu, clipboard, session, safeStorage, shell} = require('electron');
const {eventsFor, textToEvents, inputSig, acceleratorSig} = require('./broadcast-keys');
const {sendEvent} = require('./analytics');
const {createEgress, parseGuacUrl, githubReleasesUrl} = require('./egress');
const {isNewer, shouldCheck, isSafeReleaseUrl} = require('./update-check');
const {fingerprintOfPem, fromElectronFingerprint, addPin, decideUntrusted, rememberCaValidHost, hostInList, certFacts,
  normalizeHost} = require('./cert-pin');
const TextZoom = require('./text-zoom');
const {pasteWarning} = require('./paste-guard');

const path = require('path');
const crypto = require('crypto');

// Dev (npm start) must never share userData with the installed app:
// electron-store config.json and the persist:guacamole session live there.
// Must run before electron-store is imported and before app 'ready'.
if (!app.isPackaged) {
  app.setPath('userData', path.join(app.getPath('appData'), 'guacamole-client-dev'));
}

const log = require('electron-log');
// Dev logs go to their own folder (macOS: ~/Library/Logs/guacamole-client-dev/,
// elsewhere <appData>/guacamole-client-dev/logs/), never into the installed
// app's main.log. Packaged builds keep electron-log's default path.
if (!app.isPackaged) {
  log.transports.file.resolvePathFn = (vars) =>
    path.join(vars.libraryTemplate.replace('{appName}', 'guacamole-client-dev'), vars.fileName);
}
const os_info = require('os');

const nativeimage = require('electron').nativeImage;
const iconf = nativeimage.createFromPath(path.join(__dirname, 'ext/img/guacamole_client_icon_512x512.png'));

let mainWindow;

if (process.platform === 'darwin' && app.dock) {
  app.dock.setIcon(iconf);
}

let store;
const storeReady = (async () => {
  const {default: Store} = await import('electron-store');
  store = new Store();
  return store;
})();

// ====================== network lock (egress allowlist) ======================
// Every session gets a webRequest filter (see guardSession). Allowed: local
// schemes, the Guacamole origin from the last login, and GA collect / the
// GitHub releases/latest URL below — those two only in the default session,
// only without a webContents (not a page, worker or webview) AND only with a
// single-use permit for the exact URL that safeFetch issues right before it
// fetches (max 10 s). Everything else is cancelled and logged by host.
// Main-process requests use safeFetch (Electron net / session.fetch, the
// Chromium network stack); Node http/https/axios are not used anywhere.

const REPO = 'hamitugur/guacamole-client';
const RELEASES_URL = githubReleasesUrl(REPO);
const egress = createEgress({releasesUrl: RELEASES_URL});
let guacHostname = null; // hostname of the Guacamole server being used / tried

function setGuacTarget(parsed) {
  if (parsed) {
    egress.setGuacUrl(parsed.baseUrl);
    // Chromium reports IPv6 hosts without brackets.
    guacHostname = normalizeHost(new URL(parsed.origin).hostname);
  } else {
    egress.clearGuacUrl();
    guacHostname = null;
  }
}

function blockedError(url) {
  const host = egress.recordBlocked(url);
  log.warn(`egress: blocked ${host} (main process)`);
  return new Error(`Ağ kilidi bu bağlantıyı engelledi: ${host}`);
}

/** fetch from the main process, checked against the lock first. Redirects are refused. */
function safeFetch(url, init = {}, ses = session.defaultSession) {
  if (egress.isMainOnlyTarget(url)) {
    if (ses !== session.defaultSession) return Promise.reject(blockedError(url));
    egress.grant(url); // consumed by onBeforeRequest for this exact URL
  } else if (!egress.check(url).allowed) {
    return Promise.reject(blockedError(url));
  }
  return ses.fetch(url, Object.assign({redirect: 'error'}, init));
}

const guardedSessions = new WeakSet();
const interactiveSessions = new WeakSet(); // login probes: may ask the user to trust a certificate

function guardSession(ses) {
  if (!ses || guardedSessions.has(ses)) return;
  guardedSessions.add(ses);
  ses.webRequest.onBeforeRequest((details, callback) => {
    // A missing webContentsId alone is not proof (service workers, preconnect):
    // the permit check in egress.check is what actually gates GA / GitHub.
    const fromMain = ses === session.defaultSession &&
      (details.webContentsId === undefined || details.webContentsId === null);
    if (egress.check(details.url, {fromMain}).allowed) return callback({});
    const host = egress.recordBlocked(details.url);
    log.warn(`egress: blocked ${host} (${details.resourceType || '?'}, ${fromMain ? 'main' : 'page'})`);
    callback({cancel: true});
  });
  ses.setCertificateVerifyProc(verifyProc(ses));
  // Permissions (camera, microphone, location, notifications, external
  // protocols, ...) are not network requests, so the lock above does not see
  // them. Electron grants everything by default: deny all, except the
  // clipboard for the Guacamole page in the webview session.
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    const ok = permissionAllowed(ses, permission, details && details.requestingUrl);
    if (!ok) log.warn(`permission: denied ${permission}`);
    callback(ok);
  });
  ses.setPermissionCheckHandler((wc, permission, requestingOrigin) =>
    permissionAllowed(ses, permission, requestingOrigin));
}

const GUAC_PERMISSIONS = new Set(['clipboard-read', 'clipboard-sanitized-write']);
function permissionAllowed(ses, permission, url) {
  return ses === session.fromPartition('persist:guacamole') && GUAC_PERMISSIONS.has(permission) &&
    egress.check(url || '').reason === 'guacamole';
}

// Sessions created later (webview partitions, login probes) are locked too.
app.on('session-created', guardSession);

// ============================== TLS / pinning ==============================
// Standard Chromium verification is always the first answer (-3 = "use
// Chromium's result"). When it fails, cert-pin.decideUntrusted decides, in
// this order: the host must be the current Guacamole host; then a pin for it
// must match; and only an unknown-issuer error (self-signed) can ever be
// overridden. A host once seen with a CA-valid certificate (ca_valid_hosts)
// or with a pin that no longer matches is reported as "changed" and the user
// is never offered to trust it. A pin is created only after the user confirms
// the fingerprint in a dialog during login. Chromium caches the verdict per
// session, so every login attempt uses a fresh in-memory probe session.

const CERT_PINS = 'cert_pins';
const CA_VALID_HOSTS = 'ca_valid_hosts';

const DECISION_TEXT = {
  'not-guacamole-host': 'Bu sunucu giriş yapılan Guacamole sunucusu değil.',
  'no-fingerprint': 'Sertifikanın parmak izi okunamadı.',
  'not-overridable': 'Bu sertifika hatası (süresi dolmuş, ad uyuşmazlığı, iptal vb.) kabul edilemez.',
  'name-mismatch': 'Sertifika bu sunucu adı için verilmemiş; kabul edilemez.',
  'date-invalid': 'Sertifikanın süresi dolmuş ya da henüz geçerli değil; kabul edilemez.',
  'not-interactive': 'Bu sertifikaya güvenilmemiş; önce giriş ekranından onaylanmalı.',
  'pin-mismatch': 'Sertifika, sabitlenen sertifikadan farklı.',
  'was-ca-valid': 'Bu sunucu daha önce geçerli (CA imzalı) bir sertifika kullanıyordu.',
  'unknown-issuer': 'Sertifikayı tanınan bir kuruluş imzalamamış (self-signed olabilir).',
  'rejected-by-user': 'Sertifikaya güvenilmedi.',
};
const lastCertFailure = new Map(); // hostname -> info (for the login error message)
const pendingTrust = new Map(); // host|fp -> Promise<boolean>
const certChangedShown = new Map(); // host|fp -> time
let trustDialogsOpen = 0;

function certFingerprint(cert) {
  try {
    return fingerprintOfPem(cert.data);
  } catch (e) {
    return fromElectronFingerprint(cert && cert.fingerprint);
  }
}

function fmtDate(sec) {
  return typeof sec === 'number' ? new Date(sec * 1000).toISOString().slice(0, 10) : '?';
}

function certDetail(info) {
  return [
    `Sunucu: ${info.host}`,
    `Sebep: ${info.reason}${info.decision && DECISION_TEXT[info.decision] ? ' — ' + DECISION_TEXT[info.decision] : ''}`,
    `Konu: ${info.subject}`,
    `Düzenleyen: ${info.issuer}`,
    `Geçerlilik: ${info.validFrom} – ${info.validTo}`,
    `SHA-256: ${info.fingerprint || '?'}`,
  ].join('\n');
}

async function rememberCaValid(hostname) {
  await storeReady;
  const list = store.get(CA_VALID_HOSTS);
  if (!hostInList(list, hostname)) store.set(CA_VALID_HOSTS, rememberCaValidHost(list, hostname));
}

function verifyProc(ses) {
  return (request, callback) => {
    if (request.verificationResult === 'net::OK') {
      const host = String(request.hostname || '').toLowerCase();
      if (host && host === guacHostname) {
        rememberCaValid(host).catch((e) => log.warn(`tls: could not record ${host} (${e && e.message})`));
      }
      return callback(-3);
    }
    handleUntrusted(ses, request).then(callback, (err) => {
      log.error(`tls: verify failed for ${request.hostname}: ${err && err.message}`);
      callback(-2);
    });
  };
}

function certInfo(hostname, error, cert) {
  const c = cert || {};
  const facts = certFacts(c.data, hostname);
  return {
    nameOk: facts.nameOk,
    dateOk: facts.dateOk,
    host: String(hostname || '').toLowerCase(),
    reason: error,
    subject: c.subjectName || '?',
    issuer: c.issuerName || '?',
    validFrom: fmtDate(c.validStart),
    validTo: fmtDate(c.validExpiry),
    fingerprint: certFingerprint(c),
  };
}

function decide(info, interactive) {
  return decideUntrusted({
    host: info.host,
    guacHost: guacHostname,
    error: info.reason,
    fingerprint: info.fingerprint,
    nameOk: info.nameOk,
    dateOk: info.dateOk,
    pins: store.get(CERT_PINS),
    caValidHosts: store.get(CA_VALID_HOSTS),
    interactive,
  });
}

async function handleUntrusted(ses, request) {
  await storeReady;
  const info = certInfo(request.hostname, request.verificationResult, request.certificate);
  const d = decide(info, interactiveSessions.has(ses));
  info.decision = d.reason;
  lastCertFailure.set(info.host, Object.assign({time: Date.now()}, info));

  if (d.action === 'accept') return 0;
  if (d.action === 'changed') {
    log.warn(`tls: certificate changed for ${info.host} (${d.reason})`);
    warnCertChanged(info);
    return -2;
  }
  if (d.action !== 'ask') {
    log.warn(`tls: rejected ${info.host} (${info.reason}, ${d.reason})`);
    return -2;
  }
  const key = `${info.host}|${info.fingerprint}`;
  if (!pendingTrust.has(key)) {
    pendingTrust.set(key, askTrust(info).finally(() => pendingTrust.delete(key)));
  }
  if (!(await pendingTrust.get(key))) {
    info.decision = 'rejected-by-user';
    lastCertFailure.set(info.host, Object.assign({time: Date.now()}, info));
    return -2;
  }
  // The target may have changed while the dialog was open.
  if (info.host !== guacHostname || !interactiveSessions.has(ses)) {
    log.warn(`tls: trust for ${info.host} ignored (login target changed)`);
    return -2;
  }
  store.set(CERT_PINS, addPin(store.get(CERT_PINS), {
    host: info.host, fingerprint: info.fingerprint, subject: info.subject, issuer: info.issuer, addedAt: Date.now(),
  }));
  log.info(`tls: pinned certificate for ${info.host}`);
  return 0;
}

async function askTrust(info) {
  trustDialogsOpen++;
  try {
    const opts = {
      type: 'warning',
      title: 'Sertifika doğrulanamadı',
      message: `${info.host} sunucusunun sertifikası doğrulanamadı.`,
      detail: certDetail(info) + '\n\nParmak izini sunucu yöneticisinden teyit ettiysen bu sunucu için ' +
        'yalnızca bu sertifikaya güvenebilirsin. Sertifika değişirse bağlantı reddedilir.',
      buttons: ['İptal', 'Bu sertifikaya güven'],
      defaultId: 0,
      cancelId: 0,
      icon: iconf,
    };
    const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
    const {response} = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts);
    return response === 1;
  } finally {
    trustDialogsOpen--;
  }
}

function warnCertChanged(info) {
  const key = `${info.host}|${info.fingerprint}`;
  const last = certChangedShown.get(key) || 0;
  if (Date.now() - last < 60000) return;
  certChangedShown.set(key, Date.now());
  dialog.showMessageBox({
    type: 'error',
    title: 'Sertifika geçersiz veya değişti',
    message: `${info.host} sunucusunun sertifikası geçersiz veya beklenmedik şekilde değişti. Bağlantı reddedildi.`,
    detail: certDetail(info) + '\n\nBağlı olduğun ağı kontrol et (araya giren bir proxy ya da saldırı olabilir). ' +
      'Sertifikanın gerçekten değiştiğini sunucu yöneticisinden teyit ettiysen View > Sabitlenmiş sertifikaları ' +
      'temizle… ile kayıtları silip uygulamayı yeniden başlat ve tekrar giriş yap.',
    buttons: ['Tamam'],
    icon: iconf,
  }).catch(() => {});
}

// Webviews: same decision, never interactive. Accepted only for the current
// Guacamole host with a matching pin and an unknown-issuer error.
app.on('certificate-error', (event, wc, url, error, certificate, callback) => {
  let host = null;
  try { host = normalizeHost(new URL(url).hostname); } catch (e) { /* ignore */ }
  if (store && host) {
    const d = decide(certInfo(host, error, certificate), false);
    if (d.action === 'accept') {
      event.preventDefault();
      callback(true);
      return;
    }
    log.warn(`tls: certificate-error ${error} for ${host} (${d.reason})`);
  } else {
    log.warn(`tls: certificate-error ${error} for ${host || '?'}`);
  }
  callback(false);
});

let probeSeq = 0;
function newProbeSession() {
  const ses = session.fromPartition(`login-probe-${++probeSeq}`); // in memory, fresh verdict cache
  interactiveSessions.add(ses);
  guardSession(ses);
  return ses;
}

// A probe that is no longer used: no more trust dialogs, drop its data.
function retireProbeSession(ses) {
  if (!ses) return;
  interactiveSessions.delete(ses);
  ses.clearStorageData().catch(() => {});
  ses.clearCache().catch(() => {});
}

/** Abort after `ms`, but never while a certificate dialog is open (then `ms` again). */
function deadline(ms) {
  const ctrl = new AbortController();
  let waited = false;
  let timer;
  const tick = () => {
    if (trustDialogsOpen > 0) { waited = true; timer = setTimeout(tick, 1000); return; }
    if (waited) { waited = false; timer = setTimeout(tick, ms); return; }
    ctrl.abort(new Error('Zaman aşımı'));
  };
  timer = setTimeout(tick, ms);
  return {signal: ctrl.signal, done: () => clearTimeout(timer)};
}

// ============================ saved password ============================
// Only an encrypted copy is stored (safeStorage = macOS Keychain key), under
// 'password_enc'. The password never goes back to the renderer.

const PASSWORD_ENC = 'password_enc';

function canEncrypt() {
  try {
    if (!safeStorage.isEncryptionAvailable()) return false;
    if (process.platform === 'linux' && safeStorage.getSelectedStorageBackend &&
      safeStorage.getSelectedStorageBackend() === 'basic_text') return false;
    return true;
  } catch (e) {
    return false;
  }
}

function savePassword(password) {
  if (!canEncrypt()) {
    store.delete(PASSWORD_ENC);
    return false;
  }
  store.set(PASSWORD_ENC, safeStorage.encryptString(password).toString('base64'));
  return true;
}

function readSavedPassword() {
  const enc = store.get(PASSWORD_ENC);
  if (typeof enc !== 'string' || !enc || !canEncrypt()) return null;
  try {
    return safeStorage.decryptString(Buffer.from(enc, 'base64'));
  } catch (e) {
    log.warn('password: saved password could not be decrypted');
    return null;
  }
}

// Old versions stored the password in plain text under 'password'.
function migratePlaintextPassword() {
  if (!store.has('password')) return;
  const plain = store.get('password');
  if (typeof plain === 'string' && plain) {
    try {
      if (savePassword(plain)) log.info('password: plain-text password moved to encrypted storage');
      else log.warn('password: encryption unavailable, plain-text password deleted without saving');
    } catch (e) {
      log.warn('password: migration failed, plain-text password deleted');
    }
  }
  store.delete('password');
}

// ============================ Guacamole login ============================

let activeLogin = null; // {parsed, username, password, type, ses, token} — main process only

const TYPE_RE = /^[A-Za-z0-9_-]{1,64}$/;

function str(v, max = 1000) {
  return typeof v === 'string' ? v.slice(0, max) : '';
}

function certFailureMessage(hostname) {
  const f = lastCertFailure.get(hostname);
  if (!f || Date.now() - f.time > 120000) return null;
  const changed = f.decision === 'pin-mismatch' || f.decision === 'was-ca-valid';
  return (changed ? 'Sertifika geçersiz veya değişti.\n' : 'Sertifika doğrulanamadı.\n') + certDetail(f);
}

// The caller owns `ses` (newProbeSession) and retires it if it is not kept.
async function requestToken(parsed, username, password, ses) {
  const hostname = normalizeHost(new URL(parsed.origin).hostname);
  lastCertFailure.delete(hostname);
  const dl = deadline(20000);
  let res;
  try {
    res = await safeFetch(`${parsed.baseUrl}/api/tokens`, {
      method: 'POST',
      headers: {'Content-Type': 'application/x-www-form-urlencoded'},
      body: new URLSearchParams({username, password}).toString(),
      signal: dl.signal,
    }, ses);
  } catch (err) {
    const certMsg = certFailureMessage(hostname);
    const msg = certMsg || `Sunucuya bağlanılamadı (${(err && err.message) || 'bilinmeyen hata'})`;
    log.warn(`login: ${hostname} unreachable (${certMsg ? 'certificate' : err && err.message})`);
    throw new Error(msg);
  } finally {
    dl.done();
  }
  let body = null;
  try { body = await res.json(); } catch (e) { /* not JSON */ }
  if (!res.ok || !body || typeof body.authToken !== 'string') {
    const serverMsg = body && typeof body.message === 'string' ? body.message.slice(0, 200) : '';
    log.warn(`login: ${hostname} refused (HTTP ${res.status})`);
    throw new Error(serverMsg || `Giriş başarısız (HTTP ${res.status})`);
  }
  return body.authToken;
}

// Logins run one at a time: the lock target, guacHostname and activeLogin
// must never be changed by two attempts at once.
let loginQueue = Promise.resolve();
function login(parsed, username, password, type) {
  const run = loginQueue.then(() => loginNow(parsed, username, password, type));
  loginQueue = run.catch(() => {});
  return run;
}

async function loginNow(parsed, username, password, type) {
  const previous = activeLogin;
  setGuacTarget(parsed);
  const ses = newProbeSession();
  try {
    const token = await requestToken(parsed, username, password, ses);
    interactiveSessions.delete(ses); // trust dialogs only during the login request itself
    activeLogin = {parsed, username, password, type, ses, token};
    if (previous && previous.ses !== ses) retireProbeSession(previous.ses);
    return activeLogin;
  } catch (err) {
    retireProbeSession(ses);
    setGuacTarget(previous ? previous.parsed : null);
    throw err;
  }
}

function isMainWindowSender(event) {
  return !!(mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents &&
    event.senderFrame && String(event.senderFrame.url).startsWith('file://'));
}

function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!isMainWindowSender(event)) throw new Error('not allowed');
    return fn(event, ...args);
  });
}

handle('get-login-info', async () => {
  await storeReady;
  const canStorePassword = canEncrypt();
  return {
    url: str(store.get('url')),
    username: str(store.get('username')),
    type: str(store.get('type')),
    save: !!store.get('save'),
    hasPassword: canStorePassword && typeof store.get(PASSWORD_ENC) === 'string',
    canStorePassword,
  };
});

handle('guacamole-login', async (_, credentials) => {
  await storeReady;
  const c = credentials || {};
  const parsed = parseGuacUrl(str(c.url));
  const username = str(c.username, 256);
  const type = TYPE_RE.test(str(c.type)) ? c.type : 'mysql';
  const save = !!c.save;
  let password = str(c.password, 4096);
  const typedPassword = !!password;
  if (!typedPassword) {
    // Use the saved password only for the same server and user it was saved for.
    const savedUrl = str(store.get('url'));
    let sameServer = false;
    try { sameServer = !!savedUrl && parseGuacUrl(savedUrl).baseUrl === parsed.baseUrl; } catch (e) { /* ignore */ }
    const saved = sameServer && str(store.get('username')) === username ? readSavedPassword() : null;
    if (!saved) throw new Error('Parola gerekli');
    password = saved;
  }

  const session_ = await login(parsed, username, password, type);

  if (save) {
    store.set('url', parsed.baseUrl);
    store.set('username', username);
    store.set('type', type);
    store.set('save', true);
    if (typedPassword) {
      try {
        if (!savePassword(password)) log.warn('password: encryption unavailable, password not saved');
      } catch (e) {
        log.warn('password: could not be saved');
      }
    }
  } else {
    store.set('save', false);
    store.delete(PASSWORD_ENC);
  }
  return {
    token: session_.token,
    baseUrl: parsed.baseUrl,
    type,
    hasPassword: typeof store.get(PASSWORD_ENC) === 'string',
  };
});

handle('guacamole-relogin', async () => {
  if (!activeLogin) throw new Error('Önce giriş yapın');
  const {parsed, username, password, type} = activeLogin;
  const next = await login(parsed, username, password, type);
  return {token: next.token, baseUrl: parsed.baseUrl, type};
});

handle('clear-saved-password', async () => {
  await storeReady;
  store.delete(PASSWORD_ENC);
  store.delete('password');
  return {hasPassword: false};
});

handle('get-connection-groups', async () => {
  if (!activeLogin) throw new Error('Önce giriş yapın');
  const {parsed, type, ses, token} = activeLogin;
  const url = `${parsed.baseUrl}/api/session/data/${encodeURIComponent(type)}/connectionGroups/ROOT/tree`;
  let res;
  try {
    res = await safeFetch(url, {headers: {'Guacamole-Token': token}, signal: AbortSignal.timeout(20000)}, ses);
  } catch (err) {
    throw new Error(`Bağlantı listesi alınamadı (${(err && err.message) || 'bilinmeyen hata'})`);
  }
  let body = null;
  try { body = await res.json(); } catch (e) { /* not JSON */ }
  if (!res.ok || !body || typeof body !== 'object') {
    const serverMsg = body && typeof body.message === 'string' ? body.message.slice(0, 200) : '';
    throw new Error(serverMsg || `Bağlantı listesi alınamadı (HTTP ${res.status})`);
  }
  return Object.values(body);
});

// Only layout / UI state goes through the generic store API.
const RENDERER_KEYS = new Set(['layout_last', 'ui_sidebar', 'layouts_named', 'ui_zoom']);
function checkKey(key) {
  if (!RENDERER_KEYS.has(key)) throw new Error('not allowed');
}

handle('store-get', async (_, key) => {
  checkKey(key);
  await storeReady;
  const value = store.get(key);
  if (key === 'ui_zoom' && !TextZoom.isValid(value)) return TextZoom.DEFAULT;
  return value;
});

handle('store-set', async (_, key, value) => {
  checkKey(key);
  if (key === 'ui_zoom' && !TextZoom.isValid(value)) throw new Error('invalid zoom');
  await storeReady;
  store.set(key, value);
});

handle('store-delete', async (_, key) => {
  checkKey(key);
  await storeReady;
  store.delete(key);
});

const POPUP_TYPES = new Set(['none', 'info', 'error', 'question', 'warning']);
handle('popup', async (_, data) => {
  const d = data || {};
  dialog.showMessageBox(mainWindow, {
    type: POPUP_TYPES.has(d.type) ? d.type : 'info',
    title: str(d.title, 200),
    message: str(d.message, 2000),
    buttons: ['OK'],
  });
});

handle('send-a-event', async () => {
  await storeReady;
  let user_id = store.get('client_id');
  if (!user_id) {
    user_id = crypto.randomUUID();
    store.set('client_id', user_id);
  }
  sendEvent('app_start', {
    app_version: app.getVersion(),
    os: process.platform,
    client: user_id,
    user: store.get('username'),
    hostname: os_info.hostname(),
    platform: os_info.platform(),
    release: os_info.release(),
    arch: os_info.arch(),
  }, safeFetch);
});

// ============================== update check ==============================
// Weekly, notice only: no download, no install, no dialog on any error.

const UPDATE_LAST_CHECK = 'update_last_check';
const DAY_MS = 24 * 60 * 60 * 1000;
let updateCheckRunning = false;

async function checkForUpdate() {
  if (!app.isPackaged && process.env.GUAC_UPDATE_CHECK_DEV !== '1') return;
  if (updateCheckRunning) return;
  updateCheckRunning = true;
  try {
    await storeReady;
    if (!shouldCheck(store.get(UPDATE_LAST_CHECK), Date.now())) return;
    const res = await safeFetch(RELEASES_URL, {
      headers: {Accept: 'application/vnd.github+json'},
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      log.info(`update-check: HTTP ${res.status}`);
      return;
    }
    const release = await res.json();
    store.set(UPDATE_LAST_CHECK, Date.now());
    if (!release || !isNewer(release.tag_name, app.getVersion())) return;
    const version = String(release.tag_name).replace(/^v/, '');
    const opts = {
      type: 'info',
      title: 'Güncelleme',
      message: `Yeni sürüm v${version} mevcut`,
      detail: `Kullandığın sürüm: v${app.getVersion()}`,
      buttons: ['Sürüm sayfasını aç', 'Daha sonra'],
      defaultId: 0,
      cancelId: 1,
      icon: iconf,
    };
    const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
    const {response} = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts);
    if (response === 0 && isSafeReleaseUrl(release.html_url)) shell.openExternal(release.html_url);
  } catch (err) {
    log.info(`update-check: failed (${err && err.message})`);
  } finally {
    updateCheckRunning = false;
  }
}

// ================================ windows ================================

async function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1600,
    height: 900,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true,
    }
  });

  const wc = mainWindow.webContents;
  wc.setWindowOpenHandler(() => ({action: 'deny'}));
  wc.on('will-navigate', (event, url) => {
    if (!String(url).startsWith('file://')) {
      event.preventDefault();
      log.warn('navigation: main window navigation blocked');
    }
  });
  // Webviews: sandboxed, no preload, no node, web security on, Guacamole origin only.
  wc.on('will-attach-webview', (event, webPreferences, params) => {
    delete webPreferences.preload;
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
    webPreferences.webSecurity = true;
    delete params.allowpopups;
    if (params.partition !== 'persist:guacamole' || egress.check(params.src).reason !== 'guacamole') {
      event.preventDefault();
      log.warn('webview: attach blocked (not the Guacamole origin)');
    }
  });

  mainWindow.loadFile('index.html');
}

// Application shortcuts are native menu accelerators: when a <webview> has
// focus the host document never sees key events, but menu accelerators still
// fire. Each item just forwards a command to the renderer.
function buildAppMenu() {
  const isMac = process.platform === 'darwin';
  const send = (cmd, arg) => () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('app-command', cmd, arg);
    }
  };

  const navMod = 'CmdOrCtrl+Alt+';
  const resizeMod = isMac ? 'Cmd+Ctrl+' : 'Ctrl+Alt+Shift+';
  const arrows = [['Left', 'left'], ['Up', 'up'], ['Right', 'right'], ['Down', 'down']];
  const presets = [['1', '1x2', 1, 2], ['2', '2x1', 2, 1], ['3', '2x2', 2, 2],
    ['4', '2x3', 2, 3], ['5', '3x3', 3, 3], ['6', '3x4', 3, 4]];

  const paneMenu = {
    label: 'Pane',
    submenu: [
      {label: 'Split Vertically', accelerator: 'CmdOrCtrl+D', click: send('split', 'row')},
      {label: 'Split Horizontally', accelerator: 'CmdOrCtrl+Shift+D', click: send('split', 'col')},
      {label: 'Close Pane', accelerator: 'CmdOrCtrl+W', click: send('close-pane')},
      {label: 'Toggle Full Screen Pane', accelerator: 'CmdOrCtrl+Shift+Enter', click: send('toggle-zoom')},
      // Not Ctrl+Shift+I off macOS: that is Toggle Developer Tools there.
      {label: 'Toggle Broadcast', accelerator: isMac ? 'Cmd+Shift+I' : 'Ctrl+Alt+B', click: send('toggle-broadcast')},
      {type: 'separator'},
      {
        label: 'Select Pane',
        submenu: arrows.map(([key, dir]) => ({
          label: dir[0].toUpperCase() + dir.slice(1),
          accelerator: navMod + key,
          click: send('navigate', dir),
        })),
      },
      {
        label: 'Resize Pane',
        submenu: arrows.map(([key, dir]) => ({
          label: dir[0].toUpperCase() + dir.slice(1),
          accelerator: resizeMod + key,
          click: send('resize', dir),
        })),
      },
      {type: 'separator'},
      {
        label: 'Layout',
        submenu: presets.map(([n, label, rows, cols]) => ({
          label,
          accelerator: navMod + n,
          click: send('preset', {rows, cols}),
        })),
      },
    ],
  };

  // Reload drops every open session, so it has no accelerator and asks first.
  const confirmReload = (ignoreCache) => async () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const {response} = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      title: 'Reload',
      message: 'Tüm oturumlar kapanacak, emin misin?',
      buttons: ['İptal', 'Yenile'],
      defaultId: 0,
      cancelId: 0,
      icon: iconf,
    });
    if (response !== 1 || mainWindow.isDestroyed()) return;
    if (ignoreCache) mainWindow.webContents.reloadIgnoringCache();
    else mainWindow.webContents.reload();
  };

  const showBlocked = () => {
    const list = egress.getBlocked();
    dialog.showMessageBox(mainWindow, {
      type: 'info',
      title: 'Engellenen bağlantılar',
      message: list.length ? `Son ${list.length} engellenen bağlantı (yeniden eskiye)` : 'Engellenen bağlantı yok.',
      detail: list.map((b) => `${new Date(b.time).toLocaleString()}  ${b.host}`).join('\n'),
      buttons: ['Tamam'],
      icon: iconf,
    });
  };

  // Clears the pins AND the list of hosts seen with a CA-valid certificate.
  const clearPins = async () => {
    await storeReady;
    const pins = store.get(CERT_PINS) || [];
    const caHosts = store.get(CA_VALID_HOSTS) || [];
    if (!pins.length && !caHosts.length) {
      dialog.showMessageBox(mainWindow, {type: 'info', message: 'Kayıtlı sertifika bilgisi yok.', buttons: ['Tamam'], icon: iconf});
      return;
    }
    const lines = [];
    if (pins.length) lines.push('Sabitlenmiş sertifikalar:', ...pins.map((p) => `  ${p.host}\n    ${p.fingerprint}`));
    if (caHosts.length) lines.push('Geçerli sertifikayla görülmüş sunucular:', ...caHosts.map((h) => `  ${h}`));
    const {response} = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      title: 'Sabitlenmiş sertifikalar',
      message: 'Sabitlenmiş sertifikalar ve geçerli sertifika kayıtları silinsin mi?',
      detail: lines.join('\n') +
        '\n\nAçık oturumlar etkilenmez; değişiklik uygulama yeniden başlatılınca tam geçerli olur.',
      buttons: ['İptal', 'Sil'],
      defaultId: 0,
      cancelId: 0,
      icon: iconf,
    });
    if (response === 1) {
      store.delete(CERT_PINS);
      store.delete(CA_VALID_HOSTS);
      log.info('tls: pinned certificates and CA-valid host list cleared');
    }
  };

  const viewMenu = {
    label: 'View',
    submenu: [
      {label: 'Reload', click: confirmReload(false)},
      {label: 'Force Reload', click: confirmReload(true)},
      {role: 'toggleDevTools'},
      {type: 'separator'},
      // Terminal text size: zooms every pane's webview, never the app UI
      // (the standard zoom roles only zoomed the main window).
      {label: 'Yazıyı küçült', accelerator: 'CmdOrCtrl+-', click: send('text-zoom', -1)},
      {label: 'Yazıyı büyüt', accelerator: 'CmdOrCtrl+=', click: send('text-zoom', 1)},
      {label: 'Yazıyı büyüt', accelerator: 'CmdOrCtrl+Plus', click: send('text-zoom', 1),
        visible: false, acceleratorWorksWhenHidden: true},
      {label: 'Yazı boyutunu sıfırla', accelerator: 'CmdOrCtrl+0', click: send('text-zoom', 0)},
      {type: 'separator'},
      {role: 'togglefullscreen'},
      {type: 'separator'},
      // Asks for confirmation in the page (pane count) before closing.
      {label: 'Tüm pane\'leri kapat', accelerator: 'CmdOrCtrl+Alt+W', click: send('close-all')},
      {type: 'separator'},
      {label: 'Engellenen bağlantıları göster', click: showBlocked},
      {label: 'Sabitlenmiş sertifikaları temizle…', click: clearPins},
    ],
  };

  const template = [
    ...(isMac ? [{role: 'appMenu'}] : [{label: 'File', submenu: [{role: 'quit'}]}]),
    {role: 'editMenu'},
    paneMenu,
    viewMenu,
    {
      label: 'Window',
      submenu: [
        {role: 'minimize'},
        ...(isMac ? [{role: 'zoom'}, {type: 'separator'}, {role: 'front'}] : []),
      ],
    },
    ...(isMac ? [] : [{label: 'Help', submenu: [{role: 'about'}]}]),
  ];
  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);

  // Remember every accelerator so broadcast never replays app shortcuts.
  appShortcuts.clear();
  const collect = (items) => items.forEach((item) => {
    if (item.accelerator) appShortcuts.add(acceleratorSig(String(item.accelerator), isMac));
    if (item.submenu) collect(item.submenu.items);
  });
  collect(menu.items);
}

// ---------- broadcast: replay keystrokes of a selected pane into the others ----------
// The renderer owns the selection and sends it as webContents ids
// ('broadcast-state'). Keys are caught in the main process with the source
// webview's `before-input-event`, so they work no matter where focus is, and
// replayed with sendInputEvent (no script injection).

const appShortcuts = new Set();
const broadcast = {enabled: false, ids: new Set()};
// Webviews of text terminals (SSH/telnet/kubernetes): there ⌘V becomes a
// right-click paste. Elsewhere (RDP/VNC) ⌘V is left alone.
let rightClickPasteIds = new Set();
const INJECT_TTL = 300; // ms
let injected = []; // markers of events we sent ourselves (loop guard)
const PASTE_MAX = 20000;

ipcMain.on('broadcast-state', (event, state) => {
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) return;
  broadcast.enabled = !!(state && state.enabled);
  broadcast.ids = new Set(Array.isArray(state && state.ids) ? state.ids.filter(Number.isInteger) : []);
  rightClickPasteIds = new Set(Array.isArray(state && state.rightClickPaste)
    ? state.rightClickPaste.filter(Number.isInteger) : []);
});

function broadcastTargets(excludeId) {
  const out = [];
  for (const id of broadcast.ids) {
    if (id === excludeId) continue;
    const target = webContents.fromId(id);
    if (target && !target.isDestroyed() && target.getType() === 'webview') out.push(target);
  }
  return out;
}

function inject(target, ev) {
  if (ev.type === 'keyDown' || ev.type === 'keyUp') {
    injected.push({
      sig: `${target.id}|${ev.type}|${ev.keyCode}`,
      // keys Electron cannot map (ç, Ş, İ ...) echo back with key ''
      unmapped: `${target.id}|${ev.type}|${/^[^\x00-\x7f]$/u.test(ev.keyCode)}`,
      t: Date.now(),
    });
  }
  target.sendInputEvent(ev);
}

// True if this input is one of our own injected events coming back.
function isInjectedEcho(wc, input) {
  const now = Date.now();
  injected = injected.filter((m) => now - m.t < INJECT_TTL);
  if (input.key === '') {
    // Echo of an unmappable key: use up its marker so it cannot later
    // swallow a real press of the same character (never replayed anyway).
    const j = injected.findIndex((m) => m.unmapped === `${wc.id}|${input.type}|true`);
    if (j >= 0) injected.splice(j, 1);
    return j >= 0;
  }
  const first = eventsFor(input)[0];
  if (!first) return false;
  const sig = `${wc.id}|${first.type}|${first.keyCode}`;
  const i = injected.findIndex((m) => m.sig === sig);
  if (i < 0) return false;
  injected.splice(i, 1);
  return true;
}

function isPasteShortcut(input) {
  if (String(input.key).toLowerCase() !== 'v' || input.alt) return false;
  return process.platform === 'darwin' ? (input.meta && !input.control) : (input.control && !input.meta);
}

// Any line break (several lines, or one line ending with Enter) or control
// characters: ask first (it may run as a command). Used by both the ⌘V
// right-click path and broadcast paste. Cancel is the default button. The
// clipboard text is never logged.
async function confirmPaste(text) {
  const question = pasteWarning(text);
  if (!question) return true;
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  const {response} = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    title: 'Yapıştır',
    message: question,
    buttons: ['İptal', 'Yapıştır'],
    defaultId: 0,
    cancelId: 0,
    icon: iconf,
  });
  return response === 1;
}

let pasteBusy = false; // one paste (and one dialog) at a time

// ⌘V / paste shortcut caught in a webview. Broadcast on (and this pane
// selected): type the text into every selected pane. Otherwise (macOS only):
// Guacamole's terminal ignores the browser paste event but pastes its own
// clipboard on right-click, so the renderer right-clicks the pane centre.
// Known limit: the check sees the local clipboard; Guacamole pastes its own
// copy of it, which it syncs from the local clipboard on focus (and which the
// remote side can also set).
async function handlePaste(wc, inBroadcast) {
  if (pasteBusy) return;
  pasteBusy = true;
  try {
    const text = clipboard.readText();
    if (!text) return;
    if (inBroadcast) {
      await pasteToSelected(wc.id, text);
      return;
    }
    if (!(await confirmPaste(text))) return;
    // Paste only what was shown: abort if the clipboard changed meanwhile.
    if (clipboard.readText() !== text) return;
    if (wc.isDestroyed() || !mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.webContents.send('app-command', 'paste-right-click', wc.id);
  } finally {
    pasteBusy = false;
  }
}

// Type the clipboard text into every selected pane.
async function pasteToSelected(sourceId, clipText) {
  const text = clipText.slice(0, PASTE_MAX);
  if (!(await confirmPaste(text))) return;
  const events = textToEvents(text);
  let targets = [];
  let sinceYield = 0;
  for (let i = 0; i < events.length; i++) {
    // The selection may change during the dialog or a long paste: re-check
    // at the start and at every yield; deselected panes get nothing more.
    // Yields happen only right after a keyUp, so no key is left pressed.
    if (i === 0 || (sinceYield >= 100 && events[i - 1].type === 'keyUp')) {
      if (i > 0) await new Promise((resolve) => setImmediate(resolve));
      sinceYield = 0;
      if (!broadcast.enabled || !broadcast.ids.has(sourceId)) return;
      targets = [webContents.fromId(sourceId), ...broadcastTargets(sourceId)]
        .filter((t) => t && !t.isDestroyed() && broadcast.ids.has(t.id));
    }
    for (const t of targets) if (!t.isDestroyed()) inject(t, events[i]);
    sinceYield++;
  }
}

app.on('web-contents-created', (_, wc) => {
  if (wc.getType() !== 'webview') return;
  // WebRTC bypasses webRequest. This turns off non-proxied UDP (STUN/ICE).
  // Known limit: TURN-over-TCP / ICE-TCP and DNS prefetch / preconnect are
  // not seen by the lock either; only the Guacamole page itself could use them.
  wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
  // Webviews may not open windows or leave the Guacamole origin.
  wc.setWindowOpenHandler(() => {
    log.warn('webview: window.open blocked');
    return {action: 'deny'};
  });
  wc.on('will-navigate', (event, url) => {
    if (url !== 'about:blank' && egress.check(url).reason !== 'guacamole') {
      event.preventDefault();
      log.warn(`webview: navigation to ${egress.recordBlocked(url)} blocked`);
    }
  });
  wc.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' && input.type !== 'keyUp') return;
    const inBroadcast = broadcast.enabled && broadcast.ids.has(wc.id);

    // Paste shortcut: in broadcast always ours; otherwise only ⌘V on macOS in
    // a text terminal (right-click paste). Ctrl+V off macOS and ⌘V in RDP/VNC
    // go to the remote side as before.
    const rightClick = process.platform === 'darwin' && rightClickPasteIds.has(wc.id);
    if (isPasteShortcut(input) && (inBroadcast || rightClick)) {
      event.preventDefault();
      if (input.type === 'keyDown' && !input.isAutoRepeat) handlePaste(wc, inBroadcast);
      return;
    }

    if (!inBroadcast) return;
    if (isInjectedEcho(wc, input)) return;
    if (process.platform === 'darwin' && input.meta) return; // Cmd+... are app/OS shortcuts
    if (appShortcuts.has(inputSig(input))) return;

    const events = eventsFor(input);
    if (!events.length) return;
    // The source webview handles the key itself (no preventDefault).
    for (const target of broadcastTargets(wc.id)) {
      for (const ev of events) inject(target, ev);
    }
  });
});


app.whenReady().then(async () => {
  guardSession(session.defaultSession);
  guardSession(session.fromPartition('persist:guacamole'));

  app.setAboutPanelOptions({
    applicationName: app.name,
    applicationVersion: app.getVersion(),
    copyright: "© 2025 MEK",
    credits: "Developed by Mehmet Emin Karakaş",
    iconPath: 'ext/img/guacamole_client_icon_512x512.png'
  });

  buildAppMenu();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });

  await storeReady;
  migratePlaintextPassword();
  checkForUpdate();
  setInterval(checkForUpdate, DAY_MS);
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
