/**
 * Format specs in string interpolation: `"${expr:spec}"`. Each knob is pinned
 * against the exact bytes std/fmt's Spec produces — the fixed path's
 * round-half-away law on the binary value (with the snap), the radix forms,
 * zero-fill after the sign, the plus law, the string's char-safe truncation
 * and its left default — plus the malformed-grammar and wrong-type refusals.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, formatResult, instantiateRho, parse } from "../src/index.js";

/** The run's `main` and the leak counter, typed. */
function mainOf(inst: WebAssembly.Instance): () => number {
  return inst.exports["main"] as () => number;
}

/** Compile, run `main`, and return the collected stdout. */
async function run(prog: string): Promise<{ out: string; ret: number }> {
  const r = compile(prog);
  assert.equal(r.ok, true, `compile failed: ${r.diagnostics.map((d) => d.message).join("; ")}`);
  assert.ok(r.wasm, "expected wasm output");
  let out = "";
  const inst = await instantiateRho(r.wasm.slice(), (t) => {
    out += t;
  });
  const ret = mainOf(inst)();
  return { out, ret: Number(ret) };
}

/** Run a program whose body is `fn main() -> i32 { ... }`. */
async function body(statements: string): Promise<string> {
  const { out } = await run(`fn main() -> i32 {\n  ${statements}\n  return 0;\n}\n`);
  return out;
}

/** Pin one interpolation's exact stdout line. `extra` declares the variables. */
async function pin(expr: string, want: string, extra = ""): Promise<void> {
  const out = await body(`${extra}\n  println("${expr}");`);
  assert.equal(out, want + "\n");
}

/** The one-line program the diagnostic pins compile. */
function diagOf(prog: string): { code: string; message: string } {
  const r = compile(prog);
  assert.ok(r.diagnostics.length > 0, "expected a diagnostic");
  return { code: String(r.diagnostics[0]!.code), message: String(r.diagnostics[0]!.message) };
}

describe("interpolation format specs: precision", () => {
  it("prints the fixed form of f64", async () => {
    await pin("${v:.2}", "3.14", "let v = 3.14159;");
  });

  it("rounds away from zero on the exact binary value (ties included)", async () => {
    // 0.125 · 100 is exactly 12.5, so the tie goes up; 2.675's double sits
    // below 2.675 · 100, so it rounds down — both toFixed's law.
    await pin("${a:.2}", "0.13", "let a = 0.125;");
    await pin("${b:.2}", "2.67", "let b = 2.675;");
  });

  it("carries into the integer digits", async () => {
    await pin("${n:.2}", "10.00", "let n = 9.999;");
  });

  it("truncates (not rounds) the fraction at 0 digits", async () => {
    await pin("${v:.0}", "123", "let v = 123.456;");
  });

  it("pads the fraction out with zeros", async () => {
    await pin("${s:.5}", "0.00100", "let s = 0.001;");
  });

  it("serves 27-digit precision through the bignum scratch (the knob's cap)", async () => {
    await pin("${f:.27}", "1.500000000000000000000000000", "let f = 1.5;");
  });

  it("keeps f32's own value", async () => {
    // 2.5 is exact in f32; its fixed form has nothing to round.
    await pin("${f:.1}", "2.5", "let f: f32 = 2.5;");
  });

  it("applies the snap: a negative rounding to zero loses its minus", async () => {
    await pin("${n:.2}", "0.00", "let n = -0.001;");
    await pin("${z:.2}", "0.00", "let z = -0.0;");
  });

  it("keeps the minus when the magnitude survives", async () => {
    await pin("${m:.2}", "-1.50", "let m = -1.5;");
  });

  it("prints nan and inf bare and pads them with spaces only", async () => {
    await pin("${nanv:8}", "     nan", "let nanv = 0.0 / 0.0;");
    await pin("${infv:8}", "     inf", "let infv = 1.0 / 0.0;");
    await pin("${ninfv:8}", "    -inf", "let ninfv = -1.0 / 0.0;");
  });
});

