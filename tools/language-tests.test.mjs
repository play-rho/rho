import { describe, it } from "node:test";
import { repoDependencyTable } from "./package-catalog.mjs";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  compileProject,
  format,
  instantiateRho,
  MAP_MUTATED_TRAP_MESSAGE,
  rhoClockGroupFor,
  TRAP_KIND_INDEX_OOB,
  TRAP_KIND_MAP_MUTATED,
  TRAP_RECORD_ADDR,
} from "../packages/compiler/dist/src/index.js";
import { diskResolver } from "./import-resolver.mjs";

const TESTS_DIR = fileURLToPath(new URL("../tests/language/", import.meta.url));

/**
 * `tests/language/*.test.rho` — ordinary rho programs whose `std/test` checks
 * pin language laws through the real pipeline (compile, run, leak check),
 * beside the example pins the `tests/examples/` leg carries. This leg is
 * their fast-suite wiring — the same files `rho test tests/language` runs —
 * compiled here with the builtin `std` dependency and held to three laws:
 * every check passes (a suite's `main` answers `test.exitCode`, 0 only
 * when every check passed), the run leaks nothing, and the source is in
 * canonical format. Expectations live in the code, never in a comment.
 */

function listTestFiles(dir) {
  return readdirSync(dir)
    .filter((name) => name.endsWith(".test.rho"))
    .sort();
}

/**
 * The disk resolver the CLI compiles with (tools/import-resolver.mjs): the
 * module law's answer — a located source for a file module, the whole
 * directory module for an entry probe.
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
  // suite declares the clock externs, stdin reads end of input, and stdout
  // goes nowhere — the suites print their own lines.
  const clock = rhoClockGroupFor(compiled.result.wasm);
  const opts = clock === undefined ? undefined : { imports: clock };
  const instance = await instantiateRho(compiled.result.wasm.slice(), () => {}, () => null, opts);
  const result = instance.exports.main();
  const live = instance.exports.__rho_live_objects();
  return { source, result, live };
}

describe("language test suites (tests/language/*.test.rho)", () => {
  const files = listTestFiles(TESTS_DIR);

  it("has the law suites to run", () => {
    assert.ok(files.length >= 2, `expected the language-law suites, found ${files.length}`);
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

/**
 * `tests/language/typed-load-trap-record.rho` — the typed scalar loads and
 * stores' trap records, held from the Node side the same way the trap-record
 * fixture (tests/examples/trap-record.rho) is: a trap ends the run, so the
 * trapping calls cannot sit inside a suite. The fixture exports one trapping
 * function per access — each over a fresh 16-byte buffer, each offset one
 * byte past its width's last legal byte — and one boundary-exact function
 * per width family, whose answer rides the fill byte 7.
 */

const TRAP_FIXTURE = "typed-load-trap-record.rho";

/** Every trapping export with the byte offset its access names. */
const TRAP_ROWS = [
  ["trapLoadI8", 16],
  ["trapLoadU8", 16],
  ["trapLoadI16", 15],
  ["trapLoadU16", 15],
  ["trapLoadI32", 13],
  ["trapLoadU32", 13],
  ["trapLoadI64", 9],
  ["trapLoadF32", 13],
  ["trapLoadF64", 9],
  ["trapStoreI8", 16],
  ["trapStoreU8", 16],
  ["trapStoreI16", 15],
  ["trapStoreU16", 15],
  ["trapStoreI32", 13],
  ["trapStoreU32", 13],
  ["trapStoreI64", 9],
  ["trapStoreF32", 13],
  ["trapStoreF64", 9],
];

function trapRecordFields(instance) {
  const view = new DataView(instance.exports.memory.buffer);
  return {
    kind: view.getUint32(TRAP_RECORD_ADDR, true),
    index: view.getUint32(TRAP_RECORD_ADDR + 4, true),
    length: view.getUint32(TRAP_RECORD_ADDR + 8, true),
  };
}

describe("typed scalar loads and stores' trap records (tests/language/typed-load-trap-record.rho)", () => {
  it("has the eighteen-access fixture to compile", () => {
    const source = readFileSync(join(TESTS_DIR, TRAP_FIXTURE), "utf8");
    assert.ok(source.includes("trapLoadI8"), "the fixture's trapping exports went missing");
    assert.equal(format(source), source, "the fixture must be in canonical format");
  });

  it("every width crossing the buffer's end traps with the record naming the offset and the length", async () => {
    const source = readFileSync(join(TESTS_DIR, TRAP_FIXTURE), "utf8");
    const suiteDir = TESTS_DIR.replace(/[/\\]+$/, "");
    const compiled = compileProject(source, {
      path: join(TESTS_DIR, TRAP_FIXTURE),
      resolve: resolveImport,
      scopes: [{ dir: suiteDir, dependencies: repoDependencyTable() }],
    });
    assert.equal(
      compiled.result.ok,
      true,
      `compile failed:\n${compiled.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
    );
    const instance = await instantiateRho(compiled.result.wasm.slice());
    let livePerTrap = 0;
    let trappedCount = 0;
    for (const [name, offset] of TRAP_ROWS) {
      const fn = instance.exports[name];
      assert.ok(typeof fn === "function", `${name} must export from the fixture`);
      let trapped = false;
      try {
        fn();
      } catch (e) {
        trapped = true;
        assert.ok(e instanceof WebAssembly.RuntimeError, `${name} must trap, not refuse: ${e}`);
      }
      assert.ok(trapped, `${name} at offset ${offset} must trap`);
      trappedCount += 1;
      const record = trapRecordFields(instance);
      assert.equal(record.kind, TRAP_KIND_INDEX_OOB, `${name}: the record names index out of bounds`);
      assert.equal(record.index, offset, `${name}: the record's index names the byte offset`);
      assert.equal(record.length, 16, `${name}: the record's length names the buffer's length`);
      // A trapped call cannot run its epilogue drops, so the buffer it
      // built strands — predictably one allocation per trap, never more
      // (the same law reliability.test.mjs pins for the indexing traps).
      const live = instance.exports.__rho_live_objects();
      if (livePerTrap === 0) {
        livePerTrap = live;
        assert.ok(livePerTrap > 0, "the aborted call's buffer must be counted");
      } else {
        assert.equal(live, livePerTrap * trappedCount, `live objects after ${name}`);
      }
    }
    assert.equal(TRAP_ROWS.length, 18, "the whole eighteen-access family must ride this leg");
  });

  it("every width ending exactly at the last byte answers, the stores' bytes reading back", async () => {
    const source = readFileSync(join(TESTS_DIR, TRAP_FIXTURE), "utf8");
    const suiteDir = TESTS_DIR.replace(/[/\\]+$/, "");
    const compiled = compileProject(source, {
      path: join(TESTS_DIR, TRAP_FIXTURE),
      resolve: resolveImport,
      scopes: [{ dir: suiteDir, dependencies: repoDependencyTable() }],
    });
    assert.equal(compiled.result.ok, true, "compile failed");
    const instance = await instantiateRho(compiled.result.wasm.slice());
    const sevenI16 = 0x0707;
    const sevenI32 = 0x07070707;
    const sevenI64 = 0x0707070707070707n;
    assert.equal(instance.exports.cleanLoadI8At15(), 7, "loadI8 at the last byte");
    assert.equal(instance.exports.cleanLoadU8At15(), 7, "loadU8 at the last byte");
    assert.equal(instance.exports.cleanLoadI16At14(), sevenI16, "loadI16 ending at the last byte");
    assert.equal(instance.exports.cleanLoadI32At12(), sevenI32, "loadI32 ending at the last byte");
    assert.equal(
      BigInt(instance.exports.cleanLoadI64At8()),
      sevenI64,
      "loadI64 ending at the last byte",
    );
    assert.equal(instance.exports.cleanLoadF32At12(), 0.5, "storeF32 then loadF32 at the last group");
    assert.equal(instance.exports.cleanLoadF64At8(), 1.5, "storeF64 then loadF64 at the last group");
    assert.equal(instance.exports.cleanStoreI16At14(), -2, "storeI16's sign-extended read-back");
    assert.equal(instance.exports.cleanStoreU8At15(), 154, "storeU8's zero-extended read-back");
    assert.equal(
      BigInt(instance.exports.cleanStoreI64At8()),
      5000000000n,
      "storeI64's wide read-back",
    );
    assert.equal(
      instance.exports.__rho_live_objects(),
      0,
      "the clean rows' buffers die before the answers come back",
    );
  });
});

