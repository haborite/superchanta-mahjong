"""WebSocket v1 example. Install websockets>=15,<17. No game engine imports."""
import argparse
import asyncio
import json
from collections import Counter
from contextlib import AsyncExitStack
from pathlib import Path

from websockets.asyncio.client import connect


async def send(ws, **message):
    await ws.send(json.dumps(message))


async def receive(ws, expected):
    while True:
        data = json.loads(await ws.recv())
        if data["type"] == "error":
            raise RuntimeError(data)
        if data["type"] == expected:
            return data


def choose(view):
    """Replace this policy with a model. Only the acting player's view is passed."""
    legal = view["legalActions"]
    for kind in ("tsumo", "ron", "result_ready", "pass"):
        for action in legal:
            if action["type"] == kind:
                return action
    # Simple closed-hand policy: keep pairs, declare riichi when possible.
    me = view["players"][view["you"]]
    hand = me["hand"] + ([me["drawnTile"]] if me["drawnTile"] else [])
    by_id = {t["id"]: t for t in hand}
    counts = Counter((t["type"], t["num"]) for t in hand)

    def priority(action):
        t = by_id[action["tileId"]]
        return (bool(action.get("riichi")), counts[t["type"], t["num"]] % 2,
                not t.get("isRedDora"), not action.get("open"), not action["shield"])

    return max((a for a in legal if a["type"] == "discard"), key=priority)


async def play_seat(ws, log):
    last_request = None
    pending = None
    while True:
        msg = await receive(ws, "state")
        v = msg["view"]
        seat = v["you"]
        request = (msg["gameId"], v["promptSeq"])
        done = v["state"] == "game_over"
        if not done and (not v["legalActions"] or request == last_request):
            continue
        if log and pending:
            # Reward spans the interval until this seat's next decision or termination.
            pending["reward"] = v["scores"][seat] - pending["view"]["scores"][seat]
            pending["done"] = done
            if done:
                pending["ranking"] = v["gameResult"]["ranking"]
            log.write(json.dumps(pending, ensure_ascii=False) + "\n")
        if done:
            return msg
        action = choose(v)
        last_request = request
        if log:
            pending = {"gameId": msg["gameId"], "seat": seat, "view": v, "action": action}
        await send(ws, **action, gameId=msg["gameId"], promptSeq=v["promptSeq"])


async def main(args):
    async with AsyncExitStack() as stack:
        clients = []
        for i in range(args.seats):
            ws = await stack.enter_async_context(connect(args.url, max_size=None, proxy=None))
            clients.append(ws)
            if i == 0:
                await send(ws, type="create_room", playerName="Agent0", training=True)
                created = await receive(ws, "room_created")
                if not created.get("training"):
                    raise RuntimeError("Use the dedicated training server.")
                room = created["roomId"]
            else:
                await send(ws, type="join_room", playerName=f"Agent{i}", roomId=room)
                await receive(ws, "room_joined")
        if args.output:
            args.output.mkdir(parents=True, exist_ok=True)
        log = stack.enter_context((args.output / "steps.jsonl").open("a", encoding="utf-8")) if args.output else None
        host = clients[0]
        for episode in range(args.games):
            command = {"type": "start_game"} if not episode else {"type": "restart", "gameId": game_id}
            if args.seed is not None:
                command["seed"] = (args.seed - 1 + episode) % 0xffffffff + 1
            await send(host, **command)
            results = await asyncio.gather(*(play_seat(ws, log) for ws in clients))
            game_id = results[0]["gameId"]
            v = results[0]["view"]
            assert all(m["gameId"] == game_id and m["view"]["scores"] == v["scores"] for m in results)
            if args.output:
                await send(host, type="get_paifu", gameId=game_id)
                data = await receive(host, "paifu")
                assert data["gameId"] == game_id
                (args.output / f"{game_id}.json").write_text(
                    json.dumps(data["paifu"], ensure_ascii=False), encoding="utf-8")
                log.flush()
            print(json.dumps({"gameId": game_id, "seed": v["seed"], "scores": v["scores"],
                              "ranking": v["gameResult"]["ranking"]}, ensure_ascii=False), flush=True)
        await send(host, type="close_room", gameId=game_id)
        await receive(host, "room_closed")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", default="ws://127.0.0.1:8793/")
    parser.add_argument("--games", type=int, default=2)
    parser.add_argument("--seats", type=int, choices=range(1, 5), default=4)
    parser.add_argument("--seed", type=int)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    if args.games < 1 or (args.seed is not None and not 1 <= args.seed <= 0xffffffff):
        parser.error("games must be positive and seed must be 1..4294967295")
    asyncio.run(main(args))
