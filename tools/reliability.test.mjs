/**
 * Production-reliability contracts for compiled rho modules.
 *
 * Every test goes through the REAL compiler (`compile` / `compileProject`)
 * and every run happens in a real wasm engine: `WebAssembly.instantiate`
 * in Node, plus an external `wasmtime` for the CLI-shape contract when one
 * is on PATH. Nothing is mocked. The contracts, in order:
 *
 * 1. Empty-host loading: a module that neither prints nor reads needs no
 *    WASI surface — a quiet unit-main program, an allocating-but-quiet
 *    program (trap-mode OOM needs no import), and a library build (no
 *    main at all) all instantiate with the *empty import object* and have
 *    an empty `WebAssembly.Module.imports()`. The one caveat is pinned
 *    too: a *status-returning* main (`-> i32`) does import `proc_exit`
 *    for its `_start` wrapper, so `{}` must be rejected there while a
 *    minimal one-function host suffices.
 * 2. Plain wasmtime: `wasmtime run <file>` with no extra flags must run a
 *    compiled module and exit with main()'s return & 0xFF (skipped with a
 *    clear message when wasmtime is not on PATH).
 * 3. Independent instances: two instances of one module own separate
 *    heaps and globals — one grows memory, the other stays tiny yet
 *    computes identical results before, between and after the neighbor's
 *    growth.
 * 4. Boundary fuzz over scalar `pub fn` exports: a fixed input table of
 *    integer/float boundary values; every call either returns the value a
 *    JS mirror of wasm semantics predicts or throws exactly a
 *    WebAssembly.RuntimeError — no other error type ever escapes. Trapping
 *    calls leave a filled trap record in exported memory (nonzero kind
 *    word); clean calls balance RC to zero live objects; clean calls made
 *    *after* traps still compute bit-identical results.
 * 5. Heap-churn soak: 200k build/compare/drop string iterations inside the
 *    compiled program (one instantiate), checksum-checked against a JS
 *    mirror, zero live objects afterwards, and memory growth bounded by
 *    32x a 1000-iteration warmup on a second instance of the same module
 *    (free lists must reuse; a leak grows unboundedly and fails the bound).
 * 6. Reproducible builds: three programs (single file, a multi-file
 *    project through an inline resolver, one with generics + closures +
 *    match) compile byte-identically twice.
 * 7. Module metadata: the wasm binary's custom sections are parsed by hand
 *    (section id 0, LEB128 u32 sizes): a standard `name` section carrying
 *    the module and function names, and rho's `rho_abi` section carrying
 *    RHO_ABI_VERSION, the compiler version and every export's scalar
 *    signature — with the whole binary still byte-identical across runs.
 * 8. Exported-call failures: an OOM abort inside a non-main export traps
 *    with the kind-2 record and no location, and a module instantiates
 *    synchronously through `new Module` + `new Instance`.
 * 9. The ABI version has a consumer: `instantiateRho` refuses a module
 *    whose `rho_abi` version differs.
 * 9b. The boundary shim's iovec law (hand-built hostile modules: a lying
 *     iovec span, table or result pointer is refused with EBADF before any
 *     byte moves — never a host RangeError escape, never a host copy past
 *     the memory's end), and the ABI version walk on hostile bytes (a
 *     section header whose claims outrun the module is refused in bounded
 *     time and space, reported as "no section").
 * 10. The instance contract after a trap (reusable, never pristine), per
 *     trap class — out-of-bounds, division
 *     fault, stack-budget overflow, out-of-memory abort: the trap escapes as
 *     exactly a WebAssembly.RuntimeError; the record stays pending (only
 *     main's prologue clears the kind flag, and the operand words survive
 *     it); the trapped call's objects stay stranded; and the instance is
 *     reusable — clean calls compute bit-identically and the next export's
 *     prologue resets the stack counter, so re-entry is never poisoned.
 *     Reusable, never pristine: a host wanting a clean slate (the
 *     playground's exports panel) instantiates fresh.
 * 11. Host-driven soak: a loop of exported calls
 *     with allocation and release churn, checksum-mirrored in JS, ending at
 *     zero live objects and no net memory growth beyond a warmup cycle's
 *     high-water. The CI leg runs a fixed 30,000 calls (seconds);
 *     RHO_SOAK_LONG=1 in the environment scales it to 2,000,000 calls and
 *     40 full program runs — a minutes-scale loop for a local machine. A
 *     wall-clock budget stops both legs early on a pathologically slow
 *     machine; the invariants (checksum, zero live objects, no net growth)
 *     hold over whatever work ran.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadGateSkip } from "./load-gate.mjs";
import {
  compile,
  compileProject,
  instantiateRho,
  RHO_ABI_VERSION,
  readRhoAbiVersion,
  TRAP_KIND_STACK,
  TRAP_KIND_DIV_FAULT,
  TRAP_KIND_INDEX_OOB,
  TRAP_KIND_OOM,
  TRAP_RECORD_ADDR,
} from "../packages/compiler/dist/src/index.js";

const rootDir = fileURLToPath(new URL("../", import.meta.url));

// The load gate (tools/load-gate.mjs): the compile-and-run legs skip with a
// named line on a saturated machine instead of piling their process storms
// onto the runner that dies there.
const loadSkip = loadGateSkip();

/** Compile through the real pipeline and hand back the exact wasm bytes. */
function compileOk(source, opts) {
  const result = compile(source, opts);
  assert.equal(
    result.ok,
    true,
    `compile failed:\n${result.diagnostics.map((d) => d.message).join("\n")}`,
  );
  assert.equal(result.rcVerify?.ok, true, "RC balance verification failed");
  return result.wasm;
}

/** Same for a multi-file project with an inline resolver. */
function compileProjectOk(source, opts) {
  const project = compileProject(source, opts);
  assert.equal(
    project.result.ok,
    true,
    `project compile failed:\n${project.result.diagnostics
      .map((d) => d.message)
      .join("\n")}`,
  );
  assert.equal(
    project.result.rcVerify?.ok,
    true,
    "RC balance verification failed",
  );
  return project.result.wasm;
}

/** Float equality with the JS-API special cases kept intact. */
const numEq = (a, b) => Object.is(a, b) || (Number.isNaN(a) && Number.isNaN(b));

/** The fixed trap record laid over the module's exported memory. */
function trapRecord(instance) {
  // A fresh DataView each time: a grow swaps the buffer behind `memory`.
  const view = new DataView(instance.exports.memory.buffer);
  return {
    kind: view.getUint32(TRAP_RECORD_ADDR, true),
    index: view.getInt32(TRAP_RECORD_ADDR + 4, true),
    length: view.getInt32(TRAP_RECORD_ADDR + 8, true),
    offset: view.getInt32(TRAP_RECORD_ADDR + 12, true),
  };
}

function hasWasmtime() {
  const probe = spawnSync("wasmtime", ["-V"], { encoding: "utf8" });
  return !probe.error && probe.status === 0;
}

/** Byte-patch the memory section to a fixed one-page memory (min 1, max 1). */
const capMemoryAtOnePage = (wasm) => {
  const b = Buffer.from(wasm);
  let off = 8;
  while (off < b.length) {
    const id = b[off++];
    let size = 0;
    let shift = 0;
    const sizeStart = off;
    for (;;) {
      const byte = b[off++];
      size |= (byte & 0x7f) << shift;
      shift += 7;
      if ((byte & 0x80) === 0) break;
    }
    if (id === 5) {
      assert.deepEqual(
        [...b.subarray(off, off + size)],
        [1, 0, 1],
        "expected the memory section (1 page, no maximum)",
      );
      return new Uint8Array(
        Buffer.concat([b.subarray(0, sizeStart), Buffer.from([0x04, 0x01, 0x01, 0x01, 0x01]), b.subarray(off + size)]),
      );
    }
    off += size;
  }
  assert.fail("no memory section found");
};

// ===========================================================================
// 1. Empty-host loading
// ===========================================================================

describe("reliability: modules load with no host", { skip: loadSkip }, () => {
  it("a quiet unit-main program instantiates with an empty import object", async () => {
    // No print, no read, no allocation: the module has literally nothing to
    // ask of its host. `main` returns unit, so its `_start` wrapper never
    // needs proc_exit — the import list is empty and `{}` is a valid host.
    const wasm = compileOk("fn main() {\n}\n");
    const module = new WebAssembly.Module(wasm);
    assert.deepEqual(
      WebAssembly.Module.imports(module),
      [],
      "a quiet unit-main module must declare no imports",
    );
    // The literal empty-object load the contract asks for.
    const { instance } = await WebAssembly.instantiate(wasm, {});
    assert.ok(instance.exports.memory instanceof WebAssembly.Memory);
    assert.equal(typeof instance.exports.main, "function");
    assert.equal(typeof instance.exports.__rho_live_objects, "function");
    assert.equal(instance.exports.main(), undefined, "unit main");
    assert.equal(instance.exports.__rho_live_objects(), 0);
    // The full export surface of a main-less-of-pubs program: memory, the
    // live-object counter, the trap law's leak answer beside it, the memory
    // statistics' getters (specification exports every module carries),
    // main, and the `_start` command wrapper.
    assert.deepEqual(
      WebAssembly.Module.exports(module).map((e) => `${e.kind}:${e.name}`),
      [
        "memory:memory",
        "function:__rho_live_objects",
        "function:__rho_trap_leaked",
        "function:__rho_stats_allocs",
        "function:__rho_stats_frees",
        "function:__rho_stats_live_bytes",
        "function:__rho_stats_high_water",
        "function:__rho_stats_pages",
        "function:__rho_stats_hist",
        "function:main",
        "function:_start",
      ],
    );
  });

  it("an allocating-but-quiet program still imports nothing (trap mode)", async () => {
    // Allocation is served by the module's own heap over its own linear
    // memory; out-of-memory reports through the in-memory trap record, not
    // through an import, so even heap-churning code loads with `{}`.
    const wasm = compileOk(
      "fn main() {\n  let mut a: Array[i32] = Array.new();\n  a.push(5);\n  a.push(6);\n}\n",
    );
    const module = new WebAssembly.Module(wasm);
    assert.deepEqual(WebAssembly.Module.imports(module), []);
    const { instance } = await WebAssembly.instantiate(wasm, {});
    instance.exports.main();
    assert.equal(
      instance.exports.__rho_live_objects(),
      0,
      "the arrays main built are dropped by the time main returns",
    );
  });

  it("a library build (no main) imports nothing and exports only its pub fns", async () => {
    // No main: no `_start` wrapper, no proc_exit — the module is a plain
    // library any host can instantiate without a WASI shim at all.
    const wasm = compileOk(
      "pub fn add(a: i32, b: i32) -> i32 {\n  a + b\n}\n\npub fn logIt(x: i32) {\n}\n",
    );
    const module = new WebAssembly.Module(wasm);
    assert.deepEqual(WebAssembly.Module.imports(module), []);
    const names = WebAssembly.Module.exports(module).map(
      (e) => `${e.kind}:${e.name}`,
    );
    assert.deepEqual(names, [
      "memory:memory",
      "function:__rho_live_objects",
      "function:__rho_trap_leaked",
      "function:__rho_stats_allocs",
      "function:__rho_stats_frees",
      "function:__rho_stats_live_bytes",
      "function:__rho_stats_high_water",
      "function:__rho_stats_pages",
      "function:__rho_stats_hist",
      "function:add",
      "function:logIt",
    ]);
    const { instance } = await WebAssembly.instantiate(wasm, {});
    assert.equal(instance.exports.add(2, 3), 5);
    assert.equal(instance.exports.logIt(1), undefined, "unit result");
    assert.equal(instance.exports.__rho_live_objects(), 0);
  });

  it("a status-returning main needs exactly one import: proc_exit", async () => {
    // `fn main() -> i32` carries a `_start` WASI-command wrapper that
    // relays the status through proc_exit, so the module declares exactly
    // that one import — and `{}` must be rejected, while a host supplying
    // only proc_exit suffices.
    const wasm = compileOk("fn main() -> i32 {\n  7\n}\n");
    const module = new WebAssembly.Module(wasm);
    assert.deepEqual(WebAssembly.Module.imports(module), [
      { module: "wasi_snapshot_preview1", name: "proc_exit", kind: "function" },
    ]);
    await assert.rejects(
      WebAssembly.instantiate(wasm, {}),
      undefined,
      "the one required import must not silently vanish",
    );
    // The minimal host: a proc_exit shim and nothing else.
    const { instance } = await WebAssembly.instantiate(wasm, {
      wasi_snapshot_preview1: {
        proc_exit: () => {
          throw new Error("proc_exit should not run for a plain main() call");
        },
      },
    });
    assert.equal(instance.exports.main(), 7);
    assert.equal(instance.exports.__rho_live_objects(), 0);
  });
});

