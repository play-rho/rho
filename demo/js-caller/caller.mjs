// @ts-check
/**
 * The caller: imports the glue `rho build --web --dts` wrote beside the
 * module and calls the wasm exports with real values. Nothing here knows
 * wasm exists — the glue instantiates the module once at load() and every
 * call is validated on the JS side of the boundary (a wrong call raises
 * TypeError naming the parameter, never a trap).
 *
 * The generated build/app.d.ts types this whole file: under `tsc -p .` the
 * import below resolves `./build/app.js` to those declarations, so `app`'s
 * methods, their parameter types (numbers here, `bigint` for i64) and the
 * string results are all checked — the demo harness runs that check.
 */
import { readFile } from "node:fs/promises";
import { load } from "./build/app.js";

// Program output goes through the write option; without one it is dropped.
let printed = "";
const bytes = await readFile(new URL("./build/app.wasm", import.meta.url));
const app = await load(bytes, {
  write: (text) => {
    printed += text;
  },
});

// JS numbers in, f64 out: 5.
const distance = app.distance(0, 0, 3, 4);
// A rho string crosses as a JS string: pi * 2.5^2, four places.
const area = app.areaReport(2.5, 4);
// A string in, string out: "rho" padded to eight characters.
const pad = app.pad("rho", 8);

console.log("distance(0, 0 -> 3, 4) =", distance);
console.log("areaReport(2.5, 4)     =", JSON.stringify(area));
console.log("pad(\"rho\", 8)          =", JSON.stringify(pad));
console.log("liveObjects()          =", app.liveObjects());
