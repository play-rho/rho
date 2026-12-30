import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, compileProject, instantiateRho, EmitReport } from "../src/index.js";

/**
 * The build report (`EmitOptions.onReport`) and the run-report
 * instrumentation (`EmitOptions.counters`): the report's numbers are read
 * off the emitted sections, so the pins here decode the wasm bytes
 * independently and hold the report to them — the per-function weights sum
 * to the code section's payload, the section total to its encoded size, the
 * data total to the data section's. The keep chains are the reachability
 * walk's first-discovery edges; the tree-shaken list is what the walk
 * dropped. The counters build is pinned over a real run: the instrumented
 * module answers main() identically, the counter table ends with the
 * allocating sites' traffic, and the leak counter stays at zero.
 */

/**
 * Decode one module's section table: id, encoded size (id byte + size
 * prefix + payload), and payload size per section id. Independent of the
 * emitter — a plain walk over the LEB-prefixed sections.
 */
function decodeSections(wasm: Uint8Array): Map<number, { encoded: number; payload: number }> {
  const readU32 = (p: number): [number, number] => {
    let result = 0;
    let shift = 0;
    let at = p;
    for (;;) {
      const byte = wasm[at++]!;
      result |= (byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) break;
      shift += 7;
    }
    return [result >>> 0, at];
  };
  const sections = new Map<number, { encoded: number; payload: number }>();
  let p = 8; // magic + version
  while (p < wasm.length) {
    const id = wasm[p++]!;
    const [size, after] = readU32(p);
    const prefix = after - p;
    sections.set(id, { encoded: 1 + prefix + size, payload: size });
    p = after + size;
  }
  return sections;
}

/** Unsigned LEB128 byte length — the law the report's own math uses. */
function lebLength(n: number): number {
  let len = 1;
  while (n >= 0x80) {
    n = Math.floor(n / 128);
    len += 1;
  }
  return len;
}

/** Compile a source with the report sink and return both. */
function compileReported(source: string, counters = false): { wasm: Uint8Array; report: EmitReport } {
  const sink: { report?: EmitReport } = {};
  const result = compile(source, { path: "report-pin.rho", build: { ...(counters ? { counters: true } : {}), onReport: (r) => (sink.report = r) } });
  assert.equal(result.ok, true, `the reported program must compile: ${result.diagnostics[0]?.message ?? ""}`);
  assert.ok(sink.report, "the compiler must call the report sink");
  return { wasm: result.wasm!, report: sink.report! };
}

/**
 * A program with one call chain and one unused pair. The chain functions
 * carry three loops of guarded arithmetic each — past the inliner's
 * 30-instruction body budget (inline.ts INLINE_BODY_BUDGET), so the three
 * stay distinct functions in the emitted module instead of folding into
 * main.
 */
const FAT_BODY = (name: string): string => `fn ${name}(n: i32) -> i32 {
  let mut a: Array[i32] = Array.new();
  let mut i = 0;
  let mut acc = 0;
  while i < n {
    a.push(i + 1);
    acc += a.get(i) * 2;
    if acc > 1000 { acc -= 7; }
    if acc > 2000 { acc -= 11; }
    if acc > 3000 { acc -= 13; }
    a.set(i, acc - 1);
    i += 1;
  }
  let mut j = 0;
  while j < n {
    acc += a.get(j) + a.get(j) * 2;
    if acc < 100 { acc += 3; }
    if acc < 200 { acc += 5; }
    if acc < 300 { acc += 7; }
    j += 1;
  }
  let mut k = 0;
  while k < n {
    acc += a.get(k) - k;
    if acc > 500 { acc -= 2; }
    if acc > 600 { acc -= 3; }
    if acc > 700 { acc -= 4; }
    k += 1;
  }
  acc
}
`;
const CHAIN_SOURCE = `${FAT_BODY("leaf")}
${FAT_BODY("middle").replace("  acc\n}", "  acc + leaf(n)\n}")}
fn orphanChainA(n: i32) -> i32 {
  let mut acc = 0;
  let mut i = 0;
  while i < n {
    acc += i * 2;
    if acc > 100 { acc -= 1; }
    if acc > 200 { acc -= 2; }
    if acc > 300 { acc -= 3; }
    i += 1;
  }
  acc + orphanChainB(acc)
}
fn orphanChainB(n: i32) -> i32 {
  let mut acc = 0;
  let mut i = 0;
  while i < n {
    acc += i * 3;
    if acc > 100 { acc -= 4; }
    if acc > 200 { acc -= 5; }
    if acc > 300 { acc -= 6; }
    i += 1;
  }
  acc
}
fn main() -> i32 {
  middle(5)
}
`;

