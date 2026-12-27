/**
 * The library trap entry's pins (the std trap unit — the sanctioned trap
 * door the numeric libraries' invariant laws ride). Every scenario
 * compiles through the project driver over the real std tree and runs on
 * the in-process engine:
 *
 * - the record: a call to `std/trap`'s `raise` fills the fixed trap record
 *   with the ABI's library kind (14-17), the three operand words in order,
 *   the call site's source offset in the record's message-pointer word (the
 *   library kinds spend all three operand words, so the site moves there)
 *   and a zero message length — a message is not part of the record;
 * - the closed set: a kind outside `TrapKind` is a type error at the
 *   argument; the entry has no first-class value (E0253) — a dispatch
 *   could not name a site;
 * - the alias law: the entry resolves through any import alias — the shape
 *   (a `TrapKind` first parameter) is the identity, never the spelling;
 * - the panic hook sees the entry's trap like every trap: `TrapInfo.kind`
 *   names the library kind and `TrapInfo.offset` the raising line (the
 *   hook's site law reads the record's message-pointer word for the
 *   library kinds);
 * - the unwind build's pads run as for any trap: defers and drops between
 *   the raise and the boundary replay in reverse order;
 * - the host renderer speaks: `rho run`'s failure line names the kind and
 *   the operands and resolves the site (the CLI's own black-box leg in
 *   packages/cli/test/cli-negative.test.mjs).
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  compileProject,
  instantiateRho,
  rhoProcessGroupFor,
  RhoExit,
  TRAP_KIND_BUFFER_CHANGED,
  TRAP_KIND_DENSE_INDEX_OOB,
  TRAP_KIND_INVARIANT,
  TRAP_KIND_UNSUPPORTED_SHAPE,
  TRAP_RECORD_ADDR,
  type ProjectScope,
} from "../src/index.js";
import { diskModuleResolver } from "./disk-module-resolver.js";

const STD_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../packages/std/src");

const resolveStd = diskModuleResolver((rooted) => rooted.startsWith(STD_ROOT + "/"));

const STD_SCOPES: ProjectScope[] = [
  { dir: "/proj", dependencies: [{ name: "std", root: STD_ROOT }] },
  { dir: STD_ROOT, dependencies: [] },
];

interface TrapView {
  kind: number;
  index: number;
  length: number;
  offset: number;
  msgPtr: number;
  msgLen: number;
}

/** Compile a std-importing project, run main expecting the trap, read the record. */
async function raiseRecord(source: string): Promise<{ record: TrapView; source: string }> {
  const project = compileProject(source, { path: "/proj/src/main.rho", resolve: resolveStd, scopes: STD_SCOPES });
  assert.equal(
    project.result.ok,
    true,
    `compile failed: ${JSON.stringify(project.result.diagnostics, null, 2)}`,
  );
  const instance = await instantiateRho(project.result.wasm!.slice(), () => {});
  try {
    (instance.exports["main"] as () => unknown)();
    assert.fail("the raise never returns — main must trap");
  } catch {
    // The trap is the point.
  }
  const memory = instance.exports["memory"] as WebAssembly.Memory;
  const view = new DataView(memory.buffer);
  return {
    record: {
      kind: view.getUint32(TRAP_RECORD_ADDR, true),
      index: view.getInt32(TRAP_RECORD_ADDR + 4, true),
      length: view.getUint32(TRAP_RECORD_ADDR + 8, true),
      offset: view.getUint32(TRAP_RECORD_ADDR + 12, true),
      msgPtr: view.getUint32(TRAP_RECORD_ADDR + 16, true),
      msgLen: view.getUint32(TRAP_RECORD_ADDR + 20, true),
    },
    source,
  };
}

