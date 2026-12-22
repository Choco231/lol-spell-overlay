const { analyzeChatScreenshot } = require("./vision-analyzer");
const { resolveLocalCosmicFromOcr } = require("./local-cosmic-ocr");

const MAX_SPELL_COOLDOWN_SEC = {
  TopQuestTeleport: 420,
  SummonerFlash: 300,
  SummonerTeleport: 300,
  SummonerExhaust: 240,
  SummonerHeal: 240,
  SummonerHaste: 240,
  SummonerBoost: 240,
  SummonerDot: 180,
  SummonerBarrier: 180
};

function createAutoCaptureDeduplicator({ rollingWindowMs = 45000 } = {}) {
  const seenExactTimestamps = new Set();
  const lastStartedBySlot = new Map();

  function reset() {
    seenExactTimestamps.clear();
    lastStartedBySlot.clear();
  }

  function canonicalSlotKey(evt) {
    if (evt.spellId === "TopQuestTeleport" || (evt.rowIndex === 1 && evt.slotIndex === 1)) {
      return "0:TopQuestTeleport";
    }
    return `${evt.laneIndex}:${evt.spellId}`;
  }

  function filterNewEvents(events, { nowMs = Date.now(), currentGameTimeSec = null } = {}) {
    const accepted = [];
    // Process chronologically (oldest still-active chat line first) so double-pings anchor to the earliest cast time
    const ordered = (Array.isArray(events) ? events.slice() : []).sort((a, b) => {
      const ta = Number.isFinite(a?.chatTimestampSec) ? a.chatTimestampSec : Infinity;
      const tb = Number.isFinite(b?.chatTimestampSec) ? b.chatTimestampSec : Infinity;
      return ta - tb;
    });

    for (const evt of ordered) {
      const slotKey = canonicalSlotKey(evt);
      const maxAgeSec = MAX_SPELL_COOLDOWN_SEC[evt.spellId] || 300;
      let tsKey = null;

      // Keep ALL earlier visible chat lines whose cooldown can still be active; only ignore expired ones
      if (Number.isFinite(evt.chatTimestampSec)) {
        tsKey = `${slotKey}@${evt.chatTimestampSec}`;
        if (seenExactTimestamps.has(tsKey)) continue;
        if (Number.isFinite(currentGameTimeSec)) {
          const ageSec = currentGameTimeSec - evt.chatTimestampSec;
          if (ageSec >= maxAgeSec || ageSec < -15) continue;
        }
      }

      // Compute exact backdated startedAtMs based on chat timestamp or frame capture time
      let startedAtMs = evt.capturedAt || nowMs;
      if (Number.isFinite(evt.chatTimestampSec) && Number.isFinite(currentGameTimeSec)) {
        const elapsedSec = Math.max(0, currentGameTimeSec - evt.chatTimestampSec);
        startedAtMs = nowMs - elapsedSec * 1000;
      }

      const lastStarted = lastStartedBySlot.get(slotKey);
      if (evt.action !== "cancel" && Number.isFinite(lastStarted)) {
        // Ignore duplicate pings of the same cast (even if re-read minutes later) or older lines behind a newer cast
        if (Math.abs(startedAtMs - lastStarted) < rollingWindowMs || startedAtMs < lastStarted) {
          if (tsKey) seenExactTimestamps.add(tsKey);
          continue;
        }
      }

      if (tsKey) seenExactTimestamps.add(tsKey);
      if (evt.action === "cancel") {
        lastStartedBySlot.delete(slotKey);
      } else {
        lastStartedBySlot.set(slotKey, startedAtMs);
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
        lastStartedBySlot.delete(slotKey);
      } else {
        lastStartedBySlot.set(slotKey, Number(cmd.startedAtMs) || nowMs);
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
  logger = () => {},
  captureDelayMs = 200,
  analyzeFn = analyzeChatScreenshot
}) {
  const dedup = createAutoCaptureDeduplicator();
  const verifiedCosmicLanes = new Set();
  let active = false;
  let debounceTimer = null;
  let backgroundTimer = null;
  let inFlight = false;
  let pendingFollowup = false;
  let pendingTooltipPromise = null;
  let lastTriggerKey = "";

  function getInterpolatedGameTime(live) {
    if (!live?.connected) return null;
    const elapsed = Math.max(0, (Date.now() - Number(live.fetchedAt || Date.now())) / 1000);
    return Number(live.gameTime || 0) + elapsed;
  }

  function getUnverifiedInspirationLanes(live) {
    const lanes = Array.isArray(live?.lanes) ? live.lanes : [];
    return lanes
      .filter(lane =>
        lane?.present
        && lane?.hasInspiration === true
        && typeof lane?.exactCosmic !== "boolean"
        && !verifiedCosmicLanes.has(lane.laneIndex)
      )
      .map(lane => lane.laneIndex);
  }

  function shouldCaptureCosmicTooltip(settings, live, keyName) {
    if (!settings?.cosmicTooltipEnabled) return false;
    if (!/\btab\b/i.test(String(keyName || ""))) return false;
    const gameTime = getInterpolatedGameTime(live);
    const maxSec = Number(settings?.cosmicTooltipMaxGameSec || 600);
    if (!Number.isFinite(gameTime) || gameTime > maxSec) return false;

    return getUnverifiedInspirationLanes(live).length > 0;
  }

  function emitStatus(extra = {}) {
    onStatusChange({
      active,
      triggerKey: lastTriggerKey,
      ...extra
    });
  }

  function clearActiveIfIdle() {
    if (!inFlight && !debounceTimer && !pendingFollowup && active) {
      active = false;
      lastTriggerKey = "";
      emitStatus();
    }
  }

  function stopWindow() {
    clearTimeout(debounceTimer);
    debounceTimer = null;
    pendingFollowup = false;
    pendingTooltipPromise = null;
    if (!active) return;
    active = false;
    lastTriggerKey = "";
    emitStatus();
  }

  async function runSingleCapture({ reason = "trigger", force = false, tooltipTask = null } = {}) {
    if (inFlight) return;
    const settings = getSettings();
    const live = getLiveState();
    if (!settings?.autoCaptureEnabled || !live?.connected || live?.isAram) {
      clearActiveIfIdle();
      return;
    }

    inFlight = true;
    try {
      const frame = await captureWorker.captureRoi(settings.autoCaptureRoi, {
        force,
        diffThreshold: force ? 0 : 2.0
      });

      if (!frame.changed || !frame.jpegBase64) {
        return;
      }

      let tooltipJpegBase64 = null;
      if (tooltipTask) {
        try {
          const tipRes = await tooltipTask;
          if (tipRes?.jpegBase64) {
            // Fast path (~0.25s, 0 KRW): try local Windows OCR on tooltip + chat before Vision AI!
            let handledLocally = false;
            if (typeof captureWorker.ocrBase64 === "function" && Array.isArray(tipRes.ocrLines) && tipRes.ocrLines.length > 0) {
              const chatOcr = await captureWorker.ocrBase64(frame.jpegBase64).catch(() => null);
              if (chatOcr?.available) {
                const localRes = resolveLocalCosmicFromOcr({
                  tooltipLines: tipRes.ocrLines,
                  chatLines: chatOcr.lines || [],
                  lanes: live.lanes || [],
                  verifiedCosmicLanes
                });
                if (localRes.status === "resolved" && localRes.cosmicUpdate) {
                  const u = localRes.cosmicUpdate;
                  verifiedCosmicLanes.add(u.laneIndex);
                  handledLocally = true;
                  logger(`local-ocr instant cosmic [${u.lane}:${u.hasCosmic ? "ON" : "OFF"}(${u.observedCooldownSec}s)]`);
                  onCommandsDetected({
                    source: "local-ocr",
                    model: "windows-ocr",
                    transcript: "",
                    commands: [],
                    cosmicUpdates: [u]
                  });
                } else if (localRes.status === "skip-non-inspiration" || localRes.status === "already-verified") {
                  handledLocally = true;
                }
              }
            }
            if (!handledLocally) {
              tooltipJpegBase64 = tipRes.jpegBase64;
            }
          }
        } catch (tipErr) {
          logger(`cosmic tooltip capture skipped: ${tipErr.message || tipErr}`);
        }
      }

      const gameTimeSeconds = getInterpolatedGameTime(live) || 0;
      const unverifiedInspirationLanes = tooltipJpegBase64 ? getUnverifiedInspirationLanes(live) : [];
      const analysis = await analyzeFn({
        jpegBase64: frame.jpegBase64,
        tooltipJpegBase64,
        settings,
        lanes: live.lanes || [],
        allies: live.allies || [],
        gameTimeSeconds,
        unverifiedInspirationLanes
      });

      const rawEvents = (analysis.events || []).map(evt => ({
        ...evt,
        capturedAt: frame.capturedAt
      }));

      const freshEvents = dedup.filterNewEvents(rawEvents, {
        nowMs: Date.now(),
        currentGameTimeSec: gameTimeSeconds
      });

      const newCosmicUpdates = [];
      for (const item of Array.isArray(analysis.cosmicUpdates) ? analysis.cosmicUpdates : []) {
        const laneInfo = live.lanes?.[item.laneIndex];
        if (!laneInfo?.present || laneInfo?.hasInspiration !== true) continue;
        if (typeof laneInfo?.exactCosmic === "boolean") continue;
        if (verifiedCosmicLanes.has(item.laneIndex)) continue;
        verifiedCosmicLanes.add(item.laneIndex);
        newCosmicUpdates.push(item);
      }

      if (freshEvents.length > 0 || newCosmicUpdates.length > 0) {
        const cosmicLog = newCosmicUpdates.length > 0
          ? ` cosmic=[${newCosmicUpdates.map(u => `${u.lane}:${u.hasCosmic ? "ON" : "OFF"}(${u.observedCooldownSec}s)`).join(",")}]`
          : "";
        logger(
          `auto-capture (${reason}, ${analysis.model}) detected ${freshEvents.length} spell(s)${cosmicLog}: ${analysis.rawText}`
        );
        onCommandsDetected({
          source: "vision",
          model: analysis.model,
          transcript: `화면감지: ${analysis.rawText}`,
          commands: freshEvents,
          cosmicUpdates: newCosmicUpdates
        });
      } else {
        logger(`auto-capture (${reason}, ${analysis.model}) no new spell: ${analysis.rawText || "-"}`);
      }
    } catch (error) {
      logger(`auto-capture frame failed: ${error.message || error}`);
    } finally {
      inFlight = false;
      if (pendingFollowup) {
        pendingFollowup = false;
        const tipTask = pendingTooltipPromise;
        pendingTooltipPromise = null;
        scheduleInstantCapture(lastTriggerKey || "Followup", tipTask);
      } else {
        clearActiveIfIdle();
      }
    }
  }

  function scheduleInstantCapture(keyName, tooltipTask = null) {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      runSingleCapture({ reason: `trigger:${keyName}`, force: true, tooltipTask });
    }, Math.max(0, Number(captureDelayMs) || 0));
  }

  function captureTooltipWithLocalOcr(roi) {
    return captureWorker
      .captureRoi(roi, { force: true, diffThreshold: 0 })
      .then(async tipFrame => {
        if (!tipFrame?.changed || !tipFrame?.jpegBase64) return null;
        let ocrLines = [];
        if (typeof captureWorker.ocrBase64 === "function") {
          try {
            const ocr = await captureWorker.ocrBase64(tipFrame.jpegBase64);
            if (ocr?.available && Array.isArray(ocr.lines)) {
              ocrLines = ocr.lines;
            }
          } catch {}
        }
        return { jpegBase64: tipFrame.jpegBase64, ocrLines };
      })
      .catch(() => null);
  }

  function trigger(keyName = "Manual") {
    const settings = getSettings();
    const live = getLiveState();
    if (!settings?.autoCaptureEnabled) return false;
    if (!live?.connected || live?.isAram) return false;

    lastTriggerKey = keyName;
    if (!active) {
      active = true;
      emitStatus();
    }

    // Capture the Tab spell-cooldown tooltip IMMEDIATELY (t=0ms) and run local OCR in parallel while waiting for chat
    const tipTask = shouldCaptureCosmicTooltip(settings, live, keyName)
      ? captureTooltipWithLocalOcr(settings.cosmicTooltipRoi)
      : null;

    if (inFlight) {
      // Queue one follow-up shot so rapid pings while Vision is busy are never missed
      pendingFollowup = true;
      if (tipTask) pendingTooltipPromise = tipTask;
      logger(`auto-capture queued follow-up snapshot by [${keyName}]`);
    } else {
      logger(`auto-capture snapshot triggered by [${keyName}]${tipTask ? " (+0-10m tooltip)" : ""}`);
      scheduleInstantCapture(keyName, tipTask);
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
      if (!active && !inFlight) {
        runSingleCapture({ reason: "bg-poll", force: false });
      }
    }, Math.max(3, sec) * 1000);
  }

  function onNewGame() {
    stopWindow();
    dedup.reset();
    verifiedCosmicLanes.clear();
    // Pre-warm screen capture + local OCR worker on game start so the VERY FIRST click captures in ~13ms!
    if (getSettings()?.autoCaptureEnabled && typeof captureWorker.warmUp === "function") {
      captureWorker.warmUp();
    }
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