describe("interpolation format specs: radix", () => {
  it("prints x, X, o and b", async () => {
    await pin("${x:x} ${x:X} ${x:o} ${x:b}", "ff FF 377 11111111", "let x = 255;");
  });

  it("prints d as the explicit decimal form", async () => {
    await pin("${x:d}", "255", "let x = 255;");
  });

  it("prints zero as a single digit in every radix", async () => {
    await pin("${z:x}", "0", "let z = 0;");
  });

  it("signs the i64 form like the integer law (-255 hex is -ff)", async () => {
    await pin("${w:x}", "-ff", "let w: i64 = -255;");
    await pin("${w:X}", "-FF", "let w: i64 = -255;");
  });

  it("refuses a radix on floats, bool and char at compile time", () => {
    assert.equal(
      diagOf('fn main() -> i32 { let f = 1.5; let s = "${f:x}"; println(s); return 0; }').message,
      "radix spec 'x' applies to integers (i32, i64, byte, u32, u64, u16, i8 and i16) only, found 'f64'",
    );
    assert.equal(
      diagOf('fn main() -> i32 { let b = true; let s = "${b:x}"; println(s); return 0; }').message,
      "radix spec 'x' applies to integers (i32, i64, byte, u32, u64, u16, i8 and i16) only, found 'bool'",
    );
    assert.equal(
      diagOf("fn main() -> i32 { let c = 'a'; let s = \"${c:x}\"; println(s); return 0; }").message,
      "radix spec 'x' applies to integers (i32, i64, byte, u32, u64, u16, i8 and i16) only, found 'char'",
    );
  });
});

describe("interpolation format specs: width and flags", () => {
  it("right-aligns numbers by default and honors < for left", async () => {
    await pin("${i:8}", "      42", "let i = 42;");
    await pin("${i:<8}", "42      ", "let i = 42;");
  });

  it("zero-fills after the sign", async () => {
    await pin("${i:08}", "00000042", "let i = 42;");
    await pin("${i:08}", "-0000042", "let i = -42;");
  });

  it("applies the plus law: + exactly when the body prints no -", async () => {
    await pin("${i:+8}", "     +42", "let i = 42;");
    await pin("${i:+8}", "     -42", "let i = -42;");
    await pin("${v:+.2}", "+3.14", "let v = 3.14159;");
    // the snapped zero lost its '-', so the plus law puts one on
    await pin("${n:+.2}", "+0.00", "let n = -0.001;");
    await pin("${n:+6.2}", " +0.00", "let n = -0.001;");
  });

  it("zero-fills after the plus too", async () => {
    await pin("${i:+08}", "+0000042", "let i = 42;");
  });

  it("left-aligns strings and the plain forms by default; > pads left", async () => {
    await pin("${s:10}", "hi        ", 'let s = "hi";');
    await pin("${s:>10}", "        hi", 'let s = "hi";');
    await pin("${b:5}", "true ", "let b = true;");
    await pin("${c:3}", "a  ", "let c = 'a';");
  });

  it("refuses plus and zero on bool and char at compile time", () => {
    assert.equal(
      diagOf('fn main() -> i32 { let b = true; let s = "${b:+5}"; println(s); return 0; }').message,
      "format spec '+' does not apply to 'bool'; only a width and an alignment do",
    );
    assert.equal(
      diagOf('fn main() -> i32 { let b = true; let s = "${b:05}"; println(s); return 0; }').message,
      "format spec '0' does not apply to 'bool'; only a width and an alignment do",
    );
    assert.equal(
      diagOf("fn main() -> i32 { let c = 'a'; let s = \"${c:.2}\"; println(s); return 0; }").message,
      "format spec '.N' does not apply to 'char'; only a width and an alignment do",
    );
  });
});

