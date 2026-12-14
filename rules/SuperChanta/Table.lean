import SuperChanta.Score

/-! # III　卓と精算
席は巡目順の巡回群 Z/4Z。点棒は負数可。局番号は東一局を0とし連荘時は不変。
ツモ牌は打牌直前まで手牌と分離する。待ち牌の計算にはツモ牌を含めない。 -/
namespace SuperChanta
abbrev Seat := Fin 4
def seats : List Seat := [0,1,2,3]
def after (p : Seat) : List Seat := [p+1,p+2,p+3]
structure Player where
  hand : List Tile := []
  melds : List Meld := []
  river : List Tile := []
  spoiled : Bool := false
  shield : Option Tile := none
  revealed : Bool := false
  ready : Bool := false
  publicHand : Bool := false
  early : Bool := false
  ippatsu : Bool := false
  temporary : Bool := false
  permanent : Bool := false
  won : Option Tile := none
  deriving Inhabited, Repr

def Player.active (p : Player) := p.won.isNone
def Player.first (p : Player) := p.river.isEmpty && p.shield.isNone
def Player.wait (p : Player) := waits p.hand p.melds
def Player.block (p w : Player) :=
  !w.publicHand && p.shield.any (fun t => w.wait.contains (kind t))
def Player.furiten (p : Player) :=
  p.temporary || p.permanent || p.river.any (fun t => p.wait.contains (kind t)) ||
  (p.revealed && p.shield.any fun t => p.wait.contains (kind t))
def Player.nagashi (p : Player) := p.active && !p.spoiled && !p.river.isEmpty &&
  p.river.all (fun t => outside (kind t))

inductive Phase where
  | deal
  | turn (who : Seat) (drawn : Option Tile) (replacement : Bool)
  | finished
  deriving BEq, Repr, Inhabited

structure Table where
  starter : Seat
  roundNo : Nat := 0
  repeats : Nat := 0
  points : Seat → Int := fun _ => 0
  pool : Nat := 0
  player : Seat → Player := fun _ => {}
  live : List Tile := []
  reserve : List Tile := []
  indicators : List Tile := []
  ura : List Tile := []
  shown : Nat := 0
  pending : Nat := 0
  intact : Bool := true
  gain : Int := 0
  phase : Phase := .deal

def Table.dealer (s : Table) : Seat := s.starter + ⟨s.roundNo%4,by omega⟩
def Table.put (s : Table) (p : Seat) (u : Player) : Table :=
  {s with player := fun q => if p == q then u else s.player q}
def Table.active (s : Table) := seats.filter fun i => (s.player i).active
def Table.next (s : Table) (p : Seat) :=
  ((after p).find? fun i => (s.player i).active).getD p
def Table.interrupt (s : Table) : Table :=
  {s with intact := false, player := fun i => {s.player i with ippatsu := false}}
def Table.showPending (s : Table) : Table := {s with shown := s.shown+s.pending, pending := 0}
def Table.result (s : Table) (i : Seat) (w : Tile) (draw replacement rob : Bool) :=
  let p := s.player i
  let c : Context := {
    seat := 27 + (i-s.dealer).val, roundWind := 27 + (s.roundNo/4)%4
    draw, replacement, rob, last := s.live.isEmpty, first := s.intact && p.first
    ready := p.ready, early := p.early, publicHand := p.publicHand, ippatsu := p.ippatsu
    indicators := s.indicators.take s.shown, ura := s.ura.take s.shown }
  evaluate c p.hand p.melds w

def Table.ranking (s : Table) := seats.mergeSort fun i j =>
  s.points i > s.points j || (s.points i == s.points j && (i-s.starter).val <= (j-s.starter).val)

/-- 未和了者間の支払行列。行が支払人、列が受取人。 -/
abbrev Payment := Seat → Seat → Nat
def balance (m : Payment) (i : Seat) : Int :=
  (seats.map fun j => Int.ofNat (m j i) - Int.ofNat (m i j)).sum

