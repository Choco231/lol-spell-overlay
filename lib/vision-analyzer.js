const { LANE_NAMES, resolveSlotForCommand } = require("./voice-parser");
const { parseModelSpec } = require("./voice-stt");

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

const OPENAI_VISION_FALLBACKS = ["gpt-6.2-sol", "gpt-6-luna", "gpt-5.4-mini", "gpt-4.1-mini", "gpt-4o-mini"];
const GEMINI_VISION_FALLBACKS = ["gemini-4-helium", "gemini-3.5-flash-lite"];

function formatGameClock(seconds) {
  const safe = Math.max(0, Math.floor(Number(seconds) || 0));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function buildEnemyContext(lanes = [], slots = []) {
  return LANE_NAMES.map((laneName, idx) => {
    const lane = lanes[idx] || {};
    const champ = lane.championName || lane.championKey || laneName;
    const slotIds = Array.isArray(slots?.[idx])
      ? slots[idx].map(s => s?.id).filter(Boolean)
      : (Array.isArray(lane.spells) ? lane.spells : []);
    const codes = slotIds.map(id => SPELL_ID_TO_CODE[id]).filter(Boolean).join("");
    return `${idx}:${champ}${codes ? `(${codes})` : ""}`;
  }).join(" ");
}

function buildVisionPrompt({ lanes = [], allies = [], slots = [], gameTimeSeconds = 0 }) {
  const allyList = (allies || []).map(a => a?.championName).filter(Boolean).join(", ");
  const clock = formatGameClock(gameTimeSeconds);
  return [
    "Read this cropped League of Legends Korean chat box screenshot carefully and extract ONLY ENEMY summoner spell usage lines.",
    `Current game time: ${clock}`,
    `ENEMY team (0=TOP, 1=JUG, 2=MID, 3=ADC, 4=SUP) with their equipped spells: ${buildEnemyContext(lanes, slots)}`,
    `ALLY team (IGNORE all pings/messages for these champions): ${allyList || "unknown"}`,
    "Spell codes: F=점멸/플, T=순간이동/텔, E=탈진, C=정화, I=점화, H=회복/힐, B=방어막/베리어, G=유체화.",
    "STRICT Rules:",
    "- ONLY extract a spell if the chat line EXPLICITLY contains the Korean word '사용' right after/with the spell (e.g. '오리아나 - 점멸 사용', '점멸 사용', '순간이동 사용', '탈진 사용', '정화 사용', '방어막 사용', '플 사용', '텔 사용').",
    "- If the word '사용' is NOT clearly written on that chat line (e.g. just '오리아나 - 점멸', '점멸', '노플', ready ping, cooldown ping without '사용'), DO NOT extract it — IGNORE IT.",
    "- Only output spell codes that the enemy champion actually has equipped in the ENEMY list above (do not confuse 정화(C) with 점화(I)).",
    "- IGNORE ally spell messages, ultimate/QWER/item pings, kill/death messages, and chat timestamps older than 75 seconds before current game time.",
    "- Output ONLY comma-separated items in format <laneIndex><spellCode> or <laneIndex><spellCode>@MM:SS (include @MM:SS if chat timestamp is visible).",
    "- If no recent enemy summoner spell line with '사용' is visible, reply ONLY -"
  ].join("\n");
}

function parseVisionSpellOutput(rawText, { slots = null } = {}) {
  const cleaned = String(rawText || "")
    .replace(/[`"'\r\n]/g, " ")
    .trim();

  if (!cleaned || cleaned === "-" || cleaned.toLowerCase() === "none") {
    return [];
  }

  const events = [];
  const seen = new Set();
  const regex = /([0-4])([FTECIHBG])(?:@(\d{1,2}):(\d{2}))?/gi;
  let match;

  while ((match = regex.exec(cleaned)) !== null) {
    const laneIndex = Number(match[1]);
    const spellId = CODE_TO_SPELL_ID[match[2].toUpperCase()];
    if (!spellId) continue;

    let chatTimestampSec = null;
    if (match[3] !== undefined && match[4] !== undefined) {
      const mm = Number(match[3]);
      const ss = Number(match[4]);
      if (Number.isFinite(mm) && Number.isFinite(ss) && ss >= 0 && ss < 60) {
        chatTimestampSec = mm * 60 + ss;
      }
    }

    const resolved = slots ? resolveSlotForCommand(laneIndex, spellId, slots) : null;
    const rowIndex = resolved ? resolved.rowIndex : laneIndex;
    const slotIndex = resolved ? resolved.slotIndex : null;
    const dedupeKey = `${rowIndex}:${slotIndex}:${spellId}:${chatTimestampSec ?? "no-ts"}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    events.push({
      laneIndex,
      lane: LANE_NAMES[laneIndex],
      spellId,
      action: "start",
      rowIndex,
      slotIndex,
      chatTimestampSec
    });
  }

  return events;
}

function resolveOpenAIEffort(modelName, requestedEffort = "high") {
  const req = String(requestedEffort || "high").toLowerCase();
  const valid = ["none", "low", "medium", "high"].includes(req) ? req : "high";
  // gpt-6.2-sol / astra require minimum 'low' (rejects 'none' with HTTP 400)
  if (/sol|astra/i.test(modelName) && valid === "none") return "low";
  return valid;
}

async function callOpenAIVision({ jpegBase64, apiKey, model, prompt, reasoningEffort = "high" }) {
  const candidates = [model, ...OPENAI_VISION_FALLBACKS.filter(m => m !== model)].filter(Boolean);
  let lastErr = "";

  for (const targetModel of candidates) {
    const isGpt5Plus = /^gpt-5|^gpt-6|^o\d/i.test(targetModel);
    const effort = resolveOpenAIEffort(targetModel, reasoningEffort);
    const maxTokens = effort === "none" ? 64 : effort === "low" ? 512 : effort === "medium" ? 1024 : 1536;
    const messages = [
      {
        role: "user",
        content: [
          { type: "text", text: prompt },
          {
            type: "image_url",
            image_url: {
              url: `data:image/jpeg;base64,${jpegBase64}`,
              detail: "high"
            }
          }
        ]
      }
    ];
    const body = isGpt5Plus
      ? {
          model: targetModel,
          reasoning_effort: effort,
          max_completion_tokens: maxTokens,
          messages
        }
      : {
          model: targetModel,
          temperature: 0,
          max_tokens: 48,
          messages
        };

    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000)
    });

    if (res.ok) {
      const data = await res.json();
      const rawText = String(data?.choices?.[0]?.message?.content || "").trim();
      return { provider: "openai", model: targetModel, rawText };
    }

    lastErr = await res.text().catch(() => "");
    if (res.status !== 404 && res.status !== 400) {
      throw new Error(`OpenAI Vision 오류 (${res.status}): ${lastErr.slice(0, 160)}`);
    }
  }
  throw new Error(`OpenAI Vision 오류: ${lastErr.slice(0, 160)}`);
}

