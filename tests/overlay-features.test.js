const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { isAramGameData, parseLiveGameData, resolveSpellInfo } = require("../lib/live-client");
const { parseVoiceCommands } = require("../lib/voice-parser");
const { parseCompactGeminiOutput } = require("../lib/voice-stt");
const { createSettingsStore, sanitizeSettings } = require("../lib/settings");
const { parseNativeHotkey, isNativeHotkey } = require("../lib/win-hotkey");
const { resolveTriggerEntries, buildMultiComboWatcherScript } = require("../lib/win-key-watcher");
const {
  buildVisionPrompt,
  parseVisionSpellOutput,
  parseVisionPingEvents,
  parseVisionTooltipCooldowns,
  inferCosmicFromCooldown
} = require("../lib/vision-analyzer");
const {
  resolveFreeClickSpell,
  extractRepeatedChatPingEvents,
  createAutoCaptureDeduplicator,
  createAutoCaptureManager
} = require("../lib/auto-capture-manager");
const {
  parseTooltipOcr,
  inferModifiersFromCooldown,
  extractChatMessageBody,
  matchLastPingedEnemyFromChatOcr,
  resolveLocalCosmicFromOcr
} = require("../lib/local-cosmic-ocr");

test("resolveSpellInfo handles standard, Korean, and upgraded spells", () => {
  assert.deepEqual(
    resolveSpellInfo({ rawDisplayName: "GeneratedTip_SummonerSpell_SummonerFlash_DisplayName", displayName: "점멸" }),
    { id: "SummonerFlash", unleashed: false }
  );
  assert.deepEqual(
    resolveSpellInfo({ rawDisplayName: "GeneratedTip_SummonerSpell_S12_SummonerTeleportUpgrade_DisplayName", displayName: "강화 순간이동" }),
    { id: "SummonerTeleport", unleashed: true }
  );
  assert.deepEqual(
    resolveSpellInfo({ rawDisplayName: "GeneratedTip_SummonerSpell_SummonerBoost_DisplayName", displayName: "정화" }),
    { id: "SummonerBoost", unleashed: false }
  );
  assert.deepEqual(
    resolveSpellInfo({ rawDisplayName: "GeneratedTip_SummonerSpell_SummonerExhaust_DisplayName", displayName: "탈진" }),
    { id: "SummonerExhaust", unleashed: false }
  );
});

test("parseLiveGameData extracts enemies, spells, boots, inspiration, and exact cosmic", () => {
  const samplePayload = {
    activePlayer: {
      riotId: "MyPlayer#KR1",
      summonerName: "MyPlayer"
    },
    gameData: {
      gameTime: 690.4,
      gameMode: "CLASSIC"
    },
    allPlayers: [
      { riotId: "MyPlayer#KR1", team: "ORDER", position: "MIDDLE", championName: "아리" },
      {
        riotId: "EnemyTop#KR1",
        team: "CHAOS",
        position: "TOP",
        championName: "아트록스",
        rawChampionName: "game_character_displayname_Aatrox",
        items: [{ itemID: 3158 }],
        runes: { primaryRuneTree: { id: 8000 }, secondaryRuneTree: { id: 8400 } },
        summonerSpells: {
          summonerSpellOne: { rawDisplayName: "GeneratedTip_SummonerSpell_SummonerFlash_DisplayName" },
          summonerSpellTwo: { rawDisplayName: "GeneratedTip_SummonerSpell_S12_SummonerTeleportUpgrade_DisplayName" }
        }
      },
      {
        riotId: "EnemyJg#KR1",
        team: "CHAOS",
        position: "JUNGLE",
        championName: "리 신",
        rawChampionName: "game_character_displayname_LeeSin",
        items: [],
        runes: { primaryRuneTree: { id: 8000 }, secondaryRuneTree: { id: 8300 } },
        summonerSpells: {
          summonerSpellOne: { rawDisplayName: "GeneratedTip_SummonerSpell_SummonerSmite_DisplayName" },
          summonerSpellTwo: { rawDisplayName: "GeneratedTip_SummonerSpell_SummonerFlash_DisplayName" }
        }
      },
      {
        riotId: "EnemyMid#KR1",
        team: "CHAOS",
        position: "MIDDLE",
        championName: "오리아나",
        rawChampionName: "game_character_displayname_Orianna",
        items: [{ itemID: 3171 }],
        runes: { primaryRuneTree: { id: 8200 }, secondaryRuneTree: { id: 8300 } },
        summonerSpells: {
          summonerSpellOne: { rawDisplayName: "GeneratedTip_SummonerSpell_SummonerFlash_DisplayName" },
          summonerSpellTwo: { rawDisplayName: "GeneratedTip_SummonerSpell_SummonerTeleport_DisplayName" }
        }
      },
      {
        riotId: "EnemyAdc#KR1",
        team: "CHAOS",
        position: "BOTTOM",
        championName: "카이사",
        rawChampionName: "game_character_displayname_Kaisa",
        items: [],
        runes: { primaryRuneTree: { id: 8000 }, secondaryRuneTree: { id: 8300 } },
        summonerSpells: {
          summonerSpellOne: { rawDisplayName: "GeneratedTip_SummonerSpell_SummonerFlash_DisplayName" },
          summonerSpellTwo: { rawDisplayName: "GeneratedTip_SummonerSpell_SummonerBoost_DisplayName" }
        }
      },
      {
        riotId: "EnemySup#KR1",
        team: "CHAOS",
        position: "UTILITY",
        championName: "노틸러스",
        rawChampionName: "game_character_displayname_Nautilus",
        items: [{ itemID: 3158 }],
        runes: { primaryRuneTree: { id: 8400 }, secondaryRuneTree: { id: 8300 } },
        summonerSpells: {
          summonerSpellOne: { rawDisplayName: "GeneratedTip_SummonerSpell_SummonerFlash_DisplayName" },
          summonerSpellTwo: { rawDisplayName: "GeneratedTip_SummonerSpell_SummonerExhaust_DisplayName" }
        }
      }
    ]
  };

  const exactCosmic = new Map([
    ["enemymid#kr1", true],
    ["enemyadc#kr1", false]
  ]);

  const parsed = parseLiveGameData(samplePayload, exactCosmic);
  assert.equal(parsed.connected, true);
  assert.equal(parsed.activeTeam, "ORDER");
  assert.equal(parsed.lanes[0].championName, "아트록스");
  assert.deepEqual(parsed.lanes[0].spells, ["SummonerFlash", "SummonerTeleport"]);
  assert.equal(parsed.lanes[0].unleashedTeleport, true);
  assert.equal(parsed.lanes[0].ionian, true);
  assert.equal(parsed.lanes[0].crimsonLucidity, false);

  assert.equal(parsed.lanes[1].championKey, "LeeSin");
  assert.deepEqual(parsed.lanes[1].spells, ["SummonerFlash", "TopQuestTeleport"]);

  assert.equal(parsed.lanes[2].championKey, "Orianna");
  assert.equal(parsed.lanes[2].crimsonLucidity, true);
  assert.equal(parsed.lanes[2].hasOtherBoots, false);
  assert.equal(parsed.lanes[2].hasInspiration, true);
  assert.equal(parsed.lanes[2].exactCosmic, true);

  assert.equal(parsed.lanes[3].championKey, "Kaisa");
  assert.equal(parsed.lanes[3].hasOtherBoots, false);
  assert.equal(parsed.lanes[3].exactCosmic, false);

  assert.equal(parsed.lanes[4].championKey, "Nautilus");
  assert.deepEqual(parsed.lanes[4].spells, ["SummonerFlash", "SummonerExhaust"]);
});

