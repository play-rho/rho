// Run each A/B driver program standalone; find the trapper.
import fs from "node:fs";
const src = fs.readFileSync("/private/tmp/rho-lane-perfsurvey/lab/scratch/perf11/ab-append.mjs", "utf8");
const { compile, instantiateRho } = await import("/private/tmp/rho-lane-perfsurvey/packages/compiler/dist/src/index.js");
const re = /  (\w+): `([^`]+)`/g;
let x;
while ((x = re.exec(src)) !== null) {
  const name = x[1];
  const body = x[2];
  const r = compile(body);
  if (!r.ok) {
    console.log(name, "COMPILE FAIL", r.diagnostics.map((d) => d.message).join(" | "));
    continue;
  }
  const inst = await instantiateRho(r.wasm.slice(), () => {});
  try {
    const ret = inst.exports.main();
    console.log(name, "OK ret=", ret, "live=", inst.exports.__rho_live_objects());
  } catch (e) {
    console.log(name, "TRAP", e.message);
  }
}
