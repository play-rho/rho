/**
 * Loop-invariant hoisting of element-access operands.
 *
 * The emitter inlines every element access into an in-place load or store,
 * but the inlined shape still reads the receiver's length (+12) and data
 * pointer (+20) from the object header on every access. Engines do no LICM
 * over wasm memory accesses (any load may alias any store), so a tight loop
 * like a FIR inner tap or a luma row pays two dependent L1 loads per access
 * just to re-read words that cannot change. This pass hoists them: for every
 * `while` whose body provably executes no header-mutating instruction, it
 * loads each accessed receiver's length and data pointer once before the
 * loop into fresh i32 locals and annotates the access sites, which the
 * emitter then reads instead of the header.
 *
 * The proof is the same by-exhaustiveness strictness `bounds.ts` uses, and
 * it is about headers only, which makes aliasing irrelevant: the claim is
 * "no instruction inside the loop can write +12 or +20 of ANY object", so no
 * alias tracking is needed. Header words are written by exactly one thing —
 * the structural helpers (push/pop/insert and their kin); loads and stores
 * of elements, in bounds or (within the sandbox) out, write no header. The
 * scan therefore allows only
 *
 *   - element get/set/len calls on array/bytes receivers (`rho_array_*`,
 *     `rho_bytes_*`, all `_b`/`_unchecked` spellings) EXCEPT the unchecked
 *     sets: a checked set writes element data, never a header; a bounds.ts
 *     renamed set writes proven in-bounds data; but the user-facing
 *     `setUnchecked` builtin lowers to the same `*_unchecked` name with an
 *     UNPROVEN index, and a wild unchecked store can land on any header in
 *     memory — so any unchecked set rejects the loop. Unchecked gets stay:
 *     a load cannot clobber anything;
 *   - plain scalar computation and control flow (const/load/store, binops,
 *     casts, field and payload reads, nested if/while/blockScope, break and
 *     continue), plus `dup`/`drop`/`dupReg` RC traffic — a dropped alias can
 *     never kill the hoisted receiver while its own local still holds a
 *     reference, and a moved-out receiver (a store consuming it) leaves the
 *     object alive with the hoisted words still naming its header.
 *
 * Every call outside the set (a user function could push through an alias;
 * an indirect call could do anything), every allocation-shape instruction
 * and every struct field store rejects the whole loop — allocations are in
 * fact header-neutral (a fresh object has no aliases), but the win does not
 * need them and the strictness is free. Per receiver the pass also demands:
 * the receiver local is never written or dropped inside the loop (the hoist
 * reads the local once at loop entry, so the object must stay pinned), and
 * every site on it is borrowed-receiver (`borrowRecv`, set by rc-insert) —
 * an owned site drops the receiver inside the loop, and a hoisted pointer
 * read past that drop is use-after-free.
 *
 * Correctness of the values is what makes the transform observation-free:
 * the hoisted words equal what a per-access load would have read on every
 * iteration, so results are bit-identical and a failing bounds check reports
 * the same index, length and source offset as before. The two extra loads
 * run even when the loop body never does (a read from a live object's
 * header is inert); the hoisted locals are non-temporaries, so the local
 * cleanup planner leaves them alone. Runs after rc-insert (it reads
 * `borrowRecv`) and before the balance verifier, which sees only the two
 * plain non-heap `loadField` reads per receiver and stays balanced.
 */

import { IrFunc, IrInstr, IrLocal, IrModule } from "./ir.js";

/** Element-access helpers whose call can never write an object header. */
const HEADER_NEUTRAL: ReadonlySet<string> = new Set(
  [
    "rho_array_get",
    "rho_array_get8",
    "rho_array_get8f",
    "rho_array_get1",
    "rho_array_set",
    "rho_array_set8",
    "rho_array_set8f",
    "rho_array_set1",
    "rho_bytes_get",
    "rho_bytes_set",
    "rho_array_len",
    "rho_bytes_len",
    // SIMD window loads/stores (std/simd): the same no-header-write law as
    // the scalar accesses, so their length/pointer operands hoist too.
    "rho_simd_load_f32x4",
    "rho_simd_store_f32x4",
    "rho_simd_load_i32x4",
    "rho_simd_store_i32x4",
    "rho_simd_bytes_load_f32x4",
    "rho_simd_bytes_store_f32x4",
    "rho_simd_bytes_load_i32x4",
    "rho_simd_bytes_store_i32x4",
  ].flatMap((base) => [base, `${base}_b`, `${base}_unchecked`, `${base}_unchecked_b`]),
);

