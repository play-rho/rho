import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, compileProject, instantiateRho, EmitReport, STRING_POOL_BASE } from "../src/index.js";

/**
 * The string pool's reachability (item 104's string-pool walk): a dropped
 * function's literals stop being emitted. The pool prunes like the
 * aggregate-constant pool does — the kept functions' mentions root their
 * entries, the kept entries emit in runs at their original offsets (the
 * baked pointers never move), and `heapStart` keeps its whole-pool
 * reservation — so the pins here decode the emitted data section and hold
 * it to what the live program can still reach, with the run held clean.
 */

interface DataSegment {
  addr: number;
  bytes: number[];
}

/** Decode the data section's segments: memory index, flags, address, payload. */
function decodeDataSegments(wasm: Uint8Array): DataSegment[] {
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
  const readS32 = (p: number): [number, number] => {
    let result = 0;
    let shift = 0;
    let at = p;
    for (;;) {
      const byte = wasm[at++]!;
      result |= (byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) {
        if (shift < 32 && (byte & 0x40) !== 0) result |= -1 << shift;
        break;
      }
      shift += 7;
    }
    return [result, at];
  };
  let p = 8; // magic + version
  while (p < wasm.length) {
    const id = wasm[p++]!;
    const [size, after] = readU32(p);
    if (id === 11) {
      let q = after;
      const [count, q1] = readU32(q);
      q = q1;
      const segments: DataSegment[] = [];
      for (let i = 0; i < count; i++) {
        const flags = wasm[q++]!;
        assert.equal(flags, 0x00, "active segment");
        assert.equal(wasm[q++]!, 0x41, "offset expr opens with i32.const");
        const [addr, q2] = readS32(q);
        q = q2;
        assert.equal(wasm[q++]!, 0x0b, "offset expr ends");
        const [len, q3] = readU32(q);
        q = q3;
        const bytes: number[] = [];
        for (let b = 0; b < len; b++) bytes.push(wasm[q++]!);
        segments.push({ addr, bytes });
      }
      return segments;
    }
    p = after + size;
  }
  return [];
}

/** The pool's runs: every segment at or above the pool base (the pruned
 * entries leave gaps between the runs, so a multi-run pool is the norm). */
function poolRuns(wasm: Uint8Array): DataSegment[] {
  return decodeDataSegments(wasm).filter((seg) => seg.addr >= STRING_POOL_BASE);
}

/** The pool bytes as one blob (concatenated runs, for the byte searches). */
function poolBlob(wasm: Uint8Array): number[] {
  return poolRuns(wasm).flatMap((seg) => seg.bytes);
}

/** The literal's UTF-8 bytes as they sit in a pool object's data area. */
function textBytes(text: string): number[] {
  return [...new TextEncoder().encode(text)];
}

function compileReported(source: string): { wasm: Uint8Array; report: EmitReport } {
  const sink: { report?: EmitReport } = {};
  const result = compile(source, { path: "strpool.rho", build: { onReport: (r) => (sink.report = r) } });
  assert.ok(result.ok, `compile failed: ${result.diagnostics.map((d) => d.message).join("; ")}`);
  assert.ok(result.wasm !== undefined && sink.report !== undefined);
  return { wasm: result.wasm, report: sink.report };
}

describe("string pool: the content-keyed interning", () => {
  it("identical literals across two units emit once", () => {
    // Sub-item 2's law (item 104): interning is keyed by content, so the
    // same text lowered from two units — or mentioned twice — lays one
    // object in the pool. The walk has held this since the pool's first
    // landing; the pin keeps it.
    const mainSource = `import "lib" as l;\nfn main() -> i32 {\n  println(l.a());\n  println("same-literal-text");\n  l.a().len()\n}\n`;
    const libSource = `pub fn a() -> string {\n  "same-literal-text"\n}\n`;
    const sink: { report?: EmitReport } = {};
    const result = compileProject(mainSource, {
      path: "proj/main.rho",
      resolve: (p) => (p === "lib.rho" ? libSource : null),
      build: { onReport: (r) => (sink.report = r) },
    });
    assert.ok(result.result.ok, `the project must compile: ${result.result.diagnostics[0]?.message ?? ""}`);
    assert.ok(sink.report !== undefined);
    // Three mentions (the lib fn's, main's let and main's println would be
    // two spellings) over ONE object: 24-byte header + 17 bytes, 4-padded.
    assert.equal(sink.report.stringPoolEntries, 1);
    assert.equal(sink.report.stringPoolBytes, 44);
  });

  it("identical literals within one file emit once", () => {
    const { report } = compileReported(
      `fn main() -> i32 {\n  let a = "same-literal-text";\n  let b = "same-literal-text";\n  a.len()\n}\n`,
    );
    assert.equal(report.stringPoolEntries, 1);
    assert.equal(report.stringPoolBytes, 44);
  });
});

