'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const { evaluateWin, simpleLimitInfo } = require('../src/game/evaluator');
const { defaultYakuTable, sanitizeYakuTable } = require('../src/game/yaku-table');
const { SuperChantaEngine, createSuperChantaTiles, roundLabel } = require('../src/game/engine');
const { decide } = require('../src/game/npc');
const { sanitizeSuperChantaSettings } = require('../src/game/room');
const { shanten, waitKinds } = require('../src/riichi/shanten');
const { createSeededRandom } = require('../src/util/seeded-random');

let nextId = 20000;
// "123m456p" style
function P(s) {
  const out = [];
  let nums = [];
  for (const ch of s) {
    if (/[0-9]/.test(ch)) { nums.push(ch); continue; }
    for (const n of nums) out.push({ id: nextId++, type: ch, num: Number(n), isRedDora: false });
    nums = [];
  }
  return out;
}
const M = (type, s) => {
  const tiles = P(s);
  return { type, tiles, calledTileId: type === 'ankan' ? undefined : tiles[0].id };
};

function ev(hand, win, ctx = {}, melds = [], table) {
  return evaluateWin({
    hand13: P(hand),
    winTile: P(win)[0],
    melds,
    ctx: { seatWind: 2, roundWind: 1, doraIndicators: [], uraIndicators: [], ...ctx },
    table,
  });
}
const hanOf = (r, name) => {
  const y = r.yaku.find(x => x.name === name);
  return y ? (y.yakuman ? `Y${y.yakuman}` : y.han) : undefined;
};

test('yaku: chanta / junchan / ittsu / sanshoku use the new han (門前・食い下がり)', () => {
  let r = ev('123m789p123s99p11z', '1z');
  assert.equal(hanOf(r, '混全帯么九'), 4);
  r = ev('789p123s99p11z', '1z', {}, [M('chi', '123m')]);
  assert.equal(hanOf(r, '混全帯么九'), 3);
  r = ev('123m789p123s99p11s', '1s', {}, []);
  assert.equal(hanOf(r, '純全帯么九'), 6);
  r = ev('789p123s99p11s', '1s', {}, [M('chi', '123m')]);
  assert.equal(hanOf(r, '純全帯么九'), 5);
  r = ev('123456789m11p23s', '1s');
  assert.equal(hanOf(r, '一気通貫'), 4);
  r = ev('456789m11p23s', '1s', {}, [M('chi', '123m')]);
  assert.equal(hanOf(r, '一気通貫'), 3);
  r = ev('234m234p234s55z67p', '8p');
  assert.equal(hanOf(r, '三色同順'), 3);
  r = ev('234p234s55z67p', '8p', {}, [M('chi', '234m')]);
  assert.equal(hanOf(r, '三色同順'), 2);
});

test('yaku: 一盃口・二盃口 are allowed with calls', () => {
  let r = ev('234m234m567p88s45s', '6s');
  assert.equal(hanOf(r, '一盃口'), 2);
  r = ev('234m567p88s45s', '6s', {}, [M('chi', '234m')]);
  assert.equal(hanOf(r, '一盃口'), 1);
  r = ev('223344m556677p8s', '8s');
  assert.equal(hanOf(r, '二盃口'), 6);
  r = ev('223344m567p8s', '8s', {}, [M('chi', '567p')]);
  assert.equal(hanOf(r, '二盃口'), 5);
});

test('yaku: 三色同刻 6, 混老頭 6, 七対子 2 with four of a kind', () => {
  let r = ev('333m333p333s567s1z', '1z');
  assert.equal(hanOf(r, '三色同刻'), 6);
  r = ev('111m999p99s11z', '9s', {}, [M('pon', '777z')]);
  assert.equal(hanOf(r, '混老頭'), 6);
  r = ev('1111m3377p5599s7z', '7z');
  assert.equal(r.form, 'chiitoi');
  assert.equal(hanOf(r, '七対子'), 2);
  assert.equal(r.fu, 25);
  assert.equal(shanten(P('1111m3377p5599s7z'), 0, { chiitoiQuads: true }), 0);
  assert.equal(shanten(P('1111m3377p5599s7z'), 0), 2); // 通常ルールでは4枚使い不可
  assert.deepEqual(waitKinds(P('1111m3377p5599s7z'), 0, { chiitoiQuads: true }).map(t => `${t.num}${t.type}`), ['7z']);
});

// 二色同刻・ダブル二色同刻は初期設定では採用しない
const DOUKOU = sanitizeYakuTable({ nishokuDoukou: { enabled: true }, souNidoukou: { enabled: true } });

test('yaku: 二色同刻・ダブル二色同刻 are off by default', () => {
  assert.equal(hanOf(ev('333m333p567s789s1z', '1z', { isRiichi: true }), '二色同刻'), undefined);
  assert.equal(hanOf(ev('333m333p777m5z', '5z', {}, [M('pon', '777p')]), 'ダブル二色同刻'), undefined);
});

test('yaku: 二色同刻 1, not combined with 三色同刻', () => {
  let r = ev('333m333p567s789s1z', '1z', {}, [], DOUKOU);
  assert.equal(hanOf(r, '二色同刻'), 1);
  r = ev('567s789s1z', '1z', {}, [M('pon', '555m'), M('pon', '555p')], DOUKOU);
  assert.equal(hanOf(r, '二色同刻'), 1);
  r = ev('333m333p333s567s1z', '1z', {}, [], DOUKOU);
  assert.equal(hanOf(r, '三色同刻'), 6);
  assert.equal(hanOf(r, '二色同刻'), undefined);
  r = ev('333m333p333s567s1z', '1z', {}, [], { ...DOUKOU, sanshokuDoukou: { closed: 0, open: 0 } });
  assert.equal(hanOf(r, '二色同刻'), 1);
});

test('yaku: ダブル二色同刻 2 (二色同刻の形が2つ、食い下がりなし、二色同刻とは複合しない)', () => {
  let r = ev('333m333p777m5z', '5z', {}, [M('pon', '777p')], DOUKOU);
  assert.equal(hanOf(r, 'ダブル二色同刻'), 2);
  assert.equal(hanOf(r, '二色同刻'), undefined);
  r = ev('333m777m5z', '5z', {}, [M('pon', '333s'), M('pon', '777p')], DOUKOU);
  assert.equal(hanOf(r, 'ダブル二色同刻'), 2);
  // 同じ数の刻子が2色ずつでなければ二色同刻のみ
  r = ev('333m333p777m5z', '5z', {}, [M('pon', '888p')], DOUKOU);
  assert.equal(hanOf(r, 'ダブル二色同刻'), undefined);
  assert.equal(hanOf(r, '二色同刻'), 1);
  // 無効にすると二色同刻
  r = ev('333m333p777m5z', '5z', {}, [M('pon', '777p')], { ...DOUKOU, souNidoukou: { closed: 4, open: 4, enabled: false } });
  assert.equal(hanOf(r, '二色同刻'), 1);
});

test('yaku: added yaku (十二落抬・五門斉・一色三同順・三連刻・大于五・小于五)', () => {
  let r = ev('6z', '6z', {}, [M('chi', '123m'), M('pon', '999p'), M('minkan', '1111s'), M('pon', '111z')]);
  assert.equal(hanOf(r, '十二落抬'), 1);
  assert.equal(hanOf(r, '五門斉'), 1);
  const draw = ev('6z', '6z', { isTsumo: true }, [M('chi', '123m'), M('pon', '999p'), M('minkan', '1111s'), M('pon', '111z')]);
  assert.equal(hanOf(draw, '十二落抬'), undefined);
  assert.equal(hanOf(r, '一槓子'), 1);
  r = ev('123m456p789s11z55z', '5z');
  assert.equal(hanOf(r, '五門斉'), 2);
  // 門前の同じ順子3組は、三連刻＋三暗刻（6+2翻）とも読めるので高い方になる
  r = ev('123m123m123m78p55s', '9p');
  assert.equal(hanOf(r, '三連刻'), 6);
  assert.equal(hanOf(r, '三暗刻'), 2);
  const noKou = { ...defaultYakuTable(), sanrenkou: { closed: 0, open: 0 }, sanankou: { closed: 0, open: 0 }, ryanankou: { closed: 0, open: 0 } };
  r = ev('123m123m123m78p55s', '9p', {}, [], noKou);
  assert.equal(hanOf(r, '一色三同順'), 6);
  assert.equal(hanOf(r, '一盃口'), undefined); // 一色三同順は一盃口と複合しない
  r = ev('123m123m78p55s', '9p', {}, [M('chi', '123m')]);
  assert.equal(hanOf(r, '一色三同順'), 5);
  r = ev('222m333m444m78p55s', '9p');
  assert.equal(hanOf(r, '三連刻'), 6);
  r = ev('222m333m78p55s', '9p', {}, [M('pon', '444m')]);
  assert.equal(hanOf(r, '三連刻'), 6); // 食い下がりなし
  assert.equal(hanOf(r, '二連刻'), undefined); // 三連刻と二連刻は複合しない
  const rangeTable = defaultYakuTable();
  rangeTable.daiyuuu.enabled = true;
  rangeTable.shouyuuu.enabled = true;
  r = ev('678m789p666s78s88s', '9s', {}, [], rangeTable);
  assert.equal(hanOf(r, '大于五'), 2);
  r = ev('123m22m234p444s12s', '3s', {}, [], rangeTable);
  assert.equal(hanOf(r, '小于五'), 2);
  r = ev('22m234p444s12s', '3s', {}, [M('chi', '123m')], rangeTable);
  assert.equal(hanOf(r, '小于五'), 1);
});

test('yaku: 二連刻1・ダブル二連刻2・三連刻6・四連刻 役満 (同じ色の連続した刻子)', () => {
  const table = defaultYakuTable();
  table.renkou.enabled = true;
  table.sourenkou.enabled = true;
  let r = ev('222m333m567p78s55z', '9s', {}, [], table);
  assert.equal(hanOf(r, '二連刻'), 1);
  r = ev('222m567p78s55z', '9s', {}, [M('pon', '333m')], table);
  assert.equal(hanOf(r, '二連刻'), 1); // 鳴いても同じ
  // 色が違えば二連刻ではない
  r = ev('222m333p567p78s55z', '9s', { isRiichi: true }, [], table);
  assert.equal(hanOf(r, '二連刻'), undefined);
  // ダブル二連刻: 2組（色は同じでも違ってもよい）。二連刻とは複合しない
  r = ev('222m333m666p5z', '5z', {}, [M('pon', '777p')], table); // 門前だと四暗刻になるので1組は鳴く
  assert.equal(hanOf(r, 'ダブル二連刻'), 2);
  assert.equal(hanOf(r, '二連刻'), undefined);
  r = ev('222m333m666m88m55z', '8m', {}, [], table);
  assert.equal(hanOf(r, 'ダブル二連刻'), undefined); // 666m と 888m は連続しない
  r = ev('222m333m777m5z', '5z', {}, [M('pon', '888m')], table);
  assert.equal(hanOf(r, 'ダブル二連刻'), 2);
  // 四連刻は役満
  r = ev('222m333m444m5z', '5z', {}, [M('pon', '555m')], table);
  assert.equal(hanOf(r, '四連刻'), 'Y1');
  r = ev('5z', '5z', {}, [M('pon', '222p'), M('pon', '333p'), M('pon', '444p'), M('pon', '555p')], table);
  assert.equal(hanOf(r, '四連刻'), 'Y1');
  // 四連刻を非採用にすると、ダブル二連刻・三連刻の高い方
  r = ev('222m333m444m5z', '5z', {}, [M('pon', '555m')], { ...table, suurenkou: { closed: 1, open: 1, enabled: false } });
  assert.equal(r.yakumanCount, 0);
  assert.equal(hanOf(r, '三連刻'), 6);
  assert.equal(hanOf(r, 'ダブル二連刻'), undefined);
});

test('yaku: 連三対2・連七対 役満 (七対子の形だけ)', () => {
  let r = ev('223344m5577p11z9s', '9s');
  assert.equal(r.form, 'chiitoi');
  assert.equal(hanOf(r, '連三対'), 2);
  assert.equal(hanOf(r, '七対子'), 2);
  // 順子として読むとき（一盃口など）は成立しない
  r = ev('223344m567p11z78s', '9s');
  assert.equal(hanOf(r, '連三対'), undefined);
  // 色が違えば不成立
  r = ev('2233m44p5577p11z9s', '9s');
  assert.equal(hanOf(r, '連三対'), undefined);
  r = ev('2233445566778p', '8p');
  assert.equal(hanOf(r, '連七対'), 'Y1');
  r = ev('2233445566778p', '8p', {}, [], { ...defaultYakuTable(), shichirentai: { closed: 1, open: null, enabled: false } });
  assert.equal(r.yakumanCount, 0);
});

test('yaku: kantsu (一槓子1・二槓子2・三槓子6・四槓子 役満)', () => {
  let r = ev('234m567p345s5s', '5s', {}, [M('minkan', '2222p')]);
  assert.equal(hanOf(r, '一槓子'), 1);
  r = ev('234m567p345s5s', '5s', {}, [M('ankan', '2222p')]);
  assert.equal(hanOf(r, '一槓子'), 1);
  r = ev('234m567p5s', '5s', {}, [M('minkan', '1111z'), M('ankan', '2222p')]);
  assert.equal(hanOf(r, '二槓子'), 2);
  assert.equal(hanOf(r, '一槓子'), undefined); // 複合しない
  r = ev('234m5s', '5s', {}, [M('minkan', '1111z'), M('ankan', '2222p'), M('kakan', '9999s')]);
  assert.equal(r.yakumanCount, 0);
  assert.equal(hanOf(r, '三槓子'), 6);
  assert.equal(hanOf(r, '二槓子'), undefined); // 複合しない
  r = ev('5s', '5s', {}, [M('minkan', '1111z'), M('ankan', '2222p'), M('kakan', '9999s'), M('minkan', '3333m')]);
  assert.equal(r.yakumanCount, 1);
  assert.equal(hanOf(r, '四槓子'), 'Y1');
});

test('yaku: 二暗刻1・三暗刻2 (複合しない)', () => {
  let r = ev('222m777p234s56s11z', '7s');
  assert.equal(hanOf(r, '二暗刻'), 1);
  r = ev('222m777p999s56s11z', '7s');
  assert.equal(hanOf(r, '三暗刻'), 2);
  assert.equal(hanOf(r, '二暗刻'), undefined);
  // ロンで完成した刻子は暗刻に数えない
  r = ev('222m777p99s234s11z', '9s');
  assert.equal(hanOf(r, '二暗刻'), 1);
  assert.equal(hanOf(r, '三暗刻'), undefined);
});

test('yaku: 一色四同順 役満・一色三歩高 2/1・三色三歩高 1/1・三色通貫 2/1', () => {
  let r = ev('234p234p234p78s55z', '9s');
  assert.equal(r.yakumanCount, 0); // 同じ順子3組だけでは一色四同順ではない
  r = ev('234p23p55z', '4p', {}, [M('chi', '234p'), M('chi', '234p')]);
  assert.equal(hanOf(r, '一色四同順'), 'Y1');
  // 一色三歩高：最小の数が1つずつ、または2つずつずれる
  r = ev('123m234m345m78p55z', '9p');
  assert.equal(hanOf(r, '一色三歩高'), 2);
  r = ev('234m345m78p55z', '9p', {}, [M('chi', '123m')]);
  assert.equal(hanOf(r, '一色三歩高'), 1);
  r = ev('234m456m678m78p55z', '9p'); // 2つずつずれるものも認める
  assert.equal(hanOf(r, '一色三歩高'), 2);
  r = ev('123m345m567m78p55z', '9p');
  assert.equal(hanOf(r, '一色三歩高'), 2);
  r = ev('123m456m789m78p55z', '9p'); // 3つずつ（1・4・7）は一気通貫で、連順ではない
  assert.equal(hanOf(r, '一色三歩高'), undefined);
  r = ev('123m234m456m78p55z', '9p', { isRiichi: true }); // ずれ幅がそろっていない
  assert.equal(hanOf(r, '一色三歩高'), undefined);
  // 三色三歩高：3色に1組ずつ
  r = ev('345m234p456s78s55z', '9s');
  assert.equal(hanOf(r, '三色三歩高'), 1);
  r = ev('234p456s78s55z', '9s', {}, [M('chi', '345m')]);
  assert.equal(hanOf(r, '三色三歩高'), 1);
  r = ev('234m456p678s78s55z', '9s'); // 2つずつずれるものも認める
  assert.equal(hanOf(r, '三色三歩高'), 1);
  r = ev('123m345p567s78s55z', '9s');
  assert.equal(hanOf(r, '三色三歩高'), 1);
  r = ev('123m345p678s78s55z', '9s', { isRiichi: true });
  assert.equal(hanOf(r, '三色三歩高'), undefined);
  // 三色通貫（花龍）
  r = ev('456m123p789s78s55z', '9s');
  assert.equal(hanOf(r, '三色通貫'), 2);
  r = ev('123p789s78s55z', '9s', {}, [M('chi', '456m')]);
  assert.equal(hanOf(r, '三色通貫'), 1);
  r = ev('123m456m789m78s55z', '9s');
  assert.equal(hanOf(r, '三色通貫'), undefined);
  assert.equal(hanOf(r, '一気通貫'), 4);
});

test('yaku: open riichi is 1翻 and the table can be changed', () => {
  let r = ev('234m567p345s67s99p', '8s', { isRiichi: true, isOpenRiichi: true });
  assert.equal(hanOf(r, 'オープン立直'), 1);
  assert.equal(hanOf(r, '立直'), undefined);
  const table = defaultYakuTable();
  table.chanta = { closed: 9, open: 7 };
  table.pinfu = { closed: 0, open: null };
  r = ev('123m789p123s99p11z', '1z', {}, [], table);
  assert.equal(hanOf(r, '混全帯么九'), 9);
  r = ev('234m567p345s67s99p', '8s', { isRiichi: true }, [], table);
  assert.equal(hanOf(r, '平和'), undefined);
  const t = sanitizeYakuTable({ chanta: { closed: '5', open: 99 }, riichi: { open: 3 }, bogus: { closed: 1 } });
  assert.deepEqual(t.chanta, { closed: 5, open: 3, enabled: true });
  assert.deepEqual(t.riichi, { closed: 1, open: null, enabled: true });
  assert.ok(!('bogus' in t));
});

test('yaku: a yaku that is not adopted never counts; upgrades fall back', () => {
  const table = defaultYakuTable();
  table.chanta.enabled = false;
  let r = ev('123m789p123s99p11z', '1z', {}, [], table);
  assert.equal(hanOf(r, '混全帯么九'), undefined);
  assert.ok(r.yaku.length > 0);
  table.doubleRiichi.enabled = false;
  r = ev('234m567p345s67s99p', '8s', { isRiichi: true, isDoubleRiichi: true }, [], table);
  assert.equal(hanOf(r, 'ダブル立直'), undefined);
  assert.equal(hanOf(r, '立直'), 1);
  table.kokushi13.enabled = false;
  r = ev('19m19p19s1234567z', '1m', {}, [], table);
  assert.equal(hanOf(r, '国士無双'), 'Y1');
  table.kokushi.enabled = false;
  r = ev('19m19p19s1234567z', '1m', {}, [], table);
  assert.ok(!r || hanOf(r, '国士無双') === undefined);
});

test('tiles: default red dora gives one 3 and one 7 per suit', () => {
  const reds = createSuperChantaTiles().filter(t => t.isRedDora).map(t => `${t.num}${t.type}`).sort();
  assert.deepEqual(reds, ['3m', '3p', '3s', '7m', '7p', '7s']);
});

test('tiles: red 3/5/7 can each be switched on or off', () => {
  const reds = nums => createSuperChantaTiles(nums).filter(t => t.isRedDora).map(t => `${t.num}${t.type}`).sort();
  assert.deepEqual(reds([5]), ['5m', '5p', '5s']);
  assert.deepEqual(reds([3, 5, 7]).length, 9);
  assert.deepEqual(reds([]), []);
  const e = new SuperChantaEngine(['a', 'b', 'c', 'd'], { timeControl: false, redDoraNumbers: [5], random: createSeededRandom(3) });
  e.start();
  const all = [...e.wall.live, ...e.wall.rinshan, ...e.wall.dora, ...e.wall.ura, ...e.players.flatMap(p => p.hand)];
  assert.deepEqual(all.filter(t => t.isRedDora).map(t => t.num), [5, 5, 5]);
  e.dispose();
});

test('round labels continue 東→南→西→北→東', () => {
  assert.deepEqual([0, 3, 4, 8, 12, 16].map(roundLabel), ['東1局', '東4局', '南1局', '西1局', '北1局', '東1局']);
});

// ------------------------------------------------------------------ engine

function newEngine(opts = {}) {
  const e = new SuperChantaEngine(['A', 'B', 'C', 'D'], {
    random: createSeededRandom(7), timeControl: false, autoDiscardDelayMs: 0, firstDealer: 0, ...opts,
  });
  e.start();
  return e;
}

// Give player p a 13-tile hand + drawn tile and make it p's turn.
function setTurn(e, p, hand, drawn) {
  for (const pl of e.players) pl.drawnTileId = null;
  const pl = e.players[p];
  pl.hand = [...P(hand), ...P(drawn)];
  pl.drawnTileId = pl.hand[pl.hand.length - 1].id;
  e.uninterrupted = false;
  e._enterTurn(p);
}

test('engine: a face-up shield is not claimable and counts for furiten', () => {
  const e = newEngine({ shieldOrientation: 'front' });
  e.players[1].hand = P('19m19p19s1234566z'); // 国士 7z 待ち
  e.players[2].hand = P('77z123m456m789m45p');
  setTurn(e, 0, '123m456m789m1p2p3p', '7z');
  assert.equal(e.turnOptions.shield, true);
  const drawn = e.players[0].drawnTileId;
  assert.ok(e.handleAction(0, { type: 'discard', tileId: drawn, shield: true }).ok);
  assert.equal(e.players[0].shields.length, 1);
  assert.equal(e.players[0].discards.length, 0);
  assert.equal(e.players[0].shields[0].riverIndex, 0); // 河の空白表示の位置
  assert.equal(e.state, 'turn'); // 鳴き・ロンの確認なしで次の人へ
  assert.equal(e.turnPlayer, 1);
  assert.ok(e.players[0].discardKinds.has('7z'));
  // 盾牌スペースは1枚だけ
  setTurn(e, 0, '123m456m789m1p2p3p', '6z');
  assert.equal(e.turnOptions.shield, false);
  assert.ok(!e.handleAction(0, { type: 'discard', tileId: e.players[0].drawnTileId, shield: true }).ok);
});

test('engine: face-down shields hide the tile and only become furiten after disclosure', () => {
  const e = newEngine({ shieldSlots: 2, minWinTotal: 100000, redBack: true });
  setTurn(e, 0, NOTEN13, '9s');
  const red = createSuperChantaTiles([5]).find(t => t.isRedDora && t.type === 'p');
  e.players[0].hand[e.players[0].hand.length - 1] = red;
  e.players[0].drawnTileId = red.id;
  e._enterTurn(0);
  assert.ok(e.handleAction(0, { type: 'discard', tileId: red.id, shield: true }).ok);
  assert.equal(e.getView(0).players[0].shields[0].tile, red);
  const other = e.getView(1);
  assert.deepEqual(other.players[0].shields[0], {
    tile: null, riichi: false, faceDown: true, riverIndex: 0, redBack: true,
  });
  const event = other.events.find(ev => ev.kind === 'shield');
  assert.equal(event.tile, null);
  assert.equal(event.redBack, true);
  assert.equal(e._isFuriten(0, [red]), false);

  setTurn(e, 0, NOTEN13, '9s');
  assert.ok(e.handleAction(0, { type: 'discard', tileId: e.players[0].drawnTileId, shield: true }).ok);
  setTurn(e, 1, '123m456m789m34p99s', '2p');
  assert.ok(e.handleAction(1, { type: 'tsumo' }).ok);
  assert.equal(e.result.deltas[0], 0);
  assert.equal(e.result.continues, true);
  assert.equal(e.getView(2).players[0].shields[0].tile, red);
  assert.equal(e.getView(2).players[0].shields[1].tile, null);
  assert.equal(e._isFuriten(0, [red]), true);
  e._resumeRound();
  assert.equal(e.getView(2).players[0].shields[0].tile, red);
  assert.equal(e.getView(2).players[0].shields[1].tile, null);
  e._exhaustiveDraw();
  assert.equal(e.getView(2).players[0].shields[1].faceDown, false);
});

test('engine: shield blocks the tsumo payment unless the winner is in open riichi', () => {
  for (const open of [false, true]) {
    const e = newEngine();
    e.players[2].shields = [{ tile: P('5p')[0] }]; // 和了者の待ち（2-5p）に含まれる
    e.players[3].shields = [{ tile: P('9s')[0] }];
    const pl = e.players[1];
    if (open) { pl.riichi = true; pl.openRiichi = true; }
    setTurn(e, 1, '123m456m789m34p99s', '2p');
    assert.equal(e.turnOptions.tsumo, true);
    assert.ok(e.handleAction(1, { type: 'tsumo' }).ok);
    const r = e.result;
    const w = r.wins[0];
    assert.equal(w.shield.matches.length, 1);
    assert.equal(w.shield.matches[0].player, 2);
    assert.equal(w.shield.disabledByOpenRiichi, open);
    const dealerPay = -r.deltas[0];
    assert.ok(dealerPay > 0);
    assert.equal(r.deltas[2], open ? -dealerPay / 2 : 0);
    assert.ok(r.deltas[3] < 0);
    assert.equal(r.deltas.reduce((a, b) => a + b, 0), 0);
  }
});

test('engine: open riichi leaves blocked shield effects concealed until the round ends', () => {
  for (const maxWinners of [1, 2]) {
    const e = newEngine({ minWinTotal: 100000, maxWinners });
    const shield = { tile: P('5p')[0], faceDown: true };
    e.players[2].shields = [shield];
    e.players[1].riichi = e.players[1].openRiichi = true;
    setTurn(e, 1, '123m456m789m34p99s', '2p');
    assert.ok(e.handleAction(1, { type: 'tsumo' }).ok);
    assert.ok(e.result.deltas[2] < 0);
    assert.deepEqual(e.result.wins[0].shield.matches, []);
    assert.equal(e.getView(3).players[2].shields[0].tile, maxWinners === 1 ? shield.tile : null);
  }
});

test('engine: shield blocks the noten payment to each tenpai player whose waits include it', () => {
  // 各テンパイ者の手と待ち: T1 = 2-5p, T2 = 3-6s, T3 = 1-4m
  const TENPAI = { A: '123m456m789m34p99s', B: '123m456m789p45s99p', C: '23m567p789p111s99s' };
  const NOTEN = '13579m2468p1357s';
  const SHIELD = { A: '5p', B: '6s', C: '4m' };
  const run = (tenpaiSeats, shields, openRiichi = []) => {
    const e = newEngine();
    const names = ['A', 'B', 'C'];
    for (let i = 0; i < 4; i++) {
      const k = tenpaiSeats.indexOf(i);
      e.players[i].hand = P(k >= 0 ? TENPAI[names[k]] : NOTEN);
      e.players[i].shields = (shields[i] || []).map(n => ({ tile: P(SHIELD[n])[0], faceDown: true }));
      e.players[i].nagashiValid = false;
    }
    for (const i of openRiichi) { e.players[i].riichi = true; e.players[i].openRiichi = true; }
    e._exhaustiveDraw();
    assert.ok(e.players.every(pl => pl.shields.every(s => !s.faceDown)));
    assert.equal(e.result.deltas.reduce((a, b) => a + b, 0), 0);
    return e.result;
  };
  // 1人テンパイ（席0）
  assert.deepEqual(run([0], {}).deltas, [3000, -1000, -1000, -1000]);
  assert.deepEqual(run([0], { 1: ['A'] }).deltas, [2000, 0, -1000, -1000]);
  assert.deepEqual(run([0], { 1: ['A'], 2: ['A'], 3: ['A'] }).deltas, [0, 0, 0, 0]);
  // 2人テンパイ（席0 = A, 席1 = B）
  assert.deepEqual(run([0, 1], {}).deltas, [1500, 1500, -1500, -1500]);
  assert.deepEqual(run([0, 1], { 2: ['A'] }).deltas, [750, 1500, -750, -1500]);
  assert.deepEqual(run([0, 1], { 2: ['A'], 3: ['B'] }).deltas, [750, 750, -750, -750]);
  // 盾牌2枚で両方を防ぐ
  assert.deepEqual(run([0, 1], { 2: ['A', 'B'], 3: ['A', 'B'] }).deltas, [0, 0, 0, 0]);
  // 3人テンパイ
  assert.deepEqual(run([0, 1, 2], {}).deltas, [1000, 1000, 1000, -3000]);
  assert.deepEqual(run([0, 1, 2], { 3: ['A', 'B'] }).deltas, [0, 0, 1000, -1000]);
  // 結果に記録される
  const r = run([0, 1], { 2: ['A'] });
  assert.equal(r.shieldMatches.length, 1);
  assert.equal(r.shieldMatches[0].player, 2);
  assert.equal(r.shieldMatches[0].against, 0);
  assert.equal(r.shieldMatches[0].prevented, 750);
  // オープン立直のテンパイ者には効かない
  const o = run([0], { 1: ['A'] }, [0]);
  assert.deepEqual(o.deltas, [3000, -1000, -1000, -1000]);
  assert.equal(o.shieldMatches[0].disabledByOpenRiichi, true);
});

test('engine: a riichi declaration tile can go to the shield space (立直自動盾牌)', () => {
  const e = newEngine();
  setTurn(e, 1, '123m456m789m34p99s', '1z');
  const drawn = e.players[1].drawnTileId;
  assert.equal(e.turnOptions.shield, true);
  assert.ok(e.handleAction(1, { type: 'discard', tileId: drawn, riichi: true, shield: true }).ok);
  assert.deepEqual(e.players[1].shields.map(s => s.riichi), [true]);
  assert.equal(e.players[1].discards.length, 0);
  assert.equal(e.getView(0).players[1].riichi, true);
});

test('engine: open riichi reveals the hand to every viewer', () => {
  const e = newEngine();
  setTurn(e, 1, '123m456m789m34p99s', '1z');
  assert.equal(e.getView(0).players[1].hand, null);
  const drawn = e.players[1].drawnTileId;
  assert.ok(e.turnOptions.riichiDiscards.includes(drawn));
  assert.ok(e.handleAction(1, { type: 'discard', tileId: drawn, riichi: true, open: true }).ok);
  const view = e.getView(0).players[1];
  assert.equal(view.openRiichi, true);
  assert.equal(view.hand.length, 13);
  assert.deepEqual(view.waits.map(t => `${t.num}${t.type}`).sort(), ['2p', '5p']);
  assert.equal(e.getView(0).players[2].hand, null);
});

test('engine: from 東4局 the game ends when a winner gains points and is then the sole top', () => {
  const e = newEngine();
  const fakeWin = (winners, deltas, after) => ({ kind: 'win', wins: winners.map(winner => ({ winner })), deltas, scoresAfter: after });
  e.roundIdx = 2;
  assert.equal(e._gameEndsAfter(fakeWin([2], [0, 0, 1000, -1000], [0, 0, 1000, -1000])), false); // 東3局はまだ
  e.roundIdx = 3;
  const r = fakeWin([2], [0, 0, 1000, -1000], [0, 0, 1000, -1000]);
  assert.equal(e._gameEndsAfter(r), true);
  assert.equal(r.endWinner, 2);
  // 和了しても単独トップでなければ続行（同点トップも続行）
  assert.equal(e._gameEndsAfter(fakeWin([2], [0, 0, 1000, -1000], [5000, 0, 1000, -6000])), false);
  assert.equal(e._gameEndsAfter(fakeWin([2], [0, 0, 1000, -1000], [1000, 0, 1000, -2000])), false);
  // 盾牌で支払いが0点になり得点を得ていない単独トップは終わらない
  assert.equal(e._gameEndsAfter(fakeWin([2], [0, 0, 0, 0], [0, 0, 3000, -3000])), false);
  // 和了でなくても、得点を得て単独トップなら終わる（流局のノーテン罰符など）
  const n = { kind: 'ryukyoku', deltas: [0, 0, 3000, -3000], scoresAfter: [0, 0, 3000, -3000] };
  assert.equal(e._gameEndsAfter(n), true);
  assert.equal(n.endWinner, 2);
  // 得点を得ていない単独トップでは終わらない
  assert.equal(e._gameEndsAfter({ kind: 'ryukyoku', deltas: [0, 0, 0, 0], scoresAfter: [0, 0, 3000, -3000] }), false);
  // ダブロン：単独トップになった方の和了者で終局
  const d = fakeWin([1, 2], [0, 2000, 8000, -10000], [0, 2000, 8000, -10000]);
  assert.equal(e._gameEndsAfter(d), true);
  assert.equal(d.endWinner, 2);
  e.roundIdx = 9; // 西2局でも継続して判定
  assert.equal(e._gameEndsAfter(fakeWin([0], [300, 0, 0, -300], [300, 0, 0, -300])), true);
});

const readyAll = e => { for (let p = 0; p < 4; p++) e.handleAction(p, { type: 'result_ready' }); };
// 鳴き確認で、ron 以外の人はパスする
function respondClaims(e, rons = []) {
  for (let p = 0; p < 4; p++) {
    const a = e.getActions(p);
    if (!a || a.kind !== 'claim') continue;
    e.handleAction(p, rons.includes(p) ? { type: 'ron' } : { type: 'pass' });
  }
}
const CHEAP = '234m567m789p34s99p'; // 2-5s 待ちの安い手（平和）
const NOTEN13 = '13579m2468p1357s';

test('engine: after a cheap tsumo the round goes on without the winner, who no longer pays', () => {
  const e = newEngine();
  for (const i of [0, 2, 3]) e.players[i].hand = P(NOTEN13);
  setTurn(e, 1, CHEAP, '2s');
  assert.ok(e.handleAction(1, { type: 'tsumo' }).ok);
  const r1 = e.result;
  assert.equal(r1.continues, true);
  assert.deepEqual(r1.roundWinners, [1]);
  assert.ok(r1.roundGain > 0 && r1.roundGain < 8000);
  assert.equal(r1.renchan, null);
  // 和了者の手牌は公開される
  const seen = e.getView(0).players[1];
  assert.equal(seen.hand.length, 13);
  assert.ok(seen.won && seen.won.isTsumo);
  readyAll(e);
  assert.equal(e.state, 'turn');
  assert.equal(e.turnPlayer, 2); // 和了者の次の人から
  assert.equal(e.getActions(1), null);
  // 次の人がツモ和了: 和了済みの人からの収入は0（4人いるものとして計算）
  const before = [...e.scores];
  e.kyoutaku = 1; // 卓上のリー棒は和了者が総取り
  setTurn(e, 3, CHEAP, '5s');
  assert.ok(e.handleAction(3, { type: 'tsumo' }).ok);
  const r2 = e.result;
  const w = r2.wins[0];
  assert.deepEqual(w.exitedPayers.map(x => x.player), [1]);
  assert.equal(r2.deltas[1], 0);
  assert.equal(e.scores[1], before[1]);
  assert.equal(w.kyoutakuGained, 1);
  assert.equal(r2.deltas[3], -(r2.deltas[0] + r2.deltas[2]) + 1000);
  assert.ok(w.exitedPayers[0].prevented > 0);
  assert.deepEqual(r2.roundWinners, [1, 3]);
});

test('engine: after a ron, play resumes after the discarder and skips the winner', () => {
  const e = newEngine();
  e.players[2].hand = P(CHEAP);
  e.players[1].hand = P(NOTEN13);
  e.players[3].hand = P(NOTEN13);
  setTurn(e, 0, NOTEN13, '5s');
  assert.ok(e.handleAction(0, { type: 'discard', tileId: e.players[0].drawnTileId }).ok);
  assert.equal(e.getActions(2).ron, true);
  respondClaims(e, [2]);
  assert.equal(e.state, 'result');
  assert.equal(e.result.continues, true);
  assert.equal(e.result.loser, 0);
  readyAll(e);
  assert.equal(e.turnPlayer, 1);
  // 1 の打牌の後は、和了した 2 を飛ばして 3 へ。2 は鳴き・ロンできない
  e.players[2].hand = P(CHEAP);
  setTurn(e, 1, NOTEN13, '2s');
  assert.ok(e.handleAction(1, { type: 'discard', tileId: e.players[1].drawnTileId }).ok);
  assert.equal(e.getActions(2), null);
  respondClaims(e);
  assert.equal(e.turnPlayer, 3);
});

test('engine: the round ends when the winners gain enough or the winner limit is reached', () => {
  // 合計取得点が minWinTotal 以上
  let e = newEngine({ minWinTotal: 1000 });
  setTurn(e, 1, CHEAP, '2s');
  e.handleAction(1, { type: 'tsumo' });
  assert.equal(e.result.continues, false);
  assert.equal(e.result.renchan, false);
  readyAll(e);
  assert.equal(e.roundIdx, 1);
  // 和了者の上限
  e = newEngine({ maxWinners: 1 });
  setTurn(e, 1, CHEAP, '2s');
  e.handleAction(1, { type: 'tsumo' });
  assert.equal(e.result.continues, false);
  // 親が和了していれば連荘
  e = newEngine({ maxWinners: 1 });
  setTurn(e, 0, CHEAP, '2s');
  e.handleAction(0, { type: 'tsumo' });
  assert.equal(e.result.renchan, true);
  readyAll(e);
  assert.equal(e.roundIdx, 0);
  assert.equal(e.honba, 1);
});

test('engine: 本場は連荘で+1、親流れで0（和了・流局とも）', () => {
  // 流局：親テンパイなら連荘、親ノーテンなら次の親が0本場から
  for (const [dealerTenpai, round, honba] of [[true, 0, 2], [false, 1, 0]]) {
    const e = newEngine();
    e.honba = 1;
    e.players.forEach((pl, i) => { pl.hand = P(i === 0 && dealerTenpai ? '234m567m789p34s99s' : NOTEN13); });
    e._exhaustiveDraw();
    assert.equal(e.result.renchan, dealerTenpai);
    readyAll(e);
    assert.equal(e.roundIdx, round);
    assert.equal(e.honba, honba);
  }
  // 和了：子だけの和了なら次の親が0本場から
  const e = newEngine({ maxWinners: 1 });
  e.honba = 2;
  setTurn(e, 1, CHEAP, '2s');
  e.handleAction(1, { type: 'tsumo' });
  readyAll(e);
  assert.equal(e.roundIdx, 1);
  assert.equal(e.honba, 0);
});

test('engine: triple ron is a win settled at once (三家和 allowed by default)', () => {
  const e = newEngine();
  for (const i of [1, 2, 3]) e.players[i].hand = P(CHEAP);
  setTurn(e, 0, NOTEN13, '5s');
  e.handleAction(0, { type: 'discard', tileId: e.players[0].drawnTileId });
  respondClaims(e, [1, 2, 3]);
  assert.equal(e.result.kind, 'win');
  assert.equal(e.result.wins.length, 3);
  assert.equal(e.result.continues, false); // 3人和了で上限
  assert.equal(e.result.deltas.reduce((a, b) => a + b, 0), 0);
});

test('engine: without 三家和, a triple ron is an abortive draw', () => {
  const e = newEngine({ tripleRon: false });
  for (const i of [1, 2, 3]) e.players[i].hand = P(CHEAP);
  setTurn(e, 0, NOTEN13, '5s');
  e.handleAction(0, { type: 'discard', tileId: e.players[0].drawnTileId });
  respondClaims(e, [1, 2, 3]);
  assert.equal(e.result.kind, 'ryukyoku');
  assert.equal(e.result.reason, 'sanchaho');
  assert.deepEqual(e.result.deltas, [0, 0, 0, 0]);
  assert.equal(e.result.renchan, true);
  // 二家和は認めたまま
  const d = newEngine({ tripleRon: false });
  for (const i of [1, 3]) d.players[i].hand = P(CHEAP);
  d.players[2].hand = P(NOTEN13);
  setTurn(d, 0, NOTEN13, '5s');
  d.handleAction(0, { type: 'discard', tileId: d.players[0].drawnTileId });
  respondClaims(d, [1, 3]);
  assert.equal(d.result.kind, 'win');
  assert.equal(d.result.wins.length, 2);
});

test('engine: without 二家和, a double ron goes to the player nearest the discarder (頭ハネ)', () => {
  const e = newEngine({ doubleRon: false });
  for (const i of [2, 3]) e.players[i].hand = P(CHEAP);
  e.players[0].hand = P(NOTEN13);
  setTurn(e, 1, NOTEN13, '5s');
  e.handleAction(1, { type: 'discard', tileId: e.players[1].drawnTileId });
  respondClaims(e, [2, 3]);
  assert.equal(e.result.kind, 'win');
  assert.deepEqual(e.result.wins.map(w => w.winner), [2]);
  assert.equal(e.result.deltas[3], 0);
});

test('engine: 四開槓 is an abortive draw only when enabled, and normal dora rules cap kans at four', () => {
  for (const suukaikan of [false, true]) {
    const e = newEngine({ dora: { omote: true, ura: true }, abortiveDraws: { suukaikan } });
    e.kanOwners = [0, 1, 1, 2];
    for (const i of [1, 2, 3]) e.players[i].hand = P(NOTEN13);
    setTurn(e, 0, '1111m3579p2468s1z', '1z');
    assert.equal(e.getActions(0).ankan.length, 0); // 5回目の槓はできない
    e.handleAction(0, { type: 'discard', tileId: e.players[0].drawnTileId });
    respondClaims(e);
    if (suukaikan) {
      assert.equal(e.result.kind, 'ryukyoku');
      assert.equal(e.result.reason, 'suukaikan');
    } else {
      assert.equal(e.state, 'turn');
      assert.equal(e.turnPlayer, 1);
    }
  }
});

test('engine: 九種九牌 can be declared only when enabled', () => {
  for (const kyuushu of [false, true]) {
    const e = newEngine(kyuushu ? { abortiveDraws: { kyuushu } } : {});
    setTurn(e, 0, '19m19p19s1234z258m', '5z');
    e.uninterrupted = true;
    e._enterTurn(0);
    assert.equal(e.getActions(0).kyuushu, kyuushu);
    const res = e.handleAction(0, { type: 'kyuushu' });
    assert.equal(res.ok, kyuushu);
    if (kyuushu) assert.equal(e.result.reason, 'kyuushu');
  }
});

test('engine: 四風連打 and 四家立直 are abortive draws only when enabled', () => {
  for (const on of [false, true]) {
    const e = newEngine(on ? { abortiveDraws: { suufon: true } } : {});
    for (const i of [1, 2, 3]) e.players[i].hand = P(NOTEN13);
    e.firstWinds = P('1z1z1z1z');
    e._afterDiscardResolved(3);
    if (on) assert.equal(e.result.reason, 'suufon');
    else assert.equal(e.state, 'turn');
  }
  for (const on of [false, true]) {
    const e = newEngine(on ? { abortiveDraws: { suucha: true } } : {});
    e.firstWinds = null;
    for (const pl of e.players) pl.riichi = true;
    e._afterDiscardResolved(3);
    if (on) assert.equal(e.result.reason, 'suucha');
    else assert.equal(e.state, 'turn');
  }
});

test('engine: the end check runs after every settlement, even mid-round', () => {
  const e = newEngine();
  e.roundIdx = 3;
  setTurn(e, 1, CHEAP, '2s');
  e.handleAction(1, { type: 'tsumo' });
  assert.equal(e.result.gameEnds, true);
  assert.equal(e.result.continues, false);
  readyAll(e);
  assert.equal(e.state, 'game_over');
});

test('engine: an exhaustive draw after a win settles noten only among the remaining players', () => {
  const e = newEngine();
  setTurn(e, 1, CHEAP, '2s');
  e.handleAction(1, { type: 'tsumo' });
  readyAll(e);
  e.players[0].hand = P(CHEAP);
  e.players[2].hand = P(NOTEN13);
  e.players[3].hand = P(NOTEN13);
  for (const pl of e.players) pl.nagashiValid = false;
  const before = [...e.scores];
  e._exhaustiveDraw();
  const r = e.result;
  assert.deepEqual(r.deltas, [3000, 0, -1500, -1500]);
  assert.deepEqual(r.won, [false, true, false, false]);
  assert.equal(r.tenpai[1], false);
  assert.equal(r.renchan, false); // 子が和了しているので親は流れる
  assert.deepEqual(e.scores, before.map((s, i) => s + r.deltas[i]));
});

test('paifu: every scene of every round is recorded with all hands', () => {
  const e = newEngine();
  assert.equal(e.paifu.tiles.length, 136);
  assert.equal(e.paifu.rounds.length, 1);
  setTurn(e, 1, CHEAP, '2s');
  e.handleAction(1, { type: 'tsumo' });
  const frames = e.paifu.rounds[0].frames;
  assert.equal(frames[0].e.k, 'round_start');
  assert.equal(frames[0].h.every(h => h.length >= 13), true);
  const last = frames[frames.length - 1];
  assert.equal(last.e.k, 'result');
  assert.equal(last.res.kind, 'win');
  assert.deepEqual(last.w[1].slice(1), [1, 1]);
  readyAll(e);
  assert.equal(frames[frames.length - 1].e.k === 'draw' || frames[frames.length - 1].e.k === 'resume', true);
});

test('room: the paifu is only sent after the game is over', () => {
  const { SuperChantaRoom } = require('../src/game/room');
  const room = new SuperChantaRoom('ABCDEF', 'host', { time: { unlimited: true } });
  const sent = [];
  room.setHostWs({ readyState: 1, send: m => sent.push(JSON.parse(m)) });
  room.startGame();
  room.handlePlayerAction(0, { type: 'get_paifu' });
  assert.equal(sent.filter(m => m.type === 'paifu').length, 0);
  room.game._endGame();
  room.handlePlayerAction(0, { type: 'get_paifu' });
  const msg = sent.find(m => m.type === 'paifu');
  assert.ok(msg && msg.paifu.rounds.length === 1 && msg.paifu.gameResult);
  room.game.dispose();
  for (const t of Object.values(room._npcTimers)) clearTimeout(t.timer);
});

test('engine: scores start at 0 and riichi is allowed with negative points', () => {
  const e = newEngine();
  assert.deepEqual(e.scores, [0, 0, 0, 0]);
  e.scores[1] = -12000;
  setTurn(e, 1, '123m456m789m34p99s', '1z');
  assert.ok(e.turnOptions.riichiDiscards.length > 0);
});

test('engine: 食い替え is allowed after a call', () => {
  const e = newEngine();
  e.players[1].hand = P('34m34m567p789s11z');
  setTurn(e, 0, '19m19p19s123456z', '2m');
  const two = e.players[0].drawnTileId;
  assert.ok(e.handleAction(0, { type: 'discard', tileId: two }).ok);
  assert.equal(e.state, 'claim');
  const chi = e.getActions(1).chi;
  assert.ok(chi.length > 0);
  for (const p of [2, 3]) if (e.getActions(p)) e.handleAction(p, { type: 'pass' });
  assert.ok(e.handleAction(1, { type: 'chi', tileIds: chi[0] }).ok);
  const hand = e.players[1].hand;
  // 現物の2m（なし）・筋の5m（なし）ではなく、同じ順子の残り 3m/4m も切れる
  assert.equal(e.turnOptions.discardable.length, hand.length);
});

test('engine: NPC self-play finishes games and conserves points', () => {
  for (let seed = 1; seed <= 3; seed++) {
    const e = new SuperChantaEngine(['A', 'B', 'C', 'D'], {
      random: createSeededRandom(seed), timeControl: false, autoDiscardDelayMs: 0,
    });
    e.start();
    let guard = 0;
    while (e.state !== 'game_over' && guard++ < 100000) {
      if (e.state === 'turn' && e.turnOptions.auto) { e._doDiscard(e.turnPlayer, e.players[e.turnPlayer].drawnTileId, {}); continue; }
      let acted = false;
      for (let p = 0; p < 4 && !acted; p++) {
        const a = decide(e, p);
        if (!a) continue;
        const res = e.handleAction(p, a);
        assert.ok(res.ok, `${JSON.stringify(a)} ${res.error}`);
        acted = true;
      }
      assert.ok(acted, `stuck in ${e.state}`);
      assert.equal(e.scores.reduce((s, v) => s + v, 0) + e.kyoutaku * 1000, 0);
    }
    assert.equal(e.state, 'game_over');
    assert.ok(e.roundIdx >= 3);
  }
});

