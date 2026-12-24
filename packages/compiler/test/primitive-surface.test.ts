import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, run } from "../src/index.js";
import { RHO_BUILTIN_FUNCTIONS, RHO_PRIMITIVE_FUNCTIONS } from "../src/builtins-doc.js";

/**
 * The raw vocabulary's law and the camelCase surface (spec/style.md's
 * naming law): the snake_case runtime primitives resolve only through the
 * compiler's reserved intrinsic module — `import "core/raw";` and the
 * qualified call — everywhere else the name is undefined (E0205) with the
 * camelCase twin named — and the camelCase twins (`Weak.new(v)`,
 * `w.upgrade()`, `f64.fromBits(b)`, `f32.fromBits(b)`,
 * `string.fromBytes(b)`, `string.fromBytesLossy(b)`) compile and run
 * everywhere. `Weak[T]` is the type's only spelling; the lowercase form
 * refuses with the pointed error. The visible builtin functions are the
 * language's own I/O and checking vocabulary plus the public atomic and
 * memory-statistics primitives; the gated primitives live in the separate
 * runtime registry.
 */

const firstMessage = (r: { diagnostics: readonly { message: string }[] }): string =>
  r.diagnostics[0]?.message ?? "";

describe("the raw vocabulary's law: the primitives refuse outside the intrinsic module, naming the twin", () => {
  const refusals: readonly [string, string, string][] = [
    ["weak_new", "Weak.new(v)", "struct S { x: i32 }\nfn main() -> i32 { let w = weak_new(S { x: 1 }); 0 }"],
    ["weak_upgrade", "w.upgrade()", "fn main() -> i32 { weak_upgrade(0) }"],
    ["array_push", "a.push(v)", "fn main() -> i32 { array_push(0, 1); 0 }"],
    ["str_len", "s.len()", 'fn main() -> i32 { str_len("x") }'],
    ["str_from_bytes", "string.fromBytes(b)", 'fn main() -> i32 { str_from_bytes(Bytes.new()); 0 }'],
    ["f64_from_bits", "f64.fromBits(b)", "fn main() -> i32 { f64_from_bits(1i64); 0 }"],
    ["f32_from_bits", "f32.fromBits(b)", "fn main() -> i32 { f32_from_bits(1); 0 }"],
  ];
  for (const [name, twin, source] of refusals) {
    it(`${name} refuses with '${twin}' in the message`, () => {
      const result = check(source);
      assert.equal(result.ok, false, `${name} must refuse outside the intrinsic module`);
      const message = firstMessage(result);
      assert.match(message, /resolve only through the compiler's 'core\/raw' intrinsic module/, message);
      assert.ok(message.includes(`'${name}'`), message);
      assert.ok(message.includes(`write '${twin}'`), message);
      assert.equal(result.diagnostics[0]!.code, "E0205", message);
    });
  }

  it("the qualified snake spellings refuse with the camelCase twin named", () => {
    const result = check('fn main() -> i32 { string.from_bytes(Bytes.new()); 0 }');
    assert.equal(result.ok, false);
    const message = firstMessage(result);
    assert.ok(message.includes("'string.from_bytes'"), message);
    assert.ok(message.includes("write 'string.fromBytes(b)'"), message);
    const lossy = check('fn main() -> i32 { string.from_bytes_lossy(Bytes.new()); 0 }');
    assert.ok(firstMessage(lossy).includes("write 'string.fromBytesLossy(b)'"), firstMessage(lossy));
  });

  it("the primitives resolve through the intrinsic module and the camelCase surface compiles beside them", () => {
    const result = check(
      'import "core/raw";\nfn main() -> i32 {\n  let a: Array[i32] = Array.new();\n  raw.arrayPush(a, 7);\n  let w = raw.weakNew(a);\n  return match raw.weakUpgrade(w) { Some(v) => v.len(), None => 0 };\n}',
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics.map((d) => d.message)));
  });

  it("a std-routed compile gains nothing: the route names no primitive", () => {
    const result = check("fn main() -> i32 { array_push(0, 1); 0 }", {
      path: "/toolchain/std/unit.rho",
      scopes: [
        {
          dir: "/toolchain",
          dependencies: [{ name: "std", root: "/toolchain/std", builtin: true }],
        },
      ],
    });
    assert.equal(result.ok, false, "a std route must grant nothing");
    assert.match(
      firstMessage(result),
      /resolve only through the compiler's 'core\/raw' intrinsic module/,
      firstMessage(result),
    );
  });

  it("a user declaration shadowing a primitive keeps the name and never reaches the builtin", () => {
    const result = check(
      "fn weak_new(x: i32) -> i32 { return x + 1; }\nfn main() -> i32 { return weak_new(1); }",
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics.map((d) => d.message)));
  });

  it("every primitive is registry-listed and the visible table carries the public surface", () => {
    for (const fn of RHO_PRIMITIVE_FUNCTIONS) {
      assert.ok(fn.name.includes("_"), `${fn.name} belongs in the primitive registry`);
      assert.ok(!RHO_BUILTIN_FUNCTIONS.some((v) => v.name === fn.name), `${fn.name} leaked into the visible table`);
    }
    // The public atomic and memory-statistics primitives are visible-table
    // entries; the gated vocabulary never crosses.
    const visible = RHO_BUILTIN_FUNCTIONS.map((fn) => fn.name).sort();
    assert.ok(visible.includes("atomic_add_i32"), "the atomics are public builtin entries");
    assert.ok(visible.includes("mem_stats_live_objects"), "the statistics readers are public builtin entries");
    for (const gated of ["array_push", "str_len", "raw_load32", "rho_alloc"]) {
      assert.ok(!visible.includes(gated), `${gated} stays out of the visible table`);
    }
  });
});

