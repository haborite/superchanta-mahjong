import SuperChanta.Table

/-! # IV　対局遷移
一手は手番者の選択と各家の応答をまとめたもの。応答は公開された打牌・槓宣言に
対して行う。結果確認は自動で進める。違法な選択が一つでもあれば遷移なし。 -/
namespace SuperChanta
inductive Declaration where
  | silent | riichi | reveal
  deriving BEq, Repr
inductive Move where
  | discard (tile : Tile) (shield : Bool) (declaration : Declaration)
  | win
  | concealedKan (k : Kind)
  | addKan (tile : Tile)
  deriving Repr
inductive Reply where
  | pass | ron | chi (a b : Tile) | pon (a b : Tile) | kan
  deriving BEq, Repr, Inhabited
abbrev Replies := Seat → Reply
def passes : Replies := fun _ => .pass
inductive Offer where
  | river | concealed | added
  deriving BEq, Repr

def kanAllowed (s : Table) := !s.live.isEmpty && !s.reserve.isEmpty
def ronScore (s : Table) (i : Seat) (w : Tile) (mode : Offer) : Option Score := do
  let p := s.player i
  guard p.active
  let score ← s.result i w false false (mode != .river)
  guard (!p.furiten && p.wait.contains (kind w))
  guard (mode != .concealed || score.awards.any (fun y => y.1 == "国士無双"))
  return score

/-- 呼び出す牌の実体まで指定する。赤と通常の選択が区別される。 -/
def callMeld (s : Table) (src i : Seat) (w : Tile) (r : Reply) : Option Meld := do
  let p := s.player i
  guard (p.active && !p.ready && !s.live.isEmpty && i != src)
  let k := kind w
  match r with
  | .kan =>
    let same := p.hand.filter fun t => kind t == k
    guard (kanAllowed s && same.length == 3)
    return ⟨⟨k,false,true,true⟩,w::same⟩
  | .chi a b | .pon a b =>
    guard (a != b && p.hand.contains a && p.hand.contains b)
    let xs := [w,a,b]
    let j := (xs.map kind).foldl min 34
    let run := r == .chi a b
    let g : Group := ⟨j,run,true,false⟩
    guard (!run || (i == s.next src && starts j))
    guard ((xs.map kind).mergeSort == g.core)
    return ⟨g,xs⟩
  | _ => none

def priority : Reply → Nat
  | .kan => 3 | .pon .. => 2 | .chi .. => 1 | _ => 0

def called (s : Table) (src i : Seat) (m : Meld) : Option Table :=
  let p := s.player i
  let t := s.put src {s.player src with spoiled := true}
  let u := (t.put i {p with hand := p.hand.filter (!m.tiles.contains ·), melds := m::p.melds}).interrupt
  if m.g.quad then drawTile {u with live := u.live.dropLast, pending := u.pending+1} i true
  else some {u with phase := .turn i none false}

def completeAdded (s : Table) (i : Seat) (w : Tile) : Option Table :=
  let p := s.player i
  let ms := p.melds.map fun m =>
    if m.g.k == kind w && !m.g.run then {g := {m.g with quad := true}, tiles := w::m.tiles} else m
  let t := (s.put i {p with melds := ms}).interrupt.showPending
  drawTile {t with pending := 1, live := t.live.dropLast} i true

/-- ロンを全件先に処理。供託のみ放銃者の次席から近い人に渡す。 -/
def ron (s : Table) (src : Seat) (w : Tile) (mode : Offer)
    (ws : List Seat) (scores : Seat → Option Score) : Option Table :=
  let m : Payment := fun i j =>
    if i == src && ws.contains j then
      ((scores j).getD default).basic * (if j == s.dealer then 6 else 4)
    else 0
  let t := {s with player := fun i =>
    let p := s.player i
    if (ws.contains i) then {p with won := some w}
    else if i == src && mode == .added then {p with spoiled := true, river := p.river ++ [w]}
    else p}
  let u := settle t m ws
  if u.phase != s.phase then some u
  else if mode == .concealed then drawTile u src true else advance u src

def resolve (s : Table) (src : Seat) (w : Tile) (mode : Offer) (rs : Replies) : Option Table := do
  let order := after src
  let scores := fun i => if i == src then none else ronScore s i w mode
  guard (rs src == .pass)
  guard (order.all fun i => match rs i with
    | .pass => true
    | .ron => (scores i).isSome
    | r => mode == .river && (callMeld s src i w r).isSome)
  let ws := order.filter fun i => rs i == .ron
  let t := {s with player := fun i =>
    let p := s.player i
    if (scores i).isNone || rs i == .ron then p
    else if p.ready then {p with permanent := true} else {p with temporary := true}}
  if !ws.isEmpty then ron t src w mode ws scores
  else match mode with
  | .concealed => drawTile t src true
  | .added => completeAdded t src w
  | .river =>
    let best := (order.map (priority ∘ rs)).foldl max 0
    if best == 0 then advance t src else
      let i ← order.find? (fun j => priority (rs j) == best)
      let m ← callMeld t src i w (rs i)
      called t src i m

