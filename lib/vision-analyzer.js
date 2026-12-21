const { LANE_NAMES, resolveSlotForCommand } = require("./voice-parser");
const { parseModelSpec } = require("./voice-stt");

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
    const rawSlotIds = Array.isArray(slots?.[idx])
      ? slots[idx].map(s => s?.id).filter(Boolean)
      : (Array.isArray(lane.spells) ? lane.spells : []);
    // TopQuestTeleport is stored in JUG's row slot 1 for UI layout, NOT equipped by JUG
    const slotIds = idx === 1
      ? rawSlotIds.filter(id => id !== "TopQuestTeleport")
      : rawSlotIds;
    const codeList = slotIds.map(id => SPELL_ID_TO_CODE[id]).filter(Boolean);
    // TOP (idx 0) without Teleport can always gain Top Quest Teleport (Q) as a 3rd spell
    if (idx === 0 && !codeList.includes("T") && !codeList.includes("Q")) {
      codeList.push("Q");
    }
    const codes = codeList.join("");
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
    "Spell codes: F=점멸/플, T=순간이동/텔(기본 스펠), Q=강력 순간이동 (상단 공격로 퀘스트 보상) / 탑 퀘스트 텔 (TOP 전용), E=탈진, C=정화, I=점화, H=회복/힐, B=방어막/베리어, G=유체화.",
    "STRICT Rules:",
    "- ONLY extract a spell if the chat message EXPLICITLY contains the Korean word '사용' for that spell (e.g. '오리아나 - 점멸 사용', '문도 박사 님이 강력 순간이동 (상단 공격로 퀘스트 보상) 사용', '점멸 사용', '순간이동 사용', '탈진 사용', '정화 사용', '방어막 사용', '플 사용', '텔 사용').",
    "- Long LoL chat messages often wrap onto the next line without a new timestamp (for example, '00:34 ...: 문도 박사 님이 강력 순간이동 (상단 공격로 퀘스트 보상)' on one line followed immediately by '사용' on the next line). Treat wrapped continuation lines as part of the SAME message!",
    "- If the word '사용' is NOT clearly written for that message (e.g. just '오리아나 - 점멸', '점멸', '노플', '상단 퀘스트 완료!', ready ping, or cooldown ping without '사용'), DO NOT extract it — IGNORE IT.",
    "- If TOP (lane 0) uses '강력 순간이동 (상단 공격로 퀘스트 보상)' with '사용', output 0Q (or 0Q@MM:SS) when TOP did not start with T, or 0T if TOP started with T.",
    "- Only output spell codes that the enemy champion actually has in the ENEMY list above (do not confuse 정화(C) with 점화(I)).",
    "- IGNORE ally spell messages, '상단 퀘스트 완료!' announcements, ultimate/QWER/item pings, kill/death messages, and chat timestamps older than 75 seconds before current game time.",
    "- Output ONLY comma-separated items in format <laneIndex><spellCode> or <laneIndex><spellCode>@MM:SS (include @MM:SS if chat timestamp is visible).",
    "- If no recent enemy summoner spell message with '사용' is visible, reply ONLY -"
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
  const regex = /([0-4])([FTQECIHBG])(?:@(\d{1,2}):(\d{2}))?/gi;
  let match;

  while ((match = regex.exec(cleaned)) !== null) {
    let laneIndex = Number(match[1]);
    const spellId = CODE_TO_SPELL_ID[match[2].toUpperCase()];
    if (!spellId) continue;
    // Top Quest Teleport always belongs to TOP (lane 0), stored in UI row 1 slot 1
    if (spellId === "TopQuestTeleport") {
      laneIndex = 0;
    }

    let chatTimestampSec = null;
    if (match[3] !== undefined && match[4] !== undefined) {
      const mm = Number(match[3]);
      const ss = Number(match[4]);
      if (Number.isFinite(mm) && Number.isFinite(ss) && ss >= 0 && ss < 60) {
        chatTimestampSec = mm * 60 + ss;
      }
    }

    const resolved = slots ? resolveSlotForCommand(laneIndex, spellId, slots) : null;
    const rowIndex = resolved
      ? resolved.rowIndex
      : (spellId === "TopQuestTeleport" ? 1 : laneIndex);
    const slotIndex = resolved
      ? resolved.slotIndex
      : (spellId === "TopQuestTeleport" ? 1 : null);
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
    // TopQuestTeleport is always valid for TOP (tracked in row 1 slot 1 next to JUG spell)
    if (evt.spellId === "TopQuestTeleport") return true;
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
