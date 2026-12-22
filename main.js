const path = require("node:path");
const fs = require("node:fs");
const { app, BrowserWindow, globalShortcut, ipcMain, screen, session } = require("electron");
const { createSettingsStore } = require("./lib/settings");
const { createLiveClientMonitor } = require("./lib/live-client");
const { parseVoiceCommands } = require("./lib/voice-parser");
const { recognizeVoiceAudio } = require("./lib/voice-stt");
const { isNativeHotkey, createWinHotkeyWatcher } = require("./lib/win-hotkey");
const { createMultiKeyTriggerWatcher } = require("./lib/win-key-watcher");
const { createScreenCaptureWorker } = require("./lib/screen-capture");
const { createAutoCaptureManager } = require("./lib/auto-capture-manager");
const { analyzeChatScreenshot } = require("./lib/vision-analyzer");

let mainWindow;
let settingsWindow = null;
let roiPickerWindow = null;
let pendingRoiPickResolve = null;
let roiPickerFreezeShortcuts = [];
let roiPickerCountdownTimer = null;

function unregisterRoiPickerShortcuts() {
  clearInterval(roiPickerCountdownTimer);
  roiPickerCountdownTimer = null;
  for (const acc of roiPickerFreezeShortcuts) {
    try { globalShortcut.unregister(acc); } catch {}
  }
  roiPickerFreezeShortcuts = [];
}

async function freezeRoiPickerScreen() {
  unregisterRoiPickerShortcuts();
  const win = roiPickerWindow;
  if (!win || win.isDestroyed()) return;

  // Hide the guide pill briefly so the frozen screenshot of LoL underneath is 100% unobstructed
  try { win.setOpacity(0); } catch {}
  await new Promise(r => setTimeout(r, 40));

  let frame = null;
  try {
    frame = await screenCaptureWorker.captureRoi(
      { xPct: 0, yPct: 0, wPct: 100, hPct: 100 },
      { force: true, diffThreshold: 0, maxWidth: 1920 }
    );
  } catch (error) {
    log(`roi picker freeze capture failed: ${error.message || error}`);
  }

  if (!win || win.isDestroyed()) return;
  try {
    win.setIgnoreMouseEvents(false);
    win.setFocusable(true);
    win.setOpacity(1);
    win.show();
    win.focus();
    win.webContents.send("overlay:roi-picker-frozen", {
      jpegBase64: frame?.jpegBase64 || "",
      width: frame?.width || 0,
      height: frame?.height || 0
    });
  } catch (error) {
    log(`roi picker freeze restore failed: ${error.message || error}`);
  }
}

function armRoiPickerPrepareMode(win, delaySec = 5) {
  unregisterRoiPickerShortcuts();
  if (!win || win.isDestroyed()) return;

  try {
    win.setIgnoreMouseEvents(true);
    win.setFocusable(false);
    win.showInactive();
  } catch {}

  let remaining = Math.max(1, Math.round(Number(delaySec) || 5));
  const emitTick = () => {
    if (!win || win.isDestroyed()) return;
    try {
      win.webContents.send("overlay:roi-picker-countdown", { remainingSec: remaining });
    } catch {}
  };
  emitTick();

  roiPickerCountdownTimer = setInterval(() => {
    if (!win || win.isDestroyed()) {
      unregisterRoiPickerShortcuts();
      return;
    }
    remaining -= 1;
    if (remaining <= 0) {
      freezeRoiPickerScreen();
    } else {
      emitTick();
    }
  }, 1000);

  // Optional desktop-only Escape cancel (countdown always fires reliably even while LoL has focus)
  try {
    if (globalShortcut.register("Escape", () => { finishRoiPick({ ok: false, canceled: true }); })) {
      roiPickerFreezeShortcuts.push("Escape");
    }
  } catch {}
}
let dragOffset = null;
let windowDragTimer = null;
let fixedWindowSize = null;
let windowStateSaveTimer = null;
let mousePassthroughTimer = null;
let mouseEventsIgnored = false;
let mousePassthroughLocked = false;
let mouseInteractiveRegions = [];
let latestLiveState = { connected: false, exactCosmicStatus: "idle", lanes: [], fetchedAt: 0 };
let registeredVoiceHotkey = "";
let hotkeyCaptureActive = false;

