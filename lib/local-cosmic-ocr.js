const { parseVoiceCommands } = require("./voice-parser");
const { inferCosmicFromCooldown } = require("./vision-analyzer");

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

  let observedCooldownSec = null;

  // 1) Explicit "X분 Y초" format (e.g. "4분 14초" -> 254s, "5분" -> 300s)
  const minSecMatch = fullText.match(/(\d)\s*분\s*(\d{1,2})\s*초/);
  if (minSecMatch) {
    const sec = Number(minSecMatch[1]) * 60 + Number(minSecMatch[2]);
    if (sec >= 125 && sec <= 425) observedCooldownSec = sec;
  }

  // 2) Prefer cooldown number explicitly preceded by "재사용 대기시간" / "대기시간" / "쿨타임" / "Cooldown"
  if (observedCooldownSec === null) {
    const labeledMatch = fullText.match(/(?:재사용\s*대기\s*시간|대기\s*시간|쿨\s*타임|cooldown)[^\d]{0,12}(\d{3})(?:\.\d+)?\s*(?:초|s\b)?/i);
    if (labeledMatch) {
      const sec = Math.round(Number(labeledMatch[1]));
      if (sec >= 125 && sec <= 425) observedCooldownSec = sec;
    }
  }

  // 3) Any explicit 3-digit seconds token in the summoner spell cooldown range (125..425초)
  //    (All spell effect durations like "3초 동안 둔화" are <= 15초, so 125..425 is completely disjoint!)
  if (observedCooldownSec === null) {
    const secRegex = /(\d{3})(?:\.\d+)?\s*(?:초|s\b)/gi;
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
  return { spellId, observedCooldownSec, rawText: fullText };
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

module.exports = {
  parseTooltipOcr,
  extractChatMessageBody,
  matchLastPingedEnemyFromChatOcr,
  resolveLocalCosmicFromOcr
};
