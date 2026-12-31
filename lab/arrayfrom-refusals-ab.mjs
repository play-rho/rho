#!/usr/bin/env node
/**
 * arrayfrom refusals A/B: `from`'s refusal paths at the master spelling
 * (shadow tree) against the worktree spelling — the exact NdError variant
 * and payload each law names, encoded into a checksum line. The census
 * A/B covered the happy path's checksum; this pin covers every refusal
 * the inline cell count changed shape for (rank above the cap, negative
 * dimension, overflowing product, size mismatch).
 *
 *   python3 tools/memwatch.py run --process-mib 4096 --tree-mib 8192 --timeout 600 -- node lab/arrayfrom-refusals-ab.mjs
 */

import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const LAB = dirname(fileURLToPath(import.meta.url));
const ROOT = join(LAB, "..");
const MASTER = execFileSync("git", ["rev-parse", "master"], { cwd: ROOT }).toString().trim();

const compiler = await import(join(ROOT, "packages/compiler/dist/src/index.js"));
const { repoDependencyTable } = await import(join(ROOT, "tools/package-catalog.mjs"));
const { diskResolver } = await import(join(ROOT, "tools/import-resolver.mjs"));

const UNIT_DIR = "packages/rho-libs/ndarray/src";

function buildShadowTree() {
  const dir = join(mkdtempSync(join(tmpdir(), "arrayfrom-ref-ab-")), "ndarray");
  mkdirSync(dir, { recursive: true });
  const files = execFileSync("git", ["ls-tree", "-r", "--name-only", MASTER, UNIT_DIR], { cwd: ROOT })
    .toString()
    .split("\n")
    .filter((f) => f.endsWith(".rho"));
  for (const f of files) {
    const rel = f.slice(UNIT_DIR.length + 1);
    const target = join(dir, rel);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, execFileSync("git", ["show", `${MASTER}:${f}`], { cwd: ROOT }));
  }
  return dir;
}

function scopesFor(shadowDir) {
  const real = repoDependencyTable();
  return [
    {
      dir: join(ROOT, "tools"),
      dependencies: real.map((dep) => (dep.name === "ndarray" ? { name: dep.name, root: shadowDir } : dep)),
    },
  ];
}

// Every refusal `from` answers, each folded into one i64: the error code
// and both payload words. The happy path rides beside them.
const DRIVER = `
import "ndarray/array";
import "ndarray/storage";

fn codeOf(r: Result[array.NdArray[f32], storage.NdError], mut sink: Array[i32]) -> i32 {
  match r {
    Err(e) => {
      match e {
        storage.NdError.BadShape(a, b) => { sink[0] = sink[0] + 1; sink[1] = a; sink[2] = sink[2] + b; },
        storage.NdError.SizeMismatch(a, b) => { sink[0] = sink[0] + 2; sink[1] = sink[1] + a; sink[2] = b; },
        _ => { sink[0] = sink[0] + 999; },
      }
      return 0;
    },
    Ok(m) => {
      let cs = match array.cellsOf(m) { Ok(cs2) => cs2, Err(_) => return 1 };
      sink[3] = sink[3] + cs.len();
      return 0;
    },
  }
}

fn main() -> i64 {
  let mut sink: Array[i32] = Array.new(4, 0);
  // rank above the cap: BadShape(rank, 8)
  let big: Array[i32] = [1, 1, 1, 1, 1, 1, 1, 1, 1];
  let data9: Array[f32] = Array.new(9, 1.0);
  if codeOf(array.from[f32](data9, big), sink) == 1 { return 1; }
  // negative dimension: BadShape(k, d)
  let neg: Array[i32] = [4, -2];
  let data0: Array[f32] = Array.new(0, 1.0);
  if codeOf(array.from[f32](data0, neg), sink) == 1 { return 1; }
  // overflowing product: BadShape(k, n)
  let over: Array[i32] = [2147483647, 2147483647];
  if codeOf(array.from[f32](data0, over), sink) == 1 { return 1; }
  // size mismatch: SizeMismatch(slots, len)
  let shape: Array[i32] = [8];
  let data4: Array[f32] = Array.new(4, 1.0);
  if codeOf(array.from[f32](data4, shape), sink) == 1 { return 1; }
  // zero axis: the empty handle, cells 0
  let zero: Array[i32] = [0];
  if codeOf(array.from[f32](data0, zero), sink) == 1 { return 1; }
  // the happy path, cells 8
  let data8: Array[f32] = Array.new(8, 1.0);
  if codeOf(array.from[f32](data8, shape), sink) == 1 { return 1; }
  return (sink[0] as i64) * 1000000000 + (sink[1] as i64) * 1000000 + (sink[2] as i64) * 1000 + (sink[3] as i64);
}
`;

async function runWith(scopes) {
  const project = compiler.compileProject(DRIVER, {
    path: "/arrayfrom-ref-ab/driver.rho",
    scopes,
    resolve: diskResolver(),
  });
  const result = project.result;
  if (!result.ok || !result.wasm) {
    throw new Error(
      "driver failed to compile: " +
        (result.diagnostics ?? []).filter((d) => d.severity === "error").map((d) => d.message).join("; "),
    );
  }
  const instance = await compiler.instantiateRho(result.wasm.slice(), () => {});
  const ck = BigInt.asIntN(64, instance.exports.main()).toString();
  const live = instance.exports.__rho_live_objects();
  return { ck, live };
}

const shadowDir = buildShadowTree();
try {
  const before = await runWith(scopesFor(shadowDir));
  const after = await runWith(scopesFor(join(ROOT, UNIT_DIR)));
  console.log("before (master spelling):", JSON.stringify(before));
  console.log("after  (worktree spelling):", JSON.stringify(after));
  console.log("identical:", before.ck === after.ck && before.live === 0 && after.live === 0);
} finally {
  rmSync(dirname(shadowDir), { recursive: true, force: true });
}
