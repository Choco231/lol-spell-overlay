const {
  LANE_NAMES,
  isComplexConversationalSentence,
  parseVoiceCommands,
  resolveSlotForCommand
} = require("./voice-parser");

const DEFAULT_MODELS = {
  gemini: "gemini-transcribe-1",
  groq: "whisper-large-v3-turbo",
  openai: "gpt-transcribe"
};

const GEMINI_STAGE2_FALLBACK_MODEL = "gemini-4-helium";
const OPENAI_STAGE1_FALLBACK_MODELS = ["gpt-transcribe", "gpt-4o-mini-transcribe"];
const OPENAI_STAGE2_FALLBACK_MODELS = ["gpt-5.4-nano", "gpt-5.4-mini", "gpt-4.1-mini", "gpt-4o-mini"];

const GEMINI_FALLBACK_MODELS = [
  "gemini-transcribe-1",
  "gemini-3.5-transcribe",
  "gemini-4-helium",
  "gemini-3.5-flash-lite"
];

const ALLOWED_SPELL_IDS = new Set([
  "SummonerFlash",
  "SummonerTeleport",
  "TopQuestTeleport",
  "SummonerBoost",
  "SummonerExhaust",
  "SummonerDot",
  "SummonerHeal",
  "SummonerBarrier",
  "SummonerHaste"
]);

const SPELL_ID_TO_CODE = {
  SummonerFlash: "F",
  SummonerTeleport: "T",
  TopQuestTeleport: "T",
  SummonerExhaust: "E",
  SummonerBoost: "C",
  SummonerDot: "I",
  SummonerHeal: "H",
  SummonerBarrier: "B",
  SummonerHaste: "G"
};

const CODE_TO_SPELL_ID = {
  F: "SummonerFlash",
  T: "SummonerTeleport",
  E: "SummonerExhaust",
  C: "SummonerBoost",
  I: "SummonerDot",
  H: "SummonerHeal",
  B: "SummonerBarrier",
  G: "SummonerHaste"
};

function buildCompactEnemyLines(lanes = [], slots = []) {
  return LANE_NAMES.map((laneName, idx) => {
    const lane = lanes[idx] || {};
    const champ = lane.championName || lane.championKey || laneName;
    const codes = Array.isArray(slots?.[idx])
      ? slots[idx].map(s => SPELL_ID_TO_CODE[s?.id]).filter(Boolean).join("")
      : "";
    return `${idx}:${champ}${codes ? `(${codes})` : ""}`;
  }).join(" ");
}

