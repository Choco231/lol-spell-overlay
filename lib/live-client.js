const https = require("node:https");

const LIVE_CLIENT_HOST = "127.0.0.1";
const LIVE_CLIENT_PORT = 2999;
const LIVE_CLIENT_PATH = "/liveclientdata/allgamedata";

const IONIAN_BOOTS_IDS = new Set([3158, 223158, 773158]);
const CRIMSON_LUCIDITY_IDS = new Set([3171]);
const OTHER_BOOTS_IDS = new Set([
  1001, 2422, 3005, 3006, 3008, 3009, 3010, 3013, 3020, 3047, 3111, 3117,
  3168, 3170, 3172, 3173, 3174, 3175, 3176,
  223005, 223006, 223008, 223009, 223020, 223047, 223111,
  771001, 773006, 773009, 773020, 773047, 773111, 773117
]);
const IONIAN_BOOTS_ID = 3158;
const CRIMSON_LUCIDITY_ID = 3171;
const INSPIRATION_TREE_ID = 8300;
const COSMIC_INSIGHT_PERK_ID = 8347;

const POSITION_TO_INDEX = {
  TOP: 0,
  JUNGLE: 1,
  MIDDLE: 2,
  MID: 2,
  BOTTOM: 3,
  BOT: 3,
  ADC: 3,
  UTILITY: 4,
  SUPPORT: 4,
  SUP: 4
};

const REGION_TO_ROUTING = {
  kr: "asia",
  jp1: "asia",
  na1: "americas",
  br1: "americas",
  la1: "americas",
  la2: "americas",
  euw1: "europe",
  eun1: "europe",
  tr1: "europe",
  ru: "europe",
  oc1: "sea",
  sg2: "sea",
  tw2: "sea",
  vn2: "sea"
};

const KNOWN_SPELL_IDS = [
  "SummonerFlash",
  "SummonerTeleport",
  "SummonerDot",
  "SummonerExhaust",
  "SummonerHeal",
  "SummonerBarrier",
  "SummonerHaste",
  "SummonerBoost",
  "SummonerSmite"
];

function requestJson(urlString, options = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlString);
    const req = https.request(
      {
        hostname: url.hostname,
        port: url.port || 443,
        path: `${url.pathname}${url.search}`,
        method: options.method || "GET",
        headers: options.headers || {},
        rejectUnauthorized: options.rejectUnauthorized !== false,
        timeout: options.timeoutMs || 2500
      },
      res => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", chunk => {
          body += chunk;
          if (body.length > 5_000_000) {
            req.destroy(new Error("response too large"));
          }
        });
        res.on("end", () => {
          if (res.statusCode < 200 || res.statusCode >= 300) {
            const err = new Error(`HTTP ${res.statusCode}`);
            err.statusCode = res.statusCode;
            err.body = body;
            return reject(err);
          }
          try {
            resolve(JSON.parse(body));
          } catch (parseErr) {
            reject(parseErr);
          }
        });
      }
    );
    req.on("timeout", () => req.destroy(new Error("request timeout")));
    req.on("error", reject);
    req.end();
  });
}

function fetchLiveGameData(timeoutMs = 1500) {
  return requestJson(`https://${LIVE_CLIENT_HOST}:${LIVE_CLIENT_PORT}${LIVE_CLIENT_PATH}`, {
    rejectUnauthorized: false,
    timeoutMs
  });
}

