// @ts-check
/**
 * The caller: imports the glue `rho build --web --dts` wrote beside the
 * module and calls the wasm exports with real values. Nothing here knows
 * wasm exists — loadApp() is called bare and the glue reads its sibling
 * module itself (pass the bytes yourself when the module lives anywhere
 * else), instantiates it once, and every call is validated on the JS side
 * of the boundary (a wrong call raises TypeError naming the parameter,
 * never a trap).
 *
 * The generated build/app.d.ts types this whole file: under `tsc -p .` the
 * import below resolves `./build/app.js` to those declarations, so `app`'s
 * methods, their parameter types (numbers here, `bigint | number` on an
 * i64 parameter — a safe integer crosses, the result answers `bigint`), the
 * struct/enum shapes (Vec2 as the AppVec2 interface, Hue as the AppHue
 * discriminated union, Option as `string | null` on ratio, a Result's Err arm as
 * `AppRhoError<string>`) and the string results are all checked — the demo
 * harness runs that check. Every generated name carries the module's own
 * name as its prefix, so a second module's glue would import alongside
 * without colliding.
 */
import { loadApp, AppRhoError } from "./build/app.js";

// Program output goes through the write option; without one it is dropped.
let printed = "";
const app = await loadApp({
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

// A struct crosses as a plain object, field by field, and comes back one.
const scaled = app.scale({ dx: 3, dy: 4 }, 2);
console.log("scale({dx: 3, dy: 4}, 2)  =", JSON.stringify(scaled));
// An enum: a payload-less variant is its name string, a payload variant a
// tagged object — and `scaled` really is a Vec2 to the type checker.
console.log("hueCode(\"Plain\")          =", app.hueCode("Plain"));
console.log("hueCode(Named cerulean)   =", app.hueCode({ tag: "Named", f0: "cerulean" }));
console.log("hueCode(Named of scaled)  =", app.hueCode({ tag: "Named", f0: `${scaled.dx}` }));
// Option[string] is string | null: 100/8 as text and 100/0.
console.log("ratio(8), ratio(0)        =", app.ratio(8), app.ratio(0));
// Result[f64, string]: Ok resolves to the value...
console.log("safeHalf(9)               =", app.safeHalf(9));
// ...and Err throws the typed error, its payload the converted string.
try {
  app.safeHalf(-4);
} catch (e) {
  if (e instanceof AppRhoError) {
    console.log("safeHalf(-4)              = RhoError:", JSON.stringify(e.payload));
  }
}

console.log("liveObjects()          =", app.liveObjects());
