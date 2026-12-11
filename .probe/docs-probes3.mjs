// Round 3: method receiver semantics (direct call vs method value), div trunc fixed.
import { compile, instantiateRho } from "../packages/compiler/dist/src/index.js";

let ok = 0, fail = 0;
function pass(name) { ok++; console.log("OK   " + name); }
function bad(name, detail) { fail++; console.log("FAIL " + name + " — " + detail); }

async function runSrc(name, src, wantOut, wantRet) {
  const c = compile(src);
  if (!c.ok) { bad(name, "compile: " + (c.diagnostics[0] ? c.diagnostics[0].message : "?")); return; }
  try {
    let out = "";
    const inst = await instantiateRho(c.wasm.slice(), (t) => { out += t; });
    const ret = inst.exports.main();
    const live = inst.exports.__rho_live_objects();
    const retOk = typeof wantRet === "bigint" || typeof ret === "bigint" ? BigInt(ret) === BigInt(wantRet) : ret === wantRet;
    if (!retOk) bad(name, "main()=" + ret + ", want " + wantRet);
    else if (wantOut !== null && out !== wantOut) bad(name, "out=" + JSON.stringify(out) + ", want " + JSON.stringify(wantOut));
    else if (live !== 0) bad(name, "live=" + live);
    else pass(name);
  } catch (e) { bad(name, "runtime: " + String(e).slice(0, 140)); }
}

await runSrc("op/div-trunc (-7/2=-3, -7%2=-1, 7/-2=-3, 7%-2=1) = -3129",
  'fn main() -> i32 { let a = -7 / 2; let b = -7 % 2; let c = 7 / -2; let d = 7 % -2; return a * 1000 + b * 100 + c * 10 + d; }\n',
  "", -3129);

// Method value: each call gets a FRESH copy of the receiver (mutation does not persist across calls).
await runSrc("mval/fresh-copy-per-call (6 and 6, not 6 and 7)",
  'struct C { n: i32 }\nimpl C {\n  fn bump(self) -> i32 { self.n += 1; return self.n; }\n}\nfn main() -> i32 {\n  let c = C { n: 5 };\n  let f = c.bump;\n  let a = f();\n  let b = f();\n  return a * 10 + b;\n}\n', "", 66);

// Direct method call: is the receiver a copy too, or the original?
await runSrc("mval/direct-call-mutates-original-or-not?",
  'struct C { n: i32 }\nimpl C {\n  fn bump(self) -> i32 { self.n += 1; return self.n; }\n}\nfn main() -> i32 {\n  let c = C { n: 5 };\n  let a = c.bump();\n  return a * 10 + c.n;\n}\n', "", 65);

// Direct call on a struct: does the receiver move (original unusable)?
await runSrc("mval/direct-call-keeps-original-usable?",
  'struct C { n: i32 }\nimpl C {\n  fn get(self) -> i32 { return self.n; }\n}\nfn main() -> i32 {\n  let c = C { n: 5 };\n  let a = c.get();\n  let d = c;\n  return a * 10 + d.n;\n}\n', "", 55);

// Trait method direct call on struct: same question.
await runSrc("trait/direct-call-keeps-original",
  'trait G { fn get(self) -> i32; }\nstruct C { n: i32 }\nimpl G for C {\n  fn get(self) -> i32 { return self.n; }\n}\nfn main() -> i32 {\n  let c = C { n: 5 };\n  let a = c.get();\n  let d = c;\n  return a * 10 + d.n;\n}\n', "", 55);

// Struct field mutation through a method on a field (nested): spec "mutable and nested fields"
await runSrc("struct/mutable-and-nested-fields",
  'struct Inner { v: i32 }\nstruct Outer { i: Inner }\nfn main() -> i32 {\n  let mut o = Outer { i: Inner { v: 1 } };\n  o.i.v = 9;\n  return o.i.v;\n}\n', "", 9);

// Method value on string receiver moves the string (already covered by earlier reject probe).
// Method value taken from a struct FIELD of a bigger struct? (not claimed; skip)

console.log("\nOK=" + ok + " FAIL=" + fail);