function resolveSpellInfo(spellObj) {
  if (!spellObj || typeof spellObj !== "object") {
    return { id: null, unleashed: false };
  }
  const rawName = String(spellObj.rawDisplayName || "");
  const rawDesc = String(spellObj.rawDescription || "");
  const displayName = String(spellObj.displayName || "");
  const combined = `${rawName} ${rawDesc}`;
  const lower = `${combined} ${displayName}`.toLowerCase();

  // Check Teleport upgrades first (S12_SummonerTeleportUpgrade, Unleashed Teleport, 강화 순간이동)
  if (
    /teleport/i.test(combined) ||
    displayName.includes("순간이동") ||
    lower.includes("teleport")
  ) {
    const unleashed =
      /upgrade|unleashed/i.test(combined) ||
      displayName.includes("강화") ||
      displayName.includes("강력") ||
      lower.includes("unleashed");
    return { id: "SummonerTeleport", unleashed };
  }

  if (
    /SummonerFlash/i.test(combined) ||
    /hextechflash/i.test(combined) ||
    displayName.includes("점멸") ||
    lower.includes("flash")
  ) {
    return { id: "SummonerFlash", unleashed: false };
  }

  if (/SummonerSmite/i.test(combined) || displayName.includes("강타") || lower.includes("smite")) {
    return { id: "SummonerSmite", unleashed: false };
  }

  if (/SummonerDot/i.test(combined) || displayName.includes("점화") || lower.includes("ignite")) {
    return { id: "SummonerDot", unleashed: false };
  }

  if (/SummonerExhaust/i.test(combined) || displayName.includes("탈진") || lower.includes("exhaust")) {
    return { id: "SummonerExhaust", unleashed: false };
  }

  if (/SummonerHeal/i.test(combined) || displayName.includes("회복") || lower.includes("heal")) {
    return { id: "SummonerHeal", unleashed: false };
  }

  if (/SummonerBarrier/i.test(combined) || displayName.includes("방어막") || lower.includes("barrier")) {
    return { id: "SummonerBarrier", unleashed: false };
  }

  if (/SummonerHaste/i.test(combined) || displayName.includes("유체화") || lower.includes("ghost")) {
    return { id: "SummonerHaste", unleashed: false };
  }

  if (/SummonerBoost/i.test(combined) || displayName.includes("정화") || lower.includes("cleanse")) {
    return { id: "SummonerBoost", unleashed: false };
  }

  for (const id of KNOWN_SPELL_IDS) {
    if (combined.includes(id)) return { id, unleashed: false };
  }

  return { id: null, unleashed: false };
}

function normalizeRiotId(value) {
  return String(value || "").trim().toLowerCase();
}

function findActivePlayerTeam(allData) {
  const players = Array.isArray(allData?.allPlayers) ? allData.allPlayers : [];
  if (players.length === 0) return null;

  const active = allData?.activePlayer || {};
  const candidates = new Set(
    [
      active.riotId,
      active.riotIdGameName && active.riotIdTagLine
        ? `${active.riotIdGameName}#${active.riotIdTagLine}`
        : "",
      active.summonerName,
      active.riotIdGameName
    ]
      .map(normalizeRiotId)
      .filter(Boolean)
  );

  for (const player of players) {
    const pKeys = [
      player.riotId,
      player.riotIdGameName && player.riotIdTagLine
        ? `${player.riotIdGameName}#${player.riotIdTagLine}`
        : "",
      player.summonerName,
      player.riotIdGameName
    ]
      .map(normalizeRiotId)
      .filter(Boolean);

    if (pKeys.some(key => candidates.has(key))) {
      return player.team || null;
    }
  }

  return null;
}

function extractChampionKey(rawChampionName, championName) {
  const raw = String(rawChampionName || "");
  const match = raw.match(/game_character_displayname_([A-Za-z0-9]+)/i);
  if (match) return match[1];
  return String(championName || "").trim();
}

function hasInspirationTree(runes) {
  if (!runes || typeof runes !== "object") return false;
  const trees = [runes.primaryRuneTree, runes.secondaryRuneTree].filter(Boolean);
  return trees.some(tree => {
    if (Number(tree.id) === INSPIRATION_TREE_ID) return true;
    const raw = `${tree.rawDisplayName || ""} ${tree.displayName || ""}`.toLowerCase();
    return raw.includes("inspiration") || raw.includes("8300") || raw.includes("영감");
  });
}

function detectBoots(items) {
  const list = Array.isArray(items) ? items : [];
  let ionian = false;
  let crimsonLucidity = false;
  let hasOtherBoots = false;
  for (const item of list) {
    const id = Number(item?.itemID);
    if (CRIMSON_LUCIDITY_IDS.has(id)) {
      ionian = true;
      crimsonLucidity = true;
    } else if (IONIAN_BOOTS_IDS.has(id)) {
      ionian = true;
    } else if (OTHER_BOOTS_IDS.has(id)) {
      hasOtherBoots = true;
    }
  }
  return { ionian, crimsonLucidity, hasOtherBoots };
}

