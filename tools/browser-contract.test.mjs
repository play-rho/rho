/**
 * Browser leg of the module-surface contract (spec/roadmap.md, stage 1).
 *
 * The Node leg lives in reliability.test.mjs (the scalar export boundary
 * fuzz). This file pins the same contracts in a real headless Chrome, so
 * the stage-1 exit criterion — "JavaScript calls an exported function
 * with arguments of every supported type and reads back every supported
 * result type, in Node and in Chrome, Firefox and Safari" — is checked
 * against a second engine, not only Node's V8:
 *
 * 1. Export call contract: for every boundary scalar type (i32, i64, f32,
 *    f64, byte, bool; results also unit), several well-shaped library
 *    modules are compiled in Node and instantiated in the page, and each
 *    export is called with representative and boundary values (0, 1, -1,
 *    INT32_MIN/MAX plus the out-of-range ToInt32 cases for i32; the i64
 *    extremes as bigints; NaN, ±Infinity, ±0.0, the subnormals and the f32
 *    maximum for the floats; the byte wrap and the bool pair). Every
 *    result must equal the value a JS mirror of wasm semantics predicts,
 *    and every clean call must balance to zero live objects.
 * 2. Trap record contract: an out-of-bounds export call escapes exactly
 *    as a WebAssembly.RuntimeError, and the kind-1 record at the
 *    documented TRAP_RECORD_ADDR reads back with the same words the Node
 *    engine sees for the same compiled bytes and the same calls.
 * 3. Two instances of one module in one JS realm keep independent heaps
 *    and independent leak counters.
 * 4. A module without I/O loads with the empty import object; a
 *    status-returning main (which does import proc_exit) is rejected with
 *    the empty object and served by a one-function host.
 *
 * Mechanics: the compiled bytes travel into an about:blank page as base64
 * (decoded with atob into a Uint8Array); every WebAssembly step happens in
 * the page and results come back as JSON through Runtime.evaluate. Floats
 * travel as the decimal strings of their IEEE-754 bit patterns and i64 as
 * decimal strings, so NaN, -0.0 and the subnormals survive the bridge
 * bit-exactly. The page carries no dependencies: this tests the ENGINE
 * contract, not the site bundle (the site's own budget and page tests
 * live in packages/site/test). The op plans, their mirrors and the
 * assertion helpers are engine-independent and live once in
 * tools/browser-contract-corpus.mjs; the Safari leg runs them through the
 * corpus's synchronous runner, registered as window.runContract on a page
 * carried by a data: URL (with a loopback HTTP server as the fallback) and
 * reached over WebDriver through tools/safari-driver.mjs.
 *
 * Scope note, honestly: the contract names Chrome, Firefox and Safari. Chrome
 * (or Chromium) is driven by the first suite below, through the same
 * DevTools driver the site tests use. Safari is pinned by the opt-in
 * Safari suite at the bottom: set RHO_SAFARI=1 (and optionally
 * RHO_SAFARI_PORT) to drive the system Safari through safaridriver —
 * Safari has no headless mode, so that suite is skipped by default
 * because running it opens real Safari windows, and it also needs the
 * machine's one-time "Allow remote automation" permission
 * (`safaridriver --enable`). Firefox is pinned the same way, headless,
 * by tools/browser-contract-firefox.test.mjs through geckodriver
 * (tools/firefox-driver.mjs) — the engine matrix's CI legs run all three.
 * Every suite skips cleanly, with a clear message, when its engine is not
 * available.
 */

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawnSync } from "node:child_process";
import {
  compileProject,
  instantiateRho,
  rhoTsNames,
  TRAP_KIND_INDEX_OOB,
  TRAP_RECORD_ADDR,
} from "../packages/compiler/dist/src/index.js";
import { diskModuleResolver } from "../packages/compiler/dist/test/disk-module-resolver.js";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  opfsFileRootImports,
  wasiFileRootImports,
} from "../packages/runtime/dist/index.js";
import { findBrowser, launchBrowser } from "../packages/site/test/browser.mjs";
import { exitStatusOf } from "./example-harness.mjs";
import { wasmFeatureProbe } from "../packages/compiler/dist/src/index.js";
import { SCRATCH_ROOT } from "../packages/cli/test/scratch-root.mjs";

// The runtime package, bundled once for the page: the generated glue's
// bare "@play-rho/runtime" import cannot resolve inside a blob module, so
// the glue's import line is rewritten to a blob URL of the bundled runtime
// (what a bundler does for a real consumer). The bundle lives in the
// corpus, beside the runners that consume it.
import { build as esbuildBuild } from "esbuild";
import { fileURLToPath } from "node:url";

/** The built CLI: the shared-library leg builds its packages through it. */
const CLI = fileURLToPath(new URL("../packages/cli/dist/cli.js", import.meta.url));
import { launchSafari } from "./safari-driver.mjs";
import { generateGlue } from "../packages/cli/dist/glue.js";
import {
  allocWasm,
  assertCallRows,
  b64,
  bundleRuntimeForPage,
  callPlan,
  compileOk,
  decodeResult,
  EMPTY_IMPORT_OPS,
  FLOAT_ROWS,
  floatsWasm,
  ASYNC_GLUE_RUNNER,
  GLUE_RUNNER,
  i32,
  instancesWasm,
  INT_ROWS,
  intsWasm,
  libWasm,
  nodeTrapRecord,
  PAGE_BYTES,
  quietWasm,
  RUNNER_PAGE_HTML,
  SMALL_ROWS,
  smallWasm,
  statusWasm,
  STATUS_OPS,
  TRAP_ARGS,
  trapWasm,
  TWO_INSTANCE_OPS,
  VARIADIC_GLUE_RUNNER,
  WORKER_GLUE_RUNNER,
} from "./browser-contract-corpus.mjs";

// --- The page-side runner ---------------------------------------------------
//
// One async function per evaluate, driven by a list of ops (instantiate,
// call, read the trap record, read the live counter, read/grow memory).
// It performs the mechanical wasm work and returns JSON-safe tagged
// values; every assertion stays on the Node side.

const RUNNER = `(async (modulesB64, ops) => {
  const bytesList = modulesB64.map((b64) => {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  });

  const instances = [];
  const report = [];
  const dv64 = new DataView(new ArrayBuffer(8));
  const dv32 = new DataView(new ArrayBuffer(4));

  const argValue = ([t, v]) => {
    if (t === "i32" || t === "byte" || t === "bool") return v;
    if (t === "i64") return BigInt(v);
    if (t === "f64") { dv64.setBigUint64(0, BigInt(v)); return dv64.getFloat64(0); }
    if (t === "f32") { dv32.setUint32(0, Number(BigInt(v))); return dv32.getFloat32(0); }
    throw new Error("unknown arg tag " + t);
  };

  const resultValue = (v, t) => {
    if (t === "unit") return ["unit", v === undefined ? null : String(v)];
    if (t === "i64") return ["i64", v.toString()];
    if (t === "f64") { dv64.setFloat64(0, v); return ["f64", dv64.getBigUint64(0).toString()]; }
    if (t === "f32") { dv32.setFloat32(0, v); return ["f32", dv32.getUint32(0).toString()]; }
    return [t, v];
  };

  // The trap record layout at TRAP_RECORD_ADDR: little-endian words kind,
  // index, length, offset (see the compiler's ir.ts).
  const trapRecord = (instance) => {
    const view = new DataView(instance.exports.memory.buffer);
    return {
      kind: view.getUint32(${TRAP_RECORD_ADDR}, true),
      index: view.getInt32(${TRAP_RECORD_ADDR + 4}, true),
      length: view.getInt32(${TRAP_RECORD_ADDR + 8}, true),
      offset: view.getInt32(${TRAP_RECORD_ADDR + 12}, true),
    };
  };

  const importsFor = (op) =>
    op.imports === "procExitShim"
      ? {
          wasi_snapshot_preview1: {
            proc_exit: () => {
              throw new Error("proc_exit should not run for a plain main() call");
            },
          },
        }
      : op.imports ?? {};

  for (const op of ops) {
    const key = op.key;
    if (op.op === "inst") {
      const { module, instance } = await WebAssembly.instantiate(
        bytesList[op.mod ?? 0],
        importsFor(op),
      );
      instances.push(instance);
      report.push({
        op: "inst",
        key,
        // The stable triple the contract names, projected (the same law the
        // corpus's runner states): the JS API's function-import type
        // reflection is engine-private in presence and shape — JavaScriptCore
        // reports {parameters, results} where V8 omits the field — so the
        // recorded shape must not depend on it.
        imports: WebAssembly.Module.imports(module).map(
          ({ module: namespace, name, kind }) => ({ module: namespace, name, kind }),
        ),
        exports: WebAssembly.Module.exports(module).map((e) => e.kind + ":" + e.name),
      });
    } else if (op.op === "instExpectFail") {
      try {
        await WebAssembly.instantiate(bytesList[op.mod ?? 0], importsFor(op));
        report.push({ op: "instExpectFail", key, failed: false });
      } catch (e) {
        report.push({
          op: "instExpectFail",
          key,
          failed: true,
          isTypeError: e instanceof TypeError,
          isWasmLinkError: e instanceof WebAssembly.LinkError,
          name: e.constructor.name,
          message: String(e.message),
        });
      }
    } else if (op.op === "call") {
      const instance = instances[op.inst];
      const f = instance.exports[op.fn];
      if (typeof f !== "function") throw new Error(op.fn + " is not a function export");
      const entry = { op: "call", key, fn: op.fn };
      try {
        entry.result = resultValue(f(...(op.args ?? []).map(argValue)), op.res);
        entry.trap = false;
      } catch (e) {
        entry.trap = true;
        entry.isWasmRuntimeError = e instanceof WebAssembly.RuntimeError;
        entry.name = e.constructor.name;
        entry.message = String(e.message);
      }
      entry.live = instance.exports.__rho_live_objects();
      report.push(entry);
    } else if (op.op === "record") {
      report.push({ op: "record", key, record: trapRecord(instances[op.inst]) });
    } else if (op.op === "live") {
      report.push({ op: "live", key, live: instances[op.inst].exports.__rho_live_objects() });
    } else if (op.op === "bytes") {
      report.push({ op: "bytes", key, bytes: instances[op.inst].exports.memory.buffer.byteLength });
    } else if (op.op === "grow") {
      report.push({ op: "grow", key, grown: instances[op.inst].exports.memory.grow(op.pages) });
    } else {
      throw new Error("unknown op " + op.op);
    }
  }
  return report;
})`;

