const LANE_NAMES = ["TOP", "JUG", "MID", "ADC", "SUP"];

// Multi-character lane keywords first, single-char carefully handled
const LANE_ALIASES = [
  { laneIndex: 0, words: ["탑라이너", "탑라인", "탑", "톱", "답", "top"] },
  { laneIndex: 1, words: ["정글러", "정글", "정글링", "정굴", "jg", "jug", "jng", "jungle"] },
  { laneIndex: 2, words: ["미드라이너", "미드라인", "미드", "미들", "미도", "미두", "미트", "mid", "middle"] },
  { laneIndex: 3, words: ["원거리딜러", "원딜러", "원딜", "원델", "원딜이", "원거리", "바텀", "바톰", "봇", "에이디", "adc", "ad", "bot", "bottom"] },
  { laneIndex: 4, words: ["서포터", "서폿터", "서폿", "서포트", "서포", "서팟", "sup", "supp", "support"] }
];

// Spell aliases sorted longest-first during matching (includes common Korean STT phonetic slips)
const SPELL_ALIASES = [
  { id: "SummonerFlash", words: ["노플래시", "노플래쉬", "노점멸", "플래시", "플래쉬", "플레시", "플레쉬", "노플", "노블", "노불", "노풀", "노프", "노펠", "점멸", "플", "flash"] },
  { id: "TopQuestTeleport", words: ["노퀘스트텔", "노퀘텔", "상단퀘스트텔", "탑퀘스트텔", "탑퀘텔", "퀘스트텔", "퀘텔"] },
  { id: "SummonerTeleport", words: ["노텔레포트", "노텔포", "노순간이동", "강력순간이동", "강화순간이동", "강화텔", "강력텔", "텔레포트", "순간이동", "노텔", "노델", "텔포", "델포", "텔", "teleport", "tp"] },
  { id: "SummonerExhaust", words: ["노탈진", "탈진", "탈지", "탈징", "노탈", "노달", "탈", "exhaust", "exh"] },
  { id: "SummonerBoost", words: ["노정화", "노클렌즈", "클렌즈", "클린즈", "정화", "정하", "노정", "cleanse"] },
  { id: "SummonerDot", words: ["이그나이트", "노점화", "점화", "점하", "노점", "ignite", "ign"] },
  { id: "SummonerHeal", words: ["노회복", "노힐", "회복", "힐", "heal"] },
  { id: "SummonerBarrier", words: ["노방어막", "노베리어", "노배리어", "방어막", "베리어", "배리어", "노방", "노베", "barrier"] },
  { id: "SummonerHaste", words: ["노유체화", "노고스트", "유체화", "고스트", "노유체", "노유", "유체", "ghost"] }
];

const CANCEL_WORDS = ["취소", "리셋", "초기화", "있어", "있음", "안씀", "안 씀", "돌았", "cancel", "reset"];

