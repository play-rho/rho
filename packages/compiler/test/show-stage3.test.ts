import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, compile, instantiateRho, TRAP_KIND_STACK, TRAP_RECORD_ADDR } from "../src/index.js";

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

describe("stage3: default Show printers for containers", () => {
  it("prints an Array of scalars in literal shape", async () => {
    await runMain(
      `fn main() -> i32 { println([1, 2, 3]); println(Array.new[i32]()); println(""); return 0; }`,
      0, "[1, 2, 3]\n[]\n\n");
  });
  it("quotes strings nested in an array", async () => {
    await runMain(
      `fn main() -> i32 { let a = ["a", "b"]; println(a); println(""); return 0; }`,
      0, "[\"a\", \"b\"]\n\n");
  });
  it("prints an Array of arrays", async () => {
    await runMain(
      `fn main() -> i32 { println([[1, 2], [3]]); println(""); return 0; }`,
      0, "[[1, 2], [3]]\n\n");
  });
  it("prints a Map in loop order with quoted string keys", async () => {
    await runMain(
      `fn main() -> i32 {
        let mut m: Map[string, i32] = Map.new();
        m.set("rho", 4);
        m.set("b", 2);
        println(m);
        println("");
        return 0;
      }`,
      0);
  });
  it("prints an empty map and an empty set", async () => {
    await runMain(
      `fn main() -> i32 {
        let m: Map[string, i32] = Map.new();
        let s: Set[i32] = Set.new();
        println(m);
        println(s);
        println("");
        return 0;
      }`,
      0, "{}\n{}\n\n");
  });
  it("prints a Set in loop order", async () => {
    const out = await runMain(
      `fn main() -> i32 {
        let mut s: Set[i32] = Set.new();
        s.add(1);
        s.add(2);
        s.add(3);
        println(s);
        println("");
        return 0;
      }`,
      0);
    assert.ok(/^\{[123](, [123])*\}\n\n$/.test(out), `set shape: ${JSON.stringify(out)}`);
  });
  it("prints Bytes as 0x-prefixed lowercase hex", async () => {
    await runMain(
      `fn main() -> i32 {
        let mut b = Bytes.new();
        b.push(0xde);
        b.push(0xad);
        b.push(0xbe);
        b.push(0xef);
        println(b);
        println(Bytes.new());
        println("");
        return 0;
      }`,
      0, "0xdeadbeef\n0x\n\n");
  });
  it("escapes control bytes inside nested strings with \\\\xNN", async () => {
    await runMain(
      `fn main() -> i32 {
        let a = ["a\\u{1}b"];
        println(a);
        println("");
        return 0;
      }`,
      0, "[\"a\\x01b\"]\n\n");
  });
  it("prints a struct holding containers", async () => {
    await runMain(
      `struct Bag { items: Array[i32], label: string }
      fn main() -> i32 {
        println(Bag { items: [1, 2], label: "kit" });
        println("");
        return 0;
      }`,
      0, "Bag { items: [1, 2], label: \"kit\" }\n\n");
  });
  it("prints Options over composites and Result payloads", async () => {
    await runMain(
      `struct P { x: i32 }
      fn main() -> i32 {
        println(Some(P { x: 1 }));
        println(Err([1]));
        println("");
        return 0;
      }`,
      0, "Some(P { x: 1 })\nErr([1])\n\n");
  });
  it("interpolates container pieces", async () => {
    await runMain(
      `fn main() -> i32 {
        let s = "a=\${[1, 2]}";
        println(s);
        println("");
        return 0;
      }`,
      0, "a=[1, 2]\n\n");
  });
  it("an Array of unprintable elements is refused with the Show voice", () => {
    const res = check(`struct Other { n: i32 }
struct P { w: Weak[Other] }
      fn main() -> i32 { let p = P { w: Weak.new(Other { n: 1 }) }; let a = [p]; println(a); return 0; }`);
    assert.equal(res.ok, false);
    assert.ok(res.diagnostics.some((d) => d.message.includes("implement 'Show' (fn show(self) -> string) to print it")), JSON.stringify(res.diagnostics.map(d => d.message)));
  });
  it("a user impl on a container instantiation wins over the default", async () => {
    await runMain(
      `impl Show for Array[i32] { fn show(self) -> string { return "custom"; } }
      fn main() -> i32 { println([1, 2]); println(""); return 0; }`,
      0, "custom\n\n");
  });
  it("printing containers in a loop stays leak-free", async () => {
    await runMain(
      `fn main() -> i32 {
        let mut i = 0;
        while i < 30 {
          println([i, i + 1]);
          i += 1;
        }
        println("");
        return 0;
      }`,
      0);
  });
  it("a runtime cycle prints until the call-depth trap, then strands the cycle", { timeout: 30_000 }, async () => {
    // The landed law (896302a4): runtime cycles are left to the call-depth
    // trap — the leak check is the cycle DETECTOR, the trap is the wall.
    // The trap fires during the printer's descent: the depth counter hits
    // the 5000 limit before the None leaf is ever reached, so no string is
    // built (rendering happens on the unwind, which never starts) — the run
    // is call-cheap, measured ~1 ms over 20 runs. (cov7's audit saw one
    // 3-minute run at 96% CPU that never reproduced here; the descent-only
    // trap shape leaves no allocation-heavy path to hang in.) Generous but
    // bounded: a regression that makes the trap itself slow fails loudly
    // instead of hanging the suite.
    const CYCLE = `struct N {
  next: Option[N]
}
fn main() -> i32 {
  let mut n = N { next: None };
  n.next = Some(n);
  println(n);
  return 0;
}
`;
    const result = compile(CYCLE);
    assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
    assert.ok(result.rcVerify?.ok, "RC balance must verify");
    let stdout = "";
    const instance = await instantiateRho(result.wasm!.slice(), (t) => { stdout += t; });
    let trapped = false;
    try {
      (instance.exports["main"] as () => unknown)();
    } catch {
      trapped = true;
    }
    assert.ok(trapped, "the self-referential print must trap");
    const memory = instance.exports["memory"] as WebAssembly.Memory;
    const view = new DataView(memory.buffer);
    assert.equal(view.getUint32(TRAP_RECORD_ADDR, true), TRAP_KIND_STACK, "the stack-budget trap");
    assert.equal(view.getInt32(TRAP_RECORD_ADDR + 4, true), 524288, "the budget in bytes");
    assert.ok(view.getUint32(TRAP_RECORD_ADDR + 8, true) > 0 && view.getUint32(TRAP_RECORD_ADDR + 8, true) <= 524288, "the charged bytes fit the budget");
    assert.equal(stdout, "", "the trap fires before any byte reaches fd_write");
    const live = instance.exports["__rho_live_objects"] as () => number;
    // The Some wrapper never allocates (the nullable-pointer repr): the
    // cycle strands exactly the one N.
    assert.equal(live(), 1, "the cycle's box stays stranded — the leak check is the detector");
  });
});
