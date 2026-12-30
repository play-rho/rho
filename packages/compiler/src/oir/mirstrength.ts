/**
 * Induction-variable strength reduction: per-access address arithmetic becomes
 * loop-carried address registers.
 *
 * After bounds elision and the header hoist, a hot-loop element access still
 * pays, on every iteration, the index arithmetic (`i - k2`, `p * 4 + 1`, ...)
 * plus the `index * slotStride + dataPtr` addressing that a classic
 * strength-reducing compiler folds into a moving address register. This pass
 * does that fold: for a counting loop whose induction `i` it recognizes, every
 * qualifying element-access site whose index resolves to the affine form
 * `m * i + R` (R a sum of loop-invariant locals and a constant) gets a fresh
 * i32 local holding the site's element address, initialized before the loop to
 * `dataPtr + (m * init + R) * stride` and stepped by `m * step * stride`
 * immediately after the induction's own step write. The register tracks `m * i`
 * in lockstep — one step write, never inside a nested `while` — so at every
 * point of the body it equals the address the per-access arithmetic computes,
 * and the site is annotated (`addrLocal`, ir.ts) to use it.
 *
 * Soundness rests on three proofs, each by exhaustiveness like hoist.ts's:
 *
 * 1. The receiver's data pointer never changes inside the loop. The pass
 *    annotates only sites the header hoist already claimed (`hoistedPtr` set):
 *    hoist.ts scanned the loop and proved no instruction inside it can write
 *    +12 or +20 of any object, and that the receiver local stays pinned — so
 *    the hoisted pointer word equals what a per-access header load would read
 *    on every iteration. The address register is derived from exactly that
 *    word, so it inherits the proof.
 * 2. The index form. The resolver follows write-once producer chains of plain
 *    i32 arithmetic (const/copy/add/sub/mul-by-constant) and yields
 *    `m * i + R`; the induction's own local (and any copy of it) contributes
 *    to `m`, every other atom must have no write inside the loop (rho's
 *    definite-initialization rule makes the prologue's read of such a local
 *    well defined, and loop invariance makes its value at the prologue the
 *    value every per-access computation saw). The start value itself must
 *    dominate the loop: the entry list is scanned flat, so any control flow
 *    between the induction's init write and the loop — or a rewrite of a
 *    start-form atom in that span — refuses the loop (the induction may have
 *    been advanced by an intervening loop the flat scan cannot see).
 *    `m = 0` (index independent of the induction) is refused: there is
 *    nothing to reduce. Every numeric constant that enters an emitted
 *    instruction is checked against the i32 encoding first.
 * 3. The lockstep. The register's runtime value at entry is
 *    `ptr + (m * init + R) * stride` and each step adds `m * step * stride`;
 *    i32 arithmetic is a ring, so `addr_j = ptr + (m * i_j + R) * stride`
 *    mod 2^32 on every iteration — wraparound included. A `continue` that
 *    skips the step write skips both the induction and the register; a step
 *    inside an `if` steps both. A CHECKED site keeps reading its index
 *    operand for the bounds check and the trap record; the register only
 *    replaces the address arithmetic, so trap behavior is unchanged.
 *
 * After annotation, index producer chains that fed ONLY unchecked annotated
 * sites are dead; a small scalar DCE removes them (const/copy/add/sub/mul/
 * store producers of write-once i32 non-heap locals whose read count fell to
 * zero), so the folded-away arithmetic does not linger as dead instructions.
 * Everything removed is scalar-only, so the RC balance the verifier re-checks
 * after this pass is untouched by construction.
 *
 * Runs after `hoistInvariantAccess` (it reads `hoistedPtr` as the loop
 * qualification) and before the balance verifier, which sees only plain
 * non-heap i32 computation.
 */

import { IrFunc, IrInstr, IrModule } from "../ir.js";
import { writerOf, walkInstrs, collectWrites } from "../irwalk.js";

/** Slot stride per element-access helper base name. */
const STRIDE_OF: ReadonlyMap<string, number> = new Map([
  ["rho_array_get", 4],
  ["rho_array_set", 4],
  ["rho_array_get8", 8],
  ["rho_array_set8", 8],
  ["rho_array_get8f", 8],
  ["rho_array_set8f", 8],
  ["rho_array_get1", 1],
  ["rho_array_set1", 1],
  ["rho_bytes_get", 1],
  ["rho_bytes_set", 1],
  // SIMD windows: the element slot's BYTE stride per index unit — the
  // 4-byte-slot arrays stride 4, the 8-byte-slot arrays 8, the 2-byte
  // half-slot arrays (the i16x8 window over Array[f16]/Array[bf16], item
  // 130) 2; the Bytes twins index bytes directly (stride 1), as do the
  // extended loads.
  ...["f32x4", "i32x4"].flatMap((l) => [[`rho_simd_load_${l}`, 4], [`rho_simd_store_${l}`, 4]] as [string, number][]),
  ...["f64x2", "i64x2"].flatMap((l) => [[`rho_simd_load_${l}`, 8], [`rho_simd_store_${l}`, 8]] as [string, number][]),
  // The group-element windows (the complex rows' carriers): the suffix
  // IS the two-scalar group layout, the stride the layout's own.
  ...["f64x2_gdd", "i64x2_gjj"].flatMap((l) => [[`rho_simd_load_${l}`, 16], [`rho_simd_store_${l}`, 16]] as [string, number][]),
  ...["f32x4_gff", "i32x4_gii"].flatMap((l) => [[`rho_simd_load_${l}`, 8], [`rho_simd_store_${l}`, 8]] as [string, number][]),
  ...["i16x8"].flatMap((l) => [[`rho_simd_load_${l}`, 2], [`rho_simd_store_${l}`, 2]] as [string, number][]),
  ...["f32x4", "i32x4", "f64x2", "i64x2", "i16x8", "i8x16"].flatMap((l) => [
    [`rho_simd_bytes_load_${l}`, 1],
    [`rho_simd_bytes_store_${l}`, 1],
  ] as [string, number][]),
  ...["ext8x8_s", "ext8x8_u", "ext16x4_s", "ext16x4_u", "ext32x2_s", "ext32x2_u"].map((e) => [`rho_simd_bytes_load_${e}`, 1] as [string, number]),
  // The typed scalar loads/stores over byte storage: the index IS the byte
  // offset (stride 1), whatever the form's width — the address arithmetic is
  // the bytes windows' own shape.
  ...["i8", "u8", "i16", "u16", "i32", "u32", "i64", "f32", "f64"].flatMap((f) => [
    [`rho_bytes_load_${f}`, 1],
    [`rho_bytes_store_${f}`, 1],
  ] as [string, number][]),
]);

