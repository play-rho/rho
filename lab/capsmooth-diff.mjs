/**
 * capsmooth differential: the observable face of the whole corpus, one
 * compiler build per invocation — compile every program (the wasmparity
 * corpus: examples, manifest projects, std drivers, the tests/ groups)
 * plus the perfscan match rungs whose optimization face the cap move
 * changes, run each module twice in-process on `rho run`'s own engine leg
 * (wasmparity's nodeLeg, verbatim), and record per program: exit status,
 * stdout sha256 + bytes, stderr sha256, the end class (returned / trap /
 * error), and the live-object count. Two runs per face make each program
 * its own determinism control; a program whose two runs disagree is
 * self-nondeterministic and excluded from the cross-face comparison (its
 * line says so, never a silent drop).
 *
 *   node lab/capsmooth-diff.mjs <out.json>
 *
 * Run once on the before face and once on the after face; the two JSONs
 * diff per label (status, stdout hash, stderr hash, live, ended). Every
 * heavy launch goes under tools/memwatch.py run.
 */

import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { collectCorpus, nodeLeg } from "../tools/wasmparity.mjs";
import { compile } from "../packages/compiler/dist/src/index.js";
import { performance } from "node:perf_hooks";

const outPath = process.argv[2];
if (outPath === undefined) {
  console.error("usage: node lab/capsmooth-diff.mjs <out.json>");
  process.exit(1);
}

function loopMatchSource(arms) {
  let src = `fn main() -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(7);
  let mut t = 0;
  let x = 0;
  let mut i = 0;
  let n = a.len();
  while i < n {
    t += match x {
`;
  for (let k = 0; k < arms; k++) {
    src += `      ${k} => ${k % 100 === 0 ? "a.get(i)" : "t"},\n`;
  }
  src += `      _ => 0,
    };
    i += 1;
  }
  t
}
`;
  return src;
}

const sha = (buf) => createHash("sha256").update(buf).digest("hex");

function compileInline(label, source) {
  const t0 = performance.now();
  const result = compile(source);
  const wallMs = Math.round((performance.now() - t0) * 10) / 10;
  return {
    label,
    compile() {
      return {
        ok: result.ok === true,
        wasm: result.wasm,
        diagnostics: result.diagnostics ?? [],
        wallMs,
        bailCensus: result.bailCensus ?? null,
      };
    },
  };
}

const programs = [...collectCorpus()];
for (const arms of [10000, 20000]) {
  programs.push(compileInline(`capsmooth/match-${arms}`, loopMatchSource(arms)));
}

const records = [];
let clockImporting = 0;
for (const entry of programs) {
  const rec = { label: entry.label };
  try {
    const c = entry.compile();
    rec.ok = c.ok;
    rec.compileWallMs = c.wallMs ?? null;
    rec.bailCensus = c.bailCensus ?? null;
    if (!c.ok) {
      rec.ended = "compile-error";
      records.push(rec);
      continue;
    }
    const imports = WebAssembly.Module.imports(new WebAssembly.Module(c.wasm));
    rec.clock = imports.some((i) => i.module === "rho" && i.name === "rho_clock");
    if (rec.clock) clockImporting++;
    const runs = [];
    for (let rep = 0; rep < 2; rep++) {
      const r = await nodeLeg(c.wasm);
      runs.push({
        ended: r.ended,
        status: r.status,
        stdoutSha: sha(r.stdout),
        stdoutBytes: r.stdout.length,
        stderrSha: sha(r.stderr),
        live: r.live ?? null,
        error: r.error ?? null,
      });
    }
    rec.runs = runs;
    rec.deterministic =
      runs[0].ended === runs[1].ended &&
      runs[0].status === runs[1].status &&
      runs[0].stdoutSha === runs[1].stdoutSha &&
      runs[0].stderrSha === runs[1].stderrSha &&
      runs[0].live === runs[1].live;
  } catch (err) {
    rec.ended = "probe-error";
    rec.error = String(err?.message ?? err).slice(0, 300);
  }
  records.push(rec);
}

writeFileSync(outPath, JSON.stringify({ date: new Date().toISOString(), clockImporting, total: records.length, records }, null, 1));
console.log(`capsmooth differential: ${records.length} programs (${clockImporting} clock-importing) -> ${outPath}`);