describe("build report: sizes are byte-exact against the emitted sections", () => {
  const { wasm, report } = compileReported(CHAIN_SOURCE);

  it("per-function weights plus the count prefix equal the code section payload", () => {
    const code = decodeSections(wasm).get(10)!;
    assert.ok(code, "the module carries a code section");
    const sum = report.functions.reduce((acc, f) => acc + f.bodyBytes, 0);
    assert.equal(sum + lebLength(report.functions.length), code.payload);
  });

  it("the report's code-section total equals the section's encoded size", () => {
    const code = decodeSections(wasm).get(10)!;
    assert.equal(report.codeSectionBytes, code.encoded);
    const payload = report.functions.reduce((acc, f) => acc + f.bodyBytes, 0) + lebLength(report.functions.length);
    assert.equal(1 + lebLength(payload) + payload, code.encoded);
  });

  it("the report's data-section total equals the data section's encoded size", () => {
    const sections = decodeSections(wasm);
    const data = sections.get(11);
    assert.equal(report.dataSectionBytes, data === undefined ? 0 : data.encoded);
  });

  it("the module byte total matches the compiled bytes", () => {
    assert.equal(report.moduleBytes, wasm.length);
  });

  it("the entries cover every body in section order: runtime helpers, user functions, _start", () => {
    const kinds = report.functions.map((f) => f.kind);
    const firstUser = kinds.indexOf("user");
    const lastUser = kinds.lastIndexOf("user");
    assert.ok(firstUser > 0, "runtime helpers come first");
    for (let i = firstUser; i <= lastUser; i++) {
      assert.equal(kinds[i], "user", "user functions are contiguous");
    }
    assert.equal(kinds[kinds.length - 1], "start", "the _start wrapper closes the section");
    const names = report.functions.map((f) => f.name);
    for (const expected of ["main", "middle", "leaf"]) {
      assert.ok(names.includes(expected), `the kept function '${expected}' is named`);
    }
    assert.ok(names.includes("_start"));
    assert.ok(names.includes("rho_alloc"), "the demand-included allocator is named");
  });

  it("the report changes no emitted byte", () => {
    const plain = compile(CHAIN_SOURCE, { path: "report-pin.rho" });
    assert.ok(plain.ok);
    const sink: { report?: EmitReport } = {};
    const reported = compile(CHAIN_SOURCE, { path: "report-pin.rho", build: { onReport: (r) => (sink.report = r) } });
    assert.ok(reported.ok && sink.report);
    assert.deepEqual(Buffer.from(reported.wasm!).equals(Buffer.from(plain.wasm!)), true);
  });
});

