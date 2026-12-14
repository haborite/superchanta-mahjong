'use strict';
// スーパーチャンタ麻雀の和了判定（役・符・点数）。
// 符計算・点数の段階は標準の立直麻雀（じゃんたま準拠）と同じで、役と翻数は
// 部屋ごとの役テーブル（yaku-table.js）に従う。

const { getWinForms } = require('../mahjong/hand-parser');
const {
  tilesMatch, isHonor, isSuit, isTerminal, isTerminalOrHonor,
  isWind, isDragon, isGreen, SUIT_TYPES,
} = require('../mahjong/tiles');
const { countDora, limitInfo, tileKind } = require('../riichi/hand-evaluator');
const { YAKU_BY_KEY, defaultYakuTable } = require('./yaku-table');

const WIND_NAMES = ['東', '南', '西', '北'];
const DRAGON_NAMES = ['白', '發', '中'];
const KAN_TYPES = new Set(['minkan', 'ankan', 'kakan']);
const SUIT_PERMS = [['m', 'p', 's'], ['m', 's', 'p'], ['p', 'm', 's'], ['p', 's', 'm'], ['s', 'm', 'p'], ['s', 'p', 'm']];
const YAKUMAN_LABELS = ['', '役満', 'ダブル役満', 'トリプル役満', '四倍役満', '五倍役満', '六倍役満'];

// 点数計算の方式。standard = 慣用方式（符計算あり）、simple = 簡素化方式（符計算なし）
const SCORING_MODES = ['simple', 'standard'];

// 簡素化方式: 基本点（子ロン＝基本点×4、親ロン＝×6）。1〜3翻は 250・500・1000、
// 4翻以上は 翻数×500（子ロン 翻数×2000）で、16翻（数え役満 8000）で打ち止め
const SIMPLE_LABELS = [
  [16, '数え役満'], [13, '三倍満超え'], [12, '三倍満'], [9, '倍満超え'], [8, '倍満'],
  [7, '跳満超え'], [6, '跳満'], [5, '満貫超え'], [4, '満貫'],
];
function simpleLimitInfo(han) {
  const base = han >= 4 ? Math.min(han, 16) * 500 : [0, 250, 500, 1000][han] || 0;
  const hit = SIMPLE_LABELS.find(([n]) => han >= n);
  return { base, label: hit ? hit[1] : '' };
}

function meldToGroup(m) {
  return {
    kind: m.type === 'chi' ? 'seq' : 'tri',
    tiles: m.tiles,
    open: m.type !== 'ankan',
    kan: KAN_TYPES.has(m.type),
  };
}

function seqStart(g) { return Math.min(...g.tiles.map(t => t.num)); }

function waitTypeForSeq(g, winTile) {
  const a = seqStart(g);
  const w = winTile.num;
  if (w === a + 1) return 'kanchan';
  if ((a === 1 && w === 3) || (a === 7 && w === 7)) return 'penchan';
  return 'ryanmen';
}

function kindCounts(tiles) {
  const m = new Map();
  for (const t of tiles) m.set(tileKind(t), (m.get(tileKind(t)) || 0) + 1);
  return m;
}

// 七対子（同種4枚使いあり）: 14枚がすべて偶数枚ずつ
function isChiitoiQuads(all14) {
  if (all14.length !== 14) return false;
  for (const n of kindCounts(all14).values()) if (n % 2 !== 0) return false;
  return true;
}

function enumerateReadings(hand13, winTile, melds) {
  const all14 = [...hand13, winTile];
  const readings = [];
  const seen = new Set();
  const forms = getWinForms(hand13, winTile, melds.length);
  for (const form of forms) {
    if (form.type === 'chiitoi') continue; // 下で4枚使いを含めて判定する
    if (form.type === 'kokushi') {
      if (seen.has('kokushi')) continue;
      seen.add('kokushi');
      readings.push({ form: 'kokushi' });
      continue;
    }
    const concealed = form.mentsu.map(m => ({ kind: m.type, tiles: m.tiles, open: false, kan: false }));
    const candidates = [];
    if (form.pair.some(t => tilesMatch(t, winTile))) candidates.push({ groupIdx: -1, wait: 'tanki' });
    concealed.forEach((g, i) => {
      if (!g.tiles.some(t => tilesMatch(t, winTile))) return;
      candidates.push({ groupIdx: i, wait: g.kind === 'tri' ? 'shanpon' : waitTypeForSeq(g, winTile) });
    });
    for (const c of candidates) {
      const sig = [
        tileKind(form.pair[0]),
        ...concealed.map((g, i) => `${g.kind}${tileKind(g.tiles[0])}${i === c.groupIdx ? '*' : ''}`).sort(),
        c.wait,
      ].join('|');
      if (seen.has(sig)) continue;
      seen.add(sig);
      readings.push({ form: 'standard', pair: form.pair, concealed, winGroupIdx: c.groupIdx, wait: c.wait });
    }
  }
  if (melds.length === 0 && isChiitoiQuads(all14)) readings.push({ form: 'chiitoi' });
  return readings;
}