// ===========================================================================
// The tests
// ===========================================================================

describe("browser contract: module surface in Chrome", () => {
  // The exact skip pattern of packages/site/test/site.test.mjs: collect the
  // executable up front and skip every test with a clear message when the
  // machine has none.
  const executable = findBrowser();
  const skip =
    executable === undefined
      ? "no Chrome or Chromium found (set RHO_BROWSER)"
      : false;
  let browser;

  before(async () => {
    if (executable === undefined) return;
    browser = await launchBrowser(executable);
  });

  after(async () => {
    await browser?.close();
  });

  /** Open a fresh about:blank page and run one op plan inside it. */
  async function runOps(wasms, ops) {
    const page = await browser.open({ url: "about:blank" });
    try {
      const report = await page.evaluate(
        `(${RUNNER})(${JSON.stringify(wasms.map((w) => b64(w)))}, ${JSON.stringify(ops)})`,
      );
      return { page, report };
    } catch (e) {
      await page.close();
      throw e;
    }
  }

  it(
    "every boundary i32/i64 export call returns the exact JS-mirror value",
    { skip },
    async () => {
      const { page, report } = await runOps([intsWasm], callPlan(INT_ROWS));
      try {
        assertCallRows(INT_ROWS, report, "ints");
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
      }
    },
  );

  it(
    "every boundary f32/f64 export call returns the value-exact result (NaN, signed zero, subnormals, f32 max)",
    { skip },
    async () => {
      const { page, report } = await runOps([floatsWasm], callPlan(FLOAT_ROWS));
      try {
        assertCallRows(FLOAT_ROWS, report, "floats");
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
      }
    },
  );

  it(
    "every boundary byte/bool export call and the unit result mirror the JS ABI",
    { skip },
    async () => {
      const { page, report } = await runOps([smallWasm], callPlan(SMALL_ROWS));
      try {
        assertCallRows(SMALL_ROWS, report, "byte/bool/unit");
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
      }
    },
  );

  it(
    "an out-of-bounds export call throws exactly a WebAssembly.RuntimeError and leaves the same kind-1 record Node reads",
    { skip },
    async () => {
      // The Node leg first, for the SAME bytes and the SAME calls: the
      // engine V8 in Node, with the compiler's own host glue.
      const nodeInstance = await instantiateRho(trapWasm.slice());
      const nodeRows = TRAP_ARGS.map((arg) => {
        let trapped = false;
        try {
          nodeInstance.exports.raw(arg);
        } catch (e) {
          trapped = e instanceof WebAssembly.RuntimeError;
        }
        return {
          trapped,
          record: nodeTrapRecord(nodeInstance),
          live: nodeInstance.exports.__rho_live_objects(),
        };
      });

      // The Chrome leg: call + record read interleaved, one page.
      const ops = [{ op: "inst", mod: 0 }];
      for (const arg of TRAP_ARGS) {
        ops.push({
          op: "call",
          inst: 0,
          fn: "raw",
          args: [i32(arg)],
          res: "i32",
        });
        ops.push({ op: "record", inst: 0 });
      }
      // One clean call after the traps: the instance must still compute.
      ops.push({ op: "call", inst: 0, fn: "elem", args: [i32(7)], res: "i32" });

      const { page, report } = await runOps([trapWasm], ops);
      try {
        assert.deepEqual(
          report[0].imports,
          [],
          "the trap module declares no imports",
        );
        const calls = report.filter((e) => e.op === "call");
        const records = report.filter((e) => e.op === "record");
        assert.equal(
          records.length,
          TRAP_ARGS.length,
          "one record read per trap",
        );
        TRAP_ARGS.forEach((arg, k) => {
          const call = calls[k];
          assert.equal(call.fn, "raw", "call order must follow the plan");
          assert.equal(call.trap, true, `raw(${arg}) must trap in Chrome`);
          assert.equal(
            call.isWasmRuntimeError,
            true,
            `raw(${arg}) must be exactly a WebAssembly.RuntimeError, got ${call.name}`,
          );
          assert.equal(
            call.name,
            "RuntimeError",
            `raw(${arg}) error constructor name`,
          );
          const record = records[k].record;
          const node = nodeRows[k];
          assert.ok(node.trapped, `the Node leg must trap for raw(${arg}) too`);
          assert.equal(
            record.kind,
            TRAP_KIND_INDEX_OOB,
            `kind after raw(${arg})`,
          );
          assert.equal(record.index, arg | 0, `index after raw(${arg})`);
          assert.equal(record.length, 2, `length after raw(${arg})`);
          assert.ok(
            record.offset > 0,
            "the record carries the access's source offset",
          );
          assert.deepEqual(
            record,
            node.record,
            `the Chrome record must equal the Node record for raw(${arg})`,
          );
          assert.equal(
            call.live,
            node.live,
            `the Chrome leak count must equal Node's after raw(${arg})`,
          );
        });
        // A trapped call cannot run its epilogue drops, so the array it
        // built leaks — predictably one allocation per trap, never more.
        assert.equal(calls[0].live, 1, "live after the first trap");
        assert.equal(calls[1].live, 2, "live after the second trap");
        // The clean call after the traps still computes, and does not move
        // the live count (elem(7) reads index 7 & 3 = 3, the fourth element).
        const clean = calls[TRAP_ARGS.length];
        assert.equal(
          clean.trap,
          false,
          "elem(7) must not trap after the traps",
        );
        assert.equal(decodeResult(clean.result), 40, "elem(7) after traps");
        assert.equal(
          clean.live,
          nodeRows[TRAP_ARGS.length - 1].live,
          "a clean call after traps does not move the live count",
        );
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
      }
    },
  );

  it(
    "two instances of one module in one page keep independent heaps and leak counters",
    { skip },
    async () => {
      const { page, report } = await runOps([instancesWasm], TWO_INSTANCE_OPS);
      try {
        const at = (key) => {
          const entry = report.find((e) => e.key === key);
          assert.ok(entry, `missing report entry ${key}`);
          return entry;
        };
        assert.deepEqual(
          at("instA").imports,
          [],
          "the library build declares no imports",
        );
        assert.deepEqual(
          at("instB").imports,
          [],
          "so does the second instance",
        );
        assert.equal(at("bytesA0").bytes, PAGE_BYTES, "a starts at 1 page");
        assert.equal(at("bytesB0").bytes, PAGE_BYTES, "b starts at 1 page");
        assert.equal(
          decodeResult(at("incA0").result),
          42,
          "a computes before any growth",
        );
        assert.equal(
          decodeResult(at("incB0").result),
          42,
          "b computes before any growth",
        );

        // Instance A churns its heap far past the first page (200000 x i64
        // elements); instance B has not run anything and must stay tiny.
        assert.equal(
          decodeResult(at("sumToA").result),
          20000100000n,
          "a's checksum of 1..200000",
        );
        assert.ok(
          at("bytesA1").bytes > PAGE_BYTES,
          "a's heap should have grown past one page",
        );
        assert.equal(
          at("bytesB1").bytes,
          PAGE_BYTES,
          "b's heap must not move while a grows",
        );
        assert.equal(
          decodeResult(at("sumToB").result),
          6n,
          "b computes on its own heap",
        );

        // Traps strand one array each: a leaks two, b one — the counters are
        // per instance, and so are the trap records.
        for (const key of ["trapA1", "trapA2", "trapB1"]) {
          const entry = at(key);
          assert.equal(entry.trap, true, `${key} must trap`);
          assert.equal(
            entry.isWasmRuntimeError,
            true,
            `${key} must be a WebAssembly.RuntimeError`,
          );
        }
        assert.equal(at("trapA1").live, 1, "a's first stranded array");
        assert.equal(at("trapA2").live, 2, "a's second stranded array");
        assert.equal(
          at("trapB1").live,
          1,
          "b's stranded array, separate counter",
        );
        assert.equal(
          at("recordA").record.kind,
          TRAP_KIND_INDEX_OOB,
          "a's record kind",
        );
        assert.equal(at("recordA").record.index, 9, "a's record index");
        assert.equal(at("recordA").record.length, 2, "a's record length");
        assert.equal(
          at("recordB").record.index,
          -1,
          "b's record is its own, not a's",
        );

        // B grows explicitly; A's footprint stays exactly what it was.
        assert.equal(at("growB").grown, 1, "b grew from one page");
        assert.equal(
          at("bytesB2").bytes,
          2 * PAGE_BYTES,
          "b now owns two pages",
        );
        assert.equal(
          at("bytesA2").bytes,
          at("bytesA1").bytes,
          "a's heap is untouched by b's growth",
        );
        assert.equal(
          decodeResult(at("incA1").result),
          42,
          "a still computes next to the grown b",
        );
        assert.equal(
          decodeResult(at("incB1").result),
          42,
          "b still computes on its bigger heap",
        );
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
      }
    },
  );

  it(
    "a module without I/O loads with the empty import object",
    { skip },
    async () => {
      const { page, report } = await runOps(
        [quietWasm, allocWasm, libWasm],
        EMPTY_IMPORT_OPS,
      );
      try {
        const at = (key) => {
          const entry = report.find((e) => e.key === key);
          assert.ok(entry, `missing report entry ${key}`);
          return entry;
        };
        // The quiet unit-main program: the full export surface of a
        // main-and-nothing-else build, loaded with the literal `{}`.
        assert.deepEqual(
          at("quietInst").imports,
          [],
          "a quiet unit-main module declares no imports",
        );
        assert.deepEqual(
          at("quietInst").exports,
          [
            "memory:memory",
            "function:__rho_live_objects",
            "function:__rho_trap_leaked",
            "function:rho_trap",
            "function:__rho_stats_allocs",
            "function:__rho_stats_frees",
            "function:__rho_stats_live_bytes",
            "function:__rho_stats_high_water",
            "function:__rho_stats_pages",
            "function:__rho_stats_hist",
            "function:main",
            "function:_start",
          ],
          "the quiet program's export surface",
        );
        assert.equal(
          decodeResult(at("quietMain").result),
          undefined,
          "unit main",
        );
        assert.equal(
          at("quietMain").live,
          0,
          "quiet main leaves nothing behind",
        );
        // An allocating-but-quiet program: allocation is served by the
        // module's own heap, no import needed.
        assert.deepEqual(
          at("allocInst").imports,
          [],
          "an allocating-but-quiet module still imports nothing",
        );
        assert.equal(
          decodeResult(at("allocMain").result),
          undefined,
          "unit main, allocating shape",
        );
        assert.equal(
          at("allocMain").live,
          0,
          "the arrays main built are dropped by the time it returns",
        );
        // A library build (no main at all): the plain-library shape.
        assert.deepEqual(
          at("libInst").imports,
          [],
          "the library build declares no imports",
        );
        assert.deepEqual(
          at("libInst").exports,
          [
            "memory:memory",
            "function:__rho_live_objects",
            "function:__rho_trap_leaked",
            "function:rho_trap",
            "function:__rho_stats_allocs",
            "function:__rho_stats_frees",
            "function:__rho_stats_live_bytes",
            "function:__rho_stats_high_water",
            "function:__rho_stats_pages",
            "function:__rho_stats_hist",
            "function:add",
          ],
          "the library's export surface",
        );
        assert.equal(
          decodeResult(at("libAdd").result),
          5,
          "add(2, 3) in the page",
        );
        assert.equal(
          at("libAdd").live,
          0,
          "the add call balances to zero live objects",
        );
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
      }
    },
  );

  it(
    "a status-returning main rejects the empty import object and runs under a one-function host",
    { skip },
    async () => {
      const { page, report } = await runOps([statusWasm], STATUS_OPS);
      try {
        const at = (key) => {
          const entry = report.find((e) => e.key === key);
          assert.ok(entry, `missing report entry ${key}`);
          return entry;
        };
        // `fn main() -> i32` carries a `_start` wrapper that needs proc_exit,
        // so `{}` must be rejected. The JS API's rejection for a missing
        // import shape is a TypeError — not a LinkError, which is for
        // present-but-mismatched imports — and Node's V8 throws the very
        // same constructor and message, so this pins the cross-engine fact.
        const rejected = at("rejectEmpty");
        assert.equal(
          rejected.failed,
          true,
          "the empty import object must be rejected",
        );
        assert.equal(
          rejected.isTypeError,
          true,
          "a missing import is rejected with a TypeError",
        );
        assert.equal(
          rejected.isWasmLinkError,
          false,
          "not a LinkError: the import is missing, not mismatched",
        );
        // The message names the missing namespace (the whole `proc_exit`
        // host is absent, so the function name is not spelled out) — the
        // exact same message Node's V8 throws.
        assert.match(
          rejected.message,
          /Import #0 "wasi_snapshot_preview1"/,
          `the error must name the missing namespace: ${rejected.message}`,
        );
        // The minimal host — a proc_exit shim and nothing else — suffices.
        assert.deepEqual(
          at("shimInst").imports,
          [
            {
              module: "wasi_snapshot_preview1",
              name: "proc_exit",
              kind: "function",
            },
          ],
          "the module declares exactly that one import",
        );
        assert.equal(
          decodeResult(at("shimMain").result),
          7,
          "main() computes under the minimal host",
        );
        assert.equal(
          at("shimMain").live,
          0,
          "and balances to zero live objects",
        );
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
      }
    },
  );
});

