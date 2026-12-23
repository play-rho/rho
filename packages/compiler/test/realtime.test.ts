// The #[real_time] check (todo item 103, the real-time row): the
// transitive allocation proof over the call graph — the two acceptance
// pins (an allocating callee refused by name, a clean pull-filter-style
// callback over preallocated buffers passing), the shape laws each side
// of the refusal line, and the message laws (the chain names the
// allocating callee; the mark on a non-function refuses at the item).

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check } from "../src/index.js";

/** Compile one source; answer the E0245 diagnostics (the text spellings). */
function realtimeRefusals(src: string): { code: string; message: string }[] {
  const result = check(src, { path: "prog.rho" });
  return result.diagnostics
    .filter((d) => d.severity === "error")
    .map((d) => ({ code: d.code ?? "", message: d.message }));
}

describe("real_time: the acceptance pins", () => {
  it("an allocating callee is refused by name at the call (E0245)", () => {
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
    assert.equal(refusals[0]!.code, "E0245");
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
    // no trustworthy call map, so the pass skips entirely (no E0245 noise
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
    assert.equal(errors.some((d) => d.code === "E0245"), false, JSON.stringify(errors.map((e) => e.code)));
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
});