describe("the size analyzer: the report's data blocks", () => {
  it("every data block's roots name kept functions, and the runs sum to the pool", () => {
    // The analyzer's per-data-block view (item 104): each block names the
    // kept functions that root it, so `rho build --report=why:<symbol>`
    // can follow a block to the same keep chains the functions carry.
    const { wasm, report } = compileReported(
      `fn main() -> i32 {\n  println("alpha-literal");\n  println("beta-literal");\n  0\n}\n`,
    );
    assert.ok(report.dataBlocks.length >= 1, "the pool's run(s) ride the report");
    const kept = new Set(report.functions.filter((f) => f.kind === "user").map((f) => f.name));
    const poolBlocks = report.dataBlocks.filter((b) => b.kind === "string pool");
    const runBytes = poolBlocks.reduce((sum, b) => sum + b.bytes, 0);
    assert.equal(runBytes, report.stringPoolBytes, "the string pool's runs sum to the emitted pool");
    for (const block of report.dataBlocks) {
      for (const root of block.roots) {
        assert.ok(kept.has(root), `root '${root}' names a kept function`);
      }
    }
    assert.ok(
      poolBlocks.some((b) => b.roots.includes("main")),
      "the live literals' run roots at main",
    );
    // The source name rides the build's own law, no reachability edge.
    const source = report.dataBlocks.find((b) => b.kind === "source name");
    assert.ok(source !== undefined && source.roots.length === 0);
    assert.equal(poolRuns(wasm).length, poolBlocks.length, "the section's runs and the report's blocks agree");
  });

  it("a gap between two runs splits the roots correctly", () => {
    // The run-builder's attribution law: a run's roots are exactly its own
    // entries' functions — the run after a gap carries its first entry's
    // root, the run before it does not.
    const { report } = compileReported(
      `fn dead() -> i32 {\n  println("dead-gap-literal");\n  2\n}\nfn main() -> i32 {\n  println("live-gap-literal");\n  0\n}\n`,
    );
    const poolBlocks = report.dataBlocks.filter((b) => b.kind === "string pool");
    assert.ok(poolBlocks.length >= 1);
    for (const block of poolBlocks) {
      assert.ok(!block.roots.includes("dead"), "a dropped function never roots a run");
      if (block.bytes === 40) {
        assert.deepEqual(block.roots, ["main"], "the live literal's run roots at main alone");
      }
    }
  });
});