describe("trap entry: the record names the kind, the operands and the call site", () => {
  it("kind 15 (unsupported shape) carries (axis, lenA, lenB) and the call site in the message-pointer word", async () => {
    const src = [
      'import "std/trap" as trap;',
      "",
      "fn checkShape(axes: i32, lenA: i32, lenB: i32) {",
      "  if lenA != lenB {",
      "    trap.raise(TrapKind.UnsupportedShape, axes, lenA, lenB);",
      "  }",
      "}",
      "",
      "fn main() -> i32 {",
      "  checkShape(1, 3, 4);",
      "  0",
      "}",
    ].join("\n");
    const { record } = await raiseRecord(src);
    assert.equal(record.kind, TRAP_KIND_UNSUPPORTED_SHAPE, "the closed set's shape kind");
    assert.equal(record.index, 1, "the axis — the first operand word");
    assert.equal(record.length, 3, "lenA — the second operand word");
    assert.equal(record.offset, 4, "lenB — the third operand word");
    assert.equal(record.msgPtr, src.indexOf("trap.raise"), "the call site IS the trap site");
    assert.equal(record.msgLen, 0, "a message is not part of the record");
  });

  it("kind 14 (invariant failed) carries the use's pair, the third word 0", async () => {
    const src = [
      'import "std/trap" as trap;',
      "",
      "fn main() -> i32 {",
      "  trap.raise(TrapKind.InvariantFailed, 7, 8, 0);",
      "  0",
      "}",
    ].join("\n");
    const { record } = await raiseRecord(src);
    assert.equal(record.kind, TRAP_KIND_INVARIANT);
    assert.equal(record.index, 7);
    assert.equal(record.length, 8);
    assert.equal(record.offset, 0, "the pair kind's third word stays 0");
    assert.equal(record.msgPtr, src.indexOf("trap.raise"));
    assert.equal(record.msgLen, 0);
  });

  it("kind 16 (buffer changed) carries (expected, found, 0)", async () => {
    const src = [
      'import "std/trap" as trap;',
      "",
      "fn main() -> i32 {",
      "  trap.raise(TrapKind.BufferChanged, 128, 96, 0);",
      "  0",
      "}",
    ].join("\n");
    const { record } = await raiseRecord(src);
    assert.equal(record.kind, TRAP_KIND_BUFFER_CHANGED);
    assert.equal(record.index, 128, "the expected length");
    assert.equal(record.length, 96, "the found length");
    assert.equal(record.offset, 0);
    assert.equal(record.msgPtr, src.indexOf("trap.raise"));
    assert.equal(record.msgLen, 0);
  });

  it("kind 17 (dense index out of range) carries (index, axisLength, axis|rank<<16)", async () => {
    const src = [
      'import "std/trap" as trap;',
      "",
      "fn main() -> i32 {",
      "  let packed = 1 | (3 << 16);",
      "  trap.raise(TrapKind.DenseIndexOob, 12, 10, packed);",
      "  0",
      "}",
    ].join("\n");
    const { record } = await raiseRecord(src);
    assert.equal(record.kind, TRAP_KIND_DENSE_INDEX_OOB);
    assert.equal(record.index, 12, "the offending index");
    assert.equal(record.length, 10, "the axis's length");
    assert.equal(record.offset, 1 | (3 << 16), "the axis in the low half, the rank in the high half");
    assert.equal(record.msgPtr, src.indexOf("trap.raise"));
    assert.equal(record.msgLen, 0);
  });

  it("a computed kind flows like any scalar argument, and any import alias resolves the entry", async () => {
    const src = [
      'import "std/trap" as boom;',
      "",
      "fn pick(flag: bool) -> TrapKind {",
      "  if flag {",
      "    return TrapKind.BufferChanged;",
      "  }",
      "  TrapKind.DenseIndexOob",
      "}",
      "",
      "fn main() -> i32 {",
      "  boom.raise(pick(true), 30, 44, 0);",
      "  0",
      "}",
    ].join("\n");
    const { record } = await raiseRecord(src);
    assert.equal(record.kind, TRAP_KIND_BUFFER_CHANGED, "the computed kind's own tag plus the library base");
    assert.equal(record.index, 30);
    assert.equal(record.length, 44);
    assert.equal(record.msgPtr, src.indexOf("boom.raise"), "the alias spells nothing — the shape is the identity");
  });

  it("the closed set refuses a kind outside TrapKind at the argument", () => {
    const result = compileProject(
      [
        'import "std/trap" as trap;',
        "fn main() -> i32 {",
        "  trap.raise(99, 0, 0, 0);",
        "  0",
        "}",
      ].join("\n"),
      { path: "/proj/src/main.rho", resolve: resolveStd, scopes: STD_SCOPES },
    );
    assert.equal(result.result.ok, false);
    assert.ok(
      result.result.diagnostics.some((d) => d.severity === "error" && /expected 'TrapKind'/.test(d.message)),
      "the closed set is the type: an integer is not a kind",
    );
  });

  it("the entry has no first-class value (E0253) — a dispatch carries no call site", () => {
    const result = compileProject(
      [
        'import "std/trap" as trap;',
        "fn main() -> i32 {",
        "  let f = trap.raise;",
        "  let _ = f;",
        "  0",
        "}",
      ].join("\n"),
      { path: "/proj/src/main.rho", resolve: resolveStd, scopes: STD_SCOPES },
    );
    assert.equal(result.result.ok, false);
    const hit = result.result.diagnostics.find((d) => d.code === "E0253");
    assert.ok(hit !== undefined, "the fn-value refusal names its own code");
    assert.match(hit!.message, /no first-class value/);
  });

  it("a program's own `enum TrapKind` shadows the name and never becomes an entry", async () => {
    // The user declaration wins every user spelling; the entry law reads
    // the compiler's def by identity, so their entry-shaped function is an
    // ordinary function and their call runs to completion.
    const src = [
      "enum TrapKind {",
      "  Alpha,",
      "  Beta,",
      "}",
      "fn useIt(kind: TrapKind, a: i32, b: i32, c: i32) {",
      "  let _ = a + b + c;",
      "  let _ = kind;",
      "}",
      "fn main() -> i32 {",
      "  useIt(TrapKind.Alpha, 1, 2, 3);",
      "  0",
      "}",
    ].join("\n");
    const result = compileProject(src, { path: "/proj/src/main.rho", resolve: resolveStd, scopes: STD_SCOPES });
    assert.equal(
      result.result.ok,
      true,
      `compile failed: ${JSON.stringify(result.result.diagnostics)}`,
    );
    const instance = await instantiateRho(result.result.wasm!.slice(), () => {});
    let trapped = false;
    try {
      (instance.exports["main"] as () => unknown)();
    } catch {
      trapped = true;
    }
    assert.equal(trapped, false, "a shadowed spelling is an ordinary function — the run completes");
    const view = new DataView((instance.exports["memory"] as WebAssembly.Memory).buffer);
    assert.equal(view.getUint32(TRAP_RECORD_ADDR, true), 0, "the record stays empty");
    assert.equal((instance.exports["__rho_live_objects"] as () => number)(), 0);
  });

});

