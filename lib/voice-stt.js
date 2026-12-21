const {
  LANE_NAMES,
  isComplexConversationalSentence,
  parseVoiceCommands,
  resolveSlotForCommand
} = require("./voice-parser");

const DEFAULT_MODELS = {
  gemini: "gemini-transcribe-1",
  openai: "gpt-transcribe",
  groq: "whisper-large-v3-turbo"
};

const GEMINI_TRANSCRIBE_FALLBACKS = ["gemini-transcribe-1", "gemini-3.5-transcribe"];
const OPENAI_TRANSCRIBE_FALLBACKS = ["gpt-transcribe", "gpt-4o-mini-transcribe"];
const OPENAI_INTERPRET_FALLBACKS = ["gpt-6-luna", "gpt-6.2-sol", "gpt-5.4-nano", "gpt-5.4-mini", "gpt-4.1-mini", "gpt-4o-mini"];

const SPELL_ID_TO_CODE = {
  SummonerFlash: "F",
  SummonerTeleport: "T",
  TopQuestTeleport: "Q",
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
  Q: "TopQuestTeleport",
  E: "SummonerExhaust",
  C: "SummonerBoost",
  I: "SummonerDot",
  H: "SummonerHeal",
  B: "SummonerBarrier",
  G: "SummonerHaste"
};

function parseModelSpec(spec, fallbackProvider = "gemini", fallbackModel = "gemini-transcribe-1") {
  const raw = String(spec || "").trim();
  if (!raw || raw === "local" || raw === "none") {
    return { provider: "local", model: "" };
  }
  const idx = raw.indexOf(":");
  if (idx > 0) {
    return {
      provider: raw.slice(0, idx).toLowerCase(),
      model: raw.slice(idx + 1).trim()
    };
  }
  return { provider: fallbackProvider, model: raw || fallbackModel };
}

function buildCompactEnemyLines(lanes = [], slots = []) {
  return LANE_NAMES.map((laneName, idx) => {
    const lane = lanes[idx] || {};
    const champ = lane.championName || lane.championKey || laneName;
    const rawIds = Array.isArray(slots?.[idx])
      ? slots[idx].map(s => s?.id).filter(Boolean)
      : (Array.isArray(lane.spells) ? lane.spells : []);
    const filteredIds = idx === 1 ? rawIds.filter(id => id !== "TopQuestTeleport") : rawIds;
    const codeList = filteredIds.map(id => SPELL_ID_TO_CODE[id]).filter(Boolean);
    if (idx === 0 && !codeList.includes("T") && !codeList.includes("Q")) {
      codeList.push("Q");
    }
    const codes = codeList.join("");
    return `${idx}:${champ}${codes ? `(${codes})` : ""}`;
  }).join(" ");
}

function buildTranscribeHintPrompt(lanes = []) {
  const champs = (lanes || []).map(l => l?.championName).filter(Boolean).join(", ");
  return `리그 오브 레전드 한국어 스펠 콜아웃. 상대 챔피언: ${champs || "미확인"}. 자주 쓰는 표현: 탑, 정글, 미드, 원딜, 서폿, 노플, 점멸, 텔, 텔포, 퀘텔, 퀘스트텔, 탈진, 정화, 점화, 힐, 방어막, 유체화, 취소, 아니다.`;
}