// 1〜9 の数の集合から、連続した数の並びの長さを返す（例: {2,3,4,7} → [3, 1]）
function consecutiveRuns(nums) {
  const out = [];
  let len = 0;
  for (let n = 1; n <= 10; n++) {
    if (nums.has(n)) len++;
    else if (len) { out.push(len); len = 0; }
  }
  return out;
}

// 色ごとに、刻子（槓子を含む）の数の連続した並びの長さ
function triRuns(tris) {
  const runs = [];
  for (const suit of SUIT_TYPES) {
    runs.push(...consecutiveRuns(new Set(tris.filter(g => g.tiles[0].type === suit).map(g => g.tiles[0].num))));
  }
  return runs;
}

// 色ごとに、対子（同じ牌4枚は2対子）の数の連続した並びの長さ
function pairRuns(allTiles) {
  const runs = [];
  for (const suit of SUIT_TYPES) {
    const nums = new Set();
    for (let n = 1; n <= 9; n++) {
      if (allTiles.filter(t => t.type === suit && t.num === n).length >= 2) nums.add(n);
    }
    runs.push(...consecutiveRuns(nums));
  }
  return runs;
}

// 面子を使い回さずに、条件を満たすペアを最大何組作れるか数える。
function countSequencePairs(seqs, matches) {
  let count = 0;
  for (let i = 0; i < seqs.length; i++) {
    for (let j = i + 1; j < seqs.length; j++) {
      if (!matches(seqs[i], seqs[j])) continue;
      count = 1;
      if (seqs.length === 4 && matches(...seqs.filter((_, k) => k !== i && k !== j))) return 2;
    }
  }
  return count;
}

// 鏡同和：雀頭を除いた二色の数牌が各6枚で、数字の構成が一致する。
// tiles は12枚（槓子は3枚に数える）
function isKyoudouhou(tiles) {
  const count = suit => {
    const c = Array(10).fill(0);
    for (const t of tiles) if (t.type === suit) c[t.num]++;
    return c;
  };
  const counts = Object.fromEntries(SUIT_TYPES.map(s => [s, count(s)]));
  const total = c => c.reduce((a, b) => a + b, 0);
  for (let i = 0; i < SUIT_TYPES.length; i++) {
    for (let j = i + 1; j < SUIT_TYPES.length; j++) {
      const a = counts[SUIT_TYPES[i]];
      const b = counts[SUIT_TYPES[j]];
      if (total(a) === 6 && a.every((n, k) => n === b[k])) return true;
    }
  }
  return false;
}

function isValueWind(t, ctx) {
  return isWind(t) && (t.num === ctx.seatWind || t.num === ctx.roundWind);
}

// 牌の構成だけで決まる役（一般形・七対子の両方で使う）
function compositionYaku(allTiles, add) {
  const suits = new Set(allTiles.filter(isSuit).map(t => t.type));
  const hasHonor = allTiles.some(isHonor);
  if (allTiles.every(t => !isTerminalOrHonor(t))) add('tanyao');
  if (suits.size === 1 && !hasHonor) add('chinitsu');
  else if (suits.size === 1 && hasHonor) add('honitsu');
  if (!hasHonor && allTiles.every(t => t.num >= 6)) add('daiyuuu');
  if (!hasHonor && allTiles.every(t => t.num <= 4)) add('shouyuuu');
  if (suits.size === 3 && allTiles.some(isWind) && allTiles.some(isDragon)) add('uumensai');
}

function compositionYakuman(allTiles, addY) {
  if (allTiles.every(isHonor)) addY('tsuuiisou');
  if (allTiles.every(isGreen)) addY('ryuuiisou');
  if (allTiles.every(isTerminal)) addY('chinroutou');
}