describe("interpolation format specs: dynamic width and precision", () => {
  it("takes the precision from a run-time i32 (`${f:.${p}}`)", async () => {
    // A dynamic width or precision is never a no-op: its value is a
    // run-time fact, so the piece leaves every constant path.
    await pin("${f:.${p}}", "3.14", "let f = 3.14159; let p = 2;");
  });

  it("takes the width from a run-time i32 (`${v:${w}}`)", async () => {
    await pin("${v:${w}}", "    42", "let v = 42; let w = 6;");
  });

  it("refuses a dynamic precision whose value is not i32 (E0207 at the expression)", () => {
    const src = 'fn main() -> i32 { let f = 1.5; let p = 2.5; let s = "${f:.${p}}"; println(s); return 0; }';
    const hit = compile(src).diagnostics.find(
      (d) => d.message === "a dynamic format-spec precision must be i32, found 'f64'",
    );
    assert.ok(hit !== undefined, `expected the precision refusal in: ${JSON.stringify(compile(src).diagnostics)}`);
    assert.equal(hit.code, "E0207");
    const start = src.indexOf(".${p}") + 3; // the `p` the runtime formatter would read
    assert.equal(hit.start, start);
    assert.equal(hit.end, start + 1);
    const str = 'fn main() -> i32 { let f = 1.5; let p = "x"; let s = "${f:.${p}}"; println(s); return 0; }';
    assert.ok(
      compile(str).diagnostics.some(
        (d) => d.message === "a dynamic format-spec precision must be i32, found 'string'",
      ),
      "a string-valued precision refuses with the same voice",
    );
  });

  it("refuses an exponent spec whose operand is not a float (E0207 at the spec)", () => {
    const src = 'fn main() -> i32 { let x = 3; let s = "${x:e}"; println(s); return 0; }';
    const hit = compile(src).diagnostics.find(
      (d) => d.message === "exponent spec 'e' applies to f64 and f32 only, found 'i32'",
    );
    assert.ok(hit !== undefined, `expected the exponent refusal in: ${JSON.stringify(compile(src).diagnostics)}`);
    assert.equal(hit.code, "E0207");
    const start = src.indexOf(":e") + 1; // the spec text the grammar read
    assert.equal(hit.start, start);
    assert.equal(hit.end, start + 1);
    const str = 'fn main() -> i32 { let x = "a"; let s = "${x:E}"; println(s); return 0; }';
    assert.ok(
      compile(str).diagnostics.some(
        (d) => d.message === "exponent spec 'E' applies to f64 and f32 only, found 'string'",
      ),
      "the exponent spec refuses a string operand with the same voice",
    );
  });

  it("refuses the ',' grouping on a non-number piece (E0207 at the spec)", () => {
    const src = 'fn main() -> i32 { let s0 = "a"; let s = "${s0:,}"; println(s); return 0; }';
    const hit = compile(src).diagnostics.find(
      (d) => d.message === "the ',' grouping applies to numbers only, found 'string'",
    );
    assert.ok(hit !== undefined, `expected the grouping refusal in: ${JSON.stringify(compile(src).diagnostics)}`);
    assert.equal(hit.code, "E0207");
    const start = src.indexOf(":,") + 1;
    assert.equal(hit.start, start);
    assert.equal(hit.end, start + 1);
    const bool = 'fn main() -> i32 { let b = true; let s = "${b:,}"; println(s); return 0; }';
    assert.ok(
      compile(bool).diagnostics.some(
        (d) => d.message === "the ',' grouping applies to numbers only, found 'bool'",
      ),
      "the grouping refuses bool with the same voice",
    );
  });
});

describe("interpolation format specs: strings", () => {
  it("truncates on a character boundary", async () => {
    await pin("${s:.1}", "h", 'let s = "héllo";');
    await pin("${s:.2}", "hé", 'let s = "héllo";');
    await pin("${s:.3}", "hél", 'let s = "héllo";');
  });

  it("counts characters, not bytes, for the width", async () => {
    await pin("${e:3}", "é  ", 'let e = "é";');
    await pin("${u:8}", "héllo   ", 'let u = "héllo";');
  });

  it("leaves a string shorter than the width alone", async () => {
    await pin("${s:.4}", "hi", 'let s = "hi";');
    await pin("${s:10.3}", "hi        ", 'let s = "hi";');
  });
});

describe("interpolation format specs: combined forms", () => {
  it("reads the knobs left to right like Rust's order", async () => {
    await pin("${v:+8.2}", "   +3.14", "let v = 3.14159;");
    await pin("${v:08.2}", "00003.14", "let v = 3.14159;");
    await pin("${v:<8.2}", "3.14    ", "let v = 3.14159;");
    await pin("${n:08.2}", "00000.00", "let n = -0.001;");
    await pin("${x:+8x}", "     +ff", "let x = 255;");
    await pin("${i:<+8}", "+42     ", "let i = 42;");
  });

  it("keeps several spec'd pieces and plain text in one string", async () => {
    const out = await body(
      'let v = 3.14159; let x = 255; println("[${x:X}] v=${v:.1} done");',
    );
    assert.equal(out, "[FF] v=3.1 done\n");
  });
});