// ===========================================================================
// 2. Plain wasmtime
// ===========================================================================

describe("reliability: plain wasmtime", { skip: loadSkip }, () => {
  const supported = hasWasmtime();

  function runWithWasmtime(name, wasm) {
    // A throwaway temp dir per run; removed by the caller's finally.
    const dir = mkdtempSync(join(tmpdir(), "rho-reliability-"));
    const file = join(dir, name);
    writeFileSync(file, wasm);
    try {
      // No extra flags: the module is a WASI command with a `_start`.
      return spawnSync("wasmtime", ["run", file], { encoding: "utf8" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it("runs a pure status main and exits with its return & 0xFF", (t) => {
    if (!supported) return t.skip("wasmtime is not on PATH");
    const run = runWithWasmtime("pure.wasm", compileOk("fn main() -> i32 {\n  7\n}\n"));
    assert.equal(run.status, 7, `stderr: ${run.stderr}`);
  });

  it("prints through WASI fd_write and exits with the low byte of main()", (t) => {
    if (!supported) return t.skip("wasmtime is not on PATH");
    // wasmtime only relays exit statuses in [0..126) (anything higher is
    // reported as an invalid status), so the printed program's return stays
    // inside that window; the truncation law itself is pinned by the
    // low-byte test below.
    const wasm = compileOk(
      'fn main() -> i32 {\n  println("printed from wasm");\n  111\n}\n',
    );
    const run = runWithWasmtime("printing.wasm", wasm);
    assert.equal(run.status, 111, `stderr: ${run.stderr}`);
    assert.equal(run.stdout, "printed from wasm\n", "stdout text");
  });

  it("truncates the exit status to the low byte (300 & 0xFF = 44)", (t) => {
    if (!supported) return t.skip("wasmtime is not on PATH");
    const run = runWithWasmtime("wide.wasm", compileOk("fn main() -> i32 {\n  300\n}\n"));
    assert.equal(
      run.status,
      300 & 0xff,
      "a POSIX process can only exit with 0..255",
    );
  });
});

// ===========================================================================
// 3. Independent instances
// ===========================================================================

// `sumTo` allocates an n-element array on the instance's own heap before
// summing it, so its memory footprint is proportional to the input; `inc`
// is pure arithmetic. rho has no module-level state, so per-instance
// behavior is fully observable through heap size + results.
const INSTANCES_SOURCE = `pub fn sumTo(n: i32) -> i64 {
  let mut arr: Array[i64] = Array.new();
  let mut k: i64 = 1;
  while k <= n as i64 {
    arr.push(k);
    k += 1;
  }
  let mut sum: i64 = 0;
  let mut i = 0;
  while i < arr.len() {
    sum += arr.get(i);
    i += 1;
  }
  sum
}

pub fn inc(delta: i32) -> i32 {
  delta + 1
}

fn main() -> i32 {
  0
}
`;
const PAGE = 65536; // one 64 KiB wasm page

describe("reliability: instances keep their own state", { skip: loadSkip }, () => {
  const wasm = compileOk(INSTANCES_SOURCE);

  it("two instances grow their heaps independently and compute identically", async () => {
    const a = await instantiateRho(wasm.slice());
    const b = await instantiateRho(wasm.slice());
    assert.equal(a.exports.memory.buffer.byteLength, PAGE, "a starts at 1 page");
    assert.equal(b.exports.memory.buffer.byteLength, PAGE, "b starts at 1 page");

    // Instance A churns its heap far past the first page (200000 x i64
    // elements); instance B has not run anything and must stay tiny.
    const growMsMarker = a.exports.sumTo(200000);
    assert.equal(growMsMarker, 20000100000n, "checksum of 1..200000");
    const aBytes = a.exports.memory.buffer.byteLength;
    assert.ok(
      aBytes > PAGE,
      `A's heap should have grown past one page, got ${aBytes}`,
    );
    assert.equal(
      b.exports.memory.buffer.byteLength,
      PAGE,
      "B's heap must not move while A grows",
    );

    // B computes correct results next to a grown neighbor: the heap pointer
    // and every global are per-instance, so B's tiny run is unaffected by
    // A's memory layout.
    assert.equal(b.exports.sumTo(3), 6n);
    assert.equal(a.exports.inc(41), 42);
    assert.equal(b.exports.inc(41), 42, "same input, same result, own heap");

    // B then grows on demand too, and A's footprint stays exactly what it
    // was — nothing is shared between the two instances.
    const aBytesBefore = a.exports.memory.buffer.byteLength;
    assert.equal(b.exports.sumTo(200000), 20000100000n, "B reaches the same checksum on its own heap");
    assert.ok(
      b.exports.memory.buffer.byteLength > PAGE,
      "B grows its own memory when it needs to",
    );
    assert.equal(
      a.exports.memory.buffer.byteLength,
      aBytesBefore,
      "A's heap is untouched by B's calls",
    );
  });
});

// ===========================================================================
// 4. Boundary fuzz over scalar exports
// ===========================================================================

// One pub fn per scalar shape, plus two array-backed functions:
// `elem` masks its index with & 3 against a four-element array, so it can
// NEVER trap no matter what i32 arrives; `raw` indexes a two-element array
// with the raw input and traps for everything outside {0, 1}.
const FUZZ_SOURCE = `pub fn add32(a: i32, b: i32) -> i32 {
  a + b
}

pub fn add64(a: i64, b: i64) -> i64 {
  a + b
}

pub fn cmp32(a: i32, b: i32) -> i32 {
  if a < b {
    -1
  } else {
    if a > b {
      1
    } else {
      0
    }
  }
}

pub fn elem(a: i32) -> i32 {
  let mut arr: Array[i32] = Array.new();
  arr.push(10);
  arr.push(20);
  arr.push(30);
  arr.push(40);
  arr.get(a & 3)
}

pub fn raw(i: i32) -> i32 {
  let mut arr: Array[i32] = Array.new();
  arr.push(1);
  arr.push(2);
  arr.get(i)
}

pub fn byteAdd(a: byte, b: byte) -> byte {
  a + b
}

pub fn notb(v: bool) -> bool {
  !v
}

pub fn fabs(v: f64) -> f64 {
  if v < 0.0 {
    -v
  } else {
    v
  }
}

pub fn zeroSign(v: f64) -> i32 {
  if v == 0.0 {
    if 1.0 / v < 0.0 {
      -1
    } else {
      1
    }
  } else {
    0
  }
}

pub fn f32half(v: f32) -> f32 {
  v * 0.5
}

pub fn wideId(v: i64) -> i64 {
  v
}

fn main() -> i32 {
  0
}
`;

// The boundary input tables. i32 entries may exceed the range on the JS
// side: the wasm JS API converts them with ToInt32, and the mirrors below
// normalize the same way (`| 0`) so both sides always see identical bits.
const I32_VALUES = [0, 1, -1, 2147483647, -(2 ** 31), 2 ** 31, 123456789];
const I64_VALUES = [
  0n,
  1n,
  -1n,
  (1n << 63n) - 1n, // i64.MAX
  -(1n << 63n), // i64.MIN
  1n << 32n,
  1234567890123456789n,
];
const F64_VALUES = [NaN, Infinity, -Infinity, 0.0, -0.0, 5e-324, -5e-324, 1.5, -2.25];
const F32_VALUES = [0.5, 1.5, -0.0, Infinity, -Infinity, NaN];
const BYTE_VALUES = [0, 1, 255, 128, 200];
const BOOL_VALUES = [0, 1];

/** JS mirror of each clean function under wasm semantics. */
const CLEAN_ROWS = [];
for (const a of I32_VALUES) {
  for (const b of I32_VALUES) {
    const x = a | 0; // ToInt32, the exact conversion the JS API applies
    const y = b | 0;
    CLEAN_ROWS.push({ fn: "add32", args: [a, b], expect: (x + y) | 0 });
    CLEAN_ROWS.push({ fn: "cmp32", args: [a, b], expect: x < y ? -1 : x > y ? 1 : 0 });
  }
}
for (const v of I32_VALUES) {
  // The mask runs on the i32 the module actually receives (ToInt32), so
  // the index is ((v | 0) & 3) and stays inside the four-element array.
  CLEAN_ROWS.push({ fn: "elem", args: [v], expect: [10, 20, 30, 40][(v | 0) & 3] });
}
// raw is clean exactly for in-range indices of its two-element array.
CLEAN_ROWS.push({ fn: "raw", args: [0], expect: 1 });
CLEAN_ROWS.push({ fn: "raw", args: [1], expect: 2 });
for (const a of BYTE_VALUES) {
  for (const b of BYTE_VALUES) {
    CLEAN_ROWS.push({ fn: "byteAdd", args: [a, b], expect: (a + b) & 0xff });
  }
}
for (const v of BOOL_VALUES) {
  CLEAN_ROWS.push({ fn: "notb", args: [v], expect: v ? 0 : 1 });
}
for (const v of F64_VALUES) {
  // The rho body is `if v < 0.0 { -v } else { v }`: sign-flipping only on
  // the strictly-negative side, so -0.0 and NaN flow through untouched.
  const mirror = v < 0 ? -v : v;
  CLEAN_ROWS.push({ fn: "fabs", args: [v], expect: mirror, float: true });
  // zeroSign classifies signed zero through `1.0 / v` (division by a zero
  // float is not a wasm trap for floats — it gives ±Infinity).
  const sign = v === 0 ? (1 / v < 0 ? -1 : 1) : 0;
  CLEAN_ROWS.push({ fn: "zeroSign", args: [v], expect: sign });
}
for (const v of F32_VALUES) {
  // f32 arithmetic rounds to nearest float32; Math.fround is its mirror.
  CLEAN_ROWS.push({
    fn: "f32half",
    args: [v],
    expect: Math.fround(Math.fround(v) * 0.5),
    float: true,
  });
}
for (const v of I64_VALUES) {
  CLEAN_ROWS.push({ fn: "wideId", args: [v], expect: v });
}
for (const a of I64_VALUES) {
  for (const b of I64_VALUES) {
    CLEAN_ROWS.push({
      fn: "add64",
      args: [a, b],
      expect: BigInt.asIntN(64, a + b),
    });
  }
}

// Every `raw` input outside {0, 1} must trap through the bounds check.
const TRAP_ARGS = [2, 3, 99, -1, 2147483647, -(2 ** 31)];

describe("reliability: scalar export boundary fuzz", { skip: loadSkip }, () => {
  const wasm = compileOk(FUZZ_SOURCE);

  function callExact(instance, row) {
    const f = instance.exports[row.fn];
    assert.equal(typeof f, "function", `${row.fn} must be exported`);
    return f(...row.args);
  }

  it("clean boundary calls return mirrored values and balance to zero live objects", async () => {
    const instance = await instantiateRho(wasm.slice());
    for (const row of CLEAN_ROWS) {
      let got;
      try {
        got = callExact(instance, row);
      } catch (e) {
        throw new Error(
          `clean call ${row.fn}(${row.args.join(", ")}) threw ${e.constructor.name}: ${e.message}`,
        );
      }
      if (row.float) {
        assert.ok(
          numEq(got, row.expect),
          `${row.fn}(${row.args.join(", ")}) = ${got}, want ${row.expect}`,
        );
      } else {
        assert.strictEqual(got, row.expect, `${row.fn}(${row.args.join(", ")})`);
      }
      assert.equal(
        instance.exports.__rho_live_objects(),
        0,
        `after clean call ${row.fn}(${row.args.join(", ")})`,
      );
    }
  });

  it("out-of-range calls trap with a filled record and leak exactly one array each", async () => {
    const instance = await instantiateRho(wasm.slice());
    let leakPerTrap = 0;
    for (let k = 0; k < TRAP_ARGS.length; k++) {
      const arg = TRAP_ARGS[k];
      let trapped = false;
      try {
        instance.exports.raw(arg);
      } catch (e) {
        trapped = true;
        // The contract: a trapping call escapes as exactly a
        // WebAssembly.RuntimeError — never a TypeError, RangeError, or a
        // host-side error of any other shape.
        assert.ok(
          e instanceof WebAssembly.RuntimeError,
          `raw(${arg}) threw ${e.constructor.name}: ${e.message}`,
        );
      }
      assert.ok(trapped, `raw(${arg}) must trap`);
      const record = trapRecord(instance);
      assert.equal(
        record.kind,
        TRAP_KIND_INDEX_OOB,
        `trap record kind after raw(${arg})`,
      );
      assert.equal(record.index, arg | 0, `trap record index after raw(${arg})`);
      assert.equal(record.length, 2, `trap record length after raw(${arg})`);
      assert.ok(record.offset > 0, "the record carries the access's source offset");
      // A trapped call cannot run its epilogue drops, so the array it built
      // leaks — predictably one allocation per trap, and never more.
      const live = instance.exports.__rho_live_objects();
      if (k === 0) {
        leakPerTrap = live;
        assert.ok(leakPerTrap > 0, "the aborted call's array must be counted");
      } else {
        assert.equal(live, leakPerTrap * (k + 1), `live objects after trap ${k}`);
      }
    }
  });

  it("clean calls after trapped calls compute identical results (no corruption)", async () => {
    const instance = await instantiateRho(wasm.slice());
    for (const arg of TRAP_ARGS) {
      try {
        instance.exports.raw(arg);
        assert.fail(`raw(${arg}) should have trapped`);
      } catch (e) {
        assert.ok(e instanceof WebAssembly.RuntimeError);
      }
    }
    const liveAfterTraps = instance.exports.__rho_live_objects();
    // Every clean row again, on the same instance the traps ran on: the
    // results must be bit-identical to the pre-trap run, and each clean
    // call must leave the live-object count exactly where it was (the
    // count includes the unreclaimable arrays the traps stranded, so it is
    // stable rather than zero — what matters is that clean calls neither
    // grow it nor shift results).
    for (const row of CLEAN_ROWS) {
      const got = callExact(instance, row);
      if (row.float) {
        assert.ok(numEq(got, row.expect), `${row.fn} after traps`);
      } else {
        assert.strictEqual(got, row.expect, `${row.fn}(${row.args.join(", ")}) after traps`);
      }
      assert.equal(
        instance.exports.__rho_live_objects(),
        liveAfterTraps,
        `clean call ${row.fn} after traps must not move the live count`,
      );
    }
  });
});

// ===========================================================================
// 5. Heap churn soak
// ===========================================================================

// The whole soak lives inside the compiled program: `main` runs 200k
// iterations of build-two-strings-compare-drop, so the harness pays one
// instantiate. `soak` and its single-iteration `soakStep` are exported: the
// host-driven soak below calls `soakStep` from Node in a long loop, and a
// second instance of the SAME module runs a 1000-iteration warmup as the
// memory baseline.
const SOAK_SOURCE = `fn build(n: i32) -> string {
  let mut s = "";
  let mut k = 0;
  while k < n {
    s = "\${s}\${(97 + k % 26) as byte as char}";
    k += 1;
  }
  s
}

pub fn soakStep(n: i32) -> i64 {
  let s = build(n);
  let t = build(n);
  if s != t {
    return -1;
  }
  if s.len() != n {
    return -2;
  }
  let mut sum: i64 = 0;
  for c in s {
    sum += c as i32 as i64;
  }
  sum
}

pub fn soak(iters: i32) -> i64 {
  let mut sum: i64 = 0;
  let mut i = 0;
  while i < iters {
    sum += soakStep(i % 97);
    i += 1;
  }
  sum
}

fn main() -> i32 {
  soak(200000) as i32
}
`;

/** JS mirror of soak's checksum: sum of char codes over every built string. */
function soakChecksum(iters) {
  let sum = 0n;
  for (let i = 0; i < iters; i++) {
    const n = i % 97;
    for (let k = 0; k < n; k++) sum += BigInt(97 + (k % 26));
  }
  return sum;
}

describe("reliability: heap churn soak", { skip: loadSkip }, () => {
  const wasm = compileOk(SOAK_SOURCE);

  it("200k build/compare/drop iterations keep the checksum exact and memory bounded", async () => {
    const expected = soakChecksum(200000);
    // The checksum is ~1.07e9: inside i32, so main's `as i32` is exact.
    assert.ok(expected < 2147483648n, "checksum must fit i32 for main() to carry it");

    const churner = await instantiateRho(wasm.slice());
    const value = churner.exports.main();
    assert.equal(
      BigInt(value),
      expected,
      "main() must return the soak checksum (sentinels -1/-2 mean compare/len corruption)",
    );
    assert.equal(
      churner.exports.__rho_live_objects(),
      0,
      "every string built in 200k iterations must be reclaimed",
    );
    const churnBytes = churner.exports.memory.buffer.byteLength;

    // The 1000-iteration warmup on a SECOND instance of the same module
    // gives the steady-state heap size. A leaking allocator makes the
    // 200k-run grow ~200x past it (well beyond the 32x bound); free lists
    // that reuse keep the two within a whisker of each other, because both
    // instances touch the same worst-case string length (96 chars).
    const warmup = await instantiateRho(wasm.slice());
    assert.equal(
      warmup.exports.soak(1000),
      soakChecksum(1000),
      "warmup checksum on the second instance",
    );
    const warmBytes = warmup.exports.memory.buffer.byteLength;
    assert.ok(
      churnBytes < 32 * warmBytes,
      `memory must stay bounded: after 200k iters ${churnBytes} bytes, ` +
        `after 1000-iter warmup ${warmBytes} bytes (ratio ` +
        `${(churnBytes / warmBytes).toFixed(2)}x, bound 32x)`,
    );
  });
});

// ===========================================================================
// 6. Reproducible builds
// ===========================================================================

describe("reliability: reproducible builds", { skip: loadSkip }, () => {
  function assertSameWasm(label, wasmA, wasmB) {
    assert.ok(wasmA.length > 0, `${label}: first build is non-empty`);
    assert.ok(
      Buffer.from(wasmA).equals(Buffer.from(wasmB)),
      `${label}: two compilations of the same source must be byte-identical ` +
        `(${wasmA.length} vs ${wasmB.length} bytes)`,
    );
  }

  it("a single-file program compiles byte-identically twice", () => {
    assertSameWasm("single file", compileOk(FUZZ_SOURCE), compileOk(FUZZ_SOURCE));
  });

  it("a multi-file project compiles byte-identically twice", () => {
    const build = () =>
      compileProjectOk('import "util";\n\nfn main() -> i32 {\n  util.twice(21) + util.half(util.ten())\n}\n', {
        path: "/virtual/main.rho",
        resolve: (p) =>
          p === "util.rho"
            ? 'import "depth";\n\npub fn twice(x: i32) -> i32 {\n  x * 2\n}\n\npub fn half(x: i32) -> i32 {\n  depth.halve(x)\n}\n\npub fn ten() -> i32 {\n  10\n}\n'
            : p === "depth.rho"
              ? "pub fn halve(x: i32) -> i32 {\n  x / 2\n}\n"
              : null,
      });
    assertSameWasm("multi-file project", build(), build());
  });

  it("a generics + closures + match program compiles byte-identically twice", () => {
    const source = `enum Shape[T] {
  Tip(T),
  Node(Shape[T], Shape[T]),
}

fn fold[T, R](s: Shape[T], f: (T) -> R, g: (R, R) -> R) -> R {
  match s {
    Shape.Tip(v) => f(v),
    Shape.Node(l, r) => g(fold(l, f, g), fold(r, f, g)),
  }
}

fn main() -> i32 {
  let t: Shape[i32] = Shape.Node(Shape.Tip(3), Shape.Node(Shape.Tip(4), Shape.Tip(5)));
  let add = fn(a: i32, b: i32) -> i32 {
    a + b
  };
  let total = fold(t, fn(v: i32) -> i32 {
    v * 2
  }, add);
  match total % 7 {
    0 => 100,
    x => x,
  }
}
`;
    const wasm = compileOk(source);
    assertSameWasm("generics + closures + match", wasm, compileOk(source));
    // And the binary is a working program, not just stable bytes.
    return instantiateRho(wasm.slice()).then((instance) => {
      // fold sums 2*(3+4+5) = 24; 24 % 7 falls to the bind arm as 3.
      assert.equal(instance.exports.main(), 3);
      assert.equal(instance.exports.__rho_live_objects(), 0);
    });
  });
});

// ===========================================================================
// 7. Module metadata
// ===========================================================================

// A hand-rolled wasm section reader: after the 8-byte header, each section
// is one id byte followed by a LEB128 u32 payload size. Custom sections
// (id 0) start with a LEB-length UTF-8 name before their payload.
function parseCustomSections(wasm) {
  const b = wasm;
  const decoder = new TextDecoder();
  const cur = { p: 8 }; // past the "\0asm" magic and the version bytes
  const u32 = () => {
    let result = 0;
    let shift = 1;
    for (;;) {
      const byte = b[cur.p++];
      result += (byte & 0x7f) * shift;
      if ((byte & 0x80) === 0) return result;
      shift *= 128;
    }
  };
  const sections = [];
  while (cur.p < b.length) {
    const id = b[cur.p++];
    const size = u32();
    const end = cur.p + size;
    if (id === 0) {
      const nameLen = u32();
      // After the length byte the cursor sits on the name bytes; the
      // payload follows them.
      const name = decoder.decode(b.subarray(cur.p, cur.p + nameLen));
      sections.push({ name, payload: b.subarray(cur.p + nameLen, end) });
    }
    cur.p = end;
  }
  return sections;
}

/** The standard `name` section's profiler subset: module + function names. */
function parseNameSection(payload) {
  const b = payload;
  const decoder = new TextDecoder();
  const cur = { p: 0 };
  const u32 = () => {
    let result = 0;
    let shift = 1;
    for (;;) {
      const byte = b[cur.p++];
      result += (byte & 0x7f) * shift;
      if ((byte & 0x80) === 0) return result;
      shift *= 128;
    }
  };
  const str = () => {
    const len = u32();
    const s = decoder.decode(b.subarray(cur.p, cur.p + len));
    cur.p += len;
    return s;
  };
  const sub = { functionNames: new Map() };
  while (cur.p < b.length) {
    const id = b[cur.p++];
    const size = u32();
    const end = cur.p + size;
    if (id === 0) {
      sub.moduleName = str();
    } else if (id === 1) {
      const count = u32();
      for (let k = 0; k < count; k++) {
        const index = u32();
        sub.functionNames.set(index, str());
      }
    }
    cur.p = end;
  }
  return sub;
}

// The `rho_abi` payload (ABI v2): u32 format version, compiler version
// string, then per export: name, export-kind byte, params (u32 count + one
// VALUE each, each VALUE followed by the parameter's SOURCE NAME string —
// v2's addition) and a has-result byte with the result VALUE when present —
// then the import table: a u32 import count and, per import, the
// module name, the field name, the parameter VALUEs each with its source
// name, and the optional result
// VALUE: the boundary signatures of the module's reachable `extern`
// declarations. A VALUE is one kind byte — 0 scalar (the rho prim name
// follows), 1 string, 2 bytes, 3 array-byte — so a byte param reads back
// "byte" and a string param reads back { kind: "string" }, not the wasm
// (ptr, len) pair they ride.
const VALUE_KINDS = { 0: "scalar", 1: "string", 2: "bytes", 3: "array-byte" };
function parseRhoAbi(payload) {
  const b = payload;
  const decoder = new TextDecoder();
  const cur = { p: 0 };
  const u32 = () => {
    let result = 0;
    let shift = 1;
    for (;;) {
      const byte = b[cur.p++];
      result += (byte & 0x7f) * shift;
      if ((byte & 0x80) === 0) return result;
      shift *= 128;
    }
  };
  const str = () => {
    const len = u32();
    const s = decoder.decode(b.subarray(cur.p, cur.p + len));
    cur.p += len;
    return s;
  };
  const value = () => {
    const kindByte = b[cur.p++];
    const kind = VALUE_KINDS[kindByte];
    assert.ok(kind !== undefined, `unknown value kind byte ${kindByte}`);
    if (kind === "scalar") return { kind, name: str() };
    return { kind };
  };
  // Signed LEB128 (the default record's s32/s64 rows), sign-extended like
  // the reader's own walk.
  const s32 = () => {
    let result = 0;
    let shift = 0;
    for (;;) {
      const byte = b[cur.p++];
      result |= (byte & 0x7f) << shift;
      shift += 7;
      if ((byte & 0x80) === 0) {
        if (shift < 32 && (byte & 0x40) !== 0) result |= -1 << shift;
        return result;
      }
    }
  };
  const s64 = () => {
    let result = 0n;
    let shift = 0n;
    for (;;) {
      const byte = b[cur.p++];
      result |= BigInt(byte & 0x7f) << shift;
      shift += 7n;
      if ((byte & 0x80) === 0) {
        if (shift < 64n && (byte & 0x40) !== 0) result |= -1n << shift;
        return result;
      }
    }
  };
  // ABI v4: an export parameter carries, after its source name, a
  // has-default byte and — when set — the folded constant value (row byte
  // 0 scalar: the prim name then the value in its own width; row byte 1
  // string: length-prefixed UTF-8). The import table carries no such bytes
  // (an extern refuses defaults), so the export and import signatures parse
  // through different shapes.
  const defaultValue = () => {
    const row = b[cur.p++];
    if (row === 1) return str();
    assert.equal(row, 0, "default row kind");
    const name = str();
    if (name === "bool") return b[cur.p++] !== 0;
    if (name === "i64") return s64();
    if (name === "f32" || name === "f64") {
      const width = name === "f32" ? 4 : 8;
      const view = new DataView(b.buffer, b.byteOffset + cur.p, width);
      const out = name === "f32" ? view.getFloat32(0, true) : view.getFloat64(0, true);
      cur.p += width;
      return out;
    }
    return s32();
  };
  const exportSig = () => {
    const params = [];
    const paramNames = [];
    const paramDefaults = [];
    const paramCount = u32();
    for (let p = 0; p < paramCount; p++) {
      params.push(value());
      paramNames.push(str()); // ABI v2: the parameter's source name
      const hasDefault = b[cur.p++]; // ABI v4: the trailing default
      paramDefaults.push(hasDefault === 1 ? defaultValue() : undefined);
    }
    const hasResult = b[cur.p++];
    return {
      params,
      paramNames,
      ...(paramDefaults.some((d) => d !== undefined) ? { paramDefaults } : {}),
      result: hasResult ? value() : undefined,
    };
  };
  const importSig = () => {
    const params = [];
    const paramNames = [];
    const paramCount = u32();
    for (let p = 0; p < paramCount; p++) {
      params.push(value());
      paramNames.push(str());
    }
    const hasResult = b[cur.p++];
    return { params, paramNames, result: hasResult ? value() : undefined };
  };
  const abi = { version: u32(), compilerVersion: str(), features: [], capabilities: [], exports: [], imports: [], coreVersion: { major: 0, minor: 0 } };
  // ABI v5: the module's wasm feature set — a u32 count, then that many
  // names, before the export table. A baseline module (no v128 in the code,
  // no reserved tier declared or stated) records none.
  const featureCount = u32();
  for (let f = 0; f < featureCount; f++) abi.features.push(str());
  // ABI v6: the module's capability set — a u32 count, then that many
  // names: the feature list's tiers plus the built-in host groups among the
  // import table's namespaces, in canonical order. A pure module records
  // none.
  const capabilityCount = u32();
  for (let c = 0; c < capabilityCount; c++) abi.capabilities.push(str());
  const count = u32();
  for (let k = 0; k < count; k++) {
    const name = str();
    const kind = b[cur.p++];
    abi.exports.push({ name, kind, ...exportSig() });
  }
  const importCount = u32();
  for (let k = 0; k < importCount; k++) {
    const impModule = str();
    const impName = str();
    abi.imports.push({ module: impModule, name: impName, ...importSig() });
  }
  // ABI v7: the exported types' shape records (a u32 count, then that many
  // composite values). This reader walks past them — the compiler's own
  // abi.ts reader decodes the records. ABI v8 appends the core version pair
  // (two u32s: major, then minor — the toolchain identity the dynamic
  // shape loads on) after the type table, and the payload still ends
  // exactly there.
  const typeCount = u32();
  for (let t = 0; t < typeCount; t++) {
    const kindByte = b[cur.p++];
    // The composite payloads are recursive; a shape walk mirrors
    // value()'s kind dispatch for the two kinds the table carries.
    const skipValue = () => {
      const kind = b[cur.p++];
      if (kind === 0) { str(); return; } // scalar: the prim name
      if (kind === 1 || kind === 2 || kind === 3 || (kind >= 8 && kind <= 13)) return;
      if (kind === 4) {
        // struct: name, size, tag, fields
        str(); u32(); u32();
        const fields = u32();
        for (let i = 0; i < fields; i++) { str(); u32(); skipValue(); }
        return;
      }
      if (kind === 5) {
        // enum: name, size, tag, variants
        str(); u32(); u32();
        const variants = u32();
        for (let i = 0; i < variants; i++) { str(); const payloads = u32(); for (let j = 0; j < payloads; j++) { u32(); skipValue(); } }
        return;
      }
      if (kind === 6) { u32(); u32(); u32(); skipValue(); return; } // option
      if (kind === 7) { u32(); u32(); u32(); u32(); skipValue(); skipValue(); return; } // result
      throw new Error(`unexpected kind byte ${kind} in the type table`);
    };
    skipValue();
  }
  // ABI v8: the core version pair.
  abi.coreVersion = { major: u32(), minor: u32() };
  // ABI v9: the build identity, the payload's last field — the build's
  // EmitOptions.buildId ("" when the build named none). Recorded opaque
  // here; the reader's own tests pin the field's round-trip.
  abi.buildId = str();
  assert.equal(cur.p, b.length, "the payload ends at the build identity");
  return abi;
}

describe("reliability: module metadata", { skip: loadSkip }, () => {
  // moduleName + compilerVersion exercise both optional metadata fields;
  // `mark` pins the unit-result ABI shape (no result recorded at all).
  const wasm = compileOk(
    "pub fn scale(x: i32, by: i32) -> i32 {\n  x * by\n}\n\npub fn ping(v: i64) -> i64 {\n  v\n}\n\npub fn mark() {\n}\n\nfn main() -> i32 {\n  0\n}\n",
    { build: { moduleName: "reliability_meta", compilerVersion: "9.9.9-test" } },
  );
  const module = new WebAssembly.Module(wasm);
  const customs = parseCustomSections(wasm);
  const nameSection = customs.find((s) => s.name === "name");
  const abiSection = customs.find((s) => s.name === "rho_abi");

  it("emits exactly one name and one rho_abi custom section", () => {
    const named = customs.filter((s) => s.name === "name");
    const abis = customs.filter((s) => s.name === "rho_abi");
    assert.equal(named.length, 1, "one name section");
    assert.equal(abis.length, 1, "one rho_abi section");
    // rho_abi is the final section, so its payload must end exactly at the
    // module's last byte — the walk above stayed byte-aligned all the way.
    const abiEnd = abiSection.payload.byteOffset + abiSection.payload.length;
    assert.equal(abiEnd, wasm.byteOffset + wasm.length, "rho_abi closes the binary");
    // Both sections are recognized as custom by the engine too. (This V8
    // exposes them without content bytes, so only the presence is checked
    // here; the payload assertions below do the byte-level work.)
    assert.equal(
      WebAssembly.Module.customSections(module, "name").length,
      1,
      "the engine sees the name section",
    );
    assert.equal(
      WebAssembly.Module.customSections(module, "rho_abi").length,
      1,
      "the engine sees the rho_abi section",
    );
  });

  it("the name section maps main and every pub fn (plus the module name)", () => {
    const parsed = parseNameSection(nameSection.payload);
    assert.equal(parsed.moduleName, "reliability_meta", "module-name subsection");
    const names = [...parsed.functionNames.values()];
    for (const required of ["main", "scale", "ping", "mark", "__rho_live_objects"]) {
      assert.ok(names.includes(required), `function names must include ${required}`);
    }
    // The `_start` wrapper is exported and ABI-recorded, and the emitter now
    // registers it in the function-name index like every other function, so
    // a profiler sees `_start` instead of `wasm-function[N]` for that frame.
    assert.ok(
      names.includes("_start"),
      "the _start wrapper must carry a name-section entry",
    );
    const indices = [...parsed.functionNames.keys()];
    assert.equal(
      new Set(indices).size,
      indices.length,
      "function-name indices must be unique",
    );
  });

  it("the rho_abi section pins the ABI version, compiler version and export signatures", () => {
    const abi = parseRhoAbi(abiSection.payload);
    assert.equal(abi.version, RHO_ABI_VERSION, "format version");
    assert.equal(abi.compilerVersion, "9.9.9-test", "compiler version string");
    const byName = new Map(abi.exports.map((e) => [e.name, e]));
    // Every compiled module exports its memory and the live-object counter.
    const S = (name) => ({ kind: "scalar", name });
    assert.equal(byName.get("memory").kind, 0x02, "memory export kind");
    assert.deepEqual(byName.get("memory").params, []);
    assert.equal(byName.get("memory").result, undefined);
    assert.deepEqual(byName.get("__rho_live_objects").params, []);
    assert.deepEqual(byName.get("__rho_live_objects").result, S("i32"));
    // main and _start.
    assert.deepEqual(byName.get("main").params, []);
    assert.deepEqual(byName.get("main").result, S("i32"));
    assert.deepEqual(byName.get("_start").params, []);
    assert.equal(byName.get("_start").result, undefined, "_start has no result");
    // The pub fns, with rho's own type spellings and the unit case — and
    // ABI v2's source parameter names riding each signature.
    assert.deepEqual(byName.get("scale").params, [S("i32"), S("i32")]);
    assert.deepEqual(byName.get("scale").paramNames, ["x", "by"], "the source names ride the section");
    assert.deepEqual(byName.get("scale").result, S("i32"));
    assert.deepEqual(byName.get("ping").params, [S("i64")]);
    assert.deepEqual(byName.get("ping").paramNames, ["v"]);
    assert.deepEqual(byName.get("ping").result, S("i64"));
    assert.deepEqual(byName.get("mark").params, []);
    assert.deepEqual(byName.get("mark").paramNames, []);
    assert.equal(byName.get("mark").result, undefined, "unit result is absent");
    // The recorded list names exactly the module's export surface.
    assert.deepEqual(
      abi.exports.map((e) => e.name).sort(),
      [...WebAssembly.Module.exports(module).map((e) => e.name)].sort(),
    );
    // ABI v6: this scalar-only module is pure — the empty capability set.
    assert.deepEqual(abi.features, []);
    assert.deepEqual(abi.capabilities, []);
  });

  it("the rho_abi section records the capability set: tiers then host groups", async () => {
    // A module whose kept externs name the clock and whose code carries
    // v128 records both, tier first, then the host group — the
    // instantiate-time probe list and the capability page's row.
    const { compile, readRhoAbi } = await import("../packages/compiler/dist/src/index.js");
    const result = compile(
      'extern "rho_clock" fn monotonicMs() -> f64;\n\nfn main() -> i32 {\n  let v = 1.0f32.f32x4Splat();\n  let _t = monotonicMs();\n  if v.f32x4ExtractLane(0) == 1.0 { 0 } else { 1 }\n}\n',
    );
    assert.equal(result.ok, true, result.diagnostics.map((d) => d.message).join("; "));
    const abi = readRhoAbi(result.wasm);
    assert.deepEqual(abi.features, ["simd"]);
    assert.deepEqual(abi.capabilities, ["simd", "rho_clock"]);
  });

  it("metadata included, the binary compiles byte-identically twice", () => {
    const source =
      "pub fn scale(x: i32, by: i32) -> i32 {\n  x * by\n}\n\nfn main() -> i32 {\n  0\n}\n";
    const opts = { build: { moduleName: "reliability_meta", compilerVersion: "9.9.9-test" } };
    const first = compileOk(source, opts);
    const second = compileOk(source, opts);
    assert.ok(
      Buffer.from(first).equals(Buffer.from(second)),
      "two compilations with metadata must be byte-identical",
    );
  });
});

// ===========================================================================
// 8. Exported-call failures and synchronous instantiation
//
// The contract: an OOM abort inside any exported call — not just
// main — leaves the kind-2 record readable and carries no location (an
// allocation has no source position); and the glue must be able to
// instantiate an already-fetched module synchronously, the path
// AudioWorklets and workers need.
// ===========================================================================

describe("reliability: exported-call failures and sync instantiation", { skip: loadSkip }, () => {
  it("an OOM abort inside a non-main exported call traps with the kind-2 record and no location", async () => {
    const wasm = compileOk(
      `
      pub fn churn(n: i32) -> i32 {
        let mut a: Array[i32] = Array.new();
        let mut i = 0;
        while i < n {
          a.push(i);
          i += 1;
        }
        a.len()
      }

      fn main() -> i32 {
        0
      }
    `,
    );
    const instance = await instantiateRho(capMemoryAtOnePage(wasm).slice());
    const churn = instance.exports["churn"];
    assert.equal(typeof churn, "function", "churn is a host-callable export");
    assert.throws(
      () => churn(100000),
      /unreachable/,
      "the failed grow inside the exported call must trap",
    );
    const record = trapRecord(instance);
    assert.equal(record.kind, TRAP_KIND_OOM, "the record names out of memory");
    assert.ok(record.index > 0, "the record carries the refused allocation size");
    // The perf12 computed-fill pre-sizing pass rewrites churn's push loop
    // into one exact-capacity allocation, so the refused request is the
    // fill's own full buffer (100000 words, class-rounded) rather than a
    // doubling step: the kind-2 record, the operand law and the stranding
    // are unchanged, per the exact-capacity family's allocation-timing law.
    assert.ok(record.index >= 100000 * 4, `the recorded size is the precise fill's allocation, got ${record.index}`);
    // An allocation has no source position: the location words stay zero.
    assert.equal(record.length, 0, "the record names no length");
    assert.equal(record.offset, 0, "the record names no location");
    const after = instance.exports["__rho_live_objects"]();
    assert.equal(after, 1, "the growing array stays reachable in the trapped instance");
  });

  it("instantiates synchronously through new Module + new Instance with no imports", async () => {
    // AudioWorklets and some workers cannot await: the compiled bytes must
    // work through the synchronous constructor pair, no streaming step.
    const wasm = compileOk(
      `
      pub fn add(a: i32, b: i32) -> i32 {
        a + b
      }

      fn main() {
      }
    `,
    );
    const module = new WebAssembly.Module(wasm.slice().buffer);
    const instance = new WebAssembly.Instance(module, {});
    const add = instance.exports["add"];
    assert.equal(typeof add, "function", "add is a host-callable export");
    assert.equal(add(2, 3), 5, "the synchronously instantiated export computes");
    assert.equal(instance.exports["__rho_live_objects"](), 0, "clean leak check after the call");
  });
});

// ===========================================================================
// 9. The ABI version contract has a consumer
//
// The rho_abi section pins the format version; until now nothing read it.
// The version law: generated glue, declarations and module carry the same ABI
// version and refuse to work together when it differs — instantiateRho is
// the first consumer, refusing a module whose section names a version this
// host does not implement.
// ===========================================================================

describe("reliability: ABI version mismatch fails loudly", { skip: loadSkip }, () => {
  /** Byte-patch the rho_abi section's format version (its first payload byte). */
  const patchAbiVersion = (wasm, version) => {
    const b = Buffer.from(wasm);
    let off = 8; // past the magic + version header
    while (off < b.length) {
      const id = b[off++];
      let size = 0;
      let shift = 0;
      for (;;) {
        const byte = b[off++];
        size |= (byte & 0x7f) << shift;
        shift += 7;
        if ((byte & 0x80) === 0) break;
      }
      const bodyEnd = off + size; // off now sits at the section body's first byte
      if (id === 0) {
        const nameLen = b[off++];
        const name = b.toString("ascii", off, off + nameLen);
        const payload = off + nameLen;
        if (name === "rho_abi") {
          // version must encode in one byte for the patch below to stay
          // length-stable; 0..127 covers every test value.
          assert.ok(version < 128, "test versions must fit one LEB byte");
          b[payload] = version;
          return new Uint8Array(b);
        }
      }
      off = bodyEnd;
    }
    assert.fail("no rho_abi section found");
  };

  /** Strip the rho_abi custom section entirely. */
  const stripAbiSection = (wasm) => {
    const b = Buffer.from(wasm);
    let off = 8;
    while (off < b.length) {
      const sectionStart = off; // the id byte, where a removal would cut from
      const id = b[off++];
      let size = 0;
      let shift = 0;
      for (;;) {
        const byte = b[off++];
        size |= (byte & 0x7f) << shift;
        shift += 7;
        if ((byte & 0x80) === 0) break;
      }
      const bodyEnd = off + size;
      if (id === 0) {
        const nameLen = b[off++];
        const name = b.toString("ascii", off, off + nameLen);
        if (name === "rho_abi") {
          return new Uint8Array(
            Buffer.concat([b.subarray(0, sectionStart), b.subarray(bodyEnd)]),
          );
        }
      }
      off = bodyEnd;
    }
    assert.fail("no rho_abi section found");
  };

  const wasm = compileOk("fn main() -> i32 {\n  0\n}\n");

  it("instantiateRho refuses a module whose rho_abi version differs, naming both", async () => {
    const patched = patchAbiVersion(wasm, RHO_ABI_VERSION === 1 ? 2 : 1);
    await assert.rejects(
      () => instantiateRho(patched),
      (err) => {
        assert.equal(err.name, "RhoAbiMismatch");
        assert.ok(err instanceof Error);
        assert.match(err.message, new RegExp(`version ${RHO_ABI_VERSION === 1 ? 2 : 1}`));
        assert.match(err.message, new RegExp(`implements ${RHO_ABI_VERSION}`));
        assert.equal(err.moduleVersion, RHO_ABI_VERSION === 1 ? 2 : 1);
        assert.equal(err.hostVersion, RHO_ABI_VERSION);
        return true;
      },
      "a mismatched module must be refused before instantiation",
    );
  });

  it("a module without a rho_abi section still loads (the check applies when present)", async () => {
    const stripped = stripAbiSection(wasm);
    const instance = await instantiateRho(stripped);
    assert.equal(typeof instance.exports["main"], "function");
    assert.equal(instance.exports["__rho_live_objects"](), 0);
  });

  it("an unmodified module loads and readRhoAbiVersion reads the version back", async () => {
    assert.equal(readRhoAbiVersion(wasm), RHO_ABI_VERSION);
    const instance = await instantiateRho(wasm.slice());
    assert.equal(instance.exports["__rho_live_objects"](), 0);
  });
});

// ===========================================================================
// 9b. The boundary shim's iovec law, and the ABI version walk on hostile
// bytes (the 2026-12 boundary security review's pins).
//
// The WASI shims' fd_write/fd_read take the iovec arguments the module hands
// them, so those numbers are untrusted: before any byte moves, the iovec
// table, the result pointer and every span must sit inside linear memory, and
// a lie about any of them is refused with the shim's own EBADF — never a
// host-side RangeError escaping into the module call, and never a host copy
// or decode driven past the memory's end by a claimed length (one lying
// iovec once decoded ~500 MiB of host string out of a 64 KiB module).
// A compiled module never lies, so these laws need hand-built bytes: a
// minimal wasm module in the shape packages/cli/test/cli.test.mjs's
// buildFdWriteModule builds, with the lie baked into its data segment.
//
// The `readRhoAbiVersion` walk gets the same treatment from the other side:
// its inputs are section headers, also untrusted. A custom section whose
// name-length claim or size runs past the module's end is refused in bounded
// time and space — the walk once trusted the claim and built the string it
// described, dying of a 4 GiB host-heap exhaustion on a ~20-byte module.
// "No section" is the answer to bytes it cannot trust, and instantiateRho
// then leaves the module to the engine's own validation.
// ===========================================================================

/** LEB128 unsigned, one number to bytes (sizes, lengths, indices — u32 sites). */
function hostileLebu(n) {
  const out = [];
  do {
    let b = n & 0x7f;
    n >>>= 7;
    if (n > 0) b |= 0x80;
    out.push(b);
  } while (n > 0);
  return out;
}

/** LEB128 signed, for i32.const operands. */
function hostileLebs(n) {
  const out = [];
  for (;;) {
    const b = n & 0x7f;
    n >>= 7;
    const done = (n === 0 && (b & 0x40) === 0) || (n === -1 && (b & 0x40) !== 0);
    out.push(done ? b : b | 0x80);
    if (done) break;
  }
  return out;
}

/**
 * A minimal hand-built module importing the named WASI field, exporting a
 * 1-page memory and a `main` of type () -> i32 whose body makes the call and
 * RETURNS THE SHIM'S ANSWER (so a test reads the errno straight off
 * `main()`). `data` is a list of [offset, bytes] active segments; each offset
 * is the operand of an `i32.const` (0x41), which the spec decodes as a
 * SIGNED LEB128 — so it must spell `hostileLebs`, never the unsigned form
 * whose byte at 64..127 flips sign (0x40 unsigned == -64 signed) and whose
 * wider values (second byte 0x40..) do the same. Any in-memory address works.
 */
function buildHostileWasiModule(field, body, data = []) {
  const section = (id, contents) => [id, ...hostileLebu(contents.length), ...contents];
  const vec = (items) => [...hostileLebu(items.length), ...items.flat()];
  const name = (s) => [...hostileLebu(s.length), ...[...s].map((c) => c.charCodeAt(0))];
  const types = vec([
    [0x60, ...hostileLebu(4), 0x7f, 0x7f, 0x7f, 0x7f, 0x01, 0x7f], // (i32 x4) -> i32
    [0x60, 0x00, 0x01, 0x7f], // () -> i32
  ]);
  const imports = vec([[...name("wasi_snapshot_preview1"), ...name(field), 0x00, 0x00]]);
  const funcs = vec([[0x01]]);
  const memories = vec([[0x00, 0x01]]); // one memory, min 1 page, no maximum
  const exports = vec([
    [...name("memory"), 0x02, 0x00],
    [...name("main"), 0x00, 0x01],
  ]);
  const fullBody = [0x00, ...body, 0x0b]; // no local groups, the body, end
  const code = vec([[...hostileLebu(fullBody.length), ...fullBody]]);
  const dataSec = vec(data.map(([offset, payload]) => [
    0x00, 0x41, ...hostileLebs(offset), 0x0b, ...hostileLebu(payload.length), ...payload,
  ]));
  const parts = [
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    ...section(1, types),
    ...section(2, imports),
    ...section(3, funcs),
    ...section(5, memories),
    ...section(7, exports),
    ...section(10, code),
  ];
  if (data.length > 0) parts.push(...section(11, dataSec));
  return new Uint8Array(parts);
}

/** One iovec {ptr, len} as the 8 bytes the table entry holds. */
function hostileIovec(ptr, len) {
  return [ptr & 0xff, (ptr >>> 8) & 0xff, (ptr >>> 16) & 0xff, (ptr >>> 24) & 0xff,
    len & 0xff, (len >>> 8) & 0xff, (len >>> 16) & 0xff, (len >>> 24) & 0xff];
}

/** A call body: WASI(field)(fd, iovs, iovsLen, nwritten/nread), answer returned. */
function hostileCall(fnIndex, fd, iovs, iovsLen, nr) {
  return [0x41, ...hostileLebs(fd), 0x41, ...hostileLebs(iovs), 0x41, ...hostileLebs(iovsLen),
    0x41, ...hostileLebs(nr), 0x10, ...hostileLebu(fnIndex)];
}

/** WASI errno: bad file descriptor — the shims' one refusal value. */
const HOSTILE_EBADF = 8;
/** The stack discard, so a body can chain two calls and return the last errno. */
const HOSTILE_DROP = 0x1a;

describe("reliability: the hostile-module builder's data-offset encoding", { skip: loadSkip }, () => {
  // A data segment's offset is the operand of an `i32.const` (0x41 ... 0x0b),
  // and the spec decodes THAT operand as a SIGNED LEB128 — the unsigned
  // spelling silently corrupts: 64 encodes as the single byte 0x40, whose
  // sign bit the signed reader sets, so the segment lands at -64 and
  // instantiation dies of "data segment does not fit". The builder kept
  // every test offset under 64 for a while (where both spellings agree);
  // it now spells hostileLebs, so the harness self-tests the whole range —
  // a generated module at each encoding class must validate, instantiate,
  // and land its bytes at the INTENDED address.
  const OFFSET_CLASSES = [
    [64, "the first value where the unsigned byte (0x40) sign-flips"],
    [96, "mid single-byte flip region 64..127"],
    [127, "the last single-byte flip value (unsigned byte 0x7f)"],
    [10000, "two-byte region whose unsigned second byte (0x4e) sign-flips"],
    [65535, "the 1-page memory's last byte (three-byte signed encoding)"],
  ];
  for (const [offset, why] of OFFSET_CLASSES) {
    it(`a segment at offset ${offset} round-trips through validation and lands at ${offset} (${why})`, async () => {
      const payload = [0x41]; // one byte: 'A'
      const wasm = buildHostileWasiModule("fd_write", hostileCall(0, 1, 16, 1, 24), [
        [16, hostileIovec(offset, 1)], // the iovec names the intended address
        [offset, payload], // the segment claims that same address
      ]);
      assert.equal(WebAssembly.validate(wasm), true, "the module must validate");
      const seen = [];
      const instance = await instantiateRho(wasm, (text) => seen.push(text));
      assert.equal(instance.exports.main(), 0, "the honest call at the large offset answers SUCCESS");
      assert.deepEqual(seen, ["A"], "the shim read the span at the intended address");
      const bytes = new Uint8Array(instance.exports.memory.buffer);
      assert.equal(bytes[offset], 0x41, "the segment's byte sits at exactly the intended offset");
    });
  }

  it("the signed spelling is the fix: the unsigned one provably corrupts at 64", async () => {
    // The byte-level truth, pinned so a revert to the unsigned helper fails
    // HERE with the cause in the message, not three lines up in a layout
    // test. 64 spells [0xc0 0x00] signed but [0x40] unsigned, and 0x40's
    // sign bit makes the i32.const read -64 — so the old shape validated
    // fine (a constant expression is a constant expression) and only died
    // at instantiation, which is why the bug stayed silent under offsets
    // that happened to be small.
    assert.deepEqual(hostileLebu(64), [0x40], "unsigned: one byte, sign bit set");
    assert.deepEqual(hostileLebs(64), [0xc0, 0x00], "signed: sign bit clear in the first byte");
    const buggy = buildHostileWasiModule("fd_write", hostileCall(0, 1, 16, 1, 24), [
      [16, hostileIovec(64, 1)],
      // The segment offset the unsigned helper USED to emit: its byte shape
      // for 64 is exactly the signed encoding of -64.
      [-64, [0x41]],
    ]);
    assert.equal(WebAssembly.validate(buggy), true, "the corrupt shape is well-typed — validation alone never caught it");
    let err = null;
    try {
      await instantiateRho(buggy, () => {});
    } catch (e) {
      err = e;
    }
    assert.ok(err, "the unsigned spelling's -64 cannot instantiate: " + err);
  });
});

describe("reliability: the boundary shim's iovec law", { skip: loadSkip }, () => {
  it("fd_write with an honest iovec writes the span and answers 0 (the law's control)", async () => {
    // iovs at 16: {ptr 40, len 3}; payload "rho" at 40; nwritten cell at 32.
    const wasm = buildHostileWasiModule("fd_write", hostileCall(0, 1, 16, 1, 32), [
      [16, hostileIovec(40, 3)],
      [40, [..."rho"].map((c) => c.charCodeAt(0))],
    ]);
    const seen = [];
    const instance = await instantiateRho(wasm, (text) => seen.push(text));
    assert.equal(instance.exports.main(), 0, "an honest call answers SUCCESS (0)");
    assert.deepEqual(seen, ["rho"], "the span's bytes arrive decoded");
  });

  it("fd_write refuses a span claimed past the memory's end with EBADF, writing nothing", async () => {
    // The iovec claims len 0xfffffff0 from ptr 40 — far past the 1-page memory.
    const wasm = buildHostileWasiModule("fd_write", hostileCall(0, 1, 16, 1, 32), [
      [16, hostileIovec(40, 0xfffffff0)],
    ]);
    const seen = [];
    const instance = await instantiateRho(wasm, (text) => seen.push(text));
    let err = null;
    try {
      assert.equal(instance.exports.main(), HOSTILE_EBADF, "the lie is refused with EBADF");
    } catch (e) {
      err = e;
    }
    assert.equal(err, null, `no host exception may escape the shim: ${err?.constructor?.name}`);
    assert.deepEqual(seen, [], "nothing is written");
  });

  it("fd_write refuses an iovec table that runs past the memory's end", async () => {
    // iovs = 1,000,000 with a 64 KiB memory: the claimed table leaves the module.
    const wasm = buildHostileWasiModule("fd_write", hostileCall(0, 1, 1_000_000, 1, 32));
    const instance = await instantiateRho(wasm, () => {});
    assert.equal(instance.exports.main(), HOSTILE_EBADF);
    // The same refusal when the LENGTH claims the room (iovsLen 2^30 entries
    // would need 8 GiB of table): no loop over entries that do not exist.
    const hugeCount = buildHostileWasiModule("fd_write", hostileCall(0, 1, 16, 2 ** 30, 32));
    const instance2 = await instantiateRho(hugeCount, () => {});
    assert.equal(instance2.exports.main(), HOSTILE_EBADF);
  });

  it("fd_write refuses a result pointer outside the memory", async () => {
    const wasm = buildHostileWasiModule("fd_write",
      hostileCall(0, 1, 16, 1, 1_000_000), [[16, hostileIovec(40, 3)]]);
    const instance = await instantiateRho(wasm, () => {});
    assert.equal(instance.exports.main(), HOSTILE_EBADF);
  });

  it("fd_write refuses the F4 amplification probe before decoding anything", async () => {
    // The security review's F4 probe in full: 8000 iovecs (a 64,000-byte
    // table, still inside the 64 KiB memory) each claiming an over-long
    // span. Before the span law this call decoded ~500 MiB of host string
    // out of 64 KiB of module; now the FIRST span check refuses, so the
    // whole call must cost no decode work at all — pinned with a bound,
    // like the version walk's refusal above.
    const entries = [];
    for (let i = 0; i < 8000; i += 1) entries.push(hostileIovec(0, 0xfffffff0));
    // The 64,000-byte table sits at 0..64000; the result cell at 64500 is
    // past it (inside the 1-page memory) so the table and the cell cannot
    // overlap.
    const wasm = buildHostileWasiModule("fd_write",
      hostileCall(0, 1, 0, 8000, 64500), [[0, entries.flat()]]);
    const seen = [];
    const t0 = Date.now();
    const instance = await instantiateRho(wasm, (text) => seen.push(text));
    assert.equal(instance.exports.main(), HOSTILE_EBADF);
    assert.ok(Date.now() - t0 < 1000, "the 8000-span refusal must be bounded");
    assert.deepEqual(seen, [], "zero characters decoded");
  });

  it("fd_write refuses a table whose second span lies, writing nothing", async () => {
    // One honest span and then a lie: every span is checked before the
    // shim exposes anything, so an honest first span must not leak its
    // bytes when a later entry fails the walk.
    const wasm = buildHostileWasiModule("fd_write", hostileCall(0, 1, 16, 2, 32), [
      [16, [...hostileIovec(40, 3), ...hostileIovec(40, 0xfffffff0)]],
      [40, [..."rho"].map((c) => c.charCodeAt(0))],
    ]);
    const seen = [];
    const instance = await instantiateRho(wasm, (text) => seen.push(text));
    assert.equal(instance.exports.main(), HOSTILE_EBADF);
    assert.deepEqual(seen, [], "the honest first span's bytes never reach the sink");
  });

  it("aliased honest iovecs write every span and count every byte", async () => {
    // The accepted residual risk, pinned as semantics: 64 iovecs all
    // pointing at the same 3 bytes do 64 spans of honest work (bounded by
    // the table the module itself built) — the sink can meter, and the
    // nwritten count is exact. The body drops the errno and returns the
    // nwritten cell instead, so the count is read off main(). Layout: the
    // 512-byte table at 0, the result cell at 520 and the payload at 528 —
    // all three disjoint.
    const drop = 0x1a;
    const loadNwritten = [0x41, 0x88, 0x04, 0x28, 0x00, 0x00]; // i32.const 520; i32.load
    const entries = [];
    for (let i = 0; i < 64; i += 1) entries.push(hostileIovec(528, 3));
    const table = entries.flat();
    const payload = [..."rho"].map((c) => c.charCodeAt(0));
    const wasm = buildHostileWasiModule("fd_write",
      [...hostileCall(0, 1, 0, 64, 520), drop, ...loadNwritten],
      [[0, table], [528, payload]]);
    const seen = [];
    const instance = await instantiateRho(wasm, (text) => seen.push(text));
    assert.equal(instance.exports.main(), 64 * 3, "nwritten counts aliased bytes");
    assert.deepEqual(seen, ["rho".repeat(64)], "one write call carrying all 64 spans");
    // The CLI's byte shim mirrors the same table honestly — and because
    // aliased spans are not CONTIGUOUS, each span is its own write call
    // (the byte shim never builds one host allocation for the whole call,
    // which is the review's reason this residual is acceptable).
    const { wasiByteImports } = await import("../packages/cli/dist/wasi.js");
    const byteWasm = buildHostileWasiModule("fd_write",
      [...hostileCall(0, 1, 0, 64, 520), drop, ...loadNwritten],
      [[0, table], [528, payload]]);
    const chunks = [];
    const host = wasiByteImports((bytes) => chunks.push(bytes), () => null);
    const { instance: byteInstance } = await WebAssembly.instantiate(byteWasm, host.imports);
    host.attach(byteInstance);
    assert.equal(byteInstance.exports.main(), 64 * 3);
    assert.equal(chunks.length, 64, "one write per span, never one big allocation");
    for (const chunk of chunks) assert.deepEqual([...chunk], [..."rho"].map((c) => c.charCodeAt(0)));
  });

  it("fd_write finishes a multi-byte char cut in two by an iovec boundary", async () => {
    // The streaming-decode law: the two bytes of 'é' (C3 A9) arrive as two
    // one-byte spans, so no single span is valid UTF-8 — the decoder must
    // hold the incomplete sequence and finish it with the next span, and
    // the sink sees one character, never two replacement marks.
    const wasm = buildHostileWasiModule("fd_write", hostileCall(0, 1, 16, 2, 32), [
      [16, [...hostileIovec(40, 1), ...hostileIovec(41, 1)]],
      [40, [0xc3, 0xa9]],
    ]);
    const seen = [];
    const instance = await instantiateRho(wasm, (text) => seen.push(text));
    assert.equal(instance.exports.main(), 0, "an honest split call answers SUCCESS (0)");
    assert.deepEqual(seen, ["\u00e9"], "the two half-spans decode to the one character");
    // The astral case: '😀' is four UTF-8 bytes, each its own span. The
    // four-entry table spans 16..48, so the payload (100..104) and the count
    // cell (108..112) sit past it — disjoint, or the table's own bytes would
    // lie. The payload sits at 100, deliberately past the 64 mark where an
    // unsigned offset LEB would sign-flip: the builder spells i32.const
    // operands with the spec's signed encoding, so any address lands.
    const four = buildHostileWasiModule("fd_write", hostileCall(0, 1, 16, 4, 108), [
      [16, [...hostileIovec(100, 1), ...hostileIovec(101, 1), ...hostileIovec(102, 1), ...hostileIovec(103, 1)]],
      [100, [0xf0, 0x9f, 0x98, 0x80]],
    ]);
    const seen4 = [];
    const instance4 = await instantiateRho(four, (text) => seen4.push(text));
    assert.equal(instance4.exports.main(), 0);
    assert.deepEqual(seen4, ["\u{1f600}"], "a four-way split astral char reassembles");
  });

  it("fd_read refuses a table whose second span lies without consuming anything from the source", async () => {
    // The span law is a PRE-PASS: every span is validated before the first
    // pull, so a lie in a later entry must not cost the honest earlier spans
    // their input. The body makes the lying two-span call and then an honest
    // single-span call, returning the second errno; the honest call must
    // receive the stream's FIRST chunk — the refused call consumed nothing
    // and left the memory exactly as it found it. (Before the pre-pass the
    // fill pulled as the walk reached each span: the lying call ate the
    // first chunk and landed its bytes before the lie was seen, and the
    // follow-up call got the second chunk.)
    const wasm = buildHostileWasiModule("fd_read",
      [...hostileCall(0, 0, 16, 2, 32), HOSTILE_DROP, ...hostileCall(0, 0, 16, 1, 52)], [
      [16, [...hostileIovec(40, 8), ...hostileIovec(40, 0xfffffff0)]],
      [32, [0xaa, 0xbb, 0xcc, 0xdd]], // call 1's nread sentinel, never overwritten
      [40, new Array(8).fill(0)], // the span both calls fill
      [52, [0xee, 0xee, 0xee, 0xee]], // call 2's nread sentinel
    ]);
    const chunks = [new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]), new Uint8Array([9, 10, 11, 12, 13, 14, 15, 16])];
    let consulted = 0;
    const instance = await instantiateRho(wasm, () => {}, () => {
      consulted += 1;
      return chunks.shift() ?? null;
    });
    assert.equal(instance.exports.main(), 0, "the honest follow-up call succeeds");
    assert.equal(consulted, 1, "the refused call consulted the source zero times");
    assert.equal(chunks.length, 1, "the stream's second chunk was never needed");
    const bytes = new Uint8Array(instance.exports.memory.buffer);
    assert.deepEqual([...bytes.subarray(40, 48)], [1, 2, 3, 4, 5, 6, 7, 8],
      "the stream's first chunk was still there for the next call");
    assert.deepEqual([...bytes.subarray(32, 36)], [0xaa, 0xbb, 0xcc, 0xdd],
      "the refused call left its nread cell untouched");
    assert.deepEqual([...bytes.subarray(52, 56)], [8, 0, 0, 0], "the honest call's nread counts its span");
  });

  it("the CLI's byte-mode fd_read refuses a later lie without consuming anything either", async () => {
    // The byte shim's mirror of the pre-pass pin above: its fd_read shares
    // the compiler shim's law, so the same two-call module must behave the
    // same — the refused call consumes nothing and the honest follow-up call
    // gets the stream's first chunk.
    const { wasiByteImports } = await import("../packages/cli/dist/wasi.js");
    const wasm = buildHostileWasiModule("fd_read",
      [...hostileCall(0, 0, 16, 2, 32), HOSTILE_DROP, ...hostileCall(0, 0, 16, 1, 52)], [
      [16, [...hostileIovec(40, 8), ...hostileIovec(40, 0xfffffff0)]],
      [32, [0xaa, 0xbb, 0xcc, 0xdd]], // call 1's nread sentinel, never overwritten
      [40, new Array(8).fill(0)], // the span both calls fill
      [52, [0xee, 0xee, 0xee, 0xee]], // call 2's nread sentinel
    ]);
    const chunks = [new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]), new Uint8Array([9, 10, 11, 12, 13, 14, 15, 16])];
    let consulted = 0;
    const host = wasiByteImports(() => {}, () => {
      consulted += 1;
      return chunks.shift() ?? null;
    });
    const { instance } = await WebAssembly.instantiate(wasm, host.imports);
    host.attach(instance);
    assert.equal(instance.exports.main(), 0, "the honest follow-up call succeeds");
    assert.equal(consulted, 1, "the refused call consulted the source zero times");
    assert.equal(chunks.length, 1, "the stream's second chunk was never needed");
    const bytes = new Uint8Array(instance.exports.memory.buffer);
    assert.deepEqual([...bytes.subarray(40, 48)], [1, 2, 3, 4, 5, 6, 7, 8],
      "the stream's first chunk was still there for the next call");
    assert.deepEqual([...bytes.subarray(32, 36)], [0xaa, 0xbb, 0xcc, 0xdd],
      "the refused call left its nread cell untouched");
    assert.deepEqual([...bytes.subarray(52, 56)], [8, 0, 0, 0], "the honest call's nread counts its span");
  });

  it("the CLI's byte-mode fd_read refuses the same lies the same way", async () => {
    // The byte shim's fd_read mirror: the text shim's refusal above is
    // pinned for the compiler shim, so the byte shim pins its own fd_read
    // too — a lying span never consults the source.
    const { wasiByteImports } = await import("../packages/cli/dist/wasi.js");
    const wasm = buildHostileWasiModule("fd_read", hostileCall(0, 0, 16, 1, 32), [
      [16, hostileIovec(40, 0xfffffff0)],
    ]);
    let consulted = 0;
    const host = wasiByteImports(() => {}, () => {
      consulted += 1;
      return new Uint8Array(8);
    });
    const { instance } = await WebAssembly.instantiate(wasm, host.imports);
    host.attach(instance);
    assert.equal(instance.exports.main(), HOSTILE_EBADF);
    assert.equal(consulted, 0, "no byte moves before the refusal");
  });

  it("fd_read refuses a lying span with EBADF and never consults the input source", async () => {
    const wasm = buildHostileWasiModule("fd_read", hostileCall(0, 0, 16, 1, 32), [
      [16, hostileIovec(40, 0xfffffff0)],
    ]);
    let consulted = 0;
    const instance = await instantiateRho(wasm, () => {}, () => {
      consulted += 1;
      return new Uint8Array(8);
    });
    assert.equal(instance.exports.main(), HOSTILE_EBADF);
    assert.equal(consulted, 0, "the refusal comes before any byte moves");
  });

  it("fd_read with an honest iovec fills the span from the source (the law's control)", async () => {
    const wasm = buildHostileWasiModule("fd_read", hostileCall(0, 0, 16, 1, 32), [
      [16, hostileIovec(40, 8)],
    ]);
    const instance = await instantiateRho(wasm, () => {}, () => new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]));
    assert.equal(instance.exports.main(), 0);
    const bytes = new Uint8Array(instance.exports.memory.buffer);
    assert.deepEqual([...bytes.subarray(40, 48)], [1, 2, 3, 4, 5, 6, 7, 8], "the bytes landed in the span");
  });

  it("the CLI's byte-mode shim refuses the same lies the same way", async () => {
    const { wasiByteImports } = await import("../packages/cli/dist/wasi.js");
    const wasm = buildHostileWasiModule("fd_write", hostileCall(0, 1, 16, 1, 32), [
      [16, hostileIovec(40, 0xfffffff0)],
    ]);
    const seen = [];
    const host = wasiByteImports((bytes) => seen.push(bytes), () => null);
    const { instance } = await WebAssembly.instantiate(wasm, host.imports);
    host.attach(instance);
    assert.equal(instance.exports.main(), HOSTILE_EBADF, "the byte shim's law matches the text shim's");
    assert.deepEqual(seen, []);
  });
});