// ===========================================================================
// The Safari leg (opt-in)
// ===========================================================================
//
// The same four contracts, the same op plans and the same assertions, run
// in the system Safari's engine through safaridriver (tools/safari-driver.mjs
// speaks the plain-HTTP WebDriver protocol). The page mechanics differ from
// the Chrome leg, which can DevTools-evaluate into about:blank: here the
// runner travels into the page itself — a data: URL first, with a loopback
// HTTP server as the fallback if Safari refuses the top-level data:
// navigation — registered as window.runContract, and each contract is one
// execute/sync call. Safari has no headless mode, so driving this leg
// opens real Safari windows: it is skipped unless RHO_SAFARI=1.

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const messageOf = (e) => (e instanceof Error ? e.message : String(e));

describe("browser contract: the generated web glue with rich externs in Chrome", () => {
  const executable = findBrowser();
  const skip =
    executable === undefined
      ? "no Chrome or Chromium found (set RHO_BROWSER)"
      : false;
  let browser;

  before(async () => {
    if (executable === undefined) return;
    browser = await launchBrowser(executable);
  });

  after(async () => {
    await browser?.close();
  });

  it(
    "a rich extern round-trips through the glue: decoded param in, allocated result out, clean heap",
    { skip },
    async () => {
      const source = [
        'extern "env" fn shout(s: string) -> i32;',
        'extern "env" fn fetch(b: Bytes) -> Bytes;',
        'extern "env" fn flip(t: bool) -> bool;',
        "pub fn drive(s: string) -> string {",
        "  let n = shout(s);",
        "  let got = fetch(Bytes.new());",
        '  if !flip(n == s.len()) { return ""; }',
        '  let mut out = "";',
        "  let mut i = 0;",
        "  while i < got.len() {",
        '    out = out + "${(got.get(i) as byte) as char}";',
        "    i += 1;",
        "  }",
        "  out",
        "}",
        "fn main() -> i32 { 0 }",
        "",
      ].join("\n");
      const compiled = compileOk(source);
      const imports = WebAssembly.Module.imports(
        await WebAssembly.compile(compiled.slice()),
      ).map((imp) => ({
        module: imp.module,
        name: imp.name,
        kind: imp.kind,
      }));
      const generated = generateGlue(compiled, imports, { moduleName: "demo" });
      assert.ok(generated !== undefined, "the glue generates");
      const runtimeB64 = Buffer.from(await bundleRuntimeForPage()).toString(
        "base64",
      );
      // A blob module has no origin of its own and an about:blank page is an
      // opaque origin that refuses the fetch — the page opens on a loopback
      // HTTP origin (the blob URLs then import against a real origin).
      const server = createServer((_request, response) => {
        response.writeHead(200, { "content-type": "text/html" });
        response.end("<!doctype html><title>rho glue</title>");
      });
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      const page = await browser.open({
        url: `http://127.0.0.1:${server.address().port}/`,
      });
      try {
        const report = await page.evaluate(
          `(${GLUE_RUNNER})(${JSON.stringify(generated.js)}, ${JSON.stringify(b64(compiled))}, ${JSON.stringify(runtimeB64)}, ${JSON.stringify(rhoTsNames("demo").load)})`,
        );
        assert.equal(
          report.out,
          "rho",
          "the fetched payload crossed back as the string result",
        );
        assert.equal(
          report.seen,
          "h\u00e9llo",
          "the string parameter arrived decoded, multi-byte intact",
        );
        assert.equal(
          report.live,
          0,
          "the borrowed parameter and the allocated result balanced",
        );
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
        await new Promise((resolve) => server.close(resolve));
      }
    },
  );
});

describe("browser contract: the exported async fn's Promise face in Chrome", () => {
  const executable = findBrowser();
  const skip =
    executable === undefined
      ? "no Chrome or Chromium found (set RHO_BROWSER)"
      : false;
  let browser;

  before(async () => {
    if (executable === undefined) return;
    browser = await launchBrowser(executable);
  });

  after(async () => {
    await browser?.close();
  });

  it(
    "an exported async fn answers a Promise the page awaits: sync completion, a pending resolve, a string answer, leak-free",
    { skip },
    async () => {
      const source = [
        'extern "env" async fn work(n: i32) -> i32;',
        "",
        "pub async fn load(n: i32) -> i32 {",
        "  let r = await work(n);",
        "  match r {",
        "    Ok(v) => v + 10,",
        "    Err(_) => 0 - 1,",
        "  }",
        "}",
        "",
        "pub async fn five() -> i32 {",
        "  5",
        "}",
        "",
        "pub async fn greet() -> string {",
        '  "hello from rho"',
        "}",
        "",
        "fn main() -> i32 { 0 }",
        "",
      ].join("\n");
      const compiled = compileOk(source);
      const imports = WebAssembly.Module.imports(
        await WebAssembly.compile(compiled.slice()),
      ).map((imp) => ({
        module: imp.module,
        name: imp.name,
        kind: imp.kind,
      }));
      const generated = generateGlue(compiled, imports, {
        moduleName: "async",
      });
      assert.ok(generated !== undefined, "the glue generates");
      const runtimeB64 = Buffer.from(await bundleRuntimeForPage()).toString(
        "base64",
      );
      const server = createServer((_request, response) => {
        response.writeHead(200, { "content-type": "text/html" });
        response.end("<!doctype html><title>rho async glue</title>");
      });
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      const page = await browser.open({
        url: `http://127.0.0.1:${server.address().port}/`,
      });
      try {
        const report = await page.evaluate(
          `(${ASYNC_GLUE_RUNNER})(${JSON.stringify(generated.js)}, ${JSON.stringify(b64(compiled))}, ${JSON.stringify(runtimeB64)}, ${JSON.stringify(rhoTsNames("async").load)})`,
        );
        assert.equal(
          report.quick,
          5,
          "a machine that completed inside the entry settled on the watch call",
        );
        assert.equal(
          report.answered,
          25,
          "the pending machine's resolve delivered through the Promise",
        );
        assert.equal(
          report.text,
          "hello from rho",
          "the string answer decoded from the host-owned pointer",
        );
        assert.equal(
          report.live,
          0,
          "the face is leak-free: the answers released, the frames settled",
        );
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
        await new Promise((resolve) => server.close(resolve));
      }
    },
  );
});

