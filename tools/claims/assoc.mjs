// The associated-types claims: a trait naming its own members and the impls
// binding them — the projection reading a binding through a bounded type
// parameter (`T.Inner`) and through `Self` inside an impl, an associated
// const feeding a fixed-array length and a repeat-literal count per
// instantiation (`[f32; T.CAP]`, `[1.0; T.CAP]`), a bound constraint
// pinning the binding at the use sites (`C[V = i32]`), and std/iter's lazy
// view over its `View` trait — the associated members bound once per impl,
// the fluent chain dispatching through the trait impl with the fused-loop
// outputs pinned.
//
// Part of the claimcheck registry: tools/claim-registry.mjs assembles the
// one P array from these area files, in registry order. "STDDEP …" marks a
// probe whose source resolves the std dependency the string names.

// Each probe: name, source, expected stdout (string, may be ""), expected
// main() return. Markers in the expected-output slot ("RCCOUNT",
// "TRAP-KIND", "EXTERN-RUN", "PROJECT <unit>", "STDDEP …", "REPORT")
// select the specialized passes the runner in tools/claimcheck.mjs carries.

export const assoc = [
  // ---- the projection: the impl's binding answers at the use site ----
  ["assoc/projection-and-binding", `trait Unbox {
  type Inner;
  fn get(self) -> Inner;
}

struct IntBox {
  v: i32,
}

struct StrBox {
  s: string,
}

impl Unbox for IntBox {
  type Inner = i32;
  fn get(self) -> i32 {
    self.v
  }
}

impl Unbox for StrBox {
  type Inner = string;
  fn get(self) -> string {
    self.s
  }
}

fn show[T: Unbox](b: T) -> string {
  let v: T.Inner = b.get();
  let doubled = selfHint[T](b);
  "\${v}/\${doubled}"
}

fn selfHint[T: Unbox](b: T) -> string {
  "\${b.get()}"
}

fn main() -> i32 {
  println(show[IntBox](IntBox { v: 7 }));
  println(show[StrBox](StrBox { s: "hi" }));
  0
}
`, "7/7\nhi/hi\n", 0],

  // ---- the associated const feeds an array length per instantiation ----
  ["assoc/const-array-length", `trait Buf {
  const CAP: i32;
  fn tag(self) -> i32;
}

struct Small {
  n: i32,
}

struct Wide {
  n: i32,
}

impl Buf for Small {
  const CAP: i32 = 4;
  fn tag(self) -> i32 {
    self.n
  }
}

impl Buf for Wide {
  const CAP: i32 = 8;
  fn tag(self) -> i32 {
    self.n
  }
}

fn fill[T: Buf](x: T) -> f64 {
  let a: [f32; T.CAP] = [1.5; T.CAP];
  let mut sum = 0.0;
  for v in a {
    sum += v as f64;
  }
  sum + x.tag() as f64
}

fn main() -> i32 {
  println(fill[Small](Small { n: 2 }));
  println(fill[Wide](Wide { n: 3 }));
  0
}
`, "8.0\n15.0\n", 0],

  // ---- the bound constraint pins the binding at the use sites ----
  ["assoc/constraint-pins-binding", `trait Carrier {
  type V;
  fn value(self) -> V;
}

struct INum {
  n: i32,
}

struct IWord {
  w: i64,
}

impl Carrier for INum {
  type V = i32;
  fn value(self) -> i32 {
    self.n
  }
}

impl Carrier for IWord {
  type V = i64;
  fn value(self) -> i64 {
    self.w
  }
}

fn twice[T: Carrier[V = i32]](x: T) -> i32 {
  let v: T.V = x.value();
  v * 2
}

fn main() -> i32 {
  println(twice[INum](INum { n: 21 }));
  0
}
`, "42\n", 0],

  // ---- std/iter's lazy view over its View trait: the driver output ----
  ["assoc/std-iter-view-trait", "STDDEP " + `import "std/iter";

fn main() -> i32 {
  let xs = [3, 1, 4, 1, 5, 2, 8];
  let total = iter.lazy(xs).filter(fn(v: i32) -> bool { v % 2 == 0 })
    .map(fn(v: i32) -> i32 { v * 2 }).sum();
  println("\${total}");
  let collected = iter.lazy(xs).filter(fn(v: i32) -> bool { v % 2 == 0 })
    .map(fn(v: i32) -> i32 { v * 2 }).collect();
  let mut line = "";
  let mut i = 0;
  while i < collected.len() {
    if i > 0 {
      line += " ";
    }
    line += "\${collected[i]}";
    i += 1;
  }
  println(line);
  println("\${iter.lazy(xs).filter(fn(v: i32) -> bool { v % 2 == 0 }).take(2).count()}");
  0
}
`, "28\n8 4 16\n2\n", 0],
];
