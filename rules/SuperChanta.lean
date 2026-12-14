import SuperChanta.Play

/-! # V　公開情報・証明・検算
卓の完全情報と各家の観測を区別する。実牌番号の同種同色間の差は観測しない。 -/
namespace SuperChanta

inductive Face where
  | front (k : Kind) (aka : Bool)
  | back (aka : Bool)
  deriving BEq, Repr

def face (shown : Bool) (t : Tile) : Face :=
  if shown then .front (kind t) (red t) else .back (red t)

structure View where
  hand : List Face
  drawn : Option Face
  shield : Option Face
  wait : List Kind
  deriving Repr

/-- 非公開の手牌は赤背の数だけを伝え、ツモ牌の赤背は個別に伝える。
河と確定面子、点数、供託、立直宣言、和了牌、残り山枚数、公開済み表示牌は公開。 -/
def observe (s : Table) (viewer owner : Seat) : View :=
  let p := s.player owner
  let visible := viewer == owner || p.publicHand || !p.active
  let drawn := match s.phase with
    | .turn i t _ => if i == owner then t else none
    | _ => none
  let reds := (p.hand.filter red).length
  let hand := if visible then p.hand.map (face true)
    else List.replicate reds (.back true) ++ List.replicate (p.hand.length-reds) (.back false)
  ⟨hand,drawn.map (face visible),p.shield.map (face (viewer == owner || p.revealed)),
    if visible && p.active && drawn.isNone then p.wait else []⟩

/-- 供託を別勘定にした全対人精算の零和性。支払い免除や複数和了を含む。 -/
theorem conservation (m : Payment) :
    balance m 0 + balance m 1 + balance m 2 + balance m 3 = 0 := by
  simp [balance,seats]
  omega

theorem cap (n : Nat) (h : 16 ≤ n) : base n = 8000 := by
  unfold base
  split <;> omega

theorem beforeEastFour (n : Nat) (h : n < 3) (d p : Seat → Int) :
    ends n d p = false := by
  simp [ends, Nat.not_le.mpr h]

theorem stopAtTwo (gain : Int) (n left : Nat) (h : n ≥ 2) :
    continues gain n left = false := by
  simp [continues, Nat.not_lt.mpr h]

theorem openIgnoresShield (a b : Player) (h : b.publicHand = true) :
    a.block b = false := by simp [Player.block,h]

theorem noPlayAfterEnd (s : Table) (h : s.phase = .finished) (a : Move) (rs : Replies) :
    play s a rs = none := by simp [play,h]

theorem noDealAfterEnd (s : Table) (h : s.phase = .finished) (deck : List Tile) :
    deal s deck = none := by
  have ne : (Phase.finished == Phase.deal) = false := rfl
  simp [deal,h,guard,ne]

-- 役ごとの境界例。#guard は計算結果が偽ならビルドに失敗する。
#guard total (situation {ready := true, publicHand := true, early := true}) == 2
#guard (sevenAwards [1,1,1,1,10,10,10,10,19,19,19,19,27,27]) ==
  [("七対子",2),("三色同対",2),("三色同四",2)]
#guard mirror [0,1,2,4,5,6,18,19,20,22,23,24]
#guard !mirror [0,1,2,4,5,6,18,19,20,22,23,25]
#guard (sevenAwards [1,1,1,1,3,3,6,6,10,10,12,12,15,15]).contains ("鏡同和",3)
#guard waits [1,5,9,49,53,57,97,101,105,108,109,110,111] [] == [27]
#guard !continues 8000 1 1 && continues 7999 1 1 && !continues 7999 1 0
#guard !ends 3 (fun _ => 1) (fun _ => 0)
#guard ends 3 (fun i => if i == 1 then 1 else 0) (fun i => if i == 1 then 1 else 0)

private def quads : List Meld := [1,10,19].map fun k =>
  ⟨⟨k,false,true,true⟩,(List.range 4).map (4*k+·)⟩
private def fourCalls : List Meld := ⟨⟨3,true,true,false⟩,[13,17,21]⟩::quads
private def results (draw : Bool) :=
  ((evaluate {draw} [108] fourCalls 109).getD default).awards
#guard (results false).contains ("十二落抬",1) && !(results true).contains ("十二落抬",1)
#guard [("三色同四",2),("三槓子",6),("三色同刻",6)].all (results true).contains
#guard (evaluate {} [1,5,9,17,21,25,73,77,81,89,93,97,29] [] 30).any
  (fun s => s.awards.contains ("鏡同和",3))
#guard (evaluate {} [1,5,9,49,53,57,97,101,105,108,109,124,125] [] 126).any
  (fun s => s.awards.contains ("五門斉",2))