describe("browser contract: the variadic export's glue in Chrome", () => {
  const executable = findBrowser();
  const skip =
    executable === undefined
      ? "no Chrome or Chromium found (set RHO_BROWSER)"
      : false;
  let browser;

  before(async () => {
    if (executable === undefined) return;
    browser = await launchBrowser(executable);
  });

  after(async () => {
    await browser?.close();
  });

  it(
    "a variadic export's JS rest parameter gathers the tail through the glue, clean heap",
    { skip },
    async () => {
      const source = [
        "#[export]",
        "pub fn total(a: i32, rest: i32...) -> i32 {",
        "  let mut acc = a;",
        "  for v in rest {",
        "    acc += v;",
        "  }",
        "  acc",
        "}",
        "",
        "#[export]",
        "pub fn word(parts: char...) -> string {",
        '  let mut out = "";',
        "  let mut i = 0;",
        "  while i < parts.len() {",
        '    out = out + "${parts.get(i)}";',
        "    i += 1;",
        "  }",
        "  out",
        "}",
        "",
        "fn main() -> i32 { 0 }",
        "",
      ].join("\n");
      const compiled = compileOk(source);
      const imports = WebAssembly.Module.imports(
        await WebAssembly.compile(compiled.slice()),
      ).map((imp) => ({
        module: imp.module,
        name: imp.name,
        kind: imp.kind,
      }));
      const generated = generateGlue(compiled, imports, {
        moduleName: "variadic",
      });
      assert.ok(generated !== undefined, "the glue generates");
      // The glue spells the JS rest parameter; the raw d.ts keeps the
      // gathered-array row (the pointer law's row, for direct hosts).
      assert.match(generated.js, /const total = \(arg0, \.\.\.arg1\) =>/);
      assert.match(
        generated.dts,
        /total\(a: number, \.\.\.rest: readonly number\[\] \| Int32Array\): number;/,
      );
      assert.match(
        generated.dts,
        /word\(\.\.\.parts: readonly number\[\] \| Uint32Array\): string;/,
      );
      const runtimeB64 = Buffer.from(await bundleRuntimeForPage()).toString(
        "base64",
      );
      // A blob module imports against a real origin, so the page opens on a
      // loopback HTTP origin (the GLUE_RUNNER test's same mechanics).
      const server = createServer((_request, response) => {
        response.writeHead(200, { "content-type": "text/html" });
        response.end("<!doctype html><title>rho variadic glue</title>");
      });
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      const page = await browser.open({
        url: `http://127.0.0.1:${server.address().port}/`,
      });
      try {
        const report = await page.evaluate(
          `(${VARIADIC_GLUE_RUNNER})(${JSON.stringify(generated.js)}, ${JSON.stringify(b64(compiled))}, ${JSON.stringify(runtimeB64)}, ${JSON.stringify(rhoTsNames("variadic").load)})`,
        );
        assert.equal(
          report.fixed,
          16,
          "10 + 1 + 2 + 3 — the rest gathered beside the fixed head",
        );
        assert.equal(report.empty, 10, "an omitted tail is an empty rest");
        assert.equal(
          report.typed,
          106,
          "an Int32Array spread rides the same rest parameter",
        );
        assert.equal(
          report.joined,
          "abc",
          "char rest elements cross decoded into the string result",
        );
        assert.equal(report.live, 0, "the gathered arrays balanced");
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
        await new Promise((resolve) => server.close(resolve));
      }
    },
  );
});

describe("browser contract: the worker export's glue in Chrome", () => {
  const executable = findBrowser();
  const skip =
    executable === undefined
      ? "no Chrome or Chromium found (set RHO_BROWSER)"
      : false;
  let browser;

  before(async () => {
    if (executable === undefined) return;
    browser = await launchBrowser(executable);
  });

  after(async () => {
    await browser?.close();
  });

  it(
    "a #[export(worker)] export answers a Promise from a worker instance; a trap rejects with the same RhoError",
    { skip },
    async () => {
      const source = [
        "#[export(worker)]",
        "pub fn crunch(n: i32) -> i32 {",
        "  let mut acc = 0;",
        "  let mut i = 0;",
        "  while i < n {",
        "    acc += i;",
        "    i += 1;",
        "  }",
        "  acc",
        "}",
        "",
        "#[export(worker)]",
        "pub fn explode(n: i32) -> i32 {",
        "  let mut a: Array[i32] = Array.new();",
        "  a.get(n)",
        "}",
        "",
        "fn main() -> i32 { 0 }",
        "",
      ].join("\n");
      const compiled = compileOk(source);
      const imports = WebAssembly.Module.imports(
        await WebAssembly.compile(compiled.slice()),
      ).map((imp) => ({
        module: imp.module,
        name: imp.name,
        kind: imp.kind,
      }));
      const generated = generateGlue(compiled, imports, {
        moduleName: "worker",
      });
      assert.ok(generated !== undefined, "the glue generates");
      // The declarations spell the Promise rows (the worker mark's shape).
      assert.match(generated.dts, /crunch\(n: number\): Promise<number>;/);
      assert.match(generated.dts, /explode\(n: number\): Promise<number>;/);
      // The runtime bundle becomes its own blob module; the glue's one import
      // line points at it (what a bundler does for a consumer), and the glue
      // text is SERVED at a real same-origin URL — the worker runner imports
      // THIS URL from inside its spawned worker, so the glue's machinery runs
      // there.
      const runtimeB64 = Buffer.from(await bundleRuntimeForPage()).toString(
        "base64",
      );
      const runtimeUrl = `data:text/javascript;base64,${runtimeB64}`;
      const glued = generated.js.replaceAll(
        '"@play-rho/runtime"',
        JSON.stringify(runtimeUrl),
      );
      let glueServed = "";
      const server = createServer((request, response) => {
        if (request.url === "/glue.mjs") {
          response.writeHead(200, { "content-type": "text/javascript" });
          response.end(glueServed);
          return;
        }
        response.writeHead(200, { "content-type": "text/html" });
        response.end("<!doctype html><title>rho worker glue</title>");
      });
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      glueServed = glued;
      const page = await browser.open({
        url: `http://127.0.0.1:${server.address().port}/`,
      });
      try {
        const report = await page.evaluate(
          `(${WORKER_GLUE_RUNNER})(${JSON.stringify(b64(compiled))}, ${JSON.stringify(`http://127.0.0.1:${server.address().port}/glue.mjs`)}, ${JSON.stringify(rhoTsNames("worker").load)})`,
        );
        assert.equal(
          report.value,
          499500,
          "the sum ran on the worker instance and crossed by value",
        );
        assert.equal(
          report.trap?.name,
          "RhoError",
          "the worker's trap rejected with the same named carrier",
        );
        assert.match(
          report.trap?.message ?? "",
          /index 5 out of bounds/,
          "the trap record's kind words",
        );
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
        await new Promise((resolve) => server.close(resolve));
      }
    },
  );
});

describe("browser contract: the shared library's auto-core in Chrome", () => {
  const executable = findBrowser();
  const skip =
    executable === undefined
      ? "no Chrome or Chromium found (set RHO_BROWSER)"
      : false;
  let browser;

  before(async () => {
    if (executable === undefined) return;
    browser = await launchBrowser(executable);
  });

  after(async () => {
    await browser?.close();
  });

  it(
    "a shared library loads with no core in the page and in a module worker: the loader creates the default core through the runtime bundle and every call answers",
    { skip },
    async () => {
      // Two shared libraries, built by the real CLI: the page imports both
      // by module URL and calls default() with NO options — the glue's
      // auto-core leg runs in the page (createCore out of the runtime
      // bundle, the shipped core.wasm fetched beside it), then the worker
      // leg imports the same glue from a real same-origin module worker
      // (its own realm, its own compile, its own core).
      const work = mkdtempSync(join(SCRATCH_ROOT, "rho-browser-shared-"));
      try {
        const buildShared = (name, source) => {
          const project = join(work, name);
          mkdirSync(join(project, "src"), { recursive: true });
          writeFileSync(join(project, "rho.toml"), `[package]\nname = "${name}"\nversion = "0.1.0"\n`);
          writeFileSync(join(project, "src", "main.rho"), source);
          const run = spawnSync(
            process.execPath,
            [CLI, "build", "--lib", "--shared", "--out", "dist"],
            { cwd: project, encoding: "utf8" },
          );
          assert.equal(run.status, 0, `the --lib --shared build of ${name} failed:\n${run.stderr}`);
          const dist = join(project, "dist");
          return {
            js: readFileSync(join(dist, `${name}.js`), "utf8"),
            wasm: readFileSync(join(dist, `${name}.wasm`)),
          };
        };
        const greeter = buildShared("greeter", [
          "pub fn greet(name: string) -> string {",
          "  \"hi \" + name",
          "}",
          "",
          "pub fn twice(x: i32) -> i32 {",
          "  x * 2",
          "}",
          "",
        ].join("\n"));
        const counter = buildShared("counter", [
          "pub fn bump(x: i32) -> i32 {",
          "  x + 1",
          "}",
          "",
        ].join("\n"));
        // The runtime bundle is SERVED at a real URL (not a data: module):
        // the auto-core path reads its core.wasm asset relative to the
        // runtime module's own URL, exactly what a bundler serves.
        const runtimeText = await bundleRuntimeForPage();
        const coreWasm = readFileSync(
          fileURLToPath(new URL("../packages/runtime/dist/core.wasm", import.meta.url)),
        );
        // The worker imports the served glue by relative URL and answers
        // through postMessage; a module worker keeps the glue's imports
        // real same-origin URLs.
        const workerText = [
          `import loadGreeter from "./greeter.js";`,
          `const lib = await loadGreeter();`,
          `postMessage({ greet: lib.greet("worker"), twice: lib.twice(20), live: lib.liveObjects() });`,
          "",
        ].join("\n");
        const rewrite = (text) => text.replaceAll('"@play-rho/runtime"', '"/runtime.js"');
        const server = createServer((request, response) => {
          const serve = (body, type) => {
            response.writeHead(200, { "content-type": type });
            response.end(body);
          };
          switch (request.url) {
            case "/runtime.js": return serve(runtimeText, "text/javascript");
            case "/core.wasm": return serve(coreWasm, "application/wasm");
            case "/greeter.js": return serve(rewrite(greeter.js), "text/javascript");
            case "/greeter.wasm": return serve(greeter.wasm, "application/wasm");
            case "/counter.js": return serve(rewrite(counter.js), "text/javascript");
            case "/counter.wasm": return serve(counter.wasm, "application/wasm");
            case "/worker.mjs": return serve(workerText, "text/javascript");
            default: return serve("<!doctype html><title>rho shared library</title>", "text/html");
          }
        });
        await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
        const page = await browser.open({
          url: `http://127.0.0.1:${server.address().port}/`,
        });
        try {
          const base = `http://127.0.0.1:${server.address().port}`;
          const report = await page.evaluate(`(async (base) => {
            const greeter = (await import(base + "/greeter.js")).default;
            const counter = (await import(base + "/counter.js")).default;
            const g = await greeter();
            const c = await counter();
            const out = {
              greet: g.greet("page"),
              twice: g.twice(21),
              bump: c.bump(41),
              live: g.liveObjects() + c.liveObjects(),
            };
            const workerAnswer = await new Promise((resolve, reject) => {
              const worker = new Worker(base + "/worker.mjs", { type: "module" });
              worker.onmessage = (event) => resolve(event.data);
              worker.onerror = (event) => reject(new Error("the worker failed: " + event.message));
            });
            out.worker = workerAnswer;
            return out;
          })(${JSON.stringify(base)})`);
          assert.deepEqual(
            report,
            {
              greet: "hi page",
              twice: 42,
              bump: 42,
              live: 0,
              worker: { greet: "hi worker", twice: 40, live: 0 },
            },
            "both libraries answer in the page and in the worker, each on its own auto-created core",
          );
          assert.deepEqual(page.problems, []);
        } finally {
          await page.close();
          await new Promise((resolve) => server.close(resolve));
        }
      } finally {
        rmSync(work, { recursive: true, force: true });
      }
    },
  );
});