function assignEnemiesToLanes(enemies) {
  const lanes = [null, null, null, null, null];
  const unassigned = [];

  for (const player of enemies) {
    const pos = String(player?.position || "").trim().toUpperCase();
    const idx = POSITION_TO_INDEX[pos];
    if (idx !== undefined && !lanes[idx]) {
      lanes[idx] = player;
    } else {
      unassigned.push(player);
    }
  }

  // If JUG slot is open, prioritize anyone holding Smite
  if (!lanes[1] && unassigned.length > 0) {
    const smiteIndex = unassigned.findIndex(player => {
      const s1 = resolveSpellInfo(player?.summonerSpells?.summonerSpellOne).id;
      const s2 = resolveSpellInfo(player?.summonerSpells?.summonerSpellTwo).id;
      return s1 === "SummonerSmite" || s2 === "SummonerSmite";
    });
    if (smiteIndex >= 0) {
      lanes[1] = unassigned.splice(smiteIndex, 1)[0];
    }
  }

  // Fill remaining empty lanes in order
  for (const player of unassigned) {
    const emptyIndex = lanes.findIndex(slot => slot === null);
    if (emptyIndex === -1) break;
    lanes[emptyIndex] = player;
  }

  return lanes;
}

function isAramGameData(gameData) {
  if (!gameData || typeof gameData !== "object") return false;
  const mode = String(gameData.gameMode || "").trim().toUpperCase();
  const mapName = String(gameData.mapName || "").trim().toUpperCase();
  const mapNumber = Number(gameData.mapNumber);
  return (
    mode.includes("ARAM") ||
    mode === "KIWI" ||
    mapName === "MAP12" ||
    mapNumber === 12
  );
}

function parseLiveGameData(allData, exactCosmicByRiotId = null) {
  const players = Array.isArray(allData?.allPlayers) ? allData.allPlayers : [];
  const gameTime = Number(allData?.gameData?.gameTime);
  const gameMode = String(allData?.gameData?.gameMode || "");
  const mapName = String(allData?.gameData?.mapName || "");
  const mapNumber = Number(allData?.gameData?.mapNumber || 0);
  const isAram = isAramGameData(allData?.gameData);
  const activeTeam = findActivePlayerTeam(allData);

  let enemies;
  let allies = [];
  if (activeTeam) {
    enemies = players.filter(p => p?.team && p.team !== activeTeam);
    allies = players
      .filter(p => p?.team && p.team === activeTeam)
      .map(p => ({
        championName: String(p.championName || ""),
        championKey: extractChampionKey(p.rawChampionName, p.championName)
      }))
      .filter(p => p.championName || p.championKey);
  } else {
    // Spectator / practice fallback
    enemies = players.filter(p => p?.team === "CHAOS");
    allies = players
      .filter(p => p?.team === "ORDER")
      .map(p => ({
        championName: String(p.championName || ""),
        championKey: extractChampionKey(p.rawChampionName, p.championName)
      }))
      .filter(p => p.championName || p.championKey);
    if (enemies.length === 0) enemies = players.slice(0, 5);
  }

  const lanePlayers = assignEnemiesToLanes(enemies.slice(0, 5));
  const lanes = lanePlayers.map((player, laneIndex) => {
    if (!player) {
      return {
        laneIndex,
        present: false,
        championName: "",
        championKey: "",
        riotId: "",
        summonerName: "",
        spells: [],
        rawSpells: [],
        unleashedTeleport: false,
        ionian: false,
        crimsonLucidity: false,
        hasOtherBoots: false,
        hasInspiration: false,
        exactCosmic: null
      };
    }

    const s1 = resolveSpellInfo(player?.summonerSpells?.summonerSpellOne);
    const s2 = resolveSpellInfo(player?.summonerSpells?.summonerSpellTwo);
    const rawSpells = [s1, s2].filter(s => s.id);
    const unleashedTeleport = rawSpells.some(s => s.id === "SummonerTeleport" && s.unleashed);
    const nonSmiteIds = rawSpells.map(s => s.id).filter(id => id !== "SummonerSmite");

    let spells;
    if (laneIndex === 1) {
      // JUG row: slot 0 is non-smite spell (e.g. Flash/Ghost), slot 1 is fixed TopQuestTeleport
      spells = [nonSmiteIds[0] || "SummonerFlash", "TopQuestTeleport"];
    } else {
      spells = nonSmiteIds.slice(0, 2);
    }

    const boots = detectBoots(player.items);
    const riotId =
      player.riotId ||
      (player.riotIdGameName && player.riotIdTagLine
        ? `${player.riotIdGameName}#${player.riotIdTagLine}`
        : "");
    const normalizedRiotId = normalizeRiotId(riotId || player.summonerName);
    const exactCosmic =
      exactCosmicByRiotId && exactCosmicByRiotId.has(normalizedRiotId)
        ? exactCosmicByRiotId.get(normalizedRiotId)
        : null;

    return {
      laneIndex,
      present: true,
      championName: String(player.championName || ""),
      championKey: extractChampionKey(player.rawChampionName, player.championName),
      riotId: String(riotId || ""),
      summonerName: String(player.summonerName || ""),
      spells,
      rawSpells: [s1.id, s2.id],
      unleashedTeleport,
      ionian: boots.ionian,
      crimsonLucidity: boots.crimsonLucidity,
      hasOtherBoots: boots.hasOtherBoots,
      hasInspiration: hasInspirationTree(player.runes),
      exactCosmic
    };
  });

  const rosterSignature = lanes
    .map(l => `${l.laneIndex}:${l.championKey || l.championName}:${normalizeRiotId(l.riotId || l.summonerName)}`)
    .join("|");

  return {
    connected: true,
    gameTime: Number.isFinite(gameTime) ? gameTime : 0,
    gameMode,
    mapName,
    mapNumber,
    isAram,
    activeTeam: activeTeam || "",
    activeRiotId: String(allData?.activePlayer?.riotId || ""),
    rosterSignature,
    fetchedAt: Date.now(),
    allies,
    lanes
  };
}