describe("trap entry: the panic hook sees it like every trap", () => {
  it("the hook reads the library kind and the raising line (the site law's message-pointer word)", async () => {
    const src = [
      'import "std/trap" as trap;',
      'import "std/process" as process;',
      "",
      "fn hook(t: TrapInfo) {",
      '  println("kind=${t.kind} offset=${t.offset} msg=${t.msg}");',
      "  process.exit(5);",
      "}",
      "",
      "fn main() -> i32 {",
      "  setPanicHook(hook);",
      "  trap.raise(TrapKind.InvariantFailed, 11, 22, 0);",
      "  0",
      "}",
    ].join("\n");
    const project = compileProject(src, { path: "/proj/src/main.rho", resolve: resolveStd, scopes: STD_SCOPES });
    assert.equal(project.result.ok, true, JSON.stringify(project.result.diagnostics));
    const wasm = project.result.wasm!;
    const procGroup = rhoProcessGroupFor(wasm);
    const chunks: string[] = [];
    let exit: number | undefined;
    const instance = await instantiateRho(wasm.slice(), (t) => chunks.push(t), () => null, {
      ...(procGroup !== undefined ? { imports: procGroup } : {}),
    });
    try {
      (instance.exports["main"] as () => number)();
    } catch (err) {
      if (err instanceof RhoExit) exit = err.code;
    }
    const out = chunks.join("");
    assert.match(out, /kind=14 /, "the hook's kind is the library kind itself");
    assert.match(out, new RegExp(`offset=${src.indexOf("trap.raise")} `), "the hook's offset is the raising line");
    assert.match(out, /msg=\n/, "no message — the record carries none");
    assert.equal(exit, 5, "the hook's own exit code reached the host");
  });
});

