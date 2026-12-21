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
  voiceApiKey: "",
  voiceModel: "",
  voiceHotkey: "F8",
  voiceMaxDurationMs: 10000,
  voiceSilenceMs: 450,
  voiceBeep: true
};

const VALID_REGIONS = new Set([
  "kr", "jp1", "na1", "euw1", "eun1", "oc1", "br1", "la1", "la2", "ru", "tr1", "sg2", "tw2", "vn2"
]);

const VALID_PROVIDERS = new Set(["gemini", "groq", "openai"]);

function sanitizeSettings(raw) {
  const input = raw && typeof raw === "object" ? raw : {};
  const riotRegion = String(input.riotRegion || DEFAULT_SETTINGS.riotRegion).trim().toLowerCase();
  const voiceProvider = String(input.voiceProvider || DEFAULT_SETTINGS.voiceProvider).trim().toLowerCase();

  return {
    liveClientEnabled: input.liveClientEnabled !== false,
    autoSpells: input.autoSpells !== false,
    autoIonian: input.autoIonian !== false,
    autoCosmicFromInspiration: input.autoCosmicFromInspiration !== false,
    closeOnAram: input.closeOnAram !== false,
    riotApiKey: String(input.riotApiKey || "").trim(),
    riotRegion: VALID_REGIONS.has(riotRegion) ? riotRegion : DEFAULT_SETTINGS.riotRegion,
    voiceEnabled: Boolean(input.voiceEnabled),
    voiceProvider: VALID_PROVIDERS.has(voiceProvider) ? voiceProvider : DEFAULT_SETTINGS.voiceProvider,
    voiceApiKey: String(input.voiceApiKey || "").trim(),
    voiceModel: String(input.voiceModel || "").trim(),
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