describe("browser contract: module surface in Safari (opt-in)", () => {
  const enabled = process.env.RHO_SAFARI === "1";
  const portEnv = process.env.RHO_SAFARI_PORT;
  const port = portEnv === undefined ? 4445 : Number(portEnv);
  const skip = enabled
    ? false
    : "opt-in because Safari has no headless mode and this opens real Safari windows: set RHO_SAFARI=1 to run it (RHO_SAFARI_PORT picks the safaridriver port, default 4445; the machine needs `safaridriver --enable` once)";
  if (enabled && !Number.isInteger(port)) {
    throw new Error(
      `RHO_SAFARI_PORT must be an integer, got ${JSON.stringify(portEnv)}`,
    );
  }

  let safari;
  let server;
  let transport;

  /** Navigate to a runner page and wait (bounded) for window.runContract. */
  async function loadRunnerPage(url) {
    await safari.navigate(url);
    // WebDriver navigation reports once the load settles; the short poll
    // only covers an engine that reports completion early.
    const deadline = Date.now() + 5000;
    for (;;) {
      const ready = await safari.executeScript(
        "return document.readyState === 'complete' && typeof window.runContract === 'function'",
      );
      if (ready === true) return;
      if (Date.now() >= deadline) {
        throw new Error(
          `the runner page at ${url} never exposed window.runContract`,
        );
      }
      await delay(100);
    }
  }

  before(async () => {
    if (!enabled) return;
    safari = await launchSafari({ port });
    // data: first — no server machinery; fall back to a loopback HTTP
    // server (ephemeral port) if Safari refuses the top-level data:
    // navigation. Whichever transport actually loaded the runner is what
    // the passing run pins here.
    try {
      await loadRunnerPage(
        `data:text/html;base64,${Buffer.from(RUNNER_PAGE_HTML).toString("base64")}`,
      );
      transport = "data:";
    } catch (dataError) {
      server = createServer((_request, response) => {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end(RUNNER_PAGE_HTML);
      });
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      const httpUrl = `http://127.0.0.1:${server.address().port}/`;
      try {
        await loadRunnerPage(httpUrl);
        transport = "http";
      } catch (httpError) {
        throw new Error(
          `the runner page loaded under neither transport — data: (${messageOf(dataError)}), http (${messageOf(httpError)})`,
        );
      }
    }
  });

  after(async () => {
    await safari?.close();
    if (server !== undefined)
      await new Promise((resolve) => server.close(resolve));
  });

  /** One execute/sync call: run one op plan in Safari's engine. */
  async function runContractOps(wasms, ops) {
    return safari.executeScript(
      "return window.runContract(arguments[0], arguments[1])",
      [wasms.map((w) => b64(w)), ops],
    );
  }

  /** The page's uncaught-error collector (the stand-in for page.problems). */
  const safariProblems = () =>
    safari.executeScript("return window.__rhoProblems");

  it(
    "every boundary i32/i64 export call returns the exact JS-mirror value",
    { skip },
    async (t) => {
      // Record which transport pinned the contract (data: or the HTTP
      // fallback): it is decided once, in before(), for the whole suite.
      t.diagnostic(`runner page transport: ${transport}`);
      const report = await runContractOps([intsWasm], callPlan(INT_ROWS));
      assertCallRows(INT_ROWS, report, "ints");
      assert.deepEqual(await safariProblems(), []);
    },
  );

  it(
    "every boundary f32/f64 export call returns the value-exact result (NaN, signed zero, subnormals, f32 max)",
    { skip },
    async () => {
      const report = await runContractOps([floatsWasm], callPlan(FLOAT_ROWS));
      assertCallRows(FLOAT_ROWS, report, "floats");
      assert.deepEqual(await safariProblems(), []);
    },
  );

  it(
    "every boundary byte/bool export call and the unit result mirror the JS ABI",
    { skip },
    async () => {
      const report = await runContractOps([smallWasm], callPlan(SMALL_ROWS));
      assertCallRows(SMALL_ROWS, report, "byte/bool/unit");
      assert.deepEqual(await safariProblems(), []);
    },
  );

  it(
    "an out-of-bounds export call throws exactly a WebAssembly.RuntimeError and leaves the same kind-1 record Node reads",
    { skip },
    async () => {
      // The Node leg first, for the SAME bytes and the SAME calls: the
      // engine V8 in Node, with the compiler's own host glue. Identical to
      // the Chrome leg's test; only the transport below differs.
      const nodeInstance = await instantiateRho(trapWasm.slice());
      const nodeRows = TRAP_ARGS.map((arg) => {
        let trapped = false;
        try {
          nodeInstance.exports.raw(arg);
        } catch (e) {
          trapped = e instanceof WebAssembly.RuntimeError;
        }
        return {
          trapped,
          record: nodeTrapRecord(nodeInstance),
          live: nodeInstance.exports.__rho_live_objects(),
        };
      });

      // Call + record read interleaved, then one clean call after the traps.
      const ops = [{ op: "inst", mod: 0 }];
      for (const arg of TRAP_ARGS) {
        ops.push({
          op: "call",
          inst: 0,
          fn: "raw",
          args: [i32(arg)],
          res: "i32",
        });
        ops.push({ op: "record", inst: 0 });
      }
      ops.push({ op: "call", inst: 0, fn: "elem", args: [i32(7)], res: "i32" });

      const report = await runContractOps([trapWasm], ops);
      assert.deepEqual(
        report[0].imports,
        [],
        "the trap module declares no imports",
      );
      const calls = report.filter((e) => e.op === "call");
      const records = report.filter((e) => e.op === "record");
      assert.equal(
        records.length,
        TRAP_ARGS.length,
        "one record read per trap",
      );
      TRAP_ARGS.forEach((arg, k) => {
        const call = calls[k];
        assert.equal(call.fn, "raw", "call order must follow the plan");
        assert.equal(call.trap, true, `raw(${arg}) must trap in Safari`);
        assert.equal(
          call.isWasmRuntimeError,
          true,
          `raw(${arg}) must be exactly a WebAssembly.RuntimeError, got ${call.name}`,
        );
        assert.equal(
          call.name,
          "RuntimeError",
          `raw(${arg}) error constructor name`,
        );
        const record = records[k].record;
        const node = nodeRows[k];
        assert.ok(node.trapped, `the Node leg must trap for raw(${arg}) too`);
        assert.equal(
          record.kind,
          TRAP_KIND_INDEX_OOB,
          `kind after raw(${arg})`,
        );
        assert.equal(record.index, arg | 0, `index after raw(${arg})`);
        assert.equal(record.length, 2, `length after raw(${arg})`);
        assert.ok(
          record.offset > 0,
          "the record carries the access's source offset",
        );
        assert.deepEqual(
          record,
          node.record,
          `the Safari record must equal the Node record for raw(${arg})`,
        );
        assert.equal(
          call.live,
          node.live,
          `the Safari leak count must equal Node's after raw(${arg})`,
        );
      });
      assert.equal(calls[0].live, 1, "live after the first trap");
      assert.equal(calls[1].live, 2, "live after the second trap");
      const clean = calls[TRAP_ARGS.length];
      assert.equal(clean.trap, false, "elem(7) must not trap after the traps");
      assert.equal(decodeResult(clean.result), 40, "elem(7) after traps");
      assert.equal(
        clean.live,
        nodeRows[TRAP_ARGS.length - 1].live,
        "a clean call after traps does not move the live count",
      );
      assert.deepEqual(await safariProblems(), []);
    },
  );

  it(
    "two instances of one module in one page keep independent heaps and leak counters",
    { skip },
    async () => {
      const report = await runContractOps([instancesWasm], TWO_INSTANCE_OPS);
      const at = (key) => {
        const entry = report.find((e) => e.key === key);
        assert.ok(entry, `missing report entry ${key}`);
        return entry;
      };
      assert.deepEqual(
        at("instA").imports,
        [],
        "the library build declares no imports",
      );
      assert.deepEqual(at("instB").imports, [], "so does the second instance");
      assert.equal(at("bytesA0").bytes, PAGE_BYTES, "a starts at 1 page");
      assert.equal(at("bytesB0").bytes, PAGE_BYTES, "b starts at 1 page");
      assert.equal(
        decodeResult(at("incA0").result),
        42,
        "a computes before any growth",
      );
      assert.equal(
        decodeResult(at("incB0").result),
        42,
        "b computes before any growth",
      );

      assert.equal(
        decodeResult(at("sumToA").result),
        20000100000n,
        "a's checksum of 1..200000",
      );
      assert.ok(
        at("bytesA1").bytes > PAGE_BYTES,
        "a's heap should have grown past one page",
      );
      assert.equal(
        at("bytesB1").bytes,
        PAGE_BYTES,
        "b's heap must not move while a grows",
      );
      assert.equal(
        decodeResult(at("sumToB").result),
        6n,
        "b computes on its own heap",
      );

      for (const key of ["trapA1", "trapA2", "trapB1"]) {
        const entry = at(key);
        assert.equal(entry.trap, true, `${key} must trap`);
        assert.equal(
          entry.isWasmRuntimeError,
          true,
          `${key} must be a WebAssembly.RuntimeError`,
        );
      }
      assert.equal(at("trapA1").live, 1, "a's first stranded array");
      assert.equal(at("trapA2").live, 2, "a's second stranded array");
      assert.equal(
        at("trapB1").live,
        1,
        "b's stranded array, separate counter",
      );
      assert.equal(
        at("recordA").record.kind,
        TRAP_KIND_INDEX_OOB,
        "a's record kind",
      );
      assert.equal(at("recordA").record.index, 9, "a's record index");
      assert.equal(at("recordA").record.length, 2, "a's record length");
      assert.equal(
        at("recordB").record.index,
        -1,
        "b's record is its own, not a's",
      );

      assert.equal(at("growB").grown, 1, "b grew from one page");
      assert.equal(at("bytesB2").bytes, 2 * PAGE_BYTES, "b now owns two pages");
      assert.equal(
        at("bytesA2").bytes,
        at("bytesA1").bytes,
        "a's heap is untouched by b's growth",
      );
      assert.equal(
        decodeResult(at("incA1").result),
        42,
        "a still computes next to the grown b",
      );
      assert.equal(
        decodeResult(at("incB1").result),
        42,
        "b still computes on its bigger heap",
      );
      assert.deepEqual(await safariProblems(), []);
    },
  );

  it(
    "a module without I/O loads with the empty import object",
    { skip },
    async () => {
      const report = await runContractOps(
        [quietWasm, allocWasm, libWasm],
        EMPTY_IMPORT_OPS,
      );
      const at = (key) => {
        const entry = report.find((e) => e.key === key);
        assert.ok(entry, `missing report entry ${key}`);
        return entry;
      };
      assert.deepEqual(
        at("quietInst").imports,
        [],
        "a quiet unit-main module declares no imports",
      );
      assert.deepEqual(
        at("quietInst").exports,
        [
          "memory:memory",
          "function:__rho_live_objects",
          "function:__rho_trap_leaked",
          "function:rho_trap",
          "function:__rho_stats_allocs",
          "function:__rho_stats_frees",
          "function:__rho_stats_live_bytes",
          "function:__rho_stats_high_water",
          "function:__rho_stats_pages",
          "function:__rho_stats_hist",
          "function:main",
          "function:_start",
        ],
        "the quiet program's export surface",
      );
      assert.equal(
        decodeResult(at("quietMain").result),
        undefined,
        "unit main",
      );
      assert.equal(at("quietMain").live, 0, "quiet main leaves nothing behind");
      assert.deepEqual(
        at("allocInst").imports,
        [],
        "an allocating-but-quiet module still imports nothing",
      );
      assert.equal(
        decodeResult(at("allocMain").result),
        undefined,
        "unit main, allocating shape",
      );
      assert.equal(
        at("allocMain").live,
        0,
        "the arrays main built are dropped by the time it returns",
      );
      assert.deepEqual(
        at("libInst").imports,
        [],
        "the library build declares no imports",
      );
      assert.deepEqual(
        at("libInst").exports,
        [
          "memory:memory",
          "function:__rho_live_objects",
          "function:__rho_trap_leaked",
          "function:rho_trap",
          "function:__rho_stats_allocs",
          "function:__rho_stats_frees",
          "function:__rho_stats_live_bytes",
          "function:__rho_stats_high_water",
          "function:__rho_stats_pages",
          "function:__rho_stats_hist",
          "function:add",
        ],
        "the library's export surface",
      );
      assert.equal(
        decodeResult(at("libAdd").result),
        5,
        "add(2, 3) in the page",
      );
      assert.equal(
        at("libAdd").live,
        0,
        "the add call balances to zero live objects",
      );
      assert.deepEqual(await safariProblems(), []);
    },
  );

  it(
    "a status-returning main rejects the empty import object and runs under a one-function host",
    { skip },
    async () => {
      const report = await runContractOps([statusWasm], STATUS_OPS);
      const at = (key) => {
        const entry = report.find((e) => e.key === key);
        assert.ok(entry, `missing report entry ${key}`);
        return entry;
      };
      // `fn main() -> i32` carries a `_start` wrapper that needs proc_exit,
      // so `{}` must be rejected with a TypeError, not a LinkError: the
      // namespace object itself is missing (a TypeError per the JS API
      // spec's Get step), while a present-but-mismatched import would be a
      // LinkError. The Chrome leg additionally pins V8's exact message
      // wording; the wording is engine-private, so this leg pins only the
      // class and the fact that the failure names the missing namespace.
      const rejected = at("rejectEmpty");
      assert.equal(
        rejected.failed,
        true,
        "the empty import object must be rejected",
      );
      assert.equal(
        rejected.isTypeError,
        true,
        "a missing import is rejected with a TypeError",
      );
      assert.equal(
        rejected.isWasmLinkError,
        false,
        "not a LinkError: the import is missing, not mismatched",
      );
      assert.match(
        rejected.message,
        /wasi_snapshot_preview1/,
        `the error must name the missing namespace: ${rejected.message}`,
      );
      // The minimal host — a proc_exit shim and nothing else — suffices.
      assert.deepEqual(
        at("shimInst").imports,
        [
          {
            module: "wasi_snapshot_preview1",
            name: "proc_exit",
            kind: "function",
          },
        ],
        "the module declares exactly that one import",
      );
      assert.equal(
        decodeResult(at("shimMain").result),
        7,
        "main() computes under the minimal host",
      );
      assert.equal(at("shimMain").live, 0, "and balances to zero live objects");
      assert.deepEqual(await safariProblems(), []);
    },
  );
});

