/**
 * password-store.js — the saved Guacamole password, encrypted with Electron
 * safeStorage (macOS: a key in the Keychain). Only the encrypted copy is kept,
 * under 'password_enc'; it never goes back to the renderer.
 *
 * safeStorage (and so the Keychain) is used ONLY when it is really needed:
 *   - saving a password ("Save Data" ticked and a password typed),
 *   - reading / checking an existing 'password_enc',
 *   - migrating an old plain-text 'password'.
 * With nothing saved, no call touches the Keychain.
 *
 * Electron-free: dependencies are injected, so it can be unit-tested.
 */
'use strict';

const PASSWORD_ENC = 'password_enc';

/**
 * @param {{store: {get, set, has, delete}, safeStorage: object, platform: string,
 *          log: {info, warn}}} deps
 */
function createPasswordStore({store, safeStorage, platform, log}) {
  function canEncrypt() {
    try {
      if (!safeStorage.isEncryptionAvailable()) return false;
      if (platform === 'linux' && safeStorage.getSelectedStorageBackend &&
        safeStorage.getSelectedStorageBackend() === 'basic_text') return false;
      return true;
    } catch (e) {
      return false;
    }
  }

  const encrypted = () => {
    const enc = store.get(PASSWORD_ENC);
    return typeof enc === 'string' && enc ? enc : null;
  };

  /** True if stored; false (and nothing stored) when encryption is unavailable. */
  function save(password) {
    // The old copy goes first: if encryption fails, no previous password is
    // left behind paired with a new server / user.
    store.delete(PASSWORD_ENC);
    if (!canEncrypt()) return false;
    store.set(PASSWORD_ENC, safeStorage.encryptString(password).toString('base64'));
    return true;
  }

  function read() {
    const enc = encrypted();
    if (!enc || !canEncrypt()) return null;
    try {
      return safeStorage.decryptString(Buffer.from(enc, 'base64'));
    } catch (e) {
      log.warn('password: saved password could not be decrypted');
      return null;
    }
  }

  function clear() {
    store.delete(PASSWORD_ENC);
    store.delete('password');
  }

  /**
   * For the login page. Without a saved password the Keychain is not asked:
   * canStorePassword is then null ("not known yet").
   */
  function info() {
    if (!encrypted()) return {hasPassword: false, canStorePassword: null};
    const can = canEncrypt();
    return {hasPassword: can, canStorePassword: can};
  }

  const hasEncrypted = () => !!encrypted();

  // Old versions stored the password in plain text under 'password'.
  function migratePlaintext() {
    if (!store.has('password')) return;
    const plain = store.get('password');
    if (typeof plain === 'string' && plain) {
      try {
        if (save(plain)) log.info('password: plain-text password moved to encrypted storage');
        else log.warn('password: encryption unavailable, plain-text password deleted without saving');
      } catch (e) {
        log.warn('password: migration failed, plain-text password deleted');
      }
    }
    store.delete('password');
  }

  return {save, read, clear, info, hasEncrypted, migratePlaintext};
}

module.exports = {createPasswordStore, PASSWORD_ENC};
