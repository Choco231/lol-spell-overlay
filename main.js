const path = require("node:path");
const fs = require("node:fs");
const { app, BrowserWindow, globalShortcut, ipcMain, screen } = require("electron");

let mainWindow;
let dragOffset = null;
let windowDragTimer = null;
let fixedWindowSize = null;
let windowStateSaveTimer = null;
let mousePassthroughTimer = null;
let mouseEventsIgnored = false;
let mousePassthroughLocked = false;
let mouseInteractiveRegions = [];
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
  fs.appendFileSync(logPath, `${new Date().toISOString()} ${message}\n`);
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
  mainWindow.on("close", flushWindowPosition);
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
  createWindow();

  globalShortcut.register("Control+Shift+R", () => {
    if (!mainWindow) return;
    mainWindow.setSize(DEFAULT_WIDTH, DEFAULT_HEIGHT);
    captureFixedWindowSize();
    mainWindow.center();
  });

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("will-quit", () => {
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