// Common Korean LoL champion nicknames / abbreviations -> canonical Riot champion keys
// Keys match Data Dragon / Live Client rawChampionName (case-insensitive)
const CHAMPION_NICKNAMES = {
  // Top / Bruisers / Tanks
  "아트": ["Aatrox"], "아트록스": ["Aatrox"],
  "암베": ["Ambessa"], "암베사": ["Ambessa"],
  "카밀": ["Camille"],
  "초가스": ["Chogath"], "초가": ["Chogath"],
  "다리": ["Darius"], "다리우스": ["Darius"],
  "문도": ["DrMundo"], "문도박사": ["DrMundo"],
  "피오": ["Fiora"], "피오라": ["Fiora"],
  "갱플": ["Gangplank"], "갱플랭크": ["Gangplank"], "갱": ["Gangplank"],
  "가렌": ["Garen"],
  "나르": ["Gnar"],
  "그라": ["Gragas"], "그라가스": ["Gragas"], "술통": ["Gragas"],
  "그웬": ["Gwen"],
  "일라": ["Illaoi"], "일라오이": ["Illaoi"],
  "이렐": ["Irelia"], "이렐리아": ["Irelia"],
  "잭스": ["Jax"],
  "제이": ["Jayce"], "제이스": ["Jayce"],
  "크산": ["KSante"], "크산테": ["KSante"],
  "케일": ["Kayle"],
  "케넨": ["Kennen"],
  "클레": ["Kled"], "클레드": ["Kled"],
  "말파": ["Malphite"], "말파이트": ["Malphite"],
  "모데": ["Mordekaiser"], "모데카이저": ["Mordekaiser"],
  "나서": ["Nasus"], "나서스": ["Nasus"],
  "올라": ["Olaf"], "올라프": ["Olaf"],
  "오른": ["Ornn"],
  "판테": ["Pantheon"], "판테온": ["Pantheon"],
  "뽀삐": ["Poppy"],
  "퀸": ["Quinn"],
  "레넥": ["Renekton"], "레넥톤": ["Renekton"], "악어": ["Renekton"],
  "리븐": ["Riven"],
  "럼블": ["Rumble"],
  "세트": ["Sett"],
  "쉔": ["Shen"],
  "신지": ["Singed"], "신지드": ["Singed"],
  "사이": ["Sion"], "사이온": ["Sion"],
  "티모": ["Teemo"],
  "트런": ["Trundle"], "트런들": ["Trundle"],
  "트린": ["Tryndamere"], "트린다미어": ["Tryndamere"],
  "우르": ["Urgot"], "우르곳": ["Urgot"],
  "볼베": ["Volibear"], "볼리": ["Volibear"], "볼리베어": ["Volibear"],
  "워윅": ["Warwick"],
  "요릭": ["Yorick"],
  "자헨": ["Zaahen"],

  // Jungle
  "아무": ["Amumu"], "아무무": ["Amumu"],
  "벨베": ["Belveth"], "벨베스": ["Belveth"],
  "브라": ["Braum", "Briar"], "브라이어": ["Briar"],
  "다이": ["Diana"], "다이애나": ["Diana"],
  "에코": ["Ekko"],
  "엘리": ["Elise"], "엘리스": ["Elise"],
  "이블": ["Evelynn"], "이블린": ["Evelynn"],
  "피들": ["Fiddlesticks"], "피들스틱": ["Fiddlesticks"],
  "그브": ["Graves"], "그레이브즈": ["Graves"],
  "헤카": ["Hecarim"], "헤카림": ["Hecarim"],
  "아이번": ["Ivern"],
  "자르": ["JarvanIV"], "자르반": ["JarvanIV"],
  "카서": ["Karthus"], "카서스": ["Karthus"],
  "케인": ["Kayn"],
  "카직": ["Khazix"], "카직스": ["Khazix"],
  "킨드": ["Kindred"], "킨드레드": ["Kindred"],
  "리신": ["LeeSin"], "리 신": ["LeeSin"],
  "릴리": ["Lillia"], "릴리아": ["Lillia"],
  "마이": ["MasterYi"], "마스터이": ["MasterYi"],
  "마오": ["Maokai"], "마오카이": ["Maokai"],
  "니달": ["Nidalee"], "니달리": ["Nidalee"],
  "녹턴": ["Nocturne"],
  "누누": ["Nunu"],
  "람머": ["Rammus"], "람머스": ["Rammus"],
  "렉사": ["RekSai"], "렉사이": ["RekSai"],
  "렝가": ["Rengar"],
  "세주": ["Sejuani"], "세주아니": ["Sejuani"],
  "샤코": ["Shaco"],
  "쉬바": ["Shyvana"], "쉬바나": ["Shyvana"],
  "스카": ["Skarner"], "스카너": ["Skarner"],
  "우디": ["Udyr"], "우디르": ["Udyr"],
  "바이": ["Vi"],
  "비에": ["Viego"], "비에고": ["Viego"],
  "오공": ["MonkeyKing"],
  "신짜": ["XinZhao"], "짜오": ["XinZhao"], "신짜오": ["XinZhao"],
  "자크": ["Zac"],

  // Mid
  "아리": ["Ahri"],
  "아칼": ["Akali"], "아칼리": ["Akali"],
  "아크": ["Akshan"], "아크샨": ["Akshan"],
  "애니": ["Annie"],
  "애니비아": ["Anivia"], "빙닭": ["Anivia"],
  "아우솔": ["AurelionSol"], "솔": ["AurelionSol"],
  "오로": ["Aurora"], "오로라": ["Aurora"],
  "아지": ["Azir"], "아지르": ["Azir"],
  "브랜": ["Brand"], "브랜드": ["Brand"],
  "카시": ["Cassiopeia"], "카시오페아": ["Cassiopeia"],
  "코르": ["Corki"], "코르키": ["Corki"],
  "피즈": ["Fizz"],
  "갈리": ["Galio"], "갈리오": ["Galio"],
  "하이머": ["Heimerdinger"], "딩거": ["Heimerdinger"],
  "흐웨": ["Hwei"], "흐웨이": ["Hwei"],
  "카사": ["Kassadin", "Kaisa"], "카사딘": ["Kassadin"],
  "카타": ["Katarina"], "카타리나": ["Katarina"],
  "르블": ["Leblanc"], "르블랑": ["Leblanc"],
  "리산": ["Lissandra"], "리산드라": ["Lissandra"],
  "럭스": ["Lux"],
  "말자": ["Malzahar"], "말자하": ["Malzahar"],
  "멜": ["Mel"],
  "나피": ["Naafiri"], "나피리": ["Naafiri"],
  "니코": ["Neeko"],
  "오리": ["Orianna"], "오리아나": ["Orianna"],
  "키아": ["Qiyana"], "키아나": ["Qiyana"],
  "라이": ["Ryze"], "라이즈": ["Ryze"],
  "사일": ["Sylas"], "사일러스": ["Sylas"],
  "신드": ["Syndra"], "신드라": ["Syndra"],
  "탈리": ["Taliyah"], "탈리야": ["Taliyah"],
  "탈론": ["Talon"],
  "트페": ["TwistedFate"], "트위스티드페이트": ["TwistedFate"],
  "베이가": ["Veigar"], "베이": ["Veigar"],
  "벨코": ["Velkoz"], "벨코즈": ["Velkoz"],
  "벡스": ["Vex"],
  "빅토": ["Viktor"], "빅토르": ["Viktor"],
  "블라": ["Vladimir"], "블라디": ["Vladimir"], "블라디미르": ["Vladimir"],
  "제라": ["Xerath"], "제라스": ["Xerath"],
  "야스": ["Yasuo"], "야스오": ["Yasuo"],
  "요네": ["Yone"],
  "제드": ["Zed"],
  "직스": ["Ziggs"],
  "조이": ["Zoe"],

  // ADC
  "아펠": ["Aphelios"], "아펠리오스": ["Aphelios"],
  "애쉬": ["Ashe"],
  "케틀": ["Caitlyn"], "케이": ["Caitlyn", "Kayle", "Kayn"], "케이틀린": ["Caitlyn"],
  "드븐": ["Draven"], "드레": ["Draven"], "드레이븐": ["Draven"],
  "이즈": ["Ezreal"], "이즈리얼": ["Ezreal"],
  "진": ["Jhin"],
  "징크": ["Jinx"], "징크스": ["Jinx"],
  "카이사": ["Kaisa"],
  "칼리": ["Kalista"], "칼리스타": ["Kalista"],
  "코그": ["KogMaw"], "코그모": ["KogMaw"],
  "루시": ["Lucian"], "루시안": ["Lucian"],
  "미포": ["MissFortune"], "미스포츈": ["MissFortune"],
  "닐라": ["Nilah"],
  "사미": ["Samira"], "사미라": ["Samira"],
  "세나": ["Senna"],
  "시비": ["Sivir"], "시비르": ["Sivir"],
  "스몰": ["Smolder"], "스몰더": ["Smolder"],
  "트타": ["Tristana"], "트리": ["Tristana"], "트리스타나": ["Tristana"],
  "트위": ["Twitch"], "트위치": ["Twitch"],
  "바루": ["Varus"], "바루스": ["Varus"],
  "베인": ["Vayne"],
  "자야": ["Xayah"],
  "유나라": ["Yunara"],
  "제리": ["Zeri"],

  // Support
  "알리": ["Alistar"], "알리스타": ["Alistar"],
  "바드": ["Bard"],
  "블츠": ["Blitzcrank"], "블크": ["Blitzcrank"], "블리츠": ["Blitzcrank"], "블리츠크랭크": ["Blitzcrank"],
  "브라움": ["Braum"],
  "잔나": ["Janna"],
  "카르": ["Karma"], "카르마": ["Karma"],
  "레오": ["Leona"], "레오나": ["Leona"],
  "룰루": ["Lulu"],
  "밀리": ["Milio"], "밀리오": ["Milio"],
  "모르": ["Morgana"], "모르가나": ["Morgana"],
  "나미": ["Nami"],
  "노틸": ["Nautilus"], "노티": ["Nautilus"], "노틸러스": ["Nautilus"],
  "파이크": ["Pyke"], "파이": ["Pyke"],
  "라칸": ["Rakan"],
  "렐": ["Rell"],
  "레나": ["Renata"], "레나타": ["Renata"],
  "세라": ["Seraphine"], "세라핀": ["Seraphine"],
  "소나": ["Sona"],
  "소라": ["Soraka"], "소라카": ["Soraka"],
  "스웨": ["Swain"], "스웨인": ["Swain"],
  "탐켄": ["TahmKench"], "켄치": ["TahmKench"], "탐켄치": ["TahmKench"],
  "타릭": ["Taric"],
  "쓰레": ["Thresh"], "쓰레쉬": ["Thresh"],
  "유미": ["Yuumi"],
  "질리": ["Zilean"], "질리언": ["Zilean"],
  "자이": ["Zyra"], "자이라": ["Zyra"]
};

