/**
 * The dynamic surface's refusals: the door set is the law —
 * `get`, `has`, `index`, `set` and `call` are the only methods a dynamic
 * answers, and everything else refuses with its own pointed diagnostic.
 * These legs hold the negative face another file does not: the operator
 * refusals (arithmetic, comparison, the index operator, a match
 * scrutinee, a condition), every door's arity and argument-type checks
 * against the synthesized signature, the boundary-set voices on `set` and
 * `call` arguments and on whole composites at an extern's positions, the
 * clone law through a chain, and the surface-naming refusal for a method
 * outside the door set. The positive legs pin what the surface does
 * accept: a Show interpolation embeds the JSON form, and an export's
 * dynamic parameter and result spell the dynamic kind (`ns: "js"`, the
 * held-opaque wire the bridge serves) with the doors' import rows
 * carrying the shape tokens the argument types mint.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, readRhoAbi } from "../src/index.js";

/** The first error diagnostic off a refused compile. */
function refused(src: string): { code: string; message: string } {
  const r = check(src);
  assert.equal(r.ok, false, `expected a refusal, got ok for:\n${src}`);
  const d = r.diagnostics.find((x) => x.severity === "error");
  assert.ok(d !== undefined, "the refusal carries an error diagnostic");
  return { code: d.code ?? "(none)", message: d.message };
}

/** Asserts the source type-checks. */
function compiles(src: string): boolean {
  const r = check(src);
  assert.equal(r.ok, true, `expected ok, refused with: ${r.diagnostics.map((d) => d.message).join("; ")}\n${src}`);
  return r.ok;
}

const LOAD = 'extern "host" fn load() -> dynamic;\n';

