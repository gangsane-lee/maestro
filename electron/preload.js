'use strict'

const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('electronAPI', {
  clipboardWrite: (text) => ipcRenderer.invoke('clipboard-write', text),
  getAppVersion:  ()     => ipcRenderer.invoke('get-app-version'),
  openPath:       (p)    => ipcRenderer.invoke('open-path', p),
  platform: process.platform,
  isElectron: true,
})
