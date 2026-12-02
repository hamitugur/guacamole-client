/**
 * The preload script runs before `index.html` is loaded
 * in the renderer. It has access to web APIs as well as
 * Electron's renderer process modules and some polyfilled
 * Node.js functions.
 *
 * https://www.electronjs.org/docs/latest/tutorial/sandbox
 */

const { contextBridge, ipcRenderer } = require('electron');

window.addEventListener('DOMContentLoaded', () => {
  const replaceText = (selector, text) => {
    const element = document.getElementById(selector)
    if (element) element.innerText = text
  }

  for (const type of ['chrome', 'node', 'electron']) {
    replaceText(`${type}-version`, process.versions[type])
  }
})

contextBridge.exposeInMainWorld('electronAPI', {
  guacamoleLogin: (credentials) => ipcRenderer.invoke('guacamole-login', credentials),
  getConnectionGroups: (tokens) => ipcRenderer.invoke('get-connection-groups', tokens),
  storeGet: (key) => ipcRenderer.invoke('store-get', key),
  storeSet: (key, value) => ipcRenderer.invoke('store-set', key, value),
  storeDelete: (key) => ipcRenderer.invoke('store-delete', key),
  broadcastState: (state) => ipcRenderer.send('broadcast-state', state),
  popUp: (data) => ipcRenderer.invoke('popup', data),
  sendAEvent: () => ipcRenderer.invoke('send-a-event'),
  onAppCommand: (callback) => ipcRenderer.on('app-command', (_, cmd, arg) => callback(cmd, arg))
})