'use strict';
// Ludii owns the action board, payments and termination. The existing engine
// supplies tile rules and is also an independent oracle for every settlement.
const { spawn } = require('node:child_process');
const readline = require('node:readline');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { SuperChantaEngine, roundLabel } = require('../src/game/engine');
const { createSeededRandom } = require('../src/util/seeded-random');
const { decide } = require('../src/game/npc');

const yaku = require('../src/game/yaku-table').YAKU_DEFS.filter(y => y.enabled !== false);
const seats = [0, 1, 2, 3];
const tile = t => t ? (t.isRedDora ? '赤' : '') + t.num + t.type : '■';
const tiles = ts => ts.map(tile).join(' ');

function referee() {
  const jar = path.resolve(process.env.LUDII_JAR || 'Ludii-1.3.14.jar');
  if (!fs.existsSync(jar)) throw Error('LUDII_JAR に Ludii-1.3.14.jar のパスを指定してください');
  const child = spawn('java', ['-Djava.awt.headless=true', '-cp', jar, 'Referee.java', 'SuperChanta.lud'],
    { cwd: __dirname, stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = readline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  child.on('error', e => console.error(e.message));
  return {
    async send(site, facts = {}) {
      const fields = Object.entries(facts).map(([name, n]) => {
        assert(Number.isSafeInteger(n), name);
        return name + '=' + n;
      });
      child.stdin.write([site, ...fields].join(' ') + '\n');
      for (;;) {
        const { done, value } = await lines.next();
        if (done) throw Error('Ludii が応答せず終了しました');
        if (!value.startsWith('LUD ')) { console.error(value); continue; }
        const [actor, a, b, c, d, resume, end, ...legal] = value.trim().split(' ').slice(1).map(Number);
        return { actor: actor - 1, scores: [a,b,c,d], resume: !!resume, end: !!end, legal };
      }
    },
    close() { child.stdin.end(); },
  };
}

function choices(e, p) {
  const a = e.getActions(p);
  const actions = new Map(), counts = {};
  const hand = e.players[p].hand;
  const byId = id => tile(hand.find(t => t.id === id));
  function bank(name, base, entries) {
    counts[name] = entries.length;
    entries.forEach(([move, label], i) => {
      assert(!actions.has(base+i));
      actions.set(base+i, { move, label });
    });
  }
  const groups = ['Discard','Shield','Riichi','RiichiShield','OpenRiichi','OpenShield'];
  groups.forEach((name, i) => {
    const shield = !!(i % 2), riichi = i >= 2, open = i >= 4;
    const ids = (shield && !a.shield ? [] : riichi ? a.riichiDiscards : a.discardable) || [];
    bank(name, 14*i, ids.map(tileId => [
      { type: 'discard', tileId, riichi, shield, open },
      (open ? '開立直' : riichi ? '立直' : '') + (shield ? '盾' : '切') + byId(tileId),
    ]));
  });
  bank('Ankan', 84, (a.ankan || []).map(kind => [{ type: 'ankan', kind }, '暗槓'+kind]));
  bank('Kakan', 88, (a.kakan || []).map(tileId => [{ type: 'kakan', tileId }, '加槓'+byId(tileId)]));
  bank('Tsumo', 92, a.tsumo ? [[{type:'tsumo'}, 'ツモ']] : []);
  bank('Pass', 93, a.kind === 'claim' ? [[{type:'pass'}, '見送り']] : []);
  bank('Ron', 94, a.ron ? [[{type:'ron'}, a.chankan ? '槍槓' : 'ロン']] : []);
  for (const [type, base, name] of [['minkan',95,'大明槓'],['pon',96,'ポン'],['chi',98,'チー']]) {
    bank(type[0].toUpperCase()+type.slice(1), base, (a[type] || []).map(tileIds =>
      [{type, tileIds}, name + tileIds.map(byId).join('+')]));
  }
  const pl = e.players[p];
  Object.assign(counts, {
    Response: e.claim ? (e.claim.kind === 'chankan' ? 2 : 1) : 0,
    NextActive: e.claim ? e._nextActive(e.claim.from)+1 : 0,
    Live: e.wall.live.length, Kans: e.kanOwners.length, Locked: +pl.riichi,
    HasShield: pl.shields.length, Called: +pl.melds.some(m => m.type !== 'ankan'),
    Furiten: +(a.kind === 'claim' && e._isFuriten(p, e.waitsOf(p))),
  });
  return { counts, actions };
}

function match(a, b) {
  return ['type','tileId','kind'].every(k => a[k] === b[k]) &&
    ['open','riichi','shield'].every(k => !!a[k] === !!b[k]) &&
    String(a.tileIds) === String(b.tileIds);
}

// Snapshot before result_ready resets hands. A just-completed winner still
// participates in this payment; only previous winners are excluded.
function facts(e) {
  const r = e.state === 'result' ? e.result : null;
  const wins = r?.wins || [];
  const event = !r ? 0 : wins.length ? (wins[0].isTsumo ? 2 : 1) : r.nagashi.some(Boolean) ? 4 : 3;
  const f = {
    Event: event, Round: e.roundIdx, Dealer: e.dealer+1, Starter: e.firstDealer+1,
    First: wins.length ? wins[0].winner+1 : 0, Loser: (r?.loser ?? -1)+1,
    Winners: e.roundWins.length, Live: e.wall.live.length,
    Tenpai: 0, Noten: 0,
  };
  for (const i of seats) {
    const w = wins.find(win => win.winner === i);
    const player = e.players[i], n = i+1;
    f['Out'+n] = +(!!player.won && !w);
    if (wins.length) {
      f['Exposed'+n] = +player.melds.some(m => m.type !== 'ankan');
      f['Bonus'+n] = 0;
      for (const { key } of yaku) f[key+n] = 0;
      for (const y of w?.yaku || []) {
        if (y.isDora) f['Bonus'+n] += y.han;
        else f[y.key+n]++;
      }
    }
    f['Ready'+n] = +!!r?.tenpai?.[i];
    f['Flow'+n] = +!!r?.nagashi?.[i];
    f['Open'+n] = +!!(player.openRiichi && player.riichi);
    if (!player.won) f[f['Ready'+n] ? 'Tenpai' : 'Noten']++;
    const waits = w?.waits || r?.waits?.[i] || [];
    for (const j of seats) if (j !== i) {
      f['Match'+(j+1)+n] = +e.players[j].shields.some(s =>
        waits.some(t => t.type === s.tile.type && t.num === s.tile.num));
    }
  }
  return f;
}

function prompt(e, p, actions) {
  const v = e.getView(p);
  console.log('\n'+roundLabel(e.roundIdx), '親 P'+(e.dealer+1), '山', e.wall.live.length,
    '供託', e.kyoutaku, '表示牌', tiles(v.wall.dora));
  for (const u of v.players) {
    console.log(u.name, u.score, u.won ? '和了' : u.riichi ? '立直' : '',
      u.hand ? tiles(u.hand) : '赤背'+u.redBackCount, u.drawnTile ? '+'+tile(u.drawnTile) : u.drawnRedBack ? '+赤背' : '',
      '面子', u.melds.map(m => tiles(m.tiles)).join('/'), '河', tiles(u.discards.map(d => d.tile)),
      '盾', u.shields.map(s => s.redBack && !s.tile ? '赤背' : tile(s.tile)).join(' '),
      '待ち', tiles(u.waits), u.furiten ? 'フリテン' : '');
  }
  if (v.claim) console.log('P'+(v.claim.from+1), tile(v.claim.tile));
  console.log([...actions].map(([n,a]) => n+' '+a.label).join('  '));
}

async function run(auto, seed) {
  const lud = referee();
  const input = auto ? null : readline.createInterface({ input: process.stdin, output: process.stdout });
  const replies = input?.[Symbol.asyncIterator]();
  const e = new SuperChantaEngine(seats.map(i => 'P'+(i+1)), {
    random: createSeededRandom(seed), timeControl: false,
  });
  e._setTimer = () => {}; // Submit forced discards through Ludii as ordinary moves.
  e.start();
  let steps = 0;
  try {
    let state = await lud.send(111, { Stage:2, Actor:e.dealer+1, Starter:e.firstDealer+1,
      Round:0, Event:0, Declare:0, Bank:0, First:0, Delta1:0, Delta2:0, Delta3:0, Delta4:0 });
    while (!state.end) {
      const p = state.actor;
      const { counts, actions } = choices(e, p);
      const { legal } = await lud.send(-1, counts);
      assert.deepEqual(legal.sort((a,b) => a-b), [...actions.keys()]);
      let site;
      if (input && p === 0 && actions.size > 1) {
        prompt(e, p, actions);
        do {
          process.stdout.write('番号（q で終了）> ');
          const {done, value} = await replies.next();
          if (done || value.trim() === 'q') return;
          const reply = value.trim();
          site = /^\d+$/.test(reply) ? Number(reply) : -1;
        } while (!legal.includes(site));
      } else {
        const ai = legal.length === 1 ? actions.get(legal[0]).move : decide(e, p);
        site = legal.find(k => match(actions.get(k).move, ai));
        assert.notEqual(site, undefined, JSON.stringify(ai));
      }
      await lud.send(site);
      const {move} = actions.get(site);
      const res = e.handleAction(p, move);
      assert(res.ok, res.error);
      const f = facts(e);
      const r = e.state === 'result' ? e.result : null;
      if (r?.wins) {
        await lud.send(112, f);
        await lud.send(110);
      } else await lud.send(110, f);
      if (r) for (const i of seats) e.handleAction(i, {type:'result_ready'});
      const next = seats.find(i => e.getActions(i)) ?? 0;
      state = await lud.send(111, { Actor:next+1 });
      steps++;
      if (state.end) {
        const order = [...seats].sort((a,b) => state.scores[b]-state.scores[a]);
        assert.deepEqual(order, e.gameResult.ranking.map(x => x.player));
        state.scores = state.scores.map(x => Math.ceil(x/4) || 0);
      }
      const expected = state.end ? e.scores : r ? r.scoresAfter : e.scores.map((score,i) =>
        score - (e.players[i].riichiPending ? 1000 : 0));
      assert.deepEqual(state.scores, expected, '精算不一致 '+JSON.stringify({steps, f, state, expected}));
      assert.equal(state.end, e.state === 'game_over');
      if (!state.end) {
        assert.equal(state.actor, next);
        assert.equal(state.resume, !!r?.continues);
      }
      if (r) console.log(r.roundLabel, r.wins?.map(w => 'P'+(w.winner+1)+' '+w.yaku.map(y=>y.name).join('・')).join(' / ') || '流局',
        state.scores.join(' '), state.end ? '終局' : state.resume ? '続行' : '局終了');
    }
    console.log('検証完了', steps, '手', e.gameResult.ranking.map(r => r.name+' '+r.score).join(' / '));
  } finally {
    input?.close();
    lud.close();
  }
}

if (require.main === module) {
  const seed = Number(process.argv.find(x => x.startsWith('--seed='))?.slice(7) || Date.now());
  console.log('seed', seed, 'Ludii を起動中');
  run(process.argv.includes('--auto'), seed).catch(e => { console.error(e); process.exitCode = 1; });
}
module.exports = { referee, choices, facts };
