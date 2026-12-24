/**
 * Browser leg of the module-surface contract under Firefox.
 *
 * The Chrome leg (tools/browser-contract.test.mjs) drives a headless Chrome
 * over the DevTools protocol; the Safari leg drives the system Safari over
 * safaridriver. This file pins the SAME contracts in a real Firefox through
 * `geckodriver`, Mozilla's official WebDriver server (tools/firefox-driver.mjs):
 *
 * 1. Export call contract: every boundary scalar round-trip plan of the
 *    corpus (i32, i64, f32, f64, byte, bool, unit — the same rows, the same
 *    mirrors, the same assertions) through the corpus's synchronous in-page
 *    runner, reached with WebDriver execute/sync.
 * 2. Trap record contract: an out-of-bounds export call escapes exactly as a
 *    WebAssembly.RuntimeError and the kind-1 record reads back with the same
 *    words the Node engine sees for the same compiled bytes.
 * 3. Two instances of one module in one JS realm keep independent heaps.
 * 4. The empty-import-object and status-main contracts, with the full
 *    export surfaces the other legs pin.
 * 5. The interop round-trips of the generated web glue (the rich extern and
 *    the variadic export) — these runners are async (the glue is an ES
 *    module), so they ride WebDriver execute/async, never execute/sync.
 * 6. The engine matrix's Firefox row: the glue's own feature probe modules
 *    validated in Firefox's engine and pinned against the landscape floors
 *    docs/engine-matrix.md records.
 *
 * Skip law: without a runnable Firefox (RHO_FIREFOX) or geckodriver
 * (RHO_GECKODRIVER) every suite skips with the reason named, exit 0 — the
 * same law the Chrome and Safari legs live by. Firefox runs headless
 * (`-headless`), so this leg never opens windows and needs no
 * machine-level permission step.
 *
 * Mechanics: the corpus compiles the modules and builds the op plans in
 * Node; values cross the WebDriver bridge as JSON-safe tagged strings (i64
 * as decimal strings, floats as IEEE-754 bit-pattern decimal strings), and
 * every assertion stays on the Node side. The runner page is served over a
 * loopback HTTP origin — an about:blank page is an opaque origin that
 * refuses blob-module imports, and the glue legs import blob modules.
 */

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import {
  instantiateRho,
  rhoTsNames,
  TRAP_KIND_INDEX_OOB,
  wasmFeatureProbe,
} from "../packages/compiler/dist/src/index.js";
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
} from "./browser-contract-corpus.mjs";
import { findFirefox, findGeckodriver, launchFirefox } from "./firefox-driver.mjs";

// The runner page's loopback origin (one server for every suite: the
// module-surface legs need a page that registered window.runContract, and
// the glue legs need a real origin to import their blob modules against).
let server;
let origin;

