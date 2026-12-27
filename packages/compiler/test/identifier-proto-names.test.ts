import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, tokenize } from "../src/index.js";
import { KEYWORDS } from "../src/lexer.js";

/**
 * The prototype-chain law of name classification: any lookup whose key is
 * user source text — the lexer's keyword table above all — must answer only
 * the table's literal own keys, never an inherited Object.prototype member.
 * The keyword table once sat on a plain object, so `KEYWORDS["toString"]`
 * answered `Object.prototype.toString` and every Object.prototype member
 * name (`toString`, `valueOf`, `constructor`, `hasOwnProperty`, `__proto__`,
 * ...) mis-lexed as a garbage token kind: `fn toString()` failed with
 * "expected function name". The table now sits on a null prototype, so the
 * whole class is dead by construction — not just the five names, every
 * inherited member. These tests sweep the entire Object.prototype key space,
 * pin that real keywords still classify, and run programs that declare and
 * call the names as functions, locals, struct fields and trait methods.
 */

const IMPORTS: WebAssembly.Imports = {
  wasi_snapshot_preview1: { proc_exit: () => undefined },
  rho: { oom: () => { throw new Error("out of memory"); } },
};

async function runMain(source: string): Promise<{ value: number | bigint; liveObjects: number }> {
  const result = compile(source);
  assert.equal(
    result.ok,
    true,
    `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`,
  );
  assert.ok(result.wasm, "expected wasm output");
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  const { instance } = await WebAssembly.instantiate(result.wasm.slice(), IMPORTS);
  const main = instance.exports["main"] as () => number | bigint;
  const live = instance.exports["__rho_live_objects"] as () => number;
  const value = main();
  const liveObjects = live();
  return { value, liveObjects };
}

/** Every Object.prototype member name that is shaped like a rho identifier. */
const PROTO_NAMES = Object.getOwnPropertyNames(Object.prototype).filter((name) =>
  /^[A-Za-z_][A-Za-z0-9_]*$/.test(name),
);

describe("identifier classification: the Object.prototype class", () => {
  it("lexes every Object.prototype member name as an identifier", () => {
    // The canonical five are pinned by name; the rest of the sweep rides
    // whatever the engine exposes (every name is identifier-shaped).
    assert.ok(
      ["toString", "valueOf", "constructor", "hasOwnProperty", "__proto__"].every((n) =>
        PROTO_NAMES.includes(n),
      ),
      `the sweep covers the canonical five: ${PROTO_NAMES.join(", ")}`,
    );
    for (const name of PROTO_NAMES) {
      const { tokens, diagnostics } = tokenize(`fn ${name}() -> i32 { 0 }`);
      assert.deepEqual(diagnostics, [], `${name}: lexes clean`);
      const tk = tokens.find((t) => t.text === name);
      assert.equal(tk?.kind, "Ident", `${name}: an identifier, never a keyword kind or an inherited value`);
    }
  });

  it("the keyword table answers only its literal own keys", () => {
    for (const name of PROTO_NAMES) {
      assert.equal(Object.hasOwn(KEYWORDS, name), false, `${name}: not an own key of the table`);
      assert.equal(KEYWORDS[name], undefined, `${name}: the table never answers an inherited member`);
    }
    // And the positive side: every keyword the table declares is an own
    // key, and lexes to exactly the kind the table records for it.
    for (const [text, kind] of Object.entries(KEYWORDS)) {
      const { tokens } = tokenize(text);
      assert.equal(tokens[0]?.kind, kind, `${text}: classifies as its own kind`);
    }
  });

  it("declares and calls all five names as top-level functions", async () => {
    const { value, liveObjects } = await runMain(`fn toString() -> i32 { 10 }
fn valueOf() -> i32 { 20 }
fn constructor() -> i32 { 30 }
fn hasOwnProperty() -> i32 { 40 }
fn __proto__() -> i32 { 50 }

fn main() -> i32 {
  let mut sum = toString();
  sum += valueOf();
  sum += constructor();
  sum += hasOwnProperty();
  sum += __proto__();
  sum
}
`);
    assert.equal(value, 150);
    assert.equal(liveObjects, 0);
  });

  it("uses the names as locals, struct fields and trait methods, and runs", async () => {
    const { value, liveObjects } = await runMain(`struct ProtoBox {
  toString: i32,
  valueOf: i32,
  constructor: i32,
  hasOwnProperty: i32,
  protoField: i32,
}

trait ProtoShape {
  fn toString(self) -> i32;
  fn valueOf(self) -> i32;
}

impl ProtoShape for ProtoBox {
  fn toString(self) -> i32 { self.toString + self.valueOf }
  fn valueOf(self) -> i32 { self.constructor + self.hasOwnProperty + self.protoField }
}

fn main() -> i32 {
  let mut toString = 1;
  let mut valueOf = 2;
  toString += 1;
  valueOf += 2;
  let constructor = 3;
  let hasOwnProperty = 4;
  let __proto__ = 5;
  let b = ProtoBox { toString: 10, valueOf: 20, constructor: 30, hasOwnProperty: 40, protoField: 50 };
  toString + valueOf + constructor + hasOwnProperty + __proto__ + b.toString() + b.valueOf() + b.constructor + b.toString
}
`);
    assert.equal(value, 1 + 1 + 2 + 2 + 3 + 4 + 5 + (10 + 20) + (30 + 40 + 50) + 30 + 10);
    assert.equal(liveObjects, 0);
  });

  it("real keywords still classify as keywords and misuse keeps E0100", () => {
    // A keyword in an identifier position still refuses with the parser's
    // syntax code — the class fix changed nothing about real keywords.
    for (const src of ["fn main() { let fn = 1; }", "fn fn() {}", "fn main() { let match = 2; }", "fn if() {}"]) {
      const result = compile(src);
      assert.equal(result.ok, false, `${src}: keyword misuse still fails`);
      assert.ok(
        result.diagnostics.length > 0 && result.diagnostics.every((d) => d.code === "E0100"),
        `${src}: every diagnostic stays E0100, got ${JSON.stringify(result.diagnostics.map((d) => d.code))}`,
      );
    }
  });

  it("the generic-use path keeps its registry codes: unknown type E0207, builtin arity E0226", () => {
    // A generic-shaped use of a proto name is an unknown type — never a
    // garbled arity message interpolating an inherited function.
    const unknown = compile("fn main() { let x: toString[i32] = 0; }");
    assert.equal(unknown.ok, false);
    assert.ok(
      unknown.diagnostics.some((d) => d.code === "E0207" && d.message.includes("unknown type 'toString'")),
      JSON.stringify(unknown.diagnostics),
    );
    assert.ok(
      unknown.diagnostics.every((d) => !d.message.includes("native code")),
      JSON.stringify(unknown.diagnostics),
    );
    // The real builtin's arity diagnostic is untouched.
    const arity = compile("fn main() { let x: Option[i32, i32] = 0; }");
    assert.equal(arity.ok, false);
    assert.ok(arity.diagnostics.some((d) => d.code === "E0226"), JSON.stringify(arity.diagnostics));
  });
});
