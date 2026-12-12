/**
 * Range-analysis elision of element-access bounds checks.
 *
 * The emitter bounds-checks every array/bytes access against the collection's
 * length. Inside a loop whose shape proves the index in range, the check is
 * dead weight, so this pass renames the provably-in-bounds sites to the
 * `*_unchecked` runtime helpers — the exact bodies the checked helpers had
 * before checks landed — and leaves every other site checked. Running before
 * rc-insert means the shapes below are the lowerer's; rc-insert then picks
 * borrowed variants for the renamed calls exactly as it would for checked ones
 * (see BORROW_RECEIVER in rc.ts).
 *
 * The proven shape is the canonical counting loop, in three spellings the same
 * IR produces:
 *
 *   for i in 0..a.len() { ... a.get(i) ... a.set(i, v) ... }   (for-range)
 *   let n = a.len(); let mut i = 0; while i < n { ... }        (user while)
 *   for v in a { ... }                                         (for-in, the
 *                                                               implicit get)
 *
 * Lowered, all three are a `while` whose condition is exactly
 * `counter < end`, where the counter starts at a non-negative i32 constant and
 * every write to it inside the body is `counter = counter + 1`, and where
 * `end` is produced by `rho_array_len` / `rho_bytes_len` on the receiver X —
 * the same local every elided access traces its receiver to. Then every
 * counter value during the body lies in 0..end, and `end` equals the length of
 * X's object at loop entry.
 *
 * That last clause is where the soundness work is: `end` must stay a valid
 * upper bound for X's length while the body runs. The proof is by
 * exhaustiveness, and it is deliberately strict: a loop qualifies only when
 * its body and the stretch between the length call and the loop (the "gap",
 * nested control flow included) contain NOTHING but plain scalar computation
 * and, inside the body, element reads/writes and length reads whose receiver
 * traces back to X itself. Every call that is not one of those is rejected —
 * pushes and pops would change the length; a user function, a dispatched
 * closure, a struct field store or an allocation could reach X's object
 * through an alias this pass does not track. rho has no mutable global state,
 * so a call that does not receive an alias cannot reach X — but tracking
 * aliases is exactly the complexity the strict rule buys its way out of: a
 * rebound `let b = a` can never carry the proof (a local written more than
 * once anywhere in the function is never traced through), and a boxed
 * (mutably captured) receiver reads through its cell — loadField is not a
 * traceable edge — so it always keeps its checks.
 *
 * What is deliberately NOT proven, and stays checked: indices that are not the
 * loop counter itself (`a.get(i - 1)`, `a.get(p * 4)`), bounds that are plain
 * locals rather than a length call (`while i < n` with `n` from elsewhere),
 * inclusive ranges (`<= end` would hit the index equal to the length),
 * counters that do not step by +1, and length calls in another list than the
 * loop's own (their gap is not a straight scan).
 */

import { IrFunc, IrInstr, IrModule } from "./ir.js";

/** Element-access helpers the pass may rename to their `_unchecked` twins. */
const ELIDABLE: ReadonlySet<string> = new Set([
  "rho_array_get",
  "rho_array_get8",
  "rho_array_get8f",
  "rho_array_set",
  "rho_array_set8",
  "rho_array_set8f",
  "rho_bytes_get",
]);

/** Builtin reads that never change a collection's length: access plus len. */
const SAFE_CALLS: ReadonlySet<string> = new Set([
  ...ELIDABLE,
  "rho_array_len",
  "rho_bytes_len",
]);

/**
 * One list's visibility node in the chain of enclosing instruction lists: its
 * writers by position, and the position limit past which its producers are
 * invisible from deeper lists. Nodes link to the enclosing list's node, so a
 * chain is created once per spawned list and never mutated afterwards — deep
 * match nests (one `if` per arm) cost one O(1) node each instead of the
 * recursive form's O(depth) array copy per nesting level, and `trace` walks
 * the parent links innermost-first exactly as it walked the old array from
 * its end.
 */
