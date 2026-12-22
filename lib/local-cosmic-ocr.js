const { parseVoiceCommands } = require("./voice-parser");
const { LANE_NAMES } = require("./voice-parser");
const { inferCosmicFromCooldown } = require("./vision-analyzer");

const BASE_COOLDOWNS_BY_SPELL = {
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

const TOOLTIP_SPELL_PATTERNS = [
  { id: "SummonerFlash", regex: /점\s*멸|플래시|flash/i },
  { id: "SummonerTeleport", regex: /강력\s*순간\s*이동|강화\s*순간\s*이동|순간\s*이동|텔레포트|teleport/i },
  { id: "SummonerExhaust", regex: /탈\s*진|exhaust/i },
  { id: "SummonerHeal", regex: /회\s*복|heal/i },
  { id: "SummonerHaste", regex: /유체\s*화|ghost/i },
  { id: "SummonerBoost", regex: /정\s*화|cleanse/i },
  { id: "SummonerDot", regex: /점\s*화|ignite/i },
  { id: "SummonerBarrier", regex: /방어\s*막|barrier/i }
];

function parseTooltipOcr(linesOrText) {
  const lines = Array.isArray(linesOrText)
    ? linesOrText.map(s => String(s || "").trim()).filter(Boolean)
    : String(linesOrText || "").split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const fullText = lines.join(" ");
  if (!fullText) return null;

  let spellId = null;
  for (const entry of TOOLTIP_SPELL_PATTERNS) {
    if (entry.regex.test(fullText)) {
      spellId = entry.id;
      break;
    }
  }
  const isUnleashedText = /강력\s*순간\s*이동|강화\s*순간\s*이동|unleashed\s*teleport/i.test(fullText);

  let observedCooldownSec = null;

  // 1) Explicit "X분 Y초" format (e.g. "4분 14초" -> 254s, "3분 38초" -> 218s)
  const minSecMatch = fullText.match(/(\d)\s*분\s*(\d{1,2})\s*초/);
  if (minSecMatch) {
    const sec = Number(minSecMatch[1]) * 60 + Number(minSecMatch[2]);
    if (sec >= 125 && sec <= 425) observedCooldownSec = sec;
  }

  // 2) Prefer cooldown number explicitly preceded by "재사용 대기시간" / "대기시간" / "쿨타임" / "Cooldown"
  if (observedCooldownSec === null) {
    const labeledSecMatch = fullText.match(/(?:재사용\s*대기\s*시간|대기\s*시간|쿨\s*타임|cooldown)[^\d]{0,12}(\d{3}(?:\.\d+)?)\s*(?:초|s\b)?/i);
    if (labeledSecMatch) {
      const sec = Math.round(Number(labeledSecMatch[1]));
      if (sec >= 125 && sec <= 425) observedCooldownSec = sec;
    }
  }

  // 2b) Exact whole minutes right after cooldown label (e.g. "재사용 대기시간 5분" -> 300s, "4분" -> 240s, "3분" -> 180s)
  if (observedCooldownSec === null) {
    const labeledMinMatch = fullText.match(/(?:재사용\s*대기\s*시간|대기\s*시간|쿨\s*타임|cooldown)[^\d]{0,12}([3-7])\s*분(?!\s*\d)/i);
    if (labeledMinMatch) {
      const sec = Number(labeledMinMatch[1]) * 60;
      if (sec >= 125 && sec <= 425) observedCooldownSec = sec;
    }
  }

  // 3) Any explicit 3-digit seconds token in the summoner spell cooldown range (125..425초)
  //    (All spell effect durations like "3초 동안 둔화" are <= 15초, so 125..425 is completely disjoint!)
  if (observedCooldownSec === null) {
    const secRegex = /(\d{3}(?:\.\d+)?)\s*(?:초|s\b)/gi;
    let m;
    while ((m = secRegex.exec(fullText)) !== null) {
      const sec = Math.round(Number(m[1]));
      if (sec >= 125 && sec <= 425) {
        observedCooldownSec = sec;
        break;
      }
    }
  }

  if (observedCooldownSec === null) return null;
  return { spellId, observedCooldownSec, isUnleashedText, rawText: fullText };
}

function inferModifiersFromCooldown({
  laneIndex,
  spellId,
  observedCooldownSec,
  lane = null,
  isUnleashedText = false,
  knownCosmic = null,
  toleranceSec = 2.5
} = {}) {
  const idx = Number(laneIndex);
  const obs = Number(observedCooldownSec);
  if (!Number.isInteger(idx) || idx < 0 || idx > 4 || !Number.isFinite(obs)) return null;

  let effSpellId = spellId;
  if (idx === 0 && effSpellId === "SummonerTeleport" && obs >= 310) {
    effSpellId = "TopQuestTeleport";
  }
  const defaultBase = BASE_COOLDOWNS_BY_SPELL[effSpellId];
  if (!defaultBase) return null;

  const unleashedOptions = (idx === 0 && effSpellId === "SummonerTeleport")
    ? (isUnleashedText ? [true] : [false, true])
    : [false];

  const bootsOptions = [
    { ionian: false, crimsonLucidity: false, haste: 0 },
    { ionian: true, crimsonLucidity: false, haste: 10 }
  ];
  // MID (lane 2) can upgrade Ionian Boots to Crimson Lucidity (+20 summoner haste) via Mid Role Quest
  if (idx === 2 || lane?.crimsonLucidity) {
    bootsOptions.push({ ionian: true, crimsonLucidity: true, haste: 20 });
  }

  let cosmicOptions;
  if (typeof knownCosmic === "boolean") {
    cosmicOptions = [knownCosmic];
  } else if (typeof lane?.exactCosmic === "boolean") {
    cosmicOptions = [lane.exactCosmic];
  } else if (lane?.present && lane?.hasInspiration === false) {
    cosmicOptions = [false];
  } else {
    cosmicOptions = [false, true];
  }

  const candidates = [];
  for (const unleashed of unleashedOptions) {
    const baseSec = (idx === 0 && effSpellId === "SummonerTeleport" && unleashed) ? 240 : defaultBase;
    for (const boots of bootsOptions) {
      for (const hasCosmic of cosmicOptions) {
        const haste = boots.haste + (hasCosmic ? 18 : 0);
        const expected = baseSec / (1 + haste / 100);
        const err = Math.abs(obs - expected);
        candidates.push({
          unleashed,
          ionian: boots.ionian,
          crimsonLucidity: boots.crimsonLucidity,
          hasCosmic,
          expected,
          err
        });
      }
    }
  }

  candidates.sort((a, b) => a.err - b.err);
  const best = candidates[0];
  const second = candidates[1];
  if (!best || best.err > toleranceSec) return null;
  if (second && (second.err - best.err) < 1.2) return null;

  return {
    laneIndex: idx,
    lane: LANE_NAMES[idx],
    spellId: effSpellId,
    observedCooldownSec: Math.round(obs),
    expectedCooldownSec: Math.round(best.expected),
    hasCosmic: best.hasCosmic,
    ionian: best.ionian,
    crimsonLucidity: best.crimsonLucidity,
    ...(idx === 0 && effSpellId === "SummonerTeleport" ? { unleashed: best.unleashed } : {})
  };
}

function extractChatMessageBody(rawLine) {
  let line = String(rawLine || "").trim();
  if (!line) return "";
  // Remove leading timestamp (including minor OCR noise like "00:34", "00;34", "。。:35")
  line = line.replace(/^[\d。oO]{1,2}\s*[:;.,]\s*[\d。oO]{2}\s*/, "");
  // Strip sender prefix "소환사명 (아군챔피언): " so ally champion names never falsely match enemies!
  const colonIdx = line.indexOf(":");
  if (colonIdx > 0 && colonIdx < line.length - 1) {
    line = line.slice(colonIdx + 1).trim();
  }
  return line;
}

function matchLastPingedEnemyFromChatOcr(chatLines, lanes = [], preferredSpellId = null) {
  const lines = Array.isArray(chatLines)
    ? chatLines.map(s => String(s || "").trim()).filter(Boolean)
    : String(chatLines || "").split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  if (lines.length === 0 || !Array.isArray(lanes) || lanes.length === 0) return null;

  // Inspect bottom 5 lines from newest to oldest
  const tail = lines.slice(-5);
  for (let i = tail.length - 1; i >= 0; i--) {
    const body = extractChatMessageBody(tail[i]);
    if (!body || body.length < 3) continue;
    // Ignore system quest completion announcements
    if (/퀘스트\s*완료|포지션을\s*선택/.test(body)) continue;

    // Normalize minor OCR spacing inside Korean spell words (e.g. "순간이 동" -> "순간이동")
    const normalizedBody = body
      .replace(/순간\s*이\s*동/g, "순간이동")
      .replace(/점\s*멸/g, "점멸")
      .replace(/탈\s*진/g, "탈진")
      .replace(/방어\s*막/g, "방어막")
      .replace(/유체\s*화/g, "유체화")
      .replace(/정\s*화/g, "정화")
      .replace(/점\s*화/g, "점화")
      .replace(/회\s*복/g, "회복");

    const cmds = parseVoiceCommands(normalizedBody, { lanes });
    if (cmds.length === 0) continue;

    // Prefer command whose spell matches the tooltip spell (if tooltip spell was detected)
    if (preferredSpellId) {
      const exactSpellMatch = cmds.find(c =>
        c.spellId === preferredSpellId
        || (preferredSpellId === "SummonerTeleport" && c.spellId === "TopQuestTeleport")
      );
      if (exactSpellMatch) {
        return { laneIndex: exactSpellMatch.laneIndex, spellId: exactSpellMatch.spellId, matchedLine: body };
      }
      continue;
    }

    return { laneIndex: cmds[0].laneIndex, spellId: cmds[0].spellId, matchedLine: body };
  }

  return null;
}

function resolveLocalCosmicFromOcr({
  tooltipLines,
  chatLines,
  lanes = [],
  verifiedCosmicLanes = new Set()
}) {
  const tip = parseTooltipOcr(tooltipLines);
  if (!tip) return { status: "fallback", reason: "no-tooltip-cd" };

  const pinged = matchLastPingedEnemyFromChatOcr(chatLines, lanes, tip.spellId);
  if (pinged) {
    const lane = lanes?.[pinged.laneIndex];
    if (!lane?.present) return { status: "fallback", reason: "lane-missing" };

    if (lane.hasInspiration !== true) {
      return { status: "skip-non-inspiration", laneIndex: pinged.laneIndex };
    }
    if (typeof lane.exactCosmic === "boolean" || verifiedCosmicLanes.has(lane.laneIndex)) {
      return { status: "already-verified", laneIndex: pinged.laneIndex };
    }

    let effectiveSpellId = tip.spellId || pinged.spellId;
    if (pinged.laneIndex === 0 && effectiveSpellId === "SummonerTeleport" && tip.observedCooldownSec >= 310) {
      effectiveSpellId = "TopQuestTeleport";
    }

    const cosmicUpdate = inferCosmicFromCooldown({
      laneIndex: pinged.laneIndex,
      spellId: effectiveSpellId,
      observedCooldownSec: tip.observedCooldownSec,
      lane,
      toleranceSec: 5
    });
    if (!cosmicUpdate) {
      return { status: "fallback", reason: "cd-out-of-tolerance" };
    }

    return {
      status: "resolved",
      cosmicUpdate
    };
  }

  // Fallback when no chat ping line appeared (e.g. clicking a ready spell while chat is empty/muted):
  // Only POSITIVE Cosmic cooldowns (254s/203s/153s/etc.) can uniquely identify a single unverified Inspiration lane!
  const positiveMatches = [];
  for (const lane of Array.isArray(lanes) ? lanes : []) {
    if (!lane?.present || lane.hasInspiration !== true) continue;
    if (typeof lane.exactCosmic === "boolean" || verifiedCosmicLanes.has(lane.laneIndex)) continue;

    const candidateSpells = [];
    if (tip.spellId) {
      const hasSpell = !Array.isArray(lane.spells) || lane.spells.length === 0 || lane.spells.includes(tip.spellId);
      if (hasSpell) {
        const eff = (lane.laneIndex === 0 && tip.spellId === "SummonerTeleport" && tip.observedCooldownSec >= 310)
          ? "TopQuestTeleport"
          : tip.spellId;
        candidateSpells.push(eff);
      } else if (lane.laneIndex === 0 && tip.spellId === "SummonerTeleport") {
        candidateSpells.push("TopQuestTeleport");
      }
    } else if (Array.isArray(lane.spells)) {
      candidateSpells.push(...lane.spells.filter(id => id && (lane.laneIndex === 0 || id !== "TopQuestTeleport")));
    }

    for (const spId of candidateSpells) {
      const inferred = inferCosmicFromCooldown({
        laneIndex: lane.laneIndex,
        spellId: spId,
        observedCooldownSec: tip.observedCooldownSec,
        lane,
        toleranceSec: 4
      });
      if (inferred?.hasCosmic === true) {
        positiveMatches.push(inferred);
        break;
      }
    }
  }

  if (positiveMatches.length === 1) {
    return {
      status: "resolved",
      cosmicUpdate: positiveMatches[0]
    };
  }

  return { status: "fallback", reason: "no-chat-match" };
}

function resolveLocalModifiersFromOcr({
  tooltipLines,
  chatLines,
  lanes = [],
  verifiedCosmicLanes = new Map()
}) {
  const tip = parseTooltipOcr(tooltipLines);
  if (!tip) return { status: "fallback", reason: "no-tooltip-cd" };

  const pinged = matchLastPingedEnemyFromChatOcr(chatLines, lanes, tip.spellId);
  if (pinged) {
    const lane = lanes?.[pinged.laneIndex];
    if (!lane?.present) return { status: "fallback", reason: "lane-missing" };

    const effectiveSpellId = tip.spellId || pinged.spellId;
    const hasVerified = typeof verifiedCosmicLanes?.has === "function" && verifiedCosmicLanes.has(pinged.laneIndex);
    const knownCosmic = hasVerified && typeof verifiedCosmicLanes.get === "function"
      ? verifiedCosmicLanes.get(pinged.laneIndex)
      : null;

    const modifierUpdate = inferModifiersFromCooldown({
      laneIndex: pinged.laneIndex,
      spellId: effectiveSpellId,
      observedCooldownSec: tip.observedCooldownSec,
      lane,
      isUnleashedText: tip.isUnleashedText,
      knownCosmic
    });
    if (!modifierUpdate) {
      return { status: "fallback", reason: "cd-out-of-tolerance" };
    }

    return {
      status: "resolved",
      modifierUpdate
    };
  }

  // Fallback when no chat line appeared (e.g. clicking a ready spell in early game):
  // Reuse unique positive Cosmic match for unverified Inspiration lanes!
  const cosmicOnly = resolveLocalCosmicFromOcr({
    tooltipLines,
    chatLines: [],
    lanes,
    verifiedCosmicLanes
  });
  if (cosmicOnly.status === "resolved" && cosmicOnly.cosmicUpdate) {
    const u = cosmicOnly.cosmicUpdate;
    const lane = lanes?.[u.laneIndex];
    return {
      status: "resolved",
      modifierUpdate: {
        ...u,
        ionian: Boolean(lane?.ionian),
        crimsonLucidity: Boolean(lane?.crimsonLucidity)
      }
    };
  }

  return { status: "fallback", reason: "no-chat-match" };
}

module.exports = {
  parseTooltipOcr,
  inferModifiersFromCooldown,
  extractChatMessageBody,
  matchLastPingedEnemyFromChatOcr,
  resolveLocalCosmicFromOcr,
  resolveLocalModifiersFromOcr
};