async function runnerOrigin() {
  if (origin !== undefined) return origin;
  server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(RUNNER_PAGE_HTML);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${server.address().port}/`;
  return origin;
}

after(async () => {
  if (server !== undefined) await new Promise((resolve) => server.close(resolve));
});

// The named-skip pair every suite shares: the reason names the missing
// piece and the env var that fixes it (the browser legs' skip law).
const firefoxBin = findFirefox();
const geckodriverBin = findGeckodriver();
const skip =
  firefoxBin === undefined
    ? "no Firefox found (set RHO_FIREFOX to its executable)"
    : geckodriverBin === undefined
      ? "no geckodriver found (set RHO_GECKODRIVER to its executable)"
      : false;

describe("browser contract: module surface in Firefox", () => {
  let firefox;

  before(async () => {
    if (skip !== false) return;
    firefox = await launchFirefox({ firefox: firefoxBin, geckodriver: geckodriverBin });
    await firefox.navigate(await runnerOrigin());
  });

  after(async () => {
    await firefox?.close();
  });

  /** One execute/sync call: run one op plan in Firefox's engine. */
  async function runContractOps(wasms, ops) {
    return firefox.executeScript("return window.runContract(arguments[0], arguments[1])", [
      wasms.map((w) => b64(w)),
      ops,
    ]);
  }

  /** The page's uncaught-error collector (the stand-in for page.problems). */
  const firefoxProblems = () => firefox.executeScript("return window.__rhoProblems");

  it("every boundary i32/i64 export call returns the exact JS-mirror value", { skip }, async () => {
    const report = await runContractOps([intsWasm], callPlan(INT_ROWS));
    assertCallRows(INT_ROWS, report, "ints");
    assert.deepEqual(await firefoxProblems(), []);
  });

  it(
    "every boundary f32/f64 export call returns the value-exact result (NaN, signed zero, subnormals, f32 max)",
    { skip },
    async () => {
      const report = await runContractOps([floatsWasm], callPlan(FLOAT_ROWS));
      assertCallRows(FLOAT_ROWS, report, "floats");
      assert.deepEqual(await firefoxProblems(), []);
    },
  );

  it("every boundary byte/bool export call and the unit result mirror the JS ABI", { skip }, async () => {
    const report = await runContractOps([smallWasm], callPlan(SMALL_ROWS));
    assertCallRows(SMALL_ROWS, report, "byte/bool/unit");
    assert.deepEqual(await firefoxProblems(), []);
  });

  it(
    "an out-of-bounds export call throws exactly a WebAssembly.RuntimeError and leaves the same kind-1 record Node reads",
    { skip },
    async () => {
      // The Node leg first, for the SAME bytes and the SAME calls: the
      // engine V8 in Node, with the compiler's own host glue. Identical to
      // the Chrome and Safari legs' test; only the transport below differs.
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
        ops.push({ op: "call", inst: 0, fn: "raw", args: [i32(arg)], res: "i32" });
        ops.push({ op: "record", inst: 0 });
      }
      ops.push({ op: "call", inst: 0, fn: "elem", args: [i32(7)], res: "i32" });

      const report = await runContractOps([trapWasm], ops);
      assert.deepEqual(report[0].imports, [], "the trap module declares no imports");
      const calls = report.filter((e) => e.op === "call");
      const records = report.filter((e) => e.op === "record");
      assert.equal(records.length, TRAP_ARGS.length, "one record read per trap");
      TRAP_ARGS.forEach((arg, k) => {
        const call = calls[k];
        assert.equal(call.fn, "raw", "call order must follow the plan");
        assert.equal(call.trap, true, `raw(${arg}) must trap in Firefox`);
        assert.equal(
          call.isWasmRuntimeError,
          true,
          `raw(${arg}) must be exactly a WebAssembly.RuntimeError, got ${call.name}`,
        );
        assert.equal(call.name, "RuntimeError", `raw(${arg}) error constructor name`);
        const record = records[k].record;
        const node = nodeRows[k];
        assert.ok(node.trapped, `the Node leg must trap for raw(${arg}) too`);
        assert.equal(record.kind, TRAP_KIND_INDEX_OOB, `kind after raw(${arg})`);
        assert.equal(record.index, arg | 0, `index after raw(${arg})`);
        assert.equal(record.length, 2, `length after raw(${arg})`);
        assert.ok(record.offset > 0, "the record carries the access's source offset");
        assert.deepEqual(
          record,
          node.record,
          `the Firefox record must equal the Node record for raw(${arg})`,
        );
        assert.equal(
          call.live,
          node.live,
          `the Firefox leak count must equal Node's after raw(${arg})`,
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
      assert.deepEqual(await firefoxProblems(), []);
    },
  );

  it("two instances of one module in one page keep independent heaps and leak counters", { skip }, async () => {
    const report = await runContractOps([instancesWasm], TWO_INSTANCE_OPS);
    const at = (key) => {
      const entry = report.find((e) => e.key === key);
      assert.ok(entry, `missing report entry ${key}`);
      return entry;
    };
    assert.deepEqual(at("instA").imports, [], "the library build declares no imports");
    assert.deepEqual(at("instB").imports, [], "so does the second instance");
    assert.equal(at("bytesA0").bytes, PAGE_BYTES, "a starts at 1 page");
    assert.equal(at("bytesB0").bytes, PAGE_BYTES, "b starts at 1 page");
    assert.equal(decodeResult(at("incA0").result), 42, "a computes before any growth");
    assert.equal(decodeResult(at("incB0").result), 42, "b computes before any growth");

    assert.equal(decodeResult(at("sumToA").result), 20000100000n, "a's checksum of 1..200000");
    assert.ok(at("bytesA1").bytes > PAGE_BYTES, "a's heap should have grown past one page");
    assert.equal(at("bytesB1").bytes, PAGE_BYTES, "b's heap must not move while a grows");
    assert.equal(decodeResult(at("sumToB").result), 6n, "b computes on its own heap");

    for (const key of ["trapA1", "trapA2", "trapB1"]) {
      const entry = at(key);
      assert.equal(entry.trap, true, `${key} must trap`);
      assert.equal(entry.isWasmRuntimeError, true, `${key} must be a WebAssembly.RuntimeError`);
    }
    assert.equal(at("trapA1").live, 1, "a's first stranded array");
    assert.equal(at("trapA2").live, 2, "a's second stranded array");
    assert.equal(at("trapB1").live, 1, "b's stranded array, separate counter");
    assert.equal(at("recordA").record.kind, TRAP_KIND_INDEX_OOB, "a's record kind");
    assert.equal(at("recordA").record.index, 9, "a's record index");
    assert.equal(at("recordA").record.length, 2, "a's record length");
    assert.equal(at("recordB").record.index, -1, "b's record is its own, not a's");

    assert.equal(at("growB").grown, 1, "b grew from one page");
    assert.equal(at("bytesB2").bytes, 2 * PAGE_BYTES, "b now owns two pages");
    assert.equal(at("bytesA2").bytes, at("bytesA1").bytes, "a's heap is untouched by b's growth");
    assert.equal(decodeResult(at("incA1").result), 42, "a still computes next to the grown b");
    assert.equal(decodeResult(at("incB1").result), 42, "b still computes on its bigger heap");
    assert.deepEqual(await firefoxProblems(), []);
  });

  it("a module without I/O loads with the empty import object", { skip }, async () => {
    const report = await runContractOps([quietWasm, allocWasm, libWasm], EMPTY_IMPORT_OPS);
    const at = (key) => {
      const entry = report.find((e) => e.key === key);
      assert.ok(entry, `missing report entry ${key}`);
      return entry;
    };
    assert.deepEqual(at("quietInst").imports, [], "a quiet unit-main module declares no imports");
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
    assert.equal(decodeResult(at("quietMain").result), undefined, "unit main");
    assert.equal(at("quietMain").live, 0, "quiet main leaves nothing behind");
    assert.deepEqual(
      at("allocInst").imports,
      [],
      "an allocating-but-quiet module still imports nothing",
    );
    assert.equal(decodeResult(at("allocMain").result), undefined, "unit main, allocating shape");
    assert.equal(at("allocMain").live, 0, "the arrays main built are dropped by the time it returns");
    assert.deepEqual(at("libInst").imports, [], "the library build declares no imports");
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
    assert.equal(decodeResult(at("libAdd").result), 5, "add(2, 3) in the page");
    assert.equal(at("libAdd").live, 0, "the add call balances to zero live objects");
    assert.deepEqual(await firefoxProblems(), []);
  });

  it("a status-returning main rejects the empty import object and runs under a one-function host", { skip }, async () => {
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
    // class and the fact that the failure names the missing namespace —
    // the same shape the Safari leg pins.
    const rejected = at("rejectEmpty");
    assert.equal(rejected.failed, true, "the empty import object must be rejected");
    assert.equal(rejected.isTypeError, true, "a missing import is rejected with a TypeError");
    assert.equal(rejected.isWasmLinkError, false, "not a LinkError: the import is missing, not mismatched");
    assert.match(
      rejected.message,
      /wasi_snapshot_preview1/,
      `the error must name the missing namespace: ${rejected.message}`,
    );
    // The minimal host — a proc_exit shim and nothing else — suffices.
    assert.deepEqual(
      at("shimInst").imports,
      [{ module: "wasi_snapshot_preview1", name: "proc_exit", kind: "function" }],
      "the module declares exactly that one import",
    );
    assert.equal(decodeResult(at("shimMain").result), 7, "main() computes under the minimal host");
    assert.equal(at("shimMain").live, 0, "and balances to zero live objects");
    assert.deepEqual(await firefoxProblems(), []);
  });
});

