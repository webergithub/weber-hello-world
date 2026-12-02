// Minimal bridge: desktop-only settings (tray / close behaviour / auto start). No Node access in the page.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('desktop', {
  info: () => ipcRenderer.invoke('desktop:info'),
  setCloseAction: (v) => ipcRenderer.invoke('desktop:set-close-action', v),
  setOpenAtLogin: (v) => ipcRenderer.invoke('desktop:set-open-at-login', v),
  openDataDir: () => ipcRenderer.invoke('desktop:open-data-dir'),
  revealLog: () => ipcRenderer.invoke('desktop:reveal-log'),
});