def discard (s : Table) (i : Seat) (drawn : Option Tile) (rinshan : Bool)
    (w : Tile) (shield : Bool) (d : Declaration) (rs : Replies) : Option Table := do
  let p := s.player i
  let xs := p.hand ++ drawn.toList
  guard (xs.contains w && (!p.ready || drawn == some w))
  guard (!shield || (!p.ready && p.shield.isNone))
  let hand := xs.erase w
  let declare := d != .silent
  guard (!declare || (!p.ready && p.melds.all (!·.g.exposed) && s.live.length >= 4 &&
    !(waits hand p.melds).isEmpty))
  let missed := p.ready && (s.result i w true rinshan false).isSome
  let u := {p with
    hand, permanent := p.permanent || missed
    river := if shield then p.river else p.river ++ [w]
    shield := if shield then some w else p.shield
    ready := declare || p.ready, publicHand := p.publicHand || d == .reveal
    early := p.early || (declare && p.first && s.intact), ippatsu := declare}
  let t := (s.put i u).showPending
  let t := if declare then {t with pool := t.pool+1000, points := fun j => t.points j - if i == j then 1000 else 0} else t
  if shield then
    guard (seats.all fun j => rs j == .pass)
    advance t i
  else resolve t i w .river rs

def play (s : Table) (a : Move) (rs : Replies := passes) : Option Table := do
  let .turn i drawn rinshan := s.phase | none
  let p := s.player i
  match a with
  | .discard w b d => discard s i drawn rinshan w b d rs
  | .win =>
    let w ← drawn
    guard (seats.all fun j => rs j == .pass)
    let score ← s.result i w true rinshan false
    tsumo s i w score
  | .concealedKan k =>
    let w ← drawn
    let xs := p.hand ++ [w]
    let same := xs.filter fun t => kind t == k
    let rest := xs.filter fun t => kind t != k
    let ms := Meld.mk ⟨k,false,false,true⟩ same :: p.melds
    guard (kanAllowed s && same.length == 4)
    guard (!p.ready || (kind w == k && !p.wait.isEmpty && p.wait == waits rest ms))
    let t := (s.put i {p with hand := rest, melds := ms}).interrupt.showPending
    resolve {t with live := t.live.dropLast, shown := t.shown+1} i (same.headD w) .concealed rs
  | .addKan w =>
    let tile ← drawn
    let xs := p.hand ++ [tile]
    guard (kanAllowed s && !p.ready && xs.contains w &&
      p.melds.any (fun m => !m.g.run && !m.g.quad && m.g.k == kind w))
    resolve (s.put i {p with hand := xs.erase w}) i w .added rs

inductive Event where
  | shuffle (deck : List Tile)
  | move (a : Move) (rs : Replies)

/-- 各席の値を手ごとに確定し、過去の応答判定の再計算を防ぐ。 -/
@[noinline] def lookup {α : Type} (a b c d : α) (i : Seat) : α :=
  match i.val with
  | 0 => a | 1 => b | 2 => c | _ => d

structure Snapshot (α : Type) where
  get : Seat → α

@[noinline] def tabulate {α : Type} (f : Seat → α) : Snapshot α :=
  ⟨lookup (f 0) (f 1) (f 2) (f 3)⟩

theorem tabulate_eq {α : Type} (f : Seat → α) : (tabulate f).get = f := by
  funext i
  match i with
  | ⟨0,_⟩ | ⟨1,_⟩ | ⟨2,_⟩ | ⟨3,_⟩ => rfl

def step (s : Table) : Event → Option Table
  | .shuffle deck => deal s deck
  | .move a rs => (play s a rs).map fun t =>
    {t with player := (tabulate t.player).get, points := (tabulate t.points).get}

/-- 起家と洗牌の結果は外部入力。全合法対局はこの関数の成功する入力列で定義。 -/
def replay (starter : Seat) (events : List Event) : Option Table :=
  events.foldlM step {starter}

def LegalGame (starter : Seat) (events : List Event) : Prop :=
  ∃ t, replay starter events = some t ∧ t.phase = .finished

end SuperChanta