const logPath = path.join(__dirname, "overlay-debug.log");
const userDataPath = path.join(__dirname, ".overlay-user-data");
const syncConfigPath = path.join(__dirname, "sync-client-config.json");
const DEFAULT_WIDTH = 140;
const DEFAULT_HEIGHT = 272;
const WINDOW_DRAG_POLL_MS = 16;
const WINDOW_STATE_SAVE_DELAY_MS = 150;
const MOUSE_PASSTHROUGH_POLL_MS = 16;
const windowStateDirectory = process.env.LOL_SPELL_OVERLAY_WINDOW_STATE_DIR
  || path.join(process.env.LOCALAPPDATA || app.getPath("appData"), "lol-spell-overlay");
const windowStatePath = path.join(windowStateDirectory, "window-state.json");

fs.mkdirSync(userDataPath, { recursive: true });
app.setPath("userData", userDataPath);
app.commandLine.appendSwitch("disable-gpu");
app.commandLine.appendSwitch("disable-gpu-compositing");
app.commandLine.appendSwitch("disable-features", "NetworkServiceSandbox");
app.commandLine.appendSwitch("no-sandbox");

function log(message) {
  try {
    fs.appendFileSync(logPath, `${new Date().toISOString()} ${message}\n`);
  } catch {}
}

const settingsStore = createSettingsStore(windowStateDirectory, log);
let currentSettings = settingsStore.load();

function dispatchVoiceTrigger() {
  if (hotkeyCaptureActive) return;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("overlay:voice-trigger");
  }
}

const winHotkeyWatcher = createWinHotkeyWatcher({
  onTrigger: () => dispatchVoiceTrigger(),
  logger: log
});

const screenCaptureWorker = createScreenCaptureWorker({ logger: log });

const autoCaptureManager = createAutoCaptureManager({
  getSettings: () => currentSettings,
  getLiveState: () => latestLiveState,
  captureWorker: screenCaptureWorker,
  onStatusChange: status => {
    sendToAllWindows("overlay:auto-capture-status", status);
  },
  onCommandsDetected: payload => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("overlay:auto-capture-commands", payload);
    }
  },
  logger: log
});

const multiKeyTriggerWatcher = createMultiKeyTriggerWatcher({
  onTrigger: (keyName, meta) => {
    if (hotkeyCaptureActive) return;
    autoCaptureManager.trigger(keyName, meta);
  },
  logger: log
});

function syncAutoCaptureWatchers() {
  if (currentSettings.autoCaptureEnabled && Array.isArray(currentSettings.autoCaptureTriggerKeys) && currentSettings.autoCaptureTriggerKeys.length > 0) {
    multiKeyTriggerWatcher.start(currentSettings.autoCaptureTriggerKeys);
  } else {
    multiKeyTriggerWatcher.stop();
  }
  if (!currentSettings.autoCaptureEnabled) {
    autoCaptureManager.stopAll();
  } else {
    autoCaptureManager.syncBackgroundPolling();
  }
}

const liveClientMonitor = createLiveClientMonitor({
  getSettings: () => currentSettings,
  onUpdate: state => {
    latestLiveState = state;
    if (currentSettings.closeOnAram && state?.connected && state?.isAram) {
      log(`ARAM detected (mode=${state.gameMode}, map=${state.mapName || state.mapNumber}) -> closing overlay`);
      liveClientMonitor.stop();
      winHotkeyWatcher.stop();
      multiKeyTriggerWatcher.stop();
      autoCaptureManager.stopAll();
      screenCaptureWorker.stop();
      if (settingsWindow && !settingsWindow.isDestroyed()) {
        settingsWindow.close();
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.close();
      } else {
        app.quit();
      }
      return;
    }
    if (!state?.connected) {
      autoCaptureManager.onDisconnect();
    } else if (state?.isNewGame) {
      autoCaptureManager.onNewGame();
    }
    sendToAllWindows("overlay:live-state", state);
  },
  logger: log
});

