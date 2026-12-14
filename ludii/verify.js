'use strict';
// Run these cross-checks explicitly with a Ludii jar. npm test needs no JDK.
const assert = require('node:assert/strict');
const { YAKU_DEFS } = require('../src/game/yaku-table');
const { simpleLimitInfo } = require('../src/game/evaluator');
const { referee, facts } = require('./play');

async function verify() {
  const lud = referee();
  try {
    let state = await lud.send(111, { Stage:2, Actor:1, Starter:1, Round:0, Event:0,
      Declare:0, Bank:0, First:0, Delta1:0, Delta2:0, Delta3:0, Delta4:0 });
    const query = async vars => (await lud.send(-1, vars)).legal;
    const common = { Response:0, Locked:0, HasShield:0, Live:4, Called:0, Kans:4,
      Discard:1, Shield:1, Riichi:1, OpenRiichi:1, Ankan:1, Kakan:1, Tsumo:0 };
    assert.deepEqual(await query(common), [0,14,28,56,84,88]);
    assert.deepEqual(await query({Live:3, HasShield:1, Kans:5}), [0]);
    assert.deepEqual(await query({Response:2, Ron:1, Pass:1, Furiten:0}), [93,94]);
    assert.deepEqual(await query({Response:3}), [93]); // concealed kan
    assert.deepEqual(await query({Response:1, Furiten:1}), [93]);

    // Keep the same Ludii context and compare deltas, never injecting scores.
    const players = [0,1,2,3].map(() => ({ melds:[], shields:[] }));
    const win = (winner, yaku, isTsumo=false) => ({winner, isTsumo, yaku, waits:[]});
    async function settle(wins, extra = {}, site = 0) {
      const before = state.scores;
      await lud.send(site, common);
      const f = facts({state:'result', result:{wins,loser:0}, players, firstDealer:0,
        dealer:0, roundIdx:0, roundWins:wins, wall:{live:[1]}});
      await lud.send(112, {...f,...extra});
      await lud.send(110);
      state = await lud.send(111, {Actor:1});
      assert(!state.end);
      return state.scores.map((x,i) => x-before[i]);
    }

    let checked = 0;
    for (const y of YAKU_DEFS.filter(x => x.enabled !== false)) {
      for (const side of ['closed','open']) {
        const n = y[side];
        if (!n) continue;
        const pay = 4 * (y.kind === 'yakuman' ? 8000*n : simpleLimitInfo(n).base);
        assert.deepEqual(await settle([win(1,[y])], {Exposed2:+(side==='open')}),
          [-pay,pay,0,0], y.key+' '+side);
        checked++;
      }
    }
    const four = win(1,[{key:'chanta'}],true);
    assert.deepEqual(await settle([four],{Match12:1}), [0,4000,-2000,-2000]);
    assert(state.resume);
    assert.deepEqual(await settle([four],{Match12:1, Open2:1}), [-4000,8000,-2000,-2000]);
    assert(!state.resume);
    assert.deepEqual(await settle([four],{Out1:1,Winners:2}), [0,4000,-2000,-2000]);
    assert(!state.resume);
    // Declaration tile double ron: 1000 deposit to nearest winner only.
    assert.deepEqual(await settle([win(1,[{key:'pinfu'}]),win(2,[{key:'chiitoitsu'}])],{},28),
      [-4000,2000,2000,0]);
    assert(!state.resume);
    assert.deepEqual(await settle([win(1,[{key:'chiitoitsu'},{key:'sanshokuDoushi'},
      {key:'sanshokuDoutsui'},{isDora:true,han:12}])]), [-32000,32000,0,0]);
    assert.deepEqual(await settle([win(1,[{key:'daisuushii'},{key:'tsuuiisou'}])]),
      [-96000,96000,0,0]);
    console.log(checked+'通りの役・翻数、応答制限、盾、供託、局続行、役満を検証しました。');
  } finally { lud.close(); }
}
verify().catch(e => { console.error(e); process.exitCode = 1; });