type RhoType = IrLocal["type"];

const I32_TYPE: RhoType = { kind: "prim", name: "i32", wasm: "i32", heap: false };

/** One loop's scan result: the access sites and every local they pin. */
interface LoopScan {
  /** Element-access calls, with the receiver local they read. */
  sites: { instr: Extract<IrInstr, { k: "call" }>; recv: number }[];
  /** Locals stored or declared inside the loop (receiver candidates die). */
  written: Set<number>;
  /** Locals an rc `drop` releases inside the loop. */
  dropped: Set<number>;
  /** False when any instruction outside the allow-list appeared. */
  clean: boolean;
}

/**
 * Depth-first scan of one loop's condition and body. Control flow recurses;
 * every non-recursed instruction kind must be on the allow-list or the loop
 * is rejected as a whole — there is no per-site fall-back to the old shape,
 * because a rejected instruction could be the one that mutates a header.
 */
function scanLoop(instrs: IrInstr[], scan: LoopScan, userFns: Set<string>): void {
  const stack = [...instrs];
  while (stack.length > 0 && scan.clean) {
    const instr = stack.pop()!;
    // Every instruction that defines a destination writes that local inside
    // the loop. `storeLocal`/`declareLocal` name the statement-level writes,
    // but the compound index form's receiver temp (`a[i] += v` lowers the
    // receiver to a `dup` into a fresh temp inside the loop) and every other
    // expression temp also come alive here — a receiver written by ANY
    // instruction of the loop is loop-variant and must not have its header
    // words read before the loop.
    if ("dst" in instr && typeof instr.dst === "number") {
      scan.written.add(instr.dst);
    }
    switch (instr.k) {
      case "call":
        // An unchecked set carries an unproven index (the user-facing
        // `setUnchecked` builtin lowers to the same name a bounds.ts rename
        // produces), and a wild store can clobber any header in memory — the
        // one element-access shape the header-neutrality argument cannot
        // cover. A bounds.ts-renamed set (`elided`) is different: its index
        // is PROVEN in bounds, so the store lands on element data exactly
        // like a checked set, and the loop qualifies. Everything else in
        // HEADER_NEUTRAL only reads or writes element data.
        if (
          HEADER_NEUTRAL.has(instr.func) &&
          !userFns.has(instr.func) &&
          !(
            instr.func.includes("_unchecked") &&
            instr.func.includes("set") &&
            instr.elided !== true
          ) &&
          instr.args.length > 0
        ) {
          scan.sites.push({ instr, recv: instr.args[0]! });
        } else {
          scan.clean = false;
        }
        break;
      case "storeLocal":
        scan.written.add(instr.dst);
        break;
      case "declareLocal":
        scan.written.add(instr.local);
        break;
      case "drop":
        scan.dropped.add(instr.local);
        break;
      case "if":
        stack.push(...instr.then, ...instr.else);
        break;
      case "while":
        stack.push(...instr.condInstrs, ...instr.body);
        break;
      case "blockScope":
        stack.push(...instr.body);
        break;
      // Everything else must be header-neutral by construction: scalar
      // arithmetic and casts touch only wasm locals; `dup`/`dupReg` bump a
      // refcount; reads (field, payload, tag, static string) consume nothing;
      // return/brk/continue/unreachable/leaveBlock only move control.
      case "const":
      case "loadStaticString":
      case "loadLocal":
      case "dup":
      case "binop":
      case "unop":
      case "convert":
      case "convertInt":
      case "reinterpret":
      case "enumTag":
      case "loadField":
      case "loadPayload":
      case "dupReg":
      case "return":
      case "brk":
      case "continue":
      case "unreachable":
      case "leaveBlock":
        break;
      default:
        // callIndirect, alloc*, concatN, storeField, dropField: rejected.
        scan.clean = false;
        break;
    }
  }
}

/** Shape-derived needs: does the site read the length word? the data pointer? */
function readsLen(func: string): boolean {
  // A checked access compares against the length; a `len` site returns it.
  // Unchecked get/set sites never touch it.
  return !func.includes("_unchecked") || func.includes("_len");
}

function readsPtr(func: string): boolean {
  // `len` sites (and their `_b` twins) read only the count at +12.
  return !func.includes("_len");
}

