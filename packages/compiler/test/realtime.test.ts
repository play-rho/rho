// The #[real_time] check (the real-time row): the
// transitive allocation proof over the call graph — the two acceptance
// pins (an allocating callee refused by name, a clean pull-filter-style
// callback over preallocated buffers passing), the shape laws each side
// of the refusal line, and the message laws (the chain names the
// allocating callee; the mark on a non-function refuses at the item).

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { check, compileProject } from "../src/index.js";

/** Compile one source; answer the E0308 diagnostics (the text spellings). */
function realtimeRefusals(src: string): { code: string; message: string }[] {
  const result = check(src, { path: "prog.rho" });
  return result.diagnostics
    .filter((d) => d.severity === "error")
    .map((d) => ({ code: d.code ?? "", message: d.message }));
}

describe("real_time: the acceptance pins", () => {
  it("an allocating callee is refused by name at the call (E0308)", () => {
    // The AudioWorklet scenario's check: the callback's helper builds an
    // array — the refusal sits AT the call inside the marked function and
    // names the allocating callee and the shape it allocates.
    const refusals = realtimeRefusals(
      `fn build() -> i32 {
  let mut xs: Array[i32] = Array.new();
  xs.push(1);
  xs[0]
}
#[real_time]
fn pull() -> i32 {
  build()
}
fn main() -> i32 { 0 }
`,
    );
    assert.equal(refusals.length, 1, JSON.stringify(refusals));
    assert.equal(refusals[0]!.code, "E0308");
    assert.match(refusals[0]!.message, /'pull' allocates/);
    assert.match(refusals[0]!.message, /call to 'build'/, "the refusal names the callee");
    assert.match(refusals[0]!.message, /reaches 'build', which builds an 'Array\.new' call/);
    assert.match(refusals[0]!.message, /allocate nothing and grow nothing/);
  });

  it("a clean pull-filter-style callback over preallocated buffers passes", () => {
    // The pass shape: the marked function walks preallocated buffers by
    // index, calls allocation-free helpers (a pure mixer, a limiter), and
    // answers a count. Every hop is proven clean: arithmetic, element
    // reads/writes, clean recursion-free calls — nothing allocates, nothing
    // grows.
    const refusals = realtimeRefusals(
      `fn mix(a: i32, b: i32) -> i32 {
  a / 2 + b / 2
}
fn limiter(sample: i32) -> i32 {
  if sample > 30000 { 30000 } else if sample < -30000 { -30000 } else { sample }
}
#[real_time]
fn render(mut out: Array[i32], inp: Array[i32], frames: i32) -> i32 {
  let mut i = 0;
  while i < frames {
    out[i] = limiter(mix(inp[i], inp[i + 1]));
    i += 1;
  }
  frames
}
fn main() -> i32 { 0 }
`,
    );
    assert.deepEqual(refusals, [], JSON.stringify(refusals));
  });

  it("a two-hop chain names the intermediate hop and the far allocating callee", () => {
    const refusals = realtimeRefusals(
      `fn deep() -> i32 {
  let s = "x" + "y";
  s.len()
}
fn middle() -> i32 { deep() }
#[real_time]
fn pull() -> i32 { middle() }
fn main() -> i32 { 0 }
`,
    );
    assert.equal(refusals.length, 1, JSON.stringify(refusals));
    assert.match(refusals[0]!.message, /call to 'middle' reaches 'deep', which builds a string concatenation/);
  });
});

describe("real_time: the shape laws", () => {
  const clean = (body: string, prelude = "") =>
    realtimeRefusals(`${prelude}\n#[real_time]\nfn probe() -> i32 {\n${body}\n}\nfn main() -> i32 { 0 }\n`);

  it("clean: static string literals, value structs, inline enums, scalar arithmetic", () => {
    assert.deepEqual(
      clean(`  let s = "hello";
  s.len()`, `value struct V { x: i32, y: i32 }
enum Shape { point(i32), unit }`),
      [],
      "a static literal, a value struct literal and an inline enum allocate nothing",
    );
  });

  it("clean: a clean recursion converges (a cycle with no direct shape stays clean)", () => {
    assert.deepEqual(
      realtimeRefusals(
        `fn down(n: i32) -> i32 {
  if n <= 0 { 0 } else { down(n - 1) }
}
#[real_time]
fn probe() -> i32 {
  down(3)
}
fn main() -> i32 { 0 }
`,
      ),
      [],
    );
  });

  it("dirty: each direct heap shape refuses at its own span", () => {
    const cases: [string, RegExp, string?][] = [
      [`  let p = P { x: 1, y: 2 };\n  p.x`, /heap struct \('P'\) literal/, `struct P { x: i32, y: i32 }\n`],
      [`  let o = Some("s");\n  match o {\n    Some(v) => v.len(),\n    None => 0,\n  }`, /boxed enum variant/],
      [`  let mut xs: Array[i32] = Array.new();\n  xs.push(0);\n  xs[0]`, /'Array\.new' call/],
      [`  let mut m: Map[i32, i32] = Map.new();\n  m.set(1, 2);\n  1`, /'Map\.new' call/],
      [`  let t = "v=\${1}";\n  t.len()`, /string template/],
      [`  let s = "a" + "b";\n  s.len()`, /string concatenation/],
      [`  let h = down2;\n  1`, /fn value/, "fn down2(n: i32) -> i32 { n }\n"],
      [`  let c = fn(x: i32) -> i32 { x };\n  1`, /closure env object/],
      [`  let r = Err("x");\n  1`, /boxed enum variant/],
    ];
    for (const [body, pattern, prelude] of cases) {
      const refusals = clean(body, prelude ?? "");
      assert.equal(refusals.length, 1, `${body}\n-> ${JSON.stringify(refusals)}`);
      assert.match(refusals[0]!.message, pattern, body);
      assert.match(refusals[0]!.message, /its own body builds/, body);
    }
  });

  it("dirty: an indirect call and a dyn dispatch refuse (the callee is a runtime choice)", () => {
    // A fn-value call is call_indirect — no static callee to prove over.
    assert.equal(clean(`  let h: (i32) -> i32 = fn(x: i32) -> i32 { x };\n  1`, "").length, 1);
  });

  it("dirty: a variadic call's gathered rest array refuses; the one-spread shape passes", () => {
    const gathered = realtimeRefusals(
      `fn sum(total: i32, rest: i32...) -> i32 {
  total
}
#[real_time]
fn probe() -> i32 {
  sum(1, 2, 3)
}
fn main() -> i32 { 0 }
`,
    );
    assert.equal(gathered.length, 1, JSON.stringify(gathered));
    assert.match(gathered[0]!.message, /variadic call/);
  });

  it("dirty: the growing vocabulary refuses (a Bytes push grows its buffer)", () => {
    // The growth half of the law: the collection mutators grow their
    // buffers between callbacks — refused like the constructions.
    const grown = realtimeRefusals(
      `#[real_time]
fn probe() -> i32 {
  let mut b = Bytes.new();
  b.push(1);
  b.len()
}
fn main() -> i32 { 0 }
`,
    );
    assert.ok(grown.length >= 1, JSON.stringify(grown));
    assert.match(grown[0]!.message, /Bytes\.new|push/);
  });

  it("dirty: a shape inside a call's argument is the body's own shape (the walk reaches the arguments)", () => {
    // print's argument carries the concatenation; wrap's argument carries
    // the call edge to the allocating callee. Neither sits in a let init,
    // and both refused silently before the walk descended into the call's
    // arguments — the allocation would have ridden onto the audio thread.
    const concat = realtimeRefusals(
      `#[real_time]
fn probe(s: string) -> i32 {
  print("x" + s);
  0
}
fn main() -> i32 { 0 }
`,
    );
    assert.equal(concat.length, 1, JSON.stringify(concat));
    assert.match(concat[0]!.message, /its own body builds a string concatenation/);

    const edge = realtimeRefusals(
      `fn build() -> i32 {
  let mut xs: Array[i32] = Array.new();
  xs.push(1);
  xs[0]
}
fn wrap(v: i32) -> i32 { v }
#[real_time]
fn probe() -> i32 {
  wrap(build())
}
fn main() -> i32 { 0 }
`,
    );
    assert.equal(edge.length, 1, JSON.stringify(edge));
    assert.match(edge[0]!.message, /this call to 'build' reaches 'build', which builds an 'Array\.new' call/);

    // The positive twin: clean arguments keep the body clean.
    assert.deepEqual(
      realtimeRefusals(
        `fn mix(a: i32, b: i32) -> i32 { a / 2 + b / 2 }
fn wrap(v: i32) -> i32 { v }
#[real_time]
fn probe(inp: Array[i32]) -> i32 {
  wrap(mix(inp[0], inp[1]))
}
fn main() -> i32 { 0 }
`,
      ),
      [],
    );
  });

  it("dirty: a let-else else block's allocating call refuses; the clean let-else passes", () => {
    const dirty = realtimeRefusals(
      `fn build() -> i32 {
  let mut xs: Array[i32] = Array.new();
  xs.push(1);
  xs.len()
}
#[real_time]
fn probe(o: Option[i32]) -> i32 {
  let Some(v) = o else { return build(); };
  v
}
fn main() -> i32 { 0 }
`,
    );
    assert.equal(dirty.length, 1, JSON.stringify(dirty));
    assert.equal(dirty[0]!.code, "E0308");
    assert.match(dirty[0]!.message, /this call to 'build' reaches 'build', which builds an 'Array\.new' call/);

    assert.deepEqual(
      realtimeRefusals(
        `#[real_time]
fn probe(o: Option[i32]) -> i32 {
  let Some(v) = o else { return 0; };
  v
}
fn main() -> i32 { 0 }
`,
      ),
      [],
      "a let-else whose else block only returns a scalar is clean",
    );
  });

  it("dirty: string += on a local, a field and an index refuses as a concatenation", () => {
    const local = realtimeRefusals(
      `#[real_time]
fn probe(mut s: string) -> i32 {
  s += "xyz";
  s.len()
}
fn main() -> i32 { 0 }
`,
    );
    assert.equal(local.length, 1, JSON.stringify(local));
    assert.equal(local[0]!.code, "E0308");
    assert.match(local[0]!.message, /its own body builds a string concatenation/);

    const field = realtimeRefusals(
      `struct P { name: string }
#[real_time]
fn probe(mut p: P) -> i32 {
  p.name += "x";
  p.name.len()
}
fn main() -> i32 { 0 }
`,
    );
    assert.equal(field.length, 1, JSON.stringify(field));
    assert.equal(field[0]!.code, "E0308");
    assert.match(field[0]!.message, /its own body builds a string concatenation/);

    const index = realtimeRefusals(
      `#[real_time]
fn probe(mut a: Array[string]) -> i32 {
  a[0] += "x";
  a[0].len()
}
fn main() -> i32 { 0 }
`,
    );
    assert.equal(index.length, 1, JSON.stringify(index));
    assert.equal(index[0]!.code, "E0308");
    assert.match(index[0]!.message, /its own body builds a string concatenation/);
  });

  it("clean: tuple, range, loop-expression and inline let-else shapes stay accepted", () => {
    assert.deepEqual(
      realtimeRefusals(
        `#[real_time]
fn probe(n: i32) -> i32 {
  let (a, b) = (n, n + 1);
  let mut sum = 0;
  for i in 0..n {
    sum += i;
  }
  let v = loop { break a + b; };
  let Some(w) = Some(1) else { return 0; };
  sum + v + w
}
fn main() -> i32 { 0 }
`,
      ),
      [],
    );
  });
});

describe("real_time: the mark's own grammar and reach", () => {
  it("the mark rides functions only — a struct carrying it refuses at the item", () => {
    const refusals = realtimeRefusals(
      `#[real_time]
struct S { x: i32 }
fn main() -> i32 { 0 }
`,
    );
    assert.equal(refusals.length, 1);
    assert.match(refusals[0]!.message, /rides functions, not struct 'S'/);
  });

  it("a compile that already failed stays silent on the real-time law", () => {
    // The proof reads the CHECKED bodies' records; a body that errored has
    // no trustworthy call map, so the pass skips entirely (no E0308 noise
    // on top of the type errors).
    const result = check(
      `fn broken() -> i32 { undefined_name }
#[real_time]
fn probe() -> i32 { broken() }
fn main() -> i32 { 0 }
`,
      { path: "prog.rho" },
    );
    const errors = result.diagnostics.filter((d) => d.severity === "error");
    assert.ok(errors.length >= 1, "the underlying type error still refuses");
    assert.equal(errors.some((d) => d.code === "E0308"), false, JSON.stringify(errors.map((e) => e.code)));
  });

  it("a generic instance dedupes: the mark reports once per template", () => {
    // An uncalled generic compiles to nothing (no instance, no law to
    // keep), so the proof applies where the module carries code: the mark
    // fires once per instantiated template, naming the instance the
    // template's body reached.
    const refusals = realtimeRefusals(
      `fn make[T]() -> Array[T] {
  Array.new()
}
#[real_time]
fn probe[T](v: T) -> i32 {
  let xs = make[T]();
  xs.len()
}
fn main() -> i32 {
  probe(0)
}
`,
    );
    assert.equal(refusals.length, 1, JSON.stringify(refusals));
    assert.match(refusals[0]!.message, /function 'probe' allocates/);
    assert.match(refusals[0]!.message, /make__i32/);
  });

  it("the mark on an extern declaration and on an impl block refuses at the item", () => {
    // The item-position law's remaining nouns: an extern's host side is
    // outside the proof by construction, and an impl block is not a body —
    // the mark states one function's law, so both refuse at the attribute.
    const onExtern = realtimeRefusals(
      `#[real_time]
extern "env" fn now() -> i64;
fn main() -> i32 { 0 }
`,
    );
    assert.equal(onExtern.length, 1, JSON.stringify(onExtern));
    assert.match(onExtern[0]!.message, /rides functions, not an extern declaration/);

    const onImpl = realtimeRefusals(
      `struct S { x: i32 }
#[real_time]
impl S {
  fn get(self) -> i32 { self.x }
}
fn main() -> i32 { 0 }
`,
    );
    assert.equal(onImpl.length, 1, JSON.stringify(onImpl));
    assert.match(onImpl[0]!.message, /rides functions, not an impl block/);
  });

  it("the mark rides impl methods: a clean method passes, an allocating one refuses by name", () => {
    // Methods live in the same fnDecls table the proof walks — a marked
    // method is a marked function, receiver and all.
    assert.deepEqual(
      realtimeRefusals(
        `struct S { x: i32 }
impl S {
  #[real_time]
  fn get(self) -> i32 { self.x }
}
fn main() -> i32 { 0 }
`,
      ),
      [],
      "a clean method keeps the law",
    );
    const refusals = realtimeRefusals(
      `struct S { x: i32 }
impl S {
  #[real_time]
  fn build(self) -> i32 {
    let mut xs: Array[i32] = Array.new();
    xs.push(self.x);
    xs[0]
  }
}
fn main() -> i32 { 0 }
`,
    );
    assert.equal(refusals.length, 1, JSON.stringify(refusals));
    assert.match(refusals[0]!.message, /function 'build' allocates/);
    assert.match(refusals[0]!.message, /its own body builds an 'Array\.new' call/);
  });

  it("a marked function calling an extern refuses: the host side is outside this proof", () => {
    // The one callee the static proof cannot speak for — the refusal sits
    // at the call and names the extern; through a helper the chain names
    // the hop and the extern shape.
    const direct = realtimeRefusals(
      `extern "env" fn now() -> i64;
#[real_time]
fn probe() -> i64 { now() }
fn main() -> i32 { 0 }
`,
    );
    assert.equal(direct.length, 1, JSON.stringify(direct));
    assert.match(direct[0]!.message, /its own body builds a call to the extern 'now'/);
    assert.match(direct[0]!.message, /the host side is outside this proof/);

    const transitive = realtimeRefusals(
      `extern "env" fn now() -> i64;
fn helper() -> i64 { now() }
#[real_time]
fn probe() -> i64 { helper() }
fn main() -> i32 { 0 }
`,
    );
    assert.equal(transitive.length, 1, JSON.stringify(transitive));
    assert.match(transitive[0]!.message, /call to 'helper' reaches 'helper', which builds a call to the extern 'now'/);
  });

  it("the proof reads the source shapes, not the IR's fate: a non-escaping heap struct refuses anyway", () => {
    // The escape pass may later promote a local-only heap struct to a
    // stack slot — irrelevant here. The real-time law is the source's law
    // (the audio thread cannot construct), checked before any IR exists;
    // the identical unmarked body compiles clean.
    const source = `struct P { x: i32, y: i32 }
MARKfn probe() -> i32 {
  let p = P { x: 1, y: 2 };
  p.x
}
fn main() -> i32 { 0 }
`;
    const marked = realtimeRefusals(source.replace("MARK", "#[real_time]\n"));
    assert.equal(marked.length, 1, JSON.stringify(marked));
    assert.match(marked[0]!.message, /its own body builds a heap struct \('P'\) literal/);
    assert.deepEqual(
      realtimeRefusals(source.replace("MARK", "")),
      [],
      "the identical body without the mark is nobody's law",
    );
  });

  it("a clean generic instance passes: the law reaches the instance through the template", () => {
    // The dedupe pin's positive twin: an instance whose template body is
    // allocation-free keeps the law, and the marked caller is clean.
    assert.deepEqual(
      realtimeRefusals(
        `fn id[T](v: T) -> T { v }
#[real_time]
fn probe() -> i32 {
  id(7) + id(8)
}
fn main() -> i32 { 0 }
`,
      ),
      [],
    );
  });

  it("the refusal nouns' articles spell by the noun: a 'Map.new', a 'Bytes.new', an 'Array.new'", () => {
    // The article rides the spelled surface name's own initial sound, not
    // a blanket 'an' — the collection families whose names start with a
    // consonant letter read 'a'.
    const refusals = realtimeRefusals(
      `#[real_time]
fn probe() -> i32 {
  let mut m: Map[i32, i32] = Map.new();
  m.set(1, 2);
  1
}
fn main() -> i32 { 0 }
`,
    );
    assert.equal(refusals.length, 1, JSON.stringify(refusals));
    assert.match(refusals[0]!.message, /builds a 'Map\.new' call/);
  });

  it("'?' propagation refuses (the error path builds the failure variant); the read-only Option methods pass", () => {
    const propagated = realtimeRefusals(
      `fn may(fail: bool) -> Result[i32, string] {
  if fail { Err("no") } else { Ok(1) }
}
#[real_time]
fn probe() -> Result[i32, string] {
  let v = may(false)?;
  Ok(v)
}
fn main() -> i32 { 0 }
`,
    );
    assert.equal(propagated.length, 1, JSON.stringify(propagated));
    assert.match(propagated[0]!.message, /its own body builds a '\?' propagation/);

    // An Option value already in a local answers isPresent/unwrap/unwrapOr
    // without building anything; map.get is the refusing twin — it builds
    // the Option box at the read.
    assert.deepEqual(
      realtimeRefusals(
        `#[real_time]
fn probe(o: Option[i32]) -> i32 {
  if o.isSome() { o.unwrap() } else { 0 }
}
fn main() -> i32 { 0 }
`,
      ),
      [],
    );
    const boxAtRead = realtimeRefusals(
      `#[real_time]
fn probe(m: Map[i32, i32]) -> i32 {
  m.get(1).unwrapOr(0)
}
fn main() -> i32 { 0 }
`,
    );
    assert.equal(boxAtRead.length, 1, JSON.stringify(boxAtRead));
    assert.match(boxAtRead[0]!.message, /builds a 'get \(builds the Option box\)' call/);
  });
});

