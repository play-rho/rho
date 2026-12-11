// Round 4: primitive impls, method value on value receiver, mut-struct capture boxing.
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
function compileStatus(name, src) {
  const c = compile(src);
  console.log((c.ok ? "OK   " : "REJ  ") + name + (c.ok ? "" : "  [msg: " + (c.diagnostics[0] ? c.diagnostics[0].message : "").slice(0, 90) + "]"));
  if (c.ok) ok++; else fail++;
}

// impl on a primitive type?
compileStatus("impl/i32-impl allowed?", `trait G {\n  fn get(self) -> i32;\n}\nimpl G for i32 {\n  fn get(self) -> i32 {\n    return self;\n  }\n}\nfn main() -> i32 {\n  return 5.get();\n}\n`);
// method value on i32 receiver: value receiver copied and stays usable?
await runSrc("mval/i32-receiver-stays-usable",
  `trait G {\n  fn get(self) -> i32;\n}\nimpl G for i32 {\n  fn get(self) -> i32 {\n    return self;\n  }\n}\nfn main() -> i32 {\n  let n = 5;\n  let f = n.get;\n  let a = f();\n  let b = n;\n  return a * 10 + b;\n}\n`, "", 55);
// method value on bool receiver
await runSrc("mval/bool-receiver-stays-usable",
  `trait G {\n  fn flip(self) -> bool;\n}\nimpl G for bool {\n  fn flip(self) -> bool {\n    return !self;\n  }\n}\nfn main() -> i32 {\n  let t = true;\n  let f = t.flip;\n  if f() && t {\n    return 1;\n  }\n  return 0;\n}\n`, "", 1);
// mut struct captured -> boxed cell; closure field write visible outside
await runSrc("mutcap/struct-cell-field-write",
  'struct P { x: i32 }\nfn main() -> i32 {\n  let mut p = P { x: 1 };\n  let w = fn() -> unit {\n    p.x = 41;\n  };\n  w();\n  return p.x;\n}\n', "", 41);
// self assign in a `let mut` sense — is there ANY mutating-method syntax? (expect rejection)
compileStatus("mval/self-assignment rejected", 'struct C { n: i32 }\nimpl C {\n  fn set(self, v: i32) -> i32 {\n    self = C { n: v };\n    return self.n;\n  }\n}\nfn main() -> i32 { return 0; }\n');
// enum capture moves
compileStatus("closure/enum-capture-moves-original", 'enum E { A }\nfn main() -> i32 {\n  let e = E::A;\n  let f = fn() -> i32 { return 1; };\n  let g = e;\n  return 0;\n}\n');
// hmm g=e uses e fine? e was captured... probe with actual capture:
compileStatus("closure/enum-capture-moves-original (real)",
  'enum E { A(i32) }\nfn main() -> i32 {\n  let e = E::A(1);\n  let f = fn() -> i32 {\n    return match e { E::A(v) => v };\n  };\n  let g = e;\n  return f() + g_as_int();\n}\nfn g_as_int() -> i32 { return 0; }\n');

console.log("\nOK=" + ok + " FAIL=" + fail);
