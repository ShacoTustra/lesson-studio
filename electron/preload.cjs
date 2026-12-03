// Bridge between the studio page and the desktop shell. The page checks `window.desktop`
// and falls back to plain browser behaviour when it's absent.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  platform: process.platform,
  onCommand: (cb) => ipcRenderer.on('command', (_e, action, value) => cb(action, value)),
  onPickerRequest: (cb) => ipcRenderer.on('picker:show', (_e, sources) => cb(sources)),
  choosePickerSource: (id) => ipcRenderer.send('picker:choice', id),
  recording: {
    open: (name) => ipcRenderer.invoke('rec:open', name),
    write: (id, bytes) => ipcRenderer.invoke('rec:write', id, bytes),
    close: (id) => ipcRenderer.invoke('rec:close', id),
    keepAwake: (on) => ipcRenderer.invoke('rec:keep-awake', !!on),
    log: (entry) => ipcRenderer.invoke('rec:log', entry),
    showLog: () => ipcRenderer.invoke('rec:show-log'),
  },
  openRecordingsFolder: () => ipcRenderer.invoke('rec:folder'),
  reveal: (file) => ipcRenderer.invoke('reveal', file),
  shortcuts: () => ipcRenderer.invoke('shortcuts'),
});