async function fetchExactCosmicInsightMap(activeRiotId, riotApiKey, riotRegion = "kr") {
  const apiKey = String(riotApiKey || "").trim();
  if (!apiKey) return { ok: false, reason: "no-key", map: null };

  const idStr = String(activeRiotId || "").trim();
  const hashIndex = idStr.indexOf("#");
  if (hashIndex <= 0 || hashIndex === idStr.length - 1) {
    return { ok: false, reason: "no-riot-id", map: null };
  }

  const gameName = encodeURIComponent(idStr.slice(0, hashIndex));
  const tagLine = encodeURIComponent(idStr.slice(hashIndex + 1));
  const platform = String(riotRegion || "kr").toLowerCase();
  const routing = REGION_TO_ROUTING[platform] || "asia";
  const headers = { "X-Riot-Token": apiKey };

  const account = await requestJson(
    `https://${routing}.api.riotgames.com/riot/account/v1/accounts/by-riot-id/${gameName}/${tagLine}`,
    { headers, timeoutMs: 4000 }
  );
  if (!account?.puuid) {
    return { ok: false, reason: "account-not-found", map: null };
  }

  const spectator = await requestJson(
    `https://${platform}.api.riotgames.com/lol/spectator/v5/active-games/by-summoner/${encodeURIComponent(account.puuid)}`,
    { headers, timeoutMs: 4000 }
  );

  const map = new Map();
  const participants = Array.isArray(spectator?.participants) ? spectator.participants : [];
  for (const participant of participants) {
    const perkIds = Array.isArray(participant?.perks?.perkIds) ? participant.perks.perkIds : [];
    const hasCosmic = perkIds.includes(COSMIC_INSIGHT_PERK_ID);
    const key = normalizeRiotId(participant.riotId || participant.summonerName);
    if (key) map.set(key, hasCosmic);
  }

  return { ok: true, reason: "ok", map };
}

