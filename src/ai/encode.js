'use strict';
// Observation and action encoding for reinforcement learning.
// Observations are built only from engine.getView(seat), i.e. what that seat may see.
// Features are small integers (stored as Int16); FEATURE_SCALE converts them to network inputs.

const { legalActions } = require('../game/training');
const { shantenFromCounts, waitKinds } = require('../riichi/shanten');
const { evaluateWin } = require('../game/evaluator');
const { SHANTEN_OPTS } = require('../game/engine');

const N_KINDS = 34;
const TYPE_OFFSET = { m: 0, p: 9, s: 18, z: 27 };
const kindOf = t => TYPE_OFFSET[t.type] + t.num - 1;
const kindFromStr = k => TYPE_OFFSET[k[k.length - 1]] + Number(k.slice(0, -1)) - 1;

// ------------------------------------------------------------------ actions

// 40 discard classes: 34 kinds, then red 3/7 of m, p, s.
function tile40(t) {
  if (t.isRedDora && t.type !== 'z') return 34 + 'mps'.indexOf(t.type) * 2 + (t.num === 7 ? 1 : 0);
  return kindOf(t);
}

const A = {
  DISCARD: 0, // + variant * 40 + tile40; variant = shield + 2*riichi + 2*open (open implies riichi)
  TSUMO: 240, RON: 241, PASS: 242, KYUUSHU: 243,
  ANKAN: 244, // + kind
  KAKAN: 278, // + kind
  CHI: 312, // + pattern * 2 + red
  PON: 318, // + red
  MINKAN: 320,
};
const N_ACTIONS = 321;

function actionIndex(act, tileById, claimTile) {
  switch (act.type) {
    case 'discard': {
      const variant = (act.shield ? 1 : 0) + (act.riichi ? (act.open ? 4 : 2) : 0);
      return A.DISCARD + variant * 40 + tile40(tileById.get(act.tileId));
    }
    case 'tsumo': return A.TSUMO;
    case 'ron': return A.RON;
    case 'pass': return A.PASS;
    case 'kyuushu': return A.KYUUSHU;
    case 'ankan': return A.ANKAN + kindFromStr(act.kind);
    case 'kakan': return A.KAKAN + kindOf(tileById.get(act.tileId));
    case 'pon': return A.PON + (act.tileIds.some(id => tileById.get(id).isRedDora) ? 1 : 0);
    case 'minkan': return A.MINKAN;
    case 'chi': {
      const ts = act.tileIds.map(id => tileById.get(id));
      const lo = Math.min(...ts.map(t => t.num));
      const pattern = lo === claimTile.num - 2 ? 0 : lo === claimTile.num - 1 ? 1 : 2;
      return A.CHI + pattern * 2 + (ts.some(t => t.isRedDora) ? 1 : 0);
    }
    default: throw new Error(`unknown action ${act.type}`);
  }
}

// Legal actions of `seat` as a map from action index to concrete wire action.
// Returns null when the seat has no decision to make (waiting, auto discard, result).
function legalMap(view) {
  const a = view.actions;
  if (!a || a.auto || a.kind === 'result') return null;
  const me = view.players[view.you];
  const tileById = new Map();
  for (const t of me.hand) tileById.set(t.id, t);
  if (me.drawnTile) tileById.set(me.drawnTile.id, me.drawnTile);
  const claimTile = view.claim ? view.claim.tile : null;
  const map = new Map();
  for (const act of legalActions(a)) {
    const i = actionIndex(act, tileById, claimTile);
    if (!map.has(i)) map.set(i, act);
  }
  return map;
}

// ------------------------------------------------------------------ observation