describe("build report: keep chains name the reason every function exists", () => {
  const { report } = compileReported(CHAIN_SOURCE);

  it("main roots at the program entry", () => {
    const main = report.functions.find((f) => f.name === "main")!;
    assert.deepEqual(main.keptChain, ["main (program entry)"]);
  });

  it("a called function carries the chain through its caller", () => {
    const middle = report.functions.find((f) => f.name === "middle")!;
    assert.deepEqual(middle.keptChain, ["main (program entry)", "middle (called by main)"]);
    const leaf = report.functions.find((f) => f.name === "leaf")!;
    assert.equal(leaf.keptChain![0], "main (program entry)");
    assert.equal(leaf.keptChain!.at(-1), "leaf (called by middle)");
  });

  it("the tree-shaken pair names both unused functions and none of them is in the section", () => {
    assert.deepEqual(report.dropped, ["orphanChainA", "orphanChainB"]);
    const names = report.functions.map((f) => f.name);
    assert.ok(!names.includes("orphanChainA"));
    assert.ok(!names.includes("orphanChainB"));
  });

  it("a pub export roots at its own export", () => {
    const { report: lib } = compileReported(
      `pub fn area(w: i32, h: i32) -> i32 {\n  let a = w * h;\n  let b = a * 2;\n  let c = b + 3;\n  let d = c * 4;\n  a + b + c + d\n}\nfn main() -> i32 { area(2, 3) }`,
    );
    const area = lib.functions.find((f) => f.name === "area")!;
    assert.deepEqual(area.keptChain, ["area (export)"]);
    // The export ROOT pulls its callers into the module; main still exists
    // as the program entry only because the build is a program build.
    assert.ok(lib.functions.some((f) => f.name === "main"));
  });

  it("a library build drops main from the roots: main and its chain go tree-shaken", () => {
    const sink: { report?: EmitReport } = {};
    const result = compile(`fn helper() -> i32 { 1 }\nfn main() -> i32 { helper() }`, {
      path: "lib-pin.rho",
      build: { library: true, onReport: (r) => (sink.report = r) },
    });
    assert.ok(result.ok && sink.report);
    const names = sink.report.functions.map((f) => f.name);
    assert.ok(!names.includes("main"), "a library build exports nothing main");
    assert.ok(!names.includes("helper"), "main's chain is dead code in a library build");
    assert.ok(sink.report.dropped.includes("main"));
    assert.ok(sink.report.dropped.includes("helper"));
  });

  it("a hoisted closure names the creating edge", () => {
    const { report } = compileReported(`fn main() -> i32 {\n  let f = fn(x: i32) -> i32 { x + 1 };\n  f(2)\n}`);
    const closure = report.functions.find((f) => f.name.startsWith("closure$"))!;
    assert.ok(closure, "the hoisted closure body is in the section");
    assert.equal(closure.keptChain!.at(-1), `${closure.name} (closure in main)`);
  });
});

describe("build report: pool, imports and multi-file units", () => {
  it("the string pool's literal count and bytes answer the source", () => {
    const { report } = compileReported(`fn main() -> i32 { "alpha".len() + "beta!".len() }`);
    assert.equal(report.stringPoolEntries, 2);
    // Each literal is one complete immortal object in the pool: a 24-byte
    // header (strong/weak rc, tag, len, capacity, the side-index slot the
    // constant-time character access carries) plus the UTF-8 bytes,
    // 4-padded — "alpha" and "beta!" are five bytes each, so 32 per object
    // (both literals are ASCII, so no side index rides behind either).
    assert.equal(report.stringPoolBytes, 64);
  });

  it("the imports line names exactly what the module reaches", () => {
    const { report } = compileReported(`fn main() -> i32 { println("hi"); 0 }`);
    assert.deepEqual(report.imports, ["wasi_snapshot_preview1.fd_write", "wasi_snapshot_preview1.proc_exit"]);
  });

  it("a two-file project resolves every function's declaration offset into its own unit", () => {
    const mainSource = `import "vec" as v;\nfn main() -> i32 {\n  let a = v.make(3);\n  let mut i = 0;\n  let mut acc = 0;\n  while i < a.len() {\n    acc += a.get(i);\n    i += 1;\n  }\n  acc\n}\n`;
    const vecSource = `pub fn make(n: i32) -> Array[i32] {\n  let mut a: Array[i32] = Array.new();\n  let mut i = 0;\n  let mut acc = 0;\n  while i < n {\n    a.push(i * 2);\n    acc += i;\n    i += 1;\n  }\n  let mut j = 0;\n  while j < n {\n    a.set(j, a.get(j) + acc);\n    j += 1;\n  }\n  a\n}\n`;
    const sink: { report?: EmitReport } = {};
    const result = compileProject(mainSource, {
      path: "proj/main.rho",
      resolve: (p) => (p === "vec.rho" ? vecSource : null),
      build: { onReport: (r) => (sink.report = r) },
    });
    assert.ok(result.result.ok && sink.report, `the project must compile: ${result.result.diagnostics[0]?.message ?? ""}`);
    const mainMod = result.modules[0]!;
    const vecMod = result.modules[1]!;
    const make = sink.report.functions.find((f) => f.name === "vec.make")!;
    assert.ok(make, "the imported unit's function is named");
    assert.ok(make.declOffset !== undefined && make.declOffset >= vecMod.base, "its declaration offset sits in the vec unit");
    const main = sink.report.functions.find((f) => f.name === "main")!;
    assert.ok(main.declOffset !== undefined && main.declOffset >= mainMod.base && main.declOffset < vecMod.base);
    // The chain crosses units: vec.make is kept by a call from the root's main.
    assert.equal(make.keptChain!.at(-1), "vec.make (called by main)");
  });
});

