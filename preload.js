const { contextBridge, ipcRenderer } = require('electron');
const path = require('path');
const { pathToFileURL } = require('url');

const listeners = new Map();

contextBridge.exposeInMainWorld('echoAPI', {
  invoke(channel, data) { return ipcRenderer.invoke(channel, data); },
  on(channel, cb) {
    const fn = (_event, payload) => { try { cb(payload); } catch (e) { console.error(e); } };
    ipcRenderer.on(channel, fn);
    return () => ipcRenderer.removeListener(channel, fn);
  },
  assetUrl(rel) { return pathToFileURL(path.join(__dirname, rel)).href; },
  fileUrl(p) { return pathToFileURL(p).href; },
});