function normalizeText(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[~!@#$%^&*()_+=[\]{};:'"\\|<>/?.-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function compactText(text) {
  return normalizeText(text).replace(/\s+/g, "");
}

const CHO = "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ";
const JUNG = "ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ";
const JONG = ["", "ㄱ", "ㄲ", "ㄳ", "ㄴ", "ㄵ", "ㄶ", "ㄷ", "ㄹ", "ㄺ", "ㄻ", "ㄼ", "ㄽ", "ㄾ", "ㄿ", "ㅀ", "ㅁ", "ㅂ", "ㅄ", "ㅅ", "ㅆ", "ㅇ", "ㅈ", "ㅊ", "ㅋ", "ㅌ", "ㅍ", "ㅎ"];

function toJamo(text) {
  let out = "";
  for (const ch of String(text || "")) {
    const code = ch.charCodeAt(0);
    if (code >= 0xac00 && code <= 0xd7a3) {
      const offset = code - 0xac00;
      const c = Math.floor(offset / 588);
      const v = Math.floor((offset % 588) / 28);
      const t = offset % 28;
      out += CHO[c] + JUNG[v] + JONG[t];
    } else {
      out += ch;
    }
  }
  return out;
}

function editDistance(a, b) {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = new Array(n + 1);
  let curr = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[n];
}

function fuzzyMatchEnemyChampion(tokens, enemyMatchers) {
  if (!Array.isArray(tokens) || tokens.length === 0 || enemyMatchers.length === 0) return null;

  // Build candidate 1-token and 2-token spans (skipping pure spell words)
  const candidates = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.length >= 2 && /[가-힣]/.test(t)) candidates.push(t);
    if (i + 1 < tokens.length) {
      const pair = t + tokens[i + 1];
      if (pair.length >= 3 && pair.length <= 7 && /[가-힣]/.test(pair)) candidates.push(pair);
    }
  }

  let best = null;
  let secondBestScore = Infinity;

  for (const token of candidates) {
    // Do not fuzzy-match a spell keyword like "노플" or "탈진" as a champion
    if (findSpellsInSegment(token).length > 0 && token.length <= 3) continue;
    const tokenJamo = toJamo(token);

    for (const matcher of enemyMatchers) {
      if (matcher.word.length < 2 || !/[가-힣]/.test(matcher.word)) continue;
      if (Math.abs(token.length - matcher.word.length) > 1) continue;

      const matcherJamo = toJamo(matcher.word);
      const dist = editDistance(tokenJamo, matcherJamo);
      const maxAllowed = matcher.word.length >= 3 ? 2 : 1;
      if (dist > maxAllowed) continue;

      // Normalized penalty: prefer smaller distance and longer word match
      const score = dist / matcherJamo.length;
      if (!best || score < best.score) {
        if (best && best.laneIndex !== matcher.laneIndex) {
          secondBestScore = Math.min(secondBestScore, best.score);
        }
        best = { laneIndex: matcher.laneIndex, matched: token, score, dist };
      } else if (matcher.laneIndex !== best.laneIndex && score < secondBestScore) {
        secondBestScore = score;
      }
    }
  }

  // Reject ambiguous ties between two different enemies
  if (!best || secondBestScore <= best.score + 0.05) return null;
  return { laneIndex: best.laneIndex, matched: best.matched };
}

