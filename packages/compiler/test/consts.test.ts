import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  check,
  compile,
  compileProject,
  format,
  formatResult,
  generateDeclarations,
  instantiateRho,
  parse,
} from "../src/index.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Top-level constants: `const NAME: T = EXPR;`
// - the annotation is part of the grammar; the initializer must be a scalar
//   literal (number, bool, char, string, or a leading `-` on a number) — the
//   E0209 family, the same compile-time-value notion the fixed-array index
//   law evaluates;
// - every use site inlines the initializer, exactly like the literal it
//   names: no export, no ABI row, no `--dts` declaration;
// - module constants mangle to `module.NAME` and resolve through the
//   ordinary import law (`lib.SCALE` needs the import; nothing re-exports).
//
// Every program compiles through the real pipeline, runs in-process, and
// ends with zero live objects.

const IMPORTS: WebAssembly.Imports = {
  wasi_snapshot_preview1: { proc_exit: () => undefined },
  rho: { oom: () => { throw new Error("out of memory"); } },
};

async function runMain(
  source: string,
  onStdout?: (text: string) => void,
): Promise<{ value: unknown; liveObjects: number }> {
  const result = compile(source);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${result.diagnostics.map((d) => d.message).join("; ")}`,
  );
  assert.ok(result.wasm, "expected wasm output");
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const instance = await instantiateRho(result.wasm.slice(), onStdout);
  const value = instance.exports["main"] as () => unknown;
  const live = instance.exports["__rho_live_objects"] as () => number;
  const out = value();
  return { value: out, liveObjects: live() };
}

function expectMain(source: string, want: unknown): void {
  it(
    source.split("\n").filter((l) => l.trim() && !l.trim().startsWith("//"))[0]?.trim() ?? "main",
    async () => {
      const { value, liveObjects } = await runMain(source);
      if (typeof want === "bigint" || typeof want === "number" || typeof want === "boolean") {
        assert.equal(BigInt(value as number | bigint), BigInt(want as number | bigint));
      } else {
        assert.deepEqual(value, want);
      }
      assert.equal(liveObjects, 0, "leaked objects");
    },
  );
}

function expectDiag(source: string, message: string, code: string, start?: number): void {
  const result = check(source);
  const hit = result.diagnostics.find((d) => d.message === message);
  assert.ok(
    hit !== undefined,
    `expected diagnostic '${message}' in: ${JSON.stringify(
      result.diagnostics.map((d) => `[${d.code}] ${d.message}`),
    )}`,
  );
  assert.equal(hit.code, code, `wrong code for '${message}'`);
  if (start !== undefined) {
    assert.equal(hit.start, start, `wrong span start for '${message}'`);
  }
}

describe("consts: every scalar literal kind, inlined and exact", () => {
  expectMain(
    [
      "const N: i32 = 42;",
      "const NEG: i32 = -7;",
      "const BIG: i64 = 9000000000i64;",
      "const PI: f64 = 3.141592653589793;",
      "const F32: f32 = 1.5f32;",
      "const B: byte = 255;",
      "const FLAG: bool = true;",
      "const NL: char = '\\n';",
      'const WORD: string = "word";',
      "fn hit(c: bool) -> i32 {",
      "  if c { 1 } else { 0 }",
      "}",
      "fn main() -> i32 {",
      "  N + NEG + (B as i32) + hit(BIG == 9000000000i64) + hit(PI > 3.1) + hit(F32 > 1.0f32)",
      "    + hit(FLAG) + hit(NL == '\\n') + hit(WORD == \"word\")",
      "}",
      "",
    ].join("\n"),
    296,
  );

  expectMain(
    // The initializer inlines at EVERY use site: three reads answer the
    // literal's value, like three written literals.
    "const K: i32 = 5;\nfn add(v: i32) -> i32 {\n  v + K\n}\nfn main() -> i32 {\n  let f = fn(x: i32) -> i32 { x * K };\n  add(K) + f(K)\n}\n",
    35,
  );

  it("a use site of a string constant allocates what the literal would have", async () => {
    const { value, liveObjects } = await runMain(
      "const GREETING: string = \"hi\";\nfn main() -> i32 {\n  let a = GREETING;\n  let b = GREETING;\n  if a == b { 1 } else { 0 }\n}\n",
    );
    assert.equal(value, 1);
    assert.equal(liveObjects, 0);
  });

  it("consts survive generic instantiation and closures", async () => {
    const { value, liveObjects } = await runMain(
      "const STEP: i32 = 5;\nfn twice[T](v: T, f: (T) -> T) -> T {\n  f(f(v))\n}\nfn addStep(n: i32) -> i32 {\n  n + STEP\n}\nfn main() -> i32 {\n  let a = twice(1, addStep);\n  let b = fn(x: i32) -> i32 { x + STEP };\n  a + b(0)\n}\n",
    );
    assert.equal(value, 16);
    assert.equal(liveObjects, 0);
  });
});

describe("consts: grammar and refusals, exactly worded", () => {
  it("the annotation is required, with the honest shape named", () => {
    expectDiag(
      "const X = 1;\nfn main() -> i32 { 0 }\n",
      "expected ':' and a type after the constant's name — a constant must declare its type: 'const NAME: T = value;', found '='",
      "E0100",
    );
  });

  it("the initializer is required: a bare annotation refuses at the grammar", () => {
    // A constant IS its initializer — there is no deferred form at the top
    // level, so `const X: i32;` never parses: the '=' and a value are
    // demanded right there.
    expectDiag(
      "const X: i32;\nfn main() -> i32 { 0 }\n",
      "expected '=' and a literal initializer, found ';'",
      "E0100",
    );
  });

  it("a constant reads only the constants declared before it, exactly like a binding", () => {
    // The constant expression over constants resolves names in declaration
    // order: a forward reference to a later constant is an undefined name
    // (E0207), while the same two constants in the reverse order compile —
    // the fold reads B's initializer once and inlines it into A's.
    expectDiag(
      "const A: i32 = B;\nconst B: i32 = 1;\nfn main() -> i32 { A }\n",
      "undefined variable 'B'",
      "E0207",
    );
    const ordered = check("const B: i32 = 1;\nconst A: i32 = B;\nfn main() -> i32 { A }\n");
    assert.equal(ordered.ok, true, JSON.stringify(ordered.diagnostics));
    const run = compile("const B: i32 = 1;\nconst A: i32 = B;\nfn main() -> i32 { A }\n");
    assert.equal(run.ok, true, JSON.stringify(run.diagnostics));
  });

  it("a non-literal, non-constant-expression initializer is E0209, naming the law", () => {
    expectDiag(
      "fn one() -> i32 { 1 }\nconst X: i32 = one();\nfn main() -> i32 { 0 }\n",
      "constant initializer must be a literal of the declared type — a number, bool, char or string literal, an array, struct, enum or tuple literal (nested), or a constant expression over constants of scalar type (E0209); a computed value needs a zero-arg function or a local binding",
      "E0209",
    );
    // A unit initializer names no value; `N > 2` names a condition, not the
    // value answer the constant law accepts (comparisons are not constant
    // forms — the fold refuses them with this same message).
    expectDiag(
      "const X: i32 = ();\nfn main() -> i32 { 0 }\n",
      "constant initializer must be a literal of the declared type — a number, bool, char or string literal, an array, struct, enum or tuple literal (nested), or a constant expression over constants of scalar type (E0209); a computed value needs a zero-arg function or a local binding",
      "E0209",
    );
    expectDiag(
      "const N: i32 = 2;\nconst X: bool = N > 2;\nfn main() -> i32 { 0 }\n",
      "constant initializer must be a literal of the declared type — a number, bool, char or string literal, an array, struct, enum or tuple literal (nested), or a constant expression over constants of scalar type (E0209); a computed value needs a zero-arg function or a local binding",
      "E0209",
    );
  });

  it("the initializer must honor the annotation", () => {
    expectDiag(
      "const X: i32 = 1.5;\nfn main() -> i32 { 0 }\n",
      "constant 'X': expected 'i32', found 'f64'",
      "E0207",
    );
  });

  it("a constant collides with a function of the same name", () => {
    expectDiag(
      "const X: i32 = 1;\nfn X() -> i32 { 0 }\nfn main() -> i32 { 0 }\n",
      "constant 'X' collides with a function of the same name — a name cannot be both a constant and a function, since every use site must resolve to one value",
      "E0209",
    );
  });

  it("a duplicate constant is refused", () => {
    expectDiag(
      "const X: i32 = 1;\nconst X: i64 = 2;\nfn main() -> i32 { 0 }\n",
      "constant 'X' is already defined",
      "E0209",
    );
  });

  it("the rho_ prefix is reserved", () => {
    expectDiag(
      "const rho_x: i32 = 1;\nfn main() -> i32 { 0 }\n",
      "constant name 'rho_x' is reserved",
      "E0209",
    );
  });

  it("a constant is not callable, with the constant-not-function voice", () => {
    expectDiag(
      "const X: i32 = 1;\nfn main() -> i32 { X() }\n",
      "'X' is a constant, not a function — a constant is an inlined value and cannot be called",
      "E0224",
    );
  });

  it("a local shadows a same-named constant, like it shadows a fn", async () => {
    const { value } = await runMain(
      "const V: i32 = 1;\nfn main() -> i32 {\n  let V = 9;\n  V\n}\n",
    );
    assert.equal(value, 9);
  });
});

describe("consts: modules and the ABI", () => {
  const rootDir = join(import.meta.dirname, "../../../..");

  it("an imported module's pub const resolves qualified and inlines", () => {
    const main = 'import "lib";\n\nfn main() -> i32 {\n  lib.scale(lib.SCALE)\n}\n';
    const lib =
      "/// The scaling factor.\npub const SCALE: i32 = 3;\n\npub fn scale(n: i32) -> i32 {\n  n * SCALE\n}\n";
    const pc = compileProject(main, {
      path: "main.rho",
      resolve: (p: string) => (p === "lib.rho" ? lib : null),
    });
    assert.equal(pc.result.ok, true, JSON.stringify(pc.result.diagnostics));
  });

  it("the no-re-export law holds for constants", () => {
    // lib is loaded (mid imports it) but main does not import it itself:
    // lib.SCALE stays undefined in main, the same law fn names follow.
    const main = 'import "mid";\n\nfn main() -> i32 {\n  lib.SCALE\n}\n';
    const mid = 'import "lib";\n\npub fn mid(v: i32) -> i32 {\n  v * lib.SCALE\n}\n';
    const lib = "pub const SCALE: i32 = 3;\n";
    const pc = compileProject(main, {
      path: "main.rho",
      resolve: (p: string) =>
        p === "lib.rho" ? lib : p === "mid.rho" ? mid : null,
    });
    assert.ok(
      pc.result.diagnostics.some((d) =>
        d.message.includes("module 'lib' is not imported here")),
      JSON.stringify(pc.result.diagnostics),
    );
  });

  it("a constant never crosses the ABI: no dts row, no export", () => {
    const result = compile("pub const SCALE: i32 = 3;\nfn main() -> i32 { SCALE }\n");
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.ok(result.wasm !== undefined);
    const dts = generateDeclarations(result.wasm!, { moduleName: "demo" });
    assert.ok(dts !== undefined);
    assert.ok(!dts.text.includes("SCALE"), "a constant is inlined, never an export");
    assert.equal(dts.exports, 0, "main is plumbing; only the const existed and it is not declared");
  });

  it("the std corpus still compiles against the new surfaces (read-only)", () => {
    // Reserve-check: the corpus's zero-arg-fn constants keep working beside
    // the new surface (std does not migrate here).
    const math = readFileSync(join(rootDir, "packages/std/src/math.rho"), "utf8");
    const parsed = parse(math);
    assert.equal(parsed.diagnostics.length, 0, "std/math.rho parses");
    assert.ok(math.includes("pub fn pi() -> f64 {"), "math.pi() keeps its fn shape");
  });
});

describe("consts: formatter", () => {
  it("prints the declaration back, idempotently, comments intact", () => {
    const src =
      "// file-level note\n/// The knob every loop reads.\npub const LIMIT: i32 = 42;\nconst NEG: i32 = -7;\n\nfn main() -> i32 {\n  LIMIT + NEG\n}\n";
    const once = format(src);
    assert.equal(formatResult(src).unplacedComments, 0, "all comments placed");
    assert.ok(once.includes("/// The knob every loop reads."), "doc comment kept");
    assert.ok(once.includes("// file-level note"), "plain comment kept");
    assert.ok(once.includes("pub const LIMIT: i32 = 42;"), once);
    assert.ok(once.includes("const NEG: i32 = -7;"), once);
    assert.equal(format(once), once, "fmt-of-fmt idempotent");
    const result = compile(once);
    assert.equal(result.ok, true);
  });
});

describe("consts: aggregate literals become compile-time values", () => {
  expectMain(
    [
      "struct Ranges { lo: Array[i32], hi: Array[i32] }",
      "enum Tag { Word(i32), Sep }",
      "const TABLE: Array[i32] = [10, 20, 30];",
      "const WORDS: Array[string] = [\"alpha\", \"beta\"];",
      "const SPANS: Ranges = Ranges { lo: [1, 5], hi: [2, 9] };",
      "const PAIR: (i32, string) = (7, \"tup\");",
      "const MARK: Tag = Tag.Word(42);",
      "const NESTED: Array[Array[i32]] = [[1, 2], [3, 4, 5]];",
      "const FIX: [i32; 3] = [8, 8, 8];",
      "fn take(xs: Array[i32]) -> i32 {",
      "  let mut s = 0;",
      "  for v in xs { s += v; }",
      "  s",
      "}",
      "fn main() -> i32 {",
      "  let mut sum = 0;",
      "  for v in TABLE { sum += v; }",
      "  let mut bad = 0;",
      "  if sum != 60 { bad += 1; }",
      "  if take(TABLE) != 60 { bad += 2; }",
      "  if WORDS[1] != \"beta\" { bad += 4; }",
      "  if SPANS.lo[1] + SPANS.hi[1] != 14 { bad += 8; }",
      "  if PAIR.0 != 7 || PAIR.1 != \"tup\" { bad += 16; }",
      "  let tag = match MARK { Tag.Word(n) => n, Tag.Sep => 0 };",
      "  if tag != 42 { bad += 32; }",
      "  let mut flat = 0;",
      "  for row in NESTED { for v in row { flat += v; } }",
      "  if flat != 15 { bad += 64; }",
      "  if FIX[0] + FIX[1] + FIX[2] != 24 { bad += 128; }",
      "  bad",
      "}",
      "",
    ].join("\n"),
    0,
  );

  expectMain(
    "const N: i32 = 5;\nconst M: i32 = N * 2 + 1;\nconst NEG: i32 = -N;\nconst SHIFT: i32 = 1 << N;\nconst MASK: i32 = 0xFF & (3 | 4);\nconst BIG: i64 = 9000000000i64 * 2;\nconst RATIO: f64 = 1.5 * 2.0;\nconst HALF: f32 = (1.0f32 / 4.0f32) as f32;\nconst WRAP: byte = (200 + 100) as byte;\nconst SAT: i32 = (3.9e10) as i32;\nconst CODE: char = (65 as byte) as char;\nfn main() -> i32 {\n  let mut bad = 0;\n  if M != 11 { bad += 1; }\n  if NEG != -5 { bad += 2; }\n  if SHIFT != 32 { bad += 4; }\n  if MASK != 7 { bad += 8; }\n  if BIG != 18000000000i64 { bad += 16; }\n  if RATIO != 3.0 { bad += 32; }\n  if HALF != 0.25f32 { bad += 64; }\n  if (WRAP as i32) != 44 { bad += 128; }\n  if SAT != 2147483647 { bad += 256; }\n  if CODE != 'A' { bad += 512; }\n  bad\n}\n",
    0,
  );

  expectMain(
    // A closure body mentions the constants: the hoisted body reads the same
    // static object, no per-closure copy exists.
    "const BASE: i32 = 100;\nconst STEPS: Array[i32] = [1, 2, 3];\nfn main() -> i32 {\n  let f = fn(x: i32) -> i32 { x + BASE + STEPS[2] };\n  let g = fn() -> i32 { take() };\n  f(0) + g()\n}\nfn take() -> i32 {\n  let h = fn() -> i32 { STEPS[0] };\n  h()\n}\n",
    104,
  );

  it("an aggregate const mention allocates nothing", async () => {
    const { value, liveObjects } = await runMain(
      "const T: Array[i32] = [7, 8, 9];\nfn read(xs: Array[i32]) -> i32 { xs[0] + xs[1] + xs[2] }\nfn main() -> i32 {\n  let mut s = 0;\n  let mut i = 0;\n  while i < 50 { s += read(T) + T[1]; i += 1; }\n  s\n}\n",
    );
    assert.equal(value, 50 * 32);
    assert.equal(liveObjects, 0);
  });

  it("an unused aggregate constant costs no segment", async () => {
    const without = compile("fn main() -> i32 { 0 }\n");
    const withUnused = compile("const UNUSED: Array[i32] = [1, 2, 3];\nfn main() -> i32 { 0 }\n");
    assert.equal(without.ok, true);
    assert.equal(withUnused.ok, true);
    // The mention-free build carries no const pool: the same bytes the
    // no-const program builds.
    assert.equal(withUnused.wasm!.length, without.wasm!.length);
  });

  it("a grow through an alias leaves the constant's own data untouched", async () => {
    const { value, liveObjects } = await runMain(
      "const T: Array[i32] = [1, 2];\nfn main() -> i32 {\n  let mut a = T;\n  a.push(3);\n  a.push(4);\n  let mut fresh: Array[i32] = Array.new();\n  fresh.push(50);\n  fresh.push(60);\n  T[0] * 1000 + T[1] * 100 + a[2] * 10 + (fresh[0] + fresh[1]) / 10\n}\n",
    );
    // T reads [1, 2] (1000 + 200), the alias grew its own tail (3 -> 30),
    // and a fresh same-shape allocation answers with its own buffer (110/10
    // = 11) — the grow recycled no static byte.
    assert.equal(value, 1241);
    assert.equal(liveObjects, 0);
  });

  it("an element write through an alias lands in the shared object", async () => {
    // The alias is an ordinary binding over the constant's static object:
    // the store reaches the one object, so the constant's own reads see it
    // too — the same law two heap bindings share. A value-shaped constant
    // (a fixed array) copies instead, and its writes stay in the alias.
    const { value, liveObjects } = await runMain(
      "const T: Array[i32] = [1, 2];\nfn main() -> i32 {\n  let mut a = T;\n  a[0] = 9;\n  T[0] * 10 + a[1]\n}\n",
    );
    assert.equal(value, 92);
    assert.equal(liveObjects, 0);
  });
});

describe("consts: the constant law's refusals, exactly worded", () => {
  it("a write through a constant refuses — the name is not a place", () => {
    expectDiag(
      "const T: Array[i32] = [1];\nfn main() -> i32 { T[0] = 5; 0 }\n",
      "receiver of an index write must be a mutable place: 'T' is a constant — constants are not addressable for writing — bind it first ('let mut a = T; a[i] = v;')",
      "E0216",
    );
    expectDiag(
      "struct P { x: i32 }\nconst O: P = P { x: 1 };\nfn main() -> i32 { O.x = 2; 0 }\n",
      "cannot assign to a field of 'O': 'O' is a constant — constants are not addressable for writing — bind it first ('let mut p = O; ...')",
      "E0216",
    );
    expectDiag(
      "const T: Array[i32] = [1];\nfn main() -> i32 { T = [2]; 0 }\n",
      "cannot assign to 'T': 'T' is a constant — constants are not addressable for writing; bind the value to a 'let mut' first",
      "E0207",
    );
  });

  it("a mutator through a constant refuses — the write would reach the shared object", () => {
    expectDiag(
      "const T: Array[i32] = [1];\nfn main() -> i32 { T.push(2); 0 }\n",
      "receiver of a mut call must be a mutable place: 'T' is a constant — constants are not addressable for writing, and 'push' writes through the caller's object — bind it first ('let mut c = T; c.push();')",
      "E0216",
    );
  });

  it("a constant initializer's division by zero names the compile-time trap", () => {
    expectDiag(
      "const Z: i32 = 0;\nconst X: i32 = 5 / Z;\nfn main() -> i32 { 0 }\n",
      "constant initializer's '/' divides by zero — the value must be computable at compile time, and there is no runtime to trap in (E0209)",
      "E0209",
    );
    expectDiag(
      "const Z: i64 = 0i64;\nconst X: i64 = 5i64 % Z;\nfn main() -> i32 { 0 }\n",
      "constant initializer's '%' divides by zero — the value must be computable at compile time, and there is no runtime to trap in (E0209)",
      "E0209",
    );
  });

  it("an aggregate alias and a comparison are not constant forms", () => {
    expectDiag(
      "const T: Array[i32] = [1];\nconst U: Array[i32] = T;\nfn main() -> i32 { 0 }\n",
      "constant initializer must be a literal of the declared type — a number, bool, char or string literal, an array, struct, enum or tuple literal (nested), or a constant expression over constants of scalar type (E0209); a computed value needs a zero-arg function or a local binding",
      "E0209",
    );
  });

  it("a constant expression's type mismatch names the annotation", () => {
    expectDiag(
      "const N: i32 = 5;\nconst M: f64 = N * 2;\nfn main() -> i32 { 0 }\n",
      "constant 'M': expected 'f64', found 'i32'",
      "E0207",
    );
  });
});

describe("consts: constant expressions match the runtime lowering bit for bit", () => {
  async function runBits(source: string): Promise<string> {
    const result = compile(source);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics.map((d) => d.message)));
    let stdout = "";
    const instance = await instantiateRho(result.wasm!.slice(), (chunk, fd) => {
      if (fd === 1) stdout += chunk;
    });
    (instance.exports["main"] as () => unknown)();
    return stdout.trim();
  }

  it("an unsuffixed integer literal adapted to a float folds as that float", async () => {
    const cases: Array<[string, string, string]> = [
      // [declared type, expression, expected bit string]
      ["f64", "7 / 2", "4615063718147915776"], // 3.5
      ["f64", "3 + 4", "4619567317775286272"], // 7.0
      ["f64", "3 * 1.0", "4613937818241073152"], // 3.0
      ["f64", "2.0 + 3", "4617315517961601024"], // 5.0
      ["f32", "7 / 2", "1080033280"], // 3.5f32
      ["f32", "3 * 1.0", "1077936128"], // 3.0f32
    ];
    for (const [ty, expr, bits] of cases) {
      const folded = await runBits(
        `const C: ${ty} = ${expr};\nfn main() -> i32 { println(C.toBits() as i64); 0 }\n`,
      );
      const runtime = await runBits(
        `fn main() -> i32 { let c: ${ty} = ${expr}; println(c.toBits() as i64); 0 }\n`,
      );
      assert.equal(folded, bits, `${ty} const ${expr}: folded bits`);
      assert.equal(folded, runtime, `${ty} const ${expr}: folded equals runtime`);
    }
  });

  it("a constant expression reads an adapted literal constant as a float", async () => {
    const folded = await runBits(
      "const A: f64 = 3;\nconst B: f64 = A * 2;\nfn main() -> i32 { println(B.toBits() as i64); 0 }\n",
    );
    const runtime = await runBits(
      "fn main() -> i32 { let a: f64 = 3; let b: f64 = a * 2; println(b.toBits() as i64); 0 }\n",
    );
    assert.equal(folded, "4618441417868443648");
    assert.equal(folded, runtime, "folded equals runtime");
  });

  it("f32 arithmetic rounds every operation, not once at emission", async () => {
    const cases: Array<[string, string]> = [
      ["1.1f32 + 2.2f32", "1079194420"],
      ["(0.1f32 + 0.2f32) * 3.0f32", "1063675495"],
      ["(16777216.0f32 + 1.0f32) + 1.0f32", "1266679808"],
    ];
    for (const [expr, bits] of cases) {
      const folded = await runBits(
        `const C: f32 = ${expr};\nfn main() -> i32 { println(C.toBits() as i64); 0 }\n`,
      );
      const runtime = await runBits(
        `fn main() -> i32 { let c: f32 = ${expr}; println(c.toBits() as i64); 0 }\n`,
      );
      assert.equal(folded, bits, `f32 const ${expr}: folded bits`);
      assert.equal(folded, runtime, `f32 const ${expr}: folded equals runtime`);
    }
  });
});

describe("consts: modules read aggregate constants", () => {
  const rootDir = join(import.meta.dirname, "../../../..");

  it("an imported module's pub aggregate const reads through the qualified name", async () => {
    const main =
      'import "tables";\n\nfn main() -> i32 {\n  let mut s = 0;\n  for v in tables.TABLE { s += v; }\n  let f = fn(x: i32) -> i32 { x + tables.BONUS };\n  if f(s) != 99 { return 1; }\n  0\n}\n';
    const lib =
      "pub const TABLE: Array[i32] = [11, 22, 33];\npub const BONUS: i32 = 33;\n";
    const pc = compileProject(main, {
      path: "main.rho",
      resolve: (p: string) => (p === "tables.rho" ? lib : null),
    });
    assert.equal(pc.result.ok, true, JSON.stringify(pc.result.diagnostics));
    const instance = await instantiateRho(pc.result.wasm!.slice(), () => {});
    assert.equal((instance.exports["main"] as () => number)(), 0);
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });
});
