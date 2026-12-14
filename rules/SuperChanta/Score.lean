import SuperChanta.Hand

/-! # II　役と高点法。採用役だけを列挙する閉世界の定義。
通常役の重みは翻数、役満の重みは倍数。符は同点時の比較に限る。 -/
namespace SuperChanta
structure Context where
  seat : Kind := 27
  roundWind : Kind := 27
  draw : Bool := false
  first : Bool := false
  ready : Bool := false
  publicHand : Bool := false
  early : Bool := false
  ippatsu : Bool := false
  last : Bool := false
  replacement : Bool := false
  rob : Bool := false
  indicators : List Tile := []
  ura : List Tile := []
  deriving Repr

abbrev Awards := List (String × Nat)
def award (name : String) (ok : Bool) (n : Nat := 1) : Awards :=
  if ok && n > 0 then [(name,n)] else []
def total (ys : Awards) := (ys.map Prod.snd).sum
def situation (c : Context) : Awards :=
  award (if c.early then (if c.publicHand then "ダブル立直（オープン）" else "ダブル立直")
         else if c.publicHand then "オープン立直" else "立直") c.ready (if c.early then 2 else 1) ++
  award "一発" (c.ready && c.ippatsu) ++
  award "海底摸月" (c.draw && c.last && !c.replacement) ++
  award "河底撈魚" (!c.draw && c.last && !c.rob) ++
  award "嶺上開花" (c.draw && c.replacement) ++ award "槍槓" (!c.draw && c.rob)

def colors := [0,1,2]
def ranks := List.range 9
def across (ks : List Kind) (n : Nat) :=
  ranks.any fun a => colors.all fun s => ks.count (9*s+a) >= n
def consecutive (ks : List Kind) (n : Nat) :=
  colors.any fun s => (List.range (10-n)).any fun a =>
    (List.range n).all fun i => ks.contains (9*s+a+i)
def pattern3 (ks : List Kind) (mixed : Bool) (d : Nat) :=
  colors.any fun a => colors.any fun b => colors.any fun c =>
    (if mixed then a != b && b != c && a != c else a == b && b == c) &&
    (List.range (7-2*d)).any fun i =>
      ks.contains (9*a+i) && ks.contains (9*b+i+d) && ks.contains (9*c+i+2*d)

/-- 雀頭を除いた12枚。各色6枚と数字別多重度の一致。 -/
def mirror (ks : List Kind) :=
  ks.length == 12 && colors.any fun a => colors.any fun b =>
    a < b && (ks.filter (fun k => suit k == a)).length == 6 &&
    ranks.all fun i => ks.count (9*a+i) == ks.count (9*b+i)

def value (c : Context) (k : Kind) :=
  [dragon k, k == c.seat, k == c.roundWind].count true
def gates (ks : List Kind) :=
  colors.any fun s => ranks.all fun i =>
    ks.count (9*s+i) >= (if i == 0 || i == 8 then 3 else 1)

/-- 緑一色は実牌で判定する。三索のうち赤三索は使えない。 -/
def green (t : Tile) := !red t && [19,20,21,23,25,32].contains (kind t)

def limits (c : Context) (r : Reading) (tiles : List Tile) (before : List Kind) (fixed : Nat) : Awards :=
  let xs := tiles.map kind
  let ts := (r.groups.filter (!·.run)).map (·.k)
  let waves := (r.groups.filter (·.run)).map (·.k)
  let pure := fixed == 0 && gates before
  let start := award (if c.seat == 27 then "天和" else "地和") (c.first && c.draw && !c.replacement)
  let common := award "字一色" (xs.all honor) ++
    award "緑一色" (tiles.all green) ++
    award "清老頭" (xs.all fun k => outside k && !honor k)
  start ++ match r.form with
  | .orphans => [("国士無双",1)]
  | .seven => common ++ award "連七対" (consecutive xs 7)
  | .normal p _ =>
    common ++ award "四暗刻" (r.groups.all fun g => !g.run && !g.exposed) ++
    award "大三元" ((ts.filter dragon).length == 3) ++
    award "大四喜" ((ts.filter wind).length == 4) 2 ++
    award "小四喜" ((ts.filter wind).length == 3 && wind p) ++
    award "四槓子" (r.groups.all (·.quad)) ++ award "四連刻" (consecutive ts 4) ++
    award "一色四同順" (waves.any fun k => waves.count k == 4) ++
    award (if pure then "純正九蓮宝燈" else "九蓮宝燈") (fixed == 0 && gates xs) (if pure then 2 else 1)

def composition (xs : List Kind) (closed : Bool) : Awards :=
  let suits := ((xs.filter (!honor ·)).map suit).eraseDups.length
  let z := xs.any honor
  award "断么九" (xs.all (!outside ·)) ++
  award "混老頭" (xs.all outside) 6 ++
  award "混一色" (suits == 1 && z) (if closed then 3 else 2) ++
  award "清一色" (suits == 1 && !z) (if closed then 6 else 5) ++
  award "五門斉" (suits == 3 && xs.any wind && xs.any dragon) (if closed then 2 else 1)