function parseCompactGeminiOutput(rawText, { lanes = [], slots = null } = {}) {
  const cleaned = String(rawText || "")
    .replace(/[`"' \r\n]/g, "")
    .trim();

  if (!cleaned || cleaned === "-" || cleaned.toLowerCase() === "none") {
    return [];
  }

  const commands = [];
  const seen = new Set();
  const regex = /([0-4])([FTECIHBG])(-)?/gi;
  let match;
  while ((match = regex.exec(cleaned)) !== null) {
    const laneIndex = Number(match[1]);
    const spellId = CODE_TO_SPELL_ID[match[2].toUpperCase()];
    const action = match[3] ? "cancel" : "start";
    if (!spellId) continue;

    const resolved = slots ? resolveSlotForCommand(laneIndex, spellId, slots) : null;
    const rowIndex = resolved ? resolved.rowIndex : laneIndex;
    const slotIndex = resolved ? resolved.slotIndex : null;
    const dedupeKey = `${rowIndex}:${slotIndex}:${spellId}:${action}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    commands.push({
      laneIndex,
      lane: LANE_NAMES[laneIndex],
      spellId,
      action,
      rowIndex,
      slotIndex
    });
  }

  if (commands.length > 0) return commands;
  return parseVoiceCommands(rawText, { lanes, slots });
}

function buildWhisperPrompt(lanes = []) {
  const champs = lanes
    .map(l => l?.championName)
    .filter(Boolean)
    .join(", ");
  return `리그 오브 레전드 스펠 콜아웃. 상대 챔피언: ${champs || "미확인"}. 자주 쓰는 표현: 탑 노플, 정글 노플, 미드 노플, 원딜 노플, 서폿 노플, 텔포, 텔, 정화, 탈진, 점화, 힐, 유체화, 방어막, 취소.`;
}

function buildGeminiGenerationConfig(targetModel) {
  const lower = String(targetModel || "").toLowerCase();
  const cfg = {
    temperature: 0,
    maxOutputTokens: lower.includes("transcribe") ? 64 : 32
  };
  if (lower.includes("2.5")) {
    cfg.thinkingConfig = { thinkingBudget: 0 };
  } else if (lower.includes("helium") || lower.includes("3-flash")) {
    cfg.thinkingConfig = { thinkingLevel: "minimal" };
  }
  return cfg;
}

function buildGeminiPrompt(targetModel, lanes, slots) {
  const lower = String(targetModel || "").toLowerCase();
  if (lower.includes("transcribe")) {
    const champs = (lanes || []).map(l => l?.championName).filter(Boolean).join(", ");
    return `Transcribe this Korean League of Legends voice callout verbatim. Enemy champions: ${champs || "unknown"}. Common terms: 탑, 정글, 미드, 원딜, 서폿, 노플, 점멸, 텔, 텔포, 탈진, 정화, 점화, 힐, 방어막, 유체화, 취소. Output ONLY the spoken Korean text, or empty if silent.`;
  }
  return [
    "Listen to this short Korean League of Legends voice callout and output ONLY spell code(s).",
    `Enemies (0=TOP, 1=JUG, 2=MID, 3=ADC, 4=SUP): ${buildCompactEnemyLines(lanes, slots)}`,
    "Spell codes: F=플/점멸, T=텔/텔포, E=탈진, C=정화, I=점화, H=힐/회복, B=방어막/베리어, G=유체화.",
    "Format: <laneIndex><spellCode> (append - only if 취소/리셋/있어). Separate multiple with comma.",
    "Match either lane name or Korean champion name/nickname accurately.",
    "If silent, noise, or not a LoL spell callout, reply ONLY -"
  ].join("\n");
}

async function runGeminiTextFallback({ transcript, apiKey, lanes, slots }) {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_STAGE2_FALLBACK_MODEL)}:generateContent`;
  const prompt = [
    "Interpret Korean League of Legends voice callout (handle multi-lane calls like '미드 탑 노플' and self-corrections like '정글 노텔 아니다 정글 노플' by ignoring retracted part). Output ONLY final spell codes.",
    `Enemies (0=TOP, 1=JUG, 2=MID, 3=ADC, 4=SUP): ${buildCompactEnemyLines(lanes, slots)}`,
    "Codes: F=플/점멸, T=텔/텔포, E=탈진, C=정화, I=점화, H=힐, B=방어막, G=유체화. Append - if 취소/리셋.",
    "Format: <laneIndex><spellCode> separated by comma. If not a spell callout, reply ONLY -",
    `Spoken text: ${JSON.stringify(transcript)}`
  ].join("\n");

  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey
    },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0,
        maxOutputTokens: 32,
        thinkingConfig: { thinkingLevel: "minimal" }
      }
    }),
    signal: AbortSignal.timeout(8000)
  });

  if (!res.ok) return { commands: [], rawText: "" };
  const data = await res.json();
  const rawText = data?.candidates?.[0]?.content?.parts?.map(p => p.text || "").join("").trim() || "";
  return {
    commands: parseCompactGeminiOutput(rawText, { lanes, slots }),
    rawText
  };
}

async function recognizeWithGemini({ wavBuffer, apiKey, model, lanes, slots }) {
  const candidates = model
    ? [model]
    : GEMINI_FALLBACK_MODELS;

  const base64Audio = wavBuffer.toString("base64");
  let response = null;
  let lastErrorText = "";
  let usedModel = candidates[0];

  for (const targetModel of candidates) {
    usedModel = targetModel;
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(targetModel)}:generateContent`;
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey
      },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              { text: buildGeminiPrompt(targetModel, lanes, slots) },
              {
                inline_data: {
                  mime_type: "audio/wav",
                  data: base64Audio
                }
              }
            ]
          }
        ],
        generationConfig: buildGeminiGenerationConfig(targetModel)
      }),
      signal: AbortSignal.timeout(12000)
    });

    if (res.ok) {
      response = res;
      break;
    }

    lastErrorText = await res.text().catch(() => "");
    if (res.status !== 404 && res.status !== 429 && res.status !== 503) {
      throw new Error(`Gemini API 오류 (${res.status}): ${lastErrorText.slice(0, 180)}`);
    }
    if (model) {
      throw new Error(`Gemini API 오류 (${res.status}): ${lastErrorText.slice(0, 180)}`);
    }
  }

  if (!response) {
    throw new Error(`Gemini API 오류 (${usedModel}): ${lastErrorText.slice(0, 180)}`);
  }

  const data = await response.json();
  const rawText = data?.candidates?.[0]?.content?.parts?.map(p => p.text || "").join("").trim() || "";
  const isTranscribeModel = String(usedModel).toLowerCase().includes("transcribe");
  let commands = isTranscribeModel
    ? parseVoiceCommands(rawText, { lanes, slots })
    : parseCompactGeminiOutput(rawText, { lanes, slots });

  let stage = isTranscribeModel ? "transcribe+local" : "direct";

  // Stage 2 fallback: in auto-hybrid mode (model === ""), escalate to gemini-4-helium (text-only)
  // when local/fuzzy parser found nothing OR when the utterance is a complex conversational sentence
  const shouldEscalateToHelium =
    !model
    && isTranscribeModel
    && rawText
    && rawText !== "-"
    && (commands.length === 0 || isComplexConversationalSentence(rawText));

  if (shouldEscalateToHelium) {
    try {
      const stage2 = await runGeminiTextFallback({ transcript: rawText, apiKey, lanes, slots });
      if (stage2.commands.length > 0 || commands.length === 0) {
        commands = stage2.commands;
        stage = "transcribe+helium";
      }
    } catch {}
  }

  return {
    provider: "gemini",
    model: usedModel,
    stage,
    transcript: rawText === "-" ? "" : rawText,
    commands,
    usage: data?.usageMetadata || null
  };
}