describe("trap entry: under the unwind build the pads run as for any trap", () => {
  it("the defers and drops between the raise and the boundary replay in reverse order", async () => {
    const src = [
      'import "std/trap" as trap;',
      "",
      "struct Box { v: i32 }",
      "impl Drop for Box {",
      '  fn drop(mut self) { println("drop", self.v); }',
      "}",
      "fn raiseNow() {",
      "  trap.raise(TrapKind.UnsupportedShape, 1, 2, 3);",
      "}",
      "fn middle() {",
      "  let b = Box { v: 2 };",
      '  defer println("defer middle");',
      "  raiseNow();",
      "}",
      "fn main() -> i32 {",
      "  let c = Box { v: 3 };",
      '  defer println("defer main");',
      "  middle();",
      "  0",
      "}",
    ].join("\n");
    const project = compileProject(src, {
      path: "/proj/src/main.rho",
      resolve: resolveStd,
      scopes: STD_SCOPES,
      build: { panic: "unwind" },
    });
    assert.equal(project.result.ok, true, JSON.stringify(project.result.diagnostics));
    const chunks: string[] = [];
    const instance = await instantiateRho(project.result.wasm!.slice(), (t) => chunks.push(t));
    try {
      (instance.exports["main"] as () => unknown)();
    } catch {
      // The trap is the point; the pads ran on the way out.
    }
    assert.equal(
      chunks.join(""),
      "defer middle\ndrop 2\ndefer main\ndrop 3\n",
      "the unwinding order: middle's defer, middle's drop, main's defer, main's drop",
    );
    // And the record still names the entry's own kind at the boundary.
    const view = new DataView((instance.exports["memory"] as WebAssembly.Memory).buffer);
    assert.equal(view.getUint32(TRAP_RECORD_ADDR, true), TRAP_KIND_UNSUPPORTED_SHAPE, "the boundary's landing writes the record");
    assert.equal(view.getUint32(TRAP_RECORD_ADDR + 16, true), src.indexOf("trap.raise"), "the site survives the unwinding");
  });

  it("the abort build stays today's trap: no cleanup line runs", async () => {
    const src = [
      'import "std/trap" as trap;',
      "",
      "fn main() -> i32 {",
      '  defer println("never under abort");',
      "  trap.raise(TrapKind.InvariantFailed, 0, 0, 0);",
      "  0",
      "}",
    ].join("\n");
    const project = compileProject(src, { path: "/proj/src/main.rho", resolve: resolveStd, scopes: STD_SCOPES });
    assert.equal(project.result.ok, true, JSON.stringify(project.result.diagnostics));
    const chunks: string[] = [];
    const instance = await instantiateRho(project.result.wasm!.slice(), (t) => chunks.push(t));
    try {
      (instance.exports["main"] as () => unknown)();
    } catch {
      // The trap is the point.
    }
    assert.equal(chunks.join(""), "", "abort: the run ends at the trap, no pad replays");
    const view = new DataView((instance.exports["memory"] as WebAssembly.Memory).buffer);
    assert.equal(view.getUint32(TRAP_RECORD_ADDR, true), TRAP_KIND_INVARIANT);
  });
});
