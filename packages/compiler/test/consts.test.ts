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
//   E0217 family, the same compile-time-value notion the fixed-array index
//   law evaluates;
// - every use site inlines the initializer, exactly like the literal it
//   names: no export, no ABI row, no `--dts` declaration;
// - module constants mangle to `module::NAME` and resolve through the
//   ordinary import law (`lib::SCALE` needs the import; nothing re-exports).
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

  it("a computed initializer is E0217, naming the inlining law", () => {
    expectDiag(
      "fn one() -> i32 { 1 }\nconst X: i32 = one();\nfn main() -> i32 { 0 }\n",
      "constant initializer must be a literal — a number, bool, char or string literal, or a number with a leading '-' (E0217); a constant is inlined at every use site, so a computed value needs a zero-arg function or a local binding",
      "E0217",
    );
    expectDiag(
      "const X: i32 = 1 + 2;\nfn main() -> i32 { 0 }\n",
      "constant initializer must be a literal — a number, bool, char or string literal, or a number with a leading '-' (E0217); a constant is inlined at every use site, so a computed value needs a zero-arg function or a local binding",
      "E0217",
    );
    expectDiag(
      "const X: i32 = ();\nfn main() -> i32 { 0 }\n",
      "constant initializer must be a literal — a number, bool, char or string literal, or a number with a leading '-' (E0217); a constant is inlined at every use site, so a computed value needs a zero-arg function or a local binding",
      "E0217",
    );
  });

  it("the initializer must honor the annotation", () => {
    expectDiag(
      "const X: i32 = 1.5;\nfn main() -> i32 { 0 }\n",
      "constant 'X': expected 'i32', found 'f64'",
      "E0200",
    );
  });

  it("a constant collides with a function of the same name", () => {
    expectDiag(
      "const X: i32 = 1;\nfn X() -> i32 { 0 }\nfn main() -> i32 { 0 }\n",
      "constant 'X' collides with a function of the same name — a name cannot be both a constant and a function, since every use site must resolve to one value",
      "E0217",
    );
  });

  it("a duplicate constant is refused", () => {
    expectDiag(
      "const X: i32 = 1;\nconst X: i64 = 2;\nfn main() -> i32 { 0 }\n",
      "constant 'X' is already defined",
      "E0217",
    );
  });

  it("the rho_ prefix is reserved", () => {
    expectDiag(
      "const rho_x: i32 = 1;\nfn main() -> i32 { 0 }\n",
      "constant name 'rho_x' is reserved",
      "E0217",
    );
  });

  it("a constant is not callable, with the constant-not-function voice", () => {
    expectDiag(
      "const X: i32 = 1;\nfn main() -> i32 { X() }\n",
      "'X' is a constant, not a function — a constant is an inlined value and cannot be called",
      "E0205",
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
    const main = 'import "lib.rho";\n\nfn main() -> i32 {\n  lib::scale(lib::SCALE)\n}\n';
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
    // lib::SCALE stays undefined in main, the same law fn names follow.
    const main = 'import "mid.rho";\n\nfn main() -> i32 {\n  lib::SCALE\n}\n';
    const mid = 'import "lib.rho";\n\npub fn mid(v: i32) -> i32 {\n  v * lib::SCALE\n}\n';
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
    const dts = generateDeclarations(result.wasm!);
    assert.ok(dts !== undefined);
    assert.ok(!dts.text.includes("SCALE"), "a constant is inlined, never an export");
    assert.equal(dts.exports, 0, "main is plumbing; only the const existed and it is not declared");
  });

  it("the std corpus still compiles against the new surfaces (read-only)", () => {
    // Reserve-check: the corpus's zero-arg-fn constants keep working beside
    // the new surface (this lane does NOT migrate std).
    const math = readFileSync(join(rootDir, "std/math.rho"), "utf8");
    const parsed = parse(math);
    assert.equal(parsed.diagnostics.length, 0, "std/math.rho parses");
    assert.ok(math.includes("pub fn pi() -> f64 {"), "math::pi() keeps its fn shape");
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