test("parseVoiceCommands handles lanes, champion nicknames, disambiguation, multi-command, and cancel", () => {
  const lanes = [
    { laneIndex: 0, championName: "아트록스", championKey: "Aatrox" },
    { laneIndex: 1, championName: "리 신", championKey: "LeeSin" },
    { laneIndex: 2, championName: "오리아나", championKey: "Orianna" },
    { laneIndex: 3, championName: "카이사", championKey: "Kaisa" },
    { laneIndex: 4, championName: "노틸러스", championKey: "Nautilus" }
  ];
  const slots = [
    [{ id: "SummonerFlash" }, { id: "SummonerDot" }],
    [{ id: "SummonerFlash" }, { id: "TopQuestTeleport" }],
    [{ id: "SummonerFlash" }, { id: "SummonerTeleport" }],
    [{ id: "SummonerFlash" }, { id: "SummonerBoost" }],
    [{ id: "SummonerFlash" }, { id: "SummonerExhaust" }]
  ];

  const c1 = parseVoiceCommands("미드 노플", { lanes, slots });
  assert.equal(c1.length, 1);
  assert.equal(c1[0].laneIndex, 2);
  assert.equal(c1[0].spellId, "SummonerFlash");
  assert.equal(c1[0].rowIndex, 2);
  assert.equal(c1[0].slotIndex, 0);

  const c2 = parseVoiceCommands("오리 노플", { lanes, slots });
  assert.equal(c2.length, 1);
  assert.equal(c2[0].laneIndex, 2);
  assert.equal(c2[0].spellId, "SummonerFlash");

  // "카사" disambiguates to Kaisa (ADC, lane 3) because Kaisa is on enemy team
  const c3 = parseVoiceCommands("카사 정화 빠짐", { lanes, slots });
  assert.equal(c3.length, 1);
  assert.equal(c3[0].laneIndex, 3);
  assert.equal(c3[0].spellId, "SummonerBoost");
  assert.equal(c3[0].slotIndex, 1);

  // "탑 텔" resolves to TopQuestTeleport on row 1 slot 1 when TOP holds Ignite instead of normal TP
  const c4 = parseVoiceCommands("탑 텔 씀", { lanes, slots });
  assert.equal(c4.length, 1);
  assert.equal(c4[0].laneIndex, 0);
  assert.equal(c4[0].rowIndex, 1);
  assert.equal(c4[0].slotIndex, 1);

  // Multi-command in one utterance
  const c5 = parseVoiceCommands("미드 노플, 서폿 탈진", { lanes, slots });
  assert.equal(c5.length, 2);
  assert.equal(c5[0].lane, "MID");
  assert.equal(c5[0].spellId, "SummonerFlash");
  assert.equal(c5[1].lane, "SUP");
  assert.equal(c5[1].spellId, "SummonerExhaust");

  // Space-separated multi-command without comma
  const c6 = parseVoiceCommands("오리 노플 노틸 탈진", { lanes, slots });
  assert.equal(c6.length, 2);
  assert.equal(c6[0].laneIndex, 2);
  assert.equal(c6[1].laneIndex, 4);

  // Cancel command
  const c7 = parseVoiceCommands("미드 노플 취소", { lanes, slots });
  assert.equal(c7.length, 1);
  assert.equal(c7[0].action, "cancel");

  // Phonetic Korean STT slips (Jamo fuzzy match)
  const fuzzyLanes = [
    { laneIndex: 0, championName: "볼리베어", championKey: "Volibear" },
    { laneIndex: 1, championName: "리 신", championKey: "LeeSin" },
    { laneIndex: 2, championName: "오리아나", championKey: "Orianna" },
    { laneIndex: 3, championName: "유나라", championKey: "Yunara" },
    { laneIndex: 4, championName: "노틸러스", championKey: "Nautilus" }
  ];
  const f1 = parseVoiceCommands("미도 노블", { lanes: fuzzyLanes, slots });
  assert.equal(f1.length, 1);
  assert.equal(f1[0].laneIndex, 2);
  assert.equal(f1[0].spellId, "SummonerFlash");

  const f2 = parseVoiceCommands("윤아라 노불", { lanes: fuzzyLanes, slots });
  assert.equal(f2.length, 1);
  assert.equal(f2[0].laneIndex, 3);
  assert.equal(f2[0].spellId, "SummonerFlash");

  const f3 = parseVoiceCommands("우리 노텔", { lanes: fuzzyLanes, slots });
  assert.equal(f3.length, 1);
  assert.equal(f3[0].laneIndex, 2);
  assert.equal(f3[0].spellId, "SummonerTeleport");

  // Multi-target sharing one spell: "미드 탑 노플", "미드랑 탑 노플", "오리 노틸 노플"
  const m1 = parseVoiceCommands("미드 탑 노플", { lanes: fuzzyLanes, slots });
  assert.equal(m1.length, 2);
  assert.deepEqual(m1.map(c => `${c.lane}:${c.spellId}`), ["MID:SummonerFlash", "TOP:SummonerFlash"]);

  const m2 = parseVoiceCommands("미드랑 탑 노플", { lanes: fuzzyLanes, slots });
  assert.equal(m2.length, 2);
  assert.deepEqual(m2.map(c => `${c.lane}:${c.spellId}`), ["MID:SummonerFlash", "TOP:SummonerFlash"]);

  const m3 = parseVoiceCommands("오리 노틸 노플", { lanes: fuzzyLanes, slots });
  assert.equal(m3.length, 2);
  assert.deepEqual(m3.map(c => `${c.lane}:${c.spellId}`), ["MID:SummonerFlash", "SUP:SummonerFlash"]);

  // Self-corrections: "정글 노텔 아니다 정글 노플", "정글 노텔 말고 노플", "미드 노플, 정글 노텔 아니다 정글 노플"
  const sc1 = parseVoiceCommands("정글 노텔 아니다 정글 노플", { lanes: fuzzyLanes, slots });
  assert.equal(sc1.length, 1);
  assert.equal(sc1[0].lane, "JUG");
  assert.equal(sc1[0].spellId, "SummonerFlash");

  const sc2 = parseVoiceCommands("정글 노텔 말고 노플", { lanes: fuzzyLanes, slots });
  assert.equal(sc2.length, 1);
  assert.equal(sc2[0].lane, "JUG");
  assert.equal(sc2[0].spellId, "SummonerFlash");

  const sc3 = parseVoiceCommands("미드 노플, 정글 노텔 아니다 정글 노플", { lanes: fuzzyLanes, slots });
  assert.equal(sc3.length, 2);
  assert.deepEqual(sc3.map(c => `${c.lane}:${c.spellId}`), ["MID:SummonerFlash", "JUG:SummonerFlash"]);
});