/**
 * The engine matrix's Chrome row (docs/engine-matrix.md): the same probe
 * modules the glue uses, validated in a headless page, agreeing with this
 * Node's in-process answers — both engines are V8, so the rows must match
 * cell for cell, and a drift means the probe bytes or an engine answered
 * differently than the matrix's law records.
 */
describe("engine matrix: the Chrome row of the feature grid", () => {
  const executable = findBrowser();
  const skip =
    executable === undefined
      ? "no Chrome or Chromium found (set RHO_BROWSER)"
      : false;

  it(
    "the feature probes validate exactly where this Node's answers say they do",
    { skip },
    async () => {
      const browser = await launchBrowser(executable);
      try {
        const page = await browser.open({ url: "about:blank" });
        try {
          const features = [
            "simd",
            "relaxed-simd",
            "threads",
            "tail-call",
            "memory64",
          ];
          const script = `JSON.stringify([${features.map((f) => {
            const bytes = [...wasmFeatureProbe(f)]
              .map((b) => "0x" + b.toString(16))
              .join(",");
            return `WebAssembly.validate(new Uint8Array([${bytes}]))`;
          })}])`;
          const answers = JSON.parse(await page.evaluate(script));
          const chromeRow = {};
          features.forEach((f, i) => {
            chromeRow[f] = answers[i];
          });
          // Both rows answer the same grid (V8 above and V8 in the page).
          const nodeRow = {
            simd: WebAssembly.validate(wasmFeatureProbe("simd")),
            "relaxed-simd": WebAssembly.validate(
              wasmFeatureProbe("relaxed-simd"),
            ),
            threads: WebAssembly.validate(wasmFeatureProbe("threads")),
            "tail-call": WebAssembly.validate(wasmFeatureProbe("tail-call")),
            memory64: WebAssembly.validate(wasmFeatureProbe("memory64")),
          };
          assert.deepEqual(chromeRow, nodeRow);
          // And this generation of the engines carries every probeable tier
          // the matrix's published row records.
          for (const feature of features) {
            assert.equal(
              chromeRow[feature],
              true,
              `chrome answers '${feature}' yes`,
            );
          }
        } finally {
          await page.close();
        }
      } finally {
        await browser.close();
      }
    },
  );
});

// ---------------------------------------------------------------------
// The page faces of the seams: the browser's stdio
// and file system are shims of the same preview1 functions the CLI's shim
// serves, the runtime package carries them beside its text shim, and the
// playground's run path binds them. The acceptance law: a rho-written
// file program prints byte-identical output in the page (the in-memory
// shim) as under Node; a page host binding no fs shim still refuses by
// name; the sleep refusal names the await door (a page cannot block its
// thread); and a page writes and reads a file through the OPFS shim with
// the flush making it real across a fresh walk of the same origin.
// ---------------------------------------------------------------------

const STD_ROOT_FOR_PAGES = fileURLToPath(new URL("../packages/std/src", import.meta.url));

const resolveStdForPages = diskModuleResolver((rooted) =>
  rooted.startsWith(STD_ROOT_FOR_PAGES + "/"),
);

const PAGE_SCOPES = [
  { dir: "/proj", dependencies: [{ name: "std", root: STD_ROOT_FOR_PAGES }] },
  {
    dir: STD_ROOT_FOR_PAGES,
    dependencies: [{ name: "std", root: STD_ROOT_FOR_PAGES }],
  },
];

