// Focused hyphen A/B: hyphenate call counts 100..2000, both variants.
import { compileProject } from "../../packages/compiler/dist/src/index.js";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir, loadavg } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";

const ROOT = "/Users/ning/Developer/play-rho/worktrees/consts57";
const BEFORE = readFileSync(join(ROOT, "lab/stdalg/before-hyphen.rho"), "utf8");
const tmp = mkdtempSync(join(tmpdir(), "rho-hy-ab-"));

const KERNEL = `import "graphics/hyphen";
fn main() -> i32 {
  let parts = ["hyphenation", "extraordinary", "development", "documentation", "wonderful", "beautiful", "language", "typography", "algorithm", "Constantinopolitan"];
  let mut total = 0;
  let mut i = 0;
  while i < {{N}} {
    for w in parts {
      total += hyphen.hyphenate(w).len();
    }
    i += 1;
  }
  if total <= 0 { 1 } else { 0 }
}
`;

const programs = [];
for (const n of [100, 500, 2000]) {
  const file = join(tmp, `hy-n${n}.rho`);
  writeFileSync(file, KERNEL.replaceAll("{{N}}", String(n)));
  programs.push({ name: `hy-n${n}`, file });
}

function resolveFor(variant) {
  return (path, importingFile) => {
    if (path === "graphics/hyphen" || path === "graphics/hyphen.rho") {
      return variant === "before" ? BEFORE : readFileSync(join(ROOT, "packages/rho-libs/graphics/src/hyphen.rho"), "utf8");
    }
    const p = path.endsWith(".rho") ? path : `${path}.rho`;
    for (const base of [join(ROOT, "packages", "std", "src"), join(ROOT, "packages", "rho-libs")]) {
      try {
        return readFileSync(join(base, p), "utf8");
      } catch {}
    }
    try {
      return readFileSync(resolve(resolve(importingFile, ".."), p), "utf8");
    } catch {
      return null;
    }
  };
}

const compiled = new Map();
for (const variant of ["before", "after"]) {
  for (const p of programs) {
    const pc = compileProject(readFileSync(p.file, "utf8"), { path: p.file, resolve: resolveFor(variant) });
    if (!pc.result.ok) {
      console.log(`COMPILE FAILED ${p.name}-${variant}: ${pc.result.diagnostics[0]?.message}`);
      process.exit(1);
    }
    compiled.set(`${p.name}-${variant}`, pc.result.wasm);
  }
}

const IMPORTS = {
  wasi_snapshot_preview1: { fd_write: () => 0, proc_exit: () => undefined },
  rho: { oom: () => { throw new Error("out of memory"); } },
};
async function runOnce(name) {
  const t0 = performance.now();
  const { instance } = await WebAssembly.instantiate(compiled.get(name).slice(), IMPORTS);
  const ret = instance.exports.main();
  const elapsed = performance.now() - t0;
  const live = instance.exports.__rho_live_objects();
  return { ret, elapsed, live };
}
const names = [...compiled.keys()];
const best = new Map(names.map((n) => [n, Infinity]));
for (const n of names) for (let i = 0; i < 2; i++) await runOnce(n);
for (let pass = 0; pass < 8; pass++) {
  for (const n of names) {
    const r = await runOnce(n);
    if (r.elapsed < best.get(n)) best.set(n, r.elapsed);
    if (r.ret !== 0 || r.live !== 0) {
      console.log(`LAW FAIL ${n}: ret=${r.ret} live=${r.live}`);
      process.exit(1);
    }
  }
}
console.log(`load ${loadavg()[0].toFixed(1)}`);
for (const p of programs) {
  const b = best.get(`${p.name}-before`);
  const a = best.get(`${p.name}-after`);
  console.log(`${p.name}: before ${b.toFixed(2)} ms, after ${a.toFixed(2)} ms, ratio ${(b / a).toFixed(2)}x`);
}