describe("reliability: the ABI version walk on hostile bytes", { skip: loadSkip }, () => {
  it("refuses a custom section whose name-length claim runs past the module, in bounded time", () => {
    // A ~20-byte module claiming a 2^27-byte section name: the walk must not
    // build the string the claim describes (it once died of a 4 GiB V8-heap
    // exhaustion doing exactly that). "No section" — the engine's own
    // validation then answers for the module.
    const claimed = 2 ** 27;
    const nameLeb = hostileLebu(claimed);
    const evil = new Uint8Array([
      0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
      0x00, ...hostileLebu(nameLeb.length + 3), ...nameLeb, 0x61, 0x62, 0x63,
    ]);
    const t0 = Date.now();
    assert.equal(readRhoAbiVersion(evil), undefined, "a header the bytes cannot back is no section");
    assert.ok(Date.now() - t0 < 1000, "the refusal must be bounded");
  });

  it("accumulates name-length LEBs exactly at the name site too (the F2 twin)", () => {
    // F2's pin above covers the SIZE LEB the old int32 accumulation read
    // negative; this is the same hostile encoding at the NAME-LENGTH
    // site: five LEB bytes claiming 2^32-1 — a value `|=`-into-int32
    // turned negative (a negative claim would sneak past `p + len`).
    // Exact accumulation reads 4294967295, the claim cannot fit the
    // module, and the walk answers no section in bounded time.
    const nameLeb = [0xff, 0xff, 0xff, 0xff, 0x0f]; // 2^32-1, five bytes
    const evil = new Uint8Array([
      0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
      0x00, ...hostileLebu(nameLeb.length + 3), ...nameLeb, 0x61, 0x62, 0x63,
    ]);
    const t0 = Date.now();
    assert.equal(readRhoAbiVersion(evil), undefined, "the exact claim 2^32-1 fits no module");
    assert.ok(Date.now() - t0 < 1000, "the refusal must be bounded");
    // And the honest twin: the same site spelled with a padded-but-legal
    // encoding (0 in five bytes) still reads EXACTLY zero — the walk then
    // simply sees a custom section whose (empty) name is not rho_abi.
    const zeroLeb = [0x80, 0x80, 0x80, 0x80, 0x00]; // 0, five bytes (legal)
    const padded = new Uint8Array([
      0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
      0x00, 0x08, ...zeroLeb, 0x61, 0x62, 0x63,
    ]);
    assert.equal(readRhoAbiVersion(padded), undefined, "an empty name is no rho_abi section, and the walk did not derail");
  });

  it("refuses a section size that leaves the module or rewinds the walk", () => {
    // size 0x0fffffff against a 12-byte module: past the end.
    const past = new Uint8Array([
      0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
      0x01, ...hostileLebu(0x0fffffff), 0x00,
    ]);
    assert.equal(readRhoAbiVersion(past), undefined);
    // size ff ff ff ff 0f: five LEB bytes, a claim the int32 reading of the
    // old walk turned negative (rewinding the cursor). The + walk reads the
    // true value and refuses the overrun.
    const rewind = new Uint8Array([
      0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
      0x01, 0xff, 0xff, 0xff, 0xff, 0x0f, 0x0f, 0x00, 0x00, 0x00,
    ]);
    assert.equal(readRhoAbiVersion(rewind), undefined);
  });

  it("a truncated rho_abi section names no version (metadata, not a guess)", () => {
    // The section's name is whole; the version bytes are cut off by the
    // module's end. Reading past the module would invent a version — the
    // walk reports no section instead, and the engine answers for the module.
    const body = [...hostileLebu(7), ..."rho_abi"].map((x) => (typeof x === "number" ? x : x.charCodeAt(0)));
    const evil = new Uint8Array([
      0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
      0x00, ...hostileLebu(body.length), ...body,
    ]);
    assert.equal(readRhoAbiVersion(evil), undefined);
    assert.equal(readRhoAbiVersion(evil), undefined, "the answer is stable");
  });
});