function buildInterpretPrompt(transcript, lanes, slots) {
  return [
    "Interpret this Korean League of Legends voice callout into compact spell code(s).",
    "Handle multi-lane calls (e.g. '미드 탑 노플' -> both MID and TOP Flash) and self-corrections (e.g. '정글 노텔 아니다 정글 노플' -> ignore retracted part).",
    `Enemies (0=TOP, 1=JUG, 2=MID, 3=ADC, 4=SUP): ${buildCompactEnemyLines(lanes, slots)}`,
    "Codes: F=플/점멸, T=텔/텔포, Q=탑 퀘스트 텔/퀘텔(TOP 전용), E=탈진, C=정화, I=점화, H=힐, B=방어막, G=유체화. Append - only if 취소/리셋/있어.",
    "Format: <laneIndex><spellCode> separated by comma. If not a spell callout, reply ONLY -",
    `Spoken text: ${JSON.stringify(transcript)}`
  ].join("\n");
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
  const regex = /([0-4])([FTQECIHBG])(-)?/gi;
  let match;
  while ((match = regex.exec(cleaned)) !== null) {
    let laneIndex = Number(match[1]);
    const spellId = CODE_TO_SPELL_ID[match[2].toUpperCase()];
    const action = match[3] ? "cancel" : "start";
    if (!spellId) continue;
    if (spellId === "TopQuestTeleport") laneIndex = 0;

    const resolved = slots ? resolveSlotForCommand(laneIndex, spellId, slots) : null;
    const rowIndex = resolved
      ? resolved.rowIndex
      : (spellId === "TopQuestTeleport" ? 1 : laneIndex);
    const slotIndex = resolved
      ? resolved.slotIndex
      : (spellId === "TopQuestTeleport" ? 1 : null);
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

function resolveApiKey(settings, provider) {
  if (provider === "openai") return String(settings?.openaiApiKey || "").trim();
  if (provider === "gemini") return String(settings?.geminiApiKey || settings?.voiceApiKey || "").trim();
  return "";
}

async function transcribeWithGemini({ wavBuffer, apiKey, model, lanes }) {
  const candidates = [model, ...GEMINI_TRANSCRIBE_FALLBACKS.filter(m => m !== model)].filter(Boolean);
  const champs = (lanes || []).map(l => l?.championName).filter(Boolean).join(", ");
  const prompt = `Transcribe this Korean League of Legends voice callout verbatim. Enemy champions: ${champs || "unknown"}. Common terms: 탑, 정글, 미드, 원딜, 서폿, 노플, 점멸, 텔, 텔포, 탈진, 정화, 점화, 힐, 방어막, 유체화, 취소, 아니다. Output ONLY the spoken Korean text, or empty if silent.`;
  const base64Audio = wavBuffer.toString("base64");

  let lastErr = "";
  for (const targetModel of candidates) {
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
              { text: prompt },
              { inline_data: { mime_type: "audio/wav", data: base64Audio } }
            ]
          }
        ],
        generationConfig: {
          temperature: 0,
          maxOutputTokens: 64
        }
      }),
      signal: AbortSignal.timeout(12000)
    });

    if (res.ok) {
      const data = await res.json();
      const transcript = data?.candidates?.[0]?.content?.parts?.map(p => p.text || "").join("").trim() || "";
      return {
        provider: "gemini",
        model: targetModel,
        transcript: transcript === "-" ? "" : transcript,
        usage: data?.usageMetadata || null
      };
    }

    lastErr = await res.text().catch(() => "");
    if (res.status !== 404 && res.status !== 429 && res.status !== 503) {
      throw new Error(`Gemini 전사 오류 (${res.status}): ${lastErr.slice(0, 180)}`);
    }
  }
  throw new Error(`Gemini 전사 오류: ${lastErr.slice(0, 180)}`);
}

async function transcribeWithOpenAI({ wavBuffer, apiKey, model, lanes }) {
  const candidates = [model, ...OPENAI_TRANSCRIBE_FALLBACKS.filter(m => m !== model)].filter(Boolean);
  let lastErr = "";

  for (const targetModel of candidates) {
    const form = new FormData();
    const blob = new Blob([wavBuffer], { type: "audio/wav" });
    form.append("file", blob, "callout.wav");
    form.append("model", targetModel);
    form.append("language", "ko");
    form.append("prompt", buildTranscribeHintPrompt(lanes));
    form.append("response_format", "json");

    const res = await fetch("https://api.openai.com/v1/audio/transcriptions", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
      signal: AbortSignal.timeout(12000)
    });

    if (res.ok) {
      const data = await res.json();
      return {
        provider: "openai",
        model: targetModel,
        transcript: String(data?.text || "").trim(),
        usage: null
      };
    }

    lastErr = await res.text().catch(() => "");
    if (res.status !== 404) {
      throw new Error(`OpenAI 전사 오류 (${res.status}): ${lastErr.slice(0, 180)}`);
    }
  }
  throw new Error(`OpenAI 전사 오류: ${lastErr.slice(0, 180)}`);
}

