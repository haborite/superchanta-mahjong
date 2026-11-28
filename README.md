# スーパーチャンタ麻雀

超帯么九麻雀 — 盾牌とオープン立直のある4人打ち立直麻雀のWebゲームです。

公開URL: https://superchanta.haborite.com/

ルールの詳細は [docs/superchanta-spec.md](docs/superchanta-spec.md) を参照してください。

## 動かし方

```sh
npm install
npm start          # http://localhost:8791
npm run dev        # http://localhost:8792（ファイル変更で再起動）
npm test
```

ポートは環境変数 `PORT` で変えられます。

## 構成

- `server.js` — 静的ファイル配信と WebSocket の窓口
- `src/game/` — 対局エンジン・役判定・NPC・部屋
- `src/mahjong/`, `src/riichi/` — 牌・手牌分解・シャンテン数・点数計算（[盾麻雀](https://github.com/haborite/dunpai-mahjong) から移したもの）
- `public/` — クライアント
- `deploy/` — systemd ユニットと nginx 設定の例

## 由来

[dunpai-mahjong](https://github.com/haborite/dunpai-mahjong)（盾麻雀）の一部として開発され、独立したリポジトリに分けました。

## クレジット

効果音は Tスタ さんの素材です。詳しくは [public/sounds/CREDITS.md](public/sounds/CREDITS.md) を参照してください。
