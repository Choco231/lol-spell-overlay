const { analyzeChatScreenshot } = require("./vision-analyzer");

function createAutoCaptureDeduplicator({ rollingWindowMs = 45000 } = {}) {
  const seenExactTimestamps = new Set();
  const lastAppliedBySlot = new Map();

  function reset() {
    seenExactTimestamps.clear();
    lastAppliedBySlot.clear();
  }

  function canonicalSlotKey(evt) {
    if (evt.spellId === "TopQuestTeleport" || (evt.rowIndex === 1 && evt.slotIndex === 1)) {
      return "0:TopQuestTeleport";
    }
    return `${evt.laneIndex}:${evt.spellId}`;
  }

  function filterNewEvents(events, { nowMs = Date.now(), currentGameTimeSec = null } = {}) {
    const accepted = [];
    for (const evt of Array.isArray(events) ? events : []) {
      const slotKey = canonicalSlotKey(evt);

      // If chat timestamp is present, ignore stale chat lines (> 75s old) or already-processed lines
      if (Number.isFinite(evt.chatTimestampSec)) {
        const tsKey = `${slotKey}@${evt.chatTimestampSec}`;
        if (seenExactTimestamps.has(tsKey)) continue;
        if (Number.isFinite(currentGameTimeSec)) {
          const ageSec = currentGameTimeSec - evt.chatTimestampSec;
          if (ageSec > 75 || ageSec < -10) continue;
        }
        seenExactTimestamps.add(tsKey);
      }

      const lastApplied = lastAppliedBySlot.get(slotKey) || 0;
      if (evt.action !== "cancel" && nowMs - lastApplied < rollingWindowMs) {
        continue;
      }

      if (evt.action === "cancel") {
        lastAppliedBySlot.delete(slotKey);
      } else {
        lastAppliedBySlot.set(slotKey, nowMs);
      }

      // Compute exact backdated startedAtMs based on chat timestamp or frame capture time
      let startedAtMs = evt.capturedAt || nowMs;
      if (Number.isFinite(evt.chatTimestampSec) && Number.isFinite(currentGameTimeSec)) {
        const elapsedSec = Math.max(0, currentGameTimeSec - evt.chatTimestampSec);
        startedAtMs = nowMs - elapsedSec * 1000;
      }

      accepted.push({
        ...evt,
        startedAtMs
      });
    }
    return accepted;
  }

  function markManualOrVoiceApplied(commands, nowMs = Date.now()) {
    for (const cmd of Array.isArray(commands) ? commands : []) {
      const slotKey = canonicalSlotKey(cmd);
      if (cmd.action === "cancel") {
        lastAppliedBySlot.delete(slotKey);
      } else {
        lastAppliedBySlot.set(slotKey, nowMs);
      }
    }
  }

  return { reset, filterNewEvents, markManualOrVoiceApplied };
}

