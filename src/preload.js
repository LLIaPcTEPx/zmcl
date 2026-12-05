const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('zakam', {
  isDesktop: true,
  getState: () => ipcRenderer.invoke('launcher:get-state'),
  getDiagnostics: () => ipcRenderer.invoke('launcher:get-diagnostics'),
  getVersions: () => ipcRenderer.invoke('launcher:get-versions'),
  launch: (settings) => ipcRenderer.invoke('launcher:launch', settings),
  openFolder: () => ipcRenderer.invoke('launcher:open-folder'),
  openLogs: () => ipcRenderer.invoke('launcher:open-logs'),
  copyLogs: () => ipcRenderer.invoke('launcher:copy-logs'),
  selectJava: () => ipcRenderer.invoke('launcher:select-java'),
  resetJava: () => ipcRenderer.invoke('launcher:reset-java'),
  listProfiles: () => ipcRenderer.invoke('profiles:list'),
  createProfile: (settings) => ipcRenderer.invoke('profiles:create', settings),
  getProfileContent: (profileId) => ipcRenderer.invoke('profiles:content', profileId),
  searchContent: (query) => ipcRenderer.invoke('profiles:search-content', query),
  addContent: (request) => ipcRenderer.invoke('profiles:add-content', request),
  removeContent: (request) => ipcRenderer.invoke('profiles:remove-content', request),
  openProfileFolder: (profileId) => ipcRenderer.invoke('profiles:open-folder', profileId),
  getSourceSettings: () => ipcRenderer.invoke('profiles:source-settings'),
  saveSourceSettings: (settings) => ipcRenderer.invoke('profiles:save-source-settings', settings),
  onProgress: (callback) => subscribe('launcher:progress', callback),
  onDiagnostics: (callback) => subscribe('launcher:diagnostics', callback),
  onLogLine: (callback) => subscribe('launcher:log-line', callback),
  onCrash: (callback) => subscribe('launcher:crash', callback)
});

function subscribe(channel, callback) {
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}