/**
 * @param table yaku table {key: {closed, open, enabled}}
 * @returns {yakuman: [[key,name,mult]], yaku: [[key,name,han]], fu, allTiles}
 */
function evaluateReading(reading, hand13, winTile, melds, ctx, table) {
  const menzen = melds.every(m => m.type === 'ankan');
  const val = key => {
    const e = table[key];
    if (!e || e.enabled === false) return 0;
    const v = menzen ? e.closed : e.open;
    return Number.isInteger(v) && v > 0 ? v : 0;
  };
  const yaku = [];
  const yakuman = [];
  const add = (key, name) => { const v = val(key); if (v) yaku.push([key, name || YAKU_BY_KEY[key].short || YAKU_BY_KEY[key].name, v]); };
  // 複合しない上位・下位の役（下位から順に並べる）のうち、翻数の高い方（同じなら上位）を数える
  const addBest = keys => {
    let best = null;
    for (const k of keys) if (val(k) && (!best || val(k) >= val(best))) best = k;
    if (best) add(best);
  };
  const addY = (key) => { const v = val(key); if (v) yakuman.push([key, YAKU_BY_KEY[key].name, v]); };

  if (ctx.isTenhou) addY('tenhou');
  if (ctx.isChiihou) addY('chiihou');

  const situational = () => {
    if (ctx.isRiichi) {
      if (ctx.isDoubleRiichi && val('doubleRiichi')) add('doubleRiichi', ctx.isOpenRiichi ? 'ダブル立直（オープン）' : 'ダブル立直');
      else if (ctx.isOpenRiichi) add('openRiichi');
      else add('riichi');
      if (ctx.isIppatsu) add('ippatsu');
    }
    if (ctx.isTsumo && menzen) add('menzenTsumo');
    if (ctx.isHaitei && ctx.isTsumo && !ctx.isRinshan) add('haitei');
    if (ctx.isHoutei && !ctx.isTsumo) add('houtei');
    if (ctx.isRinshan && ctx.isTsumo) add('rinshan');
    if (ctx.isChankan && !ctx.isTsumo) add('chankan');
  };

  if (reading.form === 'kokushi') {
    const uniq = new Set(hand13.map(tileKind));
    if (uniq.size === 13 && val('kokushi13')) addY('kokushi13');
    else addY('kokushi');
    return { yakuman, yaku: [], fu: 0, allTiles: [...hand13, winTile] };
  }

  if (reading.form === 'chiitoi') {
    const allTiles = [...hand13, winTile];
    const maxPairRun = Math.max(0, ...pairRuns(allTiles));
    compositionYakuman(allTiles, addY);
    if (maxPairRun >= 7) addY('shichirentai');
    if (yakuman.length) return { yakuman, yaku: [], fu: 0, allTiles };
    add('chiitoitsu');
    const counts = kindCounts(allTiles);
    let samePairs = 0;
    for (let num = 1; num <= 9; num++) {
      const copies = Math.min(...SUIT_TYPES.map(type => counts.get(tileKind({ type, num })) || 0));
      samePairs += Math.floor(copies / 2);
    }
    // 三色同四：同じ数の牌を三色とも4枚ずつ（三色同対の組が同じ数で2組）
    const doushi = [1, 2, 3, 4, 5, 6, 7, 8, 9].some(num =>
      SUIT_TYPES.every(type => (counts.get(tileKind({ type, num })) || 0) >= 4));
    if (samePairs) add('sanshokuDoutsui');
    if (doushi) add('sanshokuDoushi');
    // 七対子ではどの対子も雀頭にできる。4枚使いでも除くのは2枚だけ。
    const mirror = [...counts.keys()].some(kind => {
      let removed = 0;
      return isKyoudouhou(allTiles.filter(t => tileKind(t) !== kind || removed++ >= 2));
    });
    if (mirror) add('kyoudouhou');
    if (maxPairRun >= 3) add('sanrentai'); // 七対子の形のときだけ（順子として読むときは成立しない）
    situational();
    compositionYaku(allTiles, add);
    if (allTiles.every(isTerminalOrHonor)) add('honroutou');
    return { yakuman, yaku, fu: 25, allTiles };
  }

  const { pair, wait } = reading;
  const concealed = reading.concealed.map((g, i) => ({
    ...g,
    open: i === reading.winGroupIdx && g.kind === 'tri' && !ctx.isTsumo, // ロンで完成した刻子は明刻
  }));
  const groups = [...concealed, ...melds.map(meldToGroup)];
  const allTiles = [...pair, ...groups.flatMap(g => g.tiles)];
  const tris = groups.filter(g => g.kind === 'tri');
  const seqs = groups.filter(g => g.kind === 'seq');
  const concealedTriCount = tris.filter(g => !g.open).length;
  const kanCount = groups.filter(g => g.kan).length;
  const dragonTris = tris.filter(g => isDragon(g.tiles[0])).length;
  const windTris = tris.filter(g => isWind(g.tiles[0])).length;
  const kouRuns = triRuns(tris);
  const maxKouRun = Math.max(0, ...kouRuns);
  // 色＋順子の最小の数 → 組数（チーした順子も含む）
  const seqKeys = new Map();
  for (const g of seqs) {
    const k = `${g.tiles[0].type}${seqStart(g)}`;
    seqKeys.set(k, (seqKeys.get(k) || 0) + 1);
  }
  const hasSeq = (suit, n) => seqKeys.has(`${suit}${n}`);
  const maxSame = Math.max(0, ...seqKeys.values());

  // 役満
  if (concealedTriCount === 4) {
    if (wait === 'tanki' && val('suuankouTanki')) addY('suuankouTanki');
    else addY('suuankou');
  }
  if (dragonTris === 3) addY('daisangen');
  if (windTris === 4) addY('daisuushii');
  else if (windTris === 3 && isWind(pair[0])) addY('shousuushii');
  if (kanCount === 4) addY('suukantsu');
  if (maxKouRun >= 4) addY('suurenkou');
  if (maxSame >= 4) addY('suujuujun');
  compositionYakuman(allTiles, addY);
  if (melds.length === 0) {
    const suit = allTiles[0].type;
    if (suit !== 'z' && allTiles.every(t => t.type === suit)) {
      const counts = Array(10).fill(0);
      allTiles.forEach(t => { counts[t.num]++; });
      if (counts[1] >= 3 && counts[9] >= 3 && [2, 3, 4, 5, 6, 7, 8].every(n => counts[n] >= 1)) {
        const c13 = Array(10).fill(0);
        hand13.forEach(t => { c13[t.num]++; });
        const junsei = c13[1] === 3 && c13[9] === 3 && [2, 3, 4, 5, 6, 7, 8].every(n => c13[n] === 1);
        if (junsei && val('junseiChuuren')) addY('junseiChuuren');
        else addY('chuuren');
      }
    }
  }
  if (yakuman.length) return { yakuman, yaku: [], fu: 0, allTiles };

  situational();
  const pinfu = menzen && seqs.length === 4 && !isDragon(pair[0]) && !isValueWind(pair[0], ctx) && wait === 'ryanmen';
  if (pinfu) add('pinfu');
  compositionYaku(allTiles, add);

  // 一盃口・二盃口・一色三同順（鳴きありでも成立）
  const peiko = [...seqKeys.values()].reduce((s, v) => s + Math.floor(v / 2), 0);
  const peikoKey = peiko >= 2 ? 'ryanpeikou' : peiko === 1 ? 'iipeikou' : null;
  if (maxSame >= 3) {
    // 一色三同順は一盃口を含むので複合しない。4組同じ（一色四同順を非採用のとき）なら二盃口との高い方
    if (peikoKey === 'ryanpeikou' && val('ryanpeikou') > val('isshokuSanjun')) add('ryanpeikou');
    else add('isshokuSanjun');
  } else if (peikoKey) {
    add(peikoKey);
  }

  for (const g of tris) {
    const t = g.tiles[0];
    if (isDragon(t)) add('yakuhai', `役牌 ${DRAGON_NAMES[t.num - 5]}`);
    if (isWind(t) && t.num === ctx.seatWind) add('yakuhai', `自風 ${WIND_NAMES[t.num - 1]}`);
    if (isWind(t) && t.num === ctx.roundWind) add('yakuhai', `場風 ${WIND_NAMES[t.num - 1]}`);
  }

  if (SUIT_TYPES.some(s => hasSeq(s, 1) && hasSeq(s, 4) && hasSeq(s, 7))) add('ittsu');
  const doujun = countSequencePairs(seqs, (a, b) =>
    a.tiles[0].type !== b.tiles[0].type && seqStart(a) === seqStart(b));
  const threeColorDoujun = [1, 2, 3, 4, 5, 6, 7].some(n => SUIT_TYPES.every(s => hasSeq(s, n)));
  addBest([doujun >= 1 && 'nishokuDoujun', doujun === 2 && 'doubleNishokuDoujun',
    threeColorDoujun && 'sanshoku'].filter(Boolean));
  const laoshaofu = countSequencePairs(seqs, (a, b) =>
    a.tiles[0].type === b.tiles[0].type && Math.abs(seqStart(a) - seqStart(b)) === 6);
  if (laoshaofu) addBest(laoshaofu === 2 ? ['laoshaofu', 'doubleLaoshaofu'] : ['laoshaofu']);
  if (isKyoudouhou(groups.flatMap(g => g.tiles.slice(0, 3)))) add('kyoudouhou');
  // 三色同四（槓子）：同じ数の槓子が三色にある。三槓子・三色同刻と複合する
  if ([1, 2, 3, 4, 5, 6, 7, 8, 9].some(n => SUIT_TYPES.every(s =>
    groups.some(g => g.kan && g.tiles[0].type === s && g.tiles[0].num === n)))) add('sanshokuDoushi');
  // 連順：最小の数が1つずつ（n, n+1, n+2）または2つずつ（n, n+2, n+4）ずれる順子3組
  const RENJUN = [];
  for (const step of [1, 2]) for (let n = 1; n + 2 * step <= 7; n++) RENJUN.push([n, n + step, n + 2 * step]);
  // 一色三歩高：同じ色で連順
  if (SUIT_TYPES.some(s => RENJUN.some(nums => nums.every(n => hasSeq(s, n))))) add('isshokuSanbukou');
  // 三色三歩高・三色通貫：3色に1組ずつ、連順または 1, 4, 7（通貫）
  const threeColors = nums => SUIT_PERMS.some(perm => perm.every((s, k) => hasSeq(s, nums[k])));
  if (RENJUN.some(threeColors)) add('sanshokuSanbukou');
  if (threeColors([1, 4, 7])) add('sanshokuTsuukan');
  // 三色同刻・二色同刻・ダブル二色同刻（2色以上にある同じ数の刻子。互いに複合せず高い方）
  const doukouColorCounts = [];
  for (let n = 1; n <= 9; n++) {
    const c = SUIT_TYPES.filter(s => tris.some(g => g.tiles[0].type === s && g.tiles[0].num === n)).length;
    if (c >= 2) doukouColorCounts.push(c);
  }
  const doukouKeys = [];
  if (doukouColorCounts.length) doukouKeys.push('nishokuDoukou');
  if (doukouColorCounts.length >= 2) doukouKeys.push('souNidoukou');
  if (doukouColorCounts.includes(3)) doukouKeys.push('sanshokuDoukou');
  addBest(doukouKeys);
  // 二連刻・ダブル二連刻・三連刻（四連刻を非採用にしたときも、このうちの高い方）
  const renkouKeys = [];
  if (maxKouRun >= 2) renkouKeys.push('renkou');
  if (kouRuns.reduce((s, len) => s + Math.floor(len / 2), 0) >= 2) renkouKeys.push('sourenkou');
  if (maxKouRun >= 3) renkouKeys.push('sanrenkou');
  addBest(renkouKeys);
  if (tris.length === 4) add('toitoi');
  // 二暗刻・三暗刻、一槓子・二槓子・三槓子はそれぞれ複合せず高い方（四暗刻・四槓子を非採用にしたときも）
  addBest([concealedTriCount >= 2 && 'ryanankou', concealedTriCount >= 3 && 'sanankou'].filter(Boolean));
  addBest([kanCount >= 1 && 'iikantsu', kanCount >= 2 && 'ryankantsu', kanCount >= 3 && 'sankantsu'].filter(Boolean));
  if (dragonTris === 2 && isDragon(pair[0])) add('shousangen');
  if (!ctx.isTsumo && melds.length === 4 && melds.every(m => m.type !== 'ankan')) add('shiiaru');

  const unitsWithPair = [...groups, { tiles: pair }];
  if (allTiles.every(isTerminalOrHonor)) {
    add('honroutou');
  } else if (seqs.length > 0 && unitsWithPair.every(g => g.tiles.some(isTerminalOrHonor))) {
    if (allTiles.some(isHonor)) add('chanta');
    else add('junchan');
  }

  // 符
  let fu;
  if (pinfu && ctx.isTsumo) {
    fu = 20;
  } else {
    fu = 20;
    if (menzen && !ctx.isTsumo) fu += 10;
    if (ctx.isTsumo && !pinfu) fu += 2;
    for (const g of tris) {
      let f = 2;
      if (isTerminalOrHonor(g.tiles[0])) f *= 2;
      if (!g.open) f *= 2;
      if (g.kan) f *= 4;
      fu += f;
    }
    const p = pair[0];
    if (isDragon(p)) fu += 2;
    if (isWind(p) && p.num === ctx.seatWind) fu += 2;
    if (isWind(p) && p.num === ctx.roundWind) fu += 2;
    if (wait === 'kanchan' || wait === 'penchan' || wait === 'tanki') fu += 2;
    fu = Math.ceil(fu / 10) * 10;
    if (fu === 20) fu = 30; // 喰い平和形
  }
  return { yakuman, yaku, fu, allTiles };
}