async function callGeminiVision({ jpegBase64, apiKey, model, prompt }) {
  const candidates = [model, ...GEMINI_VISION_FALLBACKS.filter(m => m !== model)].filter(Boolean);
  let lastErr = "";

  for (const targetModel of candidates) {
    const lower = targetModel.toLowerCase();
    const genCfg = { temperature: 0, maxOutputTokens: 48 };
    if (lower.includes("helium") || lower.includes("3-flash")) {
      genCfg.thinkingConfig = { thinkingLevel: "minimal" };
    } else if (lower.includes("2.5")) {
      genCfg.thinkingConfig = { thinkingBudget: 0 };
    }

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
              { inline_data: { mime_type: "image/jpeg", data: jpegBase64 } }
            ]
          }
        ],
        generationConfig: genCfg
      }),
      signal: AbortSignal.timeout(10000)
    });

    if (res.ok) {
      const data = await res.json();
      const rawText = data?.candidates?.[0]?.content?.parts?.map(p => p.text || "").join("").trim() || "";
      return { provider: "gemini", model: targetModel, rawText };
    }

    lastErr = await res.text().catch(() => "");
    if (res.status !== 404 && res.status !== 429 && res.status !== 503) {
      throw new Error(`Gemini Vision 오류 (${res.status}): ${lastErr.slice(0, 160)}`);
    }
  }
  throw new Error(`Gemini Vision 오류: ${lastErr.slice(0, 160)}`);
}

async function analyzeChatScreenshot({
  jpegBase64,
  settings,
  lanes = [],
  allies = [],
  slots = null,
  gameTimeSeconds = 0
}) {
  const spec = parseModelSpec(
    settings?.autoCaptureVisionModel || "gemini:gemini-4-helium",
    "gemini",
    "gemini-4-helium"
  );

  const apiKey = spec.provider === "openai"
    ? String(settings?.openaiApiKey || "").trim()
    : String(settings?.geminiApiKey || settings?.voiceApiKey || "").trim();

  if (!apiKey) {
    const label = spec.provider === "openai" ? "OpenAI" : "Gemini";
    throw new Error(`화면 분석용 ${label} API 키가 설정되지 않았습니다.`);
  }

  const prompt = buildVisionPrompt({ lanes, allies, slots, gameTimeSeconds });
  const reasoningEffort = settings?.autoCaptureReasoningEffort || "high";
  const result = spec.provider === "openai"
    ? await callOpenAIVision({ jpegBase64, apiKey, model: spec.model, prompt, reasoningEffort })
    : await callGeminiVision({ jpegBase64, apiKey, model: spec.model, prompt });

  const events = parseVisionSpellOutput(result.rawText, { slots }).filter(evt => {
    const laneSpells = Array.isArray(lanes?.[evt.laneIndex]?.spells) ? lanes[evt.laneIndex].spells : [];
    if (laneSpells.length === 0) return true;
    if (laneSpells.includes(evt.spellId)) return true;
    // Allow TOP Teleport when TopQuestTeleport is tracked on row 1
    if (evt.laneIndex === 0 && evt.spellId === "SummonerTeleport") return true;
    return false;
  });
  return {
    provider: result.provider,
    model: result.model,
    rawText: result.rawText,
    events
  };
}

module.exports = {
  buildVisionPrompt,
  parseVisionSpellOutput,
  analyzeChatScreenshot
};
