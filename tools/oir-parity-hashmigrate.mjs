/**
 * The recorded oracle face's hash-column migration: re-derive every row's
 * `wasmSha` under the NORMALIZED display-path law
 * (tools/oir-parity.mjs's `normalizedModuleHash`) off the current tree's
 * compiles, patching ONLY that column.
 *
 * Why a migration exists: the face's hash column predates the law in two
 * ways at once. (1) The raw hashes pinned the display path's spelling — the
 * 2026-12-30 checkout-path artifact
 * (lab/results/oir-nonebytes-checkout-path-2026-12-30.json): a
 * trap-record-carrying module embeds the compile's display path, so the
 * recorded hashes could never bind from a checkout whose absolute path
 * differs from the recording one's. (2) The wave's library-source re-spells
 * (packages/std/src/math.rho, packages/rho-libs/kernels/src/*,
 * packages/rho-libs/ndarray/src/numeric.rho) legitimately moved the
 * none-level bytes of every corpus row importing them — the face's hashes
 * for those rows are stale regardless of the checkout; the wave's behavior
 * probe answered the recorded observables 117/117, so only the hash column
 * moved.
 *
 * The law of this migration: the observable columns (stdout/stderr digests,
 * exit statuses, trap shapes, `__rho_live_objects` counts, wasmtime faces)
 * are the RECORDING RUN's and ride untouched — the differential gate
 * re-verifies them live on its next sweep. The hash column re-derives by
 * re-running each recorded row's compile (the harness's own corpus walker,
 * the same entry shapes, both SIMD axes) through `normalizedModuleHash` —
 * the one canonical transformation, both sides. A row whose compile now
 * refuses where the face recorded a module is a loud failure: a migration
 * never papers over a compile regression.
 *
 * One-time per face; run:
 *
 *   node tools/oir-parity-hashmigrate.mjs lab/results/oir-baseline-<date>.json
 *
 * The file is rewritten in place with a `hashLaw` field naming the
 * migration; run it under the memory-bounded runner (it compiles the whole
 * corpus twice over — the differential leg's compile half).
 */

import { readFileSync, writeFileSync } from "node:fs";
import { differentialCorpus, normalizedModuleHash, SIMD_OFF_BUILD } from "./oir-parity.mjs";

const baselinePath = process.argv[2];
if (!baselinePath) {
  console.error("oir-parity-hashmigrate: pass the baseline file's path");
  process.exit(2);
}

const baseline = JSON.parse(readFileSync(baselinePath, "utf8"));
const rows = baseline.rows ?? {};
const entries = new Map(differentialCorpus().map((e) => [e.label, e]));

let patched = 0;
let unchanged = 0;
let skipped = 0;
const missing = [];
const refused = [];

for (const [key, row] of Object.entries(rows)) {
  if (row.wasmSha === undefined) {
    skipped++; // a compile-face row (simd-refused / unbind / no-main / compile-error): no module to hash
    continue;
  }
  const bar = key.lastIndexOf("|");
  const label = key.slice(0, bar);
  const simd = key.slice(bar + 1);
  const entry = entries.get(label);
  if (entry === undefined) {
    missing.push(key);
    continue;
  }
  if (entry.displayPath === undefined) {
    missing.push(`${key} (the entry carries no displayPath)`);
    continue;
  }
  const r = entry.compile(simd === "off" ? SIMD_OFF_BUILD : undefined);
  if (!r.ok) {
    refused.push(`${key}: ${r.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("; ").slice(0, 200)}`);
    continue;
  }
  const sha = normalizedModuleHash(r.wasm, entry.displayPath);
  if (sha !== row.wasmSha) {
    row.wasmSha = sha;
    patched++;
  } else {
    unchanged++;
  }
}

if (missing.length > 0 || refused.length > 0) {
  console.error(`oir-parity-hashmigrate: refusing to write a migrated face off a broken walk —`);
  for (const m of missing) console.error(`  MISSING ${m}`);
  for (const r of refused) console.error(`  REFUSED ${r}`);
  process.exit(1);
}

baseline.hashLaw = {
  law: "the module-hash column is the NORMALIZED display-path law (tools/oir-parity.mjs's normalizedModuleHash): the compile's display path is masked to a stable placeholder before the digest, applied identically to the recorded face and the live compile, so the face binds from any checkout spelling",
  migrated: new Date().toISOString().slice(0, 10),
  runner: `node tools/oir-parity-hashmigrate.mjs ${baselinePath}`,
  whatMoved: "only the wasmSha column, re-derived off the current tree's compiles through the harness's own corpus walker; the observable columns (stdout/stderr digests, statuses, trap shapes, __rho_live_objects, wasmtime faces) are the recording run's, untouched — the differential gate re-verifies them live on its next sweep. The wave's library-source re-spells (std/math, rho-libs kernels, ndarray/numeric) had legitimately moved the none-level bytes of the library-importing rows; this re-derivation carries them",
  rows: { patched, unchanged, skippedNoModule: skipped, total: Object.keys(rows).length },
};

writeFileSync(baselinePath, JSON.stringify(baseline, null, 1) + "\n");
console.log(
  `oir-parity-hashmigrate: ${baselinePath} — ${patched} rows re-derived under the normalized law, ${unchanged} already equal, ${skipped} compile-face rows skipped (no module), ${Object.keys(rows).length} total`,
);
