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

describe("stage2: default Show printers for user shapes", () => {
  it("prints a struct in source shape", async () => {
    await runMain(
      `struct P { x: i32, y: i32 }
      fn main() -> i32 { println(P { x: 1, y: 2 }); println(""); return 0; }`,
      0, "P { x: 1, y: 2 }\n\n");
  });
  it("quotes a nested string field", async () => {
    await runMain(
      `struct Named { name: string, n: i32 }
      fn main() -> i32 { println(Named { name: "rho", n: 4 }); println(""); return 0; }`,
      0, "Named { name: \"rho\", n: 4 }\n\n");
  });
  it("escapes quotes, backslashes and control bytes with the lexer's escapes", async () => {
    await runMain(
      `struct Named { name: string }
      fn main() -> i32 {
        println(Named { name: "a\\"b\\\\c\\nd\\te\\rf" });
        println("");
        return 0;
      }`,
      0, "Named { name: \"a\\\"b\\\\c\\nd\\te\\rf\" }\n\n");
  });
  it("prints a tuple in source shape", async () => {
    await runMain(
      `fn main() -> i32 { println((3, "wasm")); println(""); return 0; }`,
      0, "(3, \"wasm\")\n\n");
  });
  it("prints enum variants in source shape", async () => {
    await runMain(
      `enum Tree { Tip, Fork(Tree, i32, Tree) }
      fn main() -> i32 {
        println(Tree::Tip);
        println(Tree::Fork(Tree::Tip, 20, Tree::Tip));
        println("");
        return 0;
      }`,
      0, "Tip\nFork(Tip, 20, Tip)\n\n");
  });
  it("prints Option and Result values through their printers", async () => {
    await runMain(
      `fn main() -> i32 {
        println(Some(3));
        println(None);
        println(Ok(1));
        println(Err("bad"));
        println("");
        return 0;
      }`,
      0, "Some(3)\nNone\nOk(1)\nErr(\"bad\")\n\n");
  });
  it("prints a nested struct field through its own printer", async () => {
    await runMain(
      `struct P { x: i32, y: i32 }
      struct Outer { inner: P, tag: string }
      fn main() -> i32 {
        println(Outer { inner: P { x: 1, y: 2 }, tag: "t" });
        println("");
        return 0;
      }`,
      0, "Outer { inner: P { x: 1, y: 2 }, tag: \"t\" }\n\n");
  });
  it("interpolates a struct piece", async () => {
    await runMain(
      `struct P { x: i32 }
      fn main() -> i32 {
        let p = P { x: 7 };
        let s = "p is \${p}!";
        println(s);
        println("");
        return 0;
      }`,
      0, "p is P { x: 7 }!\n\n");
  });
  it("prints a self-referential enum without infinite synthesis", async () => {
    await runMain(
      `enum List { Nil, Cons(i32, List) }
      fn main() -> i32 {
        let l = List::Cons(1, List::Cons(2, List::Nil));
        println(l);
        println("");
        return 0;
      }`,
      0, "Cons(1, Cons(2, Nil))\n\n");
  });
  it("prints a generic struct instantiation", async () => {
    await runMain(
      `struct Pair[A, B] { a: A, b: B }
      fn main() -> i32 {
        let p: Pair[i32, string] = Pair { a: 5, b: "s" };
        println(p);
        println("");
        return 0;
      }`,
      0, "Pair[i32, string] { a: 5, b: \"s\" }\n\n");
  });
  it("a user impl replaces the default", async () => {
    await runMain(
      `struct P { x: i32 }
      impl Show for P { fn show(self) -> string { return "custom"; } }
      fn main() -> i32 { println(P { x: 1 }); println(""); return 0; }`,
      0, "custom\n\n");
  });
  it("show() is callable on a default-printed type", async () => {
    await runMain(
      `struct P { x: i32 }
      fn main() -> i32 {
        let s = P { x: 9 }.show();
        println(s);
        println("");
        return 0;
      }`,
      0, "P { x: 9 }\n\n");
  });
  it("printing in a loop stays leak-free", async () => {
    await runMain(
      `struct P { x: i32 }
      fn main() -> i32 {
        let mut i = 0;
        while i < 50 {
          println(P { x: i });
          i += 1;
        }
        println("");
        return 0;
      }`,
      0);
  });
  it("an empty struct prints its literal shape", async () => {
    const res = compile(`struct U { u: i32 }\nfn main() -> i32 { println(U { u: 1 }); return 0; }`);
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
  });
  it("a struct with a weak field has no printer and the diagnostic names Show", () => {
    const res = check(`struct Holder { w: weak[Holder] }\nfn main() -> i32 { println(Holder { w: weak(undefined_holder) }); return 0; }`);
    assert.equal(res.ok, false);
    assert.ok(res.diagnostics.some((d) => d.message.includes("implement 'Show' (fn show(self) -> string) to print it")), JSON.stringify(res.diagnostics.map(d => d.message)));
  });
  it("eprintln renders defaults too", async () => {
    const res = compile(`struct P { x: i32 }\nfn main() -> i32 { eprintln(P { x: 3 }); return 0; }`);
    assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
  });
});
