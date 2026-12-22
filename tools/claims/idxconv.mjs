// The index surface and the conversion spellings: `impl Index for T`
// (`t[i]` reads through `get`, `t[i] = v` writes through `set`, the
// compound forms, the trap law with its located record, the Option-Item
// and builtin-index refusals, the generic template and the bound
// dispatch), `s as T` through `impl From[S] for T`, `s as? T` through
// `impl TryFrom[S] for T`, and the pairs the scalar cast table keeps.
//
// Part of the claimcheck registry: tools/claim-registry.mjs assembles the
// one P array from these area files, in registry order.

// Each probe: name, source, expected stdout (string, may be ""), expected
// main() return. Markers in the expected-output slot ("RCCOUNT",
// "TRAP-KIND", "EXTERN-RUN", "PROJECT <unit>", "STDDEP …", "REPORT")  select the
// specialized passes the runner in tools/claimcheck.mjs carries.

const RING_SRC = `struct Ring {
  cells: Array[i32],
}
impl Ring {
  fn tryGet(self, i: i32) -> Option[i32] {
    if i < 0 || i >= self.cells.len() {
      return Option.None;
    }
    return Option.Some(self.cells[i]);
  }
}
impl Index for Ring {
  type Item = i32;
  fn get(self, i: i32) -> i32 {
    return self.cells[i];
  }
  fn set(mut self, i: i32, v: i32) {
    self.cells[i] = v;
  }
}
`;