async function runOpenAITextFallback({ transcript, apiKey, lanes, slots, preferredModel = "" }) {
  const prompt = [
    "Interpret Korean League of Legends voice callout (handle multi-lane calls like '미드 탑 노플' and self-corrections like '정글 노텔 아니다 정글 노플' by ignoring retracted part). Output ONLY final spell codes.",
    `Enemies (0=TOP, 1=JUG, 2=MID, 3=ADC, 4=SUP): ${buildCompactEnemyLines(lanes, slots)}`,
    "Codes: F=플/점멸, T=텔/텔포, E=탈진, C=정화, I=점화, H=힐, B=방어막, G=유체화. Append - if 취소/리셋.",
    "Format: <laneIndex><spellCode> separated by comma. If not a spell callout, reply ONLY -",
    `Spoken text: ${JSON.stringify(transcript)}`
  ].join("\n");

  const candidates = preferredModel
    ? [preferredModel, ...OPENAI_STAGE2_FALLBACK_MODELS.filter(m => m !== preferredModel)]
    : OPENAI_STAGE2_FALLBACK_MODELS;

  for (const llmModel of candidates) {
    const isGpt5 = /^gpt-5|^gpt-6|^o\d/i.test(llmModel);
    const body = isGpt5
      ? {
          model: llmModel,
          reasoning_effort: "none",
          max_completion_tokens: 48,
          messages: [{ role: "user", content: prompt }]
        }
      : {
          model: llmModel,
          temperature: 0,
          max_tokens: 32,
          messages: [{ role: "user", content: prompt }]
        };

    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000)
    });

    if (!res.ok) {
      if (res.status === 404 || res.status === 400) continue;
      return { commands: [], rawText: "" };
    }

    const data = await res.json();
    const rawText = String(data?.choices?.[0]?.message?.content || "").trim();
    return {
      commands: parseCompactGeminiOutput(rawText, { lanes, slots }),
      rawText,
      llmModel
    };
  }
  return { commands: [], rawText: "" };
}

