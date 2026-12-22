const { analyzeChatScreenshot } = require("./vision-analyzer");
const {
  parseTooltipOcr,
  inferModifiersFromCooldown,
  resolveLocalModifiersFromOcr
} = require("./local-cosmic-ocr");
const { LANE_NAMES } = require("./voice-parser");

// Default LoL Tab scoreboard inter-lane gap ratio (gap / spell-pair height), empirically 31/70 ≈ 0.44.
// Customizable per user via settings.freeTabSpellGapRatio (0.00 = no gap .. 1.00 = gap equals pair height).
const DEFAULT_TAB_GRID_GAP_RATIO = 0.44;

function resolveFreeClickSpell(
  cursor,
  gridRoi,
  lanes = [],
  gapRatio = DEFAULT_TAB_GRID_GAP_RATIO,
  { allowManualSlots = false } = {}
) {
  if (!cursor || !gridRoi) return null;
  const x = Number(cursor.xPct);
  const y = Number(cursor.yPct);
  const gx = Number(gridRoi.xPct);
  const gy = Number(gridRoi.yPct);
  const gw = Number(gridRoi.wPct);
  const gh = Number(gridRoi.hPct);
  if (![x, y, gx, gy, gw, gh].every(Number.isFinite) || gw <= 0 || gh <= 0) return null;

  // Tiny 0.25% edge forgiveness so clicking right on the border of an icon still registers cleanly
  const pad = 0.25;
  if (x < gx - pad || x > gx + gw + pad || y < gy - pad || y > gy + gh + pad) {
    return null;
  }

  const gRaw = Number(gapRatio);
  const g = Number.isFinite(gRaw) ? Math.max(0, Math.min(1.2, gRaw)) : DEFAULT_TAB_GRID_GAP_RATIO;
  const stride = 1 + g;
  const totalUnits = 5 + 4 * g;
  const relY = Math.max(0, Math.min(1, (y - gy) / gh));
  const unitY = relY * totalUnits;

  let laneIndex = -1;
  let subSlot = -1;
  // Gentle border forgiveness without overlapping adjacent lanes when gapRatio is 0
  const edgePad = Math.min(0.08, g * 0.25);

  for (let i = 0; i < 5; i++) {
    const start = i * stride;
    const end = start + 1;
    if (unitY >= start - edgePad && unitY <= end + edgePad) {
      laneIndex = i;
      const localY = Math.max(0, Math.min(1, unitY - start));
      subSlot = localY < 0.5 ? 0 : 1;
      break;
    }
  }

  if (laneIndex < 0 || subSlot < 0) {
    // Clicked inside the empty dark gap between two enemy champions -> ignore!
    return null;
  }

  const lane = lanes?.[laneIndex];
  const rawList = Array.isArray(lane?.rawSpells) && lane.rawSpells.length > 0
    ? lane.rawSpells
    : (Array.isArray(lane?.spells) ? lane.spells : []);
  const spellId = rawList[subSlot] || null;
  if (spellId) {
    if (spellId === "SummonerSmite" || spellId === "TopQuestTeleport") {
      return null;
    }
    return {
      laneIndex,
      lane: LANE_NAMES[laneIndex],
      spellId,
      subSlot,
      slotIndex: null
    };
  }

  // Manual (Riot Live Client API disabled) fallback: map directly to the overlay's manual slot
  if (allowManualSlots) {
    return {
      laneIndex,
      lane: LANE_NAMES[laneIndex],
      spellId: null,
      subSlot,
      slotIndex: laneIndex === 1 ? 0 : subSlot
    };
  }

  return null;
}

