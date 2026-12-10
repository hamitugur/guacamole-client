/**
 * Preload (runs sandboxed). Exposes a small, explicit API to the page.
 * The saved password never travels to the renderer: the page only learns
 * whether one is saved (getLoginInfo().hasPassword).
 *
 * https://www.electronjs.org/docs/latest/tutorial/sandbox
 */

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  // { url, username, type, save, hasPassword, canStorePassword (true/false, or null = not checked) }
  getLoginInfo: () => ipcRenderer.invoke('get-login-info'),
  // { url, username, password, type, save } -> { token, baseUrl, type, hasPassword }.
  // An empty password means "use the saved one".
  guacamoleLogin: (credentials) => ipcRenderer.invoke('guacamole-login', credentials),
  // Logs in again with the credentials of the last successful login (kept in
  // the main process only) -> { token, baseUrl, type }
  guacamoleRelogin: () => ipcRenderer.invoke('guacamole-relogin'),
  clearSavedPassword: () => ipcRenderer.invoke('clear-saved-password'),
  // Uses the server, type and token of the last successful login (main side).
  getConnectionGroups: () => ipcRenderer.invoke('get-connection-groups'),
  // Only layout / UI keys are accepted by the main process.
  storeGet: (key) => ipcRenderer.invoke('store-get', key),
  storeSet: (key, value) => ipcRenderer.invoke('store-set', key, value),
  storeDelete: (key) => ipcRenderer.invoke('store-delete', key),
  broadcastState: (state) => ipcRenderer.send('broadcast-state', state),
  popUp: (data) => ipcRenderer.invoke('popup', data),
  sendAEvent: () => ipcRenderer.invoke('send-a-event'),
  onAppCommand: (callback) => ipcRenderer.on('app-command', (_, cmd, arg) => callback(cmd, arg)),
  // Confirmations asked by the main process, shown in the page's modal:
  // {id, title, message, detail, buttons, cancelId, danger}. The answer is the
  // button index for that id; main accepts each id once.
  onConfirmRequest: (callback) => ipcRenderer.on('app-confirm', (_, req) => callback(req)),
  onConfirmCancel: (callback) => ipcRenderer.on('app-confirm-cancel', (_, id) => callback(id)),
  confirmAnswer: (id, index) => ipcRenderer.send('app-confirm-answer', id, index),
  // Sent once the page listens for questions; before that main asks nothing.
  confirmReady: () => ipcRenderer.send('confirm-ready'),
  // The page's modal opened / closed: while open, main lets no key press reach a webview.
  modalState: (open) => ipcRenderer.send('modal-state', !!open),
});
