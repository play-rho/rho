import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, type IrInstr } from "../src/index.js";

/**
 * The instrumented build's step-site rows on the structured-SSA pipeline.
 *
 * The lowering records each step site's visible locals as lowering-era
 * slots and the emitter spills those rows into the frame's shadow block
 * at every stop. The moved pipeline hands a carried binding across loop
 * and join block arguments in fresh rows (the row spread), so a site
 * that spills the home row reads a row nobody writes any more: the
 * debugger parked on a loop showed the pre-loop values forever (the
 * playground's stepping leg caught it — "i must have advanced to 1").
 *
 * The debug-rows pipeline pass remaps every site's spill rows to the
 * rows the bindings live in at that point. This pin runs the
 * instrumented module against a real `rho_debug.step` host, reads the
 * shadow block out of linear memory at each stop, and holds the park
 * sequence to the exact values the source program carries — the same
 * law the playground leg pins end to end, here without a browser.
 */

/** Minimal LEB128 reader for the `rho_debug` payload's scalars. */
function sectionReader(bytes: Uint8Array): {
  regionBase: number;
  frameBases: Map<string, number>;
  localSlots: Map<string, Map<string, number>>;
  localWidths: Map<string, Map<string, number>>;
} {
  // Find the custom section named rho_debug.
  let at = 8; // magic + version
  let payload: Uint8Array | undefined;
  while (at < bytes.length) {
    const id = bytes[at]!;
    at += 1;
    // LEB128 section size
    let size = 0;
    let shift = 0;
    for (;;) {
      const b = bytes[at++]!;
      size |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) break;
      shift += 7;
    }
    if (id === 0) {
      // custom: u32 name length (LEB) + name bytes + payload
      const sizeStart = at;
      let nameLen = 0;
      shift = 0;
      for (;;) {
        const b = bytes[at++]!;
        nameLen |= (b & 0x7f) << shift;
        if ((b & 0x80) === 0) break;
        shift += 7;
      }
      const name = new TextDecoder().decode(bytes.subarray(at, at + nameLen));
      const payloadStart = at + nameLen;
      const payloadEnd = sizeStart + size;
      if (name === "rho_debug") {
        payload = bytes.subarray(payloadStart, payloadEnd);
        break;
      }
      at = payloadEnd;
    } else {
      at += size;
    }
  }
  assert.ok(payload !== undefined, "the instrumented build carries the rho_debug section");
  let p = 0;
  const u32 = (): number => {
    let out = 0;
    let shift = 0;
    for (;;) {
      const b = payload![p++]!;
      out |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) return out;
      shift += 7;
    }
  };
  const s32 = (): number => {
    let out = 0;
    let shift = 0;
    for (;;) {
      const b = payload![p++]!;
      out |= (b & 0x7f) << shift;
      shift += 7;
      if ((b & 0x80) === 0) {
        if (shift < 32 && (b & 0x40) !== 0) out |= -1 << shift;
        return out;
      }
    }
  };
  const version = u32();
  assert.equal(version, 2, "the section payload version");
  const stringCount = u32();
  const strings: string[] = [];
  for (let i = 0; i < stringCount; i++) {
    const len = u32();
    strings.push(new TextDecoder().decode(payload!.subarray(p, p + len)));
    p += len;
  }
  const regionBase = s32();
  const hasCov = payload![p++]!;
  assert.equal(hasCov, 0, "the step build carries no coverage payload");
  const frameCount = u32();
  const frameBases = new Map<string, number>();
  const localSlots = new Map<string, Map<string, number>>();
  const localWidths = new Map<string, Map<string, number>>();
  for (let f = 0; f < frameCount; f++) {
    const id = u32();
    const nameIdx = u32();
    const blockBase = u32();
    const name = strings[nameIdx]!;
    frameBases.set(name, blockBase);
    void id;
    const localCount = u32();
    const slots = new Map<string, number>();
    const widths = new Map<string, number>();
    for (let l = 0; l < localCount; l++) {
      const nameI = u32();
      const slot = u32();
      const wasmByte = payload![p++]!;
      widths.set(strings[nameI]!, wasmByte);
      const typeIdx = u32();
      void typeIdx;
      const hasCell = payload![p++]!;
      if (hasCell === 1) u32(); // cell offset
      const rangeCount = u32();
      for (let r = 0; r < rangeCount; r++) {
        u32(); // firstStep
        u32(); // stepCount
      }
      slots.set(strings[nameI]!, slot);
    }
    const stepCount = u32();
    for (let st = 0; st < stepCount; st++) {
      u32(); // stmt
      u32(); // span start
      u32(); // span end
    }
    localSlots.set(name, slots);
    localWidths.set(name, widths);
  }
  return { regionBase, frameBases, localSlots, localWidths };
}

