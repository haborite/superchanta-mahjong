import Std

/-! # 超帯么九麻雀公式規則 I　牌と和了形
牌種は萬・筒・索の順に 0..26、東南西北白發中が 27..33。
実牌番号は 4 × 牌種 + 個体番号 (0..3)。対局開始時に全単射を検査する。
形の判定ではリストを多重集合として扱う。 -/
namespace SuperChanta
abbrev Tile := Nat
abbrev Kind := Nat
def kind (t : Tile) : Kind := t / 4
def suit (k : Kind) := k / 9
def num (k : Kind) := k % 9 + 1
def honor (k : Kind) : Bool := k >= 27
def wind (k : Kind) : Bool := honor k && k < 31
def dragon (k : Kind) : Bool := k >= 31
def outside (k : Kind) := honor k || num k == 1 || num k == 9
def red (t : Tile) := t % 4 == 0 && !honor (kind t) && [3,7].contains (num (kind t))
def successor (k : Kind) :=
  if dragon k then 31 + (k-30)%3 else if wind k then 27 + (k-26)%4
  else 9 * suit k + num k % 9
def kinds := List.range 34
def starts (k : Kind) := !honor k && num k <= 7

structure Group where
  k : Kind
  run : Bool := false
  exposed : Bool := false
  quad : Bool := false
  deriving Repr, BEq, Inhabited

def Group.core (g : Group) := if g.run then [g.k,g.k+1,g.k+2] else [g.k,g.k,g.k]

/-- 確定面子。実牌は赤ドラのため保持。 -/
structure Meld where
  g : Group
  tiles : List Tile
  deriving Repr, BEq, Inhabited

/-- 最小牌を含む面子は刻子か、その牌から始まる順子に限られる。 -/
def partitions : Nat → List Kind → List (List Group)
  | 0, xs => if xs.isEmpty then [[]] else []
  | n+1, xs =>
    let k := xs.foldl min 34
    let triples := if xs.count k >= 3 then
      (partitions n (((xs.erase k).erase k).erase k)).map (⟨k,false,false,false⟩ :: ·) else []
    let runs := if starts k && xs.contains (k+1) && xs.contains (k+2) then
      (partitions n (((xs.erase k).erase (k+1)).erase (k+2))).map (⟨k,true,false,false⟩ :: ·) else []
    triples ++ runs

inductive Form where
  | normal (pair : Kind) (hidden : List Group)
  | seven | orphans
  deriving Repr, BEq

def forms (xs : List Kind) (fixed : Nat) : List Form :=
  if fixed > 4 || xs.length + 3*fixed != 14 then [] else
  let pairs := xs.eraseDups.filter (fun k => xs.count k >= 2)
  let regular := pairs.flatMap fun p =>
    (partitions (4-fixed) ((xs.erase p).erase p)).map (.normal p ·)
  let seven := fixed == 0 && xs.all (fun k => xs.count k % 2 == 0)
  let orphan := fixed == 0 && xs.all outside && xs.eraseDups.length == 13
  (if seven then [.seven] else []) ++ (if orphan then [.orphans] else []) ++ regular

/-- 役・フリテン・他家の所持牌を考慮しない形式待ち。純カラ（仮想の5枚目も含む）を除外しない。 -/
def waits (hand : List Tile) (ms : List Meld) : List Kind :=
  let xs := hand.map kind
  kinds.filter fun k => !(forms (k::xs) ms.length).isEmpty

inductive Wait where
  | single | two | edge | middle | doublePair | special
  deriving BEq, Repr
structure Reading where
  form : Form
  groups : List Group
  wait : Wait
  deriving Repr

/-- ロンで完成した刻子は明刻。ただし手全体の門前性は確定面子だけから決める。 -/
def readings (f : Form) (ms : List Meld) (w : Kind) (draw : Bool) : List Reading :=
  match f with
  | .normal p gs =>
    let fixed := ms.map (·.g)
    let head := if p == w then [Reading.mk f (gs ++ fixed) .single] else []
    head ++ gs.filterMap fun g =>
      if !g.core.contains w then none else
      let wait : Wait := if !g.run then .doublePair else if g.k+1 == w then .middle
        else if (num g.k == 1 && num w == 3) || (num g.k == 7 && num w == 7)
        then .edge else .two
      let win := {g with exposed := !draw && !g.run}
      some ⟨f,win :: (gs.erase g ++ fixed),wait⟩
  | _ => [⟨f,[],.special⟩]
end SuperChanta