// ===========================================================================
// 10. The instance contract after a trap
//
// The instance contract after a failure. One module
// carries a trapping export per trap class, each of which allocates exactly
// one heap object before trapping, so the stranded-object law is uniform:
// what the trap leaves behind is pinned per class, and what calling another
// export on the SAME instance then does is pinned once for all four.
//
//   - The trap escapes as exactly a WebAssembly.RuntimeError, with the
//     record's kind word and operands filled.
//   - The record stays PENDING after later clean calls: it is
//     write-on-trap, and only main's prologue clears it — the kind word
//     alone, leaving the operand words of the trapped call readable.
//   - The trapped call's heap objects stay stranded (traps unwind without
//     the reference-counting cleanups): exactly +1 live object per trap,
//     and main() does not reclaim them either.
//   - The instance is REUSABLE for clean calls: results stay bit-identical,
//     the live count does not move, and every export's prologue resets the
//     frame-charged global, so re-entry after a budget trap is not poisoned.
//
// It is reusable, never pristine — which is why the playground's exports
// panel instantiates a fresh module per call instead of reusing one.
// ===========================================================================

const CONTRACT_SOURCE = `pub fn trapOOB(i: i32) -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(7);
  a.get(i)
}

pub fn trapDiv(a: i32, b: i32) -> i32 {
  let mut s: Array[i32] = Array.new();
  s.push(a);
  a / b
}

fn recurse(n: i32) -> i32 {
  1 + recurse(n + 1)
}

pub fn trapDepth(n: i32) -> i32 {
  let mut a: Array[i32] = Array.new();
  a.push(1);
  recurse(n)
}

pub fn churn(n: i32) -> i32 {
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  while i < n {
    a.push(i);
    i += 1;
  }
  a.len()
}

pub fn add(a: i32, b: i32) -> i32 {
  a + b
}

pub fn cleanDeep(n: i32) -> i32 {
  if n <= 0 {
    0
  } else {
    1 + cleanDeep(n - 1)
  }
}

fn main() -> i32 {
  0
}
`;

