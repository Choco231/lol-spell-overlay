const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("overlayAPI", {
  minimize: () => ipcRenderer.invoke("overlay:minimize"),
  close: () => ipcRenderer.invoke("overlay:close"),
  resetWindow: () => ipcRenderer.invoke("overlay:reset-window"),
  setMousePassthrough: config => ipcRenderer.send("overlay:set-mouse-passthrough", config),
  startWindowDrag: (screenX, screenY) => ipcRenderer.send("overlay:drag-start", { screenX, screenY }),
  moveWindowDrag: (screenX, screenY) => ipcRenderer.send("overlay:drag-move", { screenX, screenY }),
  endWindowDrag: () => ipcRenderer.send("overlay:drag-end"),
  getSyncConfig: () => ipcRenderer.invoke("overlay:get-sync-config")
});
