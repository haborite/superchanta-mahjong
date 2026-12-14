/* スーパーチャンタ麻雀 client */
'use strict';

(() => {
  // ------------------------------------------------------------------ helpers
  const $ = id => document.getElementById(id);
  const HONOR_SVG = ['Ton', 'Nan', 'Shaa', 'Pei', 'Haku', 'Hatsu', 'Chun'];
  const SUIT_PREFIX = { m: 'Man', p: 'Pin', s: 'Sou' };
  const SUIT_LABEL = { m: '萬', p: '筒', s: '索' };
  const HONOR_LABEL = ['東', '南', '西', '北', '白', '發', '中'];
  const WIND = ['', '東', '南', '西', '北'];
  const SESSION_KEY = 'superchanta-session-v1';
  const PREF_KEY = 'superchanta-prefs-v1';
  // 役の構成・初期翻数を変えたら上げる。保存済みの役テーブルが古い版なら使わず、初期値で部屋を作る
  const YAKU_TABLE_VERSION = 2;
  const audio = window.gameAudio || { play() {}, unlock() {}, toggleMute() {}, settings: { muted: false } };

  function tileSvg(t) {
    if (t.type === 'z') return `/images/tiles/${HONOR_SVG[t.num - 1]}.svg`;
    return `/images/tiles/${SUIT_PREFIX[t.type]}${t.num}${t.isRedDora ? '-Dora' : ''}.svg`;
  }
  function tileLabel(t) {
    if (t.type === 'z') return HONOR_LABEL[t.num - 1];
    return `${t.isRedDora ? '赤' : ''}${t.num}${SUIT_LABEL[t.type]}`;
  }
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function tileEl(t, opts = {}) {
    const d = el('div', 'tile');
    if (opts.cls) d.className += ' ' + opts.cls;
    if (opts.sideways) d.classList.add('sideways');
    const img = document.createElement('img');
    img.draggable = false;
    if (!t) {
      d.classList.add('back');
      if (opts.redBack) {
        d.classList.add('red-back');
        d.setAttribute('role', 'img');
        d.setAttribute('aria-label', '赤背ドラ');
      }
      img.src = '/images/tiles/Back.svg';
      img.alt = '';
    } else {
      if (t.isRedDora) d.classList.add('red-dora');
      if (t.id != null) d.dataset.tid = String(t.id);
      img.src = tileSvg(t);
      img.alt = tileLabel(t);
      d.title = tileLabel(t);
    }
    d.appendChild(img);
    if (opts.tag) d.appendChild(el('span', 'tag', opts.tag));
    if (opts.onClick) {
      d.classList.add('clickable');
      d.addEventListener('click', opts.onClick);
    }
    return d;
  }
  function tileRow(tiles, cls = '') {
    const r = el('span', 'tile-row ' + cls);
    for (const t of tiles) r.appendChild(tileEl(t));
    return r;
  }
  function fmt(n) { return n.toLocaleString('ja-JP'); }
  function signed(n) { return n > 0 ? `+${fmt(n)}` : n < 0 ? `−${fmt(-n)}` : '±0'; }
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { t.hidden = true; }, 2800);
  }
  function show(screen) {
    for (const id of ['lobby', 'waiting', 'game']) $(id).hidden = id !== screen;
  }
  function loadJSON(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key) || 'null') || fallback; } catch (_) { return fallback; }
  }
  function saveJSON(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch (_) { /* ignore */ } }

  // ------------------------------------------------------------------ state
  const app = {
    ws: null,
    session: null,
    view: null,
    clockOffset: 0,
    lastEventSeq: 0,
    lastPromptSeq: -1,
    mode: { riichi: null, shield: false }, // riichi: null | 'closed' | 'open'
    prefs: {
      name: '',
      time: { unlimited: false, standardSec: 10, reserveSec: 60 },
      shieldSlots: 1, shieldOrientation: 'back', yakuTable: null, redDora: null, dora: null, continuation: null, ron: null, abortiveDraws: null, scoring: null,
      riverGaps: true, // 鳴かれた牌・盾牌に置いた牌の跡を河に空白として残す
      ...loadJSON(PREF_KEY, {}),
    },
    yakuDefs: null,
    defaultYakuTable: null,
    lobbySettings: null,
    timerHandle: null,
    lastTick: null,
    autoSent: -1,
    opts: null, // 打牌ウィンドウのチェックボックス（保存せず、1ゲームごとに初期値へ戻す）
    handOrder: [], // 自動理牌オフのときの手牌の並び（牌ID）
    replay: null, // 牌譜モード { paifu, you, round, frame, timer }
    liveView: null, // 牌譜モード中に届いた対局の状態
    liveConnected: null,
    pendingLobby: null,
  };
  // 天鳳の操作パネルにならったチェックボックス
  const OPTION_DEFS = [
    ['noCall', 'optNoCall', '鳴きなし', false],
    ['autoWin', 'optAutoWin', '自動和了', false],
    ['autoSort', 'optAutoSort', '自動理牌', true],
    ['tsumogiri', 'optTsumogiri', 'ツモ切り', false],
    ['riichiShield', 'optRiichiShield', '立直自動盾牌', true],
  ];
  function resetOpts() {
    app.opts = Object.fromEntries(OPTION_DEFS.map(([k, , , def]) => [k, def]));
    for (const [k, id] of OPTION_DEFS) if ($(id)) $(id).checked = app.opts[k];
  }
  const rel = i => (i - app.view.you + 4) % 4;
  const nameOf = i => {
    const v = app.view;
    return `${v.players[i].name}${i === v.you && !app.replay ? '（あなた）' : ''}`;
  };

  // ------------------------------------------------------------------ connection
  function connect(onOpen) {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}`);
    app.ws = ws;
    ws.onopen = () => onOpen && onOpen();
    ws.onmessage = e => handle(JSON.parse(e.data));
    ws.onclose = () => {
      if (app.ws !== ws) return;
      if (app.session) {
        $('actionHint').textContent = '接続が切れました。再接続中…';
        setTimeout(() => connect(() => send({
          type: 'reconnect_room', roomId: app.session.roomId,
          playerIdx: app.session.playerIdx, reconnectToken: app.session.token,
        })), 1500);
      }
    };
  }
  function send(msg) {
    if (app.ws && app.ws.readyState === 1) app.ws.send(JSON.stringify(msg));
  }
  function saveSession(s) {
    app.session = s;
    try { sessionStorage.setItem(SESSION_KEY, JSON.stringify(s)); } catch (_) { /* ignore */ }
  }
  function clearSession() {
    app.session = null;
    try { sessionStorage.removeItem(SESSION_KEY); } catch (_) { /* ignore */ }
  }

  const GAME_PAGES = {};
  function handle(msg) {
    switch (msg.type) {
      case 'room_created':
      case 'room_joined':
        saveSession({ roomId: msg.roomId, playerIdx: msg.playerIdx, token: msg.reconnectToken });
        showWaiting(msg.roomId, msg.playerIdx);
        break;
      case 'lobby':
        renderLobby(msg);
        break;
      case 'state':
        onState(msg);
        break;
      case 'paifu':
        startReplay(msg.paifu, msg.you);
        break;
      case 'error':
        if (msg.code === 'wrong_game_type' && GAME_PAGES[msg.gameType]) {
          const [label, href] = GAME_PAGES[msg.gameType];
          $('lobbyStatus').innerHTML = '';
          $('lobbyStatus').append(msg.message + '。 ', Object.assign(el('a', '', `${label}のページへ`), { href: `${href}?room=${$('roomIdInput').value.trim().toUpperCase()}` }));
        } else if (!$('lobby').hidden) {
          $('lobbyStatus').textContent = msg.message;
        } else {
          toast(msg.message);
          audio.play('ui.invalid');
        }
        if (msg.message === '再接続に失敗しました') { clearSession(); show('lobby'); }
        break;
      default:
        break;
    }
  }

  // ------------------------------------------------------------------ lobby / waiting
  const STANDARD_SEC_OPTIONS = [3, 5, 10, 15, 20, 30, 60];
  const RESERVE_SEC_OPTIONS = [0, 5, 10, 20, 30, 60, 120];
  const SHIELD_SLOT_OPTIONS = [0, 1, 2, 3, 4];
  const MIN_WIN_TOTAL_OPTIONS = [0, 1000, 2000, 3900, 5200, 8000, 12000, 16000, 24000, 32000];
  const MAX_WINNERS_OPTIONS = [1, 2, 3];
  const RED_DORA_INPUTS = [['setRed3', 'three'], ['setRed5', 'five'], ['setRed7', 'seven'], ['setRedBack', 'redBack']];
  const DORA_INPUTS = [['setOmoteDora', 'omote'], ['setUraDora', 'ura'],
    ['setKanDora', 'kan'], ['setKanUraDora', 'kanUra']];
  const ABORTIVE_DRAW_INPUTS = [['setKyuushu', 'kyuushu'], ['setSuufon', 'suufon'], ['setSuucha', 'suucha'], ['setSuukaikan', 'suukaikan']];

  function isHost() { return !!app.session && app.session.playerIdx === 0; }

  function showWaiting(roomId, playerIdx) {
    show('waiting');
    $('displayRoomId').textContent = roomId;
    $('btnStart').hidden = playerIdx !== 0;
    $('waitStatus').textContent = playerIdx === 0
      ? '空いている席には、開始時にNPCが入ります。'
      : 'ホストの開始を待っています…';
  }

  function renderSettings(settings) {
    app.lobbySettings = settings;
    const host = isHost();
    const t = settings.time;
    $('setUnlimited').checked = t.unlimited;
    $('setStandard').value = String(t.standardSec);
    $('setReserve').value = String(t.reserveSec);
    $('setUnlimited').disabled = !host;
    $('setStandard').disabled = !host || t.unlimited;
    $('setReserve').disabled = !host || t.unlimited;
    $('setShieldSlots').value = String(settings.shieldSlots);
    $('setShieldSlots').disabled = !host;
    $('setShieldOrientation').value = settings.shieldOrientation === 'front' ? 'front' : 'back';
    $('setShieldOrientation').disabled = !host;
    for (const [id, k] of RED_DORA_INPUTS) {
      $(id).checked = settings.redDora?.[k] ?? (k !== 'five');
      $(id).disabled = !host;
    }
    for (const [id, k] of DORA_INPUTS) {
      $(id).checked = settings.dora?.[k] ?? (k === 'kan' || k === 'kanUra');
      $(id).disabled = !host;
    }
    const cont = settings.continuation || { minWinTotal: 8000, maxWinners: 2 };
    $('setMinWinTotal').value = String(cont.minWinTotal);
    $('setMaxWinners').value = String(cont.maxWinners);
    $('setMinWinTotal').disabled = !host;
    $('setMaxWinners').disabled = !host;
    $('setScoring').value = settings.scoring || 'simple';
    $('setScoring').disabled = !host;
    const ron = settings.ron || { double: true, triple: true };
    $('setDoubleRon').checked = ron.double;
    $('setTripleRon').checked = ron.triple;
    for (const [id, k] of ABORTIVE_DRAW_INPUTS) $(id).checked = !!(settings.abortiveDraws && settings.abortiveDraws[k]);
    for (const id of ['setDoubleRon', 'setTripleRon', ...ABORTIVE_DRAW_INPUTS.map(([i]) => i)]) $(id).disabled = !host;
    $('btnYakuReset').hidden = !host;
    $('btnSettingsImport').hidden = !host;
    $('settingsNote').textContent = host ? '設定はブラウザに保存され、次に部屋を作るときの初期値になります。' : '設定はホストが変更します。';
    renderYakuTable(settings.yakuTable, host);
  }

  function renderYakuTable(table, editable) {
    const box = $('yakuTable');
    if (!app.yakuDefs) return;
    // 入力中の欄は描き直さない
    if (box.contains(document.activeElement) && box.dataset.ready) return;
    box.innerHTML = '';
    box.dataset.ready = '1';
    const tbl = el('table');
    const head = el('tr');
    for (const h of ['採用', '役', '門前', '副露']) head.appendChild(el('th', '', h));
    tbl.appendChild(head);
    let group = null;
    for (const d of app.yakuDefs) {
      if (d.group !== group) {
        group = d.group;
        const tr = el('tr', 'group');
        const th = el('th', '', d.group === '役満' ? '役満（倍数）' : d.group);
        th.colSpan = 4;
        tr.appendChild(th);
        tbl.appendChild(tr);
      }
      const enabled = !table[d.key] || table[d.key].enabled !== false;
      const tr = el('tr', enabled ? '' : 'disabled-yaku');
      const adopt = el('td', 'adopt');
      const cb = Object.assign(document.createElement('input'), { type: 'checkbox', checked: enabled });
      cb.disabled = !editable;
      cb.dataset.key = d.key;
      cb.dataset.adopt = '1';
      cb.title = enabled ? '採用' : '非採用';
      cb.addEventListener('change', sendSettings);
      adopt.appendChild(cb);
      tr.appendChild(adopt);
      tr.appendChild(el('td', 'yaku-name', d.name));
      for (const side of ['closed', 'open']) {
        const td = el('td', 'num');
        const v = table[d.key] ? table[d.key][side] : null;
        if (v === null || v === undefined) {
          td.textContent = '—';
        } else {
          const def = app.defaultYakuTable && app.defaultYakuTable[d.key] && app.defaultYakuTable[d.key][side];
          const inp = Object.assign(document.createElement('input'), {
            type: 'number', min: 0, max: d.kind === 'yakuman' ? 6 : 13, step: 1, value: String(v),
          });
          inp.disabled = !editable || !enabled;
          inp.dataset.key = d.key;
          inp.dataset.side = side;
          if (v !== def) td.classList.add('changed');
          inp.addEventListener('change', sendSettings);
          td.appendChild(inp);
        }
        tr.appendChild(td);
      }
      tbl.appendChild(tr);
    }
    box.appendChild(tbl);
  }

  function currentSettings() {
    const yakuTable = JSON.parse(JSON.stringify((app.lobbySettings && app.lobbySettings.yakuTable) || {}));
    for (const inp of $('yakuTable').querySelectorAll('input')) {
      if (inp.dataset.adopt) {
        if (yakuTable[inp.dataset.key]) yakuTable[inp.dataset.key].enabled = inp.checked;
        continue;
      }
      const v = Number(inp.value);
      if (yakuTable[inp.dataset.key] && Number.isInteger(v)) yakuTable[inp.dataset.key][inp.dataset.side] = v;
    }
    return {
      time: {
        unlimited: $('setUnlimited').checked,
        standardSec: Number($('setStandard').value),
        reserveSec: Number($('setReserve').value),
      },
      shieldSlots: Number($('setShieldSlots').value),
      shieldOrientation: $('setShieldOrientation').value,
      redDora: Object.fromEntries(RED_DORA_INPUTS.map(([id, k]) => [k, $(id).checked])),
      dora: Object.fromEntries(DORA_INPUTS.map(([id, k]) => [k, $(id).checked])),
      continuation: { minWinTotal: Number($('setMinWinTotal').value), maxWinners: Number($('setMaxWinners').value) },
      ron: { double: $('setDoubleRon').checked, triple: $('setTripleRon').checked },
      abortiveDraws: Object.fromEntries(ABORTIVE_DRAW_INPUTS.map(([id, k]) => [k, $(id).checked])),
      scoring: $('setScoring').value,
      yakuTable,
    };
  }

  // 設定の .json エクスポート・インポート（表示設定など自分だけの設定は含めない）
  const SETTINGS_FILE_FORMAT = 'superchanta-settings';
  function exportSettings() {
    const data = { format: SETTINGS_FILE_FORMAT, version: 1, settings: currentSettings() };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = Object.assign(document.createElement('a'), {
      href: URL.createObjectURL(blob), download: 'superchanta-settings.json',
    });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  function importSettingsFile(file) {
    if (!file || !isHost()) return;
    const reader = new FileReader();
    reader.onload = () => {
      let data;
      try { data = JSON.parse(reader.result); } catch (_) { toast('設定ファイルを読み込めませんでした（JSON ではありません）'); return; }
      // { format, version, settings } の形式と、settings だけを書いたファイルの両方を受け付ける
      const imported = data && typeof data === 'object' && data.settings && typeof data.settings === 'object' ? data.settings : data;
      if (!imported || typeof imported !== 'object' || Array.isArray(imported)) { toast('設定ファイルの形式が正しくありません'); return; }
      const cur = currentSettings();
      const picked = {};
      // 旧形式（四開槓だけを suukaikan で指定）
      if (typeof imported.suukaikan === 'boolean') {
        picked.abortiveDraws = { ...cur.abortiveDraws, suukaikan: imported.suukaikan };
      }
      for (const k of ['time', 'shieldSlots', 'shieldOrientation', 'redDora', 'dora', 'continuation', 'ron', 'abortiveDraws', 'scoring', 'yakuTable']) {
        if (!(k in imported)) continue;
        const v = imported[k];
        // 一部の項目だけ書かれていれば、残りは現在の値
        picked[k] = k !== 'yakuTable' && v && typeof v === 'object' && !Array.isArray(v) ? { ...(picked[k] || cur[k]), ...v } : v;
      }
      if (!Object.keys(picked).length) { toast('設定ファイルに設定が含まれていません'); return; }
      // 役の翻数は書かれていない役を初期値にする（サーバーでも検証される）
      if (picked.yakuTable && typeof picked.yakuTable === 'object') {
        picked.yakuTable = { ...JSON.parse(JSON.stringify(app.defaultYakuTable || {})), ...picked.yakuTable };
      }
      sendSettings(picked);
      toast('設定をインポートしました');
    };
    reader.onerror = () => toast('設定ファイルを読み込めませんでした');
    reader.readAsText(file);
  }

  function sendSettings(overrides = {}) {
    const settings = { ...currentSettings(), ...(overrides && !(overrides instanceof Event) ? overrides : {}) };
    app.prefs.time = settings.time;
    app.prefs.shieldSlots = settings.shieldSlots;
    app.prefs.shieldOrientation = settings.shieldOrientation;
    app.prefs.yakuTable = settings.yakuTable;
    app.prefs.yakuTableVersion = YAKU_TABLE_VERSION;
    app.prefs.redDora = settings.redDora;
    app.prefs.dora = settings.dora;
    app.prefs.continuation = settings.continuation;
    app.prefs.ron = settings.ron;
    app.prefs.abortiveDraws = settings.abortiveDraws;
    app.prefs.scoring = settings.scoring;
    delete app.prefs.suukaikan;
    saveJSON(PREF_KEY, app.prefs);
    $('yakuTable').dataset.ready = '';
    send({ type: 'update_settings', settings });
  }

  function renderLobby(msg) {
    if (!app.session) return;
    if (app.replay) { app.pendingLobby = msg; return; } // 牌譜を閉じたときに表示する
    if (app.view && app.view.state !== 'game_over') return;
    app.view = null;
    $('overlay').hidden = true;
    $('overlayContent').dataset.key = '';
    app.yakuDefs = msg.yakuDefs || app.yakuDefs;
    app.defaultYakuTable = msg.defaultYakuTable || app.defaultYakuTable;
    showWaiting(msg.roomId, app.session.playerIdx);
    if (msg.settings) renderSettings(msg.settings);
    const list = $('playerList');
    list.innerHTML = '';
    msg.players.forEach((p, i) => {
      const label = p ? `${p.name}${p.isNpc ? '（NPC）' : ''}${i === app.session.playerIdx ? '（あなた）' : ''}` : '（空席：開始時にNPC）';
      list.appendChild(el('li', p ? '' : 'empty', label));
    });
    const humans = msg.players.filter(p => p && !p.isNpc).length;
    $('btnStart').textContent = humans === 4 ? '対局開始' : `対局開始（NPC ${4 - humans}人）`;
  }

  // ------------------------------------------------------------------ state handling
  function onState(msg) {
    const v = msg.view;
    if (app.replay) {
      // 牌譜モード中: 対局の状態は覚えておくだけ。新しい対局が始まったら牌譜を閉じる
      app.liveView = v;
      app.liveConnected = msg.connected;
      if (v.state === 'game_over') return;
      app.pendingLobby = null;
      closeReplay();
      toast('新しい対局が始まりました');
    }
    app.clockOffset = v.now - Date.now();
    const prev = app.view;
    app.view = v;
    app.connected = msg.connected;
    if (prev && prev.promptSeq !== v.promptSeq) app.mode = { riichi: null, shield: false };
    // 1ゲーム終わるたびにチェックボックスを初期値へ戻す
    if (v.state === 'game_over' && (!prev || prev.state !== 'game_over')) resetOpts();
    const wasHidden = $('game').hidden;
    show('game');
    if (wasHidden) fitTable();
    playEvents(v);
    render();
    maybeAutoAct(v);
    if (v.promptSeq !== app.lastPromptSeq) {
      app.lastPromptSeq = v.promptSeq;
      if (v.actions && v.actions.kind === 'turn' && !v.actions.auto) audio.play('turn.prompt');
      if (v.actions && v.actions.kind === 'claim') audio.play('claim.prompt');
    }
  }

  function playEvents(v) {
    const fresh = v.events.filter(e => e.seq > app.lastEventSeq);
    if (app.lastEventSeq === 0) { app.lastEventSeq = v.events.length ? v.events[v.events.length - 1].seq : 0; return; }
    for (const e of fresh) {
      const own = e.player === v.you;
      switch (e.kind) {
        case 'round_start': audio.play('round.shuffle'); break;
        case 'draw': if (own) audio.play('tile.draw'); break;
        case 'discard': case 'shield': audio.play('tile.discard', { own }); break;
        case 'riichi': case 'riichi_shield': audio.play('call.riichi'); break;
        case 'pon': audio.play('call.pon'); break;
        case 'chi': audio.play('call.chi'); break;
        case 'minkan': case 'ankan': case 'kakan': audio.play('call.kan'); break;
        case 'tsumo': audio.play('win.tsumo'); break;
        case 'ron': audio.play('win.ron'); break;
        case 'ryukyoku': audio.play('round.draw'); break;
        case 'game_over': audio.play('game.over'); break;
        default: break;
      }
    }
    if (v.events.length) app.lastEventSeq = v.events[v.events.length - 1].seq;
  }

  function maybeAutoAct(v) {
    const a = v.actions;
    if (!a || app.autoSent === v.promptSeq) return;
    const o = app.opts;
    if (a.kind === 'claim') {
      if (a.ron && o.autoWin) { app.autoSent = v.promptSeq; send({ type: 'ron' }); return; }
      if (!a.ron && o.noCall) { app.autoSent = v.promptSeq; send({ type: 'pass' }); }
    } else if (a.kind === 'turn' && !a.auto) {
      if (a.tsumo && o.autoWin) { app.autoSent = v.promptSeq; send({ type: 'tsumo' }); return; }
      // ツモ切り：和了できるときと九種九牌のときは自分で選ぶ
      const drawn = v.players[v.you].drawnTile;
      if (o.tsumogiri && drawn && !a.tsumo && !a.kyuushu && a.discardable.includes(drawn.id)) {
        app.autoSent = v.promptSeq;
        send({ type: 'discard', tileId: drawn.id, riichi: false, open: false, shield: false });
      }
    }
  }

  // ------------------------------------------------------------------ rendering
  // 卓の配置は盾麻雀と同じ：自分が下、下家が右、対面が上、上家が左
  const POS = ['me', 'right', 'top', 'left'];

  function render() {
    const v = app.view;
    if (!v) return;
    renderTopbar(v);
    renderCenter(v);
    for (let i = 0; i < 4; i++) {
      const pos = POS[rel(i)];
      renderScorePanel(v, i, pos);
      renderHand(v, i, pos);
      renderShields(v, i, pos);
      renderMelds(v, i, pos);
      renderRiver(v, i, pos);
    }
    renderMyStatus(v);
    renderActions(v);
    renderOverlay(v);
    updateTimer();
  }

  function fitTable() {
    const holder = $('table-holder');
    if (!holder || $('game').hidden) return;
    const s = Math.min(holder.clientWidth / 904, holder.clientHeight / 804, 1.25);
    $('table-wrap').style.setProperty('--table-scale', String(Math.max(0.3, s)));
  }

  function renderTopbar(v) {
    $('roundLabel').textContent = `${v.roundLabel} ${v.honba}本場`;
    const end = $('endLabel');
    end.textContent = v.endCheckActive ? '終了判定中：得点を得た人が単独トップになったら終局' : '東4局から終了判定';
    if (v.roundWinners && v.roundWinners.length && v.state !== 'result' && v.state !== 'game_over') {
      end.textContent += v.roundGain != null
        ? ` ／ 続行中：和了 ${v.roundWinners.length}/${v.maxWinners}人・合計 ${fmt(v.roundGain)}点`
        : ` ／ 続行中：和了 ${v.roundWinners.length}人`;
    }
    const ts = v.timeSettings;
    $('timeLabel').textContent = !ts ? '' : ts.unlimited ? '持ち時間 無制限' : `持ち時間 ${ts.standardMs / 1000}+${ts.reserveMs / 1000}秒`;
    // オープン立直者の待ち
    const ow = $('openWaits');
    ow.innerHTML = '';
    v.players.forEach((p, i) => {
      if (i === v.you || p.won || !p.openRiichi || !p.waits || !p.waits.length) return;
      const e = el('span', 'entry', `${p.name} オープン立直 待ち`);
      e.appendChild(tileRow(p.waits));
      ow.appendChild(e);
    });
  }

  function renderCenter(v) {
    $('round-info').textContent = v.roundLabel;
    $('honba-info').textContent = `${v.honba}本場`;
    $('deposit-info').textContent = `供託${v.kyoutaku}`;
    $('remaining-info').textContent = `残り ${v.wall ? v.wall.remaining : 0} 枚`;
    const dora = $('dora-indicators');
    dora.innerHTML = '';
    if (v.wall) for (const d of v.wall.dora) dora.appendChild(tileEl(d));
  }

  function renderScorePanel(v, i, pos) {
    const p = v.players[i];
    const label = $(`label-${pos}`);
    label.textContent = `${WIND[p.seatWind]} ${p.name}`;
    label.title = p.name;
    const turn = (v.state === 'turn' && v.turnPlayer === i) || (v.state === 'claim' && v.claim && v.claim.from === i);
    label.className = 'player-label' + (turn ? ' current-turn' : '');
    const score = $(`score-${pos}`);
    score.innerHTML = '';
    score.className = `player-score${p.score < 0 ? ' minus' : ''}`;
    score.appendChild(document.createTextNode(fmt(p.score)));
    const mark = (cls, text, title) => {
      const m = el('span', `score-mark ${cls}`, text);
      if (title) m.title = title;
      score.appendChild(m);
    };
    if (p.won) mark('won', ' 和', `${p.won.order}人目の和了（${p.won.isTsumo ? 'ツモ' : 'ロン'}）`);
    else if (p.riichi) mark(p.openRiichi ? 'open' : 'riichi', p.openRiichi ? ' 開' : ' 立', p.openRiichi ? 'オープン立直' : '立直');
    if (!app.replay && app.connected && !app.connected[i]) mark('offline', ' 切', '切断中');
  }

  function renderHand(v, i, pos) {
    const p = v.players[i];
    if (pos === 'me') { renderMyHand(v, p); return; }
    const box = $(`hand-${pos}`);
    box.innerHTML = '';
    box.classList.toggle('open-hand', !!p.hand && !app.replay);
    box.classList.toggle('won-hand', !!p.won);
    if (p.hand) {
      for (const t of p.hand) box.appendChild(tileEl(t));
      if (p.drawnTile) box.appendChild(tileEl(p.drawnTile, { cls: 'drawn' }));
      if (p.won) box.appendChild(tileEl(p.won.winTile, { cls: 'drawn win-highlight', tag: p.won.isTsumo ? 'ツモ' : 'ロン' }));
    } else {
      const handCount = p.handCount - Number(!!p.hasDrawn);
      // 旧サーバーはツモ牌を含めた赤背枚数だけを送る。
      const legacyRedBack = p.drawnRedBack === undefined;
      const firstRed = p.handCount - (p.redBackCount || 0);
      for (let k = 0; k < handCount; k++) {
        box.appendChild(tileEl(null, { redBack: legacyRedBack ? k >= firstRed : k < p.redBackCount }));
      }
      if (p.hasDrawn) box.appendChild(tileEl(null, { cls: 'drawn', redBack: p.drawnRedBack ?? handCount >= firstRed }));
    }
  }

  function renderMyHand(v, p) {
    const box = $('my-hand-tiles');
    const drawnBox = $('my-drawn-tile');
    box.innerHTML = '';
    drawnBox.innerHTML = '';
    $('my-hand').classList.toggle('won-hand', !!p.won);
    if (!p.hand) return;
    if (p.won || app.replay) {
      for (const t of p.hand) box.appendChild(tileEl(t));
      if (p.drawnTile) drawnBox.appendChild(tileEl(p.drawnTile, { cls: 'drawn' }));
      if (p.won) drawnBox.appendChild(tileEl(p.won.winTile, { cls: 'drawn win-highlight', tag: p.won.isTsumo ? 'ツモ' : 'ロン' }));
      return;
    }
    const a = v.actions;
    const turn = a && a.kind === 'turn' && !a.auto ? a : null;
    const allowed = turn ? new Set(app.mode.riichi ? turn.riichiDiscards : turn.discardable) : null;
    const make = (t, extra) => {
      const opts = { cls: extra || '' };
      if (turn) {
        if (allowed.has(t.id)) {
          opts.onClick = () => discard(t.id);
          if (app.mode.riichi) opts.cls += ' selectable-riichi';
          if (app.mode.shield) opts.cls += ' selectable-shield';
        } else {
          opts.cls += ' dim';
        }
      }
      return tileEl(t, opts);
    };
    for (const t of orderedHand(p.hand)) box.appendChild(make(t));
    if (p.drawnTile) drawnBox.appendChild(make(p.drawnTile, 'drawn'));
  }

  // 自動理牌オフ：前回の並びを保ち、新しく入った牌は右端に足す
  function orderedHand(hand) {
    if (app.opts.autoSort) { app.handOrder = hand.map(t => t.id); return hand; }
    const byId = new Map(hand.map(t => [t.id, t]));
    const kept = app.handOrder.filter(id => byId.has(id));
    const added = hand.filter(t => !kept.includes(t.id)).map(t => t.id);
    app.handOrder = [...kept, ...added];
    return app.handOrder.map(id => byId.get(id));
  }

  function renderShields(v, i, pos) {
    const p = v.players[i];
    const box = $(`shields-${pos}`);
    box.innerHTML = '';
    for (let k = 0; k < p.shieldSlots; k++) {
      const s = p.shields[k];
      // 立直宣言牌を盾牌に置いたときは、河と同じく横向きにする
      if (s) {
        const tile = tileEl(s.tile, {
          cls: s.faceDown && s.tile ? 'shield-tile shield-face-down' : 'shield-tile',
          sideways: !!s.riichi,
          redBack: s.redBack,
        });
        tile.dataset.shieldSlot = k;
        box.appendChild(tile);
      }
      else box.appendChild(el('div', 'tile shield-empty'));
    }
    box.title = p.shieldSlots ? `${p.name}の盾牌スペース` : '';
    if (pos === 'me') {
      const a = v.actions;
      const can = !!(a && a.kind === 'turn' && !a.auto && a.shield);
      box.classList.toggle('clickable', can);
      box.classList.toggle('armed', can && app.mode.shield);
      if (can) box.title = app.mode.shield ? 'もう一度クリックで取り消し' : 'クリックしてから牌を選ぶと、河の代わりに盾牌スペースに置きます';
    }
  }

  function onShieldAreaClick() {
    const a = app.view && app.view.actions;
    if (!(a && a.kind === 'turn' && !a.auto && a.shield)) return;
    audio.unlock();
    app.mode.shield = !app.mode.shield;
    render();
  }

  const MELD_LABEL = { chi: 'チー', pon: 'ポン', minkan: '明槓', ankan: '暗槓', kakan: '加槓' };
  // 鳴いた牌は、上家からなら左端、対面からなら左から2枚目、下家からなら右端に横向きで置く
  function meldEl(m, owner) {
    const box = el('div', 'meld');
    box.title = MELD_LABEL[m.type];
    if (m.type === 'ankan') {
      m.tiles.forEach((t, k) => box.appendChild(tileEl(k === 0 || k === 3 ? null : t)));
      return box;
    }
    const base = m.tiles.filter(t => t.id !== m.addedTileId);
    const called = base.find(t => t.id === m.calledTileId);
    const added = m.tiles.find(t => t.id === m.addedTileId);
    const own = base.filter(t => t !== called);
    if (called) {
      const r = owner == null || m.from == null ? 3 : (m.from - owner + 4) % 4;
      const at = r === 3 ? 0 : r === 2 ? Math.min(1, own.length) : own.length;
      own.splice(at, 0, called);
    }
    for (const t of own) {
      if (t === called) {
        if (added) {
          const stack = el('div', 'stack');
          stack.appendChild(tileEl(added, { sideways: true }));
          stack.appendChild(tileEl(t, { sideways: true }));
          box.appendChild(stack);
        } else {
          box.appendChild(tileEl(t, { sideways: true }));
        }
      } else {
        box.appendChild(tileEl(t));
      }
    }
    return box;
  }

  function renderMelds(v, i, pos) {
    const p = v.players[i];
    const box = $(`melds-${pos}`);
    box.innerHTML = '';
    for (const m of p.melds) {
      const slot = el('div', 'meld-slot');
      slot.appendChild(meldEl(m, i));
      box.appendChild(slot);
    }
  }

  function renderRiver(v, i, pos) {
    const p = v.players[i];
    const box = $(`center-discards-${pos}`);
    box.innerHTML = '';
    const shown = [];
    const lastIdx = v.state === 'claim' && v.claim && v.claim.from === i ? p.discards.length - 1 : -1;
    // ロンされた牌は和了者の手牌に表示されるので、河では二重に見せない
    const ronWinners = d => (d.ronTile ? [0, 1, 2, 3].filter(q => v.players[q].won && v.players[q].won.winTile.id === d.tile.id) : []);
    if (app.prefs.riverGaps !== false) {
      // 鳴かれた牌・盾牌に置いた牌は、その位置を点線の空白として残す（立直宣言牌なら空白を横向きに）
      const shieldsAt = new Map();
      for (const [slot, sh] of p.shields.entries()) {
        if (sh.riverIndex == null) continue;
        if (!shieldsAt.has(sh.riverIndex)) shieldsAt.set(sh.riverIndex, []);
        shieldsAt.get(sh.riverIndex).push({ ...sh, slot });
      }
      for (let k = 0; k <= p.discards.length; k++) {
        for (const sh of shieldsAt.get(k) || []) shown.push({ gap: { tile: sh.tile, slot: sh.slot, redBack: sh.redBack, to: 'shield', owner: i }, sideways: !!sh.riichi });
        const d = p.discards[k];
        if (!d) continue;
        const winners = ronWinners(d);
        if (d.called) shown.push({ gap: { tile: d.tile, to: 'meld', owner: meldOwnerOf(v, d.tile.id) }, sideways: !!d.riichi });
        else if (winners.length) shown.push({ gap: { tile: d.tile, to: 'win', owners: winners }, sideways: !!d.riichi });
        else shown.push({ d, sideways: !!d.riichi, isLast: k === lastIdx });
      }
    } else {
      // 鳴かれた牌・ロンされた牌は河から除く。除いた立直宣言牌の代わりに、次の牌を横向きにする
      let pendingSideways = false;
      p.discards.forEach((d, k) => {
        if (d.called || ronWinners(d).length) { if (d.riichi) pendingSideways = true; return; }
        let sideways = !!d.riichi;
        if (pendingSideways) { sideways = true; pendingSideways = false; }
        shown.push({ d, sideways, isLast: k === lastIdx });
      });
    }
    let row = null;
    shown.forEach((s, k) => {
      if (k % 6 === 0) { row = el('div', 'river-row'); box.appendChild(row); }
      if (s.gap) { row.appendChild(riverGapEl(v, s.gap, s.sideways)); return; }
      const cls = [s.sideways ? 'riichi-discard' : '', s.d.tsumogiri ? 'tsumogiri' : '', s.isLast ? 'last-discard' : '', s.d.ronTile ? 'ron-tile' : ''].join(' ');
      row.appendChild(tileEl(s.d.tile, { sideways: s.sideways, cls }));
    });
  }

  function meldOwnerOf(v, tileId) {
    for (let q = 0; q < 4; q++) {
      if (v.players[q].melds.some(m => m.calledTileId === tileId)) return q;
    }
    return null;
  }

  // 河の空白。マウスを乗せると、その牌の移動先（副露または盾牌スペース）を強調する
  function riverGapEl(v, gap, sideways) {
    const g = el('div', `tile river-gap${sideways ? ' sideways' : ''}`);
    let dest = '';
    if (gap.to === 'shield') dest = `${nameOf(gap.owner)}の盾牌`;
    else if (gap.to === 'win') dest = `${gap.owners.map(nameOf).join('・')}のロン`;
    else if (gap.owner != null) {
      const m = v.players[gap.owner].melds.find(x => x.calledTileId === gap.tile.id);
      dest = `${nameOf(gap.owner)}の${MELD_LABEL[m.type]}`;
    }
    const label = gap.tile ? tileLabel(gap.tile) : gap.redBack ? '赤背牌' : '裏向きの牌';
    g.title = `${label}${dest ? `（${dest}）` : ''}${sideways ? '・立直宣言牌' : ''}`;
    const targets = () => {
      if (gap.to === 'win') {
        return gap.owners.flatMap(q => {
          const pos = POS[rel(q)];
          const area = $(pos === 'me' ? 'my-hand' : `hand-${pos}`);
          return area ? [...area.querySelectorAll(`.win-highlight[data-tid="${gap.tile.id}"]`)] : [];
        });
      }
      const pos = gap.owner == null ? null : POS[rel(gap.owner)];
      const area = pos && $(gap.to === 'shield' ? `shields-${pos}` : `melds-${pos}`);
      if (!area) return [];
      const selector = gap.to === 'shield' ? `[data-shield-slot="${gap.slot}"]` : `[data-tid="${gap.tile.id}"]`;
      return [...area.querySelectorAll(selector)];
    };
    g.addEventListener('mouseenter', () => {
      g.classList.add('hover');
      for (const t of targets()) t.classList.add('link-highlight');
    });
    g.addEventListener('mouseleave', () => {
      g.classList.remove('hover');
      for (const t of document.querySelectorAll('.link-highlight')) t.classList.remove('link-highlight');
    });
    return g;
  }

  function renderMyStatus(v) {
    const box = $('myStatus');
    box.innerHTML = '';
    const p = v.players[v.you];
    if (p && p.won && v.state !== 'result' && v.state !== 'game_over') {
      box.appendChild(el('span', 'tenpai', `和了済み（${p.won.order}人目）：この局の残りは観戦です`));
      return;
    }
    if (!p || p.shanten == null || v.state === 'result' || v.state === 'game_over') return;
    if (p.shanten <= 0 && p.waits && p.waits.length) {
      box.appendChild(el('span', 'tenpai', 'テンパイ'));
      const w = el('span', 'waits', '待ち');
      w.appendChild(tileRow(p.waits));
      box.appendChild(w);
      if (p.furiten) box.appendChild(el('span', 'furiten', 'フリテン'));
    } else if (p.shanten > 0) {
      box.appendChild(el('span', '', `${p.shanten}シャンテン`));
    }
  }

  // ------------------------------------------------------------------ actions
  // 立直自動盾牌：立直宣言時に盾牌スペースが空いていれば、宣言牌をそこへ置く
  function autoShieldOnRiichi() {
    const a = app.view && app.view.actions;
    return !!(app.mode.riichi && app.opts.riichiShield && a && a.shield);
  }

  function discard(tileId) {
    audio.unlock();
    const shield = app.mode.shield || autoShieldOnRiichi();
    send({ type: 'discard', tileId, riichi: !!app.mode.riichi, open: app.mode.riichi === 'open', shield });
    app.mode = { riichi: null, shield: false };
  }

  function button(label, cls, onClick, tiles) {
    const b = el('button', `btn ${cls}`, label);
    if (tiles) b.appendChild(tileRow(tiles));
    b.addEventListener('click', () => { audio.unlock(); onClick(); });
    return b;
  }

  function myTilesById(ids) {
    const p = app.view.players[app.view.you];
    const all = [...(p.hand || []), ...(p.drawnTile ? [p.drawnTile] : [])];
    return ids.map(id => all.find(t => t.id === id)).filter(Boolean);
  }

  function renderActions(v) {
    const box = $('actionButtons');
    const hint = $('actionHint');
    box.innerHTML = '';
    hint.textContent = '';
    if (app.replay) return;
    const a = v.actions;
    if (v.state === 'turn' && v.turnPlayer !== v.you) hint.textContent = `${nameOf(v.turnPlayer)}の手番`;
    if (v.state === 'claim' && !(a && a.kind === 'claim')) hint.textContent = '鳴き確認中…';
    if (!a) return;
    if (a.kind === 'turn') {
      if (a.auto) { hint.textContent = '立直中：自動でツモ切りします'; return; }
      if (a.tsumo) box.appendChild(button('ツモ', 'act-win', () => send({ type: 'tsumo' })));
      if (a.riichiDiscards.length) {
        for (const [kind, label] of [['closed', '立直'], ['open', 'オープン立直']]) {
          const on = app.mode.riichi === kind;
          box.appendChild(button(on ? `${label}（打牌を選択）` : label, `act-riichi ${on ? 'on' : ''}`, () => {
            app.mode.riichi = on ? null : kind;
            render();
          }));
        }
      }
      for (const k of a.ankan) {
        const num = parseInt(k, 10); const type = k.slice(-1);
        box.appendChild(button('暗槓', 'act-call', () => send({ type: 'ankan', kind: k }), [{ type, num }]));
      }
      for (const id of a.kakan) {
        box.appendChild(button('加槓', 'act-call', () => send({ type: 'kakan', tileId: id }), myTilesById([id])));
      }
      if (a.kyuushu) box.appendChild(button('九種九牌', 'act-pass', () => send({ type: 'kyuushu' })));
      const parts = [];
      if (app.mode.riichi) parts.push(app.mode.riichi === 'open' ? 'オープン立直の宣言牌を選んでください（手牌が公開されます）' : '立直宣言牌を選んでください');
      if (app.mode.shield) parts.push('選んだ牌は河ではなく盾牌スペースに置かれます');
      else if (autoShieldOnRiichi()) parts.push('立直自動盾牌：宣言牌は盾牌スペースに置かれます');
      if (!parts.length) parts.push('捨てる牌をクリック');
      hint.textContent = parts.join('。');
      return;
    }
    if (a.kind === 'claim') {
      const tile = v.claim.tile;
      if (a.ron) box.appendChild(button(a.chankan ? 'ロン（槍槓）' : 'ロン', 'act-win', () => send({ type: 'ron' }), [tile]));
      for (const ids of a.pon) box.appendChild(button('ポン', 'act-call', () => send({ type: 'pon', tileIds: ids }), myTilesById(ids)));
      for (const ids of a.chi) box.appendChild(button('チー', 'act-call', () => send({ type: 'chi', tileIds: ids }), myTilesById(ids)));
      for (const ids of a.minkan) box.appendChild(button('カン', 'act-call', () => send({ type: 'minkan', tileIds: ids }), myTilesById(ids)));
      box.appendChild(button('パス', 'act-pass', () => send({ type: 'pass' })));
      hint.textContent = `${nameOf(v.claim.from)}の${v.claim.kind === 'discard' ? '打牌' : 'カン'}：${tileLabel(tile)}`;
    }
  }

  // ------------------------------------------------------------------ timer
  function updateTimer() {
    const v = app.view;
    const t = $('timer');
    const clock = v && v.clocks && v.clocks[v.you];
    if (!clock || !v.actions || v.actions.auto || v.actions.kind === 'result') {
      t.hidden = true;
      clearInterval(app.timerHandle);
      app.timerHandle = null;
      return;
    }
    t.hidden = false;
    const tick = () => {
      const now = Date.now() + app.clockOffset;
      const elapsed = now - clock.startedAt;
      const std = Math.max(0, clock.standardMs - elapsed);
      const reserve = Math.max(0, clock.reserveMs - Math.max(0, elapsed - clock.standardMs));
      const total = std + reserve;
      t.textContent = std > 0 ? `${Math.ceil(std / 1000)} + ${Math.ceil(reserve / 1000)}` : `予備 ${Math.ceil(reserve / 1000)}`;
      t.classList.toggle('reserve', std <= 0);
      t.classList.toggle('urgent', total <= 3000);
      const sec = Math.ceil(total / 1000);
      if (total <= 3000 && total > 0 && app.lastTick !== sec) {
        app.lastTick = sec;
        audio.play('timer.tick', { final: sec <= 1, cooldown: 300 });
      }
      if (total <= 0) { clearInterval(app.timerHandle); app.timerHandle = null; }
    };
    tick();
    clearInterval(app.timerHandle);
    app.timerHandle = setInterval(tick, 200);
  }

  // ------------------------------------------------------------------ overlay
  const DRAW_REASONS = {
    exhaustive: '流局', kyuushu: '九種九牌', suufon: '四風連打', suucha: '四家立直',
    suukaikan: '四開槓', sanchaho: '三家和',
  };

  function winBlock(v, r, w) {
    const box = el('div', 'win-block');
    const how = w.isTsumo ? 'ツモ' : `ロン（${nameOf(r.loser)}から）`;
    box.appendChild(el('h3', '', `${nameOf(w.winner)} ${how}`));
    const hand = el('div', 'result-hand');
    hand.appendChild(tileRow(w.hand));
    for (const m of w.melds) hand.appendChild(meldEl(m, w.winner));
    const wt = el('span', 'win-tile');
    wt.appendChild(tileEl(w.winTile, { cls: 'win-highlight', tag: w.isTsumo ? 'ツモ' : 'ロン' }));
    hand.appendChild(wt);
    box.appendChild(hand);
    const dora = el('div', 'result-dora');
    if (r.doraIndicators.length) {
      const d1 = el('div', '', 'ドラ表示 ');
      d1.appendChild(tileRow(r.doraIndicators, 'tiny'));
      dora.appendChild(d1);
    }
    if (w.uraIndicators && w.uraIndicators.length) {
      const d2 = el('div', '', '裏ドラ表示 ');
      d2.appendChild(tileRow(w.uraIndicators, 'tiny'));
      dora.appendChild(d2);
    }
    if (dora.childElementCount) box.appendChild(dora);
    const ul = el('ul', 'yaku-list');
    for (const y of w.yaku) {
      const li = el('li', y.isDora ? 'dora' : '');
      li.appendChild(el('span', '', y.name));
      li.appendChild(el('span', '', y.yakuman ? (y.yakuman > 1 ? `${y.yakuman}倍役満` : '役満') : `${y.han}翻`));
      ul.appendChild(li);
    }
    box.appendChild(ul);
    const sl = el('div', 'score-line');
    // 簡素化方式では符を出さない（fu が null）
    sl.textContent = w.yakumanCount ? '' : `${w.fu != null ? `${w.fu}符 ` : ''}${w.han}翻 `;
    sl.appendChild(el('span', 'label', w.label || ''));
    sl.appendChild(document.createTextNode(`  ${fmt(w.basePayment)}点`));
    box.appendChild(sl);
    if (w.shield && w.shield.matches.length) {
      const s = el('div', 'shield-result');
      for (const m of w.shield.matches) {
        const line = el('div', w.shield.disabledByOpenRiichi ? 'disabled' : 'blocked');
        line.appendChild(tileEl(m.tile, { cls: 'shield-tile' }));
        line.appendChild(document.createTextNode(w.shield.disabledByOpenRiichi
          ? ` ${nameOf(m.player)}の盾牌は待ち牌だが、オープン立直のため無効（${fmt(m.prevented)}点を支払い）`
          : ` ${nameOf(m.player)}は盾牌で支払い ${fmt(m.prevented)}点を防いだ`));
        s.appendChild(line);
      }
      box.appendChild(s);
    }
    if (w.exitedPayers && w.exitedPayers.length) {
      const s = el('div', 'shield-result');
      for (const x of w.exitedPayers) {
        s.appendChild(el('div', 'exited', `${nameOf(x.player)}は和了済みのため支払いなし（${fmt(x.prevented)}点の減収）`));
      }
      box.appendChild(s);
    }
    const extras = [];
    if (r.honba && r.honbaPoints !== 0) extras.push(`本場 ${r.honba}本`); // 簡素化方式は本場の加算なし
    if (w.kyoutakuGained) extras.push(`供託 +${fmt(w.kyoutakuGained * 1000)}点`);
    if (extras.length) box.appendChild(el('p', 'sub', extras.join(' / ')));
    return box;
  }

  function renderOverlay(v) {
    const ov = $('overlay');
    const box = $('overlayContent');
    if (v.state === 'game_over' && v.gameResult) {
      ov.hidden = false;
      const key = `over:${v.promptSeq}:${!!app.replay}`;
      if (box.dataset.key === key) return;
      box.dataset.key = key;
      box.innerHTML = '';
      box.appendChild(el('h2', '', '対局終了'));
      box.appendChild(el('p', 'sub', `${v.gameResult.roundLabel}で終局`));
      const tbl = el('table', 'score-table');
      for (const r of v.gameResult.ranking) {
        const tr = el('tr');
        tr.appendChild(el('td', '', `${r.rank}位`));
        tr.appendChild(el('td', '', `${r.name}${r.player === v.you && !app.replay ? '（あなた）' : ''}`));
        tr.appendChild(el('td', `num${r.score < 0 ? ' minus' : ''}`, `${fmt(r.score)}点`));
        tbl.appendChild(tr);
      }
      box.appendChild(tbl);
      if (app.replay) return;
      const acts = el('div', 'overlay-actions');
      acts.appendChild(button('牌譜を見る', '', () => send({ type: 'get_paifu' })));
      if (v.you === 0) {
        acts.appendChild(button('同じ設定でもう一度', 'btn-primary', () => send({ type: 'restart' })));
        acts.appendChild(button('部屋に戻る（設定変更）', '', () => send({ type: 'back_to_room' })));
      }
      acts.appendChild(button('ロビーに戻る', '', () => { clearSession(); location.href = '/'; }));
      box.appendChild(acts);
      return;
    }
    if (v.state !== 'result' || !v.result) { ov.hidden = true; box.dataset.key = ''; return; }
    ov.hidden = false;
    const ready = v.resultReady.includes(v.you);
    const key = app.replay ? `rp:${app.replay.round}:${app.replay.frame}:${v.you}` : `${v.promptSeq}:${ready}`;
    if (box.dataset.key === key) return;
    box.dataset.key = key;
    box.innerHTML = '';
    const r = v.result;
    if (r.kind === 'win') {
      const title = r.wins.length === 3 ? 'トリプルロン' : r.wins.length === 2 ? 'ダブロン' : (r.wins[0].isTsumo ? 'ツモ' : 'ロン');
      box.appendChild(el('h2', '', title));
      const nth = r.roundWinners && r.roundWinners.length > r.wins.length
        ? `（この局 ${r.roundWinners.length - r.wins.length + 1}人目の和了）` : '';
      box.appendChild(el('p', 'sub', `${r.roundLabel} ${r.honba}本場${nth}`));
      for (const w of r.wins) box.appendChild(winBlock(v, r, w));
    } else {
      box.appendChild(el('h2', '', DRAW_REASONS[r.reason] || '流局'));
      box.appendChild(el('p', 'sub', `${r.roundLabel} ${r.reason === 'kyuushu' && r.player != null ? `（${nameOf(r.player)}）` : ''}`));
      const hands = el('div', 'draw-hands');
      for (let k = 0; k < 4; k++) {
        const i = (v.you + k) % 4;
        const row = el('div', 'row');
        let status = '';
        if (r.won && r.won[i]) status = '和了済み';
        else if (r.reason === 'exhaustive') status = r.nagashi[i] ? '流し満貫' : (r.tenpai[i] ? 'テンパイ' : 'ノーテン');
        row.appendChild(el('strong', '', `${nameOf(i)} ${status}`));
        if (r.hands[i]) row.appendChild(tileRow(r.hands[i], 'tiny'));
        if (r.waits[i] && r.waits[i].length && r.hands[i]) {
          const w = el('span', 'waits', '待ち');
          w.appendChild(tileRow(r.waits[i], 'tiny'));
          row.appendChild(w);
        }
        hands.appendChild(row);
      }
      box.appendChild(hands);
      if (r.shieldMatches && r.shieldMatches.length) {
        const s = el('div', 'shield-result');
        for (const m of r.shieldMatches) {
          const line = el('div', m.disabledByOpenRiichi ? 'disabled' : 'blocked');
          line.appendChild(tileEl(m.tile, { cls: 'shield-tile' }));
          line.appendChild(document.createTextNode(m.disabledByOpenRiichi
            ? ` ${nameOf(m.player)}の盾牌は${nameOf(m.against)}の待ち牌だが、オープン立直のため無効（${fmt(m.prevented)}点を支払い）`
            : ` ${nameOf(m.player)}は盾牌で${nameOf(m.against)}へのノーテン罰符 ${fmt(m.prevented)}点を防いだ`));
          s.appendChild(line);
        }
        box.appendChild(s);
      }
    }
    const tbl = el('table', 'score-table');
    for (let k = 0; k < 4; k++) {
      const i = (v.you + k) % 4;
      const tr = el('tr', r.endWinner === i ? 'start-top' : '');
      tr.appendChild(el('td', '', nameOf(i)));
      tr.appendChild(el('td', 'num', fmt(r.scoresBefore[i])));
      const d = r.deltas[i];
      tr.appendChild(el('td', `num ${d > 0 ? 'plus' : d < 0 ? 'minus' : ''}`, signed(d)));
      tr.appendChild(el('td', 'num', `→ ${fmt(r.scoresAfter[i])}`));
      tbl.appendChild(tr);
    }
    box.appendChild(tbl);
    if (r.gameEnds) {
      box.appendChild(el('p', 'game-end-note', `${nameOf(r.endWinner)}が得点を得て単独トップになったため終局です。`));
    } else if (r.continues) {
      const left = 4 - r.roundWinners.length;
      box.appendChild(el('p', 'continue-note',
        `和了者の合計取得点 ${fmt(r.roundGain)}点 が ${fmt(r.minWinTotal)}点 に満たないため、残りの${left}人で局を続けます（和了 ${r.roundWinners.length}/${r.maxWinners}人）。`));
    }
    if (app.replay) return;
    const acts = el('div', 'overlay-actions');
    const label = r.gameEnds ? '最終結果へ' : r.continues ? '局を続ける' : '次の局へ';
    const b = button(ready ? '他の人を待っています…' : label, 'btn-primary', () => send({ type: 'result_ready' }));
    b.disabled = ready;
    acts.appendChild(b);
    box.appendChild(acts);
  }

  // ------------------------------------------------------------------ 牌譜モード
  // 牌譜（engine の paifu）は局ごとの場面の列。各場面に全員の手牌・河・副露・盾牌・点数が入っている。
  const SUIT_ORDER = { m: 0, p: 1, s: 2, z: 3 };
  function sortTiles(tiles) {
    return [...tiles].sort((a, b) => SUIT_ORDER[a.type] - SUIT_ORDER[b.type] || a.num - b.num ||
      (a.isRedDora ? 1 : 0) - (b.isRedDora ? 1 : 0) || a.id - b.id);
  }
  function replayTile(pf, id) {
    if (id == null || !pf.tiles[id]) return null;
    const [type, num, red] = pf.tiles[id];
    return { id, type, num, isRedDora: !!red };
  }
  // 局 r の場面数（最終局は最終結果の場面を1つ足す）
  function replayFrameCount(rp, r) {
    const pf = rp.paifu;
    return pf.rounds[r].frames.length + (r === pf.rounds.length - 1 && pf.gameResult ? 1 : 0);
  }

  function frameView() {
    const rp = app.replay;
    const pf = rp.paifu;
    const round = pf.rounds[rp.round];
    const frames = round.frames;
    const final = rp.frame >= frames.length;
    const f = frames[Math.min(rp.frame, frames.length - 1)];
    const T = id => replayTile(pf, id);
    const e = f.e || {};
    const players = [0, 1, 2, 3].map(i => {
      const drawnId = f.d[i] != null && f.h[i].includes(f.d[i]) ? f.d[i] : null;
      const w = f.w[i];
      return {
        idx: i,
        name: pf.names[i],
        seatWind: ((i - round.dealer + 4) % 4) + 1,
        score: f.sc[i],
        handCount: f.h[i].length,
        hand: sortTiles(f.h[i].filter(id => id !== drawnId).map(T)),
        drawnTile: T(drawnId),
        hasDrawn: drawnId != null,
        handOpen: true,
        melds: f.m[i].map(([type, ids, calledTileId, from, addedTileId]) => ({
          type, tiles: ids.map(T), calledTileId, from, addedTileId,
        })),
        discards: f.r[i].map(x => {
          const [id, fl] = Array.isArray(x) ? x : [x, ''];
          return { tile: T(id), tsumogiri: fl.includes('g'), riichi: fl.includes('r'), called: fl.includes('c'), ronTile: fl.includes('x') };
        }),
        // 古い牌譜の盾牌は id または裏向きフラグを持たない配列
        shields: f.s[i].map(x => {
          const [id, riichi, riverIndex = null, faceDown] = Array.isArray(x) ? x : [x];
          const tile = T(id);
          const hidden = faceDown && i !== rp.you;
          return { tile: hidden ? null : tile, riichi: !!riichi, riverIndex, faceDown: !!faceDown,
            redBack: hidden && pf.settings?.redBack !== false && !!tile.isRedDora };
        }),
        shieldSlots: pf.settings ? pf.settings.shieldSlots : 1,
        riichi: f.f[i].includes('R'),
        openRiichi: f.f[i].includes('O'),
        won: w ? { winTile: T(w[0]), isTsumo: !!w[1], order: w[2] } : null,
        waits: [],
        shanten: null,
        furiten: false,
      };
    });
    const isDiscard = (e.k === 'discard' || e.k === 'riichi') && e.t != null;
    let state = isDiscard ? 'claim' : 'turn';
    if (f.res) state = 'result';
    if (final) state = 'game_over';
    return {
      gameType: 'superchanta',
      replay: true,
      you: rp.you,
      state,
      roundIdx: round.roundIdx,
      roundLabel: round.label,
      endCheckActive: round.roundIdx >= 3,
      roundWinners: players.filter(p => p.won).map(p => p.idx),
      roundGain: null,
      honba: round.honba,
      kyoutaku: f.k,
      dealer: round.dealer,
      shieldSlots: pf.settings ? pf.settings.shieldSlots : 1,
      timeSettings: null,
      scores: [...f.sc],
      turnPlayer: e.p != null ? e.p : f.tp,
      promptSeq: 0,
      players,
      wall: { remaining: f.n, dora: round.dora.slice(0, f.dc)
        .filter((_, i) => pf.settings?.dora?.[i === 0 && !round.kanOnlyDora ? 'omote' : 'kan'] !== false).map(T) },
      claim: isDiscard ? { from: e.p, tile: T(e.t), kind: 'discard' } : null,
      actions: null,
      clocks: {},
      events: [],
      result: f.res || null,
      gameResult: final ? pf.gameResult : null,
      resultReady: [],
    };
  }

  function frameLabel() {
    const rp = app.replay;
    const round = rp.paifu.rounds[rp.round];
    const total = replayFrameCount(rp, rp.round);
    const head = `${round.label} ${round.honba}本場  ${rp.frame + 1}/${total}`;
    if (rp.frame >= round.frames.length) return `${head}  最終結果`;
    const e = round.frames[rp.frame].e || {};
    const who = e.p != null ? `${rp.paifu.names[e.p]} ` : '';
    const t = e.t != null ? tileLabel(replayTile(rp.paifu, e.t)) : '';
    const from = e.f != null ? `（${rp.paifu.names[e.f]}から）` : '';
    const text = {
      round_start: '配牌',
      draw: `${who}ツモ${e.l ? '（嶺上牌）' : ''}`,
      discard: `${who}打 ${t}${e.g ? '（ツモ切り）' : ''}`,
      riichi: `${who}${e.o ? 'オープン立直' : '立直'} ${t}`,
      shield: `${who}盾牌に ${t}`,
      riichi_shield: `${who}${e.o ? 'オープン立直' : '立直'}（盾牌に ${t}）`,
      pon: `${who}ポン ${t}${from}`,
      chi: `${who}チー ${t}${from}`,
      minkan: `${who}カン ${t}${from}`,
      ankan: `${who}暗槓 ${t}`,
      kakan_declare: `${who}加槓 ${t}`,
      kakan: `${who}加槓 ${t}`,
      tsumo: `${who}ツモ和了 ${t}`,
      ron: `${who}ロン ${t}${from}`,
      ryukyoku: DRAW_REASONS[e.r] || '流局',
      resume: '残りの人で局を続行',
      result: '精算',
    }[e.k] || e.k || '';
    return `${head}  ${text}`;
  }

  function renderReplay() {
    const rp = app.replay;
    if (!rp) return;
    app.view = frameView();
    render();
    const total = replayFrameCount(rp, rp.round);
    $('rpRound').value = String(rp.round);
    $('rpSeek').max = String(total - 1);
    $('rpSeek').value = String(rp.frame);
    const label = frameLabel();
    $('rpLabel').textContent = label;
    $('rpLabel').title = label; // 幅を固定して省略したときも全文を見られる
    $('rpPrev').disabled = rp.round === 0 && rp.frame === 0;
    $('rpNext').disabled = rp.round === rp.paifu.rounds.length - 1 && rp.frame === total - 1;
    $('rpPrevRound').disabled = rp.round === 0;
    $('rpNextRound').disabled = rp.round === rp.paifu.rounds.length - 1;
    $('rpPlay').textContent = rp.timer ? '⏸ 停止' : '▶ 再生';
  }

  function replayStep(delta) {
    const rp = app.replay;
    if (!rp) return false;
    let { round, frame } = rp;
    frame += delta;
    if (frame < 0) {
      if (round === 0) return false;
      round--;
      frame = replayFrameCount(rp, round) - 1;
    } else if (frame >= replayFrameCount(rp, round)) {
      if (round === rp.paifu.rounds.length - 1) return false;
      round++;
      frame = 0;
    }
    rp.round = round;
    rp.frame = frame;
    renderReplay();
    return true;
  }

  function replayGoRound(r) {
    const rp = app.replay;
    if (!rp || r < 0 || r >= rp.paifu.rounds.length) return;
    rp.round = r;
    rp.frame = 0;
    renderReplay();
  }

  function replayTogglePlay(force) {
    const rp = app.replay;
    if (!rp) return;
    const on = force !== undefined ? force : !rp.timer;
    clearInterval(rp.timer);
    rp.timer = null;
    if (on) {
      rp.timer = setInterval(() => {
        if (!replayStep(1)) replayTogglePlay(false);
      }, 800);
    }
    renderReplay();
  }

  function startReplay(paifu, you) {
    const ok = paifu && paifu.game === 'superchanta' && Array.isArray(paifu.rounds) && paifu.rounds.length &&
      Array.isArray(paifu.tiles) && Array.isArray(paifu.names) && paifu.rounds.every(r => Array.isArray(r.frames) && r.frames.length);
    if (!ok) { toast('牌譜を読み込めませんでした'); return; }
    if (!app.replay) {
      app.liveView = app.view;
      app.liveConnected = app.connected;
    } else {
      clearInterval(app.replay.timer);
    }
    app.replay = { paifu, you: Number.isInteger(you) && you >= 0 && you < 4 ? you : 0, round: 0, frame: 0, timer: null };
    const sel = $('rpRound');
    sel.innerHTML = '';
    paifu.rounds.forEach((r, i) => {
      sel.appendChild(Object.assign(document.createElement('option'), { value: String(i), textContent: `${r.label} ${r.honba}本場` }));
    });
    $('replayBar').hidden = false;
    $('optPanel').hidden = true;
    document.body.classList.add('replaying');
    $('overlayContent').dataset.key = '';
    show('game');
    fitTable();
    renderReplay();
  }

  function closeReplay() {
    const rp = app.replay;
    if (!rp) return;
    clearInterval(rp.timer);
    app.replay = null;
    $('replayBar').hidden = true;
    $('optPanel').hidden = false;
    document.body.classList.remove('replaying');
    $('overlayContent').dataset.key = '';
    app.view = app.liveView;
    app.connected = app.liveConnected;
    app.liveView = null;
    if (app.pendingLobby) {
      const msg = app.pendingLobby;
      app.pendingLobby = null;
      renderLobby(msg);
      return;
    }
    if (app.view) { fitTable(); render(); return; }
    $('overlay').hidden = true;
    show('lobby');
  }

  function saveReplay() {
    const rp = app.replay;
    if (!rp) return;
    const blob = new Blob([JSON.stringify({ ...rp.paifu, you: rp.paifu.you != null ? rp.paifu.you : rp.you })], { type: 'application/json' });
    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `superchanta-paifu-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  function initReplay() {
    $('rpPrev').addEventListener('click', () => replayStep(-1));
    $('rpNext').addEventListener('click', () => replayStep(1));
    $('rpPrevRound').addEventListener('click', () => replayGoRound(app.replay ? app.replay.round - 1 : 0));
    $('rpNextRound').addEventListener('click', () => replayGoRound(app.replay ? app.replay.round + 1 : 0));
    $('rpRound').addEventListener('change', e => replayGoRound(Number(e.target.value)));
    $('rpSeek').addEventListener('input', e => {
      if (!app.replay) return;
      app.replay.frame = Number(e.target.value);
      renderReplay();
    });
    $('rpPlay').addEventListener('click', () => replayTogglePlay());
    $('rpRotate').addEventListener('click', () => {
      if (!app.replay) return;
      app.replay.you = (app.replay.you + 1) % 4;
      $('overlayContent').dataset.key = '';
      renderReplay();
    });
    $('rpSave').addEventListener('click', saveReplay);
    $('rpClose').addEventListener('click', closeReplay);
    $('paifuFile').addEventListener('change', e => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        let pf = null;
        try { pf = JSON.parse(reader.result); } catch (_) { pf = null; }
        startReplay(pf, pf && pf.you);
      };
      reader.readAsText(file);
    });
    document.addEventListener('keydown', e => {
      if (!app.replay || e.target.closest('input, select, textarea')) return;
      const keys = {
        ArrowLeft: () => replayStep(-1),
        ArrowRight: () => replayStep(1),
        ArrowUp: () => replayGoRound(app.replay.round - 1),
        ArrowDown: () => replayGoRound(app.replay.round + 1),
        ' ': () => replayTogglePlay(),
      };
      if (keys[e.key]) { e.preventDefault(); keys[e.key](); }
    });
  }

  // ------------------------------------------------------------------ init
  function init() {
    const params = new URLSearchParams(location.search);
    $('playerName').value = app.prefs.name || 'プレイヤー';
    if (params.get('room')) $('roomIdInput').value = params.get('room').toUpperCase();
    for (const [id, opts] of [['setStandard', STANDARD_SEC_OPTIONS], ['setReserve', RESERVE_SEC_OPTIONS], ['setShieldSlots', SHIELD_SLOT_OPTIONS],
      ['setMinWinTotal', MIN_WIN_TOTAL_OPTIONS], ['setMaxWinners', MAX_WINNERS_OPTIONS]]) {
      const sel = $(id);
      for (const v of opts) sel.appendChild(Object.assign(document.createElement('option'), { value: String(v), textContent: v >= 1000 ? fmt(v) : String(v) }));
    }
    for (const id of ['setUnlimited', 'setStandard', 'setReserve', 'setShieldSlots', 'setShieldOrientation',
      ...RED_DORA_INPUTS.map(([id]) => id), ...DORA_INPUTS.map(([id]) => id),
      'setMinWinTotal', 'setMaxWinners', 'setDoubleRon', 'setTripleRon', 'setKyuushu', 'setSuufon', 'setSuucha', 'setSuukaikan', 'setScoring']) $(id).addEventListener('change', sendSettings);
    $('btnSettingsExport').addEventListener('click', exportSettings);
    $('btnSettingsImport').addEventListener('click', () => $('settingsFile').click());
    $('settingsFile').addEventListener('change', e => {
      importSettingsFile(e.target.files[0]);
      e.target.value = '';
    });
    $('btnYakuReset').addEventListener('click', () => {
      if (app.defaultYakuTable) sendSettings({ yakuTable: app.defaultYakuTable });
    });
    const optBox = $('optPanel');
    for (const [k, id, label] of OPTION_DEFS) {
      const lab = el('label');
      const cb = Object.assign(document.createElement('input'), { type: 'checkbox', id });
      cb.addEventListener('change', () => {
        app.opts[k] = cb.checked;
        if (app.view) { render(); maybeAutoAct(app.view); }
      });
      lab.append(cb, ` ${label}`);
      optBox.appendChild(lab);
    }
    resetOpts();
    $('setRiverGaps').checked = app.prefs.riverGaps !== false;
    $('setRiverGaps').addEventListener('change', e => {
      app.prefs.riverGaps = e.target.checked;
      saveJSON(PREF_KEY, app.prefs);
      if (app.view) render();
    });
    initReplay();
    $('shields-me').addEventListener('click', onShieldAreaClick);
    const updateMute = () => { $('btnMute').textContent = audio.settings.muted ? '消音中' : '音'; };
    updateMute();
    $('btnMute').addEventListener('click', () => { audio.unlock(); audio.toggleMute(); updateMute(); });

    const name = () => {
      const n = $('playerName').value.trim() || 'プレイヤー';
      app.prefs.name = n;
      saveJSON(PREF_KEY, app.prefs);
      return n;
    };
    const createRoom = () => {
      audio.unlock();
      send({
        type: 'create_room', gameType: 'superchanta', playerName: name(),
        settings: {
          time: app.prefs.time, shieldSlots: app.prefs.shieldSlots, shieldOrientation: app.prefs.shieldOrientation,
          yakuTable: app.prefs.yakuTableVersion === YAKU_TABLE_VERSION ? app.prefs.yakuTable : null,
          redDora: app.prefs.redDora, dora: app.prefs.dora, continuation: app.prefs.continuation,
          ron: app.prefs.ron, abortiveDraws: app.prefs.abortiveDraws, suukaikan: app.prefs.suukaikan,
          scoring: app.prefs.scoring,
        },
      });
    };
    $('btnCreate').addEventListener('click', createRoom);
    const join = () => {
      audio.unlock();
      const id = $('roomIdInput').value.trim().toUpperCase();
      if (!id) { $('lobbyStatus').textContent = '部屋IDを入力してください'; return; }
      send({ type: 'join_room', gameType: 'superchanta', roomId: id, playerName: name() });
    };
    $('btnJoin').addEventListener('click', join);
    $('roomIdInput').addEventListener('keydown', e => { if (e.key === 'Enter') join(); });
    $('btnStart').addEventListener('click', () => { audio.unlock(); send({ type: 'start_game' }); });
    $('btnCopyLink').addEventListener('click', async () => {
      const url = `${location.origin}/?room=${app.session ? app.session.roomId : ''}`;
      try { await navigator.clipboard.writeText(url); toast('招待リンクをコピーしました'); } catch (_) { prompt('招待リンク', url); }
    });
    window.addEventListener('resize', fitTable);
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && (app.mode.riichi || app.mode.shield)) { app.mode = { riichi: null, shield: false }; render(); }
    });

    let saved = null;
    try { saved = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null'); } catch (_) { saved = null; }
    connect(() => {
      if (saved) {
        app.session = saved;
        send({ type: 'reconnect_room', roomId: saved.roomId, playerIdx: saved.playerIdx, reconnectToken: saved.token });
      }
    });
  }

  init();
})();
