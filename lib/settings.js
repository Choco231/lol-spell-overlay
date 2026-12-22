const fs = require("node:fs");
const path = require("node:path");
const { resolveTriggerEntries } = require("./win-key-watcher");

const DEFAULT_SETTINGS = {
  liveClientEnabled: true,
  autoSpells: true,
  autoIonian: true,
  autoCosmicFromInspiration: false,
  closeOnAram: true,
  riotApiKey: "",
  riotRegion: "kr",
  voiceEnabled: false,
  voiceProvider: "gemini",
  voiceTranscribeModel: "gemini:gemini-transcribe-1",
  voiceInterpretModel: "openai:gpt-6.2-sol",
  voiceInterpretReasoningEffort: "high",
  geminiApiKey: "",
  openaiApiKey: "",
  groqApiKey: "",
  voiceApiKey: "",
  geminiModel: "",
  openaiModel: "",
  voiceModel: "",
  voiceHotkey: "F8",
  voiceMaxDurationMs: 10000,
  voiceSilenceMs: 450,
  voiceBeep: true,
  autoCaptureEnabled: true,
  detectionMode: "ai-vision",
  autoCaptureTriggerKeys: ["Tab+MouseLeft"],
  autoCaptureBackgroundPollSec: 0,
  autoCaptureIntervalMs: 3000,
  autoCaptureDurationMs: 21000,
  autoCaptureVisionModel: "openai:gpt-6.2-sol",
  autoCaptureReasoningEffort: "high",
  autoCaptureVoiceEnabled: false,
  autoCaptureRoi: { xPct: 0, yPct: 54, wPct: 36, hPct: 36 },
  cosmicTooltipEnabled: true,
  cosmicTooltipMaxGameSec: 600,
  cosmicTooltipRoi: { xPct: 68, yPct: 48, wPct: 32, hPct: 36 },
  multiPingEnabled: true,
  multiPingCount: 2,
  multiPingWindowSec: 3,
  multiPingDeductSec: 10,
  freeClickCount: 2,
  freeClickWindowSec: 3,
  freeClickDeductSec: 3,
  freeTabSpellGridRoi: { xPct: 58, yPct: 30, wPct: 4, hPct: 36 },
  freeTabSpellGapRatio: 0.44
};

const VALID_REGIONS = new Set([
  "kr", "jp1", "na1", "euw1", "eun1", "oc1", "br1", "la1", "la2", "ru", "tr1", "sg2", "tw2", "vn2"
]);

const VALID_PROVIDERS = new Set(["gemini", "openai", "groq"]);

const VALID_TRANSCRIBE_MODELS = new Set([
  "gemini:gemini-transcribe-1",
  "gemini:gemini-3.5-transcribe",
  "openai:gpt-transcribe",
  "openai:gpt-4o-mini-transcribe",
  "openai:gpt-4o-transcribe"
]);

const VALID_INTERPRET_MODELS = new Set([
  "local",
  "openai:gpt-6-luna",
  "openai:gpt-6.2-sol",
  "openai:gpt-5.4-nano",
  "openai:gpt-5.4-mini",
  "gemini:gemini-4-helium",
  "gemini:gemini-3.5-flash-lite"
]);

const VALID_VISION_MODELS = new Set([
  "openai:gpt-6.2-sol",
  "openai:gpt-6-luna",
  "openai:gpt-5.4-mini",
  "gemini:gemini-4-helium",
  "gemini:gemini-3.5-flash-lite"
]);

const VALID_EFFORTS = new Set(["none", "low", "medium", "high"]);
const VALID_DETECTION_MODES = new Set(["ai-vision", "free-click"]);

function deriveLegacyTranscribeModel(provider, model) {
  if (provider === "openai") {
    if (model === "gpt-4o-mini-transcribe" || model === "gpt-4o-transcribe" || model === "gpt-transcribe") {
      return `openai:${model}`;
    }
    return "openai:gpt-transcribe";
  }
  if (model === "gemini-3.5-transcribe") return "gemini:gemini-3.5-transcribe";
  return "gemini:gemini-transcribe-1";
}