export function hoistInvariantAccess(module: IrModule): void {
  // A user function sharing a helper's name would make the scan treat a
  // mutating call as a header-neutral read; such a module is not hoisted.
  const userFns = new Set(module.funcs.map((fn) => fn.name));
  for (const fn of module.funcs) {
    /**
     * The walk is post-order on loops: an outer `while` is processed after
     * its children, so a site nested in an inner qualifying loop is claimed
     * by the innermost enclosing loop and the outer scan skips it. Claiming
     * from the innermost side is pure economy (either loop's pair would be
     * correct — the words are invariant across both), but the outer pair
     * would sit dead for the sites the inner loop owns. The splice of an
     * outer prologue happens after its children were scanned, and children
     * hold their own instruction arrays, so the insertion never disturbs a
     * pending frame; the parent list's walk index is already past `pos`.
     */
    type Frame =
      | { instrs: IrInstr[]; i: number }
      | { process: Extract<IrInstr, { k: "while" }>; list: IrInstr[]; pos: number };
    const stack: Frame[] = [{ instrs: fn.body, i: 0 }];
    while (stack.length > 0) {
      const fr = stack[stack.length - 1]!;
      if ("process" in fr) {
        stack.pop();
        hoistLoop(fn, fr.process, fr.list, fr.pos, userFns);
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
        stack.push({ process: instr, list: fr.instrs, pos });
        stack.push({ instrs: instr.condInstrs, i: 0 }, { instrs: instr.body, i: 0 });
      } else if (instr.k === "if") {
        stack.push({ instrs: instr.then, i: 0 }, { instrs: instr.else, i: 0 });
      } else if (instr.k === "blockScope") {
        stack.push({ instrs: instr.body, i: 0 });
      }
    }
  }
}

/**
 * Hoist one loop's invariant access operands, splicing the prologue loads
 * before the loop in its parent list. Sites an inner loop already claimed
 * (they carry hoisted operands) are skipped here.
 */
function hoistLoop(
  fn: IrFunc,
  loop: Extract<IrInstr, { k: "while" }>,
  list: IrInstr[],
  pos: number,
  userFns: Set<string>,
): void {
  const scan: LoopScan = { sites: [], written: new Set(), dropped: new Set(), clean: true };
  scanLoop(loop.condInstrs, scan, userFns);
  scanLoop(loop.body, scan, userFns);
  if (!scan.clean) return;

  // Group the sites per receiver and keep the locals that qualify: never
  // written or dropped inside the loop, a heap object with a wasm slot,
  // borrowed at every access (no per-access receiver drop), and not already
  // claimed by an enclosing-of-it inner loop's hoist.
  const byRecv = new Map<number, Extract<IrInstr, { k: "call" }>[]>();
  for (const { instr: site, recv } of scan.sites) {
    if (site.hoistedLen !== undefined || site.hoistedPtr !== undefined) continue;
    if (scan.written.has(recv) || scan.dropped.has(recv)) continue;
    const local = fn.locals[recv];
    if (local === undefined || !local.heap || local.wasm === "none") continue;
    if (site.borrowRecv !== true) continue;
    let sites = byRecv.get(recv);
    if (sites === undefined) byRecv.set(recv, (sites = []));
    sites.push(site);
  }

  const prologue: IrInstr[] = [];
  for (const [recv, sites] of byRecv) {
    const needsLen = sites.some((s) => readsLen(s.func));
    const needsPtr = sites.some((s) => readsPtr(s.func));
    const hoisted: { len?: number; ptr?: number } = {};
    const newTemp = (offset: number): number => {
      const temp: IrLocal = {
        index: fn.locals.length,
        type: I32_TYPE,
        wasm: "i32",
        heap: false,
        isParam: false,
        // Not a temporary to the cleanup planner: a hoisted word is read by
        // every access on the receiver in the loop, and the fold rule
        // (written once, read once, next instruction) must never merge it.
        isTemp: false,
      };
      fn.locals.push(temp);
      prologue.push({ k: "loadField", dst: temp.index, local: recv, offset, wasm: "i32", heap: false });
      return temp.index;
    };
    // Length first: the bounds-check hot path compares against it.
    if (needsLen) hoisted.len = newTemp(12);
    if (needsPtr) hoisted.ptr = newTemp(20);
    for (const s of sites) {
      if (hoisted.len !== undefined) s.hoistedLen = hoisted.len;
      if (hoisted.ptr !== undefined) s.hoistedPtr = hoisted.ptr;
    }
  }
  if (prologue.length > 0) list.splice(pos, 0, ...prologue);
}
