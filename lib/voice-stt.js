const { LANE_NAMES, parseVoiceCommands, resolveSlotForCommand } = require("./voice-parser");

const DEFAULT_MODELS = {
  gemini: "gemini-3.5-flash-lite",
  groq: "whisper-large-v3-turbo",
  openai: "gpt-4o-mini-transcribe"
};

const GEMINI_FALLBACK_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-flash-lite-latest",
  "gemini-3.5-flash",
  "gemini-flash-latest"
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

function buildEnemyContextLines(lanes = [], slots = []) {
  return LANE_NAMES.map((laneName, idx) => {
    const lane = lanes[idx] || {};
    const champ = lane.championName || lane.championKey || "미확인";
    const spellIds = Array.isArray(slots?.[idx]) ? slots[idx].map(s => s?.id).filter(Boolean) : [];
    return `${idx}: ${laneName} | 챔피언: ${champ} | 스펠: ${spellIds.join(", ")}`;
  }).join("\n");
}

function buildWhisperPrompt(lanes = []) {
  const champs = lanes
    .map(l => l?.championName)
    .filter(Boolean)
    .join(", ");
  return `리그 오브 레전드 스펠 콜아웃. 상대 챔피언: ${champs || "미확인"}. 자주 쓰는 표현: 탑 노플, 정글 노플, 미드 노플, 원딜 노플, 서폿 노플, 텔포, 텔, 정화, 탈진, 점화, 힐, 유체화, 방어막, 취소.`;
}

async function recognizeWithGemini({ wavBuffer, apiKey, model, lanes, slots }) {
  const candidates = model
    ? [model]
    : GEMINI_FALLBACK_MODELS;

  const prompt = [
    "너는 리그 오브 레전드 한국어 음성 스펠 콜아웃 파서다.",
    "첨부된 짧은 한국어 음성을 듣고, 어떤 상대 라인의 어떤 스펠이 사용(또는 취소)되었는지 JSON으로만 답하라.",
    "",
    "현재 상대 팀 정보:",
    buildEnemyContextLines(lanes, slots),
    "",
    "규칙:",
    "- 사용자가 챔피언 이름이나 줄임말(예: '오리 노플', '카사 노텔', '리신 플')을 말하면 위 상대 팀 목록에서 해당 챔피언의 laneIndex(0=TOP, 1=JUG, 2=MID, 3=ADC, 4=SUP)를 찾아 매핑하라.",
    "- 스펠 ID는 다음 중 하나만 사용: SummonerFlash, SummonerTeleport, SummonerBoost, SummonerExhaust, SummonerDot, SummonerHeal, SummonerBarrier, SummonerHaste.",
    "- '노플/플/점멸' -> SummonerFlash, '텔/텔포' -> SummonerTeleport, '정화' -> SummonerBoost, '탈진/탈' -> SummonerExhaust, '점화' -> SummonerDot, '힐/회복' -> SummonerHeal, '방어막/베리어' -> SummonerBarrier, '유체화' -> SummonerHaste.",
    "- '취소/리셋/있어'가 포함되면 action은 'cancel', 그 외에는 'start'.",
    "- 잡음이거나 롤 스펠 명령이 아니면 commands는 빈 배열 []로 반환하라.",
    "",
    '반드시 아래 JSON 형식만 출력하라 (코드블록 없이):',
    '{"transcript":"들린 한국어 문장","commands":[{"laneIndex":2,"spellId":"SummonerFlash","action":"start"}]}'
  ].join("\n");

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
              { text: prompt },
              {
                inline_data: {
                  mime_type: "audio/wav",
                  data: base64Audio
                }
              }
            ]
          }
        ],
        generationConfig: {
          temperature: 0,
          responseMimeType: "application/json",
          ...(targetModel.includes("2.5") ? { thinkingConfig: { thinkingBudget: 0 } } : {})
        }
      }),
      signal: AbortSignal.timeout(12000)
    });

    if (res.ok) {
      response = res;
      break;
    }

    lastErrorText = await res.text().catch(() => "");
    if (res.status !== 404) {
      throw new Error(`Gemini API 오류 (${res.status}): ${lastErrorText.slice(0, 180)}`);
    }
  }

  if (!response) {
    throw new Error(`Gemini API 오류 (404, ${usedModel}): ${lastErrorText.slice(0, 180)}`);
  }

  const data = await response.json();
  const rawText = data?.candidates?.[0]?.content?.parts?.map(p => p.text || "").join("").trim() || "";
  const cleaned = rawText.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();

  let parsed = { transcript: "", commands: [] };
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    parsed = { transcript: cleaned, commands: [] };
  }

  const transcript = String(parsed.transcript || "").trim();
  const normalizedCommands = [];

  if (Array.isArray(parsed.commands)) {
    for (const cmd of parsed.commands) {
      const laneIndex = Number(cmd?.laneIndex);
      const spellId = String(cmd?.spellId || "").trim();
      const action = cmd?.action === "cancel" ? "cancel" : "start";
      if (!Number.isInteger(laneIndex) || laneIndex < 0 || laneIndex > 4) continue;
      if (!ALLOWED_SPELL_IDS.has(spellId)) continue;
      const resolved = slots ? resolveSlotForCommand(laneIndex, spellId, slots) : null;
      normalizedCommands.push({
        laneIndex,
        lane: LANE_NAMES[laneIndex],
        spellId,
        action,
        rowIndex: resolved ? resolved.rowIndex : laneIndex,
        slotIndex: resolved ? resolved.slotIndex : null
      });
    }
  }

  // Fallback to local rule parser if Gemini returned transcript without structured commands
  const finalCommands =
    normalizedCommands.length > 0
      ? normalizedCommands
      : parseVoiceCommands(transcript, { lanes, slots });

  return {
    provider: "gemini",
    transcript,
    commands: finalCommands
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

async function recognizeVoiceAudio({ wavBase64, settings, lanes = [], slots = [] }) {
  const provider = String(settings?.voiceProvider || "gemini").toLowerCase();
  const apiKey = String(settings?.voiceApiKey || "").trim();
  const model = String(settings?.voiceModel || "").trim();

  if (!apiKey) {
    throw new Error("음성 인식 API 키가 설정되지 않았습니다. 설정(⚙)에서 API 키를 입력해 주세요.");
  }

  const wavBuffer = Buffer.from(String(wavBase64 || ""), "base64");
  if (wavBuffer.length < 100) {
    return { provider, transcript: "", commands: [] };
  }

  if (provider === "gemini") {
    return recognizeWithGemini({ wavBuffer, apiKey, model, lanes, slots });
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
  if (provider === "openai") {
    return recognizeWithWhisperEndpoint({
      endpoint: "https://api.openai.com/v1/audio/transcriptions",
      provider: "openai",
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
  recognizeVoiceAudio
};