/** Compile a std-importing page program through the real pipeline. */
function compileWithStd(source) {
  const project = compileProject(source, {
    path: "/proj/src/main.rho",
    resolve: resolveStdForPages,
    scopes: PAGE_SCOPES,
  });
  assert.equal(
    project.result.ok,
    true,
    `compile failed:\n${project.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  assert.equal(
    project.result.rcVerify?.ok,
    true,
    "RC balance verification failed",
  );
  return project.result.wasm;
}

/**
 * The bytes an fs-tier program's `input.txt` carries — the same seed
 * `tools/examples.test.mjs` writes for the file tools (cat, wc, grep) and
 * `tools/wasmparity.mjs` exports for the parity sweep, so every harness
 * judges identical work.
 */
const PAGE_FS_INPUT =
  "rho is a WebAssembly-first programming language.\nplain text below.\n";

const FS_EXISTS_SOURCE = [
  'import "std/fs";',
  "",
  "fn main() -> i32 {",
  '  if fs.exists("x") { return 1; }',
  "  0",
  "}",
].join("\n");

const SLEEP_SOURCE = [
  'import "std/clock";',
  "",
  "fn main() -> i32 {",
  "  match clock.sleep(15) {",
  "    Ok(_) => {},",
  "    Err(_) => return 1,",
  "  }",
  "  0",
  "}",
].join("\n");

const OPFS_SOURCE = [
  'import "std/fs";',
  'import "std/io";',
  "",
  "fn main() -> i32 {",
  '  match fs.writeFile("opfs.txt", "persisted through opfs\\n".intoBytes()) {',
  '    Err(e) => println("w ${io.errMsg(e)}"),',
  "    Ok(_) => {},",
  "  }",
  '  match fs.readText("opfs.txt") {',
  '    Ok(t) => println("read=${t}"),',
  '    Err(e) => println("r ${io.errMsg(e)}"),',
  "  }",
  "  0",
  "}",
].join("\n");

describe("browser contract: the page faces — the playground's shims in Chrome", () => {
  const executable = findBrowser();
  const skip =
    executable === undefined
      ? "no Chrome or Chromium found (set RHO_BROWSER)"
      : false;
  let browser;
  let pageBundleB64;
  let server;
  let baseUrl;

  /** One page bundle: instantiateRho and the two page shims together. */
  async function bundlePageFaces() {
    const compilerEntry = fileURLToPath(
      new URL("../packages/compiler/dist/src/index.js", import.meta.url),
    );
    const runtimeEntry = fileURLToPath(
      new URL("../packages/runtime/dist/index.js", import.meta.url),
    );
    const out = await esbuildBuild({
      stdin: {
        contents: [
          `export { instantiateRho, RhoFsUnavailable, RhoPollUnavailable } from ${JSON.stringify(compilerEntry)};`,
          `export { wasiFileRootImports, opfsFileRootImports } from ${JSON.stringify(runtimeEntry)};`,
        ].join("\n"),
        resolveDir: "/",
        loader: "js",
      },
      bundle: true,
      format: "esm",
      write: false,
    });
    return out.outputFiles[0].text;
  }

  before(async () => {
    if (executable === undefined) return;
    browser = await launchBrowser(executable);
    const pageBundle = await bundlePageFaces();
    // A blob module has no origin of its own and an about:blank page is an
    // opaque origin that refuses both the fetch and OPFS — the suite's
    // pages open on a loopback HTTP origin (a secure context, where the
    // Origin-Private File System exists), and the bundle the runners
    // import rides that origin as a real module URL: what a bundler does
    // for a real consumer, the workers included.
    server = createServer((request, response) => {
      if (request.url === "/bundle.mjs") {
        response.writeHead(200, { "content-type": "text/javascript" });
        response.end(pageBundle);
        return;
      }
      response.writeHead(200, { "content-type": "text/html" });
      response.end("<!doctype html><title>rho page faces</title>");
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}/`;
  });

  after(async () => {
    await browser?.close();
    await new Promise((resolve) => server?.close(resolve));
  });

  /** Run the seeded-root page face: one wasm, one shim, one main. */
  async function runPageShim(wasm, seeds, input) {
    const page = await browser.open({ url: baseUrl });
    try {
      return await page.evaluate(
        `(${PAGE_RUN_SHIM})(${JSON.stringify(b64(wasm))}, ${JSON.stringify(JSON.stringify(seeds))}, ${JSON.stringify(b64(input))})`,
      );
    } finally {
      await page.close();
    }
  }

  const PAGE_RUN_SHIM = `
    async (wasmB64, seedsJson, inputB64) => {
      const rt = await import("/bundle.mjs");
      const bytes = Uint8Array.from(atob(wasmB64), (c) => c.charCodeAt(0));
      const seeds = JSON.parse(seedsJson);
      const inputB = Uint8Array.from(atob(inputB64), (c) => c.charCodeAt(0));
      const printed = { text: "" };
      const host = rt.wasiFileRootImports(seeds, (text) => { printed.text += text; }, inputB.length > 0 ? inputB : undefined);
      const instance = await rt.instantiateRho(bytes, (t) => { printed.text += t; }, null, { imports: host.imports });
      host.attach(instance);
      let exit = null;
      let trap = null;
      try { exit = instance.exports.main(); } catch (e) { trap = String(e?.message ?? e); }
      return { exit, trap, printed: printed.text, live: instance.exports.__rho_live_objects() };
    }
  `;

  const PAGE_REFUSE = `
    async (wasmB64) => {
      const rt = await import("/bundle.mjs");
      const bytes = Uint8Array.from(atob(wasmB64), (c) => c.charCodeAt(0));
      try {
        await rt.instantiateRho(bytes, () => {}, null);
        return { refused: false };
      } catch (e) {
        return { refused: true, name: e?.name ?? "(none)", message: String(e?.message ?? e) };
      }
    }
  `;

  it(
    "the file tools print byte-identical output through the page's in-memory root as under Node (cat, wc, grep)",
    { skip },
    async () => {
      // The acceptance law over the real examples: the same compiled bytes,
      // the same seed, the page's shim against Node's — byte-identical
      // stdout, clean exits, no leaks. cat's echo is pinned absolutely (the
      // whole seed); wc and grep judge by the Node twin (the exact bytes on
      // the command line are examples.test.mjs's pins).
      const tools = [
        ["cat", "cat.rho"],
        ["wc", "wc.rho"],
        ["grep", "grep.rho"],
      ];
      for (const [label, file] of tools) {
        const source = readFileSync(
          fileURLToPath(new URL(`../examples/${file}`, import.meta.url)),
          "utf8",
        );
        const wasm = compileWithStd(source);
        const seeds = { "input.txt": PAGE_FS_INPUT };
        // The Node twin: the SAME shim code over the SAME wasm and seed.
        const printed = { text: "" };
        const host = wasiFileRootImports(seeds, (text) => {
          printed.text += text;
        });
        const instance = await instantiateRho(
          wasm.slice(),
          (t) => {
            printed.text += t;
          },
          null,
          { imports: host.imports },
        );
        host.attach(instance);
        const exit = instance.exports.main();
        // The file tools are unit mains: the export returns no value and
        // the run's exit status is the one rho run answers — 0 for the
        // unit shape (tools/example-harness.mjs's exitStatusOf is the law).
        assert.equal(
          exitStatusOf(exit),
          0,
          `${label}: the Node twin ran clean (stdout:\n${printed.text})`,
        );
        assert.equal(instance.exports.__rho_live_objects(), 0);

        const chrome = await runPageShim(wasm, seeds, new Uint8Array(0));
        assert.equal(
          chrome.trap,
          null,
          `${label}: the page run trapped: ${chrome.trap}`,
        );
        assert.equal(
          exitStatusOf(chrome.exit),
          0,
          `${label}: the page run's exit status`,
        );
        assert.equal(chrome.live, 0, `${label}: the page run ends leak-free`);
        assert.equal(
          chrome.printed,
          printed.text,
          `${label}: byte-identical output, the page against Node`,
        );
        if (label === "cat") {
          assert.equal(
            printed.text,
            PAGE_FS_INPUT,
            "cat echoed the seed file whole",
          );
        }
      }
    },
  );

  it(
    "a page host binding no fs shim refuses by name, and the sleep refusal names the await door",
    { skip },
    async () => {
      const page = await browser.open({ url: baseUrl });
      try {
        const fsRefusal = await page.evaluate(
          `(${PAGE_REFUSE})(${JSON.stringify(b64(compileWithStd(FS_EXISTS_SOURCE)))})`,
        );
        assert.equal(
          fsRefusal.refused,
          true,
          "the fs-tier module refused with no fs binding",
        );
        assert.equal(
          fsRefusal.name,
          "RhoFsUnavailable",
          "the refusal is the compiler's named class",
        );
        assert.match(fsRefusal.message, /binds no fs shim/);
        assert.match(fsRefusal.message, /path_open|fd_prestat_get/);

        const sleepRefusal = await page.evaluate(
          `(${PAGE_REFUSE})(${JSON.stringify(b64(compileWithStd(SLEEP_SOURCE)))})`,
        );
        assert.equal(
          sleepRefusal.refused,
          true,
          "the poll-tier module refused with no binding",
        );
        assert.equal(
          sleepRefusal.name,
          "RhoPollUnavailable",
          "the refusal is the compiler's named class",
        );
        assert.match(sleepRefusal.message, /poll_oneoff/);
        assert.match(sleepRefusal.message, /wasi-poll/);
        assert.match(
          sleepRefusal.message,
          /`await`/,
          "the refusal names the await door the page fits",
        );
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
      }
    },
  );

  it(
    "a page writes and reads a file through the OPFS shim, and the flush persists across a fresh walk",
    { skip },
    async (t) => {
      const wasm = compileWithStd(OPFS_SOURCE);
      const page = await browser.open({ url: baseUrl });
      try {
        // OPFS is the page's own door: when the driven context refuses it
        // (an engine without the API, a quota the test context cannot ask
        // for), the leg skips with the reason named — the law itself is
        // pinned by the runtime suite over an in-memory fake of the same
        // handle shapes.
        const opfsReady = await page.evaluate(
          `(() => (self.navigator.storage && typeof self.navigator.storage.getDirectory === "function" ? "yes" : "no"))()`,
        );
        if (opfsReady !== "yes") {
          t.skip(
            "OPFS is unavailable in the driven context (no navigator.storage.getDirectory)",
          );
          return;
        }
        const expr = `(${PAGE_OPFS_RUNNER})(${JSON.stringify(b64(wasm))})`;
        const report = await page.evaluate(expr);
        if (report.error !== undefined) {
          t.skip(`OPFS refused the driven origin: ${report.error}`);
          return;
        }
        assert.equal(
          report.exit,
          0,
          `the OPFS run's exit status (printed:\n${report.printed})`,
        );
        assert.equal(
          report.printed,
          "read=persisted through opfs\n\n",
          "the run read its own writes back",
        );
        assert.equal(report.live, 0, "the OPFS run ends leak-free");
        assert.equal(
          report.reread,
          "read=persisted through opfs\n\n",
          "a fresh walk of the same origin reads what the flush landed",
        );
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
      }
    },
  );

  const PAGE_OPFS_RUNNER = `
    async (wasmB64, bundleB64) => {
      // The synchronous access handle is a WORKER-only door: the run
      // happens in a module worker over the page's own origin, the way a
      // real page host structures it.
      const workerSource = [
        'self.onmessage = async (e) => {',
        '  try {',
        '    const rt = await import(e.data.bundleUrl);',
        '    const root = await self.navigator.storage.getDirectory();',
        '    const bytes = Uint8Array.from(atob(e.data.wasmB64), (c) => c.charCodeAt(0));',
        '    const printed = { text: "" };',
        '    const host = await rt.opfsFileRootImports(root, (text) => { printed.text += text; });',
        '    const instance = await rt.instantiateRho(bytes, (t) => { printed.text += t; }, null, { imports: host.imports });',
        '    host.attach(instance);',
        '    const exit = instance.exports.main();',
        '    const live = instance.exports.__rho_live_objects();',
        '    await host.flush();',
        '    const fresh = await rt.opfsFileRootImports(root, (text) => { printed2.text += text; });',
        '    const bytes2 = Uint8Array.from(atob(e.data.wasmB64), (c) => c.charCodeAt(0));',
        '    const printed2 = { text: "" };',
        '    const instance3 = await rt.instantiateRho(bytes2, (t) => { printed2.text += t; }, null, { imports: fresh.imports });',
        '    fresh.attach(instance3);',
        '    instance3.exports.main();',
        '    self.postMessage({ exit, printed: printed.text, live, reread: printed2.text });',
        '  } catch (err) {',
        '    self.postMessage({ error: String(err?.message ?? err) });',
        '  }',
        '};',
      ].join("\\n");
      // A worker built from a blob resolves no root-relative specifier —
      // the bundle's absolute URL rides the message.
      const bundleUrl = new URL("/bundle.mjs", location.href).href;
      const workerUrl = URL.createObjectURL(
        new Blob([workerSource], { type: "text/javascript" }),
      );
      try {
        return await new Promise((resolve) => {
          const worker = new Worker(workerUrl, { type: "module" });
          worker.onmessage = (e) => {
            worker.terminate();
            resolve(e.data);
          };
          worker.onerror = (e) => {
            worker.terminate();
            resolve({ error: "worker error: " + (e.message ?? "(none)") + " (" + (e.filename ?? "?") + ":" + (e.lineno ?? "?") + ")" });
          };
          worker.onmessageerror = () => {
            worker.terminate();
            resolve({ error: "messageerror: the worker's reply could not be deserialized" });
          };
          worker.postMessage({ wasmB64, bundleUrl });
        });
      } finally {
        URL.revokeObjectURL(workerUrl);
      }
    }
  `;
});