function createLiveClientMonitor({ getSettings, onUpdate, logger = () => {} }) {
  let timer = null;
  let running = false;
  let inFlight = false;
  let lastConnected = false;
  let lastDisabled = false;
  let lastRosterSignature = "";
  let lastGameTime = -1;
  let exactCosmicMap = null;
  let exactCosmicStatus = "idle";
  let exactCosmicAttemptedSignature = "";

  function getDelayMs(connected) {
    return connected ? 1000 : 3000;
  }

  function scheduleNext(connected) {
    if (!running) return;
    clearTimeout(timer);
    timer = setTimeout(pollOnce, getDelayMs(connected));
  }

  async function maybeFetchExactCosmic(parsed, settings) {
    if (!settings.riotApiKey) {
      exactCosmicMap = null;
      exactCosmicStatus = "no-key";
      return;
    }
    if (exactCosmicAttemptedSignature === parsed.rosterSignature) return;
    exactCosmicAttemptedSignature = parsed.rosterSignature;
    exactCosmicStatus = "fetching";

    try {
      const result = await fetchExactCosmicInsightMap(
        parsed.activeRiotId,
        settings.riotApiKey,
        settings.riotRegion
      );
      if (result.ok && result.map) {
        exactCosmicMap = result.map;
        exactCosmicStatus = "exact";
        logger(`Riot Spectator v5 exact runes loaded (${result.map.size} players)`);
      } else {
        exactCosmicMap = null;
        exactCosmicStatus = result.reason || "unavailable";
      }
    } catch (error) {
      exactCosmicMap = null;
      const code = error?.statusCode;
      exactCosmicStatus =
        code === 401 || code === 403
          ? "invalid-key"
          : code === 404
            ? "not-in-spectator"
            : "error";
      logger(`Riot Spectator v5 lookup failed (${exactCosmicStatus}): ${error.message || error}`);
    }
  }

  async function pollOnce() {
    if (!running || inFlight) return;
    const settings = getSettings();
    if (!settings.liveClientEnabled) {
      if (lastConnected || !lastDisabled) {
        lastConnected = false;
        lastDisabled = true;
        lastRosterSignature = "";
        lastGameTime = -1;
        exactCosmicMap = null;
        exactCosmicAttemptedSignature = "";
        exactCosmicStatus = "disabled";
        onUpdate({
          connected: false,
          disabled: true,
          lanes: [],
          exactCosmicStatus: "disabled",
          fetchedAt: Date.now()
        });
      }
      scheduleNext(false);
      return;
    }
    if (lastDisabled) {
      lastDisabled = false;
      exactCosmicStatus = "idle";
      onUpdate({
        connected: false,
        disabled: false,
        lanes: [],
        exactCosmicStatus: "idle",
        fetchedAt: Date.now()
      });
    }

    inFlight = true;
    try {
      const allData = await fetchLiveGameData(1500);
      let parsed = parseLiveGameData(allData, exactCosmicMap);

      if (settings.closeOnAram && parsed.isAram) {
        onUpdate({
          ...parsed,
          isNewGame: false,
          exactCosmicStatus: "aram-close"
        });
        return;
      }

      const isNewGame =
        !lastConnected ||
        (lastGameTime > 45 && parsed.gameTime < 25) ||
        (lastRosterSignature && parsed.rosterSignature !== lastRosterSignature);

      if (isNewGame) {
        exactCosmicMap = null;
        exactCosmicAttemptedSignature = "";
        exactCosmicStatus = settings.riotApiKey ? "pending" : "no-key";
      }

      if (settings.riotApiKey && exactCosmicAttemptedSignature !== parsed.rosterSignature) {
        await maybeFetchExactCosmic(parsed, settings);
        if (exactCosmicMap) {
          parsed = parseLiveGameData(allData, exactCosmicMap);
        }
      }

      lastConnected = true;
      lastRosterSignature = parsed.rosterSignature;
      lastGameTime = parsed.gameTime;

      onUpdate({
        ...parsed,
        isNewGame,
        exactCosmicStatus
      });
    } catch {
      if (lastConnected) {
        lastConnected = false;
        lastRosterSignature = "";
        lastGameTime = -1;
        exactCosmicMap = null;
        exactCosmicAttemptedSignature = "";
        exactCosmicStatus = "idle";
        onUpdate({
          connected: false,
          exactCosmicStatus: "idle",
          fetchedAt: Date.now()
        });
      }
    } finally {
      inFlight = false;
      scheduleNext(lastConnected);
    }
  }

  function start() {
    if (running) return;
    running = true;
    pollOnce();
  }

  function stop() {
    running = false;
    clearTimeout(timer);
    timer = null;
  }

  function resetRiotLookup() {
    exactCosmicMap = null;
    exactCosmicAttemptedSignature = "";
    exactCosmicStatus = "idle";
    if (running && lastConnected) {
      pollOnce();
    }
  }

  return { start, stop, resetRiotLookup, pollOnce };
}

module.exports = {
  IONIAN_BOOTS_ID,
  CRIMSON_LUCIDITY_ID,
  INSPIRATION_TREE_ID,
  COSMIC_INSIGHT_PERK_ID,
  isAramGameData,
  resolveSpellInfo,
  parseLiveGameData,
  fetchExactCosmicInsightMap,
  createLiveClientMonitor
};