test('room: settings are sanitized', () => {
  const s = sanitizeSuperChantaSettings({ shieldSlots: 9, time: { standardSec: 7 }, yakuTable: { chiitoitsu: { closed: 4 } } });
  assert.equal(s.shieldSlots, 1);
  assert.equal(s.shieldOrientation, 'back');
  assert.equal(sanitizeSuperChantaSettings({ shieldOrientation: 'front' }).shieldOrientation, 'front');
  assert.equal(s.time.standardSec, 10);
  assert.equal(s.time.reserveSec, 60);
  assert.equal(s.yakuTable.chiitoitsu.closed, 4);
  assert.equal(sanitizeSuperChantaSettings({ shieldSlots: 0 }).shieldSlots, 0);
  assert.deepEqual(s.redDora, { three: true, five: false, seven: true, redBack: true });
  assert.deepEqual(s.continuation, { minWinTotal: 8000, maxWinners: 2 });
  assert.deepEqual(s.ron, { double: true, triple: true });
  assert.deepEqual(s.abortiveDraws, { kyuushu: false, suufon: false, suucha: false, suukaikan: false });
  assert.equal(s.scoring, 'simple');
  assert.equal(sanitizeSuperChantaSettings({ scoring: 'standard' }).scoring, 'standard');
  assert.equal(sanitizeSuperChantaSettings({ scoring: 'x' }).scoring, 'simple');
  const r = sanitizeSuperChantaSettings({ ron: { double: false, triple: 'no' }, abortiveDraws: { kyuushu: true, suucha: 1 } });
  assert.deepEqual(r.ron, { double: false, triple: true });
  assert.deepEqual(r.abortiveDraws, { kyuushu: true, suufon: false, suucha: false, suukaikan: false });
  // 旧形式（suukaikan を直接指定）も受け付ける
  assert.equal(sanitizeSuperChantaSettings({ suukaikan: true }).abortiveDraws.suukaikan, true);
  assert.deepEqual(sanitizeSuperChantaSettings({ continuation: { minWinTotal: 12000, maxWinners: 2 } }).continuation, { minWinTotal: 12000, maxWinners: 2 });
  assert.deepEqual(sanitizeSuperChantaSettings({ continuation: { minWinTotal: 7, maxWinners: 4 } }).continuation, { minWinTotal: 8000, maxWinners: 2 });
  assert.deepEqual(sanitizeSuperChantaSettings({ redDora: { three: true, five: true, seven: 'x' } }).redDora, { three: true, five: true, seven: true, redBack: true });
  assert.equal(s.yakuTable.chiitoitsu.enabled, true);
  const off = sanitizeSuperChantaSettings({ yakuTable: { chiitoitsu: { enabled: false }, tanyao: { enabled: 'no' } } }).yakuTable;
  assert.equal(off.chiitoitsu.enabled, false);
  assert.equal(off.chiitoitsu.closed, 2);
  assert.equal(off.tanyao.enabled, true);
});

test('scoring: 簡素化方式 (符計算なし) の点数と表記', () => {
  const child = han => simpleLimitInfo(han).base * 4;
  const dealer = han => simpleLimitInfo(han).base * 6;
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8, 12, 15, 16, 17, 30].map(child),
    [1000, 2000, 4000, 8000, 10000, 12000, 14000, 16000, 24000, 30000, 32000, 32000, 32000]);
  assert.deepEqual([1, 2, 3, 4, 5, 13, 16, 20].map(dealer), [1500, 3000, 6000, 12000, 15000, 39000, 48000, 48000]);
  assert.deepEqual([1, 3, 4, 5, 6, 7, 8, 9, 11, 12, 13, 15, 16, 17].map(h => simpleLimitInfo(h).label),
    ['', '', '満貫', '満貫超え', '跳満', '跳満超え', '倍満', '倍満超え', '倍満超え', '三倍満', '三倍満超え', '三倍満超え', '数え役満', '数え役満']);
  // 生の翻数はそのまま、符は出さない
  const r = evaluateWin({
    hand13: P('123m456m789m34p99s'), winTile: P('2p')[0], melds: [], scoring: 'simple',
    ctx: { seatWind: 2, roundWind: 1, doraIndicators: [], uraIndicators: [], isTsumo: true },
  });
  assert.equal(r.han, 5); // 一気通貫4・平和1（門前清自摸和・老少副は初期設定で非採用）
  assert.equal(r.fu, null);
  assert.equal(r.basePoints, 2500);
  assert.equal(r.label, '満貫超え');
});

test('engine: 簡素化方式 is the default; no honba bonus and no rounding to 100', () => {
  for (const scoring of [undefined, 'standard']) {
    const e = newEngine(scoring ? { scoring } : {});
    assert.equal(e.scoring, scoring || 'simple');
    e.honba = 2;
    setTurn(e, 1, '123m456m789m34p99s', '2p');
    assert.ok(e.handleAction(1, { type: 'tsumo' }).ok);
    const w = e.result.wins[0];
    const d = e.result.deltas;
    if (scoring) {
      assert.ok(w.fu > 0);
      assert.equal(d[0], -(Math.ceil(w.basePoints * 2 / 100) * 100 + 200));
    } else {
      assert.equal(w.fu, null);
      assert.equal(w.basePoints, simpleLimitInfo(w.han).base);
      assert.equal(d[0], -w.basePoints * 2);
      assert.equal(d[2], -w.basePoints);
      assert.equal(w.basePayment, w.basePoints * 4);
    }
  }
});

test('engine: riichi is established even when the declaration tile is ronned', () => {
  const e = newEngine();
  for (const i of [0, 3]) e.players[i].hand = P(NOTEN13);
  e.players[2].hand = P(CHEAP); // 2-5s 待ち
  setTurn(e, 1, '123m456m789m34p99s', '5s');
  const drawn = e.players[1].drawnTileId;
  assert.ok(e.handleAction(1, { type: 'discard', tileId: drawn, riichi: true }).ok);
  const before = [...e.scores];
  respondClaims(e, [2]);
  const d = e.players[1].discards[e.players[1].discards.length - 1];
  assert.equal(d.ronTile, true);
  assert.equal(d.riichi, true);
  assert.equal(e.players[1].riichi, true);
  // 立直棒（1,000点）は和了者が受け取る
  const win = e.result.wins[0];
  assert.equal(win.kyoutakuGained, 1);
  assert.equal(e.scores[1], before[1] - 1000 - win.basePayment); // 簡素化方式は本場の加算なし
  assert.equal(e.kyoutaku, 0);
});

test('yaku: 二色同順と老少副は面子を使い回さず、上位役と複合しない', () => {
  const table = sanitizeYakuTable({
    nishokuDoujun: { enabled: true },
    doubleNishokuDoujun: { enabled: true },
    laoshaofu: { enabled: true },
    doubleLaoshaofu: { enabled: true },
  });
  // 老少副・ダブル老少副は初期設定では採用しない
  assert.equal(hanOf(ev('123789m123p789s5z', '5z'), '老少副'), undefined);
  let r = ev('123789m123p789s5z', '5z', {}, [], table);
  assert.equal(hanOf(r, 'ダブル二色同順'), 2);
  assert.equal(hanOf(r, '二色同順'), undefined);
  assert.equal(hanOf(r, '老少副'), 1);
  assert.equal(hanOf(ev('123789m123p789s5z', '5z'), 'ダブル二色同順'), undefined);
  r = ev('123789m789p5z', '5z', {}, [M('chi', '123p')], table);
  assert.equal(hanOf(r, 'ダブル老少副'), 2);
  assert.equal(hanOf(r, '老少副'), undefined);
  assert.equal(hanOf(r, 'ダブル二色同順'), 2);
  r = ev('123m123p123s789s5z', '5z', {}, [], table);
  assert.equal(hanOf(r, '三色同順'), 3);
  assert.equal(hanOf(r, 'ダブル二色同順'), undefined);
});

test('yaku: 三色同対は七対子で判定し、ダブル三色同対は廃止', () => {
  assert.equal(hanOf(ev('2255m2277p2288s1z', '1z'), '三色同対'), 2);
  const r = ev('2255m2255p2255s1z', '1z');
  assert.equal(hanOf(r, '三色同対'), 2);
  assert.equal(hanOf(r, 'ダブル三色同対'), undefined);
  assert.equal(defaultYakuTable().doubleSanshokuDoutsui, undefined);
});

const RIICHI = { isRiichi: true };
test('yaku: 鏡同和は二色の12枚が同じ数の構成で、雀頭は自由', () => {
  for (const [hand, win, melds = []] of [
    ['123567s123567m8p', '8p'],
    ['444456p444456s4z', '4z'],
    ['224477m224477p4s', '4s'], // 七対子の形
    ['123789s123789m5p', '5p'],
    ['567s123567m8p', '8p', [M('chi', '123s')]],
  ]) assert.ok(hanOf(ev(hand, win, {}, melds), '鏡同和'), hand);
  assert.equal(hanOf(ev('123567s123567m8p', '8p'), '鏡同和'), 3);
  assert.equal(hanOf(ev('567s123567m8p', '8p', {}, [M('chi', '123s')]), '鏡同和'), 2);
  // 雀頭が鏡の色でも成立する
  assert.equal(hanOf(ev('123567s123567m8m', '8m', RIICHI), '鏡同和'), 3);
  assert.equal(hanOf(ev('22224477m22447p', '7p'), '鏡同和'), 3);
  // 数の構成が違うと成立しない
  assert.equal(hanOf(ev('123567s123678m5z', '5z', RIICHI), '鏡同和'), undefined);
  // 槓子は刻子と同じに数える
  assert.equal(hanOf(ev('456p444456s4z', '4z', {}, [M('ankan', '4444p')]), '鏡同和'), 3);
  // 十字鏡は廃止
  assert.equal(defaultYakuTable().juujikyou, undefined);
});

