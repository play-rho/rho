import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, formatResult, instantiateRho } from "../src/index.js";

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

describe("stage1: Show trait over user impls", () => {
  it("println dispatches to a user impl Show", async () => {
    await runMain(
      `
      struct P { x: i32, y: i32 }
      impl Show for P {
        fn show(self) -> string {
          return "P(\${self.x},\${self.y})";
        }
      }
      fn main() -> i32 {
        println(P { x: 1, y: 2 });
        println("");
        return 0;
      }
    `, 0, "P(1,2)\n\n");
  });
  it("interpolation dispatches to a user impl Show", async () => {
    await runMain(
      `
      struct P { x: i32 }
      impl Show for P {
        fn show(self) -> string { return "p=\${self.x}"; }
      }
      fn main() -> i32 {
        let s = "[\${P { x: 7 }}]";
        println(s);
        return s.len() as i32;
      }
    `, 5, "[p=7]\n");
  });
  it("eprintln dispatches too", async () => {
    const res = compile(`
      struct P { x: i32 }
      impl Show for P { fn show(self) -> string { return "P"; } }
      fn main() -> i32 { eprintln(P { x: 1 }); return 0; }
    `);
    assert.equal(res.ok, true);
  });
  it("the exact diagnostic when a type has no Show (println)", () => {
    // Stage 2 gives every printable struct a default printer, so the
    // refusal's home is a shape whose default cannot exist: a weak member.
    const res = check(`struct Other { n: i32 }
struct P { w: Weak[Other] }\nfn main() -> i32 { let p = P { w: Weak.new(Other { n: 1 }) }; println(p); return 0; }`);
    assert.equal(res.ok, false);
    assert.ok(res.diagnostics.some((d) =>
      d.message === "cannot write a value of type 'P' with 'println'; implement 'Show' (fn show(self) -> string) to print it"),
      JSON.stringify(res.diagnostics));
  });
  it("the exact diagnostic when a type has no Show (interpolation)", () => {
    const res = check(`struct Other { n: i32 }
struct P { w: Weak[Other] }\nfn main() -> i32 { let p = P { w: Weak.new(Other { n: 1 }) }; let s = "x\${p}"; return 0; }`);
    assert.equal(res.ok, false);
    assert.ok(res.diagnostics.some((d) =>
      d.message === "cannot put a value of type 'P' in a string; implement 'Show' (fn show(self) -> string) to print it"),
      JSON.stringify(res.diagnostics));
  });
  it("an inherent fn show without the trait impl does not satisfy println", () => {
    // The printing contract is the trait (the operator traits' precedent):
    // an inherent method of the same name is not an impl, and on a shape
    // whose default cannot exist (a weak member) the gate refuses.
    const res = check(`struct Other { n: i32 }
struct P { w: Weak[Other] }\nimpl P { fn show(self) -> string { return "x"; } }\nfn main() -> i32 { let p = P { w: Weak.new(Other { n: 1 }) }; println(p); return 0; }`);
    assert.equal(res.ok, false);
    assert.ok(res.diagnostics.some((d) => d.message.includes("implement 'Show'")), JSON.stringify(res.diagnostics));
  });
  it("a wrong-signature impl gets the mismatch diagnostic", () => {
    const res = check(`struct P { x: i32 }\nimpl Show for P { fn show(self) -> i32 { return self.x; } }\nfn main() -> i32 { return 0; }`);
    assert.equal(res.ok, false);
    assert.ok(res.diagnostics.some((d) => d.message.includes("returns 'i32', but trait 'Show' expects 'string'")), JSON.stringify(res.diagnostics));
  });
  it("wrong param count gets the count diagnostic", () => {
    const res = check(`struct P { x: i32 }\nimpl Show for P { fn show(self, other: i32) -> string { return "x"; } }\nfn main() -> i32 { return 0; }`);
    assert.equal(res.ok, false);
    assert.ok(res.diagnostics.some((d) => d.message.includes("2 parameter(s), but trait 'Show' expects 1")), JSON.stringify(res.diagnostics));
  });
  it("V128 and unit keep today's wording", () => {
    const res = check(`fn main() -> i32 { let v = (1.0f32).f32x4Splat(); let s = "x\${v}"; return 0; }`);
    assert.equal(res.ok, false);
    assert.ok(res.diagnostics.some((d) => d.message.includes("only numbers, bool, char and string can be embedded")), JSON.stringify(res.diagnostics));
    const res2 = check(`fn main() -> i32 { println(()); return 0; }`);
    assert.equal(res2.ok, false);
    assert.ok(res2.diagnostics.some((d) => d.message.includes("only numbers, bool, char and string can be written")), JSON.stringify(res2.diagnostics));
  });
  it("a user trait Show is rejected as a duplicate", () => {
    const res = check(`trait Show { fn show(self) -> string; }\nfn main() -> i32 { return 0; }`);
    assert.equal(res.ok, false);
    assert.ok(res.diagnostics.some((d) => d.message.includes("trait 'Show' is already defined")), JSON.stringify(res.diagnostics));
  });
  it("dyn Show object prints through the vtable", async () => {
    await runMain(
      `
      struct P { x: i32 }
      impl Show for P { fn show(self) -> string { return "P{\${self.x}}"; } }
      struct Q { y: i32 }
      impl Show for Q { fn show(self) -> string { return "Q{\${self.y}}"; } }
      fn main() -> i32 {
        let d: dyn Show = P { x: 3 };
        println(d);
        let d2: dyn Show = Q { y: 4 };
        println(d2);
        println("");
        return 0;
      }
    `, 0, "P{3}\nQ{4}\n\n");
  });
});

describe("stage1: the Show impl formats canonically", () => {
  it("an `impl Show for P` block prints in the canonical impl shape", () => {
    const source = `struct P { x: i32 }
impl Show for P { fn show(self) -> string { return "P!"; } }
fn main() -> i32 { return 0; }`;
    const result = formatResult(source);
    assert.equal(result.unplacedComments, 0);
    assert.equal(
      result.text,
      [
        "struct P {",
        "  x: i32,",
        "}",
        "",
        "impl Show for P {",
        "  fn show(self) -> string {",
        '    return "P!";',
        "  }",
        "}",
        "",
        "fn main() -> i32 {",
        "  return 0;",
        "}",
        "",
      ].join("\n"),
      JSON.stringify(result.text),
    );
    const again = formatResult(result.text);
    assert.equal(again.text, result.text, "fmt o fmt is the identity on a Show impl");
  });
});