function createAutoCaptureManager({
  getSettings,
  getLiveState,
  captureWorker,
  onStatusChange = () => {},
  onCommandsDetected = () => {},
  logger = () => {}
}) {
  const dedup = createAutoCaptureDeduplicator();
  let windowActive = false;
  let windowStartedAt = 0;
  let windowEndsAt = 0;
  let tickTimer = null;
  let backgroundTimer = null;
  let inFlight = false;
  let lastTriggerKey = "";

  function getInterpolatedGameTime(live) {
    if (!live?.connected) return null;
    const elapsed = Math.max(0, (Date.now() - Number(live.fetchedAt || Date.now())) / 1000);
    return Number(live.gameTime || 0) + elapsed;
  }

  function emitStatus(extra = {}) {
    const settings = getSettings();
    onStatusChange({
      active: windowActive,
      endsAt: windowEndsAt,
      triggerKey: lastTriggerKey,
      voiceEnabled: Boolean(settings?.autoCaptureVoiceEnabled),
      ...extra
    });
  }

  function stopWindow() {
    clearTimeout(tickTimer);
    tickTimer = null;
    if (!windowActive) return;
    windowActive = false;
    windowStartedAt = 0;
    windowEndsAt = 0;
    lastTriggerKey = "";
    emitStatus();
    logger("auto-capture 21s window ended");
  }

  async function runSingleCapture({ reason = "window" } = {}) {
    if (inFlight) return;
    const settings = getSettings();
    const live = getLiveState();
    if (!settings?.autoCaptureEnabled || !live?.connected || live?.isAram) return;

    inFlight = true;
    try {
      const frame = await captureWorker.captureRoi(settings.autoCaptureRoi, {
        force: false,
        diffThreshold: 2.0
      });

      if (!frame.changed || !frame.jpegBase64) {
        return;
      }

      const gameTimeSeconds = getInterpolatedGameTime(live) || 0;
      const analysis = await analyzeChatScreenshot({
        jpegBase64: frame.jpegBase64,
        settings,
        lanes: live.lanes || [],
        allies: live.allies || [],
        gameTimeSeconds
      });

      const rawEvents = (analysis.events || []).map(evt => ({
        ...evt,
        capturedAt: frame.capturedAt
      }));

      const freshEvents = dedup.filterNewEvents(rawEvents, {
        nowMs: Date.now(),
        currentGameTimeSec: gameTimeSeconds
      });

      if (freshEvents.length > 0) {
        logger(
          `auto-capture (${reason}, ${analysis.model}) detected ${freshEvents.length} spell(s): ${analysis.rawText}`
        );
        onCommandsDetected({
          source: "vision",
          model: analysis.model,
          transcript: `화면감지: ${analysis.rawText}`,
          commands: freshEvents
        });
      }
    } catch (error) {
      logger(`auto-capture frame failed: ${error.message || error}`);
    } finally {
      inFlight = false;
    }
  }

  function scheduleNextWindowTick(delayMs) {
    clearTimeout(tickTimer);
    tickTimer = setTimeout(async () => {
      if (!windowActive) return;
      const now = Date.now();
      if (now >= windowEndsAt) {
        stopWindow();
        return;
      }

      await runSingleCapture({ reason: `trigger:${lastTriggerKey}` });

      if (!windowActive) return;
      const settings = getSettings();
      const intervalMs = Math.max(1500, Number(settings?.autoCaptureIntervalMs || 3000));
      const remainingMs = windowEndsAt - Date.now();
      if (remainingMs <= 300) {
        stopWindow();
      } else {
        scheduleNextWindowTick(Math.min(intervalMs, remainingMs));
      }
    }, delayMs);
  }

  function trigger(keyName = "Manual") {
    const settings = getSettings();
    const live = getLiveState();
    if (!settings?.autoCaptureEnabled) return false;
    if (!live?.connected || live?.isAram) return false;

    const now = Date.now();
    const durationMs = Math.max(6000, Number(settings.autoCaptureDurationMs || 21000));
    lastTriggerKey = keyName;

    if (!windowActive) {
      windowActive = true;
      windowStartedAt = now;
      windowEndsAt = now + durationMs;
      logger(`auto-capture window started by [${keyName}] for ${Math.round(durationMs / 1000)}s`);
      emitStatus();
      // First capture 1.5s after trigger (gives user time to ping or finish typing), then every 3s
      scheduleNextWindowTick(1500);
    } else {
      // Smoothly extend active window (capped at 2x duration from initial start to avoid infinite runs)
      const maxEnd = windowStartedAt + durationMs * 2;
      windowEndsAt = Math.min(maxEnd, now + durationMs);
      emitStatus();
    }
    return true;
  }

  function syncBackgroundPolling() {
    clearInterval(backgroundTimer);
    backgroundTimer = null;
    const settings = getSettings();
    const sec = Number(settings?.autoCaptureBackgroundPollSec || 0);
    if (!settings?.autoCaptureEnabled || sec <= 0) return;
    backgroundTimer = setInterval(() => {
      if (!windowActive) {
        runSingleCapture({ reason: "bg-poll" });
      }
    }, Math.max(3, sec) * 1000);
  }

  function onNewGame() {
    stopWindow();
    dedup.reset();
    captureWorker.resetDiff().catch(() => {});
  }

  function onDisconnect() {
    stopWindow();
  }

  function filterVoiceCommands(commands, nowMs = Date.now()) {
    return dedup.filterNewEvents(commands, { nowMs });
  }

  function markApplied(commands) {
    dedup.markManualOrVoiceApplied(commands, Date.now());
  }

  function stopAll() {
    stopWindow();
    clearInterval(backgroundTimer);
    backgroundTimer = null;
  }

  return {
    trigger,
    stopWindow,
    syncBackgroundPolling,
    onNewGame,
    onDisconnect,
    filterVoiceCommands,
    markApplied,
    stopAll
  };
}

module.exports = {
  createAutoCaptureDeduplicator,
  createAutoCaptureManager
};