test('yaku: 三色同四は七対子型でも三槓子型でも独立して複合する', () => {
  let r = ev('2222m2222p2222s1z', '1z');
  assert.equal(r.form, 'chiitoi');
  assert.equal(hanOf(r, '三色同四'), 2);
  assert.equal(hanOf(r, '三色同対'), 2);
  assert.equal(hanOf(r, '七対子'), 2);
  // 同じ数でなければ三色同対
  r = ev('2255m2255p2255s1z', '1z');
  assert.equal(hanOf(r, '三色同四'), undefined);
  assert.equal(hanOf(r, '三色同対'), 2);
  // 槓子：三槓子・三色同刻と複合する
  r = ev('789m1z', '1z', {}, [M('ankan', '2222m'), M('minkan', '2222p'), M('ankan', '2222s')]);
  assert.equal(hanOf(r, '三色同四'), 2);
  assert.equal(hanOf(r, '三槓子'), 6);
  assert.equal(hanOf(r, '三色同刻'), 6);
  r = ev('222s789m1z', '1z', {}, [M('ankan', '2222m'), M('minkan', '2222p')]);
  assert.equal(hanOf(r, '三色同四'), undefined);
});

test('engine: 表・裏・カン・カン裏ドラを独立に切り替えられる', () => {
  const defaults = sanitizeSuperChantaSettings();
  assert.deepEqual(defaults.dora, { omote: false, ura: false, kan: true, kanUra: true });
  for (const key of Object.keys(defaults.dora)) {
    const dora = Object.fromEntries(Object.keys(defaults.dora).map(k => [k, k === key]));
    const e = new SuperChantaEngine(['a', 'b', 'c', 'd'], { timeControl: false, dora });
    e.start();
    e.wall.dora = P('19m');
    e.wall.ura = P('19p');
    e.wall.doraRevealed = 2;
    const player = e.players[0];
    player.hand = P('123m123p456p789s1z');
    player.riichi = true;
    const win = P('1z')[0];
    const result = e._evaluate(0, win, false);
    assert.equal(hanOf(result, 'ドラ'), dora.omote ? 1 : dora.kan ? 2 : undefined);
    assert.equal(hanOf(result, '裏ドラ'), dora.ura ? 1 : dora.kanUra ? 2 : undefined);
    assert.deepEqual(e.getView(0).wall.dora, dora.omote ? [e.wall.dora[0]] : dora.kan ? e.wall.dora : []);
    assert.deepEqual(e._winRecord(0, win, false, result).uraIndicators,
      dora.ura ? [e.wall.ura[0]] : dora.kanUra ? e.wall.ura : []);
    player.riichi = false;
    assert.equal(hanOf(e._evaluate(0, win, false), '裏ドラ'), undefined);
  }
});

test('engine: five kans each reveal a pair when both normal dora options are off', () => {
  const e = newEngine({ dora: { omote: false, ura: false, kan: true, kanUra: true } });
  const tileIds = [...e.wall.live, ...e.wall.rinshan, ...e.wall.dora, ...e.wall.ura,
    ...e.players.flatMap(pl => pl.hand)].map(t => t.id);
  assert.equal(tileIds.length, 136);
  assert.equal(new Set(tileIds).size, 136);
  assert.equal(e.getView(0).wall.rinshanLeft, 5);
  assert.deepEqual(e.getView(0).wall.dora, []);
  assert.deepEqual(e._doraIndicators(true), []);
  for (let k = 0; k < 5; k++) {
    const p = k % 4;
    e.players[p].melds = [];
    setTurn(e, p, '1111m3579p2468s1z', '1z');
    assert.ok(e.handleAction(p, { type: 'ankan', kind: '1m' }).ok);
    assert.equal(e.players[p].drawnTileId, e.wall.rinshan[k].id);
    assert.deepEqual(e.getView(p).wall.dora, e.wall.dora.slice(0, k + 1));
    assert.deepEqual(e._doraIndicators(true), e.wall.ura.slice(0, k + 1));
  }
  setTurn(e, 0, '1111m3579p2468s1z', '1z');
  assert.equal(e.getActions(0).ankan.length, 0);
  assert.equal(e.getView(0).wall.rinshanLeft, 0);
});

test('engine: 赤背は伏せた手牌とツモ牌で別々に公開する', () => {
  for (const redBack of [true, false]) {
    const e = new SuperChantaEngine(['a', 'b', 'c', 'd'], { timeControl: false, redBack });
    e.start();
    const player = e.players[e.dealer];
    const red = createSuperChantaTiles([5]).filter(t => t.isRedDora);
    player.hand = [...P('123456789m123p'), ...red.slice(0, 2)];
    for (const drawn of [red[1], player.hand[0], null]) {
      player.drawnTileId = drawn?.id ?? null;
      const other = e.getView((e.dealer + 1) % 4).players[e.dealer];
      assert.equal(other.redBackCount, redBack ? (drawn === red[1] ? 1 : 2) : 0);
      assert.equal(other.drawnRedBack, redBack && drawn === red[1]);
      assert.equal(other.hand, null);
      assert.equal(other.drawnTile, null);
      assert.equal(e.getView(e.dealer).players[e.dealer].drawnTile, drawn);
    }
  }
});

test('純カラは手牌内の4枚使いでも副露を含む4枚使いでも待ちに含める', () => {
  const e = newEngine();
  const hand = '123m456p789s1111z';
  setTurn(e, 0, hand, '2z');
  assert.ok(e.getActions(0).riichiDiscards.includes(e.players[0].drawnTileId));
  const p = e.players[0];
  p.hand = P(hand);
  p.drawnTileId = null;
  assert.deepEqual(e.waitsOf(0), [{ type: 'z', num: 1 }]);
  assert.deepEqual(waitKinds(p.hand), []); // 共通ライブラリの標準設定は従来どおり
  p.melds = [M('pon', '111z')];
  p.hand = P('123m456p789s1z');
  assert.deepEqual(e.waitsOf(0), [{ type: 'z', num: 1 }]);
  p.melds = [];
  p.hand = P(hand);
  e._exhaustiveDraw();
  assert.equal(e.result.tenpai[0], true);
});

test('緑一色は通常の三索なら成立し、和了牌・手牌・副露に赤三索があれば成立しない', () => {
  const redThree = { ...P('3s')[0], isRedDora: true };
  const rest = P('666888222s66z');
  const check = (hand13, winTile, melds = []) => evaluateWin({
    hand13, winTile, melds, ctx: { seatWind: 2, roundWind: 1 },
  });
  const hand = [...rest, ...P('24s')];
  assert.equal(hanOf(check(hand, P('3s')[0]), '緑一色'), 'Y1');
  const chi = M('chi', '234s');
  chi.tiles[1] = redThree;
  for (const result of [
    check(hand, redThree),
    check([...rest, ...P('2s'), redThree], P('4s')[0]),
    check(rest.slice(0, -1), rest.at(-1), [chi]),
  ]) {
    assert.equal(hanOf(result, '緑一色'), undefined);
    assert.equal(hanOf(result, '赤ドラ'), 1);
  }
});

test('国士無双の中待ちでも暗槓にはロンできず、加槓にはロンできる', () => {
  for (const added of [false, true]) {
    const e = newEngine();
    e.players[1].hand = P('19m19p19s1234566z');
    e.players[2].hand = P(NOTEN13);
    e.players[3].hand = P(NOTEN13);
    if (added) e.players[0].melds = [M('pon', '777z')];
    setTurn(e, 0, added ? '2345678m234p' : '2345678m234p777z', '7z');
    if (added) {
      assert.ok(e.handleAction(0, { type: 'kakan', tileId: e.players[0].drawnTileId }).ok);
      assert.ok(e.getActions(1).chankan && e.getActions(1).ron);
      assert.ok(e.handleAction(1, { type: 'ron' }).ok);
      assert.equal(e.result.deltas[1], 32000);
      assert.equal(e.players[0].melds[0].type, 'pon');
      assert.equal(e.wall.rinshanUsed, 0);
    } else {
      assert.ok(e.handleAction(0, { type: 'ankan', kind: '7z' }).ok);
      assert.equal(e.getActions(1), null);
      assert.equal(e.players[1].tempFuriten, false);
      assert.equal(e.players[0].drawnTileId, e.wall.rinshan[0].id);
      assert.equal(e.wall.doraRevealed, 1);
      assert.equal(e.handleAction(1, { type: 'ron' }).ok, false);
    }
  }
});