function buildEnemyChampionMatchers(lanes = []) {
  const matchers = [];

  lanes.forEach((lane, idx) => {
    if (!lane || (!lane.championName && !lane.championKey)) return;
    const laneIndex = Number.isInteger(lane.laneIndex) ? lane.laneIndex : idx;
    const champNameCompact = compactText(lane.championName);
    const champKeyLower = String(lane.championKey || "").toLowerCase();
    const keywords = new Set();

    if (champNameCompact) {
      keywords.add(champNameCompact);
      if (champNameCompact.length >= 3) {
        keywords.add(champNameCompact.slice(0, 2));
        keywords.add(champNameCompact.slice(0, 3));
      }
      // Also handle spaced names like "리 신" -> "리신", "미스 포츈" -> "미스포츈"
      const parts = normalizeText(lane.championName).split(" ").filter(Boolean);
      if (parts.length > 1) {
        parts.forEach(part => {
          if (part.length >= 2) keywords.add(part);
        });
      }
    }
    if (champKeyLower) {
      keywords.add(champKeyLower);
    }

    // Add known Korean nicknames matching this championKey
    for (const [nick, keys] of Object.entries(CHAMPION_NICKNAMES)) {
      if (keys.some(k => k.toLowerCase() === champKeyLower)) {
        keywords.add(compactText(nick));
      }
    }

    for (const word of keywords) {
      if (!word) continue;
      // Avoid 1-char generic collision unless exact full champion name (e.g. "진", "쉔", "렐", "퀸", "멜")
      if (word.length === 1 && word !== champNameCompact) continue;
      matchers.push({ laneIndex, word, exactFull: word === champNameCompact });
    }
  });

  // Longest words first so "오리아나" matches before "오리"
  matchers.sort((a, b) => b.word.length - a.word.length || Number(b.exactFull) - Number(a.exactFull));
  return matchers;
}