function sendToAllWindows(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.webContents.send(channel, payload);
  }
}

function defaultWindowPosition() {
  const { x, y, width } = screen.getPrimaryDisplay().workArea;
  return {
    x: x + Math.max(0, width - DEFAULT_WIDTH - 20),
    y: y + 40
  };
}

function isWindowPositionVisible(position) {
  const minimumVisibleSize = 32;
  return screen.getAllDisplays().some(({ workArea }) => {
    const overlapWidth = Math.min(position.x + DEFAULT_WIDTH, workArea.x + workArea.width)
      - Math.max(position.x, workArea.x);
    const overlapHeight = Math.min(position.y + DEFAULT_HEIGHT, workArea.y + workArea.height)
      - Math.max(position.y, workArea.y);
    return overlapWidth >= minimumVisibleSize && overlapHeight >= minimumVisibleSize;
  });
}

function loadWindowPosition() {
  const fallback = defaultWindowPosition();
  try {
    if (!fs.existsSync(windowStatePath)) return fallback;
    const saved = JSON.parse(fs.readFileSync(windowStatePath, "utf8"));
    const position = {
      x: Math.round(Number(saved.x)),
      y: Math.round(Number(saved.y))
    };
    return Number.isFinite(position.x) && Number.isFinite(position.y) && isWindowPositionVisible(position)
      ? position
      : fallback;
  } catch (error) {
    log(`window state read failed: ${error.stack || error}`);
    return fallback;
  }
}

function writeWindowPosition() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    const [x, y] = mainWindow.getPosition();
    fs.mkdirSync(windowStateDirectory, { recursive: true });
    fs.writeFileSync(windowStatePath, JSON.stringify({ x, y }), "utf8");
  } catch (error) {
    log(`window state write failed: ${error.stack || error}`);
  }
}

function scheduleWindowPositionSave() {
  clearTimeout(windowStateSaveTimer);
  windowStateSaveTimer = setTimeout(() => {
    windowStateSaveTimer = null;
    writeWindowPosition();
  }, WINDOW_STATE_SAVE_DELAY_MS);
}

function flushWindowPosition() {
  clearTimeout(windowStateSaveTimer);
  windowStateSaveTimer = null;
  writeWindowPosition();
}

function updateWindowDrag() {
  if (!mainWindow || mainWindow.isDestroyed() || !dragOffset) return;
  const cursor = screen.getCursorScreenPoint();
  const nextX = Math.round(cursor.x - dragOffset.x);
  const nextY = Math.round(cursor.y - dragOffset.y);
  const [currentX, currentY] = mainWindow.getPosition();
  if (nextX === currentX && nextY === currentY) return;
  mainWindow.setBounds({
    x: nextX,
    y: nextY,
    width: fixedWindowSize?.width || DEFAULT_WIDTH,
    height: fixedWindowSize?.height || DEFAULT_HEIGHT
  }, false);
}

function captureFixedWindowSize() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const [width, height] = mainWindow.getSize();
  fixedWindowSize = { width, height };
}

function stopWindowDrag() {
  clearInterval(windowDragTimer);
  windowDragTimer = null;
  dragOffset = null;
}

function startWindowDrag() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  stopWindowDrag();
  const cursor = screen.getCursorScreenPoint();
  const bounds = mainWindow.getBounds();
  dragOffset = {
    x: cursor.x - bounds.x,
    y: cursor.y - bounds.y
  };
  windowDragTimer = setInterval(updateWindowDrag, WINDOW_DRAG_POLL_MS);
}

function setMainWindowMouseEventsIgnored(ignore) {
  if (!mainWindow || mainWindow.isDestroyed() || mouseEventsIgnored === ignore) return;
  mouseEventsIgnored = ignore;
  mainWindow.setIgnoreMouseEvents(ignore);
}