test("settingsStore saves and reloads sanitized settings safely including cross-provider models", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lol-overlay-test-"));
  try {
    const store = createSettingsStore(tmpDir);
    const saved = store.save({
      riotRegion: "INVALID",
      voiceTranscribeModel: "gemini:gemini-transcribe-1",
      voiceInterpretModel: "openai:gpt-5.4-nano",
      geminiApiKey: "test-gem-key",
      openaiApiKey: "test-oai-key",
      voiceEnabled: true,
      voiceMaxDurationMs: 99999
    });
    assert.equal(saved.riotRegion, "kr");
    assert.equal(saved.voiceTranscribeModel, "gemini:gemini-transcribe-1");
    assert.equal(saved.voiceInterpretModel, "openai:gpt-5.4-nano");
    assert.equal(saved.geminiApiKey, "test-gem-key");
    assert.equal(saved.openaiApiKey, "test-oai-key");
    assert.equal(saved.voiceEnabled, true);
    assert.equal(saved.voiceMaxDurationMs, 15000);

    // Legacy single voiceApiKey migrates to matching provider slot
    const migrated = sanitizeSettings({ voiceProvider: "gemini", voiceApiKey: "legacy-key" });
    assert.equal(migrated.geminiApiKey, "legacy-key");
    assert.equal(migrated.openaiApiKey, "");
    assert.equal(migrated.voiceTranscribeModel, "gemini:gemini-transcribe-1");
    assert.equal(migrated.voiceInterpretModel, "gemini:gemini-4-helium");

    const reloaded = store.load();
    assert.equal(reloaded.voiceTranscribeModel, "gemini:gemini-transcribe-1");
    assert.equal(reloaded.voiceInterpretModel, "openai:gpt-5.4-nano");
    assert.equal(reloaded.geminiApiKey, "test-gem-key");
    assert.equal(reloaded.openaiApiKey, "test-oai-key");
    assert.equal(sanitizeSettings({}).voiceHotkey, "F8");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("win-hotkey parses mouse side/middle buttons, modifiers, and CapsLock", () => {
  assert.equal(isNativeHotkey("F8"), false);
  assert.equal(isNativeHotkey("Mouse4"), true);
  assert.equal(isNativeHotkey("Mouse5"), true);
  assert.equal(isNativeHotkey("MouseMiddle"), true);
  assert.equal(isNativeHotkey("Alt+Mouse4"), true);
  assert.equal(isNativeHotkey("CapsLock"), true);

  const parsed = parseNativeHotkey("Control+Alt+Mouse5");
  assert.equal(parsed.mainVk, 0x06);
  assert.deepEqual(parsed.modifierVks, [0x11, 0x12]);
  assert.equal(parsed.isMouse, true);
});

test("parseCompactGeminiOutput parses ultra-short spell codes and cancel markers", () => {
  const slots = [
    [{ id: "SummonerFlash" }, { id: "SummonerDot" }],
    [{ id: "SummonerFlash" }, { id: "TopQuestTeleport" }],
    [{ id: "SummonerFlash" }, { id: "SummonerTeleport" }],
    [{ id: "SummonerFlash" }, { id: "SummonerBoost" }],
    [{ id: "SummonerFlash" }, { id: "SummonerExhaust" }]
  ];

  assert.equal(parseCompactGeminiOutput("-", { slots }).length, 0);

  const single = parseCompactGeminiOutput("2F", { slots });
  assert.equal(single.length, 1);
  assert.equal(single[0].laneIndex, 2);
  assert.equal(single[0].spellId, "SummonerFlash");
  assert.equal(single[0].action, "start");

  const multi = parseCompactGeminiOutput("0T,4E,2F-", { slots });
  assert.equal(multi.length, 3);
  assert.equal(multi[0].rowIndex, 1);
  assert.equal(multi[0].slotIndex, 1); // TopQuestTeleport
  assert.equal(multi[1].laneIndex, 4);
  assert.equal(multi[1].spellId, "SummonerExhaust");
  assert.equal(multi[2].laneIndex, 2);
  assert.equal(multi[2].action, "cancel");
});

test("isAramGameData detects Howling Abyss / ARAM variants and ignores Summoner's Rift", () => {
  assert.equal(isAramGameData({ gameMode: "ARAM", mapName: "Map12", mapNumber: 12 }), true);
  assert.equal(isAramGameData({ gameMode: "KIWI", mapName: "Map12", mapNumber: 12 }), true);
  assert.equal(isAramGameData({ gameMode: "CLASSIC", mapName: "Map12" }), true);
  assert.equal(isAramGameData({ gameMode: "CLASSIC", mapName: "Map11", mapNumber: 11 }), false);
  assert.equal(isAramGameData({ gameMode: "PRACTICETOOL", mapName: "Map11", mapNumber: 11 }), false);
});

test("parseVisionSpellOutput extracts lane, spell, and optional @MM:SS chat timestamps", () => {
  const slots = [
    [{ id: "SummonerFlash" }, { id: "SummonerDot" }],
    [{ id: "SummonerFlash" }, { id: "TopQuestTeleport" }],
    [{ id: "SummonerFlash" }, { id: "SummonerTeleport" }],
    [{ id: "SummonerFlash" }, { id: "SummonerBoost" }],
    [{ id: "SummonerFlash" }, { id: "SummonerExhaust" }]
  ];

  assert.equal(parseVisionSpellOutput("-", { slots }).length, 0);

  const parsed = parseVisionSpellOutput("2F@11:30, 4E@11:32, 0T, 0Q@00:34", { slots });
  assert.equal(parsed.length, 4);
  assert.equal(parsed[0].lane, "MID");
  assert.equal(parsed[0].spellId, "SummonerFlash");
  assert.equal(parsed[0].chatTimestampSec, 690);
  assert.equal(parsed[1].lane, "SUP");
  assert.equal(parsed[1].spellId, "SummonerExhaust");
  assert.equal(parsed[1].chatTimestampSec, 692);
  assert.equal(parsed[2].rowIndex, 1);
  assert.equal(parsed[2].slotIndex, 1); // TopQuestTeleport via 0T fallback
  assert.equal(parsed[2].chatTimestampSec, null);
  assert.equal(parsed[3].lane, "TOP");
  assert.equal(parsed[3].spellId, "TopQuestTeleport");
  assert.equal(parsed[3].rowIndex, 1);
  assert.equal(parsed[3].slotIndex, 1); // TopQuestTeleport via explicit 0Q
  assert.equal(parsed[3].chatTimestampSec, 34);

  // Prompt must place Q on TOP (without TP) and NOT expose TopQuestTeleport as T on JUG
  const prompt = buildVisionPrompt({
    lanes: [
      { laneIndex: 0, championName: "문도 박사", spells: ["SummonerFlash", "SummonerHaste"] },
      { laneIndex: 1, championName: "리 신", spells: ["SummonerFlash", "TopQuestTeleport"] },
      { laneIndex: 2, championName: "오리아나", spells: ["SummonerFlash", "SummonerTeleport"] },
      { laneIndex: 3, championName: "진", spells: ["SummonerFlash", "SummonerHeal"] },
      { laneIndex: 4, championName: "노틸러스", spells: ["SummonerFlash", "SummonerExhaust"] }
    ],
    allies: [{ championName: "녹턴" }],
    gameTimeSeconds: 40
  });
  assert.match(prompt, /0:문도 박사\(FGQ\)/);
  assert.match(prompt, /1:리 신\(F\)/);

  // Voice "퀘텔" (even without lane name) and "문도 퀘스트텔" map to row 1 slot 1 (TopQuestTeleport)
  const q1 = parseVoiceCommands("퀘텔", { lanes: [{ laneIndex: 0, championName: "문도 박사", championKey: "DrMundo" }], slots });
  assert.equal(q1.length, 1);
  assert.equal(q1[0].spellId, "TopQuestTeleport");
  assert.equal(q1[0].rowIndex, 1);
  assert.equal(q1[0].slotIndex, 1);

  const q2 = parseVoiceCommands("문도 퀘스트텔", { lanes: [{ laneIndex: 0, championName: "문도 박사", championKey: "DrMundo" }], slots });
  assert.equal(q2.length, 1);
  assert.equal(q2[0].spellId, "TopQuestTeleport");
  assert.equal(q2[0].rowIndex, 1);
  assert.equal(q2[0].slotIndex, 1);
});

test("autoCaptureDeduplicator keeps earlier active chat spells, ignores expired ones, and deduplicates across triggers", () => {
  const dedup = createAutoCaptureDeduplicator({ rollingWindowMs: 45000 });
  const now = 2_000_000;

  // Game time 11:40 (700s):
  // - MID Flash at 09:40 (580s, 120s old < 300s) -> ACCEPTED and backdated -120s!
  // - SUP Exhaust at 11:30 (690s, 10s old < 240s) -> ACCEPTED and backdated -10s!
  // - TOP Flash at 06:00 (360s, 340s old >= 300s) -> EXPIRED, ignored!
  // - ADC Ignite at 08:20 (500s, 200s old >= 180s) -> EXPIRED, ignored!
  const batch1 = dedup.filterNewEvents(
    [
      { laneIndex: 4, spellId: "SummonerExhaust", action: "start", chatTimestampSec: 690 },
      { laneIndex: 2, spellId: "SummonerFlash", action: "start", chatTimestampSec: 580 },
      { laneIndex: 2, spellId: "SummonerFlash", action: "start", chatTimestampSec: 582 }, // double-ping -> deduped!
      { laneIndex: 0, spellId: "SummonerFlash", action: "start", chatTimestampSec: 360 }, // expired (>300s)
      { laneIndex: 3, spellId: "SummonerDot", action: "start", chatTimestampSec: 500 }    // expired (>180s)
    ],
    { nowMs: now, currentGameTimeSec: 700 }
  );
  assert.equal(batch1.length, 2);
  assert.equal(batch1[0].laneIndex, 2);
  assert.equal(batch1[0].startedAtMs, now - 120_000);
  assert.equal(batch1[1].laneIndex, 4);
  assert.equal(batch1[1].startedAtMs, now - 10_000);

  // Same earlier chat lines STILL visible 2 minutes later (13:40 = 820s) + new ADC Flash at 13:40 ->
  // ONLY ADC Flash is accepted; 09:40/09:42 MID Flash and 11:30 SUP Exhaust are NOT re-triggered!
  const batch2 = dedup.filterNewEvents(
    [
      { laneIndex: 2, spellId: "SummonerFlash", action: "start", chatTimestampSec: 580 },
      { laneIndex: 2, spellId: "SummonerFlash", action: "start", chatTimestampSec: 582 },
      { laneIndex: 4, spellId: "SummonerExhaust", action: "start", chatTimestampSec: 690 },
      { laneIndex: 3, spellId: "SummonerFlash", action: "start", chatTimestampSec: 820 }
    ],
    { nowMs: now + 120_000, currentGameTimeSec: 820 }
  );
  assert.equal(batch2.length, 1);
  assert.equal(batch2[0].laneIndex, 3);
  assert.equal(batch2[0].startedAtMs, now + 120_000);

  // Voice says ADC Flash 5s later without timestamp -> deduplicated by rolling window
  const batch3 = dedup.filterNewEvents(
    [{ laneIndex: 3, spellId: "SummonerFlash", action: "start", chatTimestampSec: null }],
    { nowMs: now + 125_000, currentGameTimeSec: 825 }
  );
  assert.equal(batch3.length, 0);
});

test("win-key-watcher resolves 1-to-3 key keyboard/mouse combos, raw VK codes, and blocks solo MouseLeft/Right", () => {
  const entries = resolveTriggerEntries([
    "Tab+MouseLeft",
    "MouseLeft+Tab", // duplicate order -> deduped!
    "Tab+Alt+MouseLeft",
    "Enter",
    "G+MouseLeft",
    "VolumeUp",
    "Control+VK_AF",
    "MouseLeft", // solo MouseLeft -> blocked!
    "MouseRight", // solo MouseRight -> blocked!
    "Tab+Alt+Control+MouseLeft", // 4 keys -> rejected (max 3)
    "INVALID"
  ]);
  assert.deepEqual(
    entries.map(e => e.name),
    ["Tab+MouseLeft", "Tab+Alt+MouseLeft", "Enter", "G+MouseLeft", "VolumeUp", "Control+VK_AF"]
  );
  assert.deepEqual(entries[1].vks, [0x09, 0x12, 0x01]);
  assert.deepEqual(entries[4].vks, [0xaf]);
  assert.deepEqual(entries[5].vks, [0x11, 0xaf]);

  // Ensure single-combo PowerShell script uses PSCustomObject so PS 5.1 does not unwrap nested arrays
  const singleEntry = resolveTriggerEntries(["Tab+MouseLeft"]);
  const psScript = buildMultiComboWatcherScript(singleEntry);
  assert.match(psScript, /\[PSCustomObject\]@\{\s*Name\s*=\s*"Tab\+MouseLeft";\s*Vks\s*=\s*\[int\[\]\]@\(9,1\)\s*\}/);
});

test("autoCaptureManager takes one instant debounced snapshot per trigger and queues one follow-up if busy", async () => {
  let captureCount = 0;
  let lastForce = false;
  let releaseFirst = null;
  const statuses = [];
  const detected = [];

  const mgr = createAutoCaptureManager({
    captureDelayMs: 25,
    getSettings: () => ({ autoCaptureEnabled: true, autoCaptureRoi: { xPct: 0, yPct: 54, wPct: 36, hPct: 36 } }),
    getLiveState: () => ({ connected: true, isAram: false, gameTime: 100, fetchedAt: Date.now(), lanes: [], allies: [] }),
    captureWorker: {
      captureRoi: async (_roi, opts) => {
        captureCount += 1;
        lastForce = Boolean(opts?.force);
        return { changed: true, jpegBase64: "AAA=", capturedAt: Date.now() };
      },
      resetDiff: async () => {}
    },
    analyzeFn: async () => {
      if (captureCount === 1) {
        await new Promise(resolve => { releaseFirst = resolve; });
        return { model: "mock", rawText: "2F@01:35", events: [{ laneIndex: 2, lane: "MID", spellId: "SummonerFlash", action: "start", chatTimestampSec: 95 }] };
      }
      return { model: "mock", rawText: "3F@01:38", events: [{ laneIndex: 3, lane: "ADC", spellId: "SummonerFlash", action: "start", chatTimestampSec: 98 }] };
    },
    onStatusChange: s => statuses.push(s.active),
    onCommandsDetected: payload => detected.push(payload)
  });

  // Rapid double-trigger within debounce window -> only 1 snapshot
  assert.equal(mgr.trigger("Tab+MouseLeft"), true);
  assert.equal(mgr.trigger("Tab+MouseLeft"), true);
  await new Promise(r => setTimeout(r, 60));
  assert.equal(captureCount, 1);
  assert.equal(lastForce, true);

  // Another trigger while Vision #1 is in-flight -> queued follow-up
  assert.equal(mgr.trigger("Tab+MouseLeft"), true);
  releaseFirst();
  await new Promise(r => setTimeout(r, 80));

  assert.equal(captureCount, 2);
  assert.equal(detected.length, 2);
  assert.equal(statuses[0], true);
  assert.equal(statuses[statuses.length - 1], false);
  mgr.stopAll();
});

test("tooltip cooldown parser and Cosmic Insight inference verify Inspiration lanes cleanly without false spell triggers", async () => {
  // Ready-spell ping only (CD tag without used spell) must NOT trigger a used spell timer
  assert.equal(parseVisionSpellOutput("CD:2F=254").length, 0);
  const cds = parseVisionTooltipCooldowns("2F@03:30, CD:2F=254, CD:4E=240");
  assert.equal(cds.length, 2);
  assert.deepEqual(cds[0], { laneIndex: 2, lane: "MID", spellId: "SummonerFlash", observedCooldownSec: 254 });
  assert.deepEqual(cds[1], { laneIndex: 4, lane: "SUP", spellId: "SummonerExhaust", observedCooldownSec: 240 });

  // Used spell + CD together both parse cleanly
  const used = parseVisionSpellOutput("2F@03:30, CD:2F=254");
  assert.equal(used.length, 1);
  assert.equal(used[0].laneIndex, 2);
  assert.equal(used[0].spellId, "SummonerFlash");

  // Exact math checks across boots & Cosmic Insight
  assert.equal(inferCosmicFromCooldown({ laneIndex: 2, spellId: "SummonerFlash", observedCooldownSec: 254, lane: { present: true, hasInspiration: true } })?.hasCosmic, true);
  assert.equal(inferCosmicFromCooldown({ laneIndex: 2, spellId: "SummonerFlash", observedCooldownSec: 300, lane: { present: true, hasInspiration: true } })?.hasCosmic, false);
  assert.equal(inferCosmicFromCooldown({ laneIndex: 2, spellId: "SummonerFlash", observedCooldownSec: 234, lane: { present: true, hasInspiration: true, ionian: true } })?.hasCosmic, true);
  assert.equal(inferCosmicFromCooldown({ laneIndex: 2, spellId: "SummonerFlash", observedCooldownSec: 273, lane: { present: true, hasInspiration: true, ionian: true } })?.hasCosmic, false);
  assert.equal(inferCosmicFromCooldown({ laneIndex: 4, spellId: "SummonerExhaust", observedCooldownSec: 203, lane: { present: true, hasInspiration: true } })?.hasCosmic, true);
  assert.equal(inferCosmicFromCooldown({ laneIndex: 2, spellId: "SummonerFlash", observedCooldownSec: 112, lane: { present: true, hasInspiration: true } }), null); // remaining CD rejected
  assert.equal(inferCosmicFromCooldown({ laneIndex: 2, spellId: "SummonerFlash", observedCooldownSec: 254, lane: { present: true, hasInspiration: false } }), null); // non-Inspiration guard
  assert.equal(inferCosmicFromCooldown({ laneIndex: 2, spellId: "SummonerFlash", observedCooldownSec: 300, lane: { present: true, hasInspiration: false } }), null); // ignore non-Inspiration entirely
  assert.equal(sanitizeSettings({}).autoCosmicFromInspiration, false); // never pre-check Cosmic by default

  // Auto-capture manager: 0-10m captures tooltip once for unverified Inspiration lane, skips after verified or > 10m
  let gameTime = 180;
  let tooltipCaptures = 0;
  const receivedCosmic = [];
  const mgr = createAutoCaptureManager({
    captureDelayMs: 20,
    getSettings: () => ({
      autoCaptureEnabled: true,
      autoCaptureRoi: { xPct: 0, yPct: 54, wPct: 36, hPct: 36 },
      cosmicTooltipEnabled: true,
      cosmicTooltipMaxGameSec: 600,
      cosmicTooltipRoi: { xPct: 68, yPct: 48, wPct: 32, hPct: 36 }
    }),
    getLiveState: () => ({
      connected: true,
      isAram: false,
      gameTime,
      fetchedAt: Date.now(),
      lanes: [
        { laneIndex: 0, present: true, hasInspiration: false, exactCosmic: null },
        { laneIndex: 1, present: true, hasInspiration: false, exactCosmic: null },
        { laneIndex: 2, present: true, hasInspiration: true, exactCosmic: null },
        { laneIndex: 3, present: true, hasInspiration: false, exactCosmic: null },
        { laneIndex: 4, present: true, hasInspiration: false, exactCosmic: null }
      ],
      allies: []
    }),
    captureWorker: {
      captureRoi: async roi => {
        if (roi.xPct === 68) tooltipCaptures += 1;
        return { changed: true, jpegBase64: "AAA=", capturedAt: Date.now() };
      },
      resetDiff: async () => {}
    },
    analyzeFn: async ({ tooltipJpegBase64 }) => ({
      model: "mock",
      rawText: tooltipJpegBase64 ? "CD:2F=300" : "-",
      events: [],
      cosmicUpdates: tooltipJpegBase64
        ? [{ laneIndex: 2, lane: "MID", spellId: "SummonerFlash", observedCooldownSec: 300, hasCosmic: false }]
        : []
    }),
    onCommandsDetected: payload => {
      if (payload.cosmicUpdates?.length) receivedCosmic.push(...payload.cosmicUpdates);
    }
  });

  // Trigger 1 at 3:00 -> captures tooltip and confirms MID cosmic=false
  mgr.trigger("Tab+MouseLeft");
  await new Promise(r => setTimeout(r, 60));
  assert.equal(tooltipCaptures, 1);
  assert.equal(receivedCosmic.length, 1);
  assert.equal(receivedCosmic[0].hasCosmic, false);

  // Trigger 2 at 4:00 -> MID already verified, no other Inspiration enemy -> 0 extra tooltip captures
  gameTime = 240;
  mgr.trigger("Tab+MouseLeft");
  await new Promise(r => setTimeout(r, 60));
  assert.equal(tooltipCaptures, 1);

  // New game at 11:40 (> 10m) -> skips tooltip even though unverified
  mgr.onNewGame();
  gameTime = 700;
  mgr.trigger("Tab+MouseLeft");
  await new Promise(r => setTimeout(r, 60));
  assert.equal(tooltipCaptures, 1);
  mgr.stopAll();
});

test("local-cosmic-ocr resolves Cosmic Insight from tooltip cooldown + chat champion OCR and skips Image 2 on Vision", async () => {
  // 1) Tooltip OCR parsing (ignores small duration like 3초, extracts 254초 / 203초 / 4분 14초)
  const t1 = parseTooltipOcr(["점멸", "짧은 거리를 순간이동합니다.", "재사용 대기시간 254초"]);
  assert.equal(t1.spellId, "SummonerFlash");
  assert.equal(t1.observedCooldownSec, 254);

  const t2 = parseTooltipOcr(["탈진", "3초 동안 이동 속도를 40% 늦춥니다.", "재사용 대기시간 203초"]);
  assert.equal(t2.spellId, "SummonerExhaust");
  assert.equal(t2.observedCooldownSec, 203);

  const t3 = parseTooltipOcr(["점멸", "4분 14초"]);
  assert.equal(t3.observedCooldownSec, 254);

  assert.equal(parseTooltipOcr(["점멸", "3초 동안 이동 속도 증가"]), null);

  // 2) Strips ally sender "(녹턴):" so ally champion never collides with enemy roster
  assert.equal(
    extractChatMessageBody("00:34 초코타코 (녹턴): 문도 박사 님이 점멸 사용"),
    "문도 박사 님이 점멸 사용"
  );

  const lanes = [
    { laneIndex: 0, present: true, championName: "문도 박사", championKey: "DrMundo", hasInspiration: false, exactCosmic: null },
    { laneIndex: 1, present: true, championName: "리 신", championKey: "LeeSin", hasInspiration: false, exactCosmic: null },
    { laneIndex: 2, present: true, championName: "오리아나", championKey: "Orianna", hasInspiration: true, exactCosmic: null },
    { laneIndex: 3, present: true, championName: "징크스", championKey: "Jinx", hasInspiration: false, exactCosmic: null },
    { laneIndex: 4, present: true, championName: "노틸러스", championKey: "Nautilus", hasInspiration: true, exactCosmic: null }
  ];

  // Fuzzy OCR typo ("오리이나") still matches MID Orianna and confirms Cosmic ON (254s)
  const rMidOn = resolveLocalCosmicFromOcr({
    tooltipLines: ["점멸", "재사용 대기시간 254초"],
    chatLines: ["01:12 초코타코 (녹턴): 오리이나 - 점멸"],
    lanes
  });
  assert.equal(rMidOn.status, "resolved");
  assert.equal(rMidOn.cosmicUpdate.laneIndex, 2);
  assert.equal(rMidOn.cosmicUpdate.hasCosmic, true);

  // Inspiration enemy with 240s Exhaust -> Cosmic OFF confirmed!
  const rSupOff = resolveLocalCosmicFromOcr({
    tooltipLines: ["탈진", "3초 동안 둔화", "240초"],
    chatLines: ["01:20 초코타코 (녹턴): 노틸러스 - 탈진"],
    lanes
  });
  assert.equal(rSupOff.status, "resolved");
  assert.equal(rSupOff.cosmicUpdate.laneIndex, 4);
  assert.equal(rSupOff.cosmicUpdate.hasCosmic, false);

  // Non-Inspiration TOP Flash (300s) -> skip-non-inspiration (does NOT misattribute to MID!)
  const rTopSkip = resolveLocalCosmicFromOcr({
    tooltipLines: ["점멸", "300초"],
    chatLines: ["01:25 초코타코 (녹턴): 문도 막사 님이 점멸 사용"],
    lanes
  });
  assert.equal(rTopSkip.status, "skip-non-inspiration");

  // Ready-spell check WITHOUT chat line: unique positive Cosmic (203s Exhaust -> ONLY SUP has Inspiration + Exhaust) resolves!
  const lanesWithSpells = [
    { laneIndex: 0, present: true, championName: "문도 박사", championKey: "DrMundo", spells: ["SummonerFlash", "SummonerHaste"], hasInspiration: false, exactCosmic: null },
    { laneIndex: 1, present: true, championName: "리 신", championKey: "LeeSin", spells: ["SummonerFlash", "TopQuestTeleport"], hasInspiration: false, exactCosmic: null },
    { laneIndex: 2, present: true, championName: "오리아나", championKey: "Orianna", spells: ["SummonerFlash", "SummonerTeleport"], hasInspiration: true, exactCosmic: null },
    { laneIndex: 3, present: true, championName: "징크스", championKey: "Jinx", spells: ["SummonerFlash", "SummonerHeal"], hasInspiration: false, exactCosmic: null },
    { laneIndex: 4, present: true, championName: "노틸러스", championKey: "Nautilus", spells: ["SummonerFlash", "SummonerExhaust"], hasInspiration: true, exactCosmic: null }
  ];
  const rNoChatPositive = resolveLocalCosmicFromOcr({
    tooltipLines: ["탈진", "재사용 대기시간 203초"],
    chatLines: [],
    lanes: lanesWithSpells
  });
  assert.equal(rNoChatPositive.status, "resolved");
  assert.equal(rNoChatPositive.cosmicUpdate.laneIndex, 4);
  assert.equal(rNoChatPositive.cosmicUpdate.hasCosmic, true);

  // Ready-spell check WITHOUT chat line for NEGATIVE 300s must NOT guess (could be non-Inspiration TOP!)
  const rNoChatNegative = resolveLocalCosmicFromOcr({
    tooltipLines: ["점멸", "재사용 대기시간 300초"],
    chatLines: [],
    lanes: lanesWithSpells
  });
  assert.equal(rNoChatNegative.status, "fallback");

  // Unreadable OCR -> gracefully returns fallback for Vision AI
  const rFallback = resolveLocalCosmicFromOcr({
    tooltipLines: ["알수없음"],
    chatLines: ["01:25 초코타코: 오리아나 - 점멸"],
    lanes
  });
  assert.equal(rFallback.status, "fallback");

  // 3) Integration with autoCaptureManager (AI Mode):
  //    - 0-10m: local OCR resolves Cosmic immediately and does NOT attach Image 2 to Vision!
  //    - >10m (e.g. 15:00): local OCR STILL runs at 0 KRW to catch ADC slot-7 Ionian boots (273s) without attaching Image 2 to Vision!
  let visionSawTooltipImg = false;
  let aiGameTime = 90;
  let aiTipLines = ["점멸", "재사용 대기시간 254초"];
  let aiChatLines = ["01:30 초코타코 (녹턴): 오리아나 - 점멸"];
  const emitted = [];
  const mgr = createAutoCaptureManager({
    captureDelayMs: 20,
    getSettings: () => ({
      liveClientEnabled: true,
      autoCaptureEnabled: true,
      detectionMode: "ai-vision",
      autoCaptureRoi: { xPct: 0, yPct: 54, wPct: 36, hPct: 36 },
      cosmicTooltipEnabled: true,
      cosmicTooltipMaxGameSec: 600,
      cosmicTooltipRoi: { xPct: 68, yPct: 48, wPct: 32, hPct: 36 }
    }),
    getLiveState: () => ({
      connected: true,
      isAram: false,
      gameTime: aiGameTime,
      fetchedAt: Date.now(),
      lanes,
      allies: [{ championName: "녹턴" }]
    }),
    captureWorker: {
      captureRoi: async roi => ({
        changed: true,
        jpegBase64: roi.xPct === 68 ? "TIP_IMG" : "CHAT_IMG",
        capturedAt: Date.now()
      }),
      ocrBase64: async b64 => ({
        available: true,
        lines: b64 === "TIP_IMG" ? aiTipLines : aiChatLines
      }),
      warmUp: async () => {},
      resetDiff: async () => {}
    },
    analyzeFn: async ({ tooltipJpegBase64 }) => {
      if (tooltipJpegBase64) visionSawTooltipImg = true;
      return { model: "mock", rawText: "-", events: [], cosmicUpdates: [] };
    },
    onCommandsDetected: payload => emitted.push(payload)
  });

  mgr.trigger("Tab+MouseLeft");
  await new Promise(r => setTimeout(r, 70));
  assert.equal(visionSawTooltipImg, false);
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].source, "local-ocr");
  assert.equal(emitted[0].modifierUpdates[0].laneIndex, 2);
  assert.equal(emitted[0].modifierUpdates[0].hasCosmic, true);

  // At 15:00 (>10m), ADC Jinx bought Ionian boots in hidden slot 7 (Live API still reports ionian:false):
  // Local OCR reads 273s Flash -> catches ADC ionian=true at 0 KRW and STILL never attaches Image 2 to Vision!
  aiGameTime = 900;
  aiTipLines = ["점멸", "재사용 대기시간 273초"];
  aiChatLines = ["15:00 초코타코 (녹턴): 징크스 - 점멸 사용"];
  mgr.trigger("Tab+MouseLeft");
  await new Promise(r => setTimeout(r, 70));
  assert.equal(visionSawTooltipImg, false);
  assert.equal(emitted.length, 2);
  assert.equal(emitted[1].source, "local-ocr");
  assert.equal(emitted[1].modifierUpdates[0].laneIndex, 3);
  assert.equal(emitted[1].modifierUpdates[0].ionian, true);
  assert.equal(emitted[1].modifierUpdates[0].hasCosmic, false);

  // Even if OCR fails after 10m (>600s), paid Vision AI must NEVER receive Image 2!
  aiTipLines = ["알수없음"];
  mgr.trigger("Tab+MouseLeft");
  await new Promise(r => setTimeout(r, 70));
  assert.equal(visionSawTooltipImg, false);
  mgr.stopAll();
});