#guard (evaluate {} [49,53,57,97,101,105,108,109,124,125]
  [⟨⟨0,true,true,false⟩,[1,5,9]⟩] 126).any (fun s => s.awards.contains ("五門斉",1))

-- 実際の洗牌・配牌から第1打を経て次席へ。重複牌の山は拒否する。
#guard (replay 0 [.shuffle (List.replicate 136 0)]).isNone
#guard (replay 0 [.shuffle (List.range 136),.move (.discard 52 true .silent) passes]).any
  (fun s => s.live.length == 67 && s.phase == .turn 1 (some 53) false &&
    (s.player 0).shield == some 52 && (s.player 0).river.isEmpty)
end SuperChanta

namespace SuperChanta
/-! ## 対局全体の実行例
毎局、親が第1ツモを盾に置き、南家が国士無双・地和をツモる。
東四局の精算で全員同点となり、南一局で初めて終了する。 -/
private def exampleDeck : List Tile :=
  let south := (kinds.filter outside).map (4*·)
  let rest := (List.range 136).filter fun t => !south.contains t && t != 1
  rest.take 13 ++ south ++ (rest.drop 13).take 27 ++ [1] ++ rest.drop 40
private def oneRound : List Event :=
  [.shuffle exampleDeck, .move (.discard (exampleDeck[52]!) true .silent) passes,
    .move .win passes]
private def rounds (n : Nat) := replay 0 (List.replicate n oneRound).flatten
#guard (rounds 4).any fun s => s.phase == .deal && s.roundNo == 4 && seats.all (s.points · == 0)
#guard (rounds 5).any fun s => s.phase == .finished && s.ranking == [1,2,3,0] &&
  seats.map s.points == [-32000,64000,-16000,-16000]
#guard (rounds 6).isNone
end SuperChanta

namespace SuperChanta
-- 69枚をすべてツモ切りし、鳴きも和了も選ばず荒牌流局する。
private def exhaustiveCheck := (replay 0 (.shuffle (List.range 136) ::
  ((List.range 69).map fun n => .move (.discard (52+n) false .silent) passes))).any
    (fun s => s.phase == .deal && s.live.isEmpty && (seats.map s.points).sum == 0)
#guard exhaustiveCheck
end SuperChanta

namespace SuperChanta
-- 東四局の流局。既に首位の人も、今回初めて首位に立った人も同じ条件を使う。
private def drawLeader (prior : Int) : Table :=
  let s : Table := {
    starter := 0, roundNo := 3, points := fun i => if i == 0 then prior else 0,
    player := fun i => if i == 0 then {hand := [1,5,9,49,53,57,97,101,105,108,109,110,111]} else {}}
  settle s (drawPayments s) []
#guard (drawLeader 1000).phase == .finished && (drawLeader (-1000)).phase == .finished
#guard (drawLeader (-4000)).phase == .deal
end SuperChanta

namespace SuperChanta
-- 24s 666s 888s 222s 發發。和了牌だけを通常の三索（81）と赤三索（80）で比較。
private def greenCheck (w : Tile) :=
  evaluate {} [76,84,92,93,94,100,101,102,77,78,79,128,129] [] w
#guard (greenCheck 81).any fun s => s.awards == [("緑一色",1)]
#guard (greenCheck 80).any fun s => s.multiples == 0 && s.awards.contains ("赤ドラ",1)
end SuperChanta

namespace SuperChanta
-- 南家は国士無双の中待ち。東家が中の4枚目を引いた局面で暗槓と加槓を比較する。
private def kanExample (pon : Bool) : Table :=
  let rest := [4,8,12,16,20,24,28,40,44,48]
  let east : Player := if pon then
    {hand := rest, melds := [⟨⟨33,false,true,false⟩,[132,133,134]⟩]}
    else {hand := [132,133,134] ++ rest}
  let south : Player := {hand := [0,32,36,68,72,104,108,112,116,120,124,128,129]}
  {starter := 0, phase := .turn 0 (some 135) false, intact := false,
   live := [50,51], reserve := [52], indicators := [53],
   player := fun i => if i == 0 then east else if i == 1 then south else {}}
private def southRon : Replies := fun i => if i == 1 then .ron else .pass
#guard (play (kanExample false) (.concealedKan 33) southRon).isNone
#guard (play (kanExample false) (.concealedKan 33)).any fun s =>
  s.phase == .turn 0 (some 52) true && s.shown == 1 && !(s.player 1).temporary
#guard (play (kanExample true) (.addKan 135) southRon).any fun s =>
  s.points 1 == 32000 && (s.player 1).won == some 135
end SuperChanta