function updateMousePassthrough() {
  if (!mainWindow || mainWindow.isDestroyed() || !mousePassthroughLocked) {
    setMainWindowMouseEventsIgnored(false);
    return;
  }

  const cursor = screen.getCursorScreenPoint();
  const bounds = mainWindow.getBounds();
  const clientX = cursor.x - bounds.x;
  const clientY = cursor.y - bounds.y;
  const isInteractive = mouseInteractiveRegions.some(region => (
    clientX >= region.x
    && clientX < region.x + region.width
    && clientY >= region.y
    && clientY < region.y + region.height
  ));
  setMainWindowMouseEventsIgnored(!isInteractive);
}

function stopMousePassthroughTimer() {
  clearInterval(mousePassthroughTimer);
  mousePassthroughTimer = null;
}

function updateMousePassthroughConfig(config) {
  mousePassthroughLocked = Boolean(config?.locked);
  mouseInteractiveRegions = Array.isArray(config?.regions)
    ? config.regions.slice(0, 32).map(region => ({
      x: Number(region?.x),
      y: Number(region?.y),
      width: Number(region?.width),
      height: Number(region?.height)
    })).filter(region => (
      Number.isFinite(region.x)
      && Number.isFinite(region.y)
      && Number.isFinite(region.width)
      && Number.isFinite(region.height)
      && region.width > 0
      && region.height > 0
    ))
    : [];

  if (!mousePassthroughLocked) {
    stopMousePassthroughTimer();
    setMainWindowMouseEventsIgnored(false);
    return;
  }

  updateMousePassthrough();
  if (!mousePassthroughTimer) {
    mousePassthroughTimer = setInterval(updateMousePassthrough, MOUSE_PASSTHROUGH_POLL_MS);
  }
}

function registerDynamicHotkeys() {
  if (registeredVoiceHotkey) {
    try { globalShortcut.unregister(registeredVoiceHotkey); } catch {}
    registeredVoiceHotkey = "";
  }
  winHotkeyWatcher.stop();

  if (currentSettings.voiceEnabled && currentSettings.voiceHotkey) {
    if (isNativeHotkey(currentSettings.voiceHotkey)) {
      const ok = winHotkeyWatcher.start(currentSettings.voiceHotkey);
      if (ok) {
        registeredVoiceHotkey = currentSettings.voiceHotkey;
        log(`registered native voice hotkey: ${registeredVoiceHotkey}`);
      } else {
        log(`failed to register native voice hotkey: ${currentSettings.voiceHotkey}`);
      }
    } else {
      try {
        const ok = globalShortcut.register(currentSettings.voiceHotkey, () => {
          dispatchVoiceTrigger();
        });
        if (ok) {
          registeredVoiceHotkey = currentSettings.voiceHotkey;
          log(`registered voice hotkey: ${registeredVoiceHotkey}`);
        } else {
          log(`failed to register voice hotkey: ${currentSettings.voiceHotkey}`);
        }
      } catch (error) {
        log(`voice hotkey error: ${error.message || error}`);
      }
    }
  }
}

function openSettingsWindow() {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.show();
    settingsWindow.focus();
    return;
  }

  settingsWindow = new BrowserWindow({
    width: 600,
    height: 700,
    minWidth: 520,
    minHeight: 560,
    title: "롤 스펠 오버레이 설정",
    backgroundColor: "#0c111b",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });

  settingsWindow.on("app-command", (event, cmd) => {
    if (cmd === "browser-backward" || cmd === "browser-forward") {
      event.preventDefault();
    }
  });

  settingsWindow.on("closed", () => {
    hotkeyCaptureActive = false;
    settingsWindow = null;
  });

  settingsWindow.loadFile("settings.html").catch(error => log(`settings load failed: ${error.stack}`));
}