test("repeated non-'사용' pings (n times within m sec) trigger with 10s deduct and Free Click-Grid mode works with 0 API calls", async () => {
  // 1) P: pings are stripped from used-spell parser and preserve duplicates within same shot
  assert.equal(parseVisionSpellOutput("P:2F@11:20, P:2F@11:20").length, 0);
  const pings = parseVisionPingEvents("P:2F@11:20, P:2F@11:20, P:4E@11:00, P:4E@11:12");
  assert.equal(pings.length, 4);

  // 2) n=2 within m=5s -> MID Flash (2 pings at 11:20, 0s apart) promoted with -10s deduct (680 -> 670),
  //    while SUP Exhaust (12s apart > 5s) is NOT promoted!
  const promoted = extractRepeatedChatPingEvents(pings, {
    requiredCount: 2,
    windowSec: 5,
    deductSec: 10,
    currentGameTimeSec: 685
  });
  assert.equal(promoted.length, 1);
  assert.equal(promoted[0].laneIndex, 2);
  assert.equal(promoted[0].spellId, "SummonerFlash");
  assert.equal(promoted[0].chatTimestampSec, 670);

  // 3) Free Click-Grid coordinate mapping with exact measured LoL inter-lane gaps (5*70 + 4*31 = 474)
  //    gridRoi y=30..70 (height=40%):
  //    - TOP:  30.00..35.91 (mid 32.95)  | GAP: 35.91..38.52
  //    - JUG:  38.52..44.43 (mid 41.48)  | GAP: 44.43..47.05
  //    - MID:  47.05..52.95 (mid 50.00)  | GAP: 52.95..55.57
  //    - ADC:  55.57..61.48 (mid 58.52)  | GAP: 61.48..64.09
  //    - SUP:  64.09..70.00 (mid 67.05)
  const gridRoi = { xPct: 58, yPct: 30, wPct: 4, hPct: 40 };
  const lanes = [
    { laneIndex: 0, present: true, spells: ["SummonerFlash", "SummonerTeleport"], rawSpells: ["SummonerFlash", "SummonerTeleport"], hasInspiration: false, exactCosmic: null },
    { laneIndex: 1, present: true, spells: ["SummonerFlash", "TopQuestTeleport"], rawSpells: ["SummonerSmite", "SummonerFlash"], hasInspiration: false, exactCosmic: null },
    { laneIndex: 2, present: true, spells: ["SummonerFlash", "SummonerDot"], rawSpells: ["SummonerFlash", "SummonerDot"], hasInspiration: true, exactCosmic: null },
    { laneIndex: 3, present: true, spells: ["SummonerFlash", "SummonerHeal"], rawSpells: ["SummonerFlash", "SummonerHeal"], hasInspiration: false, exactCosmic: null },
    { laneIndex: 4, present: true, spells: ["SummonerFlash", "SummonerExhaust"], rawSpells: ["SummonerFlash", "SummonerExhaust"], hasInspiration: false, exactCosmic: null }
  ];

  // TOP spell 0 (y=31.5%) -> Flash; TOP spell 1 (y=34.5%) -> Teleport; dark gap between TOP & JUG (y=37.2%) -> null!
  assert.equal(resolveFreeClickSpell({ xPct: 60, yPct: 31.5 }, gridRoi, lanes)?.spellId, "SummonerFlash");
  assert.equal(resolveFreeClickSpell({ xPct: 60, yPct: 34.5 }, gridRoi, lanes)?.spellId, "SummonerTeleport");
  assert.equal(resolveFreeClickSpell({ xPct: 60, yPct: 37.2 }, gridRoi, lanes), null);
  // JUG spell 0 (y=40.0%) -> Smite (ignored -> null); JUG spell 1 (y=43.0%) -> Flash!
  assert.equal(resolveFreeClickSpell({ xPct: 60, yPct: 40.0 }, gridRoi, lanes), null);
  const jugHit = resolveFreeClickSpell({ xPct: 60, yPct: 43.0 }, gridRoi, lanes);
  assert.equal(jugHit?.laneIndex, 1);
  assert.equal(jugHit?.spellId, "SummonerFlash");
  // SUP spell 0 (y=65.5%) -> Flash; SUP spell 1 (y=68.5%) -> Exhaust!
  assert.equal(resolveFreeClickSpell({ xPct: 60, yPct: 65.5 }, gridRoi, lanes)?.spellId, "SummonerFlash");
  assert.equal(resolveFreeClickSpell({ xPct: 60, yPct: 68.5 }, gridRoi, lanes)?.spellId, "SummonerExhaust");
  // Custom per-user gapRatio = 0 (no gap, equal 5 lanes of 8% each) -> y=37.2% is now TOP spell 1, NOT a gap!
  assert.equal(resolveFreeClickSpell({ xPct: 60, yPct: 37.2 }, gridRoi, lanes, 0)?.spellId, "SummonerTeleport");
  // Custom per-user gapRatio = 0.70 (wide gap: 5 + 4*0.7 = 7.8 units; TOP=0..1, GAP=1..1.7 -> y=37.2% is gap!)
  assert.equal(resolveFreeClickSpell({ xPct: 60, yPct: 37.2 }, gridRoi, lanes, 0.7), null);
  assert.equal(sanitizeSettings({ freeTabSpellGapRatio: 0.62 }).freeTabSpellGapRatio, 0.62);
  // Outside grid -> null
  assert.equal(resolveFreeClickSpell({ xPct: 10, yPct: 31.5 }, gridRoi, lanes), null);

  // 4) Free Click mode end-to-end: 0 Vision API calls, supports n=2 (3s window, 3s deduct) & n=1 instant!
  let visionCalls = 0;
  let modeSettings = {
    autoCaptureEnabled: true,
    detectionMode: "free-click",
    freeTabSpellGridRoi: gridRoi,
    cosmicTooltipEnabled: false,
    freeClickCount: 2,
    freeClickWindowSec: 3,
    freeClickDeductSec: 3
  };
  const emitted = [];
  const mgr = createAutoCaptureManager({
    getSettings: () => modeSettings,
    getLiveState: () => ({ connected: true, isAram: false, gameTime: 120, fetchedAt: Date.now(), lanes, allies: [] }),
    captureWorker: { captureRoi: async () => null, resetDiff: async () => {} },
    analyzeFn: async () => { visionCalls += 1; return { events: [] }; },
    onCommandsDetected: payload => emitted.push(payload)
  });

  // n=2: 1st click on MID Flash (y=48.5%) -> no emit yet; 2nd click -> emits with 3s deduct!
  mgr.trigger("Tab+MouseLeft", { cursor: { xPct: 60, yPct: 48.5 } });
  assert.equal(emitted.length, 0);
  mgr.trigger("Tab+MouseLeft", { cursor: { xPct: 60, yPct: 48.5 } });
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].source, "free-click");
  assert.equal(emitted[0].commands[0].laneIndex, 2);
  assert.equal(emitted[0].commands[0].spellId, "SummonerFlash");
  assert.ok(Date.now() - emitted[0].commands[0].startedAtMs >= 2500);

  // Switch to n=1: 1 click on SUP Exhaust (y=68.5%) -> instant emit with ~0s deduct!
  modeSettings = { ...modeSettings, freeClickCount: 1 };
  mgr.trigger("Tab+MouseLeft", { cursor: { xPct: 60, yPct: 68.5 } });
  assert.equal(emitted.length, 2);
  assert.equal(emitted[1].commands[0].laneIndex, 4);
  assert.equal(emitted[1].commands[0].spellId, "SummonerExhaust");
  assert.ok(Date.now() - emitted[1].commands[0].startedAtMs < 2000);
  assert.equal(visionCalls, 0);
  // AI mode multiPingCount clamps minimum to 2 so single click ALWAYS requires explicit '사용'
  assert.equal(sanitizeSettings({ multiPingCount: 1 }).multiPingCount, 2);
  assert.equal(sanitizeSettings({}).multiPingWindowSec, 5);
  assert.equal(sanitizeSettings({}).freeClickCount, 2);
  assert.equal(sanitizeSettings({}).freeClickWindowSec, 5);
  assert.equal(sanitizeSettings({}).freeClickDeductSec, 3);
  mgr.stopAll();

  // 5) Riot Local API disabled (liveClientEnabled: false) -> Free Click mode still works with manual slots
  //    AND local Windows OCR detects Cosmic, Ionian/Crimson boots, and TOP Unleashed TP from tooltip seconds!
  let manualOcrCalls = 0;
  let mockTooltipLines = ["점멸", "재사용 대기시간 234초"];
  const manualEmitted = [];
  const manualMgr = createAutoCaptureManager({
    getSettings: () => ({
      liveClientEnabled: false,
      autoCaptureEnabled: true,
      detectionMode: "free-click",
      freeTabSpellGridRoi: gridRoi,
      cosmicTooltipEnabled: true,
      cosmicTooltipRoi: { xPct: 68, yPct: 48, wPct: 32, hPct: 36 },
      freeClickCount: 2,
      freeClickWindowSec: 5,
      freeClickDeductSec: 3
    }),
    getLiveState: () => ({ connected: false, disabled: true, isAram: false, lanes: [], allies: [] }),
    captureWorker: {
      captureRoi: async () => ({ changed: true, jpegBase64: "TIP_IMG", capturedAt: Date.now() }),
      ocrBase64: async () => { manualOcrCalls += 1; return { available: true, lines: mockTooltipLines }; },
      resetDiff: async () => {}
    },
    analyzeFn: async () => ({ events: [] }),
    onCommandsDetected: payload => manualEmitted.push(payload)
  });

  // 2 clicks on MID upper spell (y=48.5%) -> emits manual laneIndex=2, slotIndex=0, spellId=null
  // AND local OCR runs ONCE (throttled on 2nd rapid click) and detects Ionian(+10) + Cosmic(+18) from 234s!
  manualMgr.trigger("Tab+MouseLeft", { cursor: { xPct: 60, yPct: 48.5 } });
  manualMgr.trigger("Tab+MouseLeft", { cursor: { xPct: 60, yPct: 48.5 } });
  await new Promise(r => setTimeout(r, 40));
  const clickEvt = manualEmitted.find(e => e.source === "free-click");
  const modEvt = manualEmitted.find(e => e.source === "local-ocr");
  assert.ok(clickEvt);
  assert.equal(clickEvt.commands[0].laneIndex, 2);
  assert.equal(clickEvt.commands[0].slotIndex, 0);
  assert.equal(clickEvt.commands[0].spellId, null);
  assert.ok(Date.now() - clickEvt.commands[0].startedAtMs >= 2500);
  assert.equal(manualOcrCalls, 1);
  assert.ok(modEvt);
  assert.equal(modEvt.modifierUpdates[0].laneIndex, 2);
  assert.equal(modEvt.modifierUpdates[0].hasCosmic, true);
  assert.equal(modEvt.modifierUpdates[0].ionian, true);
  assert.equal(modEvt.modifierUpdates[0].crimsonLucidity, false);

  // JUG lower slot click (y=43.0%) with Live API off -> maps cleanly to JUG manual slotIndex=0 (never TopQuestTeleport slot 1!)
  // Tooltip says 273s Flash -> detects Ionian(+10), Cosmic=false!
  mockTooltipLines = ["점멸", "재사용 대기시간 272.7초"];
  manualMgr.trigger("Tab+MouseLeft", { cursor: { xPct: 60, yPct: 43.0 } });
  manualMgr.trigger("Tab+MouseLeft", { cursor: { xPct: 60, yPct: 43.0 } });
  await new Promise(r => setTimeout(r, 40));
  const jugClick = manualEmitted.filter(e => e.source === "free-click")[1];
  const jugMod = manualEmitted.filter(e => e.source === "local-ocr")[1];
  assert.equal(jugClick.commands[0].laneIndex, 1);
  assert.equal(jugClick.commands[0].slotIndex, 0);
  assert.equal(jugMod.modifierUpdates[0].laneIndex, 1);
  assert.equal(jugMod.modifierUpdates[0].ionian, true);
  assert.equal(jugMod.modifierUpdates[0].hasCosmic, false);

  // TOP Teleport click (y=34.5%) with tooltip "강력 순간이동 · 218초" -> detects Unleashed TP + Ionian(+10), Cosmic=false!
  mockTooltipLines = ["강력 순간이동", "재사용 대기시간 218초"];
  manualMgr.trigger("Tab+MouseLeft", { cursor: { xPct: 60, yPct: 34.5 } });
  await new Promise(r => setTimeout(r, 40));
  const topMod = manualEmitted.filter(e => e.source === "local-ocr")[2];
  assert.equal(topMod.modifierUpdates[0].laneIndex, 0);
  assert.equal(topMod.modifierUpdates[0].unleashed, true);
  assert.equal(topMod.modifierUpdates[0].ionian, true);
  assert.equal(topMod.modifierUpdates[0].hasCosmic, false);
  manualMgr.stopAll();
});