describe("reliability: the instance contract after a trap", { skip: loadSkip }, () => {
  const wasm = compileOk(CONTRACT_SOURCE);

  /**
   * The reuse half of the contract, shared by all four trap classes: a
   * clean call computes identically, re-entry is not poisoned (the next
   * export resets the stack counter, exercised past half the budget), the
   * record stays pending, and clean calls neither reclaim nor add to the
   * stranded set.
   */
  async function assertReusable(instance, liveAfterTrap, recordAfterTrap) {
    const E = instance.exports;
    assert.equal(E.add(20, 22), 42, "a clean call on the trapped instance computes");
    assert.equal(
      E.cleanDeep(3000),
      3000,
      "re-entry is not poisoned: the next export's prologue resets the stack counter",
    );
    const record = trapRecord(instance);
    assert.equal(record.kind, recordAfterTrap.kind, "the record stays pending across clean calls");
    assert.equal(
      E.__rho_live_objects(),
      liveAfterTrap,
      "clean calls neither reclaim nor add to the stranded set",
    );
  }

  it("an out-of-bounds access traps with the kind-1 record and strands exactly its array", async () => {
    const instance = await instantiateRho(wasm.slice());
    assert.equal(instance.exports.__rho_live_objects(), 0, "the fresh instance starts clean");
    assert.throws(() => instance.exports.trapOOB(5), WebAssembly.RuntimeError);
    const record = trapRecord(instance);
    assert.equal(record.kind, TRAP_KIND_INDEX_OOB, "the record names index out of bounds");
    assert.equal(record.index, 5, "the record carries the index");
    assert.equal(record.length, 1, "the record carries the array's length");
    assert.ok(record.offset > 0, "the record carries the access's source offset");
    await assertReusable(instance, 1, record);
  });

  it("a division fault (divisor zero, and i32 MIN / -1) traps with the kind-3 record", async () => {
    const instance = await instantiateRho(wasm.slice());
    // Divisor zero: the record carries the operands' low words, divisor
    // first, and the division site's offset.
    assert.throws(() => instance.exports.trapDiv(9, 0), WebAssembly.RuntimeError);
    let record = trapRecord(instance);
    assert.equal(record.kind, TRAP_KIND_DIV_FAULT, "the record names the division fault");
    assert.equal(record.index, 0, "the record's first operand is the divisor");
    assert.equal(record.length, 9, "the record's second operand is the dividend");
    assert.ok(record.offset > 0, "the record carries the division site's offset");
    await assertReusable(instance, 1, record);

    // MIN / -1 is the same trap class (the hardware overflow case): the
    // divisor lands in the record and the instance survives it too.
    assert.throws(
      () => instance.exports.trapDiv(-2147483648, -1),
      WebAssembly.RuntimeError,
      "MIN / -1 must trap like a zero divisor",
    );
    record = trapRecord(instance);
    assert.equal(record.kind, 3, "the overflow case names the same kind");
    assert.equal(record.index, -1, "the record's first operand is the divisor");
    assert.equal(record.length, -2147483648, "the record's second operand is the dividend");
    // Stranding is per trap: the fresh array of this call joins the first
    // call's stranded array.
    assert.equal(
      instance.exports.__rho_live_objects(),
      2,
      "each trapped call strands exactly its own array",
    );
  });

  it("a stack-budget overflow traps with the kind-4 record and leaves the frame counter reset for the next export", async () => {
    const instance = await instantiateRho(wasm.slice());
    assert.throws(() => instance.exports.trapDepth(0), WebAssembly.RuntimeError);
    const record = trapRecord(instance);
    assert.equal(record.kind, TRAP_KIND_STACK, "the record names the stack-budget overflow");
    assert.equal(record.index, 524288, "the record carries the budget in bytes");
    assert.ok(record.length > 0 && record.length <= 524288, "the record carries the charged bytes, at or under the budget");
    assert.ok(record.offset > 0, "the record carries the recursive function's declaration");
    // The reuse law is the interesting one here: a trap unwinds the whole
    // wasm stack without running any return path, so the charged-bytes
    // global stays wherever the trap found it — but every export's prologue
    // resets it, and cleanDeep(3000) proves re-entry is not poisoned (the
    // record's own kind-4 check would trip immediately on a poisoned
    // counter).
    await assertReusable(instance, 1, record);
  });

  it("an out-of-memory abort traps with the kind-2 record and strands the growing array", async () => {
    const instance = await instantiateRho(capMemoryAtOnePage(wasm).slice());
    assert.throws(() => instance.exports.churn(100000), WebAssembly.RuntimeError);
    const record = trapRecord(instance);
    assert.equal(record.kind, TRAP_KIND_OOM, "the record names out of memory");
    assert.ok(record.index > 0, "the record carries the refused allocation size");
    // The perf12 precise fill refuses at its own full allocation (see the
    // churn record law above), not at a doubling step.
    assert.ok(record.index >= 100000 * 4, `the recorded size is the precise fill's allocation, got ${record.index}`);
    assert.equal(record.length, 0, "an allocation has no length operand");
    assert.equal(record.offset, 0, "an allocation has no source position to name");
    await assertReusable(instance, 1, record);
  });

  it("only main's prologue clears the pending flag; stranded objects stay counted", async () => {
    const instance = await instantiateRho(wasm.slice());
    assert.throws(() => instance.exports.trapOOB(3), WebAssembly.RuntimeError);
    const trapped = trapRecord(instance);
    assert.equal(trapped.kind, 1);
    // A clean call leaves the record exactly as the trap wrote it.
    assert.equal(instance.exports.add(1, 2), 3);
    assert.deepEqual(trapRecord(instance), trapped, "a clean call does not touch the record");
    // main()'s prologue clears the pending flag — the kind word alone.
    assert.equal(instance.exports.main(), 0);
    const afterMain = trapRecord(instance);
    assert.equal(afterMain.kind, 0, "main's prologue cleared the kind flag");
    assert.equal(afterMain.index, trapped.index, "the operand words survive the clear");
    assert.equal(afterMain.length, trapped.length, "the operand words survive the clear");
    assert.equal(afterMain.offset, trapped.offset, "the operand words survive the clear");
    // The stranded array is unreachable but never reclaimed: the live count
    // is exactly what the trap left, and stays there.
    assert.equal(instance.exports.__rho_live_objects(), 1, "main() does not reclaim stranded objects");
    assert.equal(instance.exports.add(3, 4), 7, "the instance still computes after main()");
  });
});

