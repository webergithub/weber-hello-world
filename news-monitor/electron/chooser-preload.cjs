// Bridge for the startup data-directory chooser window.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('chooser', {
  list: () => ipcRenderer.invoke('chooser:list'),
  browse: () => ipcRenderer.invoke('chooser:browse'),
  done: (dir, remember) => ipcRenderer.invoke('chooser:done', { dir, remember }),
});