function findLaneInSegment(segment, enemyMatchers) {
  const compact = compactText(segment);
  const words = normalizeText(segment).split(" ").filter(Boolean);

  // 1. Check explicit lane aliases (longest first)
  const flatLaneAliases = [];
  for (const entry of LANE_ALIASES) {
    for (const w of entry.words) {
      flatLaneAliases.push({ laneIndex: entry.laneIndex, word: w });
    }
  }
  flatLaneAliases.sort((a, b) => b.word.length - a.word.length);

  for (const { laneIndex, word } of flatLaneAliases) {
    if (/^[a-z]+$/.test(word)) {
      if (words.includes(word)) return { laneIndex, matched: word };
    } else if (word.length === 1) {
      // Single Hangul char like "탑", "봇": check token start or whole token
      if (words.some(t => t === word || t.startsWith(word))) {
        return { laneIndex, matched: word };
      }
    } else if (compact.includes(word)) {
      return { laneIndex, matched: word };
    }
  }

  // 2. Check current enemy champions (exact name, prefix, nickname)
  for (const matcher of enemyMatchers) {
    if (matcher.word.length === 1) {
      if (words.some(t => t === matcher.word || t.startsWith(matcher.word))) {
        return { laneIndex: matcher.laneIndex, matched: matcher.word };
      }
    } else if (compact.includes(matcher.word)) {
      return { laneIndex: matcher.laneIndex, matched: matcher.word };
    }
  }

  // 3. Phonetic Hangul Jamo fuzzy match against the 5 current enemies (e.g. "윤아라"->"유나라", "우리"->"오리")
  return fuzzyMatchEnemyChampion(words, enemyMatchers);
}

