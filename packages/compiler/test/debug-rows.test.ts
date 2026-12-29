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
function sectionReader(bytes: Uint8Array): { regionBase: number; frameBases: Map<string, number>; localSlots: Map<string, Map<string, number>> } {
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
  for (let f = 0; f < frameCount; f++) {
    const id = u32();
    const nameIdx = u32();
    const blockBase = u32();
    const name = strings[nameIdx]!;
    frameBases.set(name, blockBase);
    void id;
    const localCount = u32();
    const slots = new Map<string, number>();
    for (let l = 0; l < localCount; l++) {
      const nameI = u32();
      const slot = u32();
      p += 1; // wasm width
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
  }
  return { regionBase, frameBases, localSlots };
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
});