describe("debug: the step sites spill the rows the bindings live in", () => {
  // The playground debugger leg's own program: a callee the inliner keeps,
  // a loop, and an induction variable the parks must watch move.
  const source =
    "fn main() -> i32 {\n  let mut total = 0;\n  let mut i = 0;\n  while i < 3 {\n    total += bump(total, i);\n    i += 1;\n  }\n  total\n}\n\nfn bump(t: i32, k: i32) -> i32 {\n  let mut acc = t;\n" +
    "  acc += k;\n  acc += k;\n  acc += k;\n  acc += k;\n  acc += k;\n  acc += k;\n  acc += k;\n  acc += k;\n  acc += k;\n  acc += k;\n  acc += k;\n  acc += k;\n  acc += k;\n  acc\n}\n";

  function runInstrumented(): { stops: { stmt: number; i: number; total: number }[]; siteRows: Map<number, number> } {
    const result = compile(source, { path: "loop.rho", build: { debug: "full" } });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const debug = result.ir?.debugInfo;
    assert.ok(debug !== undefined, "the instrumented build carries debug info");
    const frame = debug.frames.find((f) => f.name === "main");
    assert.ok(frame !== undefined, "main carries a frame");

    // The statement span of the loop's call line: the site the
    // playground's breakpoint parks on.
    const stmtStart = source.indexOf("total += bump(total, i);");
    const accumulateStep = frame.steps.find((s) => s.start === stmtStart);
    assert.ok(accumulateStep !== undefined, "the accumulate statement carries a step site");

    // Structural: the emitted step call must carry the conversion's
    // slot-to-row snapshot, and the loop body's i must spill a carried
    // row — not the stale home row the metadata names.
    const mainFn = result.ir!.funcs.find((f) => f.name === "main")!;
    let siteCall: { debugStepRows?: number[] } | undefined;
    const stack: IrInstr[] = [...mainFn.body];
    while (stack.length > 0 && siteCall === undefined) {
      const instr = stack.pop()!;
      if (instr.k === "call" && instr.debugStep === accumulateStep.stmt) siteCall = instr;
      else if (instr.k === "if") stack.push(...instr.then, ...instr.else);
      else if (instr.k === "while") stack.push(...instr.condInstrs, ...instr.body);
      else if (instr.k === "switch") for (const c of instr.cases) stack.push(...c.body);
      else if (instr.k === "blockScope") stack.push(...instr.body);
    }
    assert.ok(siteCall !== undefined, "the accumulate site's step call is in main's body");
    assert.ok(siteCall.debugStepRows !== undefined, "the step call carries the conversion's slot-to-row pairs");
    const pairs = siteCall.debugStepRows!;
    const rowFor = (slot: number): number => {
      for (let at = 0; at + 1 < pairs.length; at += 2) {
        if (pairs[at] === slot) return pairs[at + 1]!;
      }
      return slot;
    };
    const iMeta = accumulateStep.locals.find((l) => l.name === "i")!.local;
    const iRow = rowFor(iMeta);
    const homeRow = frame.locals.find((l) => l.name === "i")!.local;
    assert.notEqual(iRow, homeRow, "the loop body's i must spill its carried row, not the stale home row");

    const { regionBase, frameBases, localSlots } = sectionReader(result.wasm!);
    const blockBase = frameBases.get("main");
    assert.ok(blockBase !== undefined, "main's frame block is in the section");
    const slots = localSlots.get("main")!;
    const iSlot = slots.get("i");
    const totalSlot = slots.get("total");
    assert.ok(iSlot !== undefined && totalSlot !== undefined, "i and total are spilled locals");

    const stops: { stmt: number; i: number; total: number }[] = [];
    let memory: WebAssembly.Memory | undefined;
    const readSlot = (slot: number): number => {
      const view = new DataView(memory!.buffer);
      return view.getInt32(regionBase + blockBase! + slot, true);
    };
    const mainFrameId = debug.frames.find((f) => f.name === "main")!.id;
    const step = (frameId: number, stmt: number): void => {
      if (frameId !== mainFrameId) return; // the callee's frame parks read their own block
      stops.push({ stmt, i: readSlot(iSlot!), total: readSlot(totalSlot!) });
    };
    const instance = new WebAssembly.Instance(new WebAssembly.Module(result.wasm!.slice()), {
      wasi_snapshot_preview1: { proc_exit: () => undefined },
      rho: { oom: () => undefined },
      rho_debug: { step },
    } as unknown as WebAssembly.Imports);
    memory = instance.exports.memory as WebAssembly.Memory;
    (instance.exports.main as () => number)();

    return { stops, siteRows: new Map([[accumulateStep.stmt, iRow]]) };
  }

  it("the loop body's park sequence carries the live values", () => {
    const { stops, siteRows } = runInstrumented();
    const accumulateStmt = [...siteRows.keys()][0]!;
    const parks = stops.filter((s) => s.stmt === accumulateStmt);
    assert.equal(parks.length, 3, `the accumulate site parks once per iteration, got ${JSON.stringify(stops)}`);
    // The regression the playground leg caught: the induction variable's
    // shadow read a row the row spread left stale, so every park showed
    // the pre-loop values. The parks must watch i move.
    assert.equal(parks[0]!.i, 0);
    assert.equal(parks[0]!.total, 0);
    assert.equal(parks[1]!.i, 1, `the second park's i must have advanced, got ${JSON.stringify(parks)}`);
    assert.equal(parks[1]!.total, 0);
    assert.equal(parks[2]!.i, 2);
  });

  // The two classes the DAP diagnostics lane filed (lab/notes/
  // dapdiag-findings.md): the step sites' spills are uses the optimizer
  // must respect — every row a site's snapshot names holds the binding's
  // current value at the park.
  //
  // Class A: a constant whose reads all folded loses its init row — the
  // fold rematerializes the constant at the use sites in OTHER rows, the
  // site's snapshot still names the init temp's row, and the spill stores
  // a row nobody wrote (the panel rendering 0 where the program computes
  // with 7). Multi-width on purpose: the i64/f64/char shapes fold through
  // different tables than the i32 one.
  const foldedConstSource =
    "fn main() -> i32 {\n  let n: i32 = 42;\n  let big: i64 = 7;\n  let f: f64 = 1.5;\n  let flag: bool = true;\n  let c: char = 'x';\n  println(\"mark\");\n  n + big as i32 + f as i32 + c as i32\n}\n";

  it("a folded constant's binding spills its value at the park, not a dead row", () => {
    const result = compile(foldedConstSource, { path: "shapes.rho", build: { debug: "full" } });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const debug = result.ir?.debugInfo;
    assert.ok(debug !== undefined, "the instrumented build carries debug info");
    const { regionBase, frameBases, localSlots, localWidths } = sectionReader(result.wasm!);
    const blockBase = frameBases.get("main");
    assert.ok(blockBase !== undefined, "main's frame block is in the section");
    const slots = localSlots.get("main")!;
    const widths = localWidths.get("main")!;
    for (const name of ["n", "big", "f", "flag", "c"]) {
      assert.ok(slots.has(name), `${name} is a spilled local`);
    }
    // The park at the print site: the last statement boundary before the
    // println lowers — every binding is bound, none of the final
    // expression's computations has run.
    const printStart = foldedConstSource.indexOf('println("mark");');
    const frame = debug.frames.find((f) => f.name === "main")!;
    const printStep = frame.steps.find((s) => s.start === printStart);
    assert.ok(printStep !== undefined, "the print statement carries a step site");

    let memory: WebAssembly.Memory | undefined;
    const readSlot = (name: string): number | bigint => {
      const view = new DataView(memory!.buffer);
      const addr = regionBase + blockBase! + slots.get(name)!;
      switch (widths.get(name)) {
        case 0: return view.getInt32(addr, true);
        case 1: return view.getBigInt64(addr, true);
        case 2: return view.getFloat32(addr, true);
        case 3: return view.getFloat64(addr, true);
        default: throw new Error(`unspillable width byte ${widths.get(name)} for ${name}`);
      }
    };
    const mainFrameId = frame.id;
    let parked: { big: number | bigint; f: number | bigint; c: number | bigint; flag: number | bigint } | undefined;
    const step = (frameId: number, stmt: number): void => {
      if (frameId !== mainFrameId || stmt !== printStep!.stmt) return;
      parked = { big: readSlot("big"), f: readSlot("f"), c: readSlot("c"), flag: readSlot("flag") };
    };
    const instance = new WebAssembly.Instance(new WebAssembly.Module(result.wasm!.slice()), {
      wasi_snapshot_preview1: {
        proc_exit: () => undefined,
        // println's fd_write: the print's bytes go nowhere, the call's
        // contract (the bytes written into nwritten) is kept.
        fd_write: (fd: number, iovs: number, len: number, nwritten: number) => {
          void fd;
          const view = new DataView(memory!.buffer);
          let total = 0;
          for (let i = 0; i < len; i++) total += view.getUint32(iovs + i * 8 + 4, true);
          view.setUint32(nwritten, total, true);
          return 0;
        },
      },
      rho: { oom: () => undefined },
      rho_debug: { step },
    } as unknown as WebAssembly.Imports);
    memory = instance.exports.memory as WebAssembly.Memory;
    const ret = (instance.exports.main as () => number)();
    assert.equal(ret, 170, "the program computes with the true values");
    assert.ok(parked !== undefined, "the print site parks once");
    // The whole face, exact: every binding's shadow slot holds the value
    // the program carries at the park.
    assert.equal(parked!.big, 7n, "big reads its constant, not a dead row's zero");
    assert.equal(parked!.f, 1.5, "f reads its constant");
    assert.equal(parked!.c, 120, "c reads its char code");
    assert.equal(parked!.flag, 1, "flag reads true");
  });

  // Class B: a body-assigned local's spill lags one statement at a
  // boundary — the assignment's value re-homes through rows the emit plan
  // folded onto the operand stack, the site's snapshot names the row the
  // assignment produced, and the write-once folds deferred its store, so
  // the park reads the PREVIOUS statement's value. The bare-name
  // breakpoint condition over such a local (the lsp's `flag` predicate)
  // then never holds.
  const assignedLocalSource =
    "fn main() -> i32 {\n  let mut flag = false;\n  let mut n = 0;\n  while n < 3 {\n    flag = n == 1;\n    n += 1;\n  }\n  n\n}\n";

  it("a body-assigned local's spill holds the assignment's value at the following park", () => {
    const result = compile(assignedLocalSource, { path: "flag.rho", build: { debug: "full" } });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    const debug = result.ir?.debugInfo;
    assert.ok(debug !== undefined, "the instrumented build carries debug info");
    const { regionBase, frameBases, localSlots, localWidths } = sectionReader(result.wasm!);
    const blockBase = frameBases.get("main");
    assert.ok(blockBase !== undefined, "main's frame block is in the section");
    const slots = localSlots.get("main")!;
    const widths = localWidths.get("main")!;
    assert.ok(slots.has("flag") && slots.has("n"), "flag and n are spilled locals");

    const stepStart = assignedLocalSource.indexOf("n += 1;");
    const frame = debug.frames.find((f) => f.name === "main")!;
    const stepSite = frame.steps.find((s) => s.start === stepStart);
    assert.ok(stepSite !== undefined, "the increment statement carries a step site");

    let memory: WebAssembly.Memory | undefined;
    const readSlot = (name: string): number => {
      const view = new DataView(memory!.buffer);
      const addr = regionBase + blockBase! + slots.get(name)!;
      const w = widths.get(name);
      if (w !== 0) throw new Error(`unexpected width byte ${w} for ${name}`);
      return view.getInt32(addr, true);
    };
    const mainFrameId = frame.id;
    // The parks at the increment's boundary, one per iteration. The
    // boundary semantics: the park reads the values BEFORE `n += 1` runs —
    // so n reads the iteration's own 0/1/2, and flag reads the value the
    // JUST-EXECUTED `flag = n == 1` stored: false, true, false.
    const parks: { n: number; flag: number }[] = [];
    const step = (frameId: number, stmt: number): void => {
      if (frameId !== mainFrameId || stmt !== stepSite!.stmt) return;
      parks.push({ n: readSlot("n"), flag: readSlot("flag") });
    };
    const instance = new WebAssembly.Instance(new WebAssembly.Module(result.wasm!.slice()), {
      wasi_snapshot_preview1: { proc_exit: () => undefined },
      rho: { oom: () => undefined },
      rho_debug: { step },
    } as unknown as WebAssembly.Imports);
    memory = instance.exports.memory as WebAssembly.Memory;
    const ret = (instance.exports.main as () => number)();
    assert.equal(ret, 3, "the program runs unchanged");
    assert.equal(parks.length, 3, `the increment site parks once per iteration, got ${JSON.stringify(parks)}`);
    assert.deepEqual(parks.map((p) => p.n), [0, 1, 2], "n reads the iteration's own value at each park");
    assert.deepEqual(
      parks.map((p) => p.flag),
      [0, 1, 0],
      "flag reads the assignment's value at each park — the true iteration must not lag",
    );
  });
});