function findAllLanesInSegment(segment, enemyMatchers) {
  const tokens = normalizeText(segment).split(" ").filter(Boolean);
  const found = [];
  const seenLanes = new Set();

  const flatLaneAliases = [];
  for (const entry of LANE_ALIASES) {
    for (const w of entry.words) {
      flatLaneAliases.push({ laneIndex: entry.laneIndex, word: w });
    }
  }
  flatLaneAliases.sort((a, b) => b.word.length - a.word.length);

  const pushUnique = (laneIndex, matched) => {
    if (seenLanes.has(laneIndex)) return;
    seenLanes.add(laneIndex);
    found.push({ laneIndex, matched });
  };

  // Scan token-by-token so "미드 탑 노플" or "오리 노틸 노플" finds BOTH targets in order
  for (let i = 0; i < tokens.length; i++) {
    const rawToken = tokens[i];
    // Strip Korean conjunction particles like "미드랑", "탑하고", "미드도", "탑은", "미드는", "오리가"
    const token = rawToken.replace(/(이랑|랑|하고|이랑은|도|은|는|이|가|만)$/, "") || rawToken;
    if (!token) continue;

    // Skip pure spell tokens so they don't falsely match a lane/champion
    if (findSpellsInSegment(token).length > 0 && !flatLaneAliases.some(a => a.word === token)) {
      continue;
    }

    // 1) Explicit lane alias match on token
    let matchedToken = false;
    for (const { laneIndex, word } of flatLaneAliases) {
      if (/^[a-z]+$/.test(word)) {
        if (token === word) {
          pushUnique(laneIndex, rawToken);
          matchedToken = true;
          break;
        }
      } else if (word.length === 1) {
        if (token === word) {
          pushUnique(laneIndex, rawToken);
          matchedToken = true;
          break;
        }
      } else if (token === word || token.startsWith(word)) {
        pushUnique(laneIndex, rawToken);
        matchedToken = true;
        break;
      }
    }
    if (matchedToken) continue;

    // 2) Exact enemy champion match on 2-token span (e.g. "리 신") or 1-token
    const pairToken = i + 1 < tokens.length ? `${token}${tokens[i + 1]}` : "";
    for (const matcher of enemyMatchers) {
      if (pairToken && matcher.word.length >= 2 && pairToken === matcher.word) {
        pushUnique(matcher.laneIndex, `${rawToken} ${tokens[i + 1]}`);
        matchedToken = true;
        i += 1;
        break;
      }
      if (matcher.word.length === 1) {
        if (token === matcher.word) {
          pushUnique(matcher.laneIndex, rawToken);
          matchedToken = true;
          break;
        }
      } else if (token === matcher.word || token.includes(matcher.word)) {
        pushUnique(matcher.laneIndex, rawToken);
        matchedToken = true;
        break;
      }
    }
    if (matchedToken) continue;

    // 3) Phonetic Jamo fuzzy match on single token
    const fuzzy = fuzzyMatchEnemyChampion([token], enemyMatchers);
    if (fuzzy) {
      pushUnique(fuzzy.laneIndex, rawToken);
    }
  }

  // Fallback for spaceless utterances like "미드노플" or "오리노플"
  if (found.length === 0) {
    const single = findLaneInSegment(segment, enemyMatchers);
    if (single) pushUnique(single.laneIndex, single.matched);
  }

  return found;
}

