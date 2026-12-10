const test = require('node:test');
const assert = require('node:assert');
const {createPasswordStore, PASSWORD_ENC} = require('../password-store.js');

function fakeStore(initial = {}) {
  const m = new Map(Object.entries(initial));
  return {
    get: (k) => m.get(k),
    set: (k, v) => m.set(k, v),
    has: (k) => m.has(k),
    delete: (k) => m.delete(k),
    map: m,
  };
}

// Counts every safeStorage call (= every possible Keychain access on macOS).
function fakeSafeStorage({available = true, backend = 'gnome_libsecret', failDecrypt = false} = {}) {
  const calls = [];
  return {
    calls,
    isEncryptionAvailable() { calls.push('isEncryptionAvailable'); return available; },
    getSelectedStorageBackend() { calls.push('getSelectedStorageBackend'); return backend; },
    encryptString(s) { calls.push('encryptString'); return Buffer.from('enc:' + s, 'utf8'); },
    decryptString(b) {
      calls.push('decryptString');
      if (failDecrypt) throw new Error('bad');
      return b.toString('utf8').replace(/^enc:/, '');
    },
  };
}

function make(storeInit, ssOpts, platform = 'darwin') {
  const store = fakeStore(storeInit);
  const safeStorage = fakeSafeStorage(ssOpts);
  const logs = [];
  const log = {info: (m) => logs.push('info ' + m), warn: (m) => logs.push('warn ' + m)};
  return {store, safeStorage, logs, pw: createPasswordStore({store, safeStorage, platform, log})};
}

const enc = (s) => Buffer.from('enc:' + s, 'utf8').toString('base64');

test('nothing saved: login info, clear and migration never touch safeStorage', () => {
  const {pw, safeStorage} = make({url: 'https://g', username: 'u', save: false});
  assert.deepStrictEqual(pw.info(), {hasPassword: false, canStorePassword: null});
  assert.strictEqual(pw.hasEncrypted(), false);
  assert.strictEqual(pw.read(), null);
  pw.clear();
  pw.migratePlaintext(); // no 'password' key
  assert.deepStrictEqual(safeStorage.calls, []);
});

test('saving a password uses safeStorage and stores only the encrypted copy', () => {
  const {pw, store, safeStorage} = make({});
  assert.strictEqual(pw.save('p&ss+%=1çğİ'), true);
  assert.deepStrictEqual(safeStorage.calls, ['isEncryptionAvailable', 'encryptString']);
  assert.strictEqual(store.get(PASSWORD_ENC), enc('p&ss+%=1çğİ'));
  assert.strictEqual(store.has('password'), false);
});

test('saved password: info and read use safeStorage', () => {
  const {pw, safeStorage} = make({[PASSWORD_ENC]: enc('s3cret')});
  assert.deepStrictEqual(pw.info(), {hasPassword: true, canStorePassword: true});
  assert.strictEqual(pw.read(), 's3cret');
  assert.ok(safeStorage.calls.includes('decryptString'));
});

test('saved password but encryption unavailable: not offered, not readable', () => {
  const {pw} = make({[PASSWORD_ENC]: enc('s3cret')}, {available: false});
  assert.deepStrictEqual(pw.info(), {hasPassword: false, canStorePassword: false});
  assert.strictEqual(pw.read(), null);
});

test('encryption unavailable when saving: nothing stored, false returned', () => {
  const {pw, store} = make({[PASSWORD_ENC]: enc('old')}, {available: false});
  assert.strictEqual(pw.save('new'), false);
  assert.strictEqual(store.has(PASSWORD_ENC), false);
});

test('encryption throwing while saving leaves no old password behind', () => {
  const {pw, store, safeStorage} = make({[PASSWORD_ENC]: enc('old-for-other-server')});
  safeStorage.encryptString = () => { throw new Error('keychain error'); };
  assert.throws(() => pw.save('new'));
  assert.strictEqual(store.has(PASSWORD_ENC), false);
});

test('linux basic_text backend counts as unavailable', () => {
  const {pw, store} = make({}, {backend: 'basic_text'}, 'linux');
  assert.strictEqual(pw.save('x'), false);
  assert.strictEqual(store.has(PASSWORD_ENC), false);
});

test('decrypt failure: null and a warning without the password', () => {
  const {pw, logs} = make({[PASSWORD_ENC]: enc('s3cret')}, {failDecrypt: true});
  assert.strictEqual(pw.read(), null);
  assert.deepStrictEqual(logs, ['warn password: saved password could not be decrypted']);
});

test('clear removes the encrypted and any plain-text password, without safeStorage', () => {
  const {pw, store, safeStorage} = make({[PASSWORD_ENC]: enc('a'), password: 'b'});
  pw.clear();
  assert.strictEqual(store.has(PASSWORD_ENC), false);
  assert.strictEqual(store.has('password'), false);
  assert.deepStrictEqual(safeStorage.calls, []);
});

test('plain-text migration encrypts and deletes the plain copy', () => {
  const {pw, store, logs} = make({password: 'plain-pw'});
  pw.migratePlaintext();
  assert.strictEqual(store.get(PASSWORD_ENC), enc('plain-pw'));
  assert.strictEqual(store.has('password'), false);
  assert.deepStrictEqual(logs, ['info password: plain-text password moved to encrypted storage']);
  assert.ok(!logs.join(' ').includes('plain-pw'));
});

test('plain-text migration without encryption deletes the plain copy and stores nothing', () => {
  const {pw, store} = make({password: 'plain-pw'}, {available: false});
  pw.migratePlaintext();
  assert.strictEqual(store.has('password'), false);
  assert.strictEqual(store.has(PASSWORD_ENC), false);
});

test('empty plain-text value is just removed, without safeStorage', () => {
  const {pw, store, safeStorage} = make({password: ''});
  pw.migratePlaintext();
  assert.strictEqual(store.has('password'), false);
  assert.deepStrictEqual(safeStorage.calls, []);
});
