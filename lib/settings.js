const fs = require("node:fs");
const path = require("node:path");

const DEFAULT_SETTINGS = {
  liveClientEnabled: true,
  autoSpells: true,
  autoIonian: true,
  autoCosmicFromInspiration: true,
  closeOnAram: true,
  riotApiKey: "",
  riotRegion: "kr",
  voiceEnabled: false,
  voiceProvider: "gemini",
  voiceTranscribeModel: "gemini:gemini-transcribe-1",
  voiceInterpretModel: "gemini:gemini-4-helium",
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
  voiceBeep: true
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

  return {
    liveClientEnabled: input.liveClientEnabled !== false,
    autoSpells: input.autoSpells !== false,
    autoIonian: input.autoIonian !== false,
    autoCosmicFromInspiration: input.autoCosmicFromInspiration !== false,
    closeOnAram: input.closeOnAram !== false,
    riotApiKey: String(input.riotApiKey || "").trim(),
    riotRegion: VALID_REGIONS.has(riotRegion) ? riotRegion : DEFAULT_SETTINGS.riotRegion,
    voiceEnabled: Boolean(input.voiceEnabled),
    voiceProvider: voiceTranscribeModel.startsWith("openai:") ? "openai" : "gemini",
    voiceTranscribeModel,
    voiceInterpretModel,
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
    voiceBeep: input.voiceBeep !== false
  };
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
