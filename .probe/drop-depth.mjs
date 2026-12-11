// Probe: the rho_drop disposal walk vs deep Cons chains, through the REAL
// pipeline (compile + run + leak check). Builds an N-deep `List` in a plain
// loop, then lets scope end drop it — one disposal walk N objects deep.
// Usage: node drop-depth.mjs [n1,n2,...]   (default ladder; binary-searches
// the deepest N that survives and prints the crash threshold).
import { compile, instantiateRho } from "../packages/compiler/dist/src/index.js";

function listSrc(n) {
  return `
enum List {
  Nil,
  Cons(i32, List),
}

fn main() -> i32 {
  let mut list: List = List::Nil;
  for i in 0..${n} {
    list = List::Cons(i, list);
  }
  return 0;
}
`;
}

async function tryDepth(n) {
  const c = compile(listSrc(n));
  if (!c.ok) return { n, ok: false, why: "compile: " + (c.diagnostics[0]?.message ?? "?") };
  try {
    const instance = await instantiateRho(c.wasm.slice(), () => {});
    const ret = instance.exports.main();
    const live = instance.exports.__rho_live_objects();
    if (live !== 0) return { n, ok: false, why: `leaked ${live} objects` };
    return { n, ok: true, ret };
  } catch (e) {
    return { n, ok: false, why: "runtime: " + String(e).split("\n")[0].slice(0, 90) };
  }
}

const args = process.argv[2];
const ladder = args
  ? args.split(",").map(Number)
  : [500, 1000, 2000, 4000, 6000, 8000, 10000, 20000, 100000];

let deepestOk = 0;
let firstFail = null;
for (const n of ladder) {
  const t0 = performance.now();
  const r = await tryDepth(n);
  const ms = (performance.now() - t0).toFixed(0);
  if (r.ok) {
    deepestOk = n;
    console.log(`OK    ${String(n).padStart(6)}  main()=${r.ret}  (${ms} ms)`);
  } else {
    firstFail ??= n;
    console.log(`CRASH ${String(n).padStart(6)}  ${r.why}  (${ms} ms)`);
  }
}
console.log(
  firstFail === null
    ? `\nsurvived every depth tried; deepest OK = ${deepestOk}`
    : `\ndeep drop threshold: OK at ${deepestOk}, crash at ${firstFail}`,
);
