import { describe, it } from "node:test";
import { repoDependencyTable } from "./package-catalog.mjs";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  compile,
  compileProject,
  format,
  instantiateRho,
  offsetToLineCol,
  rhoClockGroupFor,
  TRAP_KIND_INDEX_OOB,
  TRAP_RECORD_ADDR,
  trapState,
} from "../packages/compiler/dist/src/index.js";
import { diskResolver } from "./import-resolver.mjs";

const TESTS_DIR = fileURLToPath(new URL("../tests/examples/", import.meta.url));

/**
 * The real test suites for the showcased examples: `tests/examples/*.test.rho`,
 * ordinary rho programs whose `std/test` checks pin what the examples compute.
 * This leg is their fast-suite wiring — the same files `rho test tests/examples`
 * runs — compiled here with the builtin `std` dependency and held to three
 * laws: every check passes (a suite's `main` answers `test.exitCode`, 0 only
 * when every check passed), the run leaks nothing, and the source is in
 * canonical format.
 */

function listTestFiles(dir) {
  return readdirSync(dir)
    .filter((name) => name.endsWith(".test.rho"))
    .sort();
}

/**
 * The disk resolver the CLI compiles with (tools/import-resolver.mjs): the
 * module law's answer — a located source for a file module, the whole
 * directory module for an entry probe — resolved the way the CLI resolves
 * (an as-written candidate against the importing file's directory).
 */
const resolveImport = diskResolver();

async function runSuite(file) {
  const source = readFileSync(join(TESTS_DIR, file), "utf8");
  // The scope dir must spell the importing file's directory exactly as its
  // display path does — no trailing slash, or the `std` route never matches.
  const suiteDir = TESTS_DIR.replace(/[/\\]+$/, "");
  const compiled = compileProject(source, {
    path: join(TESTS_DIR, file),
    resolve: resolveImport,
    scopes: [{ dir: suiteDir, dependencies: repoDependencyTable() }],
    dependencyUnits: ["test"],
  });
  assert.equal(
    compiled.result.ok,
    true,
    `compile failed:\n${compiled.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  // The host plays the CLI here: the built-in rho_clock group binds when a
  // suite declares the clock externs (io-host does), stdin reads end of
  // input, and stdout goes nowhere — the suites print their own lines.
  const clock = rhoClockGroupFor(compiled.result.wasm);
  const opts = clock === undefined ? undefined : { imports: clock };
  const instance = await instantiateRho(compiled.result.wasm.slice(), () => {}, () => null, opts);
  const result = instance.exports.main();
  const live = instance.exports.__rho_live_objects();
  return { source, result, live };
}

describe("example test suites (tests/examples/*.test.rho)", () => {
  const files = listTestFiles(TESTS_DIR);

  it("has the themed suites to run", () => {
    assert.ok(files.length >= 10, `expected the themed suites, found ${files.length}`);
  });

  for (const file of files) {
    it(`${file}: every check passes, leaks nothing, is formatter-clean`, async () => {
      const { source, result, live } = await runSuite(file);
      assert.equal(result, 0, `${file}: test.exitCode must be 0 — a check failed`);
      assert.equal(live, 0, "__rho_live_objects() must be 0 after main() returns");
      assert.equal(
        format(source),
        source,
        `${file}: test suites must be in canonical format`,
      );
    });
  }
});

describe("the trap-record fixture (tests/examples/trap-record.rho)", () => {
  // The catalog's showcased programs all end clean, and a trap ends the
  // run — a deliberately trapping program cannot sit in examples/ under
  // the recorded-run law, and no rho-side suite can hold the record
  // either (the trap ends the suite's own run before any check reads).
  // So the fixture lives beside the pins it serves and this leg holds
  // its record: the failing read's own facts (kind, index, length, the
  // source offset naming the failing site), the progress lines printed
  // before the trap, and the leak law on both panic modes — the abort
  // build leaves the trapping frame's array unreleased (no pads exist),
  // the unwinding build's pads release it. A checked failure leaves the
  // host a complete failure report; this pin is that law's witness.
  const FIXTURE = join(TESTS_DIR, "trap-record.rho");

  async function trapOf(panic) {
    const source = readFileSync(FIXTURE, "utf8");
    const compiled = compile(source, { path: FIXTURE, build: { panic } });
    assert.equal(
      compiled.ok,
      true,
      `compile failed:\n${compiled.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
    );
    assert.equal(compiled.rcVerify?.ok, true, "RC balance verification failed");
    const stdout = { text: "" };
    const instance = await instantiateRho(compiled.wasm.slice(), (chunk, fd) => {
      if (fd === 1) stdout.text += chunk;
    });
    assert.throws(() => instance.exports.main(), WebAssembly.RuntimeError, "main must trap");
    const memory = instance.exports.memory;
    const view = new DataView(memory.buffer);
    return {
      source,
      stdout: stdout.text,
      kind: view.getUint32(TRAP_RECORD_ADDR, true),
      index: view.getInt32(TRAP_RECORD_ADDR + 4, true),
      length: view.getUint32(TRAP_RECORD_ADDR + 8, true),
      offset: view.getUint32(TRAP_RECORD_ADDR + 12, true),
      live: instance.exports.__rho_live_objects(),
    };
  }

  it("the failing read fills the located record and prints its progress first", async () => {
    const rec = await trapOf("unwind");
    assert.equal(rec.stdout, "count 4\n", "the progress line ran before the failing read");
    assert.equal(rec.kind, TRAP_KIND_INDEX_OOB);
    assert.equal(rec.index, 7, "the offending index");
    assert.equal(rec.length, 4, "the collection's length");
    assert.ok(rec.offset > 0, "the record locates the failing site");
    const loc = offsetToLineCol(rec.source, rec.offset);
    assert.equal(loc.line, rec.source.split("\n").findIndex((l) => l.includes("xs.get(e)")) + 1);
    assert.ok(rec.source.slice(rec.offset, rec.offset + 9).startsWith("xs.get(e)"), "the offset names the read");
  });

  it("the unwinding build releases the trapping frame; both modes leave the same record", async () => {
    const unwind = await trapOf("unwind");
    assert.equal(unwind.live, 0, "the pads released the array the trapping frame held");
    const abort = await trapOf("abort");
    assert.deepEqual(
      [abort.kind, abort.index, abort.length, abort.offset],
      [unwind.kind, unwind.index, unwind.length, unwind.offset],
      "the two panic modes leave the same record",
    );
  });

  it("the fixture is in canonical format", () => {
    const source = readFileSync(FIXTURE, "utf8");
    assert.equal(format(source), source, "the fixture must be formatter-clean like every showcased shape");
  });
});