def share (dealer payer winner : Seat) (basic : Nat) :=
  basic * (if dealer == payer || dealer == winner then 2 else 1)

def drawPayments (s : Table) : Payment :=
  let active := s.active
  let t := (active.filter fun i => !(s.player i).wait.isEmpty).length
  let flow := active.any fun i => (s.player i).nagashi
  fun i j =>
    let a := s.player i
    let b := s.player j
    if i == j || !a.active || !b.active then 0
    else if flow then (if b.nagashi then share s.dealer i j 2000 else 0)
    else if a.wait.isEmpty && !b.wait.isEmpty && !a.block b then 3000 / (t*(active.length-t))
    else 0

def ends (n : Nat) (delta points : Seat → Int) : Bool :=
  n >= 3 && seats.any fun i => delta i > 0 && seats.all fun j => i == j || points i > points j

def continues (gain : Int) (winners remaining : Nat) : Bool :=
  gain < 8000 && winners < 2 && remaining > 0

/-- 和了者リストは放銃者から近い順。空なら荒牌流局。
和了済みの人への印は呼出側で付ける。終局判定は局続行判定に優先する。 -/
def settle (s : Table) (m : Payment) (winners : List Seat) : Table :=
  let delta := fun i => balance m i + if winners.head? == some i then Int.ofNat s.pool else 0
  let pts := fun i => s.points i + delta i
  let pot := if winners.isEmpty then s.pool else 0
  let gain := s.gain + (winners.map delta).sum
  let t := {s with points := pts, pool := pot, gain := gain}
  let count := 4 - t.active.length
  let done := ends s.roundNo delta pts
  if !done && !winners.isEmpty && continues gain count s.live.length then t.interrupt.showPending
  else
    let visible := fun i => {s.player i with revealed := true}
    if done then
      let top := t.ranking.headD s.starter
      {t with
        phase := .finished, player := visible, pool := 0,
        points := fun i => pts i + if i == top then Int.ofNat pot else 0}
    else
      let d := s.player s.dealer
      let repeatDealer := if count > 0 then !d.active else !d.wait.isEmpty
      {t with
        phase := .deal, player := visible,
        repeats := if repeatDealer then s.repeats+1 else 0
        roundNo := if repeatDealer then s.roundNo else s.roundNo+1}

/-- 王牌15枚。嶺上5・カンドラ表示5・カン裏表示5。各槓で生牌末尾を凍結。 -/
def drawTile (s : Table) (i : Seat) (replacement : Bool) : Option Table := do
  let xs := if replacement then s.reserve else s.live
  let w ← xs.head?
  let t := s.put i {s.player i with temporary := false}
  return {t with
    phase := .turn i (some w) replacement,
    reserve := if replacement then xs.drop 1 else s.reserve
    live := if replacement then s.live else xs.drop 1}

def advance (s : Table) (i : Seat) : Option Table :=
  if s.live.isEmpty then some (settle s (drawPayments s) []) else drawTile s (s.next i) false

def deal (s : Table) (deck : List Tile) : Option Table := do
  guard (s.phase == .deal && deck.mergeSort == List.range 136)
  let t := {s with
    intact := true, gain := 0, shown := 0, pending := 0,
    player := fun i => {hand := (deck.drop (13*(i-s.dealer).val)).take 13}
    live := (deck.drop 52).take 69, reserve := (deck.drop 121).take 5
    indicators := (deck.drop 126).take 5, ura := deck.drop 131}
  drawTile t s.dealer false

def tsumo (s : Table) (i : Seat) (w : Tile) (res : Score) : Option Table :=
  let winner := s.player i
  let blocked := fun j => j != i && (s.player j).active && (s.player j).block winner
  let payment : Payment := fun j k =>
    if k != i || j == i || !(s.player j).active || blocked j then 0
    else share s.dealer j i res.basic
  let t := {s with player := fun j =>
    if i == j then {winner with won := some w}
    else if blocked j then {s.player j with revealed := true} else s.player j}
  let u := settle t payment [i]
  if u.phase == s.phase then advance u i else some u
end SuperChanta
