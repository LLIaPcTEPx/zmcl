const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('zakam', {
  isDesktop: true,
  getState: () => ipcRenderer.invoke('launcher:get-state'),
  getVersions: () => ipcRenderer.invoke('launcher:get-versions'),
  launch: (settings) => ipcRenderer.invoke('launcher:launch', settings),
  openFolder: () => ipcRenderer.invoke('launcher:open-folder'),
  onProgress: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('launcher:progress', listener);
    return () => ipcRenderer.removeListener('launcher:progress', listener);
  }
});