// ===========================================================================
// 11. Host-driven soak
//
// The §5 soak runs inside one program; this one churns from the HOST: a
// long loop of exported `soakStep` calls, each building two strings
// (allocation) and dropping them (release), with periodic long spikes so
// the allocator's high-water is real. Deterministic: the call sequence and
// every string length are fixed functions of the loop index, and the JS
// mirror recomputes the exact checksum the calls must return. The laws:
//
//   - the checksum matches the mirror exactly (sentinels -1/-2 would mean
//     compare or length corruption);
//   - zero live objects after every leg — every string built across the
//     whole soak is reclaimed;
//   - no net memory growth: the 30k-call leg never exceeds the high-water
//     a 512-call warmup cycle (including one spike) reached on the same
//     instance.
//
// Scale: the CI leg is a fixed 30,000 calls plus 8 full program runs
// (seconds — the file's whole budget stays far under the ~90 s gate).
// RHO_SOAK_LONG=1 scales the loop to 2,000,000 calls and 40 program runs,
// a minutes-scale run for a local machine. A wall-clock budget stops the
// loop early on a pathologically slow machine; every invariant above holds
// over whatever work ran (the mirror is computed over the calls actually
// made).
// ===========================================================================

const SOAK_LONG = process.env.RHO_SOAK_LONG !== undefined && process.env.RHO_SOAK_LONG !== "";
const SOAK_CALLS = SOAK_LONG ? 2000000 : 30000;
const SOAK_PROGRAM_RUNS = SOAK_LONG ? 40 : 8;
const SOAK_BUDGET_MS = SOAK_LONG ? 600000 : 60000;
// Every 512th call spikes to a 4,000-character string pair (8 KB of live
// churn in one call — the build loop is quadratic in the length, so the
// spike stays cheap), so the memory bound below means something: the
// allocator must reuse the spike's high-water, not grow.
const SPIKE_CYCLE = 512;
const SPIKE_AT = 256;
const SPIKE_LEN = 4000;
const soakN = (i) => (i % SPIKE_CYCLE === SPIKE_AT ? SPIKE_LEN : (i * 7) % 997);