describe("build report: the rho_debug section's measurement", () => {
  const STEP_SOURCE = `fn main() -> i32 {
  let mut total = 0;
  let mut i = 0;
  while i < 3 {
    total += i * 10;
    i += 1;
  }
  total
}`;

  /**
   * The encoded weight of the custom section named `wanted`: id byte, size
   * prefix, and the payload (the name field included) — the same law the
   * code- and data-section totals follow. The section table's other custom
   * sections (`name`, `rho_abi`) share id 0, so the walk matches by name.
   */
  function customSectionEncoded(wasm: Uint8Array, wanted: string): number | undefined {
    const readU32 = (p: number): [number, number] => {
      let result = 0;
      let shift = 0;
      let at = p;
      for (;;) {
        const byte = wasm[at++]!;
        result |= (byte & 0x7f) << shift;
        if ((byte & 0x80) === 0) break;
        shift += 7;
      }
      return [result >>> 0, at];
    };
    let p = 8;
    while (p < wasm.length) {
      const id = wasm[p++]!;
      const [size, after] = readU32(p);
      const prefix = after - p;
      if (id === 0) {
        const [nameLen, nameAfter] = readU32(after);
        const name = Buffer.from(wasm.subarray(nameAfter, nameAfter + nameLen)).toString("utf8");
        if (name === wanted) return 1 + prefix + size;
      }
      p = after + size;
    }
  }

  it("a plain build reports no rho_debug section", () => {
    const { report } = compileReported(STEP_SOURCE);
    assert.equal(report.debugSection, undefined);
    assert.equal(customSectionEncoded(compileReported(STEP_SOURCE).wasm, "rho_debug"), undefined);
  });

  /**
   * The `rho_debug` payload's leading frame count, read off the module
   * bytes independently: version, the string table (skipped), the region
   * base, the cov flag (with its spans skipped when set), then the count.
   */
  function payloadFrameCount(wasm: Uint8Array): number | undefined {
    const readU32 = (bytes: Uint8Array, p: number): [number, number] => {
      let v = 0;
      let shift = 0;
      let at = p;
      for (;;) {
        const byte = bytes[at++]!;
        v |= (byte & 0x7f) << shift;
        if ((byte & 0x80) === 0) break;
        shift += 7;
      }
      return [v >>> 0, at];
    };
    let p = 8;
    while (p < wasm.length) {
      const id = wasm[p++]!;
      const [size, after] = readU32(wasm, p);
      if (id === 0) {
        const [nameLen, nameAfter] = readU32(wasm, after);
        const name = Buffer.from(wasm.subarray(nameAfter, nameAfter + nameLen)).toString("utf8");
        if (name === "rho_debug") {
          const payload = wasm.subarray(nameAfter + nameLen, after + size);
          let q = 0;
          const u32 = (): number => {
            const [v, next] = readU32(payload, q);
            q = next;
            return v;
          };
          const s32 = (): number => {
            let v = 0;
            let shift = 0;
            for (;;) {
              const byte = payload[q++]!;
              v |= (byte & 0x7f) << shift;
              shift += 7;
              if ((byte & 0x80) === 0) break;
            }
            return v;
          };
          u32(); // version
          const stringCount = u32();
          for (let k = 0; k < stringCount; k++) {
            const len = u32();
            q += len;
          }
          s32(); // region base
          if (payload[q++]! === 1) {
            u32(); // cov base
            const stmtCount = u32();
            for (let k = 0; k < stmtCount; k++) {
              u32(); // start
              u32(); // end
            }
          }
          return u32(); // frameCount
        }
      }
      p = after + size;
    }
    return undefined;
  }

  it("the full build's report measures the section byte-exact, frames limited to the kept functions", () => {
    const sink: { report?: EmitReport } = {};
    const result = compile(STEP_SOURCE, { path: "report-pin.rho", build: { debug: "full", onReport: (r) => (sink.report = r) } });
    assert.ok(result.ok && sink.report);
    const { report } = sink;
    const section = report.debugSection!;
    assert.ok(section !== undefined, "the instrumented build reports the section");
    assert.equal(section.bytes, customSectionEncoded(result.wasm!, "rho_debug")!, "the reported bytes are the section's encoded weight");
    assert.equal(payloadFrameCount(result.wasm!), section.frames, "the reported frame count is the payload's own");
    assert.ok(section.frames <= report.functions.length, "frames never exceed the kept bodies");
    assert.ok(section.locals > 0 && section.steps > 0, "the tables carry locals and sites");
  });
});