/**
 * The interop round-trips of the generated web glue under Firefox: the rich
 * extern (a string parameter decoded for the host, a Bytes result allocated
 * through the module's own rho_abi_alloc) and the variadic export (the JS
 * rest parameter gathering the tail). The runners are async — the glue is
 * an ES module — so they ride WebDriver execute/async with the completion
 * callback as their last argument; firefox-driver turns a
 * `{ error: message }` completion back into a thrown Error.
 */
describe("browser contract: the generated web glue with rich externs in Firefox", () => {
  let firefox;

  before(async () => {
    if (skip !== false) return;
    firefox = await launchFirefox({ firefox: firefoxBin, geckodriver: geckodriverBin });
    await firefox.navigate(await runnerOrigin());
  });

  after(async () => {
    await firefox?.close();
  });

  /** One execute/async call: await an async in-page runner's result. The
   * text below is the SCRIPT BODY itself — the WebDriver wrapper function's
   * own `arguments` (the injected args plus the completion callback), never
   * an inner function's (an inner function's own `arguments` is empty, and
   * the callback it would grab is undefined: the runner's answer dies in a
   * swallowed .then and geckodriver times out). */
  async function runAsync(runner, args) {
    return firefox.executeAsyncScript(
      `{
        const done = arguments[arguments.length - 1];
        const rest = Array.prototype.slice.call(arguments, 0, -1);
        (${runner}).apply(null, rest).then(done, (e) => done({ error: String(e?.message ?? e) }));
      }`,
      args,
    );
  }

  it("a rich extern round-trips through the glue: decoded param in, allocated result out, clean heap", { skip }, async () => {
    const source = [
      'extern "env" fn shout(s: string) -> i32;',
      'extern "env" fn fetch(b: Bytes) -> Bytes;',
      'extern "env" fn flip(t: bool) -> bool;',
      "pub fn drive(s: string) -> string {",
      "  let n = shout(s);",
      "  let got = fetch(Bytes.new());",
      "  if !flip(n == s.len()) { return \"\"; }",
      "  let mut out = \"\";",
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
    const imports = WebAssembly.Module.imports(await WebAssembly.compile(compiled.slice())).map((imp) => ({
      module: imp.module,
      name: imp.name,
      kind: imp.kind,
    }));
    const generated = generateGlue(compiled, imports, { moduleName: "demo" });
    assert.ok(generated !== undefined, "the glue generates");
    const runtimeB64 = Buffer.from(await bundleRuntimeForPage()).toString("base64");
    const report = await runAsync(GLUE_RUNNER, [generated.js, b64(compiled), runtimeB64, rhoTsNames("demo").load]);
    assert.equal(report.out, "rho", "the fetched payload crossed back as the string result");
    assert.equal(report.seen, "h\u00e9llo", "the string parameter arrived decoded, multi-byte intact");
    assert.equal(report.live, 0, "the borrowed parameter and the allocated result balanced");
    assert.deepEqual(await firefox.executeScript("return window.__rhoProblems"), []);
  });
});

describe("browser contract: the variadic export's glue in Firefox", () => {
  let firefox;

  before(async () => {
    if (skip !== false) return;
    firefox = await launchFirefox({ firefox: firefoxBin, geckodriver: geckodriverBin });
    await firefox.navigate(await runnerOrigin());
  });

  after(async () => {
    await firefox?.close();
  });

  /** One execute/async call: await an async in-page runner's result. The
   * text below is the SCRIPT BODY itself — the WebDriver wrapper function's
   * own `arguments` (the injected args plus the completion callback), never
   * an inner function's (an inner function's own `arguments` is empty, and
   * the callback it would grab is undefined: the runner's answer dies in a
   * swallowed .then and geckodriver times out). */
  async function runAsync(runner, args) {
    return firefox.executeAsyncScript(
      `{
        const done = arguments[arguments.length - 1];
        const rest = Array.prototype.slice.call(arguments, 0, -1);
        (${runner}).apply(null, rest).then(done, (e) => done({ error: String(e?.message ?? e) }));
      }`,
      args,
    );
  }

  it("a variadic export's JS rest parameter gathers the tail through the glue, clean heap", { skip }, async () => {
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
      "  let mut out = \"\";",
      "  let mut i = 0;",
      "  while i < parts.len() {",
      "    out = out + \"${parts.get(i)}\";",
      "    i += 1;",
      "  }",
      "  out",
      "}",
      "",
      "fn main() -> i32 { 0 }",
      "",
    ].join("\n");
    const compiled = compileOk(source);
    const imports = WebAssembly.Module.imports(await WebAssembly.compile(compiled.slice())).map((imp) => ({
      module: imp.module,
      name: imp.name,
      kind: imp.kind,
    }));
    const generated = generateGlue(compiled, imports, { moduleName: "variadic" });
    assert.ok(generated !== undefined, "the glue generates");
    // The glue spells the JS rest parameter; the raw d.ts keeps the
    // gathered-array row (the pointer law's row, for direct hosts).
    assert.match(generated.js, /const total = \(arg0, \.\.\.arg1\) =>/);
    assert.match(generated.dts, /total\(a: number, \.\.\.rest: readonly number\[\] \| Int32Array\): number;/);
    assert.match(generated.dts, /word\(\.\.\.parts: readonly number\[\] \| Uint32Array\): string;/);
    const runtimeB64 = Buffer.from(await bundleRuntimeForPage()).toString("base64");
    const report = await runAsync(VARIADIC_GLUE_RUNNER, [generated.js, b64(compiled), runtimeB64, rhoTsNames("variadic").load]);
    assert.equal(report.fixed, 16, "10 + 1 + 2 + 3 — the rest gathered beside the fixed head");
    assert.equal(report.empty, 10, "an omitted tail is an empty rest");
    assert.equal(report.typed, 106, "an Int32Array spread rides the same rest parameter");
    assert.equal(report.joined, "abc", "char rest elements cross decoded into the string result");
    assert.equal(report.live, 0, "the gathered arrays balanced");
    assert.deepEqual(await firefox.executeScript("return window.__rhoProblems"), []);
  });
});