function deriveLegacyInterpretModel(provider, model) {
  if (provider === "openai") {
    if (model === "hybrid:gpt-5.4-mini") return "openai:gpt-5.4-mini";
    if (!model) return "openai:gpt-5.4-nano";
    return "local";
  }
  if (model === "gemini-3.5-flash-lite") return "gemini:gemini-3.5-flash-lite";
  if (model === "gemini-transcribe-1" || model === "gemini-3.5-transcribe") return "local";
  return "gemini:gemini-4-helium";
}

function sanitizeSettings(raw) {
  const input = raw && typeof raw === "object" ? raw : {};
  const riotRegion = String(input.riotRegion || DEFAULT_SETTINGS.riotRegion).trim().toLowerCase();
  const voiceProvider = String(input.voiceProvider || DEFAULT_SETTINGS.voiceProvider).trim().toLowerCase();
  const resolvedProvider = VALID_PROVIDERS.has(voiceProvider) ? voiceProvider : DEFAULT_SETTINGS.voiceProvider;

  // Migrate legacy single voiceApiKey into the corresponding per-provider key field if empty
  const legacyKey = String(input.voiceApiKey || "").trim();
  const geminiApiKey = String(
    input.geminiApiKey !== undefined
      ? input.geminiApiKey
      : (resolvedProvider === "gemini" ? legacyKey : "")
  ).trim();
  const openaiApiKey = String(
    input.openaiApiKey !== undefined
      ? input.openaiApiKey
      : (resolvedProvider === "openai" ? legacyKey : "")
  ).trim();
  const groqApiKey = String(
    input.groqApiKey !== undefined
      ? input.groqApiKey
      : (resolvedProvider === "groq" ? legacyKey : "")
  ).trim();

  const legacyModel = String(input.voiceModel || "").trim();
  const geminiModel = String(
    input.geminiModel !== undefined
      ? input.geminiModel
      : (resolvedProvider === "gemini" ? legacyModel : "")
  ).trim();
  const openaiModel = String(
    input.openaiModel !== undefined
      ? input.openaiModel
      : (resolvedProvider === "openai" ? legacyModel : "")
  ).trim();

  const rawTranscribe = String(
    input.voiceTranscribeModel !== undefined
      ? input.voiceTranscribeModel
      : deriveLegacyTranscribeModel(resolvedProvider, resolvedProvider === "openai" ? openaiModel : geminiModel)
  ).trim();
  const voiceTranscribeModel = VALID_TRANSCRIBE_MODELS.has(rawTranscribe)
    ? rawTranscribe
    : DEFAULT_SETTINGS.voiceTranscribeModel;

  const rawInterpret = String(
    input.voiceInterpretModel !== undefined
      ? input.voiceInterpretModel
      : deriveLegacyInterpretModel(resolvedProvider, resolvedProvider === "openai" ? openaiModel : geminiModel)
  ).trim();
  const voiceInterpretModel = VALID_INTERPRET_MODELS.has(rawInterpret)
    ? rawInterpret
    : DEFAULT_SETTINGS.voiceInterpretModel;

  const rawVisionModel = String(
    input.autoCaptureVisionModel !== undefined
      ? input.autoCaptureVisionModel
      : (openaiApiKey ? "openai:gpt-6.2-sol" : "gemini:gemini-4-helium")
  ).trim();
  const autoCaptureVisionModel = VALID_VISION_MODELS.has(rawVisionModel)
    ? rawVisionModel
    : DEFAULT_SETTINGS.autoCaptureVisionModel;

  const rawTriggerKeys = Array.isArray(input.autoCaptureTriggerKeys)
    ? resolveTriggerEntries(input.autoCaptureTriggerKeys).slice(0, 16).map(e => e.name)
    : DEFAULT_SETTINGS.autoCaptureTriggerKeys.slice();

  const autoCaptureRoi = sanitizeRoi(input.autoCaptureRoi, DEFAULT_SETTINGS.autoCaptureRoi);
  const cosmicTooltipRoi = sanitizeRoi(input.cosmicTooltipRoi, DEFAULT_SETTINGS.cosmicTooltipRoi);
  const freeTabSpellGridRoi = sanitizeRoi(input.freeTabSpellGridRoi, DEFAULT_SETTINGS.freeTabSpellGridRoi, 2);

  const rawDetectionMode = String(input.detectionMode || DEFAULT_SETTINGS.detectionMode).trim().toLowerCase();
  const detectionMode = VALID_DETECTION_MODES.has(rawDetectionMode) ? rawDetectionMode : DEFAULT_SETTINGS.detectionMode;

  const rawVoiceEffort = String(input.voiceInterpretReasoningEffort || DEFAULT_SETTINGS.voiceInterpretReasoningEffort).trim().toLowerCase();
  const voiceInterpretReasoningEffort = VALID_EFFORTS.has(rawVoiceEffort) ? rawVoiceEffort : DEFAULT_SETTINGS.voiceInterpretReasoningEffort;

  const rawVisionEffort = String(input.autoCaptureReasoningEffort || DEFAULT_SETTINGS.autoCaptureReasoningEffort).trim().toLowerCase();
  const autoCaptureReasoningEffort = VALID_EFFORTS.has(rawVisionEffort) ? rawVisionEffort : DEFAULT_SETTINGS.autoCaptureReasoningEffort;

  return {
    liveClientEnabled: input.liveClientEnabled !== false,
    autoSpells: input.autoSpells !== false,
    autoIonian: input.autoIonian !== false,
    autoCosmicFromInspiration: Boolean(input.autoCosmicFromInspiration),
    closeOnAram: input.closeOnAram !== false,
    riotApiKey: String(input.riotApiKey || "").trim(),
    riotRegion: VALID_REGIONS.has(riotRegion) ? riotRegion : DEFAULT_SETTINGS.riotRegion,
    voiceEnabled: Boolean(input.voiceEnabled),
    voiceProvider: voiceTranscribeModel.startsWith("openai:") ? "openai" : "gemini",
    voiceTranscribeModel,
    voiceInterpretModel,
    voiceInterpretReasoningEffort,
    geminiApiKey,
    openaiApiKey,
    groqApiKey,
    voiceApiKey: voiceTranscribeModel.startsWith("openai:") ? openaiApiKey : geminiApiKey,
    geminiModel,
    openaiModel,
    voiceModel: voiceTranscribeModel,
    voiceHotkey: String(input.voiceHotkey || DEFAULT_SETTINGS.voiceHotkey).trim() || DEFAULT_SETTINGS.voiceHotkey,
    voiceMaxDurationMs: clampNumber(input.voiceMaxDurationMs, 3000, 15000, DEFAULT_SETTINGS.voiceMaxDurationMs),
    voiceSilenceMs: clampNumber(input.voiceSilenceMs, 300, 1500, DEFAULT_SETTINGS.voiceSilenceMs),
    voiceBeep: input.voiceBeep !== false,
    autoCaptureEnabled: input.autoCaptureEnabled !== false,
    detectionMode,
    autoCaptureTriggerKeys: rawTriggerKeys.length > 0 ? rawTriggerKeys : DEFAULT_SETTINGS.autoCaptureTriggerKeys.slice(),
    autoCaptureBackgroundPollSec: clampNumber(input.autoCaptureBackgroundPollSec, 0, 30, DEFAULT_SETTINGS.autoCaptureBackgroundPollSec),
    autoCaptureIntervalMs: clampNumber(input.autoCaptureIntervalMs, 1500, 10000, DEFAULT_SETTINGS.autoCaptureIntervalMs),
    autoCaptureDurationMs: clampNumber(input.autoCaptureDurationMs, 6000, 45000, DEFAULT_SETTINGS.autoCaptureDurationMs),
    autoCaptureVisionModel,
    autoCaptureReasoningEffort,
    autoCaptureVoiceEnabled: false,
    autoCaptureRoi,
    cosmicTooltipEnabled: input.cosmicTooltipEnabled !== false,
    cosmicTooltipMaxGameSec: clampNumber(input.cosmicTooltipMaxGameSec, 60, 1800, DEFAULT_SETTINGS.cosmicTooltipMaxGameSec),
    cosmicTooltipRoi,
    multiPingEnabled: input.multiPingEnabled !== false,
    multiPingCount: clampNumber(input.multiPingCount, 2, 5, DEFAULT_SETTINGS.multiPingCount),
    multiPingWindowSec: clampNumber(input.multiPingWindowSec, 1, 30, DEFAULT_SETTINGS.multiPingWindowSec),
    multiPingDeductSec: clampNumber(input.multiPingDeductSec, 0, 60, DEFAULT_SETTINGS.multiPingDeductSec),
    freeClickCount: clampNumber(input.freeClickCount, 1, 5, DEFAULT_SETTINGS.freeClickCount),
    freeClickWindowSec: clampNumber(input.freeClickWindowSec, 1, 30, DEFAULT_SETTINGS.freeClickWindowSec),
    freeClickDeductSec: clampNumber(input.freeClickDeductSec, 0, 60, DEFAULT_SETTINGS.freeClickDeductSec),
    freeTabSpellGridRoi,
    freeTabSpellGapRatio: clampRatio(input.freeTabSpellGapRatio, 0, 1.0, DEFAULT_SETTINGS.freeTabSpellGapRatio)
  };
}