describe("run report counters: the instrumented build counts a run's allocations and RC traffic", () => {
  const ALLOC_SOURCE = `fn fill(n: i32) -> i32 {
  let mut a: Array[string] = Array.new();
  let mut i = 0;
  while i < n {
    a.push("cell");
    i += 1;
  }
  let mut total = 0;
  let mut j = 0;
  while j < n {
    total += a.get(j).len();
    j += 1;
  }
  let mut pad = 0;
  let mut k = 0;
  while k < n {
    pad += k * 5 - k * 3 - k - k;
    pad -= k * 5 - k * 3 - k - k;
    k += 1;
  }
  let mut pad2 = 0;
  let mut k2 = 0;
  while k2 < n {
    pad2 += k2 * 7 - k2 * 4 - k2 - k2 - k2;
    pad2 -= k2 * 7 - k2 * 4 - k2 - k2 - k2;
    k2 += 1;
  }
  total + pad + pad2
}
fn main() -> i32 {
  fill(20)
}
`;

  it("the counter table lists the kept functions in order", () => {
    const { report } = compileReported(ALLOC_SOURCE, true);
    assert.ok(report.counters, "a counters build carries the table metadata");
    const names = report.functions.filter((f) => f.kind === "user").map((f) => f.name);
    assert.deepEqual(report.counters!.funcs, names);
  });

  it("a run ends leak-free with the allocating function's row filled in", async () => {
    const { wasm, report } = compileReported(ALLOC_SOURCE, true);
    const instance = await instantiateRho(wasm.slice(), () => {});
    const ret = (instance.exports["main"] as () => unknown)();
    assert.equal(ret, 80, "fill(20) sums twenty 4-byte cells");
    const live = instance.exports["__rho_live_objects"] as () => number;
    assert.equal(live(), 0, "the run ends at zero live objects");
    const { base, funcs } = report.counters!;
    const view = new DataView((instance.exports["memory"] as WebAssembly.Memory).buffer);
    const rowOf = (name: string): [number, number, number] => {
      const i = funcs.indexOf(name);
      return [view.getInt32(base + i * 12, true), view.getInt32(base + i * 12 + 4, true), view.getInt32(base + i * 12 + 8, true)];
    };
    const [allocs, dups, drops] = rowOf("fill");
    assert.ok(allocs > 0, "the allocating function's row names its allocation traffic");
    // One array object, plus the push growths over twenty elements: more
    // than one allocation, never more than one per push.
    assert.ok(allocs > 1 && allocs <= 21);
    // The per-element string reads bump their refcounts in fill's own code
    // (an owned get per iteration); the strings themselves die inside
    // rho_str_len, whose body is runtime-attributed.
    assert.ok(dups >= 20, "every owned read of the array is fill's dup traffic");
    assert.ok(drops >= 1, "the array itself dies in fill's frame-end drop");
    // main only calls fill: its own row stays clean, the callee keeps its
    // own traffic (never double-counted).
    assert.deepEqual(rowOf("main"), [0, 0, 0]);
  });

  it("a build without counters carries no table; the instrumentation changes the bytes", () => {
    const plain = compile(ALLOC_SOURCE, { path: "report-pin.rho" });
    assert.ok(plain.ok);
    const { wasm, report } = compileReported(ALLOC_SOURCE, true);
    assert.ok(report.counters, "a counters build carries the table metadata");
    assert.equal(
      Buffer.from(wasm).equals(Buffer.from(plain.wasm!)),
      false,
      "the instrumentation changes the bytes",
    );
    const { report: unreported } = compileReported(ALLOC_SOURCE, false);
    assert.equal(unreported.counters, undefined, "no counters metadata without the flag");
  });
});