/** JS mirror of one soakStep(n) call: the char-code sum over the built string. */
function soakStepChecksum(n) {
  let sum = 0;
  for (let k = 0; k < n; k++) sum += 97 + (k % 26);
  return sum;
}

function soakChecksumMirror(calls) {
  let sum = 0n;
  for (let i = 0; i < calls; i++) sum += BigInt(soakStepChecksum(soakN(i)));
  return sum;
}

describe("reliability: host-driven soak", { skip: loadSkip }, () => {
  const wasm = compileOk(SOAK_SOURCE);

  it(`${SOAK_CALLS} exported calls with allocation churn end clean and do not grow memory`, async () => {
    const instance = await instantiateRho(wasm.slice());
    // The warmup cycle reaches the allocator's high-water (the spike
    // included); the full soak must never exceed it.
    let acc = 0n;
    for (let i = 0; i < SPIKE_CYCLE; i++) acc += BigInt(instance.exports.soakStep(soakN(i)));
    assert.equal(acc, soakChecksumMirror(SPIKE_CYCLE), "warmup checksum");
    assert.equal(instance.exports.__rho_live_objects(), 0, "warmup leaves nothing live");
    const warmBytes = instance.exports.memory.buffer.byteLength;

    let ran = 0;
    const t0 = Date.now();
    for (let i = SPIKE_CYCLE; i < SPIKE_CYCLE + SOAK_CALLS; i++) {
      acc += BigInt(instance.exports.soakStep(soakN(i)));
      ran++;
      if ((ran & 0x3fff) === 0 && Date.now() - t0 > SOAK_BUDGET_MS) break;
    }
    assert.equal(
      acc,
      soakChecksumMirror(SPIKE_CYCLE + ran),
      `checksum over ${ran} calls (sentinels -1/-2 would mean corruption)`,
    );
    assert.equal(
      instance.exports.__rho_live_objects(),
      0,
      "zero live objects after the whole churn loop",
    );
    const churnBytes = instance.exports.memory.buffer.byteLength;
    assert.ok(
      churnBytes <= warmBytes,
      `no net memory growth: warmup high-water ${warmBytes} bytes, ` +
        `after ${ran} calls ${churnBytes} bytes`,
    );
    if (Date.now() - t0 > SOAK_BUDGET_MS) {
      console.log(`  soak note: the ${SOAK_BUDGET_MS / 1000}s budget stopped the loop after ${ran} calls`);
    }
  });

  it(`${SOAK_PROGRAM_RUNS} full program runs (fresh instance each) end clean with identical results`, async () => {
    // One run computes the expected main() value; every further run — a
    // fresh instance of the same bytes each time — must return exactly it
    // and end at zero live objects.
    const first = await instantiateRho(wasm.slice());
    const expected = first.exports.main();
    assert.equal(BigInt(expected), soakChecksum(200000), "main() is the §5 soak checksum");
    assert.equal(first.exports.__rho_live_objects(), 0);
    for (let k = 1; k < SOAK_PROGRAM_RUNS; k++) {
      const instance = await instantiateRho(wasm.slice());
      assert.equal(instance.exports.main(), expected, `program run ${k}`);
      assert.equal(instance.exports.__rho_live_objects(), 0, `program run ${k} ends clean`);
    }
  });
});