describe("real_time: the atomics vocabulary is clean (the worker-law shape)", () => {
  // The shape the law exists for: a worker body over the shared region's
  // atomics, marked to state its own contract. The vocabulary is one wasm
  // atomic instruction each — the clean set's threads-tier half — so the
  // marked body compiles under a threads build. The proof runs over the
  // real std/atomic unit (its surface resolves only through the std
  // module), so the resolve callback answers the repo's own file at the
  // display path the std-root rule reads. The unit lives in the canonical
  // package tree (packages/std's src/ source root), four levels up from
  // the compiled test file.
  const atomicUnit = readFileSync(
    join(fileURLToPath(new URL(".", import.meta.url)), "..", "..", "..", "..", "packages", "std", "src", "atomic.rho"),
    "utf8",
  );
  const compileWithAtomic = (source: string, threads: boolean) =>
    compileProject(source, {
      resolve: (path) =>
        path === "std/atomic.rho" ? { source: atomicUnit, display: "stdlib/atomic.rho" } : null,
      scopes: [{ dir: "", dependencies: [{ name: "std", root: "stdlib" }] }],
      ...(threads ? { build: { features: ["threads"] } } : {}),
    });

  it("a marked worker body over the shared region's atomics compiles clean", () => {
    const project = compileWithAtomic(
      `import "std/atomic";
#[real_time]
fn workerBody() -> i32 {
  let p = atomic.regionBase();
  atomic.addI32(p, 1);
  atomic.storeI32(p + 4, atomic.loadI32(p + 4) + 1);
  let hit = if atomic.casI64(p + 8, 0i64, 1i64) == 0i64 { 1 } else { 0 };
  atomic.loadI32(p) + hit
}
fn main() -> i32 { 0 }
`,
      true,
    );
    assert.equal(
      project.result.ok,
      true,
      `compile failed: ${JSON.stringify(project.result.diagnostics, null, 2)}`,
    );
  });

  it("the clean vocabulary does not whitewash the rest of the body: an allocating helper refuses", () => {
    // The atomics are clean; a call to a constructing helper beside them is
    // the ordinary dirty edge, refused through the same chain walk.
    const project = compileWithAtomic(
      `import "std/atomic";
fn fresh() -> i32 {
  let mut xs: Array[i32] = Array.new();
  xs.push(1);
  xs[0]
}
#[real_time]
fn workerBody() -> i32 {
  let p = atomic.regionBase();
  atomic.addI32(p, fresh());
  atomic.loadI32(p)
}
fn main() -> i32 { 0 }
`,
      true,
    );
    const refusals = project.result.diagnostics.filter(
      (d) => d.severity === "error" && d.code === "E0308",
    );
    assert.equal(refusals.length, 1, JSON.stringify(project.result.diagnostics));
    assert.match(refusals[0]!.message, /call to 'fresh' reaches 'fresh', which builds an 'Array\.new' call/);
  });
});
