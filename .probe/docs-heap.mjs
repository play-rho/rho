// Heap/allocator claims: free-list recycling peak memory (CHANGELOG numbers),
// geometric growth sanity, benchmark table claim "heap objects alive = 0".
import { compile, instantiateRho } from "../packages/compiler/dist/src/index.js";

let ok = 0, fail = 0;
function pass(name, extra = "") { ok++; console.log("OK   " + name + (extra ? "  [" + extra + "]" : "")); }
function bad(name, d) { fail++; console.log("FAIL " + name + " — " + d); }

async function memOf(src) {
  const c = compile(src);
  if (!c.ok) throw new Error("compile: " + c.diagnostics[0].message);
  let out = "";
  const inst = await instantiateRho(c.wasm.slice(), (t) => { out += t; });
  const ret = inst.exports.main();
  const live = inst.exports.__rho_live_objects();
  const bytes = inst.exports.memory.buffer.byteLength;
  return { ret, live, bytes, out };
}

// CHANGELOG: "100k closure churn drops from 2.9 MB to one 64 KiB page"
{
  const { bytes, live } = await memOf(`fn make(i: i32) -> () -> i32 {\n  let mut k = i;\n  return fn() -> i32 {\n    k += 1;\n    return k;\n  };\n}\nfn main() -> i32 {\n  let last = make(0);\n  let mut i = 0;\n  while i < 100_000 {\n    let f = make(i);\n    i += 1;\n  }\n  return last();\n}\n`);
  (live === 0 && bytes <= 128 * 1024 ? pass("heap/100k closure churn peaks near a 64 KiB page", "mem=" + bytes + " live=" + live) : bad("heap/100k closure churn peaks near a 64 KiB page", "mem=" + bytes + " live=" + live));
}
// CHANGELOG: interpreter microbench 6.7 MB -> 64 KiB (approximate: a churny interpreter-shaped loop)
{
  const { bytes } = await memOf(`enum Node {\n  Val(i32),\n  Add(Node, Node),\n}\nfn eval(n: Node) -> i32 {\n  match n {\n    Node::Val(v) => v,\n    Node::Add(a, b) => eval(a) + eval(b),\n  }\n}\nfn build(d: i32) -> Node {\n  if d == 0 { return Node::Val(1); }\n  return Node::Add(build(d - 1), build(d - 1));\n}\nfn main() -> i32 {\n  let mut acc = 0;\n  let mut r = 0;\n  while r < 2000 {\n    acc += eval(build(4)) % 7;\n    r += 1;\n  }\n  return acc % 2;\n}\n`);
  (bytes <= 128 * 1024 ? pass("heap/churny tree-eval loop stays near one page", "mem=" + bytes) : bad("heap/churny tree-eval loop stays near one page", "mem=" + bytes));
}
// Spec: "a program's peak memory tracks its live set rather than its cumulative allocations"
// and "reuses the same blocks in the same order on every run" (deterministic): run a churn
// program twice via fresh compile+instantiate and compare nothing; instead check memory flat.
{
  const { bytes } = await memOf(`struct P {\n  x: i32,\n  y: i32,\n}\nfn main() -> i32 {\n  let mut acc = 0;\n  let mut i = 0;\n  while i < 50_000 {\n    let p = P {\n      x: i,\n      y: i + 1,\n    };\n    acc += p.x;\n    i += 1;\n  }\n  return acc % 2;\n}\n`);
  (bytes <= 128 * 1024 ? pass("heap/50k struct churn stays near one page (peak tracks live set)", "mem=" + bytes) : bad("heap/50k struct churn stays near one page (peak tracks live set)", "mem=" + bytes));
}
// A genuinely large live set does grow (geometric growth works):
{
  const { bytes } = await memOf(`fn main() -> i32 {\n  let a: Array[i32] = array_new();\n  let mut i = 0;\n  while i < 100_000 {\n    a.push(i);\n    i += 1;\n  }\n  return a.len();\n}\n`);
  (bytes > 400 * 1024 ? pass("heap/100k-element live array grows the memory (geometric)", "mem=" + bytes) : bad("heap/100k-element live array grows the memory (geometric)", "mem=" + bytes));
}

// OOM via capped memory (like e2e): RhoOOM thrown from main() — verified by the suite's
// e2e test; here we just re-verify quickly with the same section-rewrite trick.
{
  const { compile, instantiateRho, RhoOOM } = await import("../packages/compiler/dist/src/index.js");
  const c = compile(`fn main() -> i32 {\n  let a: Array[i32] = array_new();\n  let mut i = 0;\n  while i < 100000 {\n    a.push(i);\n    i += 1;\n  }\n  return 0;\n}\n`);
  const b = Buffer.from(c.wasm);
  let off = 8;
  let capped = null;
  while (off < b.length) {
    const id = b[off++];
    let size = 0, shift = 0;
    const sizeStart = off;
    for (;;) {
      const byte = b[off++];
      size |= (byte & 0x7f) << shift;
      shift += 7;
      if ((byte & 0x80) === 0) break;
    }
    if (id === 5) {
      capped = Buffer.concat([b.subarray(0, sizeStart), Buffer.from([0x04, 0x01, 0x01, 0x01, 0x01]), b.subarray(off + size)]);
      break;
    }
    off += size;
  }
  try {
    const inst = await instantiateRho(new Uint8Array(capped));
    let threw = false;
    try { inst.exports.main(); } catch (e) { threw = e instanceof RhoOOM && e.message === "out of memory"; }
    (threw ? pass("oom/RhoOOM('out of memory') from main() with capped memory") : bad("oom/RhoOOM('out of memory') from main() with capped memory", "no clean throw"));
  } catch (e) { bad("oom/RhoOOM('out of memory') from main() with capped memory", "instantiate failed: " + String(e).slice(0, 80)); }
}

console.log("\nOK=" + ok + " FAIL=" + fail);