describe("checker: the dynamic surface's refusals", () => {
  it("arithmetic refuses: the operator voice names the dynamic operand on either side", () => {
    const left = refused(`${LOAD}fn main() -> i32 { let d = load(); let x = d + 1; return 0; }\n`);
    assert.equal(left.code, "E0208");
    assert.match(left.message, /operator '\+' requires numeric operands, found 'dynamic' and 'i32'/);
    const right = refused(`${LOAD}fn main() -> i32 { let d = load(); let x = 1 + d; return 0; }\n`);
    assert.match(right.message, /operator '\+' requires numeric operands, found 'i32' and 'dynamic'/);
  });

  it("equality and ordering refuse: no comparison rides the opaque value", () => {
    const eq = refused(
      `${LOAD}fn main() -> i32 { let d = load(); let e = load(); if d == e { return 1; } return 0; }\n`,
    );
    assert.equal(eq.code, "E0208");
    assert.match(eq.message, /cannot compare values of type 'dynamic' and 'dynamic' with '=='/);
    const lt = refused(
      `${LOAD}fn main() -> i32 { let d = load(); let e = load(); if d < e { return 1; } return 0; }\n`,
    );
    assert.match(lt.message, /cannot compare values of type 'dynamic' and 'dynamic' with '<'/);
  });

  it("the index operator refuses with the indexable-set voice", () => {
    const r = refused(`${LOAD}fn main() -> i32 { let d = load(); let x = d[0]; return 0; }\n`);
    assert.equal(r.code, "E0208");
    assert.match(r.message, /cannot index a value of type 'dynamic'; only Array\[T\] and Bytes values can be indexed/);
  });

  it("a Show interpolation embeds the JSON form: the string position takes the door's text", () => {
    const c = compiles(`${LOAD}fn main() -> i32 { let d = load(); println("d=\${d}"); return 0; }\n`);
    assert.equal(c, true);
  });

  it("a condition, a logical negation and an arithmetic negation refuse with their own voices", () => {
    const cond = refused(`${LOAD}fn main() -> i32 { let d = load(); if d { return 1; } return 0; }\n`);
    assert.equal(cond.code, "E0208");
    assert.match(cond.message, /if condition: expected 'bool', found 'dynamic'/);
    const not = refused(`${LOAD}fn main() -> i32 { let d = load(); if !d { return 1; } return 0; }\n`);
    assert.match(not.message, /operand of '!': expected 'bool', found 'dynamic'/);
    const neg = refused(`${LOAD}fn main() -> i32 { let d = load(); let x = -d; return 0; }\n`);
    assert.match(neg.message, /cannot negate value of type 'dynamic'/);
  });

  it("a match scrutinee refuses with its own voice", () => {
    const match = refused(
      `${LOAD}fn main() -> i32 { let d = load(); match d { _ => { return 0; } } return 1; }\n`,
    );
    assert.equal(match.code, "E0216");
    assert.match(match.message, /match scrutinee must be an enum, a struct or a matchable primitive type, found 'dynamic'/);
  });

  it("every door checks its arity, and the refusal spells the door's surface", () => {
    const get0 = refused(`${LOAD}fn main() -> i32 { let d = load(); d.get(); return 0; }\n`);
    assert.equal(get0.code, "E0231");
    assert.match(get0.message, /'dynamic\.get' takes 1 argument\(s\) — get\(key: string\) -> dynamic — found 0/);
    const get2 = refused(`${LOAD}fn main() -> i32 { let d = load(); d.get("a", "b"); return 0; }\n`);
    assert.match(get2.message, /'dynamic\.get' takes 1 argument\(s\).*found 2/);
    const set1 = refused(`${LOAD}fn main() -> i32 { let d = load(); d.set("k"); return 0; }\n`);
    assert.equal(set1.code, "E0231");
    assert.match(set1.message, /'dynamic\.set' takes 2 arguments \(key: string, value\), found 1 — spell 'd\.set\("key", value\)'/);
    const has0 = refused(`${LOAD}fn main() -> i32 { let d = load(); d.has(); return 0; }\n`);
    assert.match(has0.message, /'dynamic\.has' takes 1 argument\(s\) — has\(key: string\) -> bool — found 0/);
    const index0 = refused(`${LOAD}fn main() -> i32 { let d = load(); d.index(); return 0; }\n`);
    assert.match(index0.message, /'dynamic\.index' takes 1 argument\(s\) — index\(i: i32\) -> dynamic — found 0/);
    const call0 = refused(`${LOAD}fn main() -> i32 { let d = load(); d.call(); return 0; }\n`);
    assert.equal(call0.code, "E0231");
    assert.match(call0.message, /'dynamic\.call' takes the method name plus 0\.\.3 arguments, found 0/);
    const call5 = refused(
      `${LOAD}fn main() -> i32 { let d = load(); d.call("m", 1, 2, 3, 4); return 0; }\n`,
    );
    assert.match(call5.message, /'dynamic\.call' takes the method name plus 0\.\.3 arguments, found 4/);
  });

  it("every door checks its argument types against the synthesized signature", () => {
    const cases: Array<[string, RegExp]> = [
      [`d.get(1);`, /argument 1 of 'dynamic\.get': expected 'string', found 'i32'/],
      [`d.set(1, 2);`, /argument 1 of 'dynamic\.set': expected 'string', found 'i32'/],
      [`d.has(1);`, /argument 1 of 'dynamic\.has': expected 'string', found 'i32'/],
      [`d.index("s");`, /argument 1 of 'dynamic\.index': expected 'i32', found 'string'/],
      [`d.call(42);`, /the method name of 'dynamic\.call': expected 'string', found 'i32'/],
    ];
    for (const [call, pattern] of cases) {
      const r = refused(`${LOAD}fn main() -> i32 { let d = load(); ${call} return 0; }\n`);
      assert.equal(r.code, "E0208", call);
      assert.match(r.message, pattern, call);
    }
  });

  it("a call argument outside the boundary set refuses with the bridge's voice", () => {
    const r = refused(
      `${LOAD}struct Node { next: Option[Node] }\nfn main() -> i32 { let d = load(); let n = Node { next: None }; d.call("f", n); return 0; }\n`,
    );
    assert.equal(r.code, "E0301");
    assert.match(r.message, /extern 'dynamic\.call' takes argument 1 of type 'Node' — the bridge serves the boundary set only/);
  });

  it("a dynamic inside a composite refuses at an extern's positions, the member law naming the path", () => {
    const struct_ = refused(
      `${LOAD}pub struct Box { d: dynamic }\nextern "host" fn take(b: Box) -> i32;\nfn main() -> i32 { return 0; }\n`,
    );
    assert.equal(struct_.code, "E0305");
    assert.match(struct_.message, /Box\.d → dynamic — the builtin dynamic is an opaque JavaScript value the host table names/);
    const enum_ = refused(
      `${LOAD}pub enum Held { D(dynamic), N }\nextern "host" fn take(h: Held) -> i32;\nfn main() -> i32 { return 0; }\n`,
    );
    assert.equal(enum_.code, "E0305");
    assert.match(enum_.message, /Held\.D → dynamic/);
    const tuple = refused(
      `${LOAD}extern "host" fn take(t: (dynamic, i32)) -> i32;\nfn main() -> i32 { return 0; }\n`,
    );
    assert.equal(tuple.code, "E0305");
    assert.match(tuple.message, /\(dynamic, i32\)\.0 → dynamic/);
    const map = refused(
      `${LOAD}extern "host" fn take(m: Map[string, dynamic]) -> i32;\nfn main() -> i32 { return 0; }\n`,
    );
    assert.equal(map.code, "E0305");
    assert.match(map.message, /Map\[string, dynamic\]\.value → dynamic/);
    const array = refused(
      `${LOAD}extern "host" fn take(a: Array[dynamic]) -> i32;\nfn main() -> i32 { return 0; }\n`,
    );
    assert.equal(array.code, "E0301", "the array walks the extern parameter set's own voice");
    assert.match(array.message, /takes a 'Array\[dynamic\]' parameter \('a'\)/);
  });

  it("the clone law rides every dynamic receiver: a chain's get result refuses too", () => {
    const r = refused(
      `${LOAD}fn main() -> i32 { let d = load(); let n = d.get("n"); let c = n.clone(); return 0; }\n`,
    );
    assert.equal(r.code, "E0322");
    assert.match(r.message, /cannot clone a value of type 'dynamic' — a dynamic is a capability \(E0322\)/);
  });

  it("a dynamic 'for' with an index binding refuses exactly: the stream has no index (E0216)", () => {
    // The streaming walk binds the element alone — the host iterator counts
    // nothing. The refusal is spanned on the index binding the loop wrote.
    const source = `${LOAD}fn main() -> i32 { for i, v in load() { break; } return 0; }\n`;
    const message =
      "a dynamic 'for' binds the element alone: a host iterator streams values with no index — count your own iterations in the body, or take the host's array as a boundary Array[T] parameter";
    const hit = check(source).diagnostics.find((d) => d.message === message);
    assert.ok(hit !== undefined, `expected '${message}' in: ${JSON.stringify(check(source).diagnostics)}`);
    assert.equal(hit.code, "E0216");
    const start = source.indexOf(" i, v") + 1;
    assert.equal(hit.start, start);
    assert.equal(hit.end, start + 1);
  });

  it("a method outside the door set names the whole surface", () => {
    const r = refused(`${LOAD}fn main() -> i32 { let d = load(); d.weak(); return 0; }\n`);
    assert.equal(r.code, "E0231");
    assert.match(
      r.message,
      /type 'dynamic' has no method 'weak' — the dynamic surface is: get\(key: string\) -> dynamic, has\(key: string\) -> bool, index\(i: i32\) -> dynamic, set\(key: string, value\), call\(method: string, \.\.\.\) -> dynamic/,
    );
  });

  it("the promised `as` door is no door yet: the spelling refuses before the surface walks", () => {
    // The surface's doc spells `d.as[T]() -> Result[T, JsError]`, but `as`
    // is not a field name the parser serves after a dot — the refusal is
    // the parser's own voice, not a door diagnostic. Pinned as the door
    // set's negative edge: when the door lands, this leg updates with it.
    const r = refused(`${LOAD}fn main() -> i32 { let d = load(); let r = d.as[i32](); return 0; }\n`);
    assert.equal(r.code, "E0100");
    assert.match(r.message, /expected field name, found 'as'/);
  });

  it("the section's JSON form spells the dynamic kind at an export's own positions and mints the shape-token doors", () => {
    const src = `${LOAD}struct P { x: i32 }
enum Color { Red }
pub fn give() -> dynamic { let d = load(); return d; }
pub fn take(v: dynamic) -> i32 { return 0; }
pub fn mixed(v: dynamic, n: i32) -> dynamic { return v; }
pub fn probe() -> bool {
  let d = load();
  d.set("p", P { x: 1 });
  d.set("c", Color.Red);
  let r = d.call("m", 1, "s", true);
  return r.has("p");
}
fn main() -> i32 { 0 }
`;
    const c = compile(src);
    assert.equal(c.ok, true, `compile failed: ${c.ok ? "" : c.diagnostics.map((d) => d.message).join("\n")}`);
    if (!c.ok) return;
    const abi = readRhoAbi(c.wasm!);
    const byName = new Map((abi!.exports ?? []).map((e) => [e.name, e]));
    const dynamicRow = { kind: "dynamic", size: 20, ns: "js" };
    const give = byName.get("give");
    assert.deepEqual(
      { kind: give?.result?.kind, size: (give?.result as { size?: number })?.size, ns: (give?.result as { ns?: string })?.ns },
      dynamicRow,
      "a dynamic result spells the dynamic kind in the export's JSON row",
    );
    const take = byName.get("take");
    assert.equal(take?.params[0]?.kind, "dynamic", "a dynamic parameter spells the dynamic kind");
    const mixed = byName.get("mixed");
    assert.equal(mixed?.params[0]?.kind, "dynamic");
    assert.equal((mixed?.result as { kind?: string })?.kind, "dynamic", "both positions of one export carry the kind");
    assert.ok(abi!.capabilities.includes("dynamic"), "the capability list names the dynamic policy");
    // The doors' import rows: a struct value mints `dynamic.set.P`, an
    // enum value `dynamic.set.Color`, and the three-argument call's shape
    // token names every argument type in order.
    const doors = abi!.imports.filter((imp) => imp.module === "rho_extern_js").map((imp) => imp.name);
    assert.deepEqual(doors.sort(), ["dynamic.call.i32_string_bool", "dynamic.has", "dynamic.set.Color", "dynamic.set.P"]);
  });
});