async function finishRoiPick(result) {
  unregisterRoiPickerShortcuts();
  hotkeyCaptureActive = false;
  const resolve = pendingRoiPickResolve;
  pendingRoiPickResolve = null;

  if (roiPickerWindow && !roiPickerWindow.isDestroyed()) {
    const win = roiPickerWindow;
    roiPickerWindow = null;
    try { win.close(); } catch {}
  }

  let finalResult = result || { ok: false, canceled: true };
  if (finalResult.ok && finalResult.roi && !finalResult.preview?.jpegBase64) {
    // Wait briefly for the picker overlay to finish disappearing before snapping a clean preview
    await new Promise(r => setTimeout(r, 80));
    try {
      const frame = await screenCaptureWorker.captureRoi(finalResult.roi, {
        force: true,
        diffThreshold: 0
      });
      if (frame?.jpegBase64) {
        finalResult = {
          ...finalResult,
          preview: {
            jpegBase64: frame.jpegBase64,
            width: frame.width,
            height: frame.height
          }
        };
      }
    } catch (error) {
      log(`roi pick preview failed: ${error.message || error}`);
    }
  }

  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.show();
    settingsWindow.focus();
  }

  if (typeof resolve === "function") {
    resolve(finalResult);
  }
}

function openRoiPickerWindow(options = {}) {
  if (roiPickerWindow && !roiPickerWindow.isDestroyed()) {
    finishRoiPick({ ok: false, canceled: true });
  }

  return new Promise(resolve => {
    pendingRoiPickResolve = resolve;
    hotkeyCaptureActive = true;

    const display = screen.getPrimaryDisplay();
    const { x, y, width, height } = display.bounds;
    const startInPrepare = Boolean(options?.prepareMode);

    if (settingsWindow && !settingsWindow.isDestroyed() && settingsWindow.isVisible()) {
      settingsWindow.hide();
    }

    // Pre-warm screen capture worker while user activates Tab/tooltip in LoL
    screenCaptureWorker.warmUp();

    const win = new BrowserWindow({
      x,
      y,
      width,
      height,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      focusable: !startInPrepare,
      alwaysOnTop: true,
      skipTaskbar: true,
      hasShadow: false,
      backgroundColor: "#00000000",
      webPreferences: {
        preload: path.join(__dirname, "preload.js"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false
      }
    });

    roiPickerWindow = win;
    win.setAlwaysOnTop(true, "screen-saver");
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

    const query = {
      label: String(options?.label || "영역 선택"),
      prepare: startInPrepare ? "1" : "0",
      grid: String(options?.gridMode || ""),
      gapRatio: Number.isFinite(Number(options?.gapRatio)) ? String(options.gapRatio) : ""
    };
    const initRoi = options?.initialRoi;
    if (initRoi && typeof initRoi === "object") {
      query.xPct = String(initRoi.xPct ?? "");
      query.yPct = String(initRoi.yPct ?? "");
      query.wPct = String(initRoi.wPct ?? "");
      query.hPct = String(initRoi.hPct ?? "");
    }

    win.on("closed", () => {
      unregisterRoiPickerShortcuts();
      if (roiPickerWindow === win) {
        roiPickerWindow = null;
      }
      if (pendingRoiPickResolve) {
        finishRoiPick({ ok: false, canceled: true });
      }
    });

    win.loadFile("roi-picker.html", { query })
      .then(() => {
        if (!win.isDestroyed()) {
          if (startInPrepare) {
            armRoiPickerPrepareMode(win);
          } else {
            win.show();
            win.focus();
          }
        }
      })
      .catch(error => {
        log(`roi picker load failed: ${error.stack || error}`);
        finishRoiPick({ ok: false, error: String(error.message || error) });
      });
  });
}

function createWindow() {
  log("createWindow");
  const position = loadWindowPosition();

  mainWindow = new BrowserWindow({
    width: DEFAULT_WIDTH,
    height: DEFAULT_HEIGHT,
    x: position.x,
    y: position.y,
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    focusable: false,
    alwaysOnTop: true,
    skipTaskbar: false,
    hasShadow: false,
    backgroundColor: "#00000000",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  captureFixedWindowSize();

  mainWindow.setAlwaysOnTop(true, "screen-saver");
  mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  mainWindow.on("move", scheduleWindowPositionSave);
  mainWindow.on("close", () => {
    flushWindowPosition();
    if (settingsWindow && !settingsWindow.isDestroyed()) {
      settingsWindow.close();
    }
  });
  mainWindow.on("closed", () => {
    log("window closed");
    stopWindowDrag();
    stopMousePassthroughTimer();
    mouseEventsIgnored = false;
    mousePassthroughLocked = false;
    mouseInteractiveRegions = [];
    fixedWindowSize = null;
    clearTimeout(windowStateSaveTimer);
    windowStateSaveTimer = null;
    mainWindow = null;
  });
  mainWindow.webContents.on("context-menu", event => {
    event.preventDefault();
  });
  mainWindow.webContents.on("render-process-gone", (_event, details) => {
    log(`render process gone: ${JSON.stringify(details)}`);
  });
  mainWindow.loadFile("index.html").then(() => log("index loaded")).catch(error => log(`load failed: ${error.stack}`));
}

app.whenReady().then(() => {
  log("app ready");

  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    if (permission === "media" || permission === "audioCapture") {
      return callback(true);
    }
    callback(false);
  });

  createWindow();

  globalShortcut.register("Control+Shift+R", () => {
    if (!mainWindow) return;
    mainWindow.setSize(DEFAULT_WIDTH, DEFAULT_HEIGHT);
    captureFixedWindowSize();
    mainWindow.center();
  });

  registerDynamicHotkeys();
  syncAutoCaptureWatchers();
  liveClientMonitor.start();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("will-quit", () => {
  liveClientMonitor.stop();
  winHotkeyWatcher.stop();
  multiKeyTriggerWatcher.stop();
  autoCaptureManager.stopAll();
  screenCaptureWorker.stop();
  stopWindowDrag();
  stopMousePassthroughTimer();
  flushWindowPosition();
  log("will quit");
  globalShortcut.unregisterAll();
});

app.on("window-all-closed", () => {
  log("window all closed");
  if (process.platform !== "darwin") app.quit();
});

process.on("uncaughtException", error => {
  log(`uncaught exception: ${error.stack}`);
});

process.on("unhandledRejection", error => {
  log(`unhandled rejection: ${error?.stack || error}`);
});

ipcMain.handle("overlay:minimize", () => {
  mainWindow?.minimize();
});

ipcMain.handle("overlay:close", () => {
  mainWindow?.close();
});

ipcMain.handle("overlay:reset-window", () => {
  if (!mainWindow) return;
  mainWindow.setSize(DEFAULT_WIDTH, DEFAULT_HEIGHT);
  captureFixedWindowSize();
  mainWindow.center();
});

ipcMain.on("overlay:set-mouse-passthrough", (event, config) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) return;
  updateMousePassthroughConfig(config);
});

ipcMain.on("overlay:drag-start", event => {
  if (!mainWindow || event.sender !== mainWindow.webContents) return;
  startWindowDrag();
});

ipcMain.on("overlay:drag-end", event => {
  if (!mainWindow || event.sender !== mainWindow.webContents) return;
  stopWindowDrag();
});

ipcMain.handle("overlay:get-sync-config", () => {
  try {
    if (!fs.existsSync(syncConfigPath)) {
      return { enabled: false, serverUrl: "", canControl: true };
    }
    const config = JSON.parse(fs.readFileSync(syncConfigPath, "utf8").replace(/^\uFEFF/, ""));
    return {
      enabled: Boolean(config.enabled),
      serverUrl: String(config.serverUrl || "").replace(/\/+$/, ""),
      room: String(config.room || "team1"),
      canControl: config.canControl !== false
    };
  } catch (error) {
    log(`sync config read failed: ${error.stack || error}`);
    return { enabled: false, serverUrl: "", canControl: true };
  }
});

ipcMain.handle("overlay:open-settings", () => {
  openSettingsWindow();
});

ipcMain.handle("overlay:get-settings", () => {
  return currentSettings;
});

ipcMain.handle("overlay:save-settings", (_event, partial) => {
  const prevRiotKey = currentSettings.riotApiKey;
  const prevRiotRegion = currentSettings.riotRegion;
  const prevLiveEnabled = currentSettings.liveClientEnabled;
  currentSettings = settingsStore.save(partial);
  registerDynamicHotkeys();
  syncAutoCaptureWatchers();

  if (prevRiotKey !== currentSettings.riotApiKey || prevRiotRegion !== currentSettings.riotRegion) {
    liveClientMonitor.resetRiotLookup();
  } else if (prevLiveEnabled !== currentSettings.liveClientEnabled || currentSettings.liveClientEnabled) {
    liveClientMonitor.pollOnce();
  }

  sendToAllWindows("overlay:settings-updated", currentSettings);
  return {
    settings: currentSettings,
    voiceHotkeyRegistered: Boolean(registeredVoiceHotkey)
  };
});

ipcMain.handle("overlay:get-live-state", () => {
  return latestLiveState;
});

ipcMain.handle("overlay:recognize-voice", async (_event, payload) => {
  try {
    const result = await recognizeVoiceAudio({
      wavBase64: payload?.wavBase64,
      settings: currentSettings,
      lanes: payload?.lanes || latestLiveState?.lanes || [],
      slots: payload?.slots || null
    });
    let commands = result.commands || [];
    if (payload?.fromAutoWindow) {
      commands = autoCaptureManager.filterVoiceCommands(commands);
    } else if (commands.length > 0) {
      autoCaptureManager.markApplied(commands);
    }
    log(`voice recognized (${result.provider}, auto=${Boolean(payload?.fromAutoWindow)}): "${result.transcript}" -> ${commands.length} cmd(s)`);
    return { ok: true, ...result, commands };
  } catch (error) {
    log(`voice recognition failed: ${error.stack || error}`);
    return { ok: false, error: String(error.message || error), transcript: "", commands: [] };
  }
});

ipcMain.handle("overlay:capture-roi-preview", async (_event, roi) => {
  try {
    const frame = await screenCaptureWorker.captureRoi(roi || currentSettings.autoCaptureRoi, {
      force: true,
      diffThreshold: 0
    });
    return {
      ok: true,
      jpegBase64: frame.jpegBase64,
      width: frame.width,
      height: frame.height
    };
  } catch (error) {
    log(`roi preview capture failed: ${error.message || error}`);
    return { ok: false, error: String(error.message || error) };
  }
});

ipcMain.handle("overlay:test-vision-capture", async (_event, roi) => {
  try {
    const frame = await screenCaptureWorker.captureRoi(roi || currentSettings.autoCaptureRoi, {
      force: true,
      diffThreshold: 0
    });
    const elapsed = latestLiveState?.connected
      ? Math.max(0, (Date.now() - Number(latestLiveState.fetchedAt || Date.now())) / 1000)
      : 0;
    const gameTimeSeconds = latestLiveState?.connected ? Number(latestLiveState.gameTime || 0) + elapsed : 0;
    const analysis = await analyzeChatScreenshot({
      jpegBase64: frame.jpegBase64,
      settings: currentSettings,
      lanes: latestLiveState?.lanes || [],
      allies: latestLiveState?.allies || [],
      gameTimeSeconds
    });
    return {
      ok: true,
      jpegBase64: frame.jpegBase64,
      width: frame.width,
      height: frame.height,
      model: analysis.model,
      rawText: analysis.rawText,
      events: analysis.events
    };
  } catch (error) {
    log(`vision test failed: ${error.message || error}`);
    return { ok: false, error: String(error.message || error) };
  }
});

ipcMain.handle("overlay:test-voice-text", (_event, payload) => {
  const transcript = String(payload?.text || "").trim();
  const lanes = payload?.lanes || latestLiveState?.lanes || [];
  const commands = parseVoiceCommands(transcript, { lanes, slots: payload?.slots || null });
  if (commands.length > 0 && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("overlay:apply-voice-commands", {
      transcript,
      commands
    });
  }
  return { ok: true, transcript, commands };
});

ipcMain.handle("overlay:pick-roi", (_event, options) => {
  return openRoiPickerWindow(options);
});

ipcMain.on("overlay:roi-picker-result", (_event, result) => {
  finishRoiPick(result);
});

ipcMain.on("overlay:roi-picker-prepare", () => {
  if (roiPickerWindow && !roiPickerWindow.isDestroyed()) {
    armRoiPickerPrepareMode(roiPickerWindow);
  }
});

ipcMain.on("overlay:set-hotkey-capture", (_event, active) => {
  hotkeyCaptureActive = Boolean(active);
});
