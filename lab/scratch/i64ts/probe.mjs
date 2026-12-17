import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
const mod = await import(pathToFileURL("probe-dist/probe-lib.js").href);
let saw;
const lib = await mod.default({
  imports: { host: { tick: (t) => { saw = { t, isBig: typeof t === "bigint" }; return t + 1n; } } },
});
console.log("echo64 extremes:", lib.echo64(-(2n ** 63n)) === -(2n ** 63n), lib.echo64(2n ** 63n - 1n) === 2n ** 63n - 1n);
const out = lib.evens(new BigInt64Array([1n, 2n, 3n, 4n]));
console.log("evens typed in:", out instanceof BigInt64Array, String(out[0]) + "," + String(out[1]));
const out2 = lib.evens([10n, 15n, 20n]);
console.log("evens plain in:", out2 instanceof BigInt64Array, out2[0] === 10n && out2[1] === 20n);
console.log("tickTwice:", String(lib.tickTwice(40n)), "host saw bigint:", saw.isBig, String(saw.t));
console.log("live:", lib.liveObjects());
try {
  const lib2 = await mod.default({ imports: { host: { tick: () => 7 } } });
  lib2.tickTwice(1n);
  console.log("number extern result: accepted");
} catch (e) {
  console.log("number extern result:", e.constructor.name + ":", String(e.message).slice(0, 110));
}
