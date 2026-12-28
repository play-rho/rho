/**
 * The builtin method doc-contract pins, editor side: every method the
 * compiler's builtin tables spell — the own-text entries and the ones that
 * link a bare builtin (`charAt` -> `str_char_at`, `getOr` -> `map_get_or`)
 * — must render its documentation contract through the real server, in
 * hover and in signature help. A method whose hover shows the bare
 * signature fails here; so does a receiver whose surface the renderer
 * cannot name (the slice view and the fixed array once hovered null).
 *
 * One document per method: the payload-carrying Option/Result methods
 * consume their receiver, so a batched program would trip the move law and
 * poison the later hovers. The call fixtures mirror the compiler-side
 * surface pins (packages/compiler/test/builtins-doc.test.ts), which own the
 * law that every spelled call compiles at its spelled arity; this file owns
 * what the editor shows for it.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { LspServer, type Hover, type LspPosition } from "../src/handlers.js";
import {
  ARRAY_METHODS,
  BYTES_METHODS,
  F32_METHODS,
  F64_METHODS,
  FIXARRAY_METHODS,
  I32_METHODS,
  I64_METHODS,
  MAP_METHODS,
  OPTION_METHODS,
  RESULT_METHODS,
  SET_METHODS,
  SLICE_METHODS,
  STRING_METHODS,
  resolveMethodDocumentation,
  type BuiltinMethodSpec,
} from "@play-rho/compiler/builtins-doc";

interface Harness {
  open(uri: string, text: string): void;
  hover(uri: string, position: LspPosition): Hover | null;
  signatureHelp(uri: string, position: LspPosition): {
    signatures: Array<{ label: string; documentation?: string | { kind: string; value: string } }>;
  } | null;
}

function createHarness(): Harness {
  const server = new LspServer({ sendNotification: () => {} });
  let nextId = 1;
  const call = (method: string, params?: unknown): any =>
    server.handleMessage(
      params !== undefined
        ? { jsonrpc: "2.0", id: nextId++, method, params }
        : { jsonrpc: "2.0", id: nextId++, method },
    )?.result;
  call("initialize", { capabilities: {} });
  server.handleMessage({ jsonrpc: "2.0", method: "initialized", params: {} });
  return {
    open(uri, text) {
      server.handleMessage({
        jsonrpc: "2.0",
        method: "textDocument/didOpen",
        params: { textDocument: { uri, languageId: "rho", version: 1, text } },
      });
    },
    hover(uri, position) {
      return call("textDocument/hover", { textDocument: { uri }, position }) ?? null;
    },
    signatureHelp(uri, position) {
      return call("textDocument/signatureHelp", { textDocument: { uri }, position }) ?? null;
    },
  };
}

/** The concrete receiver each table's fixtures run against. */
const RECEIVERS: Record<
  string,
  { decl: string; recv: string; subs: Record<string, string>; table: readonly BuiltinMethodSpec[] }
> = {
  string: { decl: 'let s = "rho";', recv: "s", subs: {}, table: STRING_METHODS },
  array: { decl: "let mut a = Array.new[i32]();\n  a.push(7);", recv: "a", subs: { T: "i32" }, table: ARRAY_METHODS },
  fixarray: { decl: "let f: [i32; 3] = [1, 2, 3];", recv: "f", subs: { T: "i32" }, table: FIXARRAY_METHODS },
  slice: {
    decl: "let mut src = Array.new[i32]();\n  src.push(7);\n  let sl = src[0..1];",
    recv: "sl",
    subs: { T: "i32" },
    table: SLICE_METHODS,
  },
  bytes: { decl: "let mut b = Bytes.new();\n  b.push(7);", recv: "b", subs: {}, table: BYTES_METHODS },
  map: {
    decl: 'let mut m = Map.new[string, i32]();\n  m.set("k", 7);',
    recv: "m",
    subs: { K: "string", V: "i32" },
    table: MAP_METHODS,
  },
  set: { decl: "let mut st = Set.new[i32]();\n  st.add(7);", recv: "st", subs: { T: "i32" }, table: SET_METHODS },
  // F is okOr's error payload: a fresh type var the argument's own type
  // pins, substituted here so the fixture can build one.
  option: { decl: "let o = Some(1);", recv: "o", subs: { T: "i32", F: "string" }, table: OPTION_METHODS },
  result: { decl: "let r: Result[i32, string] = Ok(1);", recv: "r", subs: { T: "i32", E: "string" }, table: RESULT_METHODS },
  i32: { decl: "let n = 1;", recv: "n", subs: {}, table: I32_METHODS },
  i64: { decl: "let n = 1i64;", recv: "n", subs: {}, table: I64_METHODS },
  f32: { decl: "let x: f32 = 1.0;", recv: "x", subs: {}, table: F32_METHODS },
  f64: { decl: "let x = 1.0;", recv: "x", subs: {}, table: F64_METHODS },
};

/** Split a signature's parameter list on commas outside any bracket pair. */
function splitParams(inner: string): string[] {
  const params: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]!;
    if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth--;
    else if (ch === "," && depth === 0) {
      params.push(inner.slice(start, i).trim());
      start = i + 1;
    }
  }
  if (start < inner.length) params.push(inner.slice(start).trim());
  return params.filter((p) => p !== "");
}