interface Frame {
  map: Map<number, { pos: number; instr: IrInstr }>;
  /** Producers at positions >= this limit are invisible from deeper frames. */
  limit: number;
  /** The enclosing list's node; undefined at the function body's root. */
  parent: Frame | undefined;
}

interface TraceCtx {
  /** Innermost node of the chain to trace through (undefined = no chain). */
  top: Frame | undefined;
  /** Function-wide write counts (a local written twice is never traced through). */
  counts: number[];
  /** The loop counter: exempt from the count rule on the init walk only. */
  counterExempt?: number;
}

/** The local this instruction writes, when it writes one. */
function writerOf(instr: IrInstr): number | undefined {
  switch (instr.k) {
    case "const":
    case "loadStaticString":
    case "loadLocal":
    case "storeLocal":
    case "dup":
    case "binop":
    case "unop":
    case "convert":
    case "reinterpret":
    case "convertInt":
    case "enumTag":
    case "loadField":
    case "loadPayload":
    case "concatN":
    case "allocStruct":
    case "allocEnum":
    case "allocClosure":
    case "allocDyn":
      return instr.dst;
    case "declareLocal":
      return instr.local;
    case "call":
      return instr.dst;
    default:
      return undefined;
  }
}

function walkInstrs(instrs: IrInstr[], visit: (instr: IrInstr) => void): void {
  const stack: IrInstr[][] = [instrs];
  while (stack.length > 0) {
    for (const instr of stack.pop()!) {
      visit(instr);
      if (instr.k === "if") stack.push(instr.then, instr.else);
      else if (instr.k === "while") stack.push(instr.condInstrs, instr.body);
      else if (instr.k === "blockScope") stack.push(instr.body);
    }
  }
}

/**
 * Follow `local`'s copy chain (loadLocal/declareLocal edges only, through
 * locals written exactly once in the whole function — a rebound local must
 * never carry a proof). Stops when the node is `until`, when the node's own
 * producer is an i32 constant equal to `constOf`, or when the chain ends;
 * returns the stopping node with its producer and the frame that held it.
 * The counter is exempt from the write-count rule: its step writes are part
 * of the shape.
 */
function trace(
  local: number,
  ctx: TraceCtx,
  until: number | undefined,
  constOf: number | undefined,
): { node: number; producer: { pos: number; instr: IrInstr; frame: Frame } | undefined } {
  let node = local;
  for (let steps = 0; steps <= ctx.counts.length; steps++) {
    if (node === until) return { node, producer: undefined };
    let producer: { pos: number; instr: IrInstr; frame: Frame } | undefined;
    for (let f = ctx.top; f !== undefined; f = f.parent) {
      const hit = f.map.get(node);
      if (hit === undefined) continue;
      if (hit.pos >= f.limit) return { node, producer: undefined };
      producer = { pos: hit.pos, instr: hit.instr, frame: f };
      break;
    }
    if (
      constOf !== undefined &&
      producer?.instr.k === "const" &&
      producer.instr.wasm === "i32" &&
      Number(producer.instr.value) === constOf
    ) {
      return { node, producer };
    }
    if (
      node !== ctx.counterExempt &&
      (ctx.counts[node] ?? 0) !== 1 &&
      producer !== undefined
    ) {
      return { node, producer };
    }
    const instr = producer?.instr;
    if (instr?.k === "loadLocal") {
      node = instr.src;
    } else if (instr?.k === "declareLocal" && instr.init !== undefined) {
      node = instr.init;
    } else {
      return { node, producer };
    }
  }
  return { node, producer: undefined };
}

/** Does `local`'s value flow (through plain copies) from `target`? */
function tracesTo(local: number, target: number, ctx: TraceCtx): boolean {
  return trace(local, ctx, target, undefined).node === target;
}