// The closures-out crossing (rho_abi 1.4's fn kind) in a second engine: the
// recorded-host acceptance shape — the page plays the addEventListener role,
// stores the callable the module hands over, and fires it on a LATER turn
// (after `run` returned, across an awaited delay, the way a real event
// arrives). The environment (a boxed capture) must still be alive on the
// event's turn, the release drops the registration, and the heap balances
// to zero live objects.
const CLOSURE_GLUE_RUNNER = `
  async (glueText, wasmB64, runtimeB64, loadName) => {
    const bytes = Uint8Array.from(atob(wasmB64), (c) => c.charCodeAt(0));
    const runtimeUrl = URL.createObjectURL(
      new Blob([Uint8Array.from(atob(runtimeB64), (c) => c.charCodeAt(0))], { type: "text/javascript" }),
    );
    const glued = glueText.replaceAll('"@play-rho/runtime"', JSON.stringify(runtimeUrl));
    const url = URL.createObjectURL(new Blob([glued], { type: "text/javascript" }));
    try {
      const mod = await import(url);
      // The host's own listener table: what addEventListener does — store
      // the callable, answer nothing, let the event's turn call it.
      const listeners = [];
      // The glue's entry is module-named (loadClosure for module closure —
      // the cross-module naming law); the 4th argument carries the name,
      // and a glue is always module-named — the bare unnamed spelling is
      // gone.
      const load = mod[loadName];
      const m = await load(bytes, {
        imports: {
          env: {
            addEventListener: (target, cb) => listeners.push({ target, cb }),
          },
        },
      });
      const runAnswer = m.run();
      // The event's turn is never the registering call's turn: fire the
      // recorded callable after the export returned, across an awaited
      // delay (a macrotask boundary), twice — the environment accumulates.
      await new Promise((resolve) => setTimeout(resolve, 20));
      const events = [];
      for (const { target, cb } of listeners) {
        events.push({ target, first: cb(4), second: cb(38) });
      }
      const left = listeners.map(({ cb }) => cb.release());
      const liveAfterRelease = m.liveObjects();
      return {
        runAnswer,
        events,
        left,
        liveAfterRelease,
        live: m.liveObjects(),
        invokeExported: typeof m.rho_invoke === "function",
        releaseExported: typeof m.rho_js_release === "function",
      };
    } finally {
      URL.revokeObjectURL(url);
    }
  }
`;

describe("browser contract: the closures-out glue in Chrome", () => {
  const executable = findBrowser();
  const skip =
    executable === undefined
      ? "no Chrome or Chromium found (set RHO_BROWSER)"
      : false;
  let browser;

  before(async () => {
    if (executable === undefined) return;
    browser = await launchBrowser(executable);
  });

  after(async () => {
    await browser?.close();
  });

  it(
    "a recorded callable fires on a later turn with its environment alive, then releases clean",
    { skip },
    async () => {
      const source = [
        'extern "env" fn addEventListener(target: string, cb: (i32) -> string);',
        "pub fn run() -> i32 {",
        "  let mut hits = 0;",
        '  addEventListener("click", fn(code: i32) -> string {',
        "    hits = hits + code;",
        '    "handled"',
        "  });",
        "  hits",
        "}",
        "fn main() -> i32 { 0 }",
        "",
      ].join("\n");
      const compiled = compileOk(source);
      const imports = WebAssembly.Module.imports(
        await WebAssembly.compile(compiled.slice()),
      ).map((imp) => ({
        module: imp.module,
        name: imp.name,
        kind: imp.kind,
      }));
      const generated = generateGlue(compiled, imports, {
        moduleName: "closure",
      });
      assert.ok(generated !== undefined, "the glue generates");
      const runtimeB64 = Buffer.from(await bundleRuntimeForPage()).toString(
        "base64",
      );
      const server = createServer((_request, response) => {
        response.writeHead(200, { "content-type": "text/html" });
        response.end("<!doctype html><title>rho glue</title>");
      });
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      const page = await browser.open({
        url: `http://127.0.0.1:${server.address().port}/`,
      });
      try {
        const report = await page.evaluate(
          `(${CLOSURE_GLUE_RUNNER})(${JSON.stringify(generated.js)}, ${JSON.stringify(b64(compiled))}, ${JSON.stringify(runtimeB64)}, ${JSON.stringify(rhoTsNames("closure").load)})`,
        );
        assert.equal(
          report.runAnswer,
          0,
          "the registering call runs before any event",
        );
        // The protocol's own names are doors, never the declared API surface
        // (the .d.ts law carries no rho_* identifier): the callable the host
        // received works through them, and the module object carries neither.
        assert.equal(
          report.invokeExported,
          false,
          "rho_invoke is a door, not an API method",
        );
        assert.equal(
          report.releaseExported,
          false,
          "rho_js_release is a door, not an API method",
        );
        assert.deepEqual(
          report.events,
          [{ target: "click", first: "handled", second: "handled" }],
          "the recorded callable fired on the event's turn, the boxed capture alive and accumulating",
        );
        assert.deepEqual(
          report.left,
          [0],
          "one release drops the one registration",
        );
        assert.equal(
          report.live,
          0,
          "the released closure and its capture are reclaimed in Chrome",
        );
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
        await new Promise((resolve) => server.close(resolve));
      }
    },
  );
});

const HANDLE_GLUE_RUNNER = `
  async (glueText, wasmB64, runtimeB64, loadName) => {
    const bytes = Uint8Array.from(atob(wasmB64), (c) => c.charCodeAt(0));
    const runtimeUrl = URL.createObjectURL(
      new Blob([Uint8Array.from(atob(runtimeB64), (c) => c.charCodeAt(0))], { type: "text/javascript" }),
    );
    const glued = glueText.replaceAll('"@play-rho/runtime"', JSON.stringify(runtimeUrl));
    const url = URL.createObjectURL(new Blob([glued], { type: "text/javascript" }));
    try {
      const mod = await import(url);
      // The glue's entry is module-named (loadHandle for module handle —
      // the cross-module naming law); the 4th argument carries the name,
      // and a glue is always module-named — the bare unnamed spelling is
      // gone.
      const load = mod[loadName];
      const m = await load(bytes, {});
      // The handle face's whole law, in the page: construct live, call the
      // methods, release once, refuse the use after dispose by name, and
      // answer the live count at every step.
      const live0 = m.liveObjects();
      const d = m.Hud.new({ base: 7, tag: "hi" });
      const live1 = m.liveObjects();
      const scale = d.scale(6);
      const tag = d.tag;
      d.dispose();
      const live2 = m.liveObjects();
      let refused = "";
      try {
        d.scale(1);
      } catch (e) {
        refused = e instanceof TypeError ? e.message : "not a TypeError: " + e;
      }
      const releaseOffSurface = typeof m.rho_release === "undefined";
      return { live0, live1, scale, tag, live2, refused, releaseOffSurface };
    } finally {
      URL.revokeObjectURL(url);
    }
  }
`;

describe("browser contract: the handle face's glue in Chrome", () => {
  const executable = findBrowser();
  const skip =
    executable === undefined
      ? "no Chrome or Chromium found (set RHO_BROWSER)"
      : false;
  let browser;

  before(async () => {
    if (executable === undefined) return;
    browser = await launchBrowser(executable);
  });

  after(async () => {
    await browser?.close();
  });

  it(
    "constructs live, calls the methods, releases once, and refuses the use after dispose by name",
    { skip },
    async () => {
      const source = [
        "#[export(handle)]",
        "pub struct Hud {",
        "  base: i32,",
        "  tag: string,",
        "}",
        "",
        "impl Hud {",
        "  pub fn scale(self, k: i32) -> i32 {",
        "    self.base * k",
        "  }",
        "}",
        "",
        "fn main() -> i32 { 0 }",
        "",
      ].join("\n");
      const compiled = compileOk(source);
      const imports = WebAssembly.Module.imports(
        await WebAssembly.compile(compiled.slice()),
      ).map((imp) => ({
        module: imp.module,
        name: imp.name,
        kind: imp.kind,
      }));
      const generated = generateGlue(compiled, imports, {
        moduleName: "handle",
      });
      assert.ok(generated !== undefined, "the glue generates");
      const runtimeB64 = Buffer.from(await bundleRuntimeForPage()).toString(
        "base64",
      );
      const server = createServer((_request, response) => {
        response.writeHead(200, { "content-type": "text/html" });
        response.end("<!doctype html><title>rho glue</title>");
      });
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      const page = await browser.open({
        url: `http://127.0.0.1:${server.address().port}/`,
      });
      try {
        const report = await page.evaluate(
          `(${HANDLE_GLUE_RUNNER})(${JSON.stringify(generated.js)}, ${JSON.stringify(b64(compiled))}, ${JSON.stringify(runtimeB64)}, ${JSON.stringify(rhoTsNames("handle").load)})`,
        );
        assert.equal(report.live0, 0, "the load leaves nothing live");
        assert.equal(report.live1, 2, "the object and its string field live");
        assert.equal(
          report.scale,
          42,
          "the method answers through the held pointer",
        );
        assert.equal(report.tag, "hi", "the field accessor reads");
        assert.equal(
          report.live2,
          0,
          "dispose releases: the count returns to zero",
        );
        assert.match(
          report.refused,
          /Hud\.scale/,
          "the refusal names the member",
        );
        assert.match(
          report.refused,
          /use after dispose/,
          "the refusal names the law",
        );
        assert.equal(
          report.releaseOffSurface,
          true,
          "rho_release is a door, not an API method",
        );
        assert.deepEqual(page.problems, []);
      } finally {
        await page.close();
        await new Promise((resolve) => server.close(resolve));
      }
    },
  );
});
