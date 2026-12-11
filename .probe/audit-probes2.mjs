// Follow-up probes: value semantics of separator misuse, escape validation, suffix windows.
import { tokenize, unescapeCharLiteral, unescapeStringLiteral, check, compile, instantiateRho } from "../packages/compiler/dist/src/index.js";

const show = (x) => JSON.stringify(x);
const diag = (src) => {
  const res = check(src);
  return { ok: res.ok, msgs: res.diagnostics.map((d) => d.message) };
};
async function run(src) {
  const res = compile(src);
  if (!res.ok) return { compileErr: res.diagnostics.map((d) => d.message) };
  const instance = await instantiateRho(res.wasm.slice(), () => {});
  return { value: instance.exports.main(), live: instance.exports.__rho_live_objects() };
}

console.log("-- separator misuse: does it parse and to what value? --");
console.log("V1 1__2 value", show(await run("fn main() -> i32 { let x = 1__2; return x; }")));
console.log("V2 1_ value  ", show(await run("fn main() -> i32 { let x = 1_; return x; }")));
console.log("V3 0x_FF val ", show(await run("fn main() -> i32 { let x = 0x_FF; return x; }")));
console.log("V4 1_2_3 val ", show(await run("fn main() -> i32 { let x = 1_2_3; return x; }")));
console.log("V5 _ leading ", show(diag("fn main() -> i32 { let x = _1; return 0; }")));

console.log("-- suffix windows done right --");
const suff = (t, lit) => diag(`fn probe() -> ${t} {\n  let x: ${t} = ${lit};\n  return x;\n}\nfn main() -> i32 { 0 }`);
for (const lit of ["2147483647", "2147483648", "4294967295", "4294967296", "-2147483648", "-2147483649"]) {
  console.log(`W i32 ${lit.padEnd(12)}`, show(suff("i32", lit)));
}
for (const lit of ["1e309f64", "1e309f32", "1.5e-300f32", "3.4028235e38f32", "3.4028236e38f32", "1e-45f32", "1e-46f32"]) {
  console.log(`W f   ${lit.padEnd(16)}`, show(diag(`fn main() -> i32 {\n  let x = ${lit};\n  return 0;\n}`)));
}

console.log("-- unknown char/string escape: caught where? --");
console.log("E1 char \\q check   ", show(diag("fn main() -> i32 { let c = '\\q'; return c as i32; }")));
console.log("E2 string \\q check ", show(diag('fn main() -> i32 { let s = "a\\qb"; return 0; }')));
console.log("E3 unescapeCharLiteral('\\q')", (() => { try { return show(unescapeCharLiteral("'\\q'")); } catch (e) { return "throws: " + String(e); } })());
console.log("E4 unescapeStringLiteral \\q", (() => { try { return show(unescapeStringLiteral('"a\\qb"')); } catch (e) { return "throws: " + String(e); } })());
console.log("E5 \\xNN in char    ", show(unescapeCharLiteral("'\\x41'")), show(unescapeCharLiteral("'\\xFF'")));
console.log("E6 \\xZZ bad hex    ", (() => { try { return show(unescapeCharLiteral("'\\xZZ'")); } catch (e) { return "throws: " + String(e); } })());
console.log("E7 char \\u escape? ", show(diag("fn main() -> i32 { let c = '\\u{41}'; return c as i32; }")));

console.log("-- NUL bytes survive the whole pipeline? --");
console.log("N1 NUL string runtime", show(await run('fn main() -> i32 {\n  let s = "a\\x00b";\n  return s.len();\n}')));
console.log("N2 raw NUL literal compiles+runs", show(await run(`fn main() -> i32 {\n  let s = "a${String.fromCharCode(0)}b";\n  return s.len();\n}`)));