describe("tree shaking: the string pool's reachability", () => {
  it("an unused import's literals are gone from the section", async () => {
    // The library unit's uncalled `pub fn` is no export root (a project's
    // imported modules keep their surface inert), so the function drops and
    // its literal must leave the section with it — the pin item 104 names.
    const mainSource = `import "lib" as l;\nfn main() -> i32 {\n  println(l.hello());\n  0\n}\n`;
    const libSource = `pub fn hello() -> string {\n  "used-hello-literal"\n}\npub fn unusedFn() -> string {\n  "unused-import-literal-gone"\n}\n`;
    const sink: { report?: EmitReport } = {};
    const result = compileProject(mainSource, {
      path: "proj/main.rho",
      resolve: (p) => (p === "lib.rho" ? libSource : null),
      build: { onReport: (r) => (sink.report = r) },
    });
    assert.ok(result.result.ok, `the project must compile: ${result.result.diagnostics[0]?.message ?? ""}`);
    assert.ok(result.result.wasm !== undefined && sink.report !== undefined);
    const wasm = result.result.wasm;
    const blob = poolBlob(wasm);
    const has = (text: string): boolean => {
      const needle = textBytes(text);
      for (let at = 0; at + needle.length <= blob.length; at++) {
        if (needle.every((byte, i) => blob[at + i] === byte)) return true;
      }
      return false;
    };
    assert.ok(has("used-hello-literal"), "the used literal stays in the pool");
    assert.ok(!has("unused-import-literal-gone"), "the unused import's literal is gone");
    const report = sink.report;
    assert.ok(report.dropped.some((name) => name.endsWith("unusedFn")), "the unused import's function drops");
    assert.ok(report.stringPoolPruned !== undefined, "the report names the pruned weight");
    // The run stays clean: the program answers through the kept literal and
    // exits leak-free.
    const instance = await instantiateRho(wasm);
    assert.equal((instance.exports["main"] as () => number)(), 0);
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });

  it("a kept function's literals all stay, branches included", () => {
    // Liveness is per function, not per path: a kept body's every literal
    // stays — the walk roots what the code CAN bake, not what one run does.
    const { wasm, report } = compileReported(
      `fn pick(n: i32) -> string {\n  if n == 0 {\n    "zero-branch-literal"\n  } else {\n    "other-branch-literal"\n  }\n}\nfn main() -> i32 {\n  println(pick(0));\n  0\n}\n`,
    );
    const blob = poolBlob(wasm);
    const offsetOf = (text: string): number => {
      const needle = textBytes(text);
      for (let at = 0; at + needle.length <= blob.length; at++) {
        if (needle.every((byte, i) => blob[at + i] === byte)) return at;
      }
      return -1;
    };
    assert.ok(offsetOf("zero-branch-literal") >= 0, "the taken branch's literal stays");
    assert.ok(offsetOf("other-branch-literal") >= 0, "the untaken branch's literal stays too");
    assert.equal(report.stringPoolPruned, undefined, "nothing to prune");
  });

  it("a fully-live pool emits one run reproducing the whole blob", () => {
    const { wasm, report } = compileReported(
      `fn main() -> i32 {\n  let a = "alpha-literal".len();\n  let b = "beta-literal".len();\n  let c = "gamma-literal".len();\n  a + b + c\n}\n`,
    );
    const runs = poolRuns(wasm).filter((seg) => seg.addr === STRING_POOL_BASE);
    assert.equal(runs.length, 1, "one run spans the whole pool");
    assert.equal(runs[0]!.bytes.length, report.stringPoolBytes);
    assert.equal(report.stringPoolEntries, 3);
    assert.equal(report.stringPoolPruned, undefined);
  });

  it("a dropped function's interned trace name leaves a debug build's pool too", () => {
    // The debug build interns every function's name for the shadow call
    // stack; the kept names root (the prologues and call sites read them),
    // a dropped function's name prunes with its body.
    const sink: { report?: EmitReport } = {};
    const result = compile(
      `fn kept() -> i32 {\n  println("kept-literal");\n  1\n}\nfn dead() -> i32 {\n  println("dead-literal");\n  2\n}\nfn main() -> i32 {\n  kept()\n}\n`,
      { path: "strpool-debug.rho", build: { debug: true, onReport: (r) => (sink.report = r) } },
    );
    assert.ok(result.ok && result.wasm !== undefined && sink.report !== undefined);
    const blob = poolBlob(result.wasm);
    const contains = (text: string): boolean => {
      const needle = textBytes(text);
      for (let at = 0; at + needle.length <= blob.length; at++) {
        if (needle.every((byte, i) => blob[at + i] === byte)) return true;
      }
      return false;
    };
    assert.ok(contains("kept-literal"), "the kept literal stays");
    assert.ok(!contains("dead-literal"), "the dead function's literal is gone");
    assert.ok(contains("main"), "the kept functions' trace names stay");
    assert.ok(!contains("dead"), "the dropped function's trace name is gone");
    const report = sink.report;
    assert.ok(report.stringPoolPruned !== undefined && report.stringPoolPruned.entries >= 2);
  });

  it("the pruned entries ride the report's pruned line", () => {
    const sink: { report?: EmitReport } = {};
    const result = compile(
      `fn dead() -> i32 {\n  println("dead-side-pruned");\n  2\n}\nfn main() -> i32 {\n  println("live-side-kept");\n  0\n}\n`,
      { path: "strpool-report.rho", build: { onReport: (r) => (sink.report = r) } },
    );
    assert.ok(result.ok && sink.report !== undefined);
    const report = sink.report;
    assert.ok(report.dropped.includes("dead"));
    assert.ok(report.stringPoolPruned !== undefined);
    // Each literal is one immortal object: a 24-byte header plus the
    // UTF-8 bytes, 4-padded. "dead-side-pruned" is 16 bytes (40 total,
    // already aligned); "live-side-kept" is 14 bytes (38, padded to 40).
    assert.equal(report.stringPoolPruned.entries, 1);
    assert.equal(report.stringPoolPruned.bytes, 40);
    assert.equal(report.stringPoolBytes, 40);
    assert.equal(report.stringPoolEntries, 1);
  });

  it("a non-ASCII kept literal keeps its side index and the run carries it", async () => {
    // The side-index block rides behind the object (its slot patched with
    // the absolute address); the run must carry the whole span.
    const { wasm } = compileReported(
      `fn main() -> i32 {\n  let s = "h\\u{e9}llo-w\\u{f6}rld-literal";\n  println(s);\n  s.len()\n}\n`,
    );
    const runs = poolRuns(wasm);
    assert.equal(runs.length, 1, "the literal and its side index sit in one run");
    const blob = runs[0]!.bytes;
    const contains = (text: string): boolean => {
      const needle = textBytes(text);
      for (let at = 0; at + needle.length <= blob.length; at++) {
        if (needle.every((byte, i) => blob[at + i] === byte)) return true;
      }
      return false;
    };
    assert.ok(contains("h\u{e9}llo-w\u{f6}rld-literal"), "the UTF-8 bytes ride the run");
    // The program answers through the kept literal (the byte length the
    // object's len word carries: two two-byte scalars over 19 chars) and
    // exits leak-free.
    const instance = await instantiateRho(wasm);
    assert.equal((instance.exports["main"] as () => number)(), 21);
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });
});