/** The argument a fixture passes for a parameter of the given spelled type. */
function fixtureArg(spelled: string, subs: Record<string, string>): string {
  let t = spelled;
  for (const [name, concrete] of Object.entries(subs)) {
    t = t.replace(new RegExp(`\\b${name}\\b`, "g"), concrete);
  }
  switch (t) {
    case "i32":
    case "byte":
    case "i8":
    case "i16":
    case "u16":
    case "u32":
      return "1";
    case "i64":
      return "1i64";
    case "f32":
    case "f64":
      return "1.0";
    case "bool":
      return "true";
    case "string":
      return '"k"';
    case "char":
      return "'a'";
    default:
      if (t.startsWith("fn(")) {
        if (t.includes("-> Option[")) return "fn(x) => Some(x + 1)";
        if (t.includes("-> Result[")) return "fn(x) => Ok(x + 1)";
        if (t.includes("-> bool")) return "fn(x) => true";
        if (/^fn\(\s*string\s*\)/.test(t)) return "fn(e) => e";
        return "fn(x) => x + 1";
      }
      throw new Error(`no fixture argument spelled for parameter type '${t}'`);
  }
}

/** The one-call program for a method, plus the positions to ask at. */
function methodFixture(
  receiver: { decl: string; recv: string; subs: Record<string, string> },
  spec: BuiltinMethodSpec,
): { source: string; namePos: LspPosition; parenPos: LspPosition } {
  const inner = spec.signature.slice(spec.signature.indexOf("(") + 1, spec.signature.lastIndexOf(")"));
  const args = splitParams(inner).map((p) => fixtureArg(p.slice(p.indexOf(":") + 1).trim(), receiver.subs));
  const callSite = `${receiver.recv}.${spec.name}(${args.join(", ")})`;
  const ret = spec.signature.slice(spec.signature.lastIndexOf("-> ") + 3);
  const statement = ret === "unit" ? `${callSite};` : `let v = ${callSite};`;
  const source = ["fn main() -> i32 {", "  " + receiver.decl, "  " + statement, "  0", "}"].join("\n");
  const at = (offset: number): LspPosition => {
    const lines = source.slice(0, offset).split("\n");
    return { line: lines.length - 1, character: lines[lines.length - 1]!.length };
  };
  const member = source.indexOf(`${receiver.recv}.${spec.name}`);
  assert.ok(member >= 0, `fixture must spell the call ${callSite}`);
  // The caret sits on the method name's last character (hover at the word,
  // signature help just past the call's open paren).
  const namePos = at(member + `${receiver.recv}.`.length + spec.name.length - 1);
  const parenPos = at(member + `${receiver.recv}.${spec.name}(`.length);
  return { source, namePos, parenPos };
}

/** The plain text of a signature-help documentation field, whatever shape. */
function docText(documentation: string | { kind: string; value: string } | undefined): string {
  if (documentation === undefined) return "";
  return typeof documentation === "string" ? documentation : documentation.value;
}

describe("builtin method doc contracts through the editor", () => {
  const h = createHarness();

  for (const [receiverName, receiver] of Object.entries(RECEIVERS)) {
    for (const spec of receiver.table) {
      it(`${receiverName}.${spec.name} hovers and helps with its resolved documentation`, () => {
        const uri = `file:///workspace/builtindoc/${receiverName}-${spec.name}.rho`;
        const { source, namePos, parenPos } = methodFixture(receiver, spec);
        h.open(uri, source);

        const resolved = resolveMethodDocumentation(spec);
        if (receiverName === "slice" && spec.name === "len") {
          // The view's length is a group-member read, not a call — the
          // established hover is the field shape, and the method table's
          // contract rides signature help instead.
          const hover = h.hover(uri, namePos);
          assert.ok(hover !== null, "slice.len hovers");
          assert.match(hover.contents.value, /\(field\) Slice\[i32\]\.len: i32/);
        } else {
          const hover = h.hover(uri, namePos);
          assert.ok(hover !== null, `${receiverName}.${spec.name} hovers`);
          assert.ok(
            hover.contents.value.includes(spec.signature),
            `${receiverName}.${spec.name} hover shows its signature, got: ${hover.contents.value}`,
          );
          assert.ok(
            hover.contents.value.includes(resolved),
            `${receiverName}.${spec.name} hover shows its documentation contract, got: ${hover.contents.value}`,
          );
        }

        const help = h.signatureHelp(uri, parenPos);
        assert.ok(help !== null, `${receiverName}.${spec.name} has signature help`);
        assert.ok(help!.signatures.length > 0, `${receiverName}.${spec.name} signature help is non-empty`);
        assert.equal(help!.signatures[0]!.label, spec.signature);
        assert.ok(
          docText(help!.signatures[0]!.documentation).includes(resolved),
          `${receiverName}.${spec.name} signature help carries the documentation contract, got: ${JSON.stringify(
            help!.signatures[0]!.documentation,
          )}`,
        );
      });
    }
  }

  it("the linked entries hover with exactly the text rho doc --builtins renders (charAt, getOr)", () => {
    // The audited pair, pinned word for word: a linked method's hover is the
    // signature fence plus the linked builtin's contract — the same text the
    // document render prints, never a bare signature.
    const cases: Array<{ uri: string; receiver: string; spec: BuiltinMethodSpec }> = [
      { uri: "file:///workspace/builtindoc/charAt-exact.rho", receiver: "string", spec: STRING_METHODS.find((s) => s.name === "charAt")! },
      { uri: "file:///workspace/builtindoc/getOr-exact.rho", receiver: "map", spec: MAP_METHODS.find((s) => s.name === "getOr")! },
    ];
    for (const { uri, receiver: receiverName, spec } of cases) {
      const receiver = RECEIVERS[receiverName]!;
      const { source, namePos } = methodFixture(receiver, spec);
      h.open(uri, source);
      const hover = h.hover(uri, namePos);
      assert.ok(hover !== null, `${receiverName}.${spec.name} hovers`);
      assert.equal(
        hover.contents.value,
        ["```rho", spec.signature, "```", "", resolveMethodDocumentation(spec)].join("\n"),
        `${receiverName}.${spec.name}'s hover must be the signature plus the linked builtin's contract`,
      );
    }
  });
});
