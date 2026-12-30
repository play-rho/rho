import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compile, instantiateRho } from "../src/index.js";

/**
 * The withLane chain's constant census pin — the interweave isolate's exact
 * shape held to byte-correct answers on both engines.
 *
 * The finding (lab/interweave-isolate, the record in
 * lab/results/interweave-ab.json's miscompileFinding): a zero-fill swizzle
 * index table spelled as an inline withLane chain feeding `swizzle` inside a
 * loop-containing function answered wrong bytes at every whole-group size on
 * BOTH engines, while the identical literal through a struct field or a
 * helper call — and the same chain in a loop-free function — answered
 * exactly. The disassembly showed the chains' value constants 2 and 3
 * reading locals nothing ever stored.
 *
 * The mechanism: the chains' value constants are pure scalar values, so the
 * GVN commons each distinct constant into one producer row — the swizzle
 * table's const 3 and the address math's `p * 3` constant are THE SAME row,
 * and likewise const 2 with the `at + 2` index adds. Loop strength reduction
 * then lawfully rewrote those address sites onto register accumulators and
 * its seeded DCE removed the dead index chains — and with them the shared
 * constant rows' last COUNTED read. The DCE's read census was a partial copy
 * of irwalk.ts's total enumeration: it had no case for the SIMD kinds, so a
 * `simdReplaceLane`'s src/value operands counted as zero reads. The census
 * therefore read the shared constant rows as unread exactly when a swizzle
 * reader existed, deleted the definitions, and left the chain's
 * `replace_lane` values reading never-stored slots — wasm zero-fills
 * unwritten locals, so every engine answered lane zero. The cure completes
 * the census to the total law (the SIMD, group, packed and keep-alive
 * kinds); the removable set itself is unchanged.
 *
 * The pins compile the isolate's committed sources (lab/interweave-isolate —
 * main.rho, the loop-free all-spellings reference; bisect.rho, the failing
 * arms) as single files — the programs import nothing; their names are core
 * builtins — and hold the EXACT printed lines: every SIMD arm must equal
 * the scalar walk's row on every window. The pre-cure compiler answers
 * `[...,3,10,17,3,10,17,...]` where these rows read `[...,45,52,59,66,73,80,...]`,
 * so any resurrection of the census hole reds here before a kernel can ship
 * the corruption. The same module bytes also run under wasmtime when it is
 * on PATH and must print identical stdout (the finding was engine-independent
 * by construction — an unwritten local is zero on every engine that honors
 * the wasm spec).
 */

const LAB_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../lab/interweave-isolate/src");

function compileOk(source: string, opt?: "none" | "size" | "speed"): Uint8Array {
  const result = compile(source, opt !== undefined ? { opt } : undefined);
  assert.equal(result.ok, true, `compile failed: ${result.diagnostics.map((d) => `${d.code}: ${d.message}`).join("; ")}`);
  assert.equal(result.rcVerify?.ok, true, "RC verify failed");
  return result.wasm!.slice();
}

async function runMain(wasm: Uint8Array): Promise<string> {
  let stdout = "";
  const instance = await instantiateRho(wasm, (chunk) => {
    stdout += chunk;
  });
  (instance.exports["main"] as () => number)();
  assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0, "leak: live objects at exit");
  return stdout;
}