/** Does `local`'s chain end at an i32 constant with value `value`? */
function tracesToConst(local: number, value: number, ctx: TraceCtx): boolean {
  const stop = trace(local, ctx, undefined, value);
  const instr = stop.producer?.instr;
  return instr?.k === "const" && instr.wasm === "i32" && Number(instr.value) === value;
}

function buildMap(instrs: IrInstr[]): Frame["map"] {
  const map = new Map<number, { pos: number; instr: IrInstr }>();
  for (let pos = 0; pos < instrs.length; pos++) {
    const dst = writerOf(instrs[pos]!);
    if (dst !== undefined) map.set(dst, { pos, instr: instrs[pos]! });
  }
  return map;
}

export function elideBoundsChecks(module: IrModule): void {
  // A user function sharing a helper's name would make a rename redirect the
  // call into user code; such a module simply keeps its checks.
  const userFns = new Set(module.funcs.map((fn) => fn.name));
  for (const fn of module.funcs) {
    const counts: number[] = [];
    walkInstrs(fn.body, (instr) => {
      const dst = writerOf(instr);
      if (dst !== undefined) counts[dst] = (counts[dst] ?? 0) + 1;
    });

    /**
     * One instruction list the walk is scanning. The walk drives a stack of
     * these instead of recursing (the rc.ts WalkFrame / inline.ts
     * TransformFrame pattern): lowered match arms nest one `if` per arm, the
     * tree's depth grows with the arm count, and the recursive form threw
     * RangeError past ~6500 arms (bisected on the pre-fix build: 6500 arms
     * compiled, 6600 threw). There is no per-frame output to assemble —
     * the pass renames `call` instructions in place — so a frame carries only
     * control state and the visibility chain, and a finished frame just pops.
     */
    interface WalkFrame {
      /** The instruction list this frame is walking. */
      instrs: IrInstr[];
      /** Index of the next instruction to process. */
      i: number;
      /** This list's writers by position (its own producer visibility). */
      map: Frame["map"];
      /** The visibility chain enclosing this list; undefined at the body. */
      chain: Frame | undefined;
    }

    /**
     * Walk the function body. Children spawn in the recursive form's order
     * (condition before body, then before else — pushed reversed, since the
     * stack is LIFO), each with one fresh chain node holding this list's map
     * limited to the spawn position, so producers after a nested block never
     * flow into it. `analyzeLoop` runs at the `while` itself, before the
     * loop's children descend, exactly as the recursive form did.
     */
    const stack: WalkFrame[] = [
      { instrs: fn.body, i: 0, map: buildMap(fn.body), chain: undefined },
    ];
    while (stack.length > 0) {
      const fr = stack[stack.length - 1]!;
      if (fr.i >= fr.instrs.length) {
        stack.pop();
        continue;
      }
      const pos = fr.i;
      fr.i++;
      const instr = fr.instrs[pos]!;
      if (instr.k === "while") {
        const inner: Frame = { map: fr.map, limit: pos, parent: fr.chain };
        analyzeLoop(instr, fr.instrs, pos, inner, counts, userFns);
        stack.push(
          { instrs: instr.body, i: 0, map: buildMap(instr.body), chain: inner },
          { instrs: instr.condInstrs, i: 0, map: buildMap(instr.condInstrs), chain: inner },
        );
      } else if (instr.k === "if") {
        const inner: Frame = { map: fr.map, limit: pos, parent: fr.chain };
        stack.push(
          { instrs: instr.else, i: 0, map: buildMap(instr.else), chain: inner },
          { instrs: instr.then, i: 0, map: buildMap(instr.then), chain: inner },
        );
      } else if (instr.k === "blockScope") {
        // The inliner's region: straight-line for producer visibility (one
        // entry, both exits merge inside), so the body sees this list's
        // producers up to the region like an `if` branch does.
        const inner: Frame = { map: fr.map, limit: pos, parent: fr.chain };
        stack.push({ instrs: instr.body, i: 0, map: buildMap(instr.body), chain: inner });
      }
    }
  }
}