function clampRatio(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  const clamped = Math.max(min, Math.min(max, n));
  return Math.round(clamped * 100) / 100;
}

function clampDecimal(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  const clamped = Math.max(min, Math.min(max, n));
  return Math.round(clamped * 10) / 10;
}

function sanitizeRoi(roiIn, fallback, minW = 4) {
  const src = roiIn && typeof roiIn === "object" ? roiIn : fallback;
  const xPct = clampDecimal(src.xPct, 0, 96, fallback.xPct);
  const yPct = clampDecimal(src.yPct, 0, 96, fallback.yPct);
  const maxW = Math.max(minW, Math.round((100 - xPct) * 10) / 10);
  const maxH = Math.max(4, Math.round((100 - yPct) * 10) / 10);
  const wPct = clampDecimal(src.wPct, minW, maxW, Math.min(fallback.wPct, maxW));
  const hPct = clampDecimal(src.hPct, 4, maxH, Math.min(fallback.hPct, maxH));
  return { xPct, yPct, wPct, hPct };
}

function clampNumber(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function createSettingsStore(settingsDir, logger = () => {}) {
  const settingsPath = path.join(settingsDir, "user-settings.json");

  function load() {
    try {
      if (!fs.existsSync(settingsPath)) return sanitizeSettings(DEFAULT_SETTINGS);
      const raw = JSON.parse(fs.readFileSync(settingsPath, "utf8").replace(/^\uFEFF/, ""));
      return sanitizeSettings(raw);
    } catch (error) {
      logger(`settings load failed: ${error.stack || error}`);
      return sanitizeSettings(DEFAULT_SETTINGS);
    }
  }

  function save(partial) {
    const merged = sanitizeSettings({ ...load(), ...(partial || {}) });
    try {
      fs.mkdirSync(settingsDir, { recursive: true });
      fs.writeFileSync(settingsPath, JSON.stringify(merged, null, 2), "utf8");
    } catch (error) {
      logger(`settings save failed: ${error.stack || error}`);
    }
    return merged;
  }

  return { load, save, settingsPath };
}

module.exports = {
  DEFAULT_SETTINGS,
  sanitizeSettings,
  createSettingsStore
};
