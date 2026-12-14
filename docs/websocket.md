# スーパーチャンタ麻雀 WebSocket API v1

ブラウザを使わずに外部プログラムで対局するための通信仕様。1接続につき1席を操作する。メッセージは UTF-8 の JSON オブジェクト1個を1メッセージで送る。牌や席の番号は0始まり。

## 接続先の確認

| サーバー | 起動方法 | WebSocket | 対象 |
| --- | --- | --- | --- |
| 通常 | `npm start` | `ws://localhost:8791/` | Webプレイヤーを含む通常対局 |
| 学習 | `npm run training` | `ws://127.0.0.1:8793/` | 自己対局、再現実験、内蔵NPCとの対戦 |

両サーバーで次の HTTP GET を提供する。HTTPS 経由の接続には同じホストの wss を使う。

- `/api/v1` は version、training、websocketPath、documentation、example、roomTtlMs を返す。学習を始める前に version が 1、training が true であることを確認する。
- `/api/v1/protocol` はこの仕様書。 `/api/v1/selfplay.py` は Python クライアント。

学習サーバーは通常のWeb対局と別プロセスで、初期値ではループバックだけに待ち受ける。別マシンから使う例は `ssh -N -L 8793:127.0.0.1:8793 user@server`。手元のクライアントは既定のURLを使える。待受アドレスは TRAINING_HOST、ポートは PORT で変更できる。ログイン認証やTLSを内蔵していないため、学習用ポートは信頼できるネットワークに限定する。公開Webサーバーでの大量対局は想定しない。

## Pythonで連続対局する