async function interpretWithGemini({ transcript, apiKey, model, lanes, slots }) {
  const targetModel = model || "gemini-4-helium";
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(targetModel)}:generateContent`;
  const lower = targetModel.toLowerCase();
  const genCfg = {
    temperature: 0,
    maxOutputTokens: 32
  };
  if (lower.includes("helium") || lower.includes("3-flash")) {
    genCfg.thinkingConfig = { thinkingLevel: "minimal" };
  } else if (lower.includes("2.5")) {
    genCfg.thinkingConfig = { thinkingBudget: 0 };
  }

  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey
    },
    body: JSON.stringify({
      contents: [{ parts: [{ text: buildInterpretPrompt(transcript, lanes, slots) }] }],
      generationConfig: genCfg
    }),
    signal: AbortSignal.timeout(9000)
  });

  if (!res.ok) return { commands: [], model: targetModel, rawText: "" };
  const data = await res.json();
  const rawText = data?.candidates?.[0]?.content?.parts?.map(p => p.text || "").join("").trim() || "";
  return {
    commands: parseCompactGeminiOutput(rawText, { lanes, slots }),
    model: targetModel,
    rawText
  };
}

function resolveOpenAIEffort(modelName, requestedEffort = "high") {
  const req = String(requestedEffort || "high").toLowerCase();
  const valid = ["none", "low", "medium", "high"].includes(req) ? req : "high";
  if (/sol|astra/i.test(modelName) && valid === "none") return "low";
  return valid;
}

async function interpretWithOpenAI({ transcript, apiKey, model, lanes, slots, reasoningEffort = "high" }) {
  const candidates = [model, ...OPENAI_INTERPRET_FALLBACKS.filter(m => m !== model)].filter(Boolean);
  const prompt = buildInterpretPrompt(transcript, lanes, slots);

  for (const llmModel of candidates) {
    const isGpt5Plus = /^gpt-5|^gpt-6|^o\d/i.test(llmModel);
    const effort = resolveOpenAIEffort(llmModel, reasoningEffort);
    const maxTokens = effort === "none" ? 64 : effort === "low" ? 512 : effort === "medium" ? 1024 : 1536;
    const body = isGpt5Plus
      ? {
          model: llmModel,
          reasoning_effort: effort,
          max_completion_tokens: maxTokens,
          messages: [{ role: "user", content: prompt }]
        }
      : {
          model: llmModel,
          temperature: 0,
          max_tokens: 48,
          messages: [{ role: "user", content: prompt }]
        };

    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(9000)
    });

    if (!res.ok) {
      if (res.status === 404 || res.status === 400) continue;
      return { commands: [], model: llmModel, rawText: "" };
    }

    const data = await res.json();
    const rawText = String(data?.choices?.[0]?.message?.content || "").trim();
    return {
      commands: parseCompactGeminiOutput(rawText, { lanes, slots }),
      model: llmModel,
      rawText
    };
  }
  return { commands: [], model: candidates[0] || "", rawText: "" };
}

async function recognizeVoiceAudio({ wavBase64, settings, lanes = [], slots = [] }) {
  const wavBuffer = Buffer.from(String(wavBase64 || ""), "base64");
  if (wavBuffer.length < 100) {
    return { provider: "none", transcript: "", commands: [] };
  }

  const stage1Spec = parseModelSpec(
    settings?.voiceTranscribeModel || "gemini:gemini-transcribe-1",
    "gemini",
    "gemini-transcribe-1"
  );
  const stage2Spec = parseModelSpec(
    settings?.voiceInterpretModel || "gemini:gemini-4-helium",
    "gemini",
    "gemini-4-helium"
  );

  // Stage 1: Transcribe audio to Korean text
  const stage1Key = resolveApiKey(settings, stage1Spec.provider);
  if (!stage1Key) {
    const label = stage1Spec.provider === "openai" ? "OpenAI" : "Gemini";
    throw new Error(`1단계 전사용 ${label} API 키가 설정되지 않았습니다. 설정(⚙)에서 입력해 주세요.`);
  }

  const stage1 =
    stage1Spec.provider === "openai"
      ? await transcribeWithOpenAI({ wavBuffer, apiKey: stage1Key, model: stage1Spec.model, lanes })
      : await transcribeWithGemini({ wavBuffer, apiKey: stage1Key, model: stage1Spec.model, lanes });

  const transcript = stage1.transcript;
  let commands = parseVoiceCommands(transcript, { lanes, slots });
  let stage = `${stage1.model}+local`;

  // Stage 2: Interpret with selected LLM (can be a different provider!) when local parser
  // couldn't parse OR the sentence is complex/conversational
  const shouldRunStage2 =
    stage2Spec.provider !== "local"
    && transcript
    && (commands.length === 0 || isComplexConversationalSentence(transcript));

  if (shouldRunStage2) {
    const stage2Key = resolveApiKey(settings, stage2Spec.provider);
    if (stage2Key) {
      try {
        const stage2 =
          stage2Spec.provider === "openai"
            ? await interpretWithOpenAI({
                transcript,
                apiKey: stage2Key,
                model: stage2Spec.model,
                lanes,
                slots,
                reasoningEffort: settings?.voiceInterpretReasoningEffort || "high"
              })
            : await interpretWithGemini({ transcript, apiKey: stage2Key, model: stage2Spec.model, lanes, slots });

        if (stage2.commands.length > 0 || commands.length === 0) {
          commands = stage2.commands;
          stage = `${stage1.model}+${stage2.model}`;
        }
      } catch {}
    }
  }

  return {
    provider: `${stage1.provider}->${stage2Spec.provider}`,
    model: stage1.model,
    stage,
    transcript,
    commands,
    usage: stage1.usage || null
  };
}

module.exports = {
  DEFAULT_MODELS,
  parseModelSpec,
  parseCompactGeminiOutput,
  recognizeVoiceAudio
};