async function recognizeWithOpenAI({ wavBuffer, apiKey, model, lanes, slots }) {
  const isHybridMode = !model || String(model).startsWith("hybrid:");
  const preferredStage2Model = String(model || "").startsWith("hybrid:")
    ? String(model).slice("hybrid:".length).trim()
    : "";
  const candidates = isHybridMode ? OPENAI_STAGE1_FALLBACK_MODELS : [model];
  let response = null;
  let lastErrorText = "";
  let usedModel = candidates[0];

  for (const targetModel of candidates) {
    usedModel = targetModel;
    const form = new FormData();
    const blob = new Blob([wavBuffer], { type: "audio/wav" });
    form.append("file", blob, "callout.wav");
    form.append("model", targetModel);
    form.append("language", "ko");
    form.append("prompt", buildWhisperPrompt(lanes));
    form.append("response_format", "json");

    const res = await fetch("https://api.openai.com/v1/audio/transcriptions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`
      },
      body: form,
      signal: AbortSignal.timeout(12000)
    });

    if (res.ok) {
      response = res;
      break;
    }

    lastErrorText = await res.text().catch(() => "");
    if (res.status !== 404 || !isHybridMode) {
      throw new Error(`OPENAI API 오류 (${res.status}): ${lastErrorText.slice(0, 180)}`);
    }
  }

  if (!response) {
    throw new Error(`OPENAI API 오류 (${usedModel}): ${lastErrorText.slice(0, 180)}`);
  }

  const data = await response.json();
  const transcript = String(data?.text || "").trim();
  let commands = parseVoiceCommands(transcript, { lanes, slots });
  let stage = "openai-transcribe+local";

  // Stage 2 hybrid fallback: in hybrid mode, escalate to gpt-5.4-nano / gpt-5.4-mini
  // when local/fuzzy parser found nothing OR when the utterance is a complex conversational sentence
  const shouldEscalate =
    isHybridMode
    && transcript
    && (commands.length === 0 || isComplexConversationalSentence(transcript));

  if (shouldEscalate) {
    try {
      const stage2 = await runOpenAITextFallback({
        transcript,
        apiKey,
        lanes,
        slots,
        preferredModel: preferredStage2Model
      });
      if (stage2.commands.length > 0 || commands.length === 0) {
        commands = stage2.commands;
        stage = `openai-transcribe+${stage2.llmModel || "nano"}`;
      }
    } catch {}
  }

  return {
    provider: "openai",
    model: usedModel,
    stage,
    transcript,
    commands
  };
}

async function recognizeWithWhisperEndpoint({ endpoint, provider, wavBuffer, apiKey, model, lanes, slots }) {
  const form = new FormData();
  const blob = new Blob([wavBuffer], { type: "audio/wav" });
  form.append("file", blob, "callout.wav");
  form.append("model", model || DEFAULT_MODELS[provider]);
  form.append("language", "ko");
  form.append("prompt", buildWhisperPrompt(lanes));
  form.append("response_format", "json");

  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`
    },
    body: form,
    signal: AbortSignal.timeout(12000)
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    throw new Error(`${provider.toUpperCase()} API 오류 (${response.status}): ${errText.slice(0, 180)}`);
  }

  const data = await response.json();
  const transcript = String(data?.text || "").trim();
  const commands = parseVoiceCommands(transcript, { lanes, slots });
  return {
    provider,
    transcript,
    commands
  };
}

function resolveApiKeyForProvider(settings, provider) {
  if (provider === "openai") return String(settings?.openaiApiKey || settings?.voiceApiKey || "").trim();
  if (provider === "groq") return String(settings?.groqApiKey || settings?.voiceApiKey || "").trim();
  return String(settings?.geminiApiKey || settings?.voiceApiKey || "").trim();
}

function resolveModelForProvider(settings, provider) {
  if (provider === "openai") {
    return String(settings?.openaiModel !== undefined ? settings.openaiModel : settings?.voiceModel || "").trim();
  }
  if (provider === "gemini") {
    return String(settings?.geminiModel !== undefined ? settings.geminiModel : settings?.voiceModel || "").trim();
  }
  return String(settings?.voiceModel || "").trim();
}

async function recognizeVoiceAudio({ wavBase64, settings, lanes = [], slots = [] }) {
  const provider = String(settings?.voiceProvider || "gemini").toLowerCase();
  const apiKey = resolveApiKeyForProvider(settings, provider);
  const model = resolveModelForProvider(settings, provider);

  if (!apiKey) {
    const providerLabel = provider === "openai" ? "OpenAI" : provider === "groq" ? "Groq" : "Gemini";
    throw new Error(`${providerLabel} API 키가 설정되지 않았습니다. 설정(⚙)에서 키를 입력해 주세요.`);
  }

  const wavBuffer = Buffer.from(String(wavBase64 || ""), "base64");
  if (wavBuffer.length < 100) {
    return { provider, transcript: "", commands: [] };
  }

  if (provider === "gemini") {
    return recognizeWithGemini({ wavBuffer, apiKey, model, lanes, slots });
  }
  if (provider === "openai") {
    return recognizeWithOpenAI({ wavBuffer, apiKey, model, lanes, slots });
  }
  if (provider === "groq") {
    return recognizeWithWhisperEndpoint({
      endpoint: "https://api.groq.com/openai/v1/audio/transcriptions",
      provider: "groq",
      wavBuffer,
      apiKey,
      model,
      lanes,
      slots
    });
  }

  throw new Error(`지원하지 않는 음성 엔진입니다: ${provider}`);
}

module.exports = {
  DEFAULT_MODELS,
  parseCompactGeminiOutput,
  recognizeVoiceAudio
};
