// Safe bridge between the 3D page and the main process.
// ipcRenderer is typed as OfficeIpcRenderer (types.js): the channel names
// and their arguments are checked against the IPC maps there.
const { contextBridge, ipcRenderer } = /** @type {{ contextBridge: typeof import('electron').contextBridge, ipcRenderer: import('./types.js').OfficeIpcRenderer }} */ (require('electron'));

// Checked against OfficeApi (types.js): a missing, extra or wrongly typed
// method is a type error.
contextBridge.exposeInMainWorld('office', /** @satisfies {import('./types.js').OfficeApi} */ ({
  init: () => ipcRenderer.invoke('office:init'),
  previewDesk: (slot) => ipcRenderer.invoke('desk:preview', slot),
  markDesk: (deskId, marks) => ipcRenderer.invoke('desk:mark', deskId, marks),
  newSession: (opts) => ipcRenderer.invoke('session:new', opts),
  start: (id, cols, rows) => ipcRenderer.invoke('session:start', id, cols, rows),
  restart: (id, cols, rows) => ipcRenderer.invoke('session:restart', id, cols, rows),
  dismiss: (id) => ipcRenderer.invoke('session:dismiss', id),
  input: (id, data) => ipcRenderer.send('pty:input', id, data),
  resize: (id, cols, rows) => ipcRenderer.send('pty:resize', id, cols, rows),
  pickFolder: (current) => ipcRenderer.invoke('dialog:folder', current),
  webglFailed: (msg) => ipcRenderer.send('gl:failed', msg),
  openExternal: (url) => ipcRenderer.send('open:external', url),
  onData: (fn) => ipcRenderer.on('pty:data', (_e, id, data) => fn(id, data)),
  onExit: (fn) => ipcRenderer.on('pty:exit', (_e, id, code, stopped) => fn(id, code, stopped)),
  switchProfile: (key) => ipcRenderer.invoke('profile:switch', key),
  setPlaces: (key, places) => ipcRenderer.invoke('profile:places', key, places),
  projects: () => ipcRenderer.invoke('projects:list'),
  openExisting: (opts) => ipcRenderer.invoke('session:openExisting', opts),
  agents: (deskId) => ipcRenderer.invoke('agents:get', deskId),
  onAgents: (fn) => ipcRenderer.on('agents:update', (_e, deskId, snap) => fn(deskId, snap)),
  workflow: (deskId) => ipcRenderer.invoke('workflow:get', deskId),
  applyWorkflow: (deskId, opts) => ipcRenderer.invoke('workflow:apply', deskId, opts),
  saveTemplate: (name, workflow) => ipcRenderer.invoke('workflow:saveTemplate', name, workflow),
  removeTemplate: (id) => ipcRenderer.invoke('workflow:removeTemplate', id),
  projectDefault: (cwd) => ipcRenderer.invoke('workflow:projectDefault', cwd),
  onDesks: (fn) => ipcRenderer.on('desks:changed', (_e, desks, profiles) => fn(desks, profiles)),
  setViewing: (id) => ipcRenderer.send('desk:viewing', id),
  onShowDesk: (fn) => ipcRenderer.on('desk:show', (_e, id) => fn(id)),
}));
