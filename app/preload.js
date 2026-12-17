'use strict';
// Exposes a small, safe API to the windows (no Node access in the pages).
const { contextBridge, ipcRenderer } = require('electron');

const on = (channel) => (fn) => {
  const h = (e, ...args) => fn(...args);
  ipcRenderer.on(channel, h);
  return () => ipcRenderer.removeListener(channel, h);
};

contextBridge.exposeInMainWorld('slapi', {
  platform: process.platform,
  dispatch: (action) => ipcRenderer.send('dispatch', action),
  getState: () => ipcRenderer.invoke('state:get'),
  getMeta: () => ipcRenderer.invoke('state:meta'),
  onState: on('state'),
  sendAudio: (data) => ipcRenderer.send('audio', data),
  onAudio: on('audio'),
  onCommand: on('command'),
  output: {
    open: (displayId) => ipcRenderer.invoke('output:open', displayId),
    close: () => ipcRenderer.invoke('output:close'),
    toggleFullscreen: () => ipcRenderer.invoke('output:fullscreen'),
    getStatus: () => ipcRenderer.invoke('output:status'),
    onStatus: on('output:status'),
  },
  displays: () => ipcRenderer.invoke('displays'),
  pickMedia: () => ipcRenderer.invoke('media:pick'),
  project: {
    save: (saveAs) => ipcRenderer.invoke('project:save', !!saveAs),
    open: () => ipcRenderer.invoke('project:open'),
    newShow: (demo) => ipcRenderer.invoke('project:new', !!demo),
    current: () => ipcRenderer.invoke('project:current'),
  },
  remote: {
    get: () => ipcRenderer.invoke('remote:get'),
    set: (opts) => ipcRenderer.invoke('remote:set', opts),
    onChange: on('remote:changed'),
  },
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  gpuFailed: () => ipcRenderer.send('gpu-failed'),
});