test("inferModifiersFromCooldown uniquely distinguishes Cosmic, Ionian, Crimson Lucidity, and TOP Unleashed TP across all spells", () => {
  // MID Flash (all 6 states: 300, 273, 254, 250, 234, 217)
  assert.deepEqual(
    (({ hasCosmic, ionian, crimsonLucidity }) => ({ hasCosmic, ionian, crimsonLucidity }))(
      inferModifiersFromCooldown({ laneIndex: 2, spellId: "SummonerFlash", observedCooldownSec: 300 })
    ),
    { hasCosmic: false, ionian: false, crimsonLucidity: false }
  );
  assert.deepEqual(
    (({ hasCosmic, ionian, crimsonLucidity }) => ({ hasCosmic, ionian, crimsonLucidity }))(
      inferModifiersFromCooldown({ laneIndex: 2, spellId: "SummonerFlash", observedCooldownSec: 273 })
    ),
    { hasCosmic: false, ionian: true, crimsonLucidity: false }
  );
  assert.deepEqual(
    (({ hasCosmic, ionian, crimsonLucidity }) => ({ hasCosmic, ionian, crimsonLucidity }))(
      inferModifiersFromCooldown({ laneIndex: 2, spellId: "SummonerFlash", observedCooldownSec: 254 })
    ),
    { hasCosmic: true, ionian: false, crimsonLucidity: false }
  );
  assert.deepEqual(
    (({ hasCosmic, ionian, crimsonLucidity }) => ({ hasCosmic, ionian, crimsonLucidity }))(
      inferModifiersFromCooldown({ laneIndex: 2, spellId: "SummonerFlash", observedCooldownSec: 250 })
    ),
    { hasCosmic: false, ionian: true, crimsonLucidity: true }
  );
  assert.deepEqual(
    (({ hasCosmic, ionian, crimsonLucidity }) => ({ hasCosmic, ionian, crimsonLucidity }))(
      inferModifiersFromCooldown({ laneIndex: 2, spellId: "SummonerFlash", observedCooldownSec: 234 })
    ),
    { hasCosmic: true, ionian: true, crimsonLucidity: false }
  );
  assert.deepEqual(
    (({ hasCosmic, ionian, crimsonLucidity }) => ({ hasCosmic, ionian, crimsonLucidity }))(
      inferModifiersFromCooldown({ laneIndex: 2, spellId: "SummonerFlash", observedCooldownSec: 217 })
    ),
    { hasCosmic: true, ionian: true, crimsonLucidity: true }
  );

  // Ambiguous middle value (252s midway between 250 and 254.2) & remaining CD (112s) -> rejected!
  assert.equal(inferModifiersFromCooldown({ laneIndex: 2, spellId: "SummonerFlash", observedCooldownSec: 252 }), null);
  assert.equal(inferModifiersFromCooldown({ laneIndex: 2, spellId: "SummonerFlash", observedCooldownSec: 112 }), null);

  // TOP Teleport (all 8 states: normal 300/273/254/234 vs unleashed 240/218/203/188 — even WITHOUT text hint!)
  const topTpCases = [
    [300, false, false, false],
    [273, false, true, false],
    [254, false, false, true],
    [240, true, false, false],
    [234, false, true, true],
    [218, true, true, false],
    [203, true, false, true],
    [188, true, true, true]
  ];
  for (const [sec, unleashed, ionian, hasCosmic] of topTpCases) {
    const res = inferModifiersFromCooldown({ laneIndex: 0, spellId: "SummonerTeleport", observedCooldownSec: sec });
    assert.ok(res, `TOP TP ${sec}s should resolve`);
    assert.equal(res.unleashed, unleashed, `TOP TP ${sec}s unleashed`);
    assert.equal(res.ionian, ionian, `TOP TP ${sec}s ionian`);
    assert.equal(res.hasCosmic, hasCosmic, `TOP TP ${sec}s cosmic`);
  }

  // Ignite/Barrier (180 base) & Exhaust/Heal (240 base) with Ionian / Crimson / Cosmic
  const midIgnCrimson = inferModifiersFromCooldown({ laneIndex: 2, spellId: "SummonerDot", observedCooldownSec: 150 });
  assert.equal(midIgnCrimson.crimsonLucidity, true);
  assert.equal(midIgnCrimson.hasCosmic, false);

  const midIgnBoth = inferModifiersFromCooldown({ laneIndex: 2, spellId: "SummonerDot", observedCooldownSec: 130 });
  assert.equal(midIgnBoth.crimsonLucidity, true);
  assert.equal(midIgnBoth.hasCosmic, true);

  const adcHealIonian = inferModifiersFromCooldown({ laneIndex: 3, spellId: "SummonerHeal", observedCooldownSec: 218 });
  assert.equal(adcHealIonian.ionian, true);
  assert.equal(adcHealIonian.hasCosmic, false);

  // parseTooltipOcr handles decimal seconds (272.7 -> 273), whole minutes (4분 -> 240), and unleashed text
  assert.equal(parseTooltipOcr(["점멸", "재사용 대기시간 272.7초"]).observedCooldownSec, 273);
  assert.equal(parseTooltipOcr(["강력 순간이동", "재사용 대기시간 4분"]).observedCooldownSec, 240);
  assert.equal(parseTooltipOcr(["강력 순간이동", "재사용 대기시간 4분"]).isUnleashedText, true);
});
