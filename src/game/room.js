'use strict';
// スーパーチャンタ麻雀の部屋（4人）。各クライアントには、その人から見える情報だけを送る。

const { v4: uuidv4 } = require('uuid');
const { sanitizeDora, SuperChantaEngine, ABORTIVE_DRAW_KEYS } = require('./engine');
const { randomInt } = require('node:crypto');
const { createSeededRandom } = require('../util/seeded-random');
const { legalActions } = require('./training');
const { decide } = require('./npc');
const ai = require('../ai');
const { SCORING_MODES } = require('./evaluator');
const { sanitizeYakuTable, YAKU_DEFS, defaultYakuTable } = require('./yaku-table');

const SEATS = 4;
const NPC_NAMES = ['超帯AI', '么九AI', '純全AI', '混全AI'];
const NPC_DELAY_MS = 600;

const STANDARD_SEC_OPTIONS = [3, 5, 10, 15, 20, 30, 60];
const RESERVE_SEC_OPTIONS = [0, 5, 10, 20, 30, 60, 120];
const DEFAULT_TIME = { unlimited: false, standardSec: 10, reserveSec: 60 };
const SHIELD_SLOT_OPTIONS = [0, 1, 2, 3, 4];
const DEFAULT_SHIELD_SLOTS = 1;
const DEFAULT_RED_DORA = { three: true, five: false, seven: true, redBack: true };
const RED_DORA_NUMBERS = { three: 3, five: 5, seven: 7 };
// 和了者の合計取得点がこれに満たなければ局を続ける（0 = 続けない）／一局で和了できる最大人数
const MIN_WIN_TOTAL_OPTIONS = [0, 1000, 2000, 3900, 5200, 8000, 12000, 16000, 24000, 32000];
const MAX_WINNERS_OPTIONS = [1, 2, 3];
const DEFAULT_CONTINUATION = { minWinTotal: 8000, maxWinners: 2 };
// 二家和・三家和を認めるか（認めないとき二家和は頭ハネ、三家和は途中流局）
const DEFAULT_RON = { double: true, triple: true };
// 途中流局（九種九牌・四風連打・四家立直・四開槓）を採用するか。初期値はすべてなし
const DEFAULT_ABORTIVE_DRAWS = Object.fromEntries(ABORTIVE_DRAW_KEYS.map(k => [k, false]));

// 点数計算: simple = 簡素化方式（符計算なし・本場の加算なし。初期値）、standard = 慣用方式（符計算あり）
const DEFAULT_SCORING = 'simple';

function sanitizeAbortiveDraws(settings) {
  const raw = settings.abortiveDraws || {};
  const out = {};
  for (const k of ABORTIVE_DRAW_KEYS) {
    let v = raw[k];
    if (k === 'suukaikan' && typeof v !== 'boolean') v = settings.suukaikan; // 旧形式の設定
    out[k] = typeof v === 'boolean' ? v : DEFAULT_ABORTIVE_DRAWS[k];
  }
  return out;
}

function sanitizeRedDora(raw) {
  const out = {};
  for (const k of Object.keys(DEFAULT_RED_DORA)) {
    out[k] = raw && typeof raw[k] === 'boolean' ? raw[k] : DEFAULT_RED_DORA[k];
  }
  return out;
}

function sanitizeSuperChantaSettings(settings = {}) {
  const time = settings.time || {};
  const standardSec = Number(time.standardSec);
  const reserveSec = Number(time.reserveSec);
  const slots = Number(settings.shieldSlots);
  const cont = settings.continuation || {};
  const minWinTotal = Number(cont.minWinTotal);
  const maxWinners = Number(cont.maxWinners);
  const ron = settings.ron || {};
  return {
    continuation: {
      minWinTotal: MIN_WIN_TOTAL_OPTIONS.includes(minWinTotal) ? minWinTotal : DEFAULT_CONTINUATION.minWinTotal,
      maxWinners: MAX_WINNERS_OPTIONS.includes(maxWinners) ? maxWinners : DEFAULT_CONTINUATION.maxWinners,
    },
    ron: {
      double: typeof ron.double === 'boolean' ? ron.double : DEFAULT_RON.double,
      triple: typeof ron.triple === 'boolean' ? ron.triple : DEFAULT_RON.triple,
    },
    abortiveDraws: sanitizeAbortiveDraws(settings),
    scoring: SCORING_MODES.includes(settings.scoring) ? settings.scoring : DEFAULT_SCORING,
    shieldSlots: SHIELD_SLOT_OPTIONS.includes(slots) ? slots : DEFAULT_SHIELD_SLOTS,
    shieldOrientation: settings.shieldOrientation === 'front' ? 'front' : 'back',
    yakuTable: sanitizeYakuTable(settings.yakuTable),
    redDora: sanitizeRedDora(settings.redDora),
    dora: sanitizeDora(settings.dora),
    time: {
      unlimited: time.unlimited === true,
      standardSec: STANDARD_SEC_OPTIONS.includes(standardSec) ? standardSec : DEFAULT_TIME.standardSec,
      reserveSec: RESERVE_SEC_OPTIONS.includes(reserveSec) ? reserveSec : DEFAULT_TIME.reserveSec,
    },
  };
}

function engineSettings(settings) {
  const t = settings.time;
  const base = {
    shieldSlots: settings.shieldSlots,
    shieldOrientation: settings.shieldOrientation,
    yakuTable: settings.yakuTable,
    redDoraNumbers: Object.keys(RED_DORA_NUMBERS).filter(k => settings.redDora[k]).map(k => RED_DORA_NUMBERS[k]),
    redBack: settings.redDora.redBack,
    dora: settings.dora,
    minWinTotal: settings.continuation.minWinTotal,
    maxWinners: settings.continuation.maxWinners,
    doubleRon: settings.ron.double,
    tripleRon: settings.ron.triple,
    abortiveDraws: { ...settings.abortiveDraws },
    scoring: settings.scoring,
  };
  if (t.unlimited) return { ...base, timeControl: false };
  return { ...base, timeControl: true, standardMs: t.standardSec * 1000, reserveMs: t.reserveSec * 1000 };
}

class SuperChantaRoom {
  constructor(roomId, hostName, settings = {}, training = false) {
    this.training = training;
    this.gameId = null;
    this.id = roomId;
    this.gameType = 'superchanta';
    this.settings = this._settings(settings);
    this.slots = [
      { name: hostName, ws: null, isNpc: false, idx: 0, connected: false, reconnectToken: uuidv4() },
      null, null, null,
    ];
    this.game = null;
    this._flushScheduled = false;
    this._npcTimers = {};
  }

  get seatCount() { return SEATS; }
  get playerCount() { return this.slots.filter(Boolean).length; }
  get isFull() { return this.playerCount === SEATS; }

  setHostWs(ws) {
    this.slots[0].ws = ws;
    this.slots[0].connected = true;
  }

  addHuman(name, ws) {
    if (this.game) return null;
    const idx = this.slots.findIndex(s => s === null);
    if (idx === -1) return null;
    this.slots[idx] = { name, ws, isNpc: false, idx, connected: true, reconnectToken: uuidv4() };
    return idx;
  }

  fillWithNpcs() {
    for (let i = 0; i < SEATS; i++) {
      if (!this.slots[i]) this.slots[i] = { name: NPC_NAMES[i], ws: null, isNpc: true, idx: i, connected: true };
    }
  }

  _settings(raw) {
    const settings = sanitizeSuperChantaSettings(raw || {});
    if (this.training) settings.time.unlimited = true;
    return settings;
  }

  dispose() {
    for (const t of Object.values(this._npcTimers)) {
      if (this.training) clearImmediate(t.timer);
      else clearTimeout(t.timer);
    }
    this._npcTimers = {};
    if (this.game) this.game.dispose();
    this.game = null;
    this.gameId = null;
  }

  startGame(seed, reset = false) {
    if (this.inGame && !(this.training && reset)) return false;
    this.dispose();
    if (!this.isFull) this.fillWithNpcs();
    const options = engineSettings(this.settings);
    if (this.training) {
      this.seed = seed ?? randomInt(1, 0x100000000);
      options.random = createSeededRandom(this.seed);
      options.autoDiscardDelayMs = 0;
    }
    this.gameId = uuidv4();
    this.game = new SuperChantaEngine(this.slots.map(s => s.name), options);
    if (this.training) this.game.paifu.seed = this.seed;
    this.game.onUpdate = () => this._scheduleFlush();
    this.game.start();
    return true;
  }

  get inGame() { return !!this.game && this.game.state !== 'game_over'; }

  handlePlayerAction(playerIdx, action) {
    const error = (code, message) => this._send(playerIdx, {
      type: 'error', code, message, gameId: this.gameId, promptSeq: this.game?.promptSeq,
    });
    const control = ['start_game', 'restart', 'reset', 'back_to_room', 'update_settings'].includes(action.type);
    if (control && playerIdx !== 0) return error('host_only', 'ホスト専用の操作です');
    if (!this.training && (action.seed !== undefined || action.type === 'reset')) {
      return error('training_only', '学習サーバー専用の操作です');
    }
    if (action.type === 'start_game' || action.type === 'restart' || action.type === 'reset') {
      if (action.seed !== undefined && (!Number.isInteger(action.seed) || action.seed < 1 || action.seed > 0xffffffff)) {
        return error('invalid_seed', 'seed は1〜4294967295の整数です');
      }
      if (action.type === 'start_game') {
        if (this.inGame || (this.training && this.game)) return error('invalid_state', '対局はすでに開始されています');
      } else {
        if (!this.game || (action.type === 'restart' && this.inGame)) return error('invalid_state', '再戦できません');
        if ((this.training || action.gameId !== undefined) && action.gameId !== this.gameId) {
          return error('stale_game', '対局IDが一致しません');
        }
      }
      this.startGame(action.seed, action.type === 'reset');
      return;
    }
    if (action && action.type === 'update_settings') {
      if (this.inGame) return error('invalid_state', '対局中です');
      this.settings = this._settings(action.settings);
      this.broadcastLobby();
      return;
    }
    if (!this.game) return error('invalid_state', '対局がありません');
    if ((this.training || action.gameId !== undefined) && action.gameId !== this.gameId) {
      return error('stale_game', '対局IDが一致しません');
    }
    if (action.type === 'get_paifu') {
      if (this.inGame) return error('invalid_state', '牌譜は終局後に取得できます');
      return this._send(playerIdx, { type: 'paifu', gameId: this.gameId, you: playerIdx, paifu: this.game.paifu });
    }
    if (action.type === 'back_to_room') {
      if (this.inGame) return error('invalid_state', '対局中です');
      this.dispose();
      this.slots = this.slots.map(slot => (slot && slot.isNpc ? null : slot));
      this.broadcastLobby();
      return;
    }
    if ((this.training || action.promptSeq !== undefined) && action.promptSeq !== this.game.promptSeq) {
      return error('stale_prompt', '行動要求が更新されています');
    }
    if (this.training) {
      const options = this.game.getActions(playerIdx);
      if (!options || options.auto) return error('not_requested', '応答待ちではありません');
      if ((options.kind === 'result') !== (action.type === 'result_ready')) {
        return error('invalid_action', '現在の行動要求と一致しません');
      }
    }
    const res = this.game.handleAction(playerIdx, action);
    if (!res.ok) error('invalid_action', res.error);
  }

  reconnect(playerIdx, reconnectToken, ws) {
    const slot = this.slots[playerIdx];
    if (!slot || slot.isNpc || slot.reconnectToken !== reconnectToken) return false;
    slot.ws = ws;
    slot.connected = true;
    if (this.game) this._send(playerIdx, this._stateMessage(playerIdx));
    else this._send(playerIdx, this.lobbyMessage());
    this._scheduleFlush();
    return true;
  }

  disconnect(playerIdx) {
    const slot = this.slots[playerIdx];
    if (!slot) return;
    slot.connected = false;
    slot.ws = null;
    // 切断中の人のせいで局の結果画面が止まらないようにする
    if (this.game && this.game.state === 'result') this.game.handleAction(playerIdx, { type: 'result_ready' });
    this._scheduleFlush();
  }

