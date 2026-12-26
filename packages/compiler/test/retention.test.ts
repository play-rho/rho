/**
 * The layout-memo retention pin: the checker's per-def layout memos
 * (`valueStructMembers`' and `inlineEnumMembers`') must die with their defs.
 *
 * Both memos are keyed by `StructDef`/`EnumDef` objects the checker
 * allocates fresh per compile, so their lifetime is the def's lifetime —
 * the memos are weak (WeakMap) precisely so a long-lived process (the LSP
 * server, the playground worker) does not pin every compile's struct and
 * enum layouts, and the type graphs those members reference, forever. The
 * failure shape this pin holds the line against: the memos silently
 * regressing to a strong module-level map, which retains each compile's
 * layout graphs forever — unbounded, process-lifetime growth no
 * per-document retention accounting sees, quietly clawing back the LSP
 * retention work.
 *
 * The shape: N distinct synthetic projects compile in ONE process. The
 * first window warms the process's one-time mass (module tables, JIT —
 * measured live, that mass plateaus by a few compiles in); the asserted
 * window is the steady tail, where a strong memo drifts by its per-compile
 * retained mass every compile and the weak memo stays at the
 * page-accounting noise floor.
 *
 * The measurement runs in a child process spawned with --expose-gc: the
 * suite's own process never forces collections, and the child's heap is
 * measured against nothing but itself. The pin skips with a named line
 * when the calibration kernel says the machine's clock is misbiased (the
 * wall-pin law — a loaded machine's gc'd heaps page-account differently,
 * and a shape pin must not manufacture a red from that).
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { calibrationReading } from "@play-rho/compiler/calibration";

/** Compiles per measured child: indices below WARMUP_COMPILES warm the
 * one-time mass, the rest are the asserted window. */
const N_COMPILES = 24;
const WARMUP_COMPILES = 10;

/** Struct/enum families per synthetic project: each lays out member lists
 * (the per-compile mass a strong memo would retain, ~a hundred KB). */
const FAMILIES = 30;

/** The asserted window's drift budget. Measured live on the quiet
 * reference machine: the weak memos drift ~8KB per compile in the steady
 * tail (noise), a strong-map regression ~100KB per compile (retained
 * graphs) — the budget sits over 2x above the noise and over 2x below the
 * regression across the window. */
const DRIFT_BUDGET_BYTES = 512 * 1024;

/** One synthetic project's source: fresh def names per compile index. */
function projectSource(i: number): string {
  const decls: string[] = [];
  for (let k = 0; k < FAMILIES; k++) {
    decls.push(`value struct V${i}_${k} { a: i32, b: i64, c: f64, d: i32 }`);
    decls.push(`value struct W${i}_${k} { p: V${i}_${k}, q: V${i}_${k}, m: i32 }`);
    decls.push(`enum E${i}_${k} { A(i32), B(V${i}_${k}, i64), C(W${i}_${k}), D }`);
  }
  const body: string[] = ["fn main() -> i32 {"];
  for (let k = 0; k < FAMILIES; k++) {
    body.push(`  let v${k} = V${i}_${k} { a: ${k}, b: ${k}, c: 1.0, d: ${k} };`);
    body.push(`  let w${k} = W${i}_${k} { p: v${k}, q: v${k}, m: ${k} };`);
    body.push(`  let e${k} = E${i}_${k}.B(v${k}, ${k});`);
  }
  const sum: string[] = [];
  for (let k = 0; k < FAMILIES; k++) sum.push(`w${k}.m`);
  body.push(`  return ${sum.join(" + ")};`);
  body.push("}");
  return [...decls, "", body.join("\n"), ""].join("\n");
}

/** The child's script: compile the projects one at a time, gc between,
 * and print the heaps as one RESULT line. The sources arrive on stdin as
 * one JSON array — argv carries only this script, whose size no longer
 * grows with the compile count. The argv transport the pin shipped with
 * embedded every source in the `-e` string, and Linux caps a single
 * execve argument at MAX_ARG_STRLEN (32 pages, 128KB): at 24 compiles the
 * embedded sources cross 200KB and the spawn fails with E2BIG before node
 * starts — every Linux runner, both node majors, deterministically (the
 * darwin reference machine has no such per-string cap, which is why the
 * pin was green locally and red only in CI). Stdin is a stream and has no
 * size cliff, so the measurement can grow with the pin's needs. */
