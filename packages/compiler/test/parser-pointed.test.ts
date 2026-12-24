import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Diagnostic } from "../src/span.js";
import { parse } from "../src/index.js";

/** The offset of `needle` inside `haystack` (the spans are source offsets). */
function srcIndexOf(haystack: string, needle: string): number {
  const at = haystack.indexOf(needle);
  assert.ok(at >= 0, `${needle} must be in the fixture`);
  return at;
}

/**
 * The one diagnostic of `src` whose message is exactly `message`: a parse
 * error (E0100) whose span must cover exactly `needle`'s occurrence — the
 * pointedness law for parse diagnostics. A diagnostic that names a token
 * must point at that token.
 */
function expectPointed(src: string, message: string, needle: string): void {
  const { diagnostics } = parse(src);
  const hit = diagnostics.find((d) => d.message === message);
  assert.ok(hit !== undefined, `expected '${message}' in: ${JSON.stringify(diagnostics.map((d) => d.message))}`);
  assert.equal(hit.code, "E0100", message);
  assert.equal(hit.severity, "error", message);
  const at = srcIndexOf(src, needle);
  assert.deepEqual([hit.start, hit.end], [at, at + needle.length], message);
}

/** The parts of the first `let`'s interpolated string, from a clean parse. */
function interpParts(src: string): {
  kind: string;
  expr?: { span: { start: number; end: number } };
  spec?: { text: string; span: { start: number; end: number } } | undefined;
}[] {
  const { module, diagnostics } = parse(src);
  assert.deepEqual(diagnostics, [], JSON.stringify(diagnostics));
  const fn = module.items[0] as unknown as { body: { stmts: { init?: unknown }[] } };
  const init = fn.body.stmts[0]!.init as unknown as {
    parts: {
      kind: string;
      expr?: { span: { start: number; end: number } };
      spec?: { text: string; span: { start: number; end: number } };
    }[];
  };
  return init.parts;
}

describe("parser: parse errors point at the offending text", () => {
  it("an expression position that finds a semicolon points at that semicolon", () => {
    expectPointed("fn main() -> i32 { let x = ; }", "expected expression, found ';'", ";");
  });

  it("a non-item at the top level points at the item start", () => {
    expectPointed(
      "let x = 5;",
      "expected top-level item ('fn', 'struct', 'enum', 'trait', 'impl', 'import', 'use', 'const', or 'extern'), found 'let'",
      "let",
    );
  });

  it("a statement run without its semicolon points at the follower", () => {
    expectPointed("fn main() { 1 2 }", "expected ';' or '}' after expression, found '2'", "2");
  });

  it("a missing type points at the token that stood in for it", () => {
    expectPointed("fn main() { let x: = 1; }", "expected type, found '='", "=");
  });

  it("a match arm without a pattern points at the arrow", () => {
    expectPointed("fn main() { let e = 1; match e { => 1, } }", "expected pattern, found '=>'", "=>");
  });

  it("an import with an identifier path points at the identifier", () => {
    expectPointed(
      "import vector;",
      'expected a module path string after \'import\' (for example import "vector"), found \'vector\'',
      "vector",
    );
  });

  it("a reserved word in a binding position points at the word itself", () => {
    expectPointed(
      "fn main() { let derive = 1; }",
      "'derive' is a reserved word — reserved for a future '#[derive]' pin",
      "derive",
    );
  });

  it("a missing semicolon between lets points at the next statement's start", () => {
    const src = "fn main() -> i32 { let a = 1 let b = 2; return a + b; }";
    const { diagnostics } = parse(src);
    const hit = diagnostics.find((d) => d.message === "expected ';' after let statement, found 'let'");
    assert.ok(hit !== undefined, JSON.stringify(diagnostics.map((d) => d.message)));
    assert.equal(hit.code, "E0100");
    // The second `let` is the follower the semicolon is missing before.
    const at = srcIndexOf(src, "let b");
    assert.deepEqual([hit.start, hit.end], [at, at + 3]);
  });

  it("a float's trailing dot is a field access, so the semicolon after it is named", () => {
    expectPointed("fn main() -> i32 { let x = 5.; }", "expected field name, found ';'", ";");
  });

  it("an expectation that runs into end of file is a zero-width point at the end", () => {
    const src = "fn main() -> i32 { let x = 1;";
    const { diagnostics } = parse(src);
    const hit = diagnostics.find((d) => d.message === "expected '}', found end of file");
    assert.ok(hit !== undefined, JSON.stringify(diagnostics.map((d) => d.message)));
    assert.equal(hit.code, "E0100");
    assert.deepEqual([hit.start, hit.end], [src.length, src.length]);
  });
});

describe("parser: diagnostics after a lexer truncation are marked downstream", () => {
  it("an unterminated string is the root; every parse error behind it is downstream", () => {
    const { diagnostics } = parse('fn f() { let s = "abc\nlet x = 1; }');
    const root = diagnostics.find((d) => d.code === "E0006");
    assert.ok(root !== undefined, JSON.stringify(diagnostics));
    assert.equal(root.downstream, undefined, "the truncation itself is a root, never downstream");
    const parseErrors = diagnostics.filter((d) => d.code === "E0100");
    assert.ok(parseErrors.length >= 1, JSON.stringify(diagnostics));
    for (const d of parseErrors) {
      assert.equal(d.downstream, true, `${d.message} must read as caused by the truncation`);
    }
  });

  it("an unterminated block comment is the root too", () => {
    const { diagnostics } = parse("fn f() { let x = 1; /* open ");
    const root = diagnostics.find((d) => d.code === "E0001");
    assert.ok(root !== undefined, JSON.stringify(diagnostics));
    assert.equal(root.downstream, undefined);
    const parseErrors = diagnostics.filter((d) => d.code === "E0100");
    assert.ok(parseErrors.length >= 1, JSON.stringify(diagnostics));
    for (const d of parseErrors) {
      assert.equal(d.downstream, true);
    }
  });
});