/**
 * Match one `while` against the proven shape and, when everything holds,
 * rename its in-range element accesses to the `_unchecked` helpers.
 * `entryTop` is the visibility node of the list containing the loop: its map
 * is that list's writers, its limit the loop's position, its parent chain the
 * enclosing lists.
 */
function analyzeLoop(
  loop: Extract<IrInstr, { k: "while" }>,
  entryList: IrInstr[],
  whilePos: number,
  entryTop: Frame,
  counts: number[],
  userFns: Set<string>,
): void {
  // -- condition shape: exactly `counter < end` over two fresh loads. --------
  const cond = loop.condInstrs;
  if (
    cond.length !== 3 ||
    cond[0]!.k !== "loadLocal" ||
    cond[1]!.k !== "loadLocal" ||
    cond[2]!.k !== "binop" ||
    cond[2]!.op !== "lt" ||
    cond[2]!.wasm !== "i32" ||
    cond[2]!.lhs !== cond[0]!.dst ||
    cond[2]!.rhs !== cond[1]!.dst
  ) {
    return;
  }
  const counter = cond[0]!.src;
  const endLocal = cond[1]!.src;
  const loopCtx: TraceCtx = { top: entryTop, counts, counterExempt: counter };

  // -- the counter starts at a non-negative i32 constant. --------------------
  const init = trace(counter, loopCtx, undefined, undefined).producer?.instr;
  if (init?.k !== "const" || init.wasm !== "i32" || Number(init.value) < 0) return;

  // -- the bound is a length call in the loop's own list, before the loop. ---
  const endTrace = trace(endLocal, { counts, top: entryTop }, undefined, undefined);
  const endProd = endTrace.producer;
  const lenCall = endProd?.instr;
  if (
    lenCall?.k !== "call" ||
    (lenCall.func !== "rho_array_len" && lenCall.func !== "rho_bytes_len") ||
    lenCall.args.length !== 1 ||
    // The producer's frame must be the innermost node itself: a length call
    // in an enclosing list has a foreign gap this pass does not scan.
    endProd!.frame !== entryTop
  ) {
    return;
  }
  const x = trace(lenCall.args[0]!, { counts, top: entryTop }, undefined, undefined).node;
  let unsafe = false;
  const sites: { instr: Extract<IrInstr, { k: "call" }>; top: Frame }[] = [];

  /**
   * The exclusiveness scan, shared by the gap and the body: no rebinding of X,
   * no instruction that could run other code — any call outside the safe set
   * (push/pop mutate the length; a user function, a dispatched closure, an
   * allocation or a field store could reach X's object through an alias this
   * pass does not track), any indirect call. A safe read is one whose receiver
   * traces to X itself; anything else rejects the whole loop. Driven by an
   * explicit stack like the function-wide walk: qualifying loop bodies nest
   * too, and the early `unsafe` exit just abandons the stack.
   */
  const scan = (rootInstrs: IrInstr[], rootBase: Frame | undefined, rootInBody: boolean): void => {
    interface ScanFrame {
      /** The instruction list this frame is scanning. */
      instrs: IrInstr[];
      /** Index of the next instruction to process. */
      i: number;
      /** This list's writers by position. */
      map: Frame["map"];
      /** The chain below this list's synthetic all-visible node. */
      base: Frame | undefined;
      /** This list's trace context head: its map, everything visible. */
      top: Frame;
    }
    const rootMap = buildMap(rootInstrs);
    const stack: ScanFrame[] = [
      {
        instrs: rootInstrs,
        i: 0,
        map: rootMap,
        base: rootBase,
        top: { map: rootMap, limit: Infinity, parent: rootBase },
      },
    ];
    drive: while (stack.length > 0 && !unsafe) {
      const fr = stack[stack.length - 1]!;
      if (fr.i >= fr.instrs.length) {
        stack.pop();
        continue;
      }
      const pos = fr.i;
      fr.i++;
      const instr = fr.instrs[pos]!;
      const ctx: TraceCtx = { counts, top: fr.top };
      if (instr.k === "storeLocal" && instr.dst === x) unsafe = true;
      else if (instr.k === "declareLocal" && instr.local === x) unsafe = true;
      else if (instr.k === "call") {
        // A safe read only when its receiver traces to X itself; such a call
        // is also a candidate site when it is an element access.
        if (rootInBody && SAFE_CALLS.has(instr.func) && tracesTo(instr.args[0]!, x, ctx)) {
          if (ELIDABLE.has(instr.func) && instr.args.length >= 2) {
            sites.push({ instr, top: fr.top });
          }
        } else {
          unsafe = true;
        }
      } else if (
        instr.k === "callIndirect" ||
        instr.k === "allocClosure" ||
        instr.k === "allocDyn" ||
        instr.k === "allocStruct" ||
        instr.k === "allocEnum" ||
        instr.k === "concatN" ||
        instr.k === "storeField"
      ) {
        unsafe = true;
      } else if (instr.k === "storeLocal" && instr.dst === counter) {
        // Every write to the counter is the +1 step (the `continue` paths
        // duplicate it, so any position inside the body is fine).
        const bin = fr.map.get(instr.src)?.instr;
        if (bin?.k !== "binop" || bin.op !== "add" || bin.wasm !== "i32") {
          unsafe = true;
        } else if (
          !(
            (tracesToConst(bin.lhs, 1, ctx) && tracesTo(bin.rhs, counter, ctx)) ||
            (tracesTo(bin.lhs, counter, ctx) && tracesToConst(bin.rhs, 1, ctx))
          )
        ) {
          unsafe = true;
        }
      }
      if (instr.k === "if") {
        const base: Frame = { map: fr.map, limit: pos, parent: fr.base };
        const thenMap = buildMap(instr.then);
        const elseMap = buildMap(instr.else);
        stack.push(
          {
            instrs: instr.else,
            i: 0,
            map: elseMap,
            base,
            top: { map: elseMap, limit: Infinity, parent: base },
          },
          {
            instrs: instr.then,
            i: 0,
            map: thenMap,
            base,
            top: { map: thenMap, limit: Infinity, parent: base },
          },
        );
      } else if (instr.k === "while") {
        const base: Frame = { map: fr.map, limit: pos, parent: fr.base };
        const condMap = buildMap(instr.condInstrs);
        const bodyMap = buildMap(instr.body);
        stack.push(
          {
            instrs: instr.body,
            i: 0,
            map: bodyMap,
            base,
            top: { map: bodyMap, limit: Infinity, parent: base },
          },
          {
            instrs: instr.condInstrs,
            i: 0,
            map: condMap,
            base,
            top: { map: condMap, limit: Infinity, parent: base },
          },
        );
      } else if (instr.k === "blockScope") {
        const base: Frame = { map: fr.map, limit: pos, parent: fr.base };
        const bodyMap = buildMap(instr.body);
        stack.push({
          instrs: instr.body,
          i: 0,
          map: bodyMap,
          base,
          top: { map: bodyMap, limit: Infinity, parent: base },
        });
      }
      continue drive;
    }
  };

  // -- the gap: nothing between the length call and the loop may touch X. ----
  scan(entryList.slice(endProd!.pos + 1, whilePos), undefined, false);
  if (unsafe) return;

  // -- the body: pure computation, safe reads, +1 counter steps. -------------
  scan(loop.body, entryTop, true);
  if (unsafe) return;

  for (const { instr, top } of sites) {
    const ctx: TraceCtx = { counts, top };
    if (!tracesTo(instr.args[0]!, x, ctx)) continue;
    if (!tracesTo(instr.args[1]!, counter, ctx)) continue;
    if (userFns.has(`${instr.func}_unchecked`)) continue;
    instr.func = `${instr.func}_unchecked`;
  }
}