describe("interpolation format specs: what is not a spec", () => {
  it("keeps a colon in plain string text", async () => {
    await pin("a:b:c", "a:b:c");
  });

  it("keeps a qualified path call inside an interpolation", () => {
    // The spec scan must not take the first colon of `a.b` for a spec; the
    // single-file pipeline cannot resolve a path, so this pins the syntax:
    // no E0100 from the body, the name is left to the checker.
    const parsed = parse('fn main() -> i32 { let s = "${a.b(1)}"; return 0; }');
    const syntax = parsed.diagnostics.filter((d) => d.code === "E0100");
    assert.deepEqual(syntax, []);
  });

  it("keeps a typed closure literal's parameter colon inside an interpolation", async () => {
    // The parameter colon sits inside the closure's own parentheses, so it
    // never reads as a spec: the immediate call still embeds its result.
    await pin("v=${fn(x: i32) -> i32 { x * 2 }(21)}", "v=42");
  });

  it("keeps a struct literal's field colons inside an interpolation", async () => {
    const prog = [
      "struct P {",
      "  x: i32",
      "}",
      "fn main() -> i32 {",
      '  let s = "v=${ P { x: 9 }.x }";',
      '  if s != "v=9" {',
      "    return 1;",
      "  }",
      "  return 0;",
      "}",
      "",
    ].join("\n");
    const { ret } = await run(prog);
    assert.equal(ret, 0);
  });
});

describe("interpolation format specs: refusals", () => {
  it("rejects an empty spec", () => {
    assert.equal(
      diagOf('fn main() -> i32 { let s = "${1:}"; println(s); return 0; }').message,
      "empty format spec after ':'",
    );
  });

  it("rejects an unknown spec letter", () => {
    const d = diagOf('fn main() -> i32 { let s = "${1:z}"; println(s); return 0; }');
    assert.equal(d.code, "E0100");
    assert.equal(d.message, "unknown format spec character 'z'");
  });

  it("rejects a dot with no digits", () => {
    assert.equal(
      diagOf('fn main() -> i32 { let s = "${1:.}"; println(s); return 0; }').message,
      "expected digits or '${' after '.' in format spec",
    );
  });

  it("rejects a misplaced flag and names the order", () => {
    assert.equal(
      diagOf('fn main() -> i32 { let s = "${1:3<}"; println(s); return 0; }').message,
      "misplaced '<' in format spec; the order is <, >, ^, +, 0, ',', '#', width, .prec, type",
    );
  });

  it("a fixed array prints through its Show printer, the piece riding the composite law", () => {
    // The fixed-array printer: the array renders through its own Show
    // default, and the spec's scalar knobs stay
    // their own law — a composite piece takes only the refusals the type
    // words name, so a precision passes and prints unchanged.
    const r = compile('fn main() -> i32 { let a: [i32; 3] = [1, 2, 3]; let s = "${a}"; println(s); return 0; }');
    assert.equal(r.ok, true, JSON.stringify(r.diagnostics));
  });

  it("refuses a type with neither a builtin form nor Show, naming the trait", () => {
    const d = diagOf(
      'fn main() -> i32 { let f = fn(x: i32) -> i32 { x }; let s = "${f}"; println(s); return 0; }',
    );
    assert.equal(d.code, "E0207");
    // A function value is not Show-able and never will be: the refusal keeps
    // the plain voice (Show is not a thing for it).
    assert.equal(
      d.message,
      "cannot put a value of type '(i32) -> i32' in a string; only numbers, bool, char and string can be embedded",
    );
  });

  it("refuses a width digit run past 1024 at the digits, naming the bound", () => {
    // The audit's two proved wrong-outputs: 2^31+5 narrowed to a negative i32
    // (no pad at all) and 10^14 narrowed mod 2^32 (~1.5 MB of padding) — both
    // now refused where they are spelled, so interpolation stays infallible.
    const wrapped = diagOf('fn main() -> i32 { let s = "${1:2147483653}"; println(s); return 0; }');
    assert.equal(wrapped.code, "E0100");
    assert.equal(
      wrapped.message,
      "format-spec width '2147483653' is out of range; the width knob pads to at most 1024 characters",
    );
    const absurd = diagOf('fn main() -> i32 { let s = "${1:99999999999999}"; println(s); return 0; }');
    assert.equal(absurd.code, "E0100");
    assert.equal(
      absurd.message,
      "format-spec width '99999999999999' is out of range; the width knob pads to at most 1024 characters",
    );
    const onePast = diagOf('fn main() -> i32 { let s = "${1:1025}"; println(s); return 0; }');
    assert.equal(
      onePast.message,
      "format-spec width '1025' is out of range; the width knob pads to at most 1024 characters",
    );
  });

  it("refuses a precision digit run past 27 at the digits, naming the bound", () => {
    // The audit's proved silent clamp: .99999999999 printed 27 digits with no
    // refusal — now the spec text must say what it spells.
    const absurd = diagOf('fn main() -> i32 { let s = "${1.5:.99999999999}"; println(s); return 0; }');
    assert.equal(absurd.code, "E0100");
    assert.equal(
      absurd.message,
      "format-spec precision '99999999999' is out of range; the precision knob takes at most 27 fraction digits (std/fmt's fixed-form domain)",
    );
    const onePast = diagOf('fn main() -> i32 { let f = 1.5; let s = "${f:.28}"; println(s); return 0; }');
    assert.equal(
      onePast.message,
      "format-spec precision '28' is out of range; the precision knob takes at most 27 fraction digits (std/fmt's fixed-form domain)",
    );
  });

  it("accepts the knobs at their caps: width 1024 and precision 27 compile", async () => {
    const { ret } = await run(
      'fn main() -> i32 {\n  let s = "${1:1024}";\n  if s.len() != 1024 { return 1; }\n  let f = 1.5;\n  let t = "${f:.27}";\n  if t.len() != 29 { return 2; }\n  return 0;\n}\n',
    );
    assert.equal(ret, 0);
  });
});

