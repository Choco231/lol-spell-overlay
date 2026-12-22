const { contextBridge, ipcRenderer } = require("electron");

function onChannel(channel, callback) {
  if (typeof callback !== "function") return () => {};
  const listener = (_event, data) => callback(data);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld("overlayAPI", {
  minimize: () => ipcRenderer.invoke("overlay:minimize"),
  close: () => ipcRenderer.invoke("overlay:close"),
  resetWindow: () => ipcRenderer.invoke("overlay:reset-window"),
  setMousePassthrough: config => ipcRenderer.send("overlay:set-mouse-passthrough", config),
  startWindowDrag: () => ipcRenderer.send("overlay:drag-start"),
  endWindowDrag: () => ipcRenderer.send("overlay:drag-end"),
  getSyncConfig: () => ipcRenderer.invoke("overlay:get-sync-config"),

  openSettings: () => ipcRenderer.invoke("overlay:open-settings"),
  getSettings: () => ipcRenderer.invoke("overlay:get-settings"),
  saveSettings: partial => ipcRenderer.invoke("overlay:save-settings", partial),
  getLiveState: () => ipcRenderer.invoke("overlay:get-live-state"),
  recognizeVoice: payload => ipcRenderer.invoke("overlay:recognize-voice", payload),
  testVoiceText: payload => ipcRenderer.invoke("overlay:test-voice-text", payload),
  captureRoiPreview: roi => ipcRenderer.invoke("overlay:capture-roi-preview", roi),
  testVisionCapture: roi => ipcRenderer.invoke("overlay:test-vision-capture", roi),
  pickRoiRegion: options => ipcRenderer.invoke("overlay:pick-roi", options),
  submitRoiPick: result => ipcRenderer.send("overlay:roi-picker-result", result),
  enterRoiPrepareMode: () => ipcRenderer.send("overlay:roi-picker-prepare"),
  onRoiPickerCountdown: cb => onChannel("overlay:roi-picker-countdown", cb),
  onRoiPickerFrozen: cb => onChannel("overlay:roi-picker-frozen", cb),
  setHotkeyCapture: active => ipcRenderer.send("overlay:set-hotkey-capture", Boolean(active)),

  onLiveState: cb => onChannel("overlay:live-state", cb),
  onSettingsUpdated: cb => onChannel("overlay:settings-updated", cb),
  onVoiceTrigger: cb => onChannel("overlay:voice-trigger", cb),
  onApplyVoiceCommands: cb => onChannel("overlay:apply-voice-commands", cb),
  onAutoCaptureStatus: cb => onChannel("overlay:auto-capture-status", cb),
  onAutoCaptureCommands: cb => onChannel("overlay:auto-capture-commands", cb)
});