// Per-seat planes (relative seat order, self first).
const SEAT_PLANES = [
  'discard', 'tedashi', 'last1', 'last2', 'last3', 'riichiTile', 'meld', 'shieldUp', 'openHand', 'openWaits',
];
const SELF_PLANES = ['hand1', 'hand2', 'hand3', 'hand4', 'drawn', 'red', 'waits', 'ownShield'];
const GLOBAL_PLANES = ['dora', 'seen1', 'seen2', 'seen3', 'seen4', 'claimTile'];
// Hand-efficiency planes, computed from the own hand and visible tiles only.
// On a 14-tile turn: per discardable kind, shanten after the discard (+1), whether it keeps the best
// shanten, and ukeire (unseen tiles that then lower shanten). On a 13-tile hand: kinds whose draw improves it.
const EFF_PLANES = ['discShanten', 'discBest', 'discUkeire', 'improve'];
// Yaku planes: han of the best reading (dora and red included, ura unknown; 0 = no yaku) when
// discarding a kind leaves tenpai (max over waits), or per wait kind of a 13-tile tenpai hand.
// yakuhai marks honors that are value tiles for this seat.
const YAKU_PLANES = ['discRonHan', 'discTsumoHan', 'waitRonHan', 'waitTsumoHan', 'yakuhai'];
// Safety against each opponent in riichi (relative seats 1..3): tiles passed by others after the
// declaration, and suji derived from the opponent's genbutsu (own discards + passed tiles).
const SAFETY_PLANES = ['passed', 'suji'];
const N_PLANES = SEAT_PLANES.length * 4 + SELF_PLANES.length + GLOBAL_PLANES.length + EFF_PLANES.length
  + YAKU_PLANES.length + SAFETY_PLANES.length * 3;
const PLANE_BASE = {
  eff: SEAT_PLANES.length * 4 + SELF_PLANES.length + GLOBAL_PLANES.length,
};
PLANE_BASE.yaku = PLANE_BASE.eff + EFF_PLANES.length;
PLANE_BASE.safety = PLANE_BASE.yaku + YAKU_PLANES.length;

const SEAT_SCALARS = [
  'score', 'riichi', 'openRiichi', 'doubleRiichi', 'won', 'dealer', 'wind1', 'wind2', 'wind3', 'wind4',
  'shieldDown', 'shieldDownRed', 'shieldUsed', 'redBack', 'handCount', 'melds', 'menzen', 'nDiscards', 'claimFrom',
];
const GLOBAL_SCALARS = [
  'roundIdx', 'honba', 'kyoutaku', 'remaining', 'kanCount', 'rinshanLeft',
  'rw1', 'rw2', 'rw3', 'rw4', 'nWinners', 'roundGain', 'endCheck',
  'stTurn', 'stClaim', 'claimChankan', 'furiten', 'canShield', 'afterCall',
  'sh0', 'sh1', 'sh2', 'sh3', 'sh4', 'sh5', 'sh6',
  'rank', 'gapAbove', 'gapBelow',
  // yaku direction (own hand + own melds)
  'yaochu', 'tanyaoTiles', 'chantaOk', 'tanyaoOk', 'nMan', 'nPin', 'nSou', 'nHonor',
  'meldMan', 'meldPin', 'meldSou', 'pairs', 'triplets', 'yakuhaiPairs', 'yakuhaiMelds',
];
const N_SCALARS = SEAT_SCALARS.length * 4 + GLOBAL_SCALARS.length;
const OBS_DIM = N_PLANES * N_KINDS + N_SCALARS;

// Per-feature divisor applied in the network (features are stored as integers).
const FEATURE_SCALE = new Float32Array(OBS_DIM).fill(1);
(function initScale() {
  for (let i = 0; i < N_PLANES * N_KINDS; i++) FEATURE_SCALE[i] = 4;
  const ukeirePlane = PLANE_BASE.eff + EFF_PLANES.indexOf('discUkeire');
  for (const n of ['discRonHan', 'discTsumoHan', 'waitRonHan', 'waitTsumoHan']) {
    for (let k = 0; k < N_KINDS; k++) FEATURE_SCALE[(PLANE_BASE.yaku + YAKU_PLANES.indexOf(n)) * N_KINDS + k] = 6;
  }
  for (let k = 0; k < N_KINDS; k++) FEATURE_SCALE[ukeirePlane * N_KINDS + k] = 20;
  const base = N_PLANES * N_KINDS;
  const div = { score: 200, shieldUsed: 1, handCount: 14, melds: 4, nDiscards: 24, redBack: 3 };
  for (let s = 0; s < 4; s++) {
    SEAT_SCALARS.forEach((k, j) => { FEATURE_SCALE[base + s * SEAT_SCALARS.length + j] = div[k] || 1; });
  }
  const gdiv = { roundIdx: 8, honba: 4, kyoutaku: 4, remaining: 70, kanCount: 5, rinshanLeft: 5,
    nWinners: 2, roundGain: 80, gapAbove: 200, gapBelow: 200, rank: 3,
    yaochu: 14, tanyaoTiles: 14, nMan: 14, nPin: 14, nSou: 14, nHonor: 14, pairs: 7, triplets: 4,
    yakuhaiPairs: 2, yakuhaiMelds: 2 };
  const gbase = base + SEAT_SCALARS.length * 4;
  GLOBAL_SCALARS.forEach((k, j) => { FEATURE_SCALE[gbase + j] = gdiv[k] || 1; });
})();