function findSpellsInSegment(segment, matchedTargetWords = "") {
  let cleaned = compactText(segment);
  const toRemove = Array.isArray(matchedTargetWords) ? matchedTargetWords : [matchedTargetWords];
  for (const word of toRemove) {
    if (word) {
      cleaned = cleaned.replace(compactText(word), " ");
    }
  }
  // Remove common Korean particles / filler words
  cleaned = cleaned.replace(/(있어|있음|없어|없음|빠짐|빠졌|씀|썼어|사용|노|no)/g, match =>
    match === "노" || match === "no" ? match : " "
  );

  const flatSpellAliases = [];
  for (const entry of SPELL_ALIASES) {
    for (const w of entry.words) {
      flatSpellAliases.push({ id: entry.id, word: w });
    }
  }
  flatSpellAliases.sort((a, b) => b.word.length - a.word.length);

  const found = [];
  let working = cleaned;
  for (const { id, word } of flatSpellAliases) {
    if (found.includes(id)) continue;
    if (working.includes(word)) {
      found.push(id);
      working = working.replace(word, " ");
    }
  }

  return found;
}

const CORRECTION_SPLIT_REGEX = /\s*(?:아니다|아니야|아니고|아니라|말고|아니|잘못)\s+/;

function isComplexConversationalSentence(transcript) {
  const norm = normalizeText(transcript);
  if (!norm) return false;
  // Natural conversation cues that benefit from LLM context resolution
  if (/(방금|아까|근데|그런데|대신|빼고|둘\s*다|다\s*빠|다\s*없|먼저|나중에|였어|했는데|인데|거든|같아)/.test(norm)) {
    return true;
  }
  const tokens = norm.split(" ").filter(Boolean);
  return tokens.length >= 7;
}

function isCancelSegment(segment) {
  const normalized = normalizeText(segment);
  const compact = compactText(segment);
  return CANCEL_WORDS.some(word => normalized.includes(word) || compact.includes(compactText(word)));
}

function splitUtterance(transcript, enemyMatchers = []) {
  // Split by comma, slash, "그리고", newline (keep "랑"/"하고" inside segment so "미드랑 탑 노플" shares spell!)
  const rawParts = String(transcript || "")
    .split(/[,/\n]+|\s+그리고\s+/)
    .map(p => p.trim())
    .filter(Boolean);

  const result = [];
  for (const part of rawParts) {
    const tokens = normalizeText(part).split(" ").filter(Boolean);
    if (tokens.length < 4) {
      result.push(part);
      continue;
    }

    let currentTokens = [];
    for (const token of tokens) {
      const currentJoined = currentTokens.join(" ");
      const currentTargets = currentTokens.length > 0 ? findAllLanesInSegment(currentJoined, enemyMatchers) : [];
      const currentSpells = currentTargets.length > 0
        ? findSpellsInSegment(currentJoined, currentTargets.map(t => t.matched))
        : [];
      const tokenIsNewTarget = findAllLanesInSegment(token, enemyMatchers).length > 0;
      const tokenIsSpell = findSpellsInSegment(token).length > 0;

      if (currentTargets.length > 0 && currentSpells.length > 0 && tokenIsNewTarget && !tokenIsSpell) {
        result.push(currentJoined);
        currentTokens = [token];
      } else {
        currentTokens.push(token);
      }
    }
    if (currentTokens.length > 0) {
      result.push(currentTokens.join(" "));
    }
  }

  return result;
}

function resolveSlotForCommand(laneIndex, spellId, slots) {
  // TopQuestTeleport always lives at JUG row slot 1 (next to JUG's 1 spell)
  if (spellId === "TopQuestTeleport") {
    if (!Array.isArray(slots)) return { rowIndex: 1, slotIndex: 1 };
    const jugRow = slots[1];
    if (Array.isArray(jugRow) && jugRow[1]?.id === "TopQuestTeleport") {
      return { rowIndex: 1, slotIndex: 1 };
    }
    return null;
  }

  if (!Array.isArray(slots) || !Array.isArray(slots[laneIndex])) {
    return { rowIndex: laneIndex, slotIndex: 0 };
  }

  const row = slots[laneIndex];
  const directIndex = row.findIndex(slot => slot?.id === spellId);
  if (directIndex >= 0) {
    return { rowIndex: laneIndex, slotIndex: directIndex };
  }

  // Special case: TOP Teleport might be TopQuestTeleport stored at row 1 slot 1
  if (laneIndex === 0 && spellId === "SummonerTeleport") {
    const jugRow = slots[1];
    if (Array.isArray(jugRow) && jugRow[1]?.id === "TopQuestTeleport") {
      return { rowIndex: 1, slotIndex: 1 };
    }
  }

  return null;
}