/** The slot stride of an element-access call, or undefined for other calls. */
function strideOf(func: string): number | undefined {
  let base = func;
  if (base.endsWith("_b")) base = base.slice(0, -2);
  if (base.endsWith("_unchecked")) base = base.slice(0, -"_unchecked".length);
  return STRIDE_OF.get(base);
}







/**
 * A resolved linear form `sum(coef * atom) + c` over i32 locals. The
 * governing induction may appear as an atom — the caller extracts its
 * coefficient as the affine `m` and requires every remaining atom to be
 * loop-invariant.
 */
interface Form {
  atoms: Map<number, number>;
  c: number;
}

/** Numeric headroom for every constant that enters an emitted instruction. */
const NUM_LIMIT = 1 << 30;


/**
 * The pass's per-function treatment, exported for the OIR pass's bail
 * fallback (oir/strength.ts): a function whose conversion bails takes
 * this body unchanged — exactly one strength path touches any one
 * function, the same law the constprop step's fallback spells.
 */
export function reduceInductionAddressesInFunc(fn: IrFunc): void {
  reduceFunc(fn);
}

function reduceFunc(fn: IrFunc): void {
  // Function-wide write counts: a local written more than once is never
  // chased (its producer would be ambiguous), but it may still serve as an
  // invariant atom.
  const counts: number[] = [];
  walkInstrs(fn.body, (instr) => {
    const dst = writerOf(instr);
    if (dst !== undefined) counts[dst] = (counts[dst] ?? 0) + 1;
  });

  // Producers of write-once locals, with their containing lists (the DCE's
  // splice targets).
  const producers = new Map<number, Producer>();
  walkInstrs(fn.body, (instr, list) => {
    const dst = writerOf(instr);
    if (dst !== undefined && counts[dst] === 1) producers.set(dst, { instr, list });
  });

  const newLocal = (name: string, isTemp: boolean): number => {
    const index = fn.locals.length;
    fn.locals.push({
      index,
      name,
      type: { kind: "prim", name: "i32", wasm: "i32", heap: false },
      wasm: "i32",
      heap: false,
      isParam: false,
      isTemp,
    });
    return index;
  };

  /**
   * Resolve `local`'s linear form over the induction `ind`. Copies and plain
   * i32 arithmetic compose exactly; the induction resolves to its unit term;
   * a write-once local with any other producer, a multi-write local, and a
   * parameter stop as atoms (the caller then demands loop invariance).
   */
  /**
   * Whether the write-once chain from `local` reaches the induction through
   * any producer. Such a local is a FROZEN SNAPSHOT of the induction (`let
   * base = i` binds the entry value), never a live alias — its value stands
   * still while the induction steps — so the register law must treat it as
   * an invariant atom, not walk it at the induction's rate.
   */
  const reachesCache = new Map<string, boolean>();
  const reachesInd = (local: number, ind: number, depth: number): boolean => {
    const key = `${local}:${ind}`;
    const hit = reachesCache.get(key);
    if (hit !== undefined) return hit;
    if (local === ind) return true;
    if (depth > counts.length + 8) return false;
    const ty = fn.locals[local];
    if (ty === undefined || ty.heap || ty.wasm !== "i32") return false;
    const instr = counts[local] === 1 ? producers.get(local)?.instr : undefined;
    let out = false;
    if (instr !== undefined) {
      switch (instr.k) {
        case "loadLocal":
        case "storeLocal":
          out = reachesInd(instr.src, ind, depth + 1);
          break;
        case "declareLocal":
          out = instr.init !== undefined && reachesInd(instr.init, ind, depth + 1);
          break;
        case "binop":
          if (instr.wasm === "i32" && instr.mask === undefined && (instr.op === "add" || instr.op === "sub" || instr.op === "mul")) {
            out = reachesInd(instr.lhs, ind, depth + 1) || reachesInd(instr.rhs, ind, depth + 1);
          }
          break;
        default:
          break;
      }
    }
    reachesCache.set(key, out);
    return out;
  };
  /**
   * One loop-scoped resolution context: the instruction lists the loop
   * contains. A copy producer OUTSIDE them executed once, before the loop,
   * so the local it wrote is a frozen snapshot even when its chain reaches
   * the induction; a copy INSIDE the loop re-reads its source every
   * iteration and stays live.
   */
  type ResolveCtx = { innerLists: Set<IrInstr[]> } | undefined;
  const resolve = (
    local: number,
    ind: number,
    depth: number,
    ctx: ResolveCtx = undefined,
  ): Form | undefined => {
    if (depth > counts.length + 8) return undefined;
    if (local === ind) return { atoms: new Map([[ind, 1]]), c: 0 };
    const ty = fn.locals[local];
    if (ty === undefined || ty.heap || ty.wasm !== "i32") return undefined;
    const prod = counts[local] === 1 ? producers.get(local) : undefined;
    const instr = prod?.instr;
    if (
      prod !== undefined &&
      (instr!.k === "loadLocal" || instr!.k === "declareLocal" || instr!.k === "storeLocal") &&
      !(ctx !== undefined && ctx.innerLists.has(prod.list)) &&
      !reachesInd(local, ind, depth)
    ) {
      // THE FROZEN-VALUE LAW: a write-once copy whose chain never reaches the
      // induction is a frozen scalar — the register reads the copy itself,
      // never a re-derivation through its producer chain. Descending here
      // would re-derive e.g. `intLen = i - intStart` into `i - i` over a
      // multi-write `i`, canceling two reads taken at different program
      // points into the constant 0 — the register base would drop a whole
      // term (scanNumber's frac-digit loop builds exactly this shape once
      // the stage-C widening lets push-bearing loops qualify, and every
      // parseF64 digit after the integer part would read the wrong element). A
      // copy that DOES reach the induction still descends: the unroll's
      // substituted index copies must resolve at the induction's own rate.
      return { atoms: new Map([[local, 1]]), c: 0 };
    }
    if (
      prod !== undefined &&
      (instr!.k === "loadLocal" || instr!.k === "declareLocal" || instr!.k === "storeLocal") &&
      ctx !== undefined &&
      !ctx.innerLists.has(prod.list) &&
      reachesInd(local, ind, depth)
    ) {
      // A pre-loop write-once COPY of a value whose chain reaches the
      // induction: the copy froze the induction's entry value, so this site
      // skips the walk (its index never steps). Descending through the copy
      // would alias the live induction and read ahead of the true index.
      return { atoms: new Map([[local, 1]]), c: 0 };
    }
    if (instr?.k === "const" && instr.wasm === "i32") {
      const v = Number(instr.value);
      return Number.isInteger(v) ? { atoms: new Map(), c: v } : undefined;
    }
    if (instr?.k === "loadLocal") return resolve(instr.src, ind, depth + 1, ctx);
    if (instr?.k === "declareLocal" && instr.init !== undefined) {
      return resolve(instr.init, ind, depth + 1, ctx);
    }
    if (instr?.k === "storeLocal") return resolve(instr.src, ind, depth + 1, ctx);
    if (instr?.k === "binop" && instr.wasm === "i32" && instr.mask === undefined) {
      if (instr.op === "add" || instr.op === "sub") {
        const a = resolve(instr.lhs, ind, depth + 1, ctx);
        const b = resolve(instr.rhs, ind, depth + 1, ctx);
        if (a === undefined || b === undefined) return undefined;
        const atoms = new Map(a.atoms);
        for (const [k, v] of b.atoms) {
          const nv = (atoms.get(k) ?? 0) + (instr.op === "add" ? v : -v);
          if (nv === 0) atoms.delete(k);
          else atoms.set(k, nv);
        }
        return { atoms, c: instr.op === "add" ? a.c + b.c : a.c - b.c };
      }
      if (instr.op === "mul") {
        const a = resolve(instr.lhs, ind, depth + 1, ctx);
        const b = resolve(instr.rhs, ind, depth + 1, ctx);
        if (a === undefined || b === undefined) return undefined;
        // Multiplication composes only against a pure constant; a product of
        // two symbolic terms is refused (its atoms would not be invariant).
        const ca = a.atoms.size === 0 ? a.c : undefined;
        const cb = b.atoms.size === 0 ? b.c : undefined;
        let base: Form;
        let scaleBy: number;
        if (ca !== undefined && cb !== undefined) {
          return { atoms: new Map(), c: ca * cb };
        } else if (ca !== undefined) {
          base = b;
          scaleBy = ca;
        } else if (cb !== undefined) {
          base = a;
          scaleBy = cb;
        } else {
          return undefined;
        }
        if (Math.abs(scaleBy) >= NUM_LIMIT) return undefined;
        const atoms = new Map<number, number>();
        for (const [k, v] of base.atoms) {
          const nv = v * scaleBy;
          if (nv === 0) continue;
          if (Math.abs(nv) >= NUM_LIMIT) return undefined;
          atoms.set(k, nv);
        }
        const c = base.c * scaleBy;
        if (Math.abs(c) >= NUM_LIMIT) return undefined;
        return { atoms, c };
      }
    }
    // Stop as an atom: opaque producer, multi-write local, or parameter.
    return { atoms: new Map([[local, 1]]), c: 0 };
  };

  /** Read counts over the CURRENT body; an unchecked annotated site's index
   *  operand is excluded — the emitter does not read it (a checked site
   *  keeps its check, so its index stays live). */
  const computeReads = (): number[] => {
    const reads: number[] = [];
    const note = (l: number | undefined): void => {
      if (l !== undefined) reads[l] = (reads[l] ?? 0) + 1;
    };
    walkInstrs(fn.body, (instr) => {
      switch (instr.k) {
        case "loadLocal":
          note(instr.src);
          break;
        case "storeLocal":
          note(instr.src);
          break;
        case "declareLocal":
          note(instr.init);
          break;
        case "binop":
          note(instr.lhs);
          note(instr.rhs);
          break;
        case "unop":
        case "convert":
        case "reinterpret":
        case "convertInt":
          note(instr.src);
          break;
        case "enumTag":
        case "loadField":
        case "loadPayload":
        case "drop":
        case "dropField":
          note(instr.local);
          break;
        case "storeField":
          note(instr.local);
          note(instr.src);
          break;
        case "call":
          if (
            (instr.addrLocal !== undefined || instr.addrNoIdx === true) &&
            instr.func.includes("_unchecked")
          ) {
            for (let i = 0; i < instr.args.length; i++) {
              if (i !== 1) note(instr.args[i]);
            }
          } else {
            for (const a of instr.args) note(a);
          }
          break;
        case "callIndirect":
          note(instr.callee);
          note(instr.slot);
          for (const a of instr.args) note(a);
          break;
        case "if":
        case "while":
        case "switch":
          note(instr.cond);
          break;
        case "return":
          note(instr.src);
          break;
        case "concatN":
          for (const p of instr.pieces) note(p);
          break;
        case "allocStruct":
          for (const f of instr.fields) note(f.src);
          break;
        case "allocEnum":
        case "enumInit":
          for (const p of instr.payloads) note(p.src);
          break;
        case "allocClosure":
          for (const c of instr.captures) note(c.src);
          break;
        case "allocDyn":
          note(instr.payload);
          break;
        default:
          break;
      }
    });
    return reads;
  };

  /**
   * Scalar dead-code elimination seeded at the rewritten sites: remove
   * write-once i32 non-heap producers whose read count fell to zero,
   * cascading through their operands. Only pure scalar kinds are removable —
   * no heap traffic, no control flow — so the RC balance domain is untouched.
   *
   * The cascade marks victims instead of splicing them out one by one: a
   * per-removal `indexOf` + `splice` costs the whole list per removal, and a
   * body with K dead instructions (an unrolled loop's folded index arithmetic)
   * pays K x list length. The fixpoint does not read list structure — its
   * inputs are the pre-computed read counts, the producers map and the local
   * types — so marking is decision-identical; each touched list is then
   * compacted once, preserving survivor order exactly as if the victims had
   * been spliced out in turn.
   */
  const dce = (): void => {
    const reads = computeReads();
    const removable = (instr: IrInstr): boolean => {
      if (instr.k === "const") return instr.wasm === "i32";
      if (instr.k === "loadLocal" || instr.k === "storeLocal") return true;
      return (
        instr.k === "binop" &&
        instr.wasm === "i32" &&
        instr.mask === undefined &&
        instr.span === undefined &&
        (instr.op === "add" || instr.op === "sub" || instr.op === "mul")
      );
    };
    const work: number[] = [];
    walkInstrs(fn.body, (instr) => {
      if (
        instr.k === "call" &&
        (instr.addrLocal !== undefined || instr.addrNoIdx === true) &&
        instr.func.includes("_unchecked")
      ) {
        const idx = instr.args[1];
        if (idx !== undefined) work.push(idx);
      }
    });
    const victims = new Set<IrInstr>();
    const victimLists = new Set<IrInstr[]>();
    while (work.length > 0) {
      const local = work.pop()!;
      if (counts[local] !== 1 || (reads[local] ?? 0) !== 0) continue;
      const ty = fn.locals[local];
      if (ty === undefined || ty.heap || ty.wasm !== "i32") continue;
      const prod = producers.get(local);
      if (prod === undefined || !removable(prod.instr)) continue;
      // The same index local can seed the work list twice (two unchecked
      // sites sharing it), and the reads of an already-removed victim's
      // destination stay at zero — the old per-removal splice answered the
      // second pop with the position scan's -1. The victim set is that same
      // once-only guard: the first pop added the victim and ran the feed
      // decrements, so a later pop must skip them.
      if (victims.has(prod.instr)) continue;
      victims.add(prod.instr);
      victimLists.add(prod.list);
      const feed = (l: number | undefined): void => {
        if (l === undefined) return;
        reads[l] = (reads[l] ?? 1) - 1;
        if (counts[l] === 1 && (reads[l] ?? 0) === 0) work.push(l);
      };
      if (prod.instr.k === "loadLocal" || prod.instr.k === "storeLocal") {
        feed(prod.instr.src);
      } else if (prod.instr.k === "binop") {
        feed(prod.instr.lhs);
        feed(prod.instr.rhs);
      }
    }
    for (const list of victimLists) {
      let w = 0;
      for (let r = 0; r < list.length; r++) {
        const instr = list[r]!;
        if (!victims.has(instr)) list[w++] = instr;
      }
      list.length = w;
    }
  };

  /**
   * Prologue/step placements recorded during the loop walk, landed after it
   * by `placeAll` (one rebuild per touched list). `at` is the position the
   * loop (or the induction's step write) held in `list` when it was scanned;
   * positions stay final until the walk ends because nothing writes any
   * instruction list while it runs.
   */
  const placements: { list: IrInstr[]; at: number; instrs: IrInstr[] }[] = [];

  /**
   * Process one loop. The walk below is post-order (innermost first), so a
   * site already annotated belongs to an inner loop's law and is skipped.
   *
   * `loopPos` is the loop's index in `list`, captured by the driver walk at
   * its visit, and it is still exact when the prologue records its placement:
   * between that visit and the end of the walk nothing writes any list (the
   * placements land only in `placeAll`, after the walk), so no placement
   * re-scans for its loop or memmoves the list per loop.
   */
  const processLoop = (
    loop: Extract<IrInstr, { k: "while" }>,
    list: IrInstr[],
    loopPos: number,
  ): void => {
    const written = new Set<number>();
    collectWrites(loop.condInstrs, written);
    collectWrites(loop.body, written);

    // -- induction recognition. ------------------------------------------------
    // Condition: straight-line loadLocal/const/binop(i32) with distinct
    // destinations, ending in `i < n` / `i <= n` (mirrored spellings
    // included), the induction side a plain load, nothing else writing the
    // induction inside the condition.
    const cond = loop.condInstrs;
    // The lowerer's straight-line form (loads/consts feeding the compare) or
    // the structured-SSA materializer's one-instruction direct-row compare —
    // the legalization dissolves the loads, so the compared slot IS the
    // induction's row.
    if (cond.length < 3 && cond.length !== 1) return;
    for (let p = 0; p < cond.length; p++) {
      const ins = cond[p]!;
      if (ins.k !== "loadLocal" && ins.k !== "const" && ins.k !== "binop") return;
      if (ins.k === "binop" && ins.wasm !== "i32") return;
      const w = writerOf(ins);
      if (w === undefined) continue;
      for (let q = 0; q < p; q++) {
        if (writerOf(cond[q]!) === w) return; // a reused destination
      }
    }
    const cmp = cond[cond.length - 1]!;
    if (
      cmp.k !== "binop" ||
      (cmp.op !== "lt" && cmp.op !== "le" && cmp.op !== "gt" && cmp.op !== "ge")
    ) {
      return;
    }
    const indSide = cmp.op === "lt" || cmp.op === "le" ? cmp.lhs : cmp.rhs;
    const boundSide = cmp.op === "lt" || cmp.op === "le" ? cmp.rhs : cmp.lhs;
    let ind = -1;
    if (cond.length === 1) {
      ind = indSide;
    } else {
      for (let p = 0; p < cond.length - 1; p++) {
        const ins = cond[p]!;
        if (writerOf(ins) === indSide) {
          if (ins.k !== "loadLocal") return;
          ind = ins.src;
        }
        if (writerOf(ins) === boundSide) break;
      }
    }
    if (ind < 0) return;
    for (let p = 0; p < cond.length - 1; p++) {
      if (writerOf(cond[p]!) === ind) return;
    }
    if (written.has(ind)) {
      // The step write below must be the induction's ONLY body write; it is
      // excluded from `written` here so the atom checks can share the set.
      written.delete(ind);
    }

    // Exactly one write to the induction in the body, never inside a nested
    // `while`; its containing list and position are recorded for the splice.
    // The whole body must be scanned even after the write is found — a
    // `continue` path duplicates the step (the lowerer re-emits it under the
    // jump's guard `if`), and a second write would advance the induction
    // without the register, desynchronizing the lockstep. The scan refuses
    // (the counting-loop proof may accept those duplicates; the register
    // cannot step twice). Driven by an explicit stack (the rc.ts WalkFrame
    // pattern): lowered match arms nest one `if` per arm and the recursive
    // form throws RangeError past ~6500 of them.
    let stepList: IrInstr[] | undefined;
    let stepPos = -1;
    let failed = false;
    const stepStack: { instrs: IrInstr[]; whileDepth: number }[] = [
      { instrs: loop.body, whileDepth: 0 },
    ];
    while (stepStack.length > 0 && !failed) {
      const fr = stepStack.pop()!;
      for (let p = 0; p < fr.instrs.length; p++) {
        const instr = fr.instrs[p]!;
        if (writerOf(instr) === ind) {
          if (fr.whileDepth > 0 || stepList !== undefined) {
            failed = true; // two writes, or one inside a nested while
            break;
          }
          stepList = fr.instrs;
          stepPos = p;
        }
        if (instr.k === "if") {
          stepStack.push(
            { instrs: instr.else, whileDepth: fr.whileDepth },
            { instrs: instr.then, whileDepth: fr.whileDepth },
          );
        } else if (instr.k === "switch") {
          // The match dispatch's arms, in arm order (LIFO pops case 0 first).
          stepStack.push({ instrs: instr.fallback, whileDepth: fr.whileDepth });
          for (let ci = instr.cases.length - 1; ci >= 0; ci--) {
            stepStack.push({ instrs: instr.cases[ci]!.body, whileDepth: fr.whileDepth });
          }
        } else if (instr.k === "while") {
          stepStack.push(
            { instrs: instr.body, whileDepth: fr.whileDepth + 1 },
            { instrs: instr.condInstrs, whileDepth: fr.whileDepth + 1 },
          );
        } else if (instr.k === "blockScope") {
          stepStack.push({ instrs: instr.body, whileDepth: fr.whileDepth });
        }
      }
    }
    if (failed || stepList === undefined) return;
    const stepWrite = stepList[stepPos]!;
    // The step write is the lowerer's storeLocal of a step temp, or the
    // structured-SSA materializer's direct store (the binop writes the
    // induction's slot itself, so it carries its own meaning).
    let stepBin: IrInstr | undefined;
    if (stepWrite.k === "storeLocal") {
      stepBin = counts[stepWrite.src] === 1 ? producers.get(stepWrite.src)?.instr : undefined;
    } else if (stepWrite.k === "binop") {
      stepBin = stepWrite;
    }
    if (
      stepBin?.k !== "binop" ||
      (stepBin.op !== "add" && stepBin.op !== "sub") ||
      stepBin.wasm !== "i32"
    ) {
      return;
    }
    const chaseConst = (local: number): number | undefined => {
      let node = local;
      for (let s = 0; s <= counts.length; s++) {
        const ins = counts[node] === 1 ? producers.get(node)?.instr : undefined;
        if (ins?.k === "const" && ins.wasm === "i32") {
          const v = Number(ins.value);
          return Number.isInteger(v) ? v : undefined;
        }
        if (ins?.k === "loadLocal") node = ins.src;
        else if (ins?.k === "declareLocal" && ins.init !== undefined) node = ins.init;
        else return undefined;
      }
      return undefined;
    };
    const chainsTo = (local: number, target: number): boolean => {
      let node = local;
      for (let s = 0; s <= counts.length; s++) {
        if (node === target) return true;
        const ins = counts[node] === 1 ? producers.get(node)?.instr : undefined;
        if (ins?.k === "loadLocal") node = ins.src;
        else if (ins?.k === "declareLocal" && ins.init !== undefined) node = ins.init;
        else if (ins?.k === "storeLocal") node = ins.src;
        else return false;
      }
      return false;
    };
    let stepC: number | undefined;
    if (chainsTo(stepBin.lhs, ind)) stepC = chaseConst(stepBin.rhs);
    else if (stepBin.op === "add" && chainsTo(stepBin.rhs, ind)) stepC = chaseConst(stepBin.lhs);
    if (stepC === undefined) return;
    const step = stepBin.op === "add" ? stepC : -stepC;
    if (step < 1 || step >= NUM_LIMIT) return;

    // The start: the last write to the induction in the entry list before the
    // loop; that write must DOMINATE the loop for its value local to be the
    // start. The entry list is scanned backwards, so nested lists are
    // invisible to it: any `if`/`while`/`blockScope` sitting between the found
    // write and the loop may rewrite the induction (a merge sort's main loop
    // advancing `l`/`r` before the drain loops reuses them) and hide the
    // fact from this scan, so its presence refuses the loop. The prologue
    // also re-reads the start form's atoms, and the induction's init write
    // snapshotted them earlier — a flat write to one of them in the same span
    // would desynchronize the two, so it refuses too.
    let initVal = -1;
    let initConst: number | undefined = undefined;
    let initPos = -1;
    for (let p = loopPos - 1; p >= 0; p--) {
      const ins = list[p]!;
      if (writerOf(ins) !== ind) continue;
      if (ins.k === "declareLocal") initVal = ins.init ?? -1;
      else if (ins.k === "storeLocal") initVal = ins.src;
      else if (ins.k === "loadLocal") initVal = ins.src;
      else if (ins.k === "const" && ins.wasm === "i32") initConst = Number(ins.value);
      initPos = p;
      break;
    }
    // The start's spellings, per the bounds pass's init law: a value local
    // (declare/store/copy), or the lowerer's direct spellings for `for` —
    // `const 0` straight into the cursor (`for v in coll`) and the start
    // temp's copy (`for i in a..b`). A constant start has no atoms, so the
    // loop-invariance demands below hold vacuously and no prologue term
    // reads anything; the copy spelling resolves through the value local's
    // write-once chain exactly like the declare spelling.
    let initForm: Form | undefined;
    if (initConst !== undefined) {
      if (!Number.isInteger(initConst)) return;
      initForm = { atoms: new Map(), c: initConst };
    } else {
      if (initVal < 0 || initVal === ind || counts[initVal] !== 1) return;
      const initTy = fn.locals[initVal];
      if (initTy === undefined || initTy.heap || initTy.wasm !== "i32") return;
      initForm = resolve(initVal, ind, 0);
    }
    if (initForm === undefined || initForm.atoms.has(ind)) return;
    // Domination span: from the start value's own creation (the write-once
    // copy the induction snapped up — earlier than the induction's declare
    // when the chain runs through temps) up to the loop. Flat only, and no
    // rewrite of any atom the start form reads.
    const snapAtoms = new Set<number>(initForm.atoms.keys());
    {
      const prod = producers.get(initVal);
      // The span starts at the start value's own write when that write sits
      // in this list. `initVal` is write-once (the producers map only holds
      // write-once locals), so the first instruction at or before `initPos`
      // writing it IS the producer — def precedes use within a flat list, so
      // the walk crosses only the span this check is about, never the whole
      // prefix (the old whole-prefix `indexOf` per processed loop is what
      // made many-loop bodies quadratic). If the walk somehow finds nothing,
      // the structural assumption is broken; fall back to the exact scan the
      // old code ran rather than guess a span.
      let start = initPos;
      if (prod !== undefined && prod.list === list) {
        let found = -1;
        for (let p = initPos - 1; p >= 0; p--) {
          if (writerOf(list[p]!) === initVal) {
            found = p;
            break;
          }
        }
        if (found >= 0) start = found + 1;
        else start = list.indexOf(prod.instr) + 1;
      }
      for (let p = start; p < loopPos; p++) {
        const ins = list[p]!;
        if (ins.k === "if" || ins.k === "while" || ins.k === "switch" || ins.k === "blockScope") return;
        if (snapAtoms.size === 0) continue;
        const w = writerOf(ins);
        if (w !== undefined && snapAtoms.has(w)) return;
      }
    }

    // -- sites. ----------------------------------------------------------------
    const sites: Extract<IrInstr, { k: "call" }>[] = [];
    /** Every instruction list nested inside this loop (its own two included). */
    const innerLists = new Set<IrInstr[]>();
    const collect = (instrs: IrInstr[]): void => {
      walkInstrs(instrs, (instr, list) => {
        innerLists.add(list);
        if (
          instr.k === "call" &&
          instr.hoistedPtr !== undefined &&
          instr.addrLocal === undefined &&
          // A statically folded site's address is finished (the constant-index
          // fold above): no register applies to it.
          instr.addrNoIdx !== true
        ) {
          sites.push(instr);
        }
      });
    };
    collect(loop.condInstrs);
    collect(loop.body);
    if (sites.length === 0) return;
    // A copy producer outside `innerLists` executed once, before the loop, so
    // the local it wrote is a frozen snapshot of whatever its chain read; a
    // copy inside the loop re-reads its source every iteration and stays live.
    const ctx: ResolveCtx = { innerLists };

    /** Site groups this loop builds one register for, keyed by pointer +
     *  scaled form; the anchor constant (the group's minimum) rides along
     *  for the per-site memarg offsets. */
    const groups = new Map<string, { ptrL: number; terms: { coef: number; local: number }[]; delta: number; konst: number; sites: { site: Extract<IrInstr, { k: "call" }>; konst: number }[] }>();
    /** Deferred step splices, in creation order (each lands 2 slots later). */
    const steps: { addr: number; delta: number }[] = [];

    for (const site of sites) {
      const stride = strideOf(site.func);
      if (stride === undefined || site.args.length < 2) continue;
      const ptrL = site.hoistedPtr!;
      if (fn.locals[ptrL]?.wasm !== "i32") continue;
      // The register inherits the pointer word's freshness from the hoist's
      // own proof — and the hoist claimed this site for whichever loop placed
      // the header loads, which can be an INNER loop (an inner scan claims
      // first, and an inner pass whose index is independent of the inner
      // induction — m = 0 — leaves the site un-annotated for this walk). When
      // that loadField sits inside THIS loop, the prologue's read would run
      // before the word exists and the word is re-derived every iteration, so
      // this loop must refuse the site; the hoist's per-access header load
      // stays.
      const ptrProd = producers.get(ptrL);
      if (ptrProd === undefined || innerLists.has(ptrProd.list)) continue;
      const form = resolve(site.args[1]!, ind, 0, ctx);
      if (form === undefined) continue;
      const m = form.atoms.get(ind) ?? 0;
      const atoms = new Map(form.atoms);
      atoms.delete(ind);
      if (m === 0) continue; // index independent of the induction: no gain
      // Every remaining atom — of the index form and of the start form — must
      // be loop-invariant: the prologue reads it once, before the loop, and
      // the per-access arithmetic would have re-read the same value.
      let ok = true;
      for (const atom of atoms.keys()) {
        if (written.has(atom)) {
          ok = false;
          break;
        }
      }
      for (const atom of initForm.atoms.keys()) {
        if (!ok || written.has(atom)) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;

      // The scaled offset: offset = Σ(coef * local) + const. Every constant
      // is checked against the i32 encoding before anything is emitted.
      const terms: { coef: number; local: number }[] = [];
      const scaleInto = (coef: number, local: number): void => {
        const s = coef * stride;
        if (Math.abs(s) >= NUM_LIMIT) {
          ok = false;
          return;
        }
        if (s !== 0) terms.push({ coef: s, local });
      };
      for (const [atom, coef] of atoms) scaleInto(coef, atom);
      for (const [atom, coef] of initForm.atoms) scaleInto(m * coef, atom);
      const kcRaw = (m * initForm.c + form.c) * stride;
      const deltaRaw = m * step * stride;
      if (
        !ok ||
        Math.abs(kcRaw) >= NUM_LIMIT ||
        Math.abs(deltaRaw) >= NUM_LIMIT ||
        deltaRaw === 0
      ) {
        continue;
      }

      // Same-form sites on the same receiver share one register: the group
      // key carries the pointer, the step and the scaled terms but NOT the
      // constant part. A site whose form equals the group's shared form plus
      // a pure constant folds the delta into the load/store's memarg offset
      // (ir.ts `addrOffset`) — one walker moves where two did. The group's
      // register is anchored at the SMALLEST constant in the group, so every
      // member's offset is non-negative and small: a memarg offset is an
      // unsigned u32 the engine adds to the address WITHOUT 2^32 wraparound
      // (a wrapped-negative offset would read ~4 GiB ahead and trap), while
      // a small positive one addresses exactly the site's element. The
      // shapes were all checked against NUM_LIMIT, so the deltas are small.
      const key =
        `${ptrL}|${deltaRaw}|` +
        terms
          .map((t) => `${t.local}:${t.coef}`)
          .sort()
          .join(",");
      let group = groups.get(key);
      if (group === undefined) {
        group = { ptrL, terms, delta: deltaRaw, konst: kcRaw, sites: [] };
        groups.set(key, group);
      } else if (kcRaw < group.konst) {
        group.konst = kcRaw;
      }
      group.sites.push({ site, konst: kcRaw });
    }

    // One register per group: the prologue builds the anchor's constant part,
    // and each site's memarg carries its own non-negative delta from it.
    // Every prologue lands immediately before the loop, in group order, so
    // the placements record once per loop (at the captured loopPos) and
    // `placeAll` lands them with one rebuild — the same layout the old
    // per-group `list.indexOf(loop)` + `splice` produced, without re-scanning
    // for the loop or memmoving the list tail per register group or per loop.
    const placed: IrInstr[] = [];
    for (const group of groups.values()) {
      const { ptrL, terms, delta, konst } = group;
      const addr = newLocal("$sr.addr", false);
      // Scratch temps fold onto the operand stack like the lowerer's (the
      // registers themselves are multi-write and immune either way).
      const prologue: IrInstr[] = [];
      let acc = -1;
      const combine = (t: number): void => {
        if (acc < 0) {
          acc = t;
        } else {
          const dst = newLocal("$sr.t", true);
          prologue.push({ k: "binop", dst, op: "add", wasm: "i32", lhs: acc, rhs: t });
          acc = dst;
        }
      };
      for (const t of terms) {
        if (t.coef === 1) {
          combine(t.local);
          continue;
        }
        const cL = newLocal("$sr.c", true);
        const vL = newLocal("$sr.t", true);
        const mL = newLocal("$sr.t", true);
        prologue.push({ k: "const", dst: cL, wasm: "i32", value: t.coef });
        prologue.push({ k: "loadLocal", dst: vL, src: t.local, wasm: "i32" });
        prologue.push({ k: "binop", dst: mL, op: "mul", wasm: "i32", lhs: vL, rhs: cL });
        combine(mL);
      }
      if (konst !== 0) {
        const cL = newLocal("$sr.c", true);
        prologue.push({ k: "const", dst: cL, wasm: "i32", value: konst });
        combine(cL);
      }
      if (acc < 0) {
        // Zero offset: the register starts at the data pointer itself.
        prologue.push({ k: "loadLocal", dst: addr, src: ptrL, wasm: "i32" });
      } else {
        prologue.push({ k: "binop", dst: addr, op: "add", wasm: "i32", lhs: ptrL, rhs: acc });
      }
      // The step's delta constant lives with the prologue; the step splice
      // reads it once per iteration.
      const dL = newLocal("$sr.d", true);
      prologue.push({ k: "const", dst: dL, wasm: "i32", value: delta });
      placed.push(...prologue);
      steps.push({ addr, delta: dL });
      for (const { site, konst: siteKonst } of group.sites) {
        site.addrLocal = addr;
        const off = siteKonst - konst;
        if (off !== 0) site.addrOffset = off;
      }
    }
    if (placed.length > 0) placements.push({ list, at: loopPos, instrs: placed });

    // The step pairs land right after the induction's step write, in step
    // order — recorded like the prologues and placed by `placeAll`.
    if (steps.length > 0) {
      const stepPlaced: IrInstr[] = [];
      for (const sp of steps) {
        const tmp = newLocal("$sr.t", true);
        stepPlaced.push(
          {
            k: "binop",
            dst: tmp,
            op: "add",
            wasm: "i32",
            lhs: sp.addr,
            rhs: sp.delta,
          },
          { k: "storeLocal", dst: sp.addr, src: tmp, wasm: "i32" },
        );
      }
      placements.push({ list: stepList, at: stepPos + 1, instrs: stepPlaced });
    }
  };

  /**
   * Land every recorded placement: per touched list, one rebuild that
   * splices each placement in at its captured position — the exact layout
   * per-placement splicing produced, in one pass over the list instead of
   * one whole-list splice per placement (a body with K register loops paid
   * K x list-length element moves). Placement positions are walk-time
   * positions of lists the walk never mutates, so they compose directly:
   * siblings in one list were recorded left-to-right, and the placements
   * inserted for INNER loops name lists nested inside the processed loop's
   * body, disjoint from any containing list.
   */
  const placeAll = (): void => {
    if (placements.length === 0) return;
    const byList = new Map<IrInstr[], { at: number; instrs: IrInstr[] }[]>();
    for (const pl of placements) {
      let entries = byList.get(pl.list);
      if (entries === undefined) {
        entries = [];
        byList.set(pl.list, entries);
      }
      entries.push(pl);
    }
    for (const [list, entries] of byList) {
      entries.sort((a, b) => a.at - b.at);
      const result: IrInstr[] = [];
      let cursor = 0;
      for (const pl of entries) {
        for (let i = cursor; i < pl.at; i++) result.push(list[i]!);
        for (const ins of pl.instrs) result.push(ins);
        cursor = pl.at;
      }
      for (let i = cursor; i < list.length; i++) result.push(list[i]!);
      for (let i = 0; i < result.length; i++) list[i] = result[i]!;
      list.length = result.length;
    }
  };

  // Loops innermost-first: an inner loop claims its sites before the outer
  // walk reaches them, mirroring the hoist pass's claiming order.

  // Static constant-index sites, whole function, before the loop walk: an
  // index that resolves to a single constant makes the site's whole address
  // (pointer + index * stride) a compile-time constant — folded into the
  // load/store's memarg offset, with the index leaving the address entirely
  // (`addrNoIdx`; a checked site keeps its index operand for the check and
  // trap record). This is the straight-line shape the full unroll produces
  // (32 constant-index coefficient sites in fir's MAC loop) and the
  // shape a literal `a.get(3)` lowers to everywhere. The register walk
  // skips these sites — their address is finished, and no register can
  // improve a constant. The offset window is the same law the group
  // anchor uses: the memarg addition is unsigned and must name the site's
  // element, so a negative or oversized fold keeps the arithmetic.
  walkInstrs(fn.body, (instr) => {
    if (instr.k !== "call" || instr.addrLocal !== undefined || instr.addrNoIdx === true) return;
    if (instr.args.length < 2 || instr.args[1] === undefined) return;
    const stride = strideOf(instr.func);
    if (stride === undefined) return;
    const form = resolve(instr.args[1]!, -1, 0);
    if (form === undefined || form.atoms.size !== 0) return;
    const off = form.c * stride + (instr.addrOffset ?? 0);
    if (off < 0 || off >= NUM_LIMIT) return;
    instr.addrOffset = off;
    instr.addrNoIdx = true;
  });

  type Frame =
    | { instrs: IrInstr[]; i: number }
    | { process: Extract<IrInstr, { k: "while" }>; list: IrInstr[]; pos: number };
  const stack: Frame[] = [{ instrs: fn.body, i: 0 }];
  while (stack.length > 0) {
    const fr = stack[stack.length - 1]!;
    if ("process" in fr) {
      stack.pop();
      processLoop(fr.process, fr.list, fr.pos);
      continue;
    }
    if (fr.i >= fr.instrs.length) {
      stack.pop();
      continue;
    }
    const pos = fr.i;
    fr.i++;
    const instr = fr.instrs[pos]!;
    if (instr.k === "while") {
      // `pos` is the loop's index at visit time; the processing frame defers
      // until the loop's cond/body sub-walks finish. The walk itself never
      // writes any list (processLoop only records placements), so `pos` is
      // still the loop's index when processLoop runs — and stays exact until
      // placeAll lands the recorded placements after the walk.
      stack.push({ process: instr, list: fr.instrs, pos });
      stack.push({ instrs: instr.condInstrs, i: 0 }, { instrs: instr.body, i: 0 });
    } else if (instr.k === "if") {
      stack.push({ instrs: instr.then, i: 0 }, { instrs: instr.else, i: 0 });
    } else if (instr.k === "switch") {
      stack.push({ instrs: instr.fallback, i: 0 });
      for (let ci = instr.cases.length - 1; ci >= 0; ci--) stack.push({ instrs: instr.cases[ci]!.body, i: 0 });
    } else if (instr.k === "blockScope") {
      stack.push({ instrs: instr.body, i: 0 });
    }
  }

  placeAll();
  dce();
}

interface Producer {
  instr: IrInstr;
  list: IrInstr[];
}