describe("interpolation format specs: formatter and parser round trip", () => {
  it("formats a spec'd interpolation and stays idempotent", () => {
    const source = [
      "fn main() -> i32 {",
      "  let v = 3.14159;",
      '  let s = "v=${v:+8.2} h=${v:.2}";',
      "  println(s);",
      "  return 0;",
      "}",
      "",
    ].join("\n");
    const once = formatResult(source);
    assert.deepEqual(once.diagnostics, []);
    const twice = formatResult(once.text);
    assert.deepEqual(twice.diagnostics, []);
    assert.equal(twice.text, once.text);
  });

  it("parses the spec into the AST knobs", () => {
    const parsed = parse('fn main() -> i32 { let s = "${x:+08.2}"; println(s); return 0; }');
    assert.deepEqual(parsed.diagnostics, []);
    let spec: unknown;
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) return node.forEach(walk);
      if (node === null || typeof node !== "object") return;
      const rec = node as Record<string, unknown>;
      if (rec.kind === "expr" && rec.spec !== undefined) spec = rec.spec;
      for (const value of Object.values(rec)) walk(value);
    };
    walk(parsed.module);
    assert.ok(spec && typeof spec === "object", "expected one spec'd piece");
    const knobs = spec as Record<string, unknown>;
    assert.equal(knobs.align, undefined);
    assert.equal(knobs.zero, true);
    assert.equal(knobs.plus, true);
    assert.equal(knobs.group, false);
    assert.equal(knobs.prefix, false);
    assert.equal(knobs.width, 8);
    assert.equal(knobs.widthExpr, undefined);
    assert.equal(knobs.hasPrec, true);
    assert.equal(knobs.prec, 2);
    assert.equal(knobs.precExpr, undefined);
    assert.equal(knobs.type, undefined);
  });
});

describe("interpolation format specs: ownership", () => {
  it("spec'd interpolations in compares and concats end leak-free", async () => {
    const prog = [
      "fn main() -> i32 {",
      "  let v = 3.14159;",
      '  if "${v:8.2}" != "    3.14" {',
      "    return 1;",
      "  }",
      '  let line = "[${v:.2}]";',
      '  if line != "[3.14]" {',
      "    return 2;",
      "  }",
      '  println("ok ${v:.1}");',
      "  return 0;",
      "}",
      "",
    ].join("\n");
    const r = compile(prog);
    assert.equal(r.ok, true, `compile failed: ${r.diagnostics.map((d) => d.message).join("; ")}`);
    assert.ok(r.wasm, "expected wasm output");
    let out = "";
    const inst = await instantiateRho(r.wasm.slice(), (t) => {
      out += t;
    });
    assert.equal(Number(mainOf(inst)()), 0);
    assert.equal(out, "ok 3.1\n");
    const live = inst.exports["__rho_live_objects"] as () => number;
    assert.equal(live(), 0);
  });
});