const YAOCHU_KINDS = [0, 8, 9, 17, 18, 26, 27, 28, 29, 30, 31, 32, 33];

function encodeObs(view, out = new Int16Array(OBS_DIM)) {
  out.fill(0);
  const me = view.you;
  const rel = q => (q - me + 4) % 4;
  const plane = (p, k) => p * N_KINDS + k;
  const seen = new Int16Array(N_KINDS);
  const seeT = t => { if (t) seen[kindOf(t)]++; };

  view.players.forEach((pl, q) => {
    const r = rel(q);
    const P = n => SEAT_PLANES.indexOf(n) + r * SEAT_PLANES.length;
    const ds = pl.discards;
    ds.forEach((d, i) => {
      const k = kindOf(d.tile);
      out[plane(P('discard'), k)]++;
      if (!d.tsumogiri) out[plane(P('tedashi'), k)]++;
      if (d.riichi) out[plane(P('riichiTile'), k)] = 4;
      if (i === ds.length - 1) out[plane(P('last1'), k)] = 4;
      if (i === ds.length - 2) out[plane(P('last2'), k)] = 4;
      if (i === ds.length - 3) out[plane(P('last3'), k)] = 4;
      if (!d.called) seeT(d.tile); // called tiles are counted in the caller's meld
    });
    for (const m of pl.melds) for (const t of m.tiles) { out[plane(P('meld'), kindOf(t))]++; seeT(t); }
    for (const s of pl.shields) {
      if (!s.tile) continue;
      if (!s.faceDown) out[plane(P('shieldUp'), kindOf(s.tile))]++;
      if (s.riichi) out[plane(P('riichiTile'), kindOf(s.tile))] = 4;
      seeT(s.tile);
    }
    if (q !== me && pl.hand) {
      for (const t of pl.hand) { out[plane(P('openHand'), kindOf(t))]++; seeT(t); }
      if (pl.drawnTile) { out[plane(P('openHand'), kindOf(pl.drawnTile))]++; seeT(pl.drawnTile); }
      for (const w of pl.waits || []) out[plane(P('openWaits'), kindOf(w))] = 4;
    }
    if (pl.won && pl.won.winTile && q !== me && !pl.hand) seeT(pl.won.winTile);
  });

  const self = view.players[me];
  const SP = n => SEAT_PLANES.length * 4 + SELF_PLANES.indexOf(n);
  const handCounts = new Int16Array(N_KINDS);
  const hand = self.hand ? [...self.hand] : [];
  if (self.drawnTile) hand.push(self.drawnTile);
  for (const t of hand) { handCounts[kindOf(t)]++; seeT(t); if (t.isRedDora) out[plane(SP('red'), kindOf(t))] = 4; }
  for (let k = 0; k < N_KINDS; k++) {
    for (let c = 1; c <= 4; c++) if (handCounts[k] >= c) out[plane(SP(`hand${c}`), k)] = 4;
  }
  if (self.drawnTile) out[plane(SP('drawn'), kindOf(self.drawnTile))] = 4;
  for (const w of self.waits || []) out[plane(SP('waits'), kindOf(w))] = 4;
  for (const s of self.shields) if (s.tile) out[plane(SP('ownShield'), kindOf(s.tile))] = 4;

  const GP = n => SEAT_PLANES.length * 4 + SELF_PLANES.length + GLOBAL_PLANES.indexOf(n);
  const w = view.wall || { remaining: 0, dora: [], kanCount: 0, rinshanLeft: 0 };
  for (const ind of w.dora) { out[plane(GP('dora'), doraKind(ind))]++; seeT(ind); }
  for (let k = 0; k < N_KINDS; k++) {
    for (let c = 1; c <= 4; c++) if (seen[k] >= c) out[plane(GP(`seen${c}`), k)] = 4;
  }
  if (view.claim) out[plane(GP('claimTile'), kindOf(view.claim.tile))] = 4;

  const EP = n => PLANE_BASE.eff + EFF_PLANES.indexOf(n);
  const YP = n => PLANE_BASE.yaku + YAKU_PLANES.indexOf(n);
  const isYakuhai = k => k >= 31 || k === 27 + self.seatWind - 1 || k === 27 + view.roundWind - 1;
  for (let k = 27; k < 34; k++) if (isYakuhai(k)) out[plane(YP('yakuhai'), k)] = 4;
  // Han of a 13-tile tenpai hand for every wait (ura unknown -> not counted).
  const winCtx = isTsumo => ({
    isTsumo, seatWind: self.seatWind, roundWind: view.roundWind,
    isRiichi: !!self.riichi, isOpenRiichi: !!self.openRiichi, isDoubleRiichi: !!self.doubleRiichi,
    doraIndicators: w.dora, uraIndicators: [],
  });
  const ctxRon = winCtx(false), ctxTsumo = winCtx(true);
  const hanOf = r => (r ? (r.yakumanCount ? 13 * r.yakumanCount : Math.min(r.han, 13)) : 0);
  const waitHans = hand13 => waitKinds(hand13, self.melds.length, SHANTEN_OPTS).map(wt => {
    const winTile = { id: -1, type: wt.type, num: wt.num, isRedDora: false };
    const args = { hand13, winTile, melds: self.melds, table: view.yakuTable, scoring: view.scoring };
    return [kindOf(wt), hanOf(evaluateWin({ ...args, ctx: ctxRon })), hanOf(evaluateWin({ ...args, ctx: ctxTsumo }))];
  });
  const nm = self.melds.length;
  const unseen = k => Math.max(0, 4 - seen[k]);
  // Only these kinds can lower the shanten (chiitoi counts pairs only, as SHANTEN_OPTS.chiitoiQuads):
  // a held kind or a suit neighbour within 2 of one, and the terminals/honors for kokushi.
  const candidates = c => {
    const cand = new Uint8Array(N_KINDS);
    for (let k = 0; k < N_KINDS; k++) {
      if (!c[k]) continue;
      cand[k] = 1;
      if (k < 27) {
        const lo = k - (k % 9), hi = lo + 8;
        for (let d = -2; d <= 2; d++) if (k + d >= lo && k + d <= hi) cand[k + d] = 1;
      }
    }
    if (nm === 0) for (const k of YAOCHU_KINDS) cand[k] = 1;
    return cand;
  };
  const ukeire = (c, sh) => {
    let u = 0;
    const cand = candidates(c);
    for (let k = 0; k < N_KINDS; k++) {
      if (!cand[k] || c[k] >= 4 || !unseen(k)) continue;
      c[k]++;
      if (shantenFromCounts(c, nm, SHANTEN_OPTS) < sh) u += unseen(k);
      c[k]--;
    }
    return u;
  };
  const c = Array.from(handCounts);
  if (hand.length % 3 === 2) {
    const res = [];
    for (let k = 0; k < N_KINDS; k++) {
      if (!c[k]) continue;
      c[k]--;
      const sh = shantenFromCounts(c, nm, SHANTEN_OPTS);
      res.push([k, sh, ukeire(c, sh)]);
      c[k]++;
    }
    const best = Math.min(...res.map(r => r[1]));
    for (const [k, sh, u] of res) {
      out[plane(EP('discShanten'), k)] = sh + 1;
      if (sh === best) out[plane(EP('discBest'), k)] = 4;
      out[plane(EP('discUkeire'), k)] = u;
      if (sh === 0) {
        // discard a non-red copy when possible
        const copies = hand.filter(t => kindOf(t) === k);
        const drop = copies.find(t => !t.isRedDora) || copies[0];
        let ron = 0, tsumo = 0;
        for (const [, r, t] of waitHans(hand.filter(t => t !== drop))) { ron = Math.max(ron, r); tsumo = Math.max(tsumo, t); }
        out[plane(YP('discRonHan'), k)] = ron;
        out[plane(YP('discTsumoHan'), k)] = tsumo;
      }
    }
  } else if (hand.length % 3 === 1 && !self.won) {
    const sh = shantenFromCounts(c, nm, SHANTEN_OPTS);
    const cand = candidates(c);
    for (let k = 0; k < N_KINDS; k++) {
      if (!cand[k] || c[k] >= 4) continue;
      c[k]++;
      if (shantenFromCounts(c, nm, SHANTEN_OPTS) < sh) out[plane(EP('improve'), k)] = 4;
      c[k]--;
    }
    if (sh === 0) {
      for (const [k, r, t] of waitHans(hand)) {
        out[plane(YP('waitRonHan'), k)] = r;
        out[plane(YP('waitTsumoHan'), k)] = t;
      }
    }
  }

  // ---- safety against riichi players
  const SFP = (n, r) => PLANE_BASE.safety + (r - 1) * SAFETY_PLANES.length + SAFETY_PLANES.indexOf(n);
  for (let r = 1; r < 4; r++) {
    const q = (me + r) % 4;
    const pq = view.players[q];
    if (!pq.riichi || pq.won) continue;
    const decl = pq.discards.find(d => d.riichi) || pq.shields.find(x => x.riichi);
    const riichiSeq = decl && Number.isInteger(decl.seq) ? decl.seq : Infinity;
    const safe = new Set();
    for (const d of pq.discards) safe.add(kindOf(d.tile));
    for (const x of pq.shields) if (x.tile && !x.faceDown) safe.add(kindOf(x.tile));
    view.players.forEach((po, o) => {
      if (o === q) return;
      for (const d of po.discards) {
        if (Number.isInteger(d.seq) && d.seq > riichiSeq) {
          out[plane(SFP('passed', r), kindOf(d.tile))] = 4;
          safe.add(kindOf(d.tile));
        }
      }
    });
    for (let suit = 0; suit < 3; suit++) {
      for (let n = 1; n <= 9; n++) {
        const sides = [];
        if (n >= 4) sides.push(safe.has(suit * 9 + n - 4));
        if (n <= 6) sides.push(safe.has(suit * 9 + n + 2));
        const hit = sides.filter(Boolean).length;
        const k = suit * 9 + n - 1;
        if (hit === sides.length) out[plane(SFP('suji', r), k)] = 4;
        else if (hit) out[plane(SFP('suji', r), k)] = 2;
      }
    }
  }

  // scalars
  let o = N_PLANES * N_KINDS;
  const scores = view.scores;
  for (let r = 0; r < 4; r++) {
    const q = (me + r) % 4;
    const pl = view.players[q];
    const down = pl.shields.filter(s => s.faceDown);
    const v = {
      score: Math.round(scores[q] / 100),
      riichi: pl.riichi ? 1 : 0, openRiichi: pl.openRiichi ? 1 : 0, doubleRiichi: pl.doubleRiichi ? 1 : 0,
      won: pl.won ? 1 : 0, dealer: view.dealer === q ? 1 : 0,
      [`wind${pl.seatWind}`]: 1,
      shieldDown: down.length, shieldDownRed: down.filter(s => s.redBack).length,
      shieldUsed: pl.shields.length, redBack: pl.redBackCount + (pl.drawnRedBack ? 1 : 0),
      handCount: pl.handCount, melds: pl.melds.length,
      menzen: pl.melds.every(m => m.type === 'ankan') ? 1 : 0,
      nDiscards: pl.discards.length,
      claimFrom: view.claim && view.claim.from === q ? 1 : 0,
    };
    for (const k of SEAT_SCALARS) out[o++] = v[k] || 0;
  }
  const myScore = scores[me];
  const above = scores.filter((s, q) => q !== me && s > myScore);
  const below = scores.filter((s, q) => q !== me && s <= myScore);
  const sh = self.shanten;
  const g = {
    roundIdx: view.roundIdx, honba: view.honba, kyoutaku: view.kyoutaku,
    remaining: w.remaining, kanCount: w.kanCount, rinshanLeft: w.rinshanLeft,
    [`rw${view.roundWind}`]: 1,
    nWinners: view.roundWinners.length, roundGain: Math.round(view.roundGain / 100),
    endCheck: view.endCheckActive ? 1 : 0,
    stTurn: view.state === 'turn' ? 1 : 0, stClaim: view.state === 'claim' ? 1 : 0,
    claimChankan: view.claim && view.claim.kind === 'chankan' ? 1 : 0,
    furiten: self.furiten ? 1 : 0,
    canShield: view.actions && view.actions.shield ? 1 : 0,
    afterCall: view.state === 'turn' && hand.length % 3 === 2 && !self.drawnTile ? 1 : 0,
    rank: above.length,
    gapAbove: above.length ? Math.round((Math.min(...above) - myScore) / 100) : 0,
    gapBelow: below.length ? Math.round((myScore - Math.max(...below)) / 100) : 0,
  };
  if (Number.isInteger(sh) && sh >= -1) g[`sh${Math.min(6, Math.max(0, sh))}`] = 1;
  {
    const isYao = t => t.type === 'z' || t.num === 1 || t.num === 9;
    const meldTiles = self.melds.flatMap(m => m.tiles);
    const all = [...hand, ...meldTiles];
    g.yaochu = all.filter(isYao).length;
    g.tanyaoTiles = all.filter(t => !isYao(t)).length;
    g.chantaOk = self.melds.every(m => m.tiles.some(isYao)) ? 1 : 0;
    g.tanyaoOk = self.melds.every(m => !m.tiles.some(isYao)) ? 1 : 0;
    g.nMan = all.filter(t => t.type === 'm').length;
    g.nPin = all.filter(t => t.type === 'p').length;
    g.nSou = all.filter(t => t.type === 's').length;
    g.nHonor = all.filter(t => t.type === 'z').length;
    g.meldMan = meldTiles.some(t => t.type === 'm') ? 1 : 0;
    g.meldPin = meldTiles.some(t => t.type === 'p') ? 1 : 0;
    g.meldSou = meldTiles.some(t => t.type === 's') ? 1 : 0;
    let pairs = 0, trip = 0, yp = 0;
    for (let k = 0; k < N_KINDS; k++) {
      if (handCounts[k] >= 2) pairs++;
      if (handCounts[k] >= 3) trip++;
      if (k >= 27 && handCounts[k] >= 2 && (k >= 31 || k === 27 + self.seatWind - 1 || k === 27 + view.roundWind - 1)) yp++;
    }
    g.pairs = pairs; g.triplets = trip; g.yakuhaiPairs = yp;
    g.yakuhaiMelds = self.melds.filter(m => m.type !== 'chi' && m.tiles[0].type === 'z' &&
      (m.tiles[0].num >= 5 || m.tiles[0].num === self.seatWind || m.tiles[0].num === view.roundWind)).length;
  }
  for (const k of GLOBAL_SCALARS) out[o++] = g[k] || 0;
  return out;
}

function doraKind(ind) {
  if (ind.type === 'z') {
    const n = ind.num <= 4 ? (ind.num % 4) + 1 : ((ind.num - 4) % 3) + 5;
    return 27 + n - 1;
  }
  return TYPE_OFFSET[ind.type] + (ind.num % 9);
}

module.exports = {
  N_ACTIONS, OBS_DIM, N_PLANES, N_KINDS, N_SCALARS, FEATURE_SCALE, A,
  encodeObs, legalMap, actionIndex, tile40,
};

if (require.main === module) {
  process.stdout.write(JSON.stringify({
    N_ACTIONS, OBS_DIM, N_PLANES, N_KINDS, N_SCALARS, FEATURE_SCALE: [...FEATURE_SCALE], A,
  }));
}
