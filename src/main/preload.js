'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, handler) {
  const listener = (_event, payload) => handler(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('netpulse', {
  getState: () => ipcRenderer.invoke('np:getState'),
  connect: (mode) => ipcRenderer.invoke('np:connect', mode),
  disconnect: () => ipcRenderer.invoke('np:disconnect'),
  autoTune: () => ipcRenderer.invoke('np:autoTune'),
  updateConfig: (patch) => ipcRenderer.invoke('np:updateConfig', patch),
  downloadSingBox: () => ipcRenderer.invoke('np:downloadSingBox'),
  runDiagnostics: () => ipcRenderer.invoke('np:runDiagnostics'),
  runBenchmark: () => ipcRenderer.invoke('np:runBenchmark'),
  launchDiscord: () => ipcRenderer.invoke('np:launchDiscord'),
  isDiscordRunning: () => ipcRenderer.invoke('np:isDiscordRunning'),
  checkSite: (input) => ipcRenderer.invoke('np:checkSite', input),
  checkServices: () => ipcRenderer.invoke('np:checkServices'),
  repair: () => ipcRenderer.invoke('np:repair'),
  copyReport: () => ipcRenderer.invoke('np:copyReport'),
  resetConfig: () => ipcRenderer.invoke('np:resetConfig'),
  setStartup: (enabled) => ipcRenderer.invoke('np:setStartup', enabled),
  closeChoice: (choice) => ipcRenderer.invoke('np:closeChoice', choice),
  openProjectPage: () => ipcRenderer.invoke('np:openProjectPage'),
  restartAsAdmin: (options) => ipcRenderer.invoke('np:restartAsAdmin', options),
  installAutostart: () => ipcRenderer.invoke('np:installAutostart'),
  removeAutostart: () => ipcRenderer.invoke('np:removeAutostart'),
  ensureLanFirewall: () => ipcRenderer.invoke('np:ensureLanFirewall'),
  openAndroidFolder: () => ipcRenderer.invoke('np:openAndroidFolder'),
  clearLogs: () => ipcRenderer.invoke('np:clearLogs'),
  copyText: (text) => ipcRenderer.invoke('np:copyText', text),

  onStatus: (cb) => subscribe('np:status', cb),
  onAskClose: (cb) => subscribe('np:askClose', cb),
  onTelemetry: (cb) => subscribe('np:telemetry', cb),
  onLog: (cb) => subscribe('np:log', cb),
  onLogsCleared: (cb) => subscribe('np:logsCleared', cb),
  onRepairStep: (cb) => subscribe('np:repairStep', cb),
  onDownloadProgress: (cb) => subscribe('np:downloadProgress', cb)
});