  lobbyMessage() {
    return {
      type: 'lobby', training: this.training,
      roomId: this.id,
      settings: this.settings,
      yakuDefs: YAKU_DEFS,
      defaultYakuTable: defaultYakuTable(),
      players: this.slots.map(s => s && { name: s.name, isNpc: s.isNpc }),
    };
  }

  broadcastLobby() {
    for (let i = 0; i < SEATS; i++) this._send(i, this.lobbyMessage());
  }

  _scheduleFlush() {
    if (this._flushScheduled) return;
    this._flushScheduled = true;
    setImmediate(() => {
      this._flushScheduled = false;
      this._flush();
    });
  }

  _flush() {
    if (!this.game) return;
    for (let i = 0; i < SEATS; i++) {
      const slot = this.slots[i];
      if (!slot) continue;
      if (slot.isNpc) this._driveNpc(i);
      else if (slot.connected) this._send(i, this._stateMessage(i));
      else if (this.game.state === 'result') this.game.handleAction(i, { type: 'result_ready' });
    }
  }

  _stateMessage(i) {
    const view = this.game.getView(i);
    if (this.training) {
      view.legalActions = legalActions(view.actions);
      delete view.yakuTable; // Already sent in the lobby.
      if (view.state === 'game_over') view.seed = this.seed;
    }
    return {
      type: 'state',
      roomId: this.id,
      gameId: this.gameId, training: this.training, view,
      connected: this.slots.map(s => !!(s && (s.isNpc || s.connected))),
      isNpc: this.slots.map(s => !!(s && s.isNpc)),
    };
  }

  _driveNpc(i) {
    const game = this.game;
    const actions = game.getActions(i);
    if (!actions || actions.auto) return;
    const seq = game.promptSeq;
    const key = `${i}:${seq}`;
    if (this._npcTimers[i] && this._npcTimers[i].key === key) return;
    if (this._npcTimers[i]) clearTimeout(this._npcTimers[i].timer);
    const stale = () => this.game !== game || game.promptSeq !== seq;
    // Outside training, the trained model plays the NPC seats; it thinks during the display delay.
    let aiChoice = null;
    if (!this.training && actions.kind !== 'result' && ai.enabled()) {
      aiChoice = ai.decide(game, i);
      aiChoice.catch(() => {});
    }
    const act = async () => {
      delete this._npcTimers[i];
      if (stale()) return;
      let action;
      if (aiChoice) {
        try {
          action = await aiChoice;
        } catch (e) {
          console.error('[superchanta] ai decide failed, using the rule-based NPC:', e.message);
        }
        if (stale()) return;
      }
      try {
        if (!action) action = decide(game, i);
      } catch (e) {
        console.error('[superchanta] npc decide failed', e);
      }
      const fallback = () => {
        const a = game.getActions(i);
        if (a && a.kind === 'turn') game.handleAction(i, { type: 'discard', tileId: a.discardable[a.discardable.length - 1] });
        else if (a && a.kind === 'claim') game.handleAction(i, { type: 'pass' });
        else if (a && a.kind === 'result') game.handleAction(i, { type: 'result_ready' });
      };
      if (!action) { fallback(); return; }
      const res = game.handleAction(i, action);
      if (!res.ok) {
        console.error('[superchanta] npc action rejected', action, res.error);
        fallback();
      }
    };
    const timer = this.training ? setImmediate(act)
      : setTimeout(act, actions.kind === 'result' ? 200 : NPC_DELAY_MS + Math.random() * 400);
    this._npcTimers[i] = { key, timer };
  }

  _send(i, msg) {
    const slot = this.slots[i];
    if (!slot || slot.isNpc || !slot.ws || slot.ws.readyState !== 1) return;
    try { slot.ws.send(JSON.stringify(msg)); } catch (_) { /* ignore */ }
  }
}

module.exports = {
  SuperChantaRoom,
  sanitizeSuperChantaSettings,
  STANDARD_SEC_OPTIONS,
  RESERVE_SEC_OPTIONS,
  SHIELD_SLOT_OPTIONS,
  MIN_WIN_TOTAL_OPTIONS,
  MAX_WINNERS_OPTIONS,
};
