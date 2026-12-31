import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho } from "../src/index.js";

async function runMain(source: string, expected: number | bigint, wantOutput?: string) {
  const result = compile(source);
  assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
  assert.ok(result.wasm);
  assert.ok(result.rcVerify?.ok, `RC verify failed: ${JSON.stringify(result.rcVerify)}`);
  let stdout = "";
  const instance = await instantiateRho(result.wasm.slice(), (t) => { stdout += t; });
  const main = instance.exports.main as () => number | bigint;
  const live = instance.exports.__rho_live_objects as () => number;
  const value = main();
  assert.equal(BigInt(value), BigInt(expected));
  assert.equal(live(), 0, "must end with zero live objects");
  if (wantOutput !== undefined) assert.equal(stdout, wantOutput, `stdout: ${JSON.stringify(stdout)}`);
  return stdout;
}

describe("stage4: Show bounds and dyn Show casts", () => {
  it("a T: Show bound is satisfied by the default printer", async () => {
    await runMain(
      `struct P { x: i32 }
      fn dump[T: Show](v: T) -> i32 {
        println(v);
        return 0;
      }
      fn main() -> i32 {
        let n = dump(P { x: 5 });
        println("");
        return n;
      }`,
      0, "P { x: 5 }\n\n");
  });
  it("a T: Show bound over a container instantiates the element printer", async () => {
    await runMain(
      `fn dump[T: Show](v: T) -> i32 { println(v); return 0; }
      fn main() -> i32 { let n = dump([[1], [2, 3]]); println(""); return n; }`,
      0, "[[1], [2, 3]]\n\n");
  });
  it("an unprintable type still fails the Show bound with the bound diagnostic", () => {
    const res = check(`struct Other { n: i32 }
struct P { w: Weak[Other] }
      fn dump[T: Show](v: T) -> i32 { return 0; }
      fn main() -> i32 { let p = P { w: Weak.new(Other { n: 1 }) }; return dump(p); }`);
    assert.equal(res.ok, false);
    assert.ok(res.diagnostics.some((d) => d.message.includes("does not implement 'Show'")), JSON.stringify(res.diagnostics.map(d => d.message)));
  });
  it("an explicit dyn Show cast uses the default printer", async () => {
    await runMain(
      `struct P { x: i32 }
      fn main() -> i32 {
        let d: dyn Show = P { x: 8 } as dyn Show;
        println(d);
        let d2 = P { x: 9 } as dyn Show;
        println(d2);
        println("");
        return 0;
      }`,
      0, "P { x: 8 }\nP { x: 9 }\n\n");
  });
  it("a dyn Show value can be printed after flowing through a fn", async () => {
    // Container sources stay outside the dyn-boxing scope for every trait
    // (the existing dynUpcastable law); struct/enum sources box and print.
    await runMain(
      // Struct sources box directly; the enum source rides the boxed repr
      // its guarded-spine payload provides (Bar holds Wrap, whose Held
      // payload is the heap Q — the nested-guard refusal keeps Shape off
      // the inline layout): an inline enum's words have no heap identity
      // for the dyn box to hold, so the boxed spelling is the source's own
      // answer (the json-synthesis dyn-box leg's re-spell law).
      `struct Q { y: i32 }
      enum Wrap { Held(Q) }
      enum Shape { Dot(i32), Bar(Wrap) }
      fn pick(flag: bool) -> dyn Show {
        if flag { return Q { y: 1 } as dyn Show; }
        return Shape.Bar(Wrap.Held(Q { y: 9 })) as dyn Show;
      }
      fn main() -> i32 {
        println(pick(true));
        println(pick(false));
        println("");
        return 0;
      }`,
      0);
  });
  it("a T: Show generic prints through the bound's method", async () => {
    await runMain(
      `struct P { x: i32 }
      fn text[T: Show](v: T) -> string { return v.show(); }
      fn main() -> i32 {
        let s = text(P { x: 3 });
        println(s);
        println("");
        return 0;
      }`,
      0, "P { x: 3 }\n\n");
  });
});
