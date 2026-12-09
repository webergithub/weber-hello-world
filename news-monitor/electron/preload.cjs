// Minimal bridge: desktop-only settings (tray / close behaviour / auto start). No Node access in the page.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('desktop', {
  info: () => ipcRenderer.invoke('desktop:info'),
  setCloseAction: (v) => ipcRenderer.invoke('desktop:set-close-action', v),
  setOpenAtLogin: (v) => ipcRenderer.invoke('desktop:set-open-at-login', v),
  openDataDir: () => ipcRenderer.invoke('desktop:open-data-dir'),
  revealLog: () => ipcRenderer.invoke('desktop:reveal-log'),
  dataDirs: () => ipcRenderer.invoke('desktop:data-dirs'),
  pickDir: (title) => ipcRenderer.invoke('desktop:pick-dir', title),
  pickFile: (opts) => ipcRenderer.invoke('desktop:pick-file', opts),
  associateFiles: () => ipcRenderer.invoke('desktop:associate-files'),
  relaunch: () => ipcRenderer.invoke('desktop:relaunch'),
  planDataDir: (dir, mode) => ipcRenderer.invoke('desktop:plan-data-dir', { dir, mode }),
  switchDataDir: (dir, mode, restart = true) => ipcRenderer.invoke('desktop:switch-data-dir', { dir, mode, restart }),
  forgetDataDir: (dir) => ipcRenderer.invoke('desktop:forget-data-dir', dir),
  setAskDataDir: (v) => ipcRenderer.invoke('desktop:set-ask-data-dir', v),
});
