// PERF7 static shape bisect: build the compiler at a series of commits and
// record the emitted $mandel_checksum body (instruction count + sha1 of its
// wat text) per commit. Load-independent. Usage: node bisectshape.mjs c1 c2 ...
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync, mkdirSync, cpSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { analyze } from "../perf6/count.mjs";

const REPO = "/tmp/rho-lane-perf7";
const TSC = "/tmp/rho-old-base/node_modules/.bin/tsc";
const work = "/tmp/rho-bisect";

const commits = process.argv.slice(2);
const src = readFileSync(REPO + "/lab/kernels/mandel.rho", "utf8");

function bodyHash(wasm, fname = "mandel_checksum") {
  writeFileSync(work + "/tmp.wasm", wasm);
  execFileSync("wasm2wat", ["--enable-all", "-o", work + "/tmp.wat", work + "/tmp.wasm"]);
  const text = readFileSync(work + "/tmp.wat", "utf8");
  const lines = text.split("\n");
  const start = lines.findIndex((l) => l.includes(`(func $${fname} `));
  if (start < 0) throw new Error(`${fname} not found in wat`);
  let end = start + 1;
  while (end < lines.length && !lines[end].startsWith("  (func ")) end++;
  const body = lines.slice(start, end).join("\n") + "\n";
  return {
    sha1: createHash("sha1").update(body).digest("hex").slice(0, 12),
    lines: end - start,
  };
}

mkdirSync(work, { recursive: true });
for (const c of commits) {
  const dir = work + "/tree-" + c.slice(0, 8);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir + "/packages/compiler", { recursive: true });
  execFileSync("git", ["archive", c, "packages/compiler", "-o", work + "/arch-" + c.slice(0, 8) + ".tar"], { cwd: REPO });
  execFileSync("tar", ["-x", "-C", dir, "-f", work + "/arch-" + c.slice(0, 8) + ".tar"]);
  cpSync(REPO + "/tsconfig.base.json", dir + "/tsconfig.base.json");
  cpSync("/tmp/rho-old-base/node_modules", dir + "/node_modules", { recursive: true, verbatimSymlinks: true });
  execFileSync(TSC, ["-b", dir + "/packages/compiler"], { encoding: "utf8" });
  const mod = await import(dir + "/packages/compiler/dist/src/index.js");
  const r = mod.compile(src);
  if (!r.ok) {
    console.log(`${c} COMPILE FAIL ${r.diagnostics[0]?.message}`);
    continue;
  }
  const funcs = analyze(r.wasm);
  const main = funcs.find((f) => f.name === "mandel_checksum");
  const bh = bodyHash(r.wasm);
  console.log(`${c} bytes=${r.wasm.length} checksum_fn=${main ? main.instrs : "-"} body=${bh.sha1}/${bh.chars}`);
}
