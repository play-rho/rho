// Depth-limit probes, take 2: main returns 0 so any failure is the engine's.
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const CLI = join(ROOT, "packages/cli/dist/cli.js");
const d = mkdtempSync(join(tmpdir(), "rho-depth-"));

const mk = (n) => {
  const f = join(d, `count${n}.rho`);
  writeFileSync(f, `fn down(n: i32) -> i32 {\n  if n == 0 { return 0; }\n  return 1 + down(n - 1);\n}\nfn main() -> i32 { down(${n}); return 0; }\n`);
  return f;
};

function run(n, engine) {
  const args = [CLI, "run", mk(n)];
  if (engine === "wt") args.push("--wasmtime");
  const p = spawnSync("node", args, { encoding: "utf8", timeout: 180000, cwd: ROOT, input: "" });
  return { status: p.status, err: p.stderr.trim() };
}
const flips = (r) => r.status !== 0;

let lo = 1000, hi = 8000; // Node: 5100 ok, 8000 trap from take 1
console.log("Node check 5100:", JSON.stringify(run(5100, "node").status));
while (hi - lo > 1) {
  const mid = Math.floor((lo + hi) / 2);
  const r = run(mid, "node");
  console.log(`node n=${mid}: status=${r.status} ${flips(r) ? "TRAP" : "ok"}`);
  if (flips(r)) hi = mid; else lo = mid;
}
console.log(`Node overflow boundary: last ok=${lo}, first trap=${hi}`);

console.log("wasmtime check 32000:", JSON.stringify(run(32000, "wt")));
lo = 32000; hi = 34000;
while (hi - lo > 1) {
  const mid = Math.floor((lo + hi) / 2);
  const r = run(mid, "wt");
  console.log(`wasmtime n=${mid}: status=${r.status} err=${r.err.split("\n").slice(-1)[0].slice(0, 90)} ${flips(r) ? "TRAP" : "ok"}`);
  if (flips(r)) hi = mid; else lo = mid;
}
console.log(`wasmtime overflow boundary: last ok=${lo}, first trap=${hi}`);
rmSync(d, { recursive: true, force: true });