/**
 * `tests/language/map-mutated-trap-record.rho` — the one-mutability
 * fail-fast law's trap records, held from the Node side the same way the
 * typed-load fixture above is. A for loop over a Map or Set traps with
 * kind TRAP_KIND_MAP_MUTATED when the body structurally mutates the
 * table, the record's index naming the recorded generation and its length
 * naming the counter the check read; the excused operations never trip.
 */

const MUTATION_FIXTURE = "map-mutated-trap-record.rho";

/** Every trapping export with its (generation, counter) record pair. */
const MUTATION_ROWS = [
  ["mapInsertDuringWalk", 2, 3],
  ["mapRemoveDuringWalk", 2, 3],
  ["setAddDuringWalk", 2, 3],
  ["setRemoveDuringWalk", 2, 3],
];

/** The excused rows and the walk sum they must answer. */
const EXCUSED_ROWS = [
  ["mapReSetDuringWalk", 3],
  ["mapRemoveAbsentDuringWalk", 3],
  ["setAddExistingDuringWalk", 2],
  ["mutateAfterWalk", 6],
];

async function compileMutationFixture() {
  const source = readFileSync(join(TESTS_DIR, MUTATION_FIXTURE), "utf8");
  assert.equal(format(source), source, "the fixture must be in canonical format");
  const suiteDir = TESTS_DIR.replace(/[/\\]+$/, "");
  const compiled = compileProject(source, {
    path: join(TESTS_DIR, MUTATION_FIXTURE),
    resolve: resolveImport,
    scopes: [{ dir: suiteDir, dependencies: repoDependencyTable() }],
  });
  assert.equal(
    compiled.result.ok,
    true,
    `compile failed:\n${compiled.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  return instantiateRho(compiled.result.wasm.slice());
}

describe("the one-mutability fail-fast law's trap records (tests/language/map-mutated-trap-record.rho)", () => {
  it("every structural mutation inside a walk traps with the map-changed record naming both generations", async () => {
    const instance = await compileMutationFixture();
    for (const [name, generation, counter] of MUTATION_ROWS) {
      const fn = instance.exports[name];
      assert.ok(typeof fn === "function", `${name} must export from the fixture`);
      let trapped = false;
      try {
        fn();
      } catch (e) {
        trapped = true;
        assert.ok(e instanceof WebAssembly.RuntimeError, `${name} must trap, not refuse: ${e}`);
      }
      assert.ok(trapped, `${name} during the walk must trap`);
      const record = trapRecordFields(instance);
      assert.equal(record.kind, TRAP_KIND_MAP_MUTATED, `${name}: the record names the map-changed law`);
      assert.equal(record.index, generation, `${name}: the record's index names the recorded generation`);
      assert.equal(record.length, counter, `${name}: the record's length names the counter the check read`);
      const view = new DataView(instance.exports.memory.buffer);
      const msgPtr = view.getUint32(TRAP_RECORD_ADDR + 16, true);
      const msgLen = view.getUint32(TRAP_RECORD_ADDR + 20, true);
      const message = new TextDecoder().decode(new Uint8Array(instance.exports.memory.buffer, msgPtr, msgLen));
      assert.equal(message, MAP_MUTATED_TRAP_MESSAGE, `${name}: the record carries the fixed map-changed message`);
    }
    assert.equal(MUTATION_ROWS.length, 4, "all four structural mutations must ride this leg");
  });

  it("the excused operations never trip the walk, and the walk answers its whole sum", async () => {
    const instance = await compileMutationFixture();
    for (const [name, want] of EXCUSED_ROWS) {
      const fn = instance.exports[name];
      assert.ok(typeof fn === "function", `${name} must export from the fixture`);
      assert.equal(fn(), want, `${name} completes the walk with its whole sum`);
    }
    assert.equal(
      instance.exports.__rho_live_objects(),
      0,
      "the excused rows' tables die before the answers come back",
    );
  });
});
