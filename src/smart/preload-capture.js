const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('smartApi', {
  hops: (d) => ipcRenderer.send('smart:hops', d),
  ready: () => ipcRenderer.send('smart:ready'),
  stage: (p) => ipcRenderer.send('smart:stage', p),
  error: (m) => ipcRenderer.send('smart:error', m)
});