function parseSingleSegment(segment, enemyMatchers, slots, fallbackLanes = []) {
  const laneMatches = findAllLanesInSegment(segment, enemyMatchers);
  const spellIds = findSpellsInSegment(segment, laneMatches.map(m => m.matched));
  if (spellIds.length === 0) return { commands: [], targets: laneMatches };

  let targets = laneMatches.length > 0 ? laneMatches : fallbackLanes;
  // "퀘텔" / "퀘스트텔" uniquely identifies TOP (lane 0) even if lane name was omitted
  if (targets.length === 0 && spellIds.includes("TopQuestTeleport")) {
    targets = [{ laneIndex: 0, matched: "퀘텔" }];
  }
  if (targets.length === 0) return { commands: [], targets: [] };

  const action = isCancelSegment(segment) ? "cancel" : "start";
  const commands = [];
  for (const target of targets) {
    for (const spellId of spellIds) {
      const effectiveLane = spellId === "TopQuestTeleport" ? 0 : target.laneIndex;
      const resolved = slots ? resolveSlotForCommand(effectiveLane, spellId, slots) : null;
      commands.push({
        laneIndex: effectiveLane,
        lane: LANE_NAMES[effectiveLane],
        spellId,
        action,
        rowIndex: resolved ? resolved.rowIndex : (spellId === "TopQuestTeleport" ? 1 : effectiveLane),
        slotIndex: resolved ? resolved.slotIndex : (spellId === "TopQuestTeleport" ? 1 : null),
        matchedTarget: target.matched
      });
    }
  }
  return { commands, targets };
}

function parseVoiceCommands(transcript, { lanes = [], slots = null } = {}) {
  const enemyMatchers = buildEnemyChampionMatchers(lanes);

  // Handle self-corrections like "정글 노텔 아니다 정글 노플" or "정글 노텔 말고 노플"
  if (CORRECTION_SPLIT_REGEX.test(String(transcript || ""))) {
    const correctionParts = String(transcript || "")
      .split(CORRECTION_SPLIT_REGEX)
      .map(p => p.trim())
      .filter(Boolean);

    if (correctionParts.length >= 2) {
      // Keep any earlier comma-separated statements BEFORE the retracted clause
      const beforeClause = correctionParts[0];
      const beforeSegments = splitUtterance(beforeClause, enemyMatchers);
      const preservedSegments = beforeSegments.slice(0, -1);
      const retractedSegment = beforeSegments[beforeSegments.length - 1] || "";
      const retractedTargets = findAllLanesInSegment(retractedSegment, enemyMatchers);

      const finalCorrection = correctionParts[correctionParts.length - 1];
      const finalSegments = splitUtterance(finalCorrection, enemyMatchers);

      const commands = [];
      for (const seg of preservedSegments) {
        commands.push(...parseSingleSegment(seg, enemyMatchers, slots).commands);
      }
      for (const seg of finalSegments) {
        // If user said "정글 노텔 말고 노플" (omitting lane after 말고), inherit target from retracted clause
        commands.push(...parseSingleSegment(seg, enemyMatchers, slots, retractedTargets).commands);
      }
      return dedupeCommands(commands);
    }
  }

  const segments = splitUtterance(transcript, enemyMatchers);
  const commands = [];

  for (const segment of segments) {
    commands.push(...parseSingleSegment(segment, enemyMatchers, slots).commands);
  }

  return dedupeCommands(commands);
}

function dedupeCommands(commands) {
  const seen = new Set();
  return commands.filter(cmd => {
    const key = `${cmd.rowIndex}:${cmd.slotIndex}:${cmd.spellId}:${cmd.action}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

module.exports = {
  LANE_NAMES,
  CHAMPION_NICKNAMES,
  isComplexConversationalSentence,
  resolveSlotForCommand,
  parseVoiceCommands
};
