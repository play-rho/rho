// Full error for the 5000-arm tail-recursive match, plus smaller sizes.
const { compile, instantiateRho } = await import("../packages/compiler/dist/src/index.js");

for (const n of [2000, 3000, 4000, 5000]) {
  let src = "fn deep(n: i32, acc: i32) -> i32 {\n  match n {\n";
  for (let k = 0; k < n; k++) src += `    ${k} => deep(n - 1, acc + 1),\n`;
  src += "    _ => acc,\n  }\n}\nfn main() -> i32 { deep(0, 0) }\n";
  const t0 = Date.now();
  try {
    const c = compile(src);
    if (!c.ok) {
      console.log(`n=${n}: COMPILE-REJECT ${c.diagnostics[0]?.message?.slice(0, 90)}`);
      continue;
    }
    const inst = await instantiateRho(c.wasm.slice(), () => {});
    console.log(`n=${n}: OK ${Date.now() - t0}ms main=${inst.exports.main()} wasm=${c.wasm.length}`);
  } catch (e) {
    console.log(`n=${n}: RUNTIME ${String(e).slice(0, 200)}`);
  }
}