/**
 * Evaluate a winning hand.
 * @param {object} p hand13 (concealed tiles without the winning tile), winTile, melds,
 *   ctx: { isTsumo, seatWind, roundWind, isRiichi, isOpenRiichi, isDoubleRiichi, isIppatsu,
 *          isHaitei, isHoutei, isRinshan, isChankan, isTenhou, isChiihou,
 *          doraIndicators, uraIndicators }, table: yaku table,
 *   scoring: 'standard'（慣用方式・符計算あり） | 'simple'（簡素化方式・符計算なし）
 * @returns null when the hand has no shape or no yaku, else the best reading.
 */
function evaluateWin({ hand13, winTile, melds = [], ctx, table = defaultYakuTable(), scoring = 'standard' }) {
  const simple = scoring === 'simple';
  const readings = enumerateReadings(hand13, winTile, melds);
  let best = null;
  for (const reading of readings) {
    const r = evaluateReading(reading, hand13, winTile, melds, ctx, table);
    let result;
    if (r.yakuman.length) {
      const mult = r.yakuman.reduce((s, y) => s + y[2], 0);
      result = {
        yaku: r.yakuman.map(([key, name, m]) => ({ key, name, han: 0, yakuman: m })),
        han: 0, fu: 0, yakumanCount: mult,
        basePoints: 8000 * mult,
        label: YAKUMAN_LABELS[mult] || `${mult}倍役満`,
        form: reading.form, wait: reading.wait || null,
      };
    } else {
      if (r.yaku.length === 0) continue;
      const yaku = r.yaku.map(([key, name, han]) => ({ key, name, han }));
      const dora = countDora(r.allTiles, ctx.doraIndicators);
      const aka = r.allTiles.filter(t => t.isRedDora).length;
      const ura = ctx.isRiichi ? countDora(r.allTiles, ctx.uraIndicators) : 0;
      if (dora) yaku.push({ name: 'ドラ', han: dora, isDora: true });
      if (aka) yaku.push({ name: '赤ドラ', han: aka, isDora: true });
      if (ura) yaku.push({ name: '裏ドラ', han: ura, isDora: true });
      const han = yaku.reduce((s, y) => s + y.han, 0);
      const lim = simple ? simpleLimitInfo(han) : limitInfo(han, r.fu);
      result = {
        // 簡素化方式では符は表示しない（同点の読みの比較にだけ使う）
        yaku, han, fu: simple ? null : r.fu, sortFu: r.fu, yakumanCount: 0,
        basePoints: lim.base, label: lim.label,
        form: reading.form, wait: reading.wait || null,
      };
    }
    // 同点なら役満（数え役満より）、次に翻数・符の多い読み
    if (!best || result.basePoints > best.basePoints ||
        (result.basePoints === best.basePoints && result.yakumanCount > best.yakumanCount) ||
        (result.basePoints === best.basePoints && result.yakumanCount === best.yakumanCount && (result.han > best.han ||
          (result.han === best.han && (result.sortFu || 0) > (best.sortFu || 0))))) {
      best = result;
    }
  }
  return best;
}

module.exports = { evaluateWin, isChiitoiQuads, simpleLimitInfo, SCORING_MODES };