function extractRepeatedChatPingEvents(pingEvents, {
  requiredCount = 2,
  windowSec = 5,
  deductSec = 10,
  currentGameTimeSec = null,
  capturedAt = Date.now()
} = {}) {
  const n = Math.max(1, Math.round(Number(requiredCount) || 2));
  const m = Math.max(1, Number(windowSec) || 5);
  const deduct = Math.max(0, Number(deductSec) || 0);
  const bySlot = new Map();

  for (const evt of Array.isArray(pingEvents) ? pingEvents : []) {
    const key = evt.spellId === "TopQuestTeleport"
      ? "0:TopQuestTeleport"
      : `${evt.laneIndex}:${evt.spellId}`;
    if (!bySlot.has(key)) bySlot.set(key, []);
    bySlot.get(key).push(evt);
  }

  const promoted = [];
  for (const list of bySlot.values()) {
    // Separate timestamped vs untimestamped pings
    const tsList = list
      .filter(e => Number.isFinite(e.chatTimestampSec))
      .sort((a, b) => a.chatTimestampSec - b.chatTimestampSec);

    if (tsList.length >= n) {
      // Find a cluster of >= n pings whose timestamps span <= m seconds (prefer the earliest valid cluster that isn't expired)
      let matchedCluster = null;
      for (let i = 0; i <= tsList.length - n; i++) {
        const first = tsList[i];
        const nth = tsList[i + n - 1];
        if (n === 1 || (nth.chatTimestampSec - first.chatTimestampSec) <= m) {
          if (Number.isFinite(currentGameTimeSec)) {
            const maxAge = MAX_SPELL_COOLDOWN_SEC[first.spellId] || 300;
            const age = currentGameTimeSec - first.chatTimestampSec;
            if (age >= maxAge || age < -15) continue;
          }
          matchedCluster = first;
          break;
        }
      }
      if (matchedCluster) {
        const adjustedTs = Math.max(0, matchedCluster.chatTimestampSec - deduct);
        promoted.push({
          ...matchedCluster,
          chatTimestampSec: adjustedTs,
          capturedAt: capturedAt - deduct * 1000,
          fromMultiPing: true
        });
        continue;
      }
    }

    // Untimestamped fallback (when player has LoL chat timestamps disabled)
    const noTsList = list.filter(e => !Number.isFinite(e.chatTimestampSec));
    if (noTsList.length >= n) {
      promoted.push({
        ...noTsList[0],
        capturedAt: capturedAt - deduct * 1000,
        fromMultiPing: true
      });
    }
  }
  return promoted;
}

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
    if (!evt.spellId && Number.isInteger(evt.slotIndex)) {
      return `${evt.laneIndex}:slot:${evt.slotIndex}`;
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
  const verifiedCosmicLanes = new Map();
  const lastFreeOcrAtByLane = new Map();
  const freeClickHistory = new Map();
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

  function shouldAttachVisionCosmicBackup(settings, live, keyName) {
    if (settings?.liveClientEnabled === false) return false;
    if (!settings?.cosmicTooltipEnabled) return false;
    if (!/\btab\b/i.test(String(keyName || ""))) return false;
    const gameTime = getInterpolatedGameTime(live);
    const maxSec = Number(settings?.cosmicTooltipMaxGameSec || 600);
    if (!Number.isFinite(gameTime) || gameTime > maxSec) return false;

    return getUnverifiedInspirationLanes(live).length > 0;
  }

  function shouldCaptureTooltipForAiMode(settings, live, keyName) {
    if (!settings?.cosmicTooltipEnabled) return false;
    if (!/\btab\b/i.test(String(keyName || ""))) return false;
    // Paid Vision AI backup only runs during 0-10m for unverified Inspiration lanes
    const visionBackup = shouldAttachVisionCosmicBackup(settings, live, keyName);
    // Free local Windows OCR runs ALL game long (0 KRW!) so ADC quest slot-7 boots, MID Crimson Lucidity,
    // TOP Unleashed TP, and early Cosmic Insight are all detected automatically at zero API cost!
    const localOcrOnly = settings?.liveClientEnabled !== false && typeof captureWorker.ocrBase64 === "function";
    if (!visionBackup && !localOcrOnly) return null;
    return { visionBackup, localOcrOnly };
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
    const requiresLive = settings?.liveClientEnabled !== false;
    if (!settings?.autoCaptureEnabled || (requiresLive && !live?.connected) || live?.isAram) {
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
            const allowVisionBackup = Boolean(tipRes.visionBackup);
            // Fast path (~50-150ms, 0 KRW): run local Windows OCR on tooltip + chat to detect
            // Cosmic Insight, Ionian / Crimson Lucidity boots (including ADC slot 7!), and TOP Unleashed TP!
            let handledLocally = false;
            if (typeof captureWorker.ocrBase64 === "function" && Array.isArray(tipRes.ocrLines) && tipRes.ocrLines.length > 0) {
              const chatOcr = await captureWorker.ocrBase64(frame.jpegBase64).catch(() => null);
              if (chatOcr?.available) {
                const localRes = resolveLocalModifiersFromOcr({
                  tooltipLines: tipRes.ocrLines,
                  chatLines: chatOcr.lines || [],
                  lanes: live.lanes || [],
                  verifiedCosmicLanes
                });
                if (localRes.status === "resolved" && localRes.modifierUpdate) {
                  const u = localRes.modifierUpdate;
                  const laneInfo = live.lanes?.[u.laneIndex];
                  if (laneInfo?.hasInspiration === true && !verifiedCosmicLanes.has(u.laneIndex)) {
                    verifiedCosmicLanes.set(u.laneIndex, Boolean(u.hasCosmic));
                  }
                  handledLocally = true;
                  const modSummary = [
                    `cosmic=${u.hasCosmic ? "O" : "X"}`,
                    u.crimsonLucidity ? "boots=crimson(+20)" : (u.ionian ? "boots=ionian(+10)" : "boots=none"),
                    typeof u.unleashed === "boolean" ? `unleashed=${u.unleashed ? "O" : "X"}` : ""
                  ].filter(Boolean).join(",");
                  logger(`local-ocr instant mods [${u.lane}:${modSummary}(${u.observedCooldownSec}s)]`);
                  onCommandsDetected({
                    source: "local-ocr",
                    model: "windows-ocr",
                    transcript: "",
                    commands: [],
                    cosmicUpdates: [],
                    modifierUpdates: [u]
                  });
                }
              }
            }
            // Only attach Image 2 to paid Vision AI during 0-10m for unverified Inspiration lanes (NEVER after 10m -> 0 KRW!)
            if (!handledLocally && allowVisionBackup) {
              tooltipJpegBase64 = tipRes.jpegBase64;
            }
          }
        } catch (tipErr) {
          logger(`cosmic tooltip capture skipped: ${tipErr.message || tipErr}`);
        }
      }

      const gameTimeSeconds = getInterpolatedGameTime(live);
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

      // Promote repeated non-'사용' enemy spell pings (n >= 2 times within m seconds) with deductSec backdating!
      // Single click in AI mode ALWAYS requires explicit '사용'.
      if (settings.multiPingEnabled && Array.isArray(analysis.pingEvents) && analysis.pingEvents.length > 0) {
        const promoted = extractRepeatedChatPingEvents(analysis.pingEvents, {
          requiredCount: Math.max(2, Number(settings.multiPingCount) || 2),
          windowSec: Number(settings.multiPingWindowSec) || 5,
          deductSec: Number(settings.multiPingDeductSec ?? 10),
          currentGameTimeSec: gameTimeSeconds,
          capturedAt: frame.capturedAt
        });
        rawEvents.push(...promoted);
      }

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
        verifiedCosmicLanes.set(item.laneIndex, Boolean(item.hasCosmic));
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

  function captureTooltipWithLocalOcr(roi, extra = {}) {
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
        return { jpegBase64: tipFrame.jpegBase64, ocrLines, ...extra };
      })
      .catch(() => null);
  }

  async function runFreeClickTrigger(keyName, meta, settings, live) {
    const manualFallback = settings.liveClientEnabled === false;
    const hit = resolveFreeClickSpell(
      meta?.cursor,
      settings.freeTabSpellGridRoi,
      manualFallback ? [] : (live?.lanes || []),
      settings.freeTabSpellGapRatio,
      { allowManualSlots: manualFallback }
    );
    if (!hit) return false;

    const nowMs = Date.now();
    const gameTimeSec = getInterpolatedGameTime(live);
    const laneInfo = manualFallback ? null : live?.lanes?.[hit.laneIndex];

    // 1) Free Mode Local Windows OCR (0 KRW, ~50ms, works ALL game & even with Riot Live API OFF!):
    //    Reads exact tooltip cooldown seconds to detect Cosmic Insight, Ionian / Crimson Lucidity boots, and TOP Unleashed TP!
    const lastOcrAt = lastFreeOcrAtByLane.get(hit.laneIndex) || 0;
    if (
      settings.cosmicTooltipEnabled
      && /\btab\b/i.test(String(keyName || ""))
      && (nowMs - lastOcrAt >= 1500)
      && typeof captureWorker.ocrBase64 === "function"
    ) {
      lastFreeOcrAtByLane.set(hit.laneIndex, nowMs);
      captureTooltipWithLocalOcr(settings.cosmicTooltipRoi)
        .then(tipRes => {
          if (!tipRes?.ocrLines?.length) return;
          const tip = parseTooltipOcr(tipRes.ocrLines);
          if (!tip) return;
          const resolvedSpellId = tip.spellId || hit.spellId;
          if (!resolvedSpellId) return;

          const knownCosmic = verifiedCosmicLanes.has(hit.laneIndex)
            ? verifiedCosmicLanes.get(hit.laneIndex)
            : null;
          const inferred = inferModifiersFromCooldown({
            laneIndex: hit.laneIndex,
            spellId: resolvedSpellId,
            observedCooldownSec: tip.observedCooldownSec,
            lane: laneInfo,
            isUnleashedText: tip.isUnleashedText,
            knownCosmic
          });
          if (!inferred) return;

          if (!verifiedCosmicLanes.has(hit.laneIndex)) {
            verifiedCosmicLanes.set(hit.laneIndex, Boolean(inferred.hasCosmic));
          }
          const modSummary = [
            `cosmic=${inferred.hasCosmic ? "O" : "X"}`,
            inferred.crimsonLucidity ? "boots=crimson(+20)" : (inferred.ionian ? "boots=ionian(+10)" : "boots=none"),
            typeof inferred.unleashed === "boolean" ? `unleashed=${inferred.unleashed ? "O" : "X"}` : ""
          ].filter(Boolean).join(",");
          logger(`free-click local-ocr mods [${inferred.lane}:${modSummary}(${inferred.observedCooldownSec}s)]`);
          onCommandsDetected({
            source: "local-ocr",
            model: "windows-ocr",
            transcript: "",
            commands: [],
            cosmicUpdates: [],
            modifierUpdates: [inferred]
          });
        })
        .catch(() => {});
    }

    // 2) Free Mode click rule: default 2 clicks within 5s (with 3s default deduct); n=1 triggers immediately with 0s deduct
    const requiredCount = Math.max(1, Math.round(Number(settings.freeClickCount ?? 2) || 2));
    const windowMs = Math.max(1, Number(settings.freeClickWindowSec ?? 5) || 5) * 1000;
    const deductSec = requiredCount <= 1 ? 0 : Math.max(0, Number(settings.freeClickDeductSec ?? 3));
    const slotKey = hit.spellId
      ? `${hit.laneIndex}:${hit.spellId}`
      : `${hit.laneIndex}:slot:${hit.slotIndex}`;

    let shouldTrigger = false;
    let firstClickMs = nowMs;
    if (requiredCount <= 1) {
      shouldTrigger = true;
    } else {
      const prev = (freeClickHistory.get(slotKey) || []).filter(ts => nowMs - ts <= windowMs);
      prev.push(nowMs);
      if (prev.length >= requiredCount) {
        shouldTrigger = true;
        firstClickMs = prev[0];
        freeClickHistory.delete(slotKey);
      } else {
        freeClickHistory.set(slotKey, prev);
      }
    }

    if (!shouldTrigger) return true;

    const freshEvents = dedup.filterNewEvents(
      [{
        laneIndex: hit.laneIndex,
        lane: hit.lane,
        spellId: hit.spellId,
        slotIndex: hit.slotIndex,
        action: "start",
        capturedAt: firstClickMs - deductSec * 1000
      }],
      { nowMs, currentGameTimeSec: gameTimeSec }
    );

    if (freshEvents.length > 0) {
      const label = hit.spellId || `slot${Number(hit.slotIndex) + 1}`;
      logger(`free-click detected ${hit.lane} ${label} (n=${requiredCount}, deduct=${deductSec}s)`);
      onCommandsDetected({
        source: "free-click",
        model: "free-click",
        transcript: `클릭감지: ${hit.lane} ${label}`,
        commands: freshEvents,
        cosmicUpdates: []
      });
    }
    return true;
  }

  function trigger(keyName = "Manual", meta = {}) {
    const settings = getSettings();
    const live = getLiveState();
    if (!settings?.autoCaptureEnabled) return false;
    const requiresLive = settings.liveClientEnabled !== false;
    if (requiresLive && !live?.connected) return false;
    if (live?.isAram) return false;

    // Zero-API Free Mode: map Tab click coordinates directly to enemy spell slots!
    if (settings.detectionMode === "free-click") {
      runFreeClickTrigger(keyName, meta, settings, live);
      return true;
    }

    lastTriggerKey = keyName;
    if (!active) {
      active = true;
      emitStatus();
    }

    // Capture the Tab spell-cooldown tooltip IMMEDIATELY (t=0ms) and run local OCR in parallel while waiting for chat
    const tipMode = shouldCaptureTooltipForAiMode(settings, live, keyName);
    const tipTask = tipMode
      ? captureTooltipWithLocalOcr(settings.cosmicTooltipRoi, { visionBackup: tipMode.visionBackup })
      : null;

    if (inFlight) {
      // Queue one follow-up shot so rapid pings while Vision is busy are never missed
      pendingFollowup = true;
      if (tipTask) pendingTooltipPromise = tipTask;
      logger(`auto-capture queued follow-up snapshot by [${keyName}]`);
    } else {
      const tipTag = tipMode
        ? (tipMode.visionBackup ? " (+0-10m tooltip)" : " (+local-ocr tooltip)")
        : "";
      logger(`auto-capture snapshot triggered by [${keyName}]${tipTag}`);
      scheduleInstantCapture(keyName, tipTask);
    }
    return true;
  }

  function syncBackgroundPolling() {
    clearInterval(backgroundTimer);
    backgroundTimer = null;
    const settings = getSettings();
    if (!settings?.autoCaptureEnabled) return;
    // Pre-warm capture + local OCR worker so Free Mode (even with Riot API off) captures tooltips in ~17ms on 1st click
    if (settings.cosmicTooltipEnabled && typeof captureWorker.warmUp === "function") {
      captureWorker.warmUp();
    }
    if (settings?.detectionMode === "free-click") return;
    const sec = Number(settings?.autoCaptureBackgroundPollSec || 0);
    if (sec <= 0) return;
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
    lastFreeOcrAtByLane.clear();
    freeClickHistory.clear();
    // Pre-warm screen capture + local OCR worker on game start so the VERY FIRST click captures in ~13ms!
    if (getSettings()?.autoCaptureEnabled && typeof captureWorker.warmUp === "function") {
      captureWorker.warmUp();
    }
    captureWorker.resetDiff().catch(() => {});
  }

  function onDisconnect() {
    stopWindow();
    verifiedCosmicLanes.clear();
    lastFreeOcrAtByLane.clear();
    freeClickHistory.clear();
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
  resolveFreeClickSpell,
  extractRepeatedChatPingEvents,
  createAutoCaptureDeduplicator,
  createAutoCaptureManager
};