/**
 * The engine matrix's Firefox row (docs/engine-matrix.md): the same probe
 * modules the glue uses, validated in Firefox's engine. Unlike the Chrome
 * row, this is NOT pinned by equality with Node's answers — Firefox's
 * engine is SpiderMonkey, not V8, and the two answer on their own floors.
 * The published landscape table records the floors (tail-call 121, memory64
 * 134, relaxed-simd 145, threads and simd years earlier); the leg pins the
 * CURRENT release's row to that table, so a browser regression lands here
 * instead of on a user, and a floor change is a doc change first.
 */
describe("engine matrix: the Firefox row of the feature grid", () => {
  it("the feature probes validate exactly where the landscape table says they do", { skip }, async () => {
    const firefox = await launchFirefox({ firefox: firefoxBin, geckodriver: geckodriverBin });
    try {
      await firefox.navigate(await runnerOrigin());
      const features = ["simd", "relaxed-simd", "threads", "tail-call", "memory64"];
      const script = `JSON.stringify([${features.map((f) => {
        const bytes = [...wasmFeatureProbe(f)].map((b) => "0x" + b.toString(16)).join(",");
        return `WebAssembly.validate(new Uint8Array([${bytes}]))`;
      })}])`;
      const answers = JSON.parse(await firefox.executeScript(`return ${script}`, []));
      const firefoxRow = {};
      features.forEach((f, i) => {
        firefoxRow[f] = answers[i];
      });
      // This generation of Firefox carries every probeable tier the
      // matrix's landscape table records for it.
      for (const feature of features) {
        assert.equal(firefoxRow[feature], true, `firefox answers '${feature}' yes`);
      }
    } finally {
      await firefox.close();
    }
  });
});