describe("Weak[T]: the only spelling, the pointed lowercase error", () => {
  it("Weak[T] annotates, Weak.new constructs, upgrade reads", () => {
    const result = check(
      "struct S { n: i32 }\nfn read(o: Weak[S]) -> i32 { return o.upgrade().unwrapOr(S { n: 0 }).n; }\nfn main() -> i32 { let s = S { n: 3 }; let w = Weak.new(s); return read(w); }",
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics.map((d) => d.message)));
  });

  it("the lowercase weak[T] form refuses with the Weak[T] spelling named", () => {
    const result = check("struct S { n: i32 }\nfn read(o: weak[S]) -> i32 { return 0; }\nfn main() -> i32 { 0 }");
    assert.equal(result.ok, false);
    const message = firstMessage(result);
    assert.match(message, /unknown type 'weak'/, message);
    assert.ok(message.includes("spelled 'Weak[T]'"), message);
    assert.ok(message.includes("write 'Weak[S]'"), message);
    assert.equal(result.diagnostics[0]!.code, "E0220", message);
  });

  it("Weak.new refuses a scalar argument and names the heap law", () => {
    const result = check("fn main() -> i32 { let w = Weak.new(5); 0 }");
    assert.equal(result.ok, false);
    assert.equal(firstMessage(result), "Weak.new requires a heap-allocated value, found 'i32'");
    assert.equal(result.diagnostics[0]!.code, "E0205");
  });

  it("upgrade() answers Option[T] and keeps its receiver", () => {
    const result = check(
      "struct S { n: i32 }\nfn main() -> i32 {\n  let s = S { n: 1 };\n  let w = Weak.new(s);\n  let first = w.upgrade().isSome();\n  let second = w.upgrade().isSome();\n  if first && second { return 1; }\n  return 0;\n}",
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics.map((d) => d.message)));
  });
});

describe("the camelCase statics compile and run everywhere", () => {
  it("f64.fromBits and f32.fromBits round-trip toBits() bit-exactly, NaN included", async () => {
    const ran = await run(
      "fn main() -> i32 {\n  if f64.fromBits(3.5.toBits()) != 3.5 { return 1; }\n  let nan = 0.0 / 0.0;\n  if f64.fromBits(nan.toBits()) == f64.fromBits(nan.toBits()) { return 2; }\n  if f32.fromBits(0.5f32.toBits()) != 0.5f32 { return 3; }\n  return 0;\n}",
    );
    assert.equal(ran.ok, true, ran.error);
    assert.equal(ran.exit, 0);
    assert.equal(ran.value, 0);
  });

  it("string.fromBytes validates and string.fromBytesLossy replaces", async () => {
    const ran = await run(
      'fn main() -> i32 {\n  let ok = string.fromBytes("hi".intoBytes());\n  if ok.unwrapOr("?") != "hi" { return 1; }\n  let lossy = string.fromBytesLossy("ab".intoBytes());\n  if lossy != "ab" { return 2; }\n  let mut bad = Bytes.new();\n  bad.push(0xc0);\n  bad.push(0x80);\n  let none = string.fromBytes(bad);\n  if none.isSome() { return 3; }\n  return 0;\n}',
    );
    assert.equal(ran.ok, true, ran.error);
    assert.equal(ran.exit, 0);
  });

  it("the Weak surface runs the dying-observer story end to end, leak-free", async () => {
    const ran = await run(
      "struct Sensor { reading: i32 }\nfn read(observer: Weak[Sensor]) -> i32 {\n  if let Some(sensor) = observer.upgrade() { sensor.reading } else { -1 }\n}\nfn main() -> i32 {\n  let mut sensor = Sensor { reading: 21 };\n  let observer = Weak.new(sensor);\n  let before = read(observer);\n  sensor = Sensor { reading: 99 };\n  let after = read(observer);\n  before * 100 + after\n}",
    );
    assert.equal(ran.ok, true, ran.error);
    assert.equal(ran.value, 2099);
    const live = ran.instance!.exports.__rho_live_objects as () => number;
    assert.equal(live(), 0);
  });

  it("the whole surface compiles in one file and lowers through one pipeline", () => {
    const result = compile(
      'fn main() -> i32 {\n  let mut xs = Array.new[i32]();\n  xs.push(f64.fromBits(1.5.toBits()) as i32);\n  let mut m = Map.new[string, i32]();\n  m.set(string.fromBytesLossy("k".intoBytes()), xs.get(0));\n  return m.get("k").unwrapOr(0);\n}',
    );
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics.map((d) => d.message)));
  });
});
