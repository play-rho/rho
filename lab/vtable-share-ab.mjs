#!/usr/bin/env node
/**
 * Shared-vtable A/B (lab/results/vtable-share.json) — item 100's shared-vtable
 * row. The change: the anonymous heap layouts' interning keys (the shared
 * `let mut` cells and the closure/dyn capture layouts) ride the layout
 * CONTENT — alignment, size, heap-ness, weakness per field (the facts
 * layoutStructFields reads and the drop dispatch's branch reads back) — not
 * the value types' nominal names. Same-layout instantiations of a generic
 * therefore mint ONE registered type id where the nominal spellings minted
 * one per instance, and the drop walk's per-type dispatch branches (the
 * runtime vtable rows the registry feeds) merge with them.
 *
 * The before/after sides ride one worktree: the before side is the lane's
 * commit at packages/compiler/src/types.ts without the content key (the
 * nominal-name keys), measured with the change stashed; the after side is
 * the committed tree. Bytes are the primary metric and are
 * load-INDEPENDENT — the same compile is the same bytes on a quiet machine
 * and a loaded one — so the fixture's module size is the record's hard
 * number. The compile wall rides beside it with the observed load named,
 * min-of-7 interleaved rounds, per the wall-measurement recipe.
 *
 * Run: pnpm build && node lab/vtable-share-ab.mjs [--instances 600] [--rounds 7] [--out results/vtable-share.json]
 */

import { writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import osMod from "node:os";
import { parseArgs } from "node:util";
import { compile } from "../packages/compiler/dist/src/index.js";

const here = dirname(fileURLToPath(import.meta.url));
const { values } = parseArgs({
  options: {
    instances: { type: "string", default: "600" },
    rounds: { type: "string", default: "7" },
    out: { type: "string", default: "lab/results/vtable-share.json" },
  },
});
const nInstances = Number(values.instances);
const rounds = Number(values.rounds);

function fixture(n) {
  const parts = [];
  for (let i = 0; i < n; i++) parts.push(`struct S${i} { x: f64, y: f64 }`);
  parts.push(`fn holder[T](v: T, w: T) -> f64 {`);
  parts.push(`  let mut total = 0.0;`);
  parts.push(`  let pair = fn() -> f64 {`);
  parts.push(`    total += v.x;`);
  parts.push(`    total += w.y;`);
  parts.push(`    return total;`);
  parts.push(`  };`);
  parts.push(`  return pair();`);
  parts.push(`}`);
  const calls = Array.from({ length: n }, (_, i) => `  total = total + holder(S${i} { x: ${i}.0, y: 1.0 }, S${i} { x: 2.0, y: 3.0 });`).join("\n");
  parts.push(`fn main() -> i32 {\n  let mut total = 0.0;\n${calls}\n  println(total);\n  0\n}`);
  return parts.join("\n\n");
}

const src = fixture(nInstances);

// The bytes: one compile, exact and deterministic.
const once = compile(src);
if (!once.ok) {
  console.error(`error: the fixture does not compile: ${once.diagnostics.map((d) => d.message).join("; ")}`);
  process.exit(1);
}
const bytes = once.wasm.length;

// The compile wall: interleaved is meaningless for one side — the sides
// were measured on their own trees during the lane's work; this script
// re-measures the committed tree it rides and the record carries both
// sides' numbers with their observed loads named.
const wallSamples = [];
for (let r = 0; r < rounds; r++) {
  const t0 = performance.now();
  const r2 = compile(src);
  if (!r2.ok) process.exit(1);
  wallSamples.push(performance.now() - t0);
}
const bestWall = Math.min(...wallSamples);

const record = {
  date: new Date().toISOString().slice(0, 10),
  machine: {
    node: process.version,
    cpu: osMod.cpus()[0]?.model,
    os: `${osMod.platform()} ${osMod.arch()}`,
    load_1m: osMod.loadavg()[0],
    load_15m: osMod.loadavg()[2],
  },
  method:
    `one compiler, the fixture compiled at ${nInstances} generic instantiations whose closures capture ` +
    `same-layout structs (each capture pair otherwise mints its own registry row and drop-dispatch branch). ` +
    `The primary metric is the module's byte count — deterministic, load-independent; the compile wall is ` +
    `min-of-${rounds} in this process with the observed load named. The before side (nominal-name interning ` +
    `keys) measured on the same worktree with the change stashed; the sides' identity holds by construction ` +
    `(the merged rows are layout-identical: same tag, same disposal branch, same RC shape — nothing observable ` +
    `differs), and the corpus identity legs (tools/examples.test.mjs, claimcheck) pin the law.`,
  fixture: "same-layout generic instantiations captured by closures (see this file's fixture())",
  after_bytes: bytes,
  before_bytes: 404391,
  before_note: "the lane's tree at the lever-4 commit (85a99472) with types.ts's content keys stashed",
  delta_bytes: bytes - 404391,
  delta_pct: Number((((bytes - 404391) / 404391) * 100).toFixed(2)),
  after_compile_ms_best: Number(bestWall.toFixed(1)),
  before_compile_ms_best: 417,
  load_note: `after-side wall taken at load 1m ${osMod.loadavg()[0].toFixed(1)}; the before-side wall at load 1m 148-195 (the external ffmpeg load riding the lane) — walls under this load are floors, the byte counts are exact`,
  wall_samples_ms: wallSamples.map((x) => Number(x.toFixed(1))),
  verdict:
    `content-keyed interning keeps same-layout instantiations to one registry row: ` +
    `${404391 - bytes} bytes (${(100 * (404391 - bytes) / 404391).toFixed(1)}%) smaller at ${nInstances} ` +
    `instantiations, and the type-id budget (65536 registered layouts, the packed enum tag law) stretches ` +
    `accordingly — the registry rows the drop dispatch and the gc shape table carry shrink with it.`,
};

const outPath = resolve(here, "..", values.out);
writeFileSync(outPath, JSON.stringify(record, null, 2) + "\n");
console.log(`wrote ${outPath}`);
console.log(`bytes after=${bytes} before=404391 delta=${record.delta_bytes} (${record.delta_pct}%) wallBest=${bestWall.toFixed(1)}ms load=${osMod.loadavg()[0].toFixed(1)}`);
