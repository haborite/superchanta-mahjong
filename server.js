'use strict';
const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const { SuperChantaRoom } = require('./src/game/room');

const training = process.argv.includes('--training');
const port = Number(process.env.PORT ?? (training ? 8793 : 8791));
const host = training ? (process.env.TRAINING_HOST || '127.0.0.1') : undefined;
const roomTtl = Number(process.env.ROOM_TTL_MS ?? (training ? 60000 : 1800000));
if (!Number.isInteger(roomTtl) || roomTtl < 1 || roomTtl > 2147483647) {
  throw Error('ROOM_TTL_MS must be a positive 32-bit timer delay');
}
const rooms = new Map();
const protocol = {
  gameType: 'superchanta', version: 1, training, websocketPath: '/',
  documentation: '/api/v1/protocol', example: '/api/v1/selfplay.py',
  roomTtlMs: roomTtl,
};

function disposeRoom(room) {
  clearTimeout(room.expiry);
  rooms.delete(room.id);
  room.dispose();
  for (const slot of room.slots) {
    if (slot?.ws?.readyState === WebSocket.OPEN) slot.ws.close(1000, 'room_closed');
  }
}

function expireIfEmpty(room) {
  if (room.slots.some(s => s && !s.isNpc && s.connected)) return;
  room.expiry = setTimeout(() => disposeRoom(room), roomTtl);
  room.expiry.unref();
}

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

app.get('/api/v1', (req, res) => res.json(protocol));
app.get('/api/v1/protocol', (req, res) => res.type('text/plain').sendFile(path.join(__dirname, 'docs/websocket.md')));
app.get('/api/v1/selfplay.py', (req, res) => res.type('text/plain').sendFile(path.join(__dirname, 'examples/selfplay.py')));
if (training) {
  app.get('/', (req, res) => res.json(protocol));
} else {
  app.use(express.static(path.join(__dirname, 'public')));
  app.get(['/superchanta', '/superchanta/'], (req, res) => {
    const q = req.originalUrl.indexOf('?');
    res.redirect(301, '/' + (q >= 0 ? req.originalUrl.slice(q) : ''));
  });
}

wss.on('connection', ws => {
  let room = null;
  let playerIdx = null;
  const send = data => ws.send(JSON.stringify(data));
  const error = (code, message) => send({ type: 'error', code, message });
  ws.on('error', () => ws.terminate());
  ws.on('message', raw => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return error('invalid_json', 'JSONを解釈できません'); }
    if (!msg || typeof msg.type !== 'string') return error('invalid_message', 'type が必要です');
    if (room && (rooms.get(room.id) !== room || room.slots[playerIdx]?.ws !== ws)) {
      return error('session_replaced', '接続が更新されました');
    }
    if (['create_room', 'join_room', 'reconnect_room'].includes(msg.type)) {
      if (room) return error('already_joined', 'すでに入室しています');
      const id = String(msg.roomId || '').trim().toUpperCase();
      if (msg.type === 'reconnect_room') {
        const existing = rooms.get(id);
        const idx = Number(msg.playerIdx);
        if (!existing || !Number.isInteger(idx) || !existing.reconnect(idx, msg.reconnectToken, ws)) {
          return error('reconnect_failed', '再接続に失敗しました');
        }
        room = existing;
        clearTimeout(room.expiry);
        playerIdx = idx;
        send({ type: 'room_rejoined', gameType: room.gameType, training, roomId: id, playerIdx, settings: room.settings });
        return;
      }
      const create = msg.type === 'create_room';
      if (create) {
        if ((msg.training ?? false) !== training) {
          return error('mode_mismatch', '接続先の学習モードを確認してください');
        }
        let newId;
        do { newId = uuidv4().slice(0, 6).toUpperCase(); } while (rooms.has(newId));
        room = new SuperChantaRoom(newId, normalizePlayerName(msg.playerName, '東家'), msg.settings, training);
        room.setHostWs(ws);
        rooms.set(newId, room);
        playerIdx = 0;
      } else {
        const existing = rooms.get(id);
        if (!existing) return error('room_not_found', '部屋が見つかりません');
        if (existing.isFull) return error('room_full', '満員です');
        const idx = existing.addHuman(normalizePlayerName(msg.playerName, 'Player'+existing.playerCount), ws);
        if (idx === null) return error('join_failed', '参加できません');
        room = existing;
        clearTimeout(room.expiry);
        playerIdx = idx;
      }
      const slot = room.slots[playerIdx];
      send({
        type: create ? 'room_created' : 'room_joined', gameType: room.gameType, training,
        roomId: room.id, playerIdx, playerName: slot.name,
        reconnectToken: slot.reconnectToken, settings: room.settings,
      });
      if (!create) {
        for (const other of room.slots) {
          if (other !== slot && other?.ws?.readyState === WebSocket.OPEN) {
            other.ws.send(JSON.stringify({ type: 'player_joined', playerIdx, name: slot.name }));
          }
        }
      }
      room.broadcastLobby();
      return;
    }
    if (!room) return error('not_joined', '先に入室してください');
    if (msg.type === 'close_room' && training) {
      if (playerIdx !== 0) return error('host_only', 'ホスト専用の操作です');
      if (room.gameId && msg.gameId !== room.gameId) return error('stale_game', '対局IDが一致しません');
      send({ type: 'room_closed', roomId: room.id });
      disposeRoom(room);
      return;
    }
    room.handlePlayerAction(playerIdx, msg);
  });

  ws.on('close', () => {
    if (room && rooms.get(room.id) === room && room.slots[playerIdx]?.ws === ws) {
      room.disconnect(playerIdx);
      expireIfEmpty(room);
    }
  });
});

function normalizePlayerName(value, fallback) {
  return String(value || '').trim().slice(0, 12) || fallback;
}

server.listen(port, host, () => {
  console.log(`スーパーチャンタ麻雀${training ? '学習' : ''}サーバー起動: http://${host || 'localhost'}:${server.address().port}`);
});
if (!training) {
  const ai = require('./src/ai');
  if (ai.enabled()) ai.warmup();
  else console.log('[ai] disabled: NPC seats use the rule-based NPC');
}