describe("parser: interpolation errors point inside the string", () => {
  it("a stray token in an interpolation is named at its own offset in the file", () => {
    const src = 'fn main() -> i32 { let s = "a${;}b"; return 0; }';
    const { diagnostics } = parse(src);
    // The body's own expectation and the stray-token refusal both point at
    // the semicolon inside the string, in whole-file coordinates.
    for (const message of ["expected expression, found ';'", "unexpected ';' in string interpolation"]) {
      const hit = diagnostics.find((d) => d.message === message);
      assert.ok(hit !== undefined, `${message}: ${JSON.stringify(diagnostics)}`);
      assert.equal(hit.code, "E0100");
      const at = srcIndexOf(src, ";");
      assert.deepEqual([hit.start, hit.end], [at, at + 1], message);
    }
  });

  it("an empty interpolation is a zero-width point at its closing brace", () => {
    const src = 'fn main() { let s = "${}"; }';
    const { diagnostics } = parse(src);
    const hit = diagnostics.find((d) => d.message === "expected an expression in string interpolation");
    assert.ok(hit !== undefined, JSON.stringify(diagnostics));
    assert.equal(hit.code, "E0100");
    const bodyAt = srcIndexOf(src, "${}");
    assert.deepEqual([hit.start, hit.end], [bodyAt + 2, bodyAt + 2]);
  });

  it("a '#' in an interpolation gets the pointed attribute refusal inside the string", () => {
    const src = 'fn main() -> i32 { let s = "a${#}b"; return 0; }';
    const { diagnostics } = parse(src);
    const hit = diagnostics.find((d) => d.message.startsWith("a '#' inside a string interpolation"));
    assert.ok(hit !== undefined, JSON.stringify(diagnostics));
    assert.equal(hit.code, "E0100");
    const at = srcIndexOf(src, "#");
    assert.deepEqual([hit.start, hit.end], [at, at + 1]);
  });
});

describe("parser: format-spec refusals point at their character", () => {
  /** Assert one E0100 over exactly `needle` in the interpolated string. */
  function expectSpecPointed(specFixture: string, message: string, needle: string): void {
    const src = `fn main() -> i32 { let s = "\${1:${specFixture}}"; return 0; }`;
    const { diagnostics } = parse(src);
    const hit = diagnostics.find((d) => d.message === message);
    assert.ok(hit !== undefined, `${message}: ${JSON.stringify(diagnostics)}`);
    assert.equal(hit.code, "E0100");
    const at = srcIndexOf(src, needle);
    assert.deepEqual([hit.start, hit.end], [at, at + needle.length], message);
  }

  it("an unknown spec letter is pointed at inside the string", () => {
    expectSpecPointed("z", "unknown format spec character 'z'", "z");
  });

  it("an empty spec is pointed at its colon", () => {
    const src = 'fn main() -> i32 { let s = "${1:}"; return 0; }';
    const { diagnostics } = parse(src);
    const hit = diagnostics.find((d) => d.message === "empty format spec after ':'");
    assert.ok(hit !== undefined, JSON.stringify(diagnostics));
    assert.equal(hit.code, "E0100");
    const at = srcIndexOf(src, ":}");
    assert.deepEqual([hit.start, hit.end], [at, at + 1]);
  });

  it("a width past the bound is pointed at its digits", () => {
    expectSpecPointed(
      "2147483653",
      "format-spec width '2147483653' is out of range; the width knob pads to at most 1024 characters",
      "2147483653",
    );
  });

  it("a misplaced flag is pointed at the flag", () => {
    expectSpecPointed(
      "3<",
      "misplaced '<' in format spec; the order is <, >, ^, +, 0, ',', '#', width, .prec, type",
      "<",
    );
  });

  it("a dynamic width with an empty body is pointed at its '${}'", () => {
    expectSpecPointed("${}", "expected an expression inside '${}' in format spec", "${}");
  });

  it("a dot with no digits is pointed at the dot", () => {
    expectSpecPointed(".", "expected digits or '${' after '.' in format spec", ".");
  });
});

describe("parser: the spec colon is the first top-level one", () => {
  it("a call's parameter colon never starts a spec; the first free one does", () => {
    const parts = interpParts('fn main() -> i32 { let s = "${a.b(1):08}"; return 0; }');
    assert.deepEqual(parts.map((p) => p.kind), ["expr"]);
    const part = parts[0]!;
    assert.ok(part.spec !== undefined, "the colon after the call is a spec");
    assert.equal(part.spec.text, "08");
    const src = 'fn main() -> i32 { let s = "${a.b(1):08}"; return 0; }';
    // The embedded expression's span covers exactly `a.b(1)`, file coordinates.
    const at = srcIndexOf(src, "a.b(1)");
    assert.deepEqual([part.expr!.span.start, part.expr!.span.end], [at, at + 6]);
    const specAt = srcIndexOf(src, ":08") + 1;
    assert.deepEqual([part.spec.span.start, part.spec.span.end], [specAt, specAt + 2]);
  });

  it("a struct literal's field colon sits inside its braces, so no spec starts", () => {
    const parts = interpParts('fn main() -> i32 { let s = "${P { x: 9 }.x }"; return 0; }');
    assert.deepEqual(parts.map((p) => p.kind), ["expr"]);
    assert.equal(parts[0]!.spec, undefined);
  });
});