def sevenAwards (xs : List Kind) : Awards :=
  [("七対子",2)] ++ award "三色同対" (across xs 2) 2 ++
  award "三色同四" (across xs 4) 2 ++ award "連三対" (consecutive xs 3) 2 ++
  award "鏡同和" (xs.any fun p => mirror ((xs.erase p).erase p)) 3

def pinfu (c : Context) (r : Reading) (p : Kind) (closed : Bool) :=
  closed && r.groups.all (·.run) && value c p == 0 && r.wait == .two

def normalAwards (c : Context) (r : Reading) (p : Kind) (closed : Bool) : Awards :=
  let gs := r.groups
  let seqs := (gs.filter (·.run)).map (·.k)
  let ts := (gs.filter (!·.run)).map (·.k)
  let hidden := (gs.filter fun g => !g.run && !g.exposed).length
  let qs := (gs.filter (·.quad)).map (·.k)
  let same := (seqs.eraseDups.map fun k => seqs.count k / 2).sum
  let triple := seqs.any fun k => seqs.count k >= 3
  let mixed := honor p || ts.any honor
  let edge := !seqs.isEmpty && outside p && gs.all (fun g => g.core.any outside)
  let h := fun n : Nat => if closed then n else n-1
  award "平和" (pinfu c r p closed) ++ award "役牌" true (ts.map (value c)).sum ++
  award "一色三同順" triple (h 6) ++ award "二盃口" (!triple && same == 2) (h 6) ++
  award "一盃口" (!triple && same == 1) (h 2) ++
  award "一気通貫" (pattern3 seqs false 3) (h 4) ++ award "三色同順" (across seqs 1) (h 3) ++
  award "鏡同和" (mirror (gs.flatMap Group.core)) (h 3) ++ award "三色同四" (across qs 1) 2 ++
  award "一色三歩高" ([1,2].any (pattern3 seqs false)) (h 2) ++
  award "三色三歩高" ([1,2].any (pattern3 seqs true)) ++
  award "三色通貫" (pattern3 seqs true 3) (h 2) ++
  award "三色同刻" (across ts 1) 6 ++ award "三連刻" (consecutive ts 3) 6 ++
  award "対々和" (ts.length == 4) 2 ++ award "二暗刻" (hidden == 2) 1 ++
  award "三暗刻" (hidden == 3) 2 ++ award "一槓子" (qs.length == 1) ++
  award "二槓子" (qs.length == 2) 2 ++ award "三槓子" (qs.length == 3) 6 ++
  award "小三元" ((ts.filter dragon).length == 2 && dragon p) 2 ++
  award "十二落抬" (!c.draw && r.wait == .single && gs.all (·.exposed)) ++
  award "混全帯么九" (edge && mixed) (h 4) ++ award "純全帯么九" (edge && !mixed) (h 6)

def tieFu (c : Context) (r : Reading) (closed : Bool) : Nat :=
  match r.form with
  | .seven => 25
  | .orphans => 0
  | .normal p _ =>
    if c.draw && pinfu c r p closed then 20 else
    let groupFu := (r.groups.map fun g => if g.run then 0 else
      (if outside g.k then 4 else 2) * (if g.exposed then 1 else 2) * (if g.quad then 4 else 1)).sum
    let extra := if c.draw then 2 else if closed then 10 else 0
    let waitFu := if [Wait.middle,.edge,.single].contains r.wait then 2 else 0
    max 30 ((20 + groupFu + extra + 2*value c p + waitFu + 9)/10*10)

def base : Nat → Nat
  | 0 => 0 | 1 => 250 | 2 => 500 | 3 => 1000 | n => min n 16 * 500

structure Score where
  awards : Awards
  basic : Nat
  multiples : Nat
  han : Nat
  fu : Nat
  deriving Repr, Inhabited

def Score.key (s : Score) := [s.basic,s.multiples,s.han,s.fu]

/-- ドラ単独では和了できない。役満では通常役をすべて除外。 -/
def score (c : Context) (hand : List Tile) (ms : List Meld) (w : Tile) (r : Reading) : Option Score :=
  let allTiles := w :: (hand ++ ms.flatMap Meld.tiles)
  let xs := allTiles.map kind
  let ys := limits c r allTiles (hand.map kind) ms.length
  if !ys.isEmpty then some ⟨ys,8000 * total ys,total ys,0,0⟩ else
  let closed := ms.all (!·.g.exposed)
  let regular := situation c ++ composition xs closed ++
    match r.form with
    | .seven => sevenAwards xs
    | .normal p _ => normalAwards c r p closed
    | .orphans => []
  if regular.isEmpty then none else
  let bonus := fun ds : List Tile => (ds.map fun t => xs.count (successor (kind t))).sum
  let y := regular ++ award "ドラ" true (bonus c.indicators) ++
    award "赤ドラ" true (allTiles.filter red).length ++ award "裏ドラ" c.ready (bonus c.ura)
  some ⟨y,base (total y),0,total y,tieFu c r closed⟩

def evaluate (c : Context) (hand : List Tile) (ms : List Meld) (w : Tile) : Option Score :=
  let fs := forms ((w :: hand).map kind) ms.length
  let rs := fs.flatMap fun f => readings f ms (kind w) c.draw
  (rs.filterMap (score c hand ms w)).foldl (fun best s =>
    match best with
    | none => some s
    | some b => if b.key < s.key then some s else best) none
end SuperChanta
