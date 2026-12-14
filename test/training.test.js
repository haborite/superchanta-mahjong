'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const WebSocket = require('ws');
const { SuperChantaRoom } = require('../src/game/room');
const { legalActions } = require('../src/game/training');

async function launch(t, training = true, ttl = 60000) {
  const server = spawn(process.execPath, [require.resolve('../server'), ...(training ? ['--training'] : [])], {
    env: { ...process.env, PORT: '0', TRAINING_HOST: '127.0.0.1', ROOM_TTL_MS: String(ttl) },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  t.after(() => server.kill());
  const [line] = await once(server.stdout, 'data');
  const port = String(line).match(/:(\d+)\s*$/)[1];
  const base = 'http://127.0.0.1:' + port;
  const info = await (await fetch(base + '/api/v1')).json();
  assert.equal(info.training, training);
  assert.equal(info.version, 1);
  for (const file of [info.documentation, info.example]) assert.equal((await fetch(base + file)).status, 200);
  return async function connect() {
    const socket = new WebSocket(base.replace('http:', 'ws:'));
    t.after(() => socket.terminate());
    const queue = [];
    socket.on('message', data => queue.push(JSON.parse(data)));
    await once(socket, 'open');
    return {
      socket,
      send: msg => socket.send(JSON.stringify(msg)),
      async read(type) {
        for (;;) {
          if (!queue.length) await once(socket, 'message', { signal: AbortSignal.timeout(5000) });
          const msg = queue.shift();
          if (msg.type === type) return msg;
          assert.notEqual(msg.type, 'error', JSON.stringify(msg));
        }
      },
    };
  };
}

test('通常サーバーは学習機能を拒否し、従来のクライアントで対局可能', async t => {
  const connect = await launch(t, false);
  const host = await connect();
  host.send({type:'create_room', training:true});
  assert.equal((await host.read('error')).code, 'mode_mismatch');
  host.send({type:'create_room'});
  await host.read('room_created');
  host.send({type:'start_game', seed:7});
  assert.equal((await host.read('error')).code, 'training_only');
  host.send({type:'start_game'});
  const msg = await host.read('state');
  assert.equal(msg.view.timeSettings.unlimited, false);
  assert.equal(msg.view.legalActions, undefined);
});

test('学習用WSで配牌再現、再接続、古い要求と二重打牌の拒否、部屋破棄', async t => {
  const connect = await launch(t);
  const host = await connect();
  host.send({type:'create_room', training:true});
  const created = await host.read('room_created');
  const { roomId, reconnectToken } = created;
  assert.equal(created.settings.time.unlimited, true);
  const clients = [host];
  for (let i=1; i<4; i++) {
    const c = await connect();
    c.send({type:'join_room', roomId});
    assert.equal((await c.read('room_joined')).playerIdx, i);
    clients.push(c);
  }
  host.send({type:'start_game', seed:0});
  assert.equal((await host.read('error')).code, 'invalid_seed');
  host.send({type:'start_game', seed:7});
  const first = await host.read('state');
  assert.equal(first.view.you, first.view.dealer);
  assert.equal(first.view.seed, undefined);
  assert.equal(first.view.players[1].hand, null);
  const action = first.view.legalActions.find(a=>a.type==='discard');
  const command = {...action, gameId:first.gameId, promptSeq:first.view.promptSeq};
  host.send({type:'get_paifu', gameId:first.gameId});
  assert.equal((await host.read('error')).code, 'invalid_state');
  host.send({...command, promptSeq:0});
  assert.equal((await host.read('error')).code, 'stale_prompt');
  host.send(command);
  host.send(command);
  assert.equal((await host.read('error')).code, 'stale_prompt');
  host.send({type:'reset', gameId:first.gameId, seed:7});
  let second;
  do { second = await host.read('state'); } while (second.gameId === first.gameId);
  assert.notEqual(second.gameId, first.gameId);
  assert.deepEqual(second.view.players, first.view.players);
  assert.deepEqual(second.view.legalActions, first.view.legalActions);
  host.send(command);
  assert.equal((await host.read('error')).code, 'stale_game');
  const replacement = await connect();
  replacement.send({type:'reconnect_room', roomId, playerIdx:0, reconnectToken});
  assert.equal((await replacement.read('state')).gameId, second.gameId);
  await replacement.read('room_rejoined');
  host.send({...command, gameId:second.gameId});
  assert.equal((await host.read('error')).code, 'session_replaced');
  host.socket.close();
  replacement.send({type:'close_room', gameId:second.gameId});
  await replacement.read('room_closed');
  const other = await connect();
  other.send({type:'join_room', roomId});
  assert.equal((await other.read('error')).code, 'room_not_found');
});

test('全クライアント切断後の部屋は期限が過ぎると回収', async t => {
  const connect = await launch(t, true, 40);
  const host = await connect();
  host.send({type:'create_room', training:true});
  const {roomId} = await host.read('room_created');
  host.socket.close();
  await once(host.socket, 'close');
  await delay(120);
  const other = await connect();
  other.send({type:'join_room', roomId});
  assert.equal((await other.read('error')).code, 'room_not_found');
});

test('同じシードと選択列でNPC戦の終局・牌譜を再現して再戦できる', async t => {
  const room = new SuperChantaRoom('SAMPLE','Agent',{},true);
  t.after(() => room.dispose());
  let finish, fail;
  let last;
  const completed = new Promise((resolve,reject) => {finish=resolve; fail=reject;});
  const timer = setTimeout(()=>fail(Error('対局が停止しました')), 30000);
  t.after(()=>clearTimeout(timer));
  const records = [];
  room.setHostWs({readyState:1, send:raw => {
    const m = JSON.parse(raw);
    if (m.type === 'error') return fail(Error(m.message));
    if (m.type === 'paifu') {
      records.push(m.paifu);
      if (records.length === 2) return finish();
      setImmediate(()=>room.handlePlayerAction(0,{type:'restart',gameId:m.gameId,seed:7}));
      return;
    }
    const v = m.view;
    const key = m.gameId+':'+v.promptSeq;
    if (last === key) return;
    const next = v.state === 'game_over' ? {type:'get_paifu'} :
      v.legalActions.find(a=>['tsumo','ron','pass','result_ready'].includes(a.type)) ||
      v.legalActions.find(a=>a.type==='discard');
    if (!next) return;
    last = key;
    setImmediate(()=>room.handlePlayerAction(0,{...next,gameId:m.gameId,promptSeq:v.promptSeq}));
  }});
  room.handlePlayerAction(0,{type:'start_game',seed:7});
  await completed;
  assert.equal(records[0].seed, 7);
  assert.ok(records[0].gameResult);
  assert.deepEqual(records[0],records[1]);
});

test('学習用の合法手には赤牌選択・立直盾・見送り・槓が含まれる', () => {
  const a = legalActions({kind:'turn',discardable:[1],riichiDiscards:[1],shield:true,ankan:['1m'],kakan:[2]});
  assert.equal(a.length,8);
  assert(a.some(m=>m.shield && m.riichi && m.open));
  const claim = legalActions({kind:'claim',ron:true,pon:[[1,2],[1,3]],chi:[],minkan:[[1,2,3]]});
  assert.deepEqual(claim.map(c=>c.type),['pass','ron','pon','pon','minkan']);
  assert.deepEqual(legalActions({kind:'turn',auto:true}),[]);
});