function childScript(compilerUrl: string): string {
  return `
import { compile } from ${JSON.stringify(compilerUrl)};
const gc = globalThis.gc;
if (typeof gc !== "function") {
  console.error("child needs --expose-gc");
  process.exit(1);
}
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const sources = JSON.parse(Buffer.concat(chunks).toString("utf8"));
const settle = () => {
  gc(); gc();
  return new Promise((r) => setTimeout(r, 10)).then(() => { gc(); });
};
const heap = () => process.memoryUsage().heapUsed;
const heaps = [];
for (const text of sources) {
  const result = compile(text, {});
  if (!result.ok) {
    console.error("compile failed: " + result.diagnostics.map((d) => d.message).join("; "));
    process.exit(1);
  }
  await settle();
  heaps.push(heap());
}
process.stdout.write("RESULT:" + JSON.stringify({ heaps }));
process.exit(0);
`;
}

describe("layout memo retention: per-def layout memos die with their defs", () => {
  it("heap drift in the steady tail of many distinct compiles stays at the noise floor", async () => {
    const calibration = calibrationReading();
    if (calibration.verdict === "loaded") {
      const message =
        `machine uniformly slow (calibration kernel ${calibration.observedMs.toFixed(1)}ms vs its ` +
        `${calibration.referenceMs.toFixed(1)}ms quiet reference — ${calibration.ratio.toFixed(1)}x): the ` +
        `layout-memo retention pin skips rather than assert heap shape on a misbiased clock (a loaded ` +
        `machine's gc'd heaps page-account differently; RHO_WALLPINS=1 does not force this guard)`;
      console.log(`SKIP: ${message}`);
      return;
    }

    const compilerUrl = pathToFileURL(fileURLToPath(new URL("../src/index.js", import.meta.url))).href;
    const sources: string[] = [];
    for (let i = 0; i < N_COMPILES; i++) sources.push(projectSource(i));

    const stdout = await new Promise<string>((resolve, reject) => {
      const child = spawn(process.execPath, ["--expose-gc", "-e", childScript(compilerUrl)], {
        stdio: ["pipe", "pipe", "pipe"],
      });
      // The sources ride stdin; a write after an early child exit may EPIPE
      // — the close handler below reports the child's own failure text, so
      // the transport's error event must not surface as an unhandled one.
      child.stdin.on("error", () => {});
      child.stdin.end(JSON.stringify(sources));
      let out = "";
      let err = "";
      child.stdout.on("data", (chunk: Buffer) => {
        out += chunk.toString();
      });
      child.stderr.on("data", (chunk: Buffer) => {
        err += chunk.toString();
      });
      child.on("error", reject);
      child.on("close", (code) => {
        const at = out.indexOf("RESULT:");
        if (code !== 0 || at === -1) {
          reject(new Error(`measurement child failed (exit ${code}): ${err || out}`));
        } else {
          resolve(out.slice(at + "RESULT:".length).trim());
        }
      });
    });
    const { heaps } = JSON.parse(stdout) as { heaps: number[] };

    // The gate: the harness measured the full series (the child already
    // failed loudly if any compile went red).
    assert.equal(heaps.length, N_COMPILES, "the child reported fewer heaps than compiles");

    // The shape: after the warmup window, the heap must plateau. A strong
    // module-level memo retains each compile's layout graphs and the tail
    // drifts linearly; the weak memos let every compile's graphs die with
    // their defs and the tail stays at the noise floor.
    const drift = (heaps[N_COMPILES - 1] ?? 0) - (heaps[WARMUP_COMPILES - 1] ?? 0);
    const window = N_COMPILES - WARMUP_COMPILES;
    assert.ok(
      drift <= DRIFT_BUDGET_BYTES,
      `heap grew ${drift} bytes across the ${window} compiles after the ${WARMUP_COMPILES}-compile ` +
        `warmup (budget ${DRIFT_BUDGET_BYTES}) — a per-compile layout memo is retaining every ` +
        "compile's type graphs in the process instead of dying with its defs",
    );
  });
});