export const idxconv = [
  // ---- the Index trait: reads, writes, compound forms ----
  ["index/get-set-compound", RING_SRC + `fn main() -> i32 {
  let mut r = Ring { cells: [10, 20, 30] };
  let a = r[1];
  r[0] = 99;
  r[2] += 5;
  r[2] -= 40;
  let b = r[0];
  let c = r[2];
  let d = r.tryGet(9).isNone();
  let e = r.tryGet(2).unwrapOr(-1);
  return a * 100000 + b * 10000 + c * 100 + (if d { 1 } else { 0 }) * 10 + e;
}
`, "", 2989505],

  // The trap law: a user index out of range traps with the located kind-1
  // record — the same record the built-ins fill (index, length, the site's
  // offset) — while the same type's `tryGet` answers None.
  ["index/user-oob-traps", RING_SRC + `fn main() -> i32 {
  let mut r = Ring { cells: [1, 2, 3] };
  let quiet = r.tryGet(10);
  if quiet.isNone() {
    let v = r[10];
    return v;
  }
  return 0;
}
`, "TRAP-KIND", { kind: 1, index: 10, length: 3 }],

  // The generic template and the bound: an `impl Index for Pair[T]`
  // materializes per instantiation, and a `T: Index` body reads through the
  // bound with `T.Item` naming the element.
  ["index/generic-template-bound", `value struct Pair[T] {
  a: T,
  b: T,
}
impl Index for Pair[T] {
  type Item = T;
  fn get(self, i: i32) -> T {
    if i == 0 { return self.a; }
    return self.b;
  }
  fn set(mut self, i: i32, v: T) {
    if i == 0 { self.a = v; return; }
    self.b = v;
  }
}
fn first[T: Index](m: T) -> T.Item {
  return m[0];
}
fn main() -> i32 {
  let mut p = Pair[f64] { a: 1.5, b: 2.5 };
  p[1] = 9.0;
  let a = first(p);
  let b = p[1];
  let w = a + b;
  return w as i32;
}
`, "", 10],

  // ---- the Index impl's own refusals ----
  // The built-in index surface is the compiler's own: an impl for a type
  // whose `t[i]` already answers refuses.
  ["index/builtin-index-refuse", `impl Index for Array[i32] {
  type Item = i32;
  fn get(self, i: i32) -> i32 { return 0; }
  fn set(mut self, i: i32, v: i32) {}
}
fn main() -> i32 { return 0; }
`, "DIAG", { message: "cannot impl 'Index' for 'Array[i32]': the built-in index surface is the compiler's own — 't[i]' and 't[i] = v' already answer for this type, and a user impl could only shadow them (Map.get stays a lookup answering Option[V], never an index form)" }],

  // Indexing never answers Option: an impl binding `Item` to an
  // `Option[...]` refuses naming the ordinary-method alternative.
  ["index/item-option-refuse", `struct Shelf {
  slots: Array[i32],
}
impl Index for Shelf {
  type Item = Option[i32];
  fn get(self, i: i32) -> Option[i32] { return Option.Some(self.slots[i]); }
  fn set(mut self, i: i32, v: Option[i32]) {}
}
fn main() -> i32 { return 0; }
`, "DIAG", { message: "an Index impl cannot bind 'type Item = Option[i32]': indexing never answers Option — 't[i]' is the trapping read, and the non-trapping one is an ordinary method the type's author writes ('tryGet(i) -> Option[i32]', 'getOr(i, fallback)')" }],

  // The index write is a mut call: a `let` root refuses with the E0218
  // voice; a read never needs the mutability.
  ["index/write-mut-place-law", RING_SRC + `fn main() -> i32 {
  let r = Ring { cells: [1] };
  r[0] = 5;
  return 0;
}
`, "DIAG", { message: "receiver of an index write must be a mutable place: 'r' is immutable, and an index write ('r[i] = v') writes through the caller's object — change its declaration to 'let mut r'" }],

  // The name is the compiler's: a user `trait Index` declaration refuses.
  ["index/trait-index-reserved", `trait Index { type Item; }
fn main() -> i32 { return 0; }
`, "DIAG", { message: "trait 'Index' is the compiler's indexing trait — write 'impl Index for T { type Item = ...; fn get(self, i: i32) -> Item; fn set(mut self, i: i32, v: Item); }' to make 't[i]' and 't[i] = v' legal; the trait itself cannot be re-declared" }],

  // ---- the conversion spellings ----
  // `s as T` runs the From impl's `from` where the cast table owns no pair;
  // the same impl keeps serving `?`.
  ["conv/as-from", `struct Meters {
  n: i32,
}
struct Feet {
  n: i32,
}
impl From[Meters] for Feet {
  fn from(m: Meters) -> Feet {
    return Feet { n: m.n * 3 + 1 };
  }
}
fn main() -> i32 {
  let m = Meters { n: 4 };
  let f = m as Feet;
  return f.n;
}
`, "", 13],

  // `s as? T` answers the TryFrom impl's own Result, both arms; a `?` after
  // it rides the Result the conversion answers.
  ["conv/as-tryfrom-arms", `enum PErr {
  Bad,
}
struct Len {
  n: i32,
}
impl TryFrom[string] for Len {
  fn tryFrom(s: string) -> Result[Len, PErr] {
    if s.len() == 0 {
      return Result.Err(PErr.Bad);
    }
    return Result.Ok(Len { n: s.len() });
  }
}
fn parseLen(s: string) -> Result[i32, PErr] {
  let l = s as? Len?;
  return Result.Ok(l.n);
}
fn main() -> i32 {
  let good = "abcd" as? Len;
  let bad = "" as? Len;
  let a = good.unwrapOr(Len { n: 0 }).n;
  let b = if bad.isErr() { 1 } else { 0 };
  let c = parseLen("ab").unwrapOr(-1);
  return a * 100 + b * 10 + c;
}
`, "", 412],

  // `as` with no From and no cast-table pair names both escape hatches.
  ["conv/as-no-from-refuse", `struct P {
  n: i32,
}
fn main() -> i32 {
  let p = P { n: 1 };
  let s = p as string;
  return 0;
}
`, "DIAG", { message: "cannot cast 'P' to 'string': the scalar cast table covers the numeric types and char/byte; a non-scalar conversion joins through 'impl From[P] for string' with a 'from' method ('s as string'), or through 'impl TryFrom[P] for string' when it can fail ('s as? string')" }],

  // `as?` with no TryFrom names the header that would bridge it.
  ["conv/as-no-tryfrom-refuse", `fn main() -> i32 {
  let n = "5" as? i32;
  return 0;
}
`, "DIAG", { message: "cannot 'string as? i32': no TryFrom[string] for i32 impl in this project — write 'impl TryFrom[string] for i32' with a 'fn tryFrom(s: string) -> Result[i32, E]' method, or use 'as' for the pairs the scalar cast table owns" }],

  // The scalar cast table is total: `as?` on a scalar pair refuses naming
  // the infallible spelling.
  ["conv/scalar-asq-refuse", `fn main() -> i32 {
  let x: i64 = 3;
  let y = x as? i32;
  return 0;
}
`, "DIAG", { message: "cannot 'i64 as? i32': the scalar cast table is total — 'i64 as i32' already converts, truncating or saturating by the table; 'as?' converts through 'impl TryFrom[S] for T'" }],

  // The table wins where both apply: a conversion impl for a pair the
  // scalar table owns refuses, either trait spelled.
  ["conv/cast-table-pair-refuse", `impl From[i64] for i32 {
  fn from(x: i64) -> i32 { return x as i32; }
}
fn main() -> i32 { return 0; }
`, "DIAG", { message: "the scalar cast table owns 'i64 as i32' — the built-in law wins where both apply, so a From impl cannot shadow it; the table answers 'i64 as i32' directly" }],

  // The names are the compiler's: a user `trait TryFrom` declaration
  // refuses.
  ["conv/trait-tryfrom-reserved", `trait TryFrom {
  fn tryFrom(self, x: i32) -> i32;
}
fn main() -> i32 { return 0; }
`, "DIAG", { message: "trait 'TryFrom' is the compiler's fallible conversion trait — write 'impl TryFrom[S] for T { fn tryFrom(s: S) -> Result[T, E] }' to make 's as? T' legal; the trait itself cannot be re-declared" }],

  // ---- the shipped libraries' index surfaces ----
  // The bitset's `s[i]`/`s[i] = v` ride `test`/`set`/`clear` — the
  // no-trap read (a bitset's universe is every non-negative index) and the
  // grow/clear/trim write — one walk per answer.
  ["index/bitset-surface", "STDDEP " + `import "collections/bitset";

fn main() -> i32 {
  let mut b = bitset.new();
  let fresh = b[5];
  b[5] = true;
  b[70] = true;
  let set = b[5];
  let count = bitset.count(b);
  b[5] = false;
  let cleared = b[5];
  let negative = b[-1];
  let beyond = b[9999];
  let marks = (if fresh { 1 } else { 0 }) * 100000
    + (if set { 1 } else { 0 }) * 10000
    + count * 100
    + (if cleared { 1 } else { 0 }) * 10
    + (if negative || beyond { 1 } else { 0 });
  return marks;
}
`, "", 10200],

  // The matrices read row-major flattened and trap out of range naming the
  // index; the write lands in the field the flattened index names.
  ["index/mat-surface", "STDDEP " + `import "graphics/linalg";

fn main() -> i32 {
  let mut m = linalg.mat3Identity[f64]();
  let center = m[4];
  m[8] = 3.0;
  let written = m.m22;
  let flat = m[1];
  let mut p = linalg.mat4Identity[f64]();
  p[3] = 7.5;
  let t = p.m03;
  let q = (center + written + flat + t) as i32;
  return q;
}
`, "", 11],
];