// The reference engine: the same module bytes under wasmtime answer the same
// stdout (main exits 0, so the run's status pins the answer's exit relay too).
let wasmtimeBin: string | undefined;
try {
  if (spawnSync("wasmtime", ["--version"], { stdio: "ignore" }).status === 0) wasmtimeBin = "wasmtime";
} catch {
  // absent — the V8 legs carry the bytes, the pin names the engine law
}
async function runWasmtime(wasm: Uint8Array, expected: string, label: string): Promise<void> {
  if (wasmtimeBin === undefined) return;
  const dir = mkdtempSync(join(tmpdir(), "rho-withlane-census-"));
  const file = join(dir, "module.wasm");
  writeFileSync(file, wasm);
  try {
    const proc = spawnSync(wasmtimeBin, ["run", file], { encoding: "utf8", timeout: 60_000, maxBuffer: 16 * 1024 * 1024 });
    assert.equal(proc.status, 0, `wasmtime exited ${proc.status} (${label}):\n${proc.stderr}`);
    assert.equal(proc.stdout, expected, `wasmtime stdout diverged from this engine (${label})`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The isolate's committed sources, verbatim (the evidence the record names). */
const MAIN_SRC = readFileSync(join(LAB_DIR, "main.rho"), "utf8");
const BISECT_SRC = readFileSync(join(LAB_DIR, "bisect.rho"), "utf8");

/** The exact answers: the scalar walk's rows (the swizzle arms must match them
 * byte for byte — a wrong row here is the miscompile, never a formatting
 * drift, because the programs print the whole line in one spelling). */
const MAIN_EXPECTED = [
  "struct [0,0,0,1,0,0,2,0,0,3,0,0,4,0,0,5]",
  "local  [0,0,0,1,0,0,2,0,0,3,0,0,4,0,0,5]",
  "call   [0,0,0,1,0,0,2,0,0,3,0,0,4,0,0,5]",
  "contig [0,3,6,9,12,15,0,0,0,0,0,0,0,0,0,0]",
].join("\n");
const BISECT_EXPECTED = [
  "scalar w0  [3,10,17,24,31,38,45,52,59,66,73,80,87,94,101,108]",
  "armW0  w0  [3,10,17,24,31,38,45,52,59,66,73,80,87,94,101,108]",
  "armW01 w0  [3,10,17,24,31,38,45,52,59,66,73,80,87,94,101,108]",
  "armW01 w1  [115,122,129,136,143,150,157,164,171,178,185,192,199,206,213,220]",
  "armAll w0  [3,10,17,24,31,38,45,52,59,66,73,80,87,94,101,108]",
  "armAll w1  [115,122,129,136,143,150,157,164,171,178,185,192,199,206,213,220]",
  "armAll w2  [227,234,241,248,255,6,13,20,27,34,41,48,55,62,69,76]",
  "scalar w1  [115,122,129,136,143,150,157,164,171,178,185,192,199,206,213,220]",
  "scalar w2  [227,234,241,248,255,6,13,20,27,34,41,48,55,62,69,76]",
].join("\n");

describe("the withLane chain's constant census (the interweave isolate)", () => {
  it("main.rho's four spellings answer exactly at speed", async () => {
    const wasm = compileOk(MAIN_SRC);
    const stdout = await runMain(wasm);
    assert.equal(stdout.trimEnd(), MAIN_EXPECTED);
    await runWasmtime(wasm, `${MAIN_EXPECTED}\n`, "main.rho@speed");
  });

  it("bisect.rho's three-window arms answer the scalar rows at speed", async () => {
    const wasm = compileOk(BISECT_SRC);
    const stdout = await runMain(wasm);
    assert.equal(stdout.trimEnd(), BISECT_EXPECTED);
    await runWasmtime(wasm, `${BISECT_EXPECTED}\n`, "bisect.rho@speed");
  });

  it("the same answers hold at size and none (every level's pipeline stays byte-correct)", async () => {
    for (const opt of ["size", "none"] as const) {
      const main = await runMain(compileOk(MAIN_SRC, opt));
      assert.equal(main.trimEnd(), MAIN_EXPECTED, `main.rho at ${opt}`);
      const bisect = await runMain(compileOk(BISECT_SRC, opt));
      assert.equal(bisect.trimEnd(), BISECT_EXPECTED, `bisect.rho at ${opt}`);
    }
  });

  it("the struct-carried and helper-called shapes stay exact at every opt level (the clean shapes' law)", async () => {
    // The record's clean shapes: the same literal through a struct field or a
    // helper call compiled exactly even under the census hole — the arms ride
    // main.rho's pins above; this pin adds the size level for the pair.
    const wasm = compileOk(MAIN_SRC, "size");
    const stdout = await runMain(wasm);
    assert.equal(stdout.trimEnd(), MAIN_EXPECTED);
  });
});