サーバー側で `npm ci` と `npm run training` を実行する。クライアント側では Python 3.10 以降を使い、リポジトリ直下で次を実行する。

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r examples/requirements.txt
.venv/bin/python examples/selfplay.py --games 10 --seats 4 --seed 7 --output runs/demo
```

別マシンでクライアントだけ用意する場合は、接続先の `/api/v1/selfplay.py` を保存し、`python -m pip install 'websockets>=15,<17'` で実行できる。URLは `--url` で指定する。

- `--seats` は外部で操作する席数（1〜4）。残りは内蔵NPC。各エージェントにはその席の観測だけを渡す。サンプルの `choose(view)` を学習モデルに置き換える。
- `--seed 7` は初戦が7、次戦が8と順に進む。省略時は対局ごとにサーバーが抽選する。同一局面で手法を比較するときは、各試行に同じ seed を指定する。
- 各対局の結果を標準出力に JSON で1行ずつ出す。出力先を指定すると `steps.jsonl` に決定時点の観測・行動・報酬・終了フラグが追記され、完全情報の牌譜を `<gameId>.json` に保存する。学習データを席ごとに分けるキーは (gameId, seat)。
- サンプルの報酬は、行動直前から同じ席の次の判断時点または終局までの持ち点差。精算確認も行動に含む。最終行の done は true で ranking が付く。完全情報の牌譜や他席の観測を、対局中の自席の入力には混ぜない。

## 通信の順序

### 1. 入室

学習サーバーへの最初の接続で送る。

```json
{"type":"create_room","training":true,"playerName":"Agent0"}
```

通常サーバーでは training を省略する。設定を変える場合は settings にオブジェクトを渡す。学習時は常に時間無制限で、NPCの思考待ちと精算待ち、立直後の自動打牌の演出待ちを省く。他のルールはWeb版と共通。

room_created の roomId、playerIdx、reconnectToken を保存する。playerIdx が 0 の接続がホスト。合流するエージェントはそれぞれ別の接続から送る。

```json
{"type":"join_room","roomId":"ABC123","playerName":"Agent1"}
```

room_joined で自席と再接続用トークンを受け取る。接続を並行に開いた場合はサーバーが返した playerIdx を使う。入室順は接続開始順と異なることがある。lobby に players、settings、yakuDefs、defaultYakuTable が届く。設定を変更する場合は待機中にホストが update_settings と settings 全体を送る。

### 2. 開始

全エージェントの入室を待ってホストが送る。空席はNPCになる。

```json
{"type":"start_game","seed":7}
```

seed は学習用の start_game、restart、reset で指定できる整数（1〜4294967295）。起家と洗牌を決める。同じバージョン・設定・席順・行動列で再現できる。対局IDや時刻、通信の到着順は再現対象外。seed は終局時の view.seed と牌譜で取得できる。未来の山を推定できる情報なので対局中のポリシーには渡さない。

### 3. 観測と行動

サーバーは全席に各自の視点の state を送る。以下はフィールドを抜粋した例。

```json
{"type":"state","roomId":"ABC123","gameId":"example","training":true,"view":{"you":0,"state":"turn","promptSeq":12,"legalActions":[{"type":"discard","tileId":42,"shield":false}]}}
```

学習サーバーでは **view.legalActions が空なら待機する**。空でなければ1つ選び、state 直下の gameId と view.promptSeq を加えてそのまま送る。候補の配列番号は局面ごとに変わる。

```json
{"type":"discard","tileId":42,"shield":false,"gameId":"example","promptSeq":12}
```

同じ要求が複数回届くことがある。各席で (gameId, promptSeq) ごとに一度だけ応答する。通常サーバーではこの2項目は任意で、送れば照合される。通常サーバーの候補は view.actions を使う。

| view.state | 行動 |
| --- | --- |
| turn | 自席の打牌・立直・暗槓・加槓・ツモなど。actions.auto は自動打牌 |
| claim | ロン・チー・ポン・大明槓・見送り。要求を受けた席だけが応答する |
| result | 精算結果を受信した全席が result_ready を送る。局の続行、次局、終局のいずれかに進む |
| game_over | 対局終了。最終報酬と順位を記録してから次の対局へ進む |

| 行動の type | フィールドと意味 |
| --- | --- |
| discard | tileId は候補の実牌ID。盾は shield、立直は riichi、オープン立直は riichi と open を true にする |
| ankan / kakan | 暗槓は kind（例 1m）、加槓は tileId。暗槓への槍槓は国士無双でも不可 |
| chi / pon / minkan | tileIds は手牌から選ぶ実牌IDの配列。対象の打牌は含めない |
| tsumo / ron / pass | ツモ、ロン、見送り |
| kyuushu | 九種九牌を設定で採用した場合のみ |
| result_ready | 精算を確認。学習用では制限時間がないので必ず送る |

### 観測フィールド

| キー | 内容 |
| --- | --- |
| state.gameId | 対局ごとに新しい UUID。再接続しても同じ |
| state.connected / isNpc | 各席の接続状況、NPCフラグ |
| view.you / turnPlayer | 自席と手番。鳴きの応答可否は手番ではなく合法手で判断する |
| view.players[i] | hand、drawnTile、discards、melds、shields、riichi、waits、furiten、won など |
| view.wall | remaining、dora、kanCount、rinshanLeft |
| view.scores / dealer / firstDealer | 席順の点数配列、親、起家 |
| view.roundIdx / honba / kyoutaku | 東1局が0の局番号、本場数、供託の本数 |
| view.roundWinners / roundGain | 同じ局で和了済みの席と合計取得点 |
| view.claim | 鳴き・ロンの対象の from、tile、kind |
| view.actions | 行動種別ごとの候補。turn は discardable、riichiDiscards、shield、ankan、kakan、tsumo 等。claim は ron、chi、pon、minkan 等 |
| view.result | 精算ごとの deltas、scoresBefore、scoresAfter、continues、gameEnds など |
| view.gameResult | 終局時の ranking。各要素は player、name、score、rank |

自席の hand と drawnTile は別。牌は id、type（m/p/s/z）、num、isRedDora で表す。字牌は1〜7の順に東南西北白發中。他家の非公開手牌は null。赤背は redBackCount、drawnRedBack、shields[].redBack で観測できる。学習用では毎回の yakuTable を省くため、設定は入室時に保持する。

### 4. 終局と次の対局

以下の gameId は直近の state の値を使う。学習サーバーでは必須。制御メッセージに promptSeq は不要。

| メッセージ | 条件と効果 |
| --- | --- |
| `{"type":"get_paifu","gameId":"example"}` | 終局後のみ。要求した席に type=paifu と paifu を返す。全席の手牌を含む |
| `{"type":"restart","gameId":"example","seed":8}` | ホストが終局後に同じメンバー・設定で再戦 |
| `{"type":"reset","gameId":"example","seed":7}` | 学習専用。ホストが対局を打ち切り新規開始。前の対局の牌譜は破棄 |
| `{"type":"back_to_room","gameId":"example"}` | ホストが終局後に待機室に戻る。NPCを外してメンバーを募れる |
| `{"type":"close_room","gameId":"example"}` | 学習専用。ホストが部屋を破棄。待機中は gameId 不要。room_closed を返して全接続を閉じる |

次の対局が始まると前の牌譜は取得できない。全席が終局を受信し、必要な牌譜の保存も終わってからホストが再戦を要求する。

### 切断とエラー

再接続時は新しいソケットで `{"type":"reconnect_room","roomId":"ABC123","playerIdx":0,"reconnectToken":"..."}` を送る。トークンは本人だけが保管する。room_rejoined と最新の lobby または state が届く。state が先に届く場合もある。再接続前のソケットからは操作できない。

学習中に切断した席の行動は自動代行しない。全外部接続が切れると学習用は1分、通常は30分後に部屋と牌譜を回収する。ROOM_TTL_MS で変更可能。再接続で回収を取り消す。サーバー再起動時にはすべての部屋が消える。

エラーは type=error、code、message で返す。stale_game は対局違い、stale_prompt は要求番号違い、not_requested は応答済みまたは自席の要求なし。これらは古い行動を再送せず最新の state から判断し直す。invalid_action は合法手を確認する。invalid_seed、mode_mismatch、training_only はシードまたは接続先を確認する。room_not_found、reconnect_failed は部屋の消滅や接続情報の不一致を確認する。
