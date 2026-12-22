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

const BASE_SPELL_COOLDOWNS = {
  SummonerFlash: 300,
  SummonerTeleport: 300,
  TopQuestTeleport: 420,
  SummonerExhaust: 240,
  SummonerHeal: 240,
  SummonerHaste: 240,
  SummonerBoost: 240,
  SummonerDot: 180,
  SummonerBarrier: 180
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

function buildVisionPrompt({
  lanes = [],
  allies = [],
  slots = [],
  gameTimeSeconds = 0,
  includeTooltipCooldown = false,
  unverifiedInspirationLanes = [],
  includeReadyPings = false
}) {
  const allyList = (allies || []).map(a => a?.championName).filter(Boolean).join(", ");
  const hasKnownTime = Number.isFinite(gameTimeSeconds);
  const clock = hasKnownTime ? formatGameClock(gameTimeSeconds) : "unknown";
  const hasKnownRoster = Array.isArray(lanes) && lanes.some(l => l?.present || l?.championName || l?.championKey);
  const enemyLine = hasKnownRoster
    ? `ENEMY team (0=TOP, 1=JUG, 2=MID, 3=ADC, 4=SUP) with their equipped spells: ${buildEnemyContext(lanes, slots)}`
    : "ENEMY team roster unknown (Live API disabled): infer enemy lane index (0=TOP, 1=JUG, 2=MID, 3=ADC, 4=SUP) from the champion's standard role in the chat line.";
  const lines = [
    includeTooltipCooldown
      ? "You are given TWO League of Legends Korean screenshots: Image 1 is the cropped chat box, and Image 2 is the cropped Tab spell-cooldown tooltip captured when the player clicked an enemy spell."
      : "Read this cropped League of Legends Korean chat box screenshot carefully and extract ONLY ENEMY summoner spell usage lines.",
    `Current game time: ${clock}`,
    enemyLine,
    `ALLY team (IGNORE all pings/messages for these champions): ${allyList || "unknown"}`,
    "Spell codes: F=점멸/플, T=순간이동/텔(기본 스펠), Q=강력 순간이동 (상단 공격로 퀘스트 보상) / 탑 퀘스트 텔 (TOP 전용), E=탈진, C=정화, I=점화, H=회복/힐, B=방어막/베리어, G=유체화.",
    "STRICT Rules for Image 1 (Chat Box - Used Spells):",
    "- Extract EVERY visible ENEMY summoner spell '사용' message in Image 1 — NOT just the most recent line! Include ALL earlier enemy '사용' messages still shown in the chat box (including teammate pings from earlier) as long as their timestamp is within the last 420 seconds (7 minutes) of current game time.",
    "- ONLY extract a used spell if the chat message EXPLICITLY contains the Korean word '사용' for that spell (e.g. '오리아나 - 점멸 사용', '문도 박사 님이 강력 순간이동 (상단 공격로 퀘스트 보상) 사용', '점멸 사용', '순간이동 사용', '탈진 사용', '정화 사용', '방어막 사용', '플 사용', '텔 사용').",
    "- Long LoL chat messages often wrap onto the next line without a new timestamp (for example, '00:34 ...: 문도 박사 님이 강력 순간이동 (상단 공격로 퀘스트 보상)' on one line followed immediately by '사용' on the next line). Treat wrapped continuation lines as part of the SAME message!",
    "- If the word '사용' is NOT clearly written for that message (e.g. just '오리아나 - 점멸', '점멸', '노플', '상단 퀘스트 완료!', ready ping, or cooldown ping without '사용'), DO NOT output it as a used spell.",
    "- If TOP (lane 0) uses '강력 순간이동 (상단 공격로 퀘스트 보상)' with '사용', output 0Q (or 0Q@MM:SS) when TOP did not start with T, or 0T if TOP started with T.",
    hasKnownRoster
      ? "- Only output spell codes that the enemy champion actually has in the ENEMY list above (do not confuse 정화(C) with 점화(I))."
      : "- Output the exact spell code named in the Korean chat message (do not confuse 정화(C) with 점화(I)).",
    "- IGNORE ally spell messages, '상단 퀘스트 완료!' announcements, ultimate/QWER/item pings, kill/death messages, and chat timestamps older than 420 seconds (7 minutes) before current game time."
  ];

  if (includeReadyPings) {
    lines.push(
      "Additional Rule for Image 1 (Repeated Non-'사용' Enemy Spell Pings):",
      "- For recent ENEMY summoner spell ping lines that do NOT contain '사용' (e.g. '오리아나 - 점멸', '오리아나 점멸', '오리아나 - 점멸 준비됨'), output them separately with prefix P: as P:<laneIndex><spellCode>@MM:SS (or P:<laneIndex><spellCode> if no timestamp).",
      "- IMPORTANT: Preserve EVERY repeated line! If the same enemy spell is pinged 2 or 3 times in a row (e.g. two lines of '11:20 오리아나 - 점멸'), output P:2F@11:20, P:2F@11:20 (do NOT deduplicate P: items!).",
      "- Still NEVER output non-'사용' pings without the P: prefix."
    );
  }

  if (includeTooltipCooldown) {
    const targetList = Array.isArray(unverifiedInspirationLanes) && unverifiedInspirationLanes.length > 0
      ? unverifiedInspirationLanes
          .map(idx => {
            const champ = lanes?.[idx]?.championName || lanes?.[idx]?.championKey || LANE_NAMES[idx] || idx;
            return `${idx}:${champ}`;
          })
          .join(", ")
      : "Inspiration-tree enemies only";
    lines.push(
      "Additional Rule for Image 2 (Tab Spell Cooldown Tooltip - Cosmic Insight Check):",
      `- ONLY check Cosmic Insight for these unverified Inspiration-tree enemy lane(s): ${targetList}. (Do NOT output CD tags for non-Inspiration enemies.)`,
      "- Check if Image 2 clearly shows a summoner spell tooltip with its total/max cooldown number (e.g. '재사용 대기시간 254초', '300초', '273초', '240초', '203초', '180초', '153초', or minutes+seconds like '4분 14초' -> 254).",
      "- IMPORTANT: Early-game players often Tab+Click an enemy's READY (unused) spell solely to check Cosmic Insight. In that case Image 1 shows a ping WITHOUT '사용' (e.g. '오리아나 - 점멸', '오리아나 점멸', '오리아나 - 점멸 준비됨'): DO NOT output a used spell code (no '2F'), and DO output ONLY 'CD:2F=254' (or 'CD:2F=300')!",
      "- Identify WHICH ENEMY lane and spell Image 2 belongs to by matching the spell name in Image 2 with the most recent ENEMY spell ping line in Image 1 (whether or not it contains '사용').",
      "- If clearly visible and matched to one of the Inspiration-tree enemies above, append CD:<laneIndex><spellCode>=<totalSeconds> (e.g. CD:2F=254 or CD:2F=300). Convert minutes+seconds to total integer seconds. Do NOT guess if no cooldown number is visible in Image 2."
    );
  }

  const formatParts = ["<laneIndex><spellCode>@MM:SS (for '사용' lines)"];
  if (includeReadyPings) formatParts.push("P:<laneIndex><spellCode>@MM:SS (for non-'사용' ping lines, keeping repeats)");
  if (includeTooltipCooldown) formatParts.push("CD:<laneIndex><spellCode>=<seconds> (for Image 2 tooltip)");
  lines.push(
    `- Output ONLY comma-separated items: ${formatParts.join(" and/or ")}.`,
    "- If nothing matching is visible, reply ONLY -"
  );

  return lines.filter(Boolean).join("\n");
}

function parseVisionPingEvents(rawText, { slots = null } = {}) {
  const cleaned = String(rawText || "")
    .replace(/CD:\s*[0-4][FTQECIHBG]\s*=\s*\d{1,4}/gi, " ")
    .replace(/[`"'\r\n]/g, " ")
    .trim();

  if (!cleaned || cleaned === "-" || cleaned.toLowerCase() === "none") {
    return [];
  }

  const pings = [];
  // Intentionally do NOT dedupe identical P: entries so 2 rapid pings in the same second count as 2!
  const regex = /P:\s*([0-4])([FTQECIHBG])(?:@(\d{1,2}):(\d{2}))?/gi;
  let match;
  while ((match = regex.exec(cleaned)) !== null) {
    let laneIndex = Number(match[1]);
    const spellId = CODE_TO_SPELL_ID[match[2].toUpperCase()];
    if (!spellId) continue;
    if (spellId === "TopQuestTeleport") laneIndex = 0;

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

    pings.push({
      laneIndex,
      lane: LANE_NAMES[laneIndex],
      spellId,
      action: "start",
      rowIndex,
      slotIndex,
      chatTimestampSec
    });
  }
  return pings;
}

function parseVisionTooltipCooldowns(rawText) {
  const cleaned = String(rawText || "").replace(/[`"'\r\n]/g, " ").trim();
  if (!cleaned || cleaned === "-" || cleaned.toLowerCase() === "none") {
    return [];
  }

  const results = [];
  const seen = new Set();
  const regex = /CD:\s*([0-4])([FTQECIHBG])\s*=\s*(\d{2,3})/gi;
  let match;
  while ((match = regex.exec(cleaned)) !== null) {
    let laneIndex = Number(match[1]);
    const spellId = CODE_TO_SPELL_ID[match[2].toUpperCase()];
    const observedCooldownSec = Number(match[3]);
    if (!spellId || !Number.isFinite(observedCooldownSec) || observedCooldownSec < 60 || observedCooldownSec > 500) {
      continue;
    }
    if (spellId === "TopQuestTeleport") laneIndex = 0;
    const key = `${laneIndex}:${spellId}:${observedCooldownSec}`;
    if (seen.has(key)) continue;
    seen.add(key);
    results.push({
      laneIndex,
      lane: LANE_NAMES[laneIndex],
      spellId,
      observedCooldownSec
    });
  }
  return results;
}

function inferCosmicFromCooldown({ laneIndex, spellId, observedCooldownSec, lane = null, toleranceSec = 8 }) {
  let baseSec = BASE_SPELL_COOLDOWNS[spellId];
  if (!baseSec) return null;
  if (laneIndex === 0 && spellId === "SummonerTeleport" && lane?.unleashedTeleport) {
    baseSec = 240;
  }

  const bootsHaste = lane?.crimsonLucidity ? 20 : (lane?.ionian ? 10 : 0);
  const expectedNoCosmic = baseSec / (1 + bootsHaste / 100);
  const expectedWithCosmic = baseSec / (1 + (bootsHaste + 18) / 100);
  const errNo = Math.abs(observedCooldownSec - expectedNoCosmic);
  const errYes = Math.abs(observedCooldownSec - expectedWithCosmic);

  // Must fall within tolerance of either theoretical cooldown (rejects unrelated/remaining CD numbers)
  if (Math.min(errNo, errYes) > toleranceSec) return null;

  const hasCosmic = errYes < errNo;
  // Only Inspiration-tree champions can take Cosmic Insight
  if (lane?.present && lane?.hasInspiration !== true) {
    return null;
  }

  return {
    laneIndex,
    lane: LANE_NAMES[laneIndex],
    spellId,
    observedCooldownSec,
    hasCosmic,
    expectedWithCosmic: Math.round(expectedWithCosmic),
    expectedNoCosmic: Math.round(expectedNoCosmic)
  };
}

function parseVisionSpellOutput(rawText, { slots = null } = {}) {
  // Strip tooltip CD tags (CD:2F=254) and non-'사용' ping tags (P:2F@11:20) so they never directly fire used timers
  const cleaned = String(rawText || "")
    .replace(/CD:\s*[0-4][FTQECIHBG]\s*=\s*\d{1,4}/gi, " ")
    .replace(/P:\s*[0-4][FTQECIHBG](?:@\d{1,2}:\d{2})?/gi, " ")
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

async function callOpenAIVision({
  jpegBase64,
  tooltipJpegBase64 = null,
  apiKey,
  model,
  prompt,
  reasoningEffort = "high"
}) {
  const candidates = [model, ...OPENAI_VISION_FALLBACKS.filter(m => m !== model)].filter(Boolean);
  let lastErr = "";

  for (const targetModel of candidates) {
    const isGpt5Plus = /^gpt-5|^gpt-6|^o\d/i.test(targetModel);
    const effort = resolveOpenAIEffort(targetModel, reasoningEffort);
    const maxTokens = effort === "none" ? 64 : effort === "low" ? 512 : effort === "medium" ? 1024 : 1536;
    const content = [
      { type: "text", text: prompt },
      {
        type: "image_url",
        image_url: {
          url: `data:image/jpeg;base64,${jpegBase64}`,
          detail: "high"
        }
      }
    ];
    if (tooltipJpegBase64) {
      content.push({
        type: "image_url",
        image_url: {
          url: `data:image/jpeg;base64,${tooltipJpegBase64}`,
          detail: "high"
        }
      });
    }
    const messages = [{ role: "user", content }];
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
          max_tokens: 128,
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

async function callGeminiVision({ jpegBase64, tooltipJpegBase64 = null, apiKey, model, prompt }) {
  const candidates = [model, ...GEMINI_VISION_FALLBACKS.filter(m => m !== model)].filter(Boolean);
  let lastErr = "";

  for (const targetModel of candidates) {
    const lower = targetModel.toLowerCase();
    const genCfg = { temperature: 0, maxOutputTokens: 128 };
    if (lower.includes("helium") || lower.includes("3-flash")) {
      genCfg.thinkingConfig = { thinkingLevel: "minimal" };
    } else if (lower.includes("2.5")) {
      genCfg.thinkingConfig = { thinkingBudget: 0 };
    }

    const parts = [
      { text: prompt },
      { inline_data: { mime_type: "image/jpeg", data: jpegBase64 } }
    ];
    if (tooltipJpegBase64) {
      parts.push({ inline_data: { mime_type: "image/jpeg", data: tooltipJpegBase64 } });
    }

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(targetModel)}:generateContent`;
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey
      },
      body: JSON.stringify({
        contents: [{ parts }],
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
  tooltipJpegBase64 = null,
  settings,
  lanes = [],
  allies = [],
  slots = null,
  gameTimeSeconds = 0,
  unverifiedInspirationLanes = []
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

  const includeTooltipCooldown = Boolean(tooltipJpegBase64);
  const includeReadyPings = Boolean(settings?.multiPingEnabled);
  const prompt = buildVisionPrompt({
    lanes,
    allies,
    slots,
    gameTimeSeconds,
    includeTooltipCooldown,
    unverifiedInspirationLanes,
    includeReadyPings
  });
  const reasoningEffort = settings?.autoCaptureReasoningEffort || "high";
  const result = spec.provider === "openai"
    ? await callOpenAIVision({ jpegBase64, tooltipJpegBase64, apiKey, model: spec.model, prompt, reasoningEffort })
    : await callGeminiVision({ jpegBase64, tooltipJpegBase64, apiKey, model: spec.model, prompt });

  const filterValidLaneSpell = evt => {
    // TopQuestTeleport is always valid for TOP (tracked in row 1 slot 1 next to JUG spell)
    if (evt.spellId === "TopQuestTeleport") return true;
    const laneSpells = Array.isArray(lanes?.[evt.laneIndex]?.spells) ? lanes[evt.laneIndex].spells : [];
    if (laneSpells.length === 0) return true;
    if (laneSpells.includes(evt.spellId)) return true;
    // Allow TOP Teleport when TopQuestTeleport is tracked on row 1
    if (evt.laneIndex === 0 && evt.spellId === "SummonerTeleport") return true;
    return false;
  };

  const events = parseVisionSpellOutput(result.rawText, { slots }).filter(filterValidLaneSpell);
  const pingEvents = includeReadyPings
    ? parseVisionPingEvents(result.rawText, { slots }).filter(filterValidLaneSpell)
    : [];

  const cosmicUpdates = includeTooltipCooldown
    ? parseVisionTooltipCooldowns(result.rawText)
        .map(cd => inferCosmicFromCooldown({
          laneIndex: cd.laneIndex,
          spellId: cd.spellId,
          observedCooldownSec: cd.observedCooldownSec,
          lane: lanes?.[cd.laneIndex] || null
        }))
        .filter(Boolean)
    : [];

  return {
    provider: result.provider,
    model: result.model,
    rawText: result.rawText,
    events,
    pingEvents,
    cosmicUpdates
  };
}

module.exports = {
  buildVisionPrompt,
  parseVisionSpellOutput,
  parseVisionPingEvents,
  parseVisionTooltipCooldowns,
  inferCosmicFromCooldown,
  analyzeChatScreenshot
};
