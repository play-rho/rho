// The lowering pass, slice and index expressions and their assignment targets.

import {
  AssignStmt,
  IndexExpr,
  IndexTarget,
  RangeExpr,
  SliceExpr,
} from "../ast.js";
import type { Span } from "../span.js";
import {
  IrArgConv,
  IrInstr,
  IrLocal,
  TRAP_KIND_INDEX_OOB,
  TRAP_KIND_INVARIANT,
} from "../ir.js";
import {
  FixArrayType,
  FnSignature,
  RhoType,
  SliceType,
  WasmVal,
  isFixArray,
  isHeap,
  isSlice,
  valueStructFieldSpan,
  valueStructMembers,
  wasmOf,
} from "../types.js";
import { fixAccessAligned, fixArrayHelperName, fixSlotMembers, groupArrayLayout } from "../grouparray.js";
import { unboxedArrayElem, unboxedHelperName,
  I32_TYPE,
  arrayElemSuffix,
  fixArrayElementStride,
  guardedGroupElemMask,
  irOpForCompoundAssign,
  isByteType,
  isStringType,
  narrowLawOf,
} from "./shared.js";
import type { LowererCtor } from "./core.js";

export function WithIndexing<TBase extends LowererCtor>(Base: TBase) {
return class extends Base {

  /**
   * The walk-entry invariant check (the record's range law, the trap rows):
   * the range value's walk raises the library invariant trap — kind 14, the
   * std/trap entry's closed set — when the endpoints' flags say either is
   * unset, or the step is zero, or the step is i32's minimum (its negation
   * would overflow the reversed walk). Every site that pulls the walk emits
   * this once before the first pull, the record carrying the range's flags
   * word and step word and the site naming the user's spelling (the `for`
   * header's iterable, the direct `next` call). A bad range never walks.
   */
  emitRangeWalkInvariantCheck(recv: IrLocal, span: Span): void {
    const flagsT = this.newTemp(I32_TYPE, "rangeWalkFlags");
    this.emit({ k: "groupGet", dst: flagsT.index, src: recv.index, member: 3, wasm: "i32" });
    const stepT = this.newTemp(I32_TYPE, "rangeWalkStep");
    this.emit({ k: "groupGet", dst: stepT.index, src: recv.index, member: 2, wasm: "i32" });
    const maskT = this.newTemp(I32_TYPE, "rangeWalkMask");
    this.emit({ k: "binop", dst: maskT.index, op: "and", wasm: "i32", lhs: flagsT.index, rhs: this.emitConstI32(3, "rangeWalkBits").index });
    const unsetT = this.newTemp(I32_TYPE, "rangeWalkUnset");
    this.emit({ k: "binop", dst: unsetT.index, op: "ne", wasm: "i32", lhs: maskT.index, rhs: this.emitConstI32(3, "rangeWalkSet").index });
    const zeroT = this.newTemp(I32_TYPE, "rangeWalkZero");
    this.emit({ k: "binop", dst: zeroT.index, op: "eq", wasm: "i32", lhs: stepT.index, rhs: this.emitConstI32(0, "rangeWalkZeroC").index });
    const minT = this.newTemp(I32_TYPE, "rangeWalkMin");
    this.emit({ k: "binop", dst: minT.index, op: "eq", wasm: "i32", lhs: stepT.index, rhs: this.emitConstI32(-2147483648, "rangeWalkMinC").index });
    const badLow = this.newTemp(I32_TYPE, "rangeWalkBad1");
    this.emit({ k: "binop", dst: badLow.index, op: "or", wasm: "i32", lhs: unsetT.index, rhs: zeroT.index });
    const badT = this.newTemp(I32_TYPE, "rangeWalkBad");
    this.emit({ k: "binop", dst: badT.index, op: "or", wasm: "i32", lhs: badLow.index, rhs: minT.index });
    this.emit({
      k: "if",
      cond: badT.index,
      then: [
        {
          k: "call",
          func: "__rho_trap",
          args: [
            this.emitConstI32(TRAP_KIND_INVARIANT, "rangeWalk.kind").index,
            flagsT.index,
            stepT.index,
            this.emitConstI32(0, "rangeWalk.noC").index,
            this.emitConstI32(span.start, "rangeWalk.site").index,
            this.emitConstI32(0, "rangeWalk.noMsg").index,
          ],
        },
      ],
      else: [],
    });
  }

  /**
   * `xs[start..end]`: the borrowing view, assembled as three scalar words.
   * The bounds evaluate first, in written order (they may read the source
   * binding), then the source words: over an `Array`/`Bytes` binding the
   * owner word is a BORROWED read (`loadLocal borrow` — no dup, the binding
   * keeps its owned reference and rc-insert drops it exactly once at scope
   * end) and the source length is the header load at +12; over a field path
   * (`img.data[a..b]`) the owner word is the BORROWED field chain the same
   * way (the view roots at the OWNER object — the field slot keeps its
   * reference while the checker's freeze holds), with the length read
   * through the borrowed pointer; over a slice source the three words are
   * `groupGet` copies and the source length is the view's own window. The
   * bounds law traps with the kind-1 record (index = start, length = the
   * source's length, the site's offset) unless `0 <= start <= end <= len` —
   * never clamps. A re-slice's start adds the source view's start, so
   * `s[a..b]` views the root region's window `[base + a, base + b)`.
   */
  lowerSliceExpr(expr: SliceExpr, dst: IrLocal | undefined): void {
    // The overload reading (the Slice-position law's bracket range on an
    // `impl Index` type, single spelling and multi-axis list alike — the
    // list rides `userIndexCalls`): the checker synthesized the `get` call
    // and this lowers it exactly as a written call lowers.
    const userCall = this.check.userSliceIndexCalls.get(expr);
    if (userCall !== undefined) {
      this.lowerCall(userCall, dst);
      return;
    }
    const srcType = this.typeOf(expr.object);
    if (srcType.kind !== "array" && srcType.kind !== "bytes" && !isSlice(srcType)) {
      // Checker refused; evaluate for effect.
      this.evalExpr(expr.object, undefined);
      if (expr.start !== undefined) this.evalExpr(expr.start, undefined);
      if (expr.end !== undefined) this.evalExpr(expr.end, undefined);
      return;
    }
    // The open bounds resolve before the walk (the record's open-end law):
    // an unset start is the constant 0, an unset end the source's length —
    // the length temp the lowering reads below anyway, so an open slice
    // allocates nothing and lowers nothing the two-bound spelling would
    // not.
    let startT: IrLocal | undefined;
    if (expr.start !== undefined) {
      startT = this.evalToTemp(expr.start, "sliceStart");
    } else {
      startT = this.emitConstI32(0, "sliceOpenStart");
    }
    let endT: IrLocal | undefined;
    if (expr.end !== undefined) {
      endT = this.evalToTemp(expr.end, "sliceEnd");
    }
    if (startT === undefined) return;

    let ownerT: IrLocal | undefined;
    let srcLenT: IrLocal | undefined;
    let baseT: IrLocal | undefined; // a re-slice adds the source view's start
    if (endT === undefined) {
      // The open end: the source's length, read once below — the same word
      // the bounds check consumes.
      endT = this.newTemp(I32_TYPE, "sliceOpenEnd");
    }
    if (isSlice(srcType)) {
      const src = this.evalToTemp(expr.object, "sliceSrc");
      if (src === undefined) return;
      ownerT = this.newTemp(I32_TYPE, "sliceOwner");
      this.emit({ k: "groupGet", dst: ownerT.index, src: src.index, member: 0, wasm: "i32" });
      baseT = this.newTemp(I32_TYPE, "sliceBase");
      this.emit({ k: "groupGet", dst: baseT.index, src: src.index, member: 1, wasm: "i32" });
      srcLenT = this.newTemp(I32_TYPE, "sliceSrcLen");
      this.emit({ k: "groupGet", dst: srcLenT.index, src: src.index, member: 2, wasm: "i32" });
    } else if (expr.object.kind === "IdentExpr") {
      const srcLocal = this.lookupLocal(expr.object.name);
      if (srcLocal === undefined) return;
      // The owner word: the binding's reference, borrowed (no dup) — the
      // view rides the binding's own ownership to its scope end.
      ownerT = this.newTemp(I32_TYPE, "sliceOwner");
      this.emit({ k: "loadLocal", dst: ownerT.index, src: srcLocal.index, wasm: "i32", borrow: true });
      // The source's CURRENT length: the header count at +12 (the same word
      // every collection's len reads), loaded plain — a non-heap load, no
      // RC traffic.
      srcLenT = this.newTemp(I32_TYPE, "sliceSrcLen");
      this.emit({ k: "loadField", dst: srcLenT.index, local: srcLocal.index, offset: 12, wasm: "i32", heap: false });
    } else if (expr.object.kind === "FieldExpr") {
      // The field-path view (`img.data[a..b]`): the owner word is a BORROWED
      // read of the field's reference — the same borrowed chain a mut call's
      // receiver walks (root binding borrowed, one `loadField` per hop, no
      // dup, no retain) — and the source length is the header count at +12
      // of that pointer. No RC traffic anywhere: the field slot keeps its
      // reference (the checker's freeze law keeps the chain intact while the
      // view lives), so the view rides the OWNER OBJECT's lifetime exactly
      // like a binding view rides the binding's.
      const recvT = this.evalBorrowedReceiver(expr.object);
      if (recvT === undefined) {
        // The checker refused this shape (a recovery program); evaluate for
        // effect and stop.
        this.evalExpr(expr.object, undefined);
        return;
      }
      ownerT = this.locals[recvT]!;
      srcLenT = this.newTemp(I32_TYPE, "sliceSrcLen");
      this.emit({ k: "loadField", dst: srcLenT.index, local: recvT, offset: 12, wasm: "i32", heap: false });
    } else {
      // Unreachable (the checker refuses every non-binding source); evaluate
      // the object for effect and stop.
      this.evalExpr(expr.object, undefined);
      return;
    }

    // The open end resolves to the source's length here (one plain load of
    // the word the bounds check consumes — nothing new for the two-bound
    // spelling, nothing allocated).
    if (expr.end === undefined && srcLenT !== undefined) {
      this.emit({ k: "loadLocal", dst: endT!.index, src: srcLenT.index, wasm: "i32" });
    }

    // The bounds law, all signed compares so every boundary is exact:
    // trap unless (start >= 0 && end >= 0 && start <= end && end <= len).
    const zero = this.emitConstI32(0, "sliceZero");
    const negStart = this.newTemp(I32_TYPE, "sliceNegS");
    this.emit({ k: "binop", dst: negStart.index, op: "lt", wasm: "i32", lhs: startT.index, rhs: zero.index });
    const negEnd = this.newTemp(I32_TYPE, "sliceNegE");
    this.emit({ k: "binop", dst: negEnd.index, op: "lt", wasm: "i32", lhs: endT.index, rhs: zero.index });
    const reversed = this.newTemp(I32_TYPE, "sliceRev");
    this.emit({ k: "binop", dst: reversed.index, op: "gt", wasm: "i32", lhs: startT.index, rhs: endT.index });
    const pastLen = this.newTemp(I32_TYPE, "slicePast");
    this.emit({ k: "binop", dst: pastLen.index, op: "gt", wasm: "i32", lhs: endT.index, rhs: srcLenT!.index });
    const lowerBad = this.newTemp(I32_TYPE, "sliceBad1");
    this.emit({ k: "binop", dst: lowerBad.index, op: "or", wasm: "i32", lhs: negStart.index, rhs: negEnd.index });
    const upperBad = this.newTemp(I32_TYPE, "sliceBad2");
    this.emit({ k: "binop", dst: upperBad.index, op: "or", wasm: "i32", lhs: reversed.index, rhs: pastLen.index });
    const bad = this.newTemp(I32_TYPE, "sliceBad");
    this.emit({ k: "binop", dst: bad.index, op: "or", wasm: "i32", lhs: lowerBad.index, rhs: upperBad.index });
    // The kind-1 record: index = start, length = the source's length, the
    // site's offset — the same record the element check and the window check
    // fill. No message words (an element access has none).
    const trap = (): Extract<IrInstr, { k: "call" }>[] => {
      const kind = this.emitConstI32(TRAP_KIND_INDEX_OOB, "slice.trapKind");
      return [
        {
          k: "call",
          func: "__rho_trap",
          args: [kind.index, startT!.index, srcLenT!.index, this.emitConstI32(expr.span.start, "slice.trapOffset").index, this.emitConstI32(0, "slice.trapNoMsg").index, this.emitConstI32(0, "slice.trapNoLen").index],
        },
      ];
    };
    this.emit({ k: "if", cond: bad.index, then: trap(), else: [] });

    // The view words: start (a re-slice adds the base), len = end - start.
    let startWord: number = startT.index;
    if (baseT !== undefined) {
      const abs = this.newTemp(I32_TYPE, "sliceAbsStart");
      this.emit({ k: "binop", dst: abs.index, op: "add", wasm: "i32", lhs: baseT.index, rhs: startT.index });
      startWord = abs.index;
    }
    const lenT = this.newTemp(I32_TYPE, "sliceLen");
    this.emit({ k: "binop", dst: lenT.index, op: "sub", wasm: "i32", lhs: endT.index, rhs: startT.index });

    // Assemble the group. A discarded view still needs its words written (a
    // dead temp group reads nowhere, but the shape stays uniform).
    const target = dst ?? this.newTemp(srcType, "sliceVal");
    this.emit({
      k: "groupInit",
      dst: target.index,
      fields: [
        { src: ownerT!.index, wasm: "i32" },
        { src: startWord, wasm: "i32" },
        { src: lenT.index, wasm: "i32" },
      ],
    });
  }

  /**
   * The range VALUE: `a..b` / `a..=b` as an ordinary expression — the
   * compiler-provided `Range` struct's four words assembled inline (the
   * record's range law): start, end, step 1, and the flags word carrying
   * the set bits (bit 0 start, bit 1 end, bit 2 inclusive — a closed
   * literal spelling carries 3, or 7 inclusive). No allocation: the group
   * is scalar locals the value-struct placements ride. The endpoints
   * evaluate first, in written order; the checker refused the open forms
   * (an open endpoint never lowers), so both are present here.
   */
  lowerRangeExpr(expr: RangeExpr, dst: IrLocal | undefined): void {
    const rangeType = this.typeOf(expr);
    // The open forms never lower (the check refused them); both are present.
    if (expr.start === undefined || expr.end === undefined) return;
    const startT = this.evalToTemp(expr.start, "rangeStart");
    const endT = this.evalToTemp(expr.end, "rangeEnd");
    if (startT === undefined || endT === undefined) return;
    const target = dst !== undefined && dst.wasm !== "none" ? dst : this.newTemp(rangeType, "rangeVal");
    this.emit({
      k: "groupInit",
      dst: target.index,
      fields: [
        { src: startT.index, wasm: "i32" },
        { src: endT.index, wasm: "i32" },
        { src: this.emitConstI32(1, "rangeStep1").index, wasm: "i32" },
        { src: this.emitConstI32(expr.inclusive ? 7 : 3, "rangeFlags").index, wasm: "i32" },
      ],
    });
  }

  /**
   * `a[i]`: the exact builtin read the checker resolved the site to —
   * `array_get` for Array[T] (with the element's heap flag, like `a.get(i)`)
   * or `bytes_get` for Bytes. The whole `a[i]` expression's span rides the
   * call, so a failing bounds check reports the indexing site's file:line:col
   * exactly as the equivalent `.get` call reports its own span.
   */
  lowerIndexExpr(expr: IndexExpr, dst: IrLocal | undefined): void {
    // A user index read (`t[i]` through `impl Index for T`): the checker
    // synthesized the `get` call — cloned receiver, the index as its
    // argument, every law already run through it — and this lowers it
    // exactly as a written call lowers (borrowed or owning receiver, the
    // value-struct group ABI when the receiver is a group).
    const userCall = this.check.userIndexCalls.get(expr);
    if (userCall !== undefined) {
      this.lowerCall(userCall, dst);
      return;
    }
    // The builtin read is a ONE-component surface (the checker refuses a
    // list on it) — the guard keeps the lowerer honest on recovery tapes.
    const recvType = this.typeOf(expr.object);
    if (expr.indices.length !== 1 && (isFixArray(recvType) || recvType.kind === "array" || recvType.kind === "bytes" || isSlice(recvType))) {
      this.evalExpr(expr.object, undefined);
      for (const idx of expr.indices) this.evalExpr(idx, undefined);
      return;
    }
    // Fixed-array read. A literal index in 0..N is the static path: plain
    // `groupGet`s — member-wise, no memory, no runtime call, no bounds check
    // (there is nothing to check: the index was proven at compile time). A
    // multi-member element (a nested array, a value struct) reads one
    // `groupGet` PER member into the destination's own group, each
    // instruction naming its dstMember slot; a scalar element is the
    // single-member case of the same loop. A non-literal index is the
    // RUNTIME path the checker's law admitted: over a group receiver the
    // read is one index `switch` — case k reads member k, the fallback is
    // the OOB trap (an out-of-range or negative index dispatches there); over
    // a memory-backed receiver (a fixed-array field of a heap object) the
    // read rides the `rho_fix_getg` helper's own compare-and-trap, then
    // address arithmetic. A discarded read keeps both paths' trap: the
    // dispatch runs, only the result goes nowhere.
    const objType = this.typeOf(expr.object);
    if (isFixArray(objType)) {
      const fa = objType.def.fixArray!;
      const indexExpr = expr.indices[0]!;
      const literal = indexExpr.kind === "IntLitExpr" ? Number(indexExpr.value) : undefined;
      if (literal !== undefined && literal >= 0 && literal < fa.n) {
        const obj = this.evalToTemp(expr.object, "idxRecv");
        if (obj === undefined) return;
        if (dst === undefined || dst.wasm === "none") return; // unit element / discarded
        const span = valueStructFieldSpan(objType.def, String(literal));
        if (span === undefined || span.count === 0) return;
        const all = valueStructMembers(objType.def);
        for (let k = 0; k < span.count; k++) {
          const m = all[span.start + k]!;
          this.emit({
            k: "groupGet",
            dst: dst.index,
            src: obj.index,
            member: span.start + k,
            wasm: m.wasm,
            ...(span.count > 1 ? { dstMember: k } : {}),
          });
        }
        return;
      }
      if (literal !== undefined) {
        // Checker-rejected site (an out-of-range literal): evaluate for
        // effect, emit nothing.
        this.evalExpr(expr.object, undefined);
        return;
      }
      // The runtime paths: the checker's recorded decision names the shape.
      const site = this.check.indexSites.get(expr);
      if (site?.kind === "fix_get" && site.fixPath === "memory") {
        this.emitFixArrayMemoryRead(expr, objType, dst);
        return;
      }
      this.emitFixArraySwitchRead(expr, objType, dst);
      return;
    }
    const info = this.check.indexSites.get(expr);
    // A loop-bound field path (lower/fieldbind.ts): the receiver is the
    // preheader binding's register — borrowed, read, never dup'd — and the
    // element call rides it as a borrowed site, exactly the shape the access
    // through a local binding of the field makes. Nothing evaluates here:
    // the path walk ran once at the loop's preheader.
    const boundRecv = this.boundFieldReceiverPath(expr.object);
    const obj = boundRecv !== undefined ? boundRecv.local : this.evalToTemp(expr.object, "idxRecv");
    const idx = this.evalToTemp(expr.indices[0]!, "idxArg");
    if (info === undefined || obj === undefined || idx === undefined) return;
    const args = [obj.index, idx.index];
    const borrowRecv = boundRecv !== undefined;
    const call = (
      func: string,
      extra: number[],
      argConv?: (IrArgConv | undefined)[],
      resultConv?: IrArgConv,
      recvBorrowed?: boolean,
    ): void => {
      const instr: IrInstr =
        dst !== undefined && dst.wasm !== "none"
          ? { k: "call", dst: dst.index, func, args: [...args, ...extra] }
          : { k: "call", func, args: [...args, ...extra] };
      if (argConv !== undefined && argConv.some((c) => c !== undefined)) {
        (instr as Extract<IrInstr, { k: "call" }>).argConv = argConv;
      }
      if (resultConv !== undefined) {
        (instr as Extract<IrInstr, { k: "call" }>).resultConv = resultConv;
      }
      if (recvBorrowed === true || borrowRecv) {
        (instr as Extract<IrInstr, { k: "call" }>).borrowRecv = true;
      }
      (instr as Extract<IrInstr, { k: "call" }>).span = expr.span;
      this.emit(instr);
    };
    // The refined rest parameter was CHECKED as the array it gathers, but it
    // LOWERS as the view it is: an element read rides the view's own check
    // over (owner, start + i) — the same shape a slice read takes.
    const loweredKind = info.kind === "array_get" && isSlice(this.typeOf(expr.object)) ? "slice_get" : info.kind;
    if (info.kind === "array_get" && loweredKind === "array_get") {
      const elem = info.typeArgs?.[0] ?? ({ kind: "error" } as RhoType);
      // The g-family get's trailing word is the GUARDED element's variant
      // mask (the body dups the handle word under `(mask >> tag) & 1` — the
      // emitter's registration comment names the lowerer's one call shape as
      // covering both families). The plain heap flag answered 0 for a
      // guarded inline enum (isHeap answers false — the lever's whole
      // point), so the dup never fired and the consuming context's release
      // took a reference nobody had added: a premature free of a live
      // element (a recycled tree corrupted on the second churn cycle; a
      // decoded json element read a stale header).
      const heapFlag = this.emitConstI32(guardedGroupElemMask(elem) ?? (isHeap(elem) ? 1 : 0), "elemHeap").index;
      // A group element rides the get family's `_b` twin under borrowRecv:
      // the receiver here is the BINDING's own reference (no loadLocal dup
      // feeds it), and the owned body's release moved the array into the
      // callee — the first read freed it and every later read answered the
      // freed block's bytes (the audit's use-after-free). Scalars keep the
      // owned name (their sites always inline-expand, `drop: owned`).
      const groupElem = groupArrayLayout(elem) !== undefined;
      const ubSugar = unboxedArrayElem(elem);
      if (ubSugar !== undefined) {
        const tagS = this.emitConstI32(ubSugar.structTypeId, "elemTag");
        call(
          unboxedHelperName("get", ubSugar.layout, false),
          [tagS.index],
          undefined,
          undefined,
          true,
        );
        return;
      }
      // A bound receiver (or a group element) rides the `_b` twin by name —
      // the same body the local-binding spelling's sites ride after
      // rc-insert's rename. The twin is the no-drop body its borrowRecv
      // contract names in every context, inlined or not.
      const borrowedGet = groupElem || boundRecv !== undefined;
      call(
        `rho_array_get${arrayElemSuffix(elem)}${borrowedGet ? "_b" : ""}`,
        [heapFlag],
        undefined,
        this.f32ResultConv(elem),
        groupElem,
      );
      return;
    }
    if (info.kind === "bytes_get") {
      call(boundRecv !== undefined ? "rho_bytes_get_b" : "rho_bytes_get", []);
      return;
    }
    if (loweredKind === "slice_get") {
      // The view's own check (0 <= i < s.len, the kind-1 record), then the
      // read through (owner, start + i) with the existing unchecked helper —
      // no new runtime function: the helper performs no check of its own,
      // the address arithmetic is the site's, and the borrowed receiver
      // (`borrowRecv`) leaves both the view's words and the owner's
      // reference count alone. The helper's expansion re-reads the owner's
      // data pointer per access (live memory: growth transparent) and dups
      // a heap element into the fresh owning reference the read yields. A
      // byte view rides the bytes helpers, whose header shape both carriers
      // share (len +12, data +20, byte-indexed payload).
      const elem = info.typeArgs?.[0] ?? ({ kind: "error" } as RhoType);
      const { owner, addr } = this.emitSliceAccessParts(obj, idx, expr.span, true);
      if (isByteType(elem)) {
        const readCall: IrInstr =
          dst !== undefined && dst.wasm !== "none"
            ? { k: "call", dst: dst.index, func: "rho_bytes_get_unchecked", args: [owner.index, addr.index], borrowRecv: true, span: expr.span }
            : { k: "call", func: "rho_bytes_get_unchecked", args: [owner.index, addr.index], borrowRecv: true, span: expr.span };
        this.emit(readCall);
        return;
      }
      // The same guarded mask law the checked get spells above: the
      // unchecked twin shares the body, and its trailing word is the
      // guarded element's variant mask.
      const heapFlag = this.emitConstI32(guardedGroupElemMask(elem) ?? (isHeap(elem) ? 1 : 0), "elemHeap");
      // A group element rides the get family's `_b` twin under borrowRecv:
      // the view's owner word is a kept reference (the binding's own), and
      // the owned body's release would free the array under the live view
      // (the audit found every second element read of an Array[struct]
      // reading freed memory). Scalars keep the inline-expanded owned name
      // (the expansion's `drop: owned` answers borrowRecv without a drop).
      const groupElem = groupArrayLayout(elem) !== undefined;
      const ubSliceRead = unboxedArrayElem(elem);
      if (ubSliceRead !== undefined) {
        const tagV = this.emitConstI32(ubSliceRead.structTypeId, "elemTag");
        const funcNameU = unboxedHelperName("get", ubSliceRead.layout, true);
        const readCallU: IrInstr =
          dst !== undefined && dst.wasm !== "none"
            ? { k: "call", dst: dst.index, func: funcNameU, args: [owner.index, addr.index, tagV.index], borrowRecv: true, span: expr.span }
            : { k: "call", func: funcNameU, args: [owner.index, addr.index, tagV.index], borrowRecv: true, span: expr.span };
        this.emit(readCallU);
        return;
      }
      const funcName = `rho_array_get${arrayElemSuffix(elem)}_unchecked${groupElem ? "_b" : ""}`;
      const readCall: IrInstr =
        dst !== undefined && dst.wasm !== "none"
          ? { k: "call", dst: dst.index, func: funcName, args: [owner.index, addr.index, heapFlag.index], borrowRecv: true, resultConv: this.f32ResultConv(elem), span: expr.span }
          : { k: "call", func: funcName, args: [owner.index, addr.index, heapFlag.index], borrowRecv: true, span: expr.span };
      this.emit(readCall);
      return;
    }
    // Unresolved site (checker already reported): nothing to emit.
  }

  /**
   * The runtime-indexed read over a MEMORY-BACKED receiver: the field path's
   * heap base evaluates once (an owned read — the helper releases it), the
   * index evaluates, and one `rho_fix_getg<sig>(base, off, idx, len)` call
   * does the whole access — the helper's unsigned compare against the static
   * length, the OOB trap with this site's span, and the member loads at
   * `base + off + idx * stride`. A discarded read still calls (the check and
   * the release run); only the result goes nowhere.
   */
  emitFixArrayMemoryRead(expr: IndexExpr, objType: FixArrayType, dst: IrLocal | undefined): void {
    const fa = objType.def.fixArray!;
    const place = this.resolveGroupMemoryPlace(expr.object);
    if (place === undefined) return;
    const idx = this.evalToTemp(expr.indices[0]!, "idxArg");
    if (idx === undefined) return;
    const off = this.emitConstI32(place.byteOffset, "fixOff");
    const len = this.emitConstI32(fa.n, "fixLen");
    const strideN = fixArrayElementStride(objType.def);
    const stride = this.emitConstI32(strideN, "fixStride");
    const elem = fa.elem;
    // The addressed slot's members and the alignment proof: the direct form
    // only when every address the helper can compute stays natural-aligned;
    // a packed chain names the `_safe` twin (byte assembly, never assumes).
    const slotMembers = fixSlotMembers(elem, strideN);
    const safe = !fixAccessAligned(place.byteOffset, strideN, slotMembers);
    const func = fixArrayHelperName("get", slotMembers, safe);
    if (dst !== undefined && dst.wasm !== "none") {
      this.emit({
        k: "call",
        dst: dst.index,
        func,
        args: [place.base.index, off.index, idx.index, len.index, stride.index],
        resultConv: this.f32ResultConv(elem),
        span: expr.span,
      });
    } else {
      this.emit({
        k: "call",
        func,
        args: [place.base.index, off.index, idx.index, len.index, stride.index],
        span: expr.span,
      });
    }
  }

  /**
   * The runtime-indexed read over a GROUP receiver: one index `switch` whose
   * case k reads element k member-wise into the destination (`groupGet`s,
   * the same shape the literal path spells) and whose fallback is the OOB
   * trap — one dispatch, zero allocations, and the out-of-range or negative
   * index lands in the fallback (the `br_table` reads the cond unsigned, so
   * a negative index wraps past the table). The receiver resolves to a group
   * place when the chain roots at a binding (the cases read the binding's
   * own members — no copy) and to a fresh group temp otherwise (a call
   * result, a copied-out field).
   */
  emitFixArraySwitchRead(expr: IndexExpr, objType: FixArrayType, dst: IrLocal | undefined): void {
    const fa = objType.def.fixArray!;
    const binding = this.resolveGroupBindingPlace(expr.object);
    const recv = binding !== undefined ? binding.local : this.evalToTemp(expr.object, "idxRecv");
    const idx = this.evalToTemp(expr.indices[0]!, "idxArg");
    if (recv === undefined || idx === undefined) return;
    const start = binding !== undefined ? binding.start : 0;
    const all = valueStructMembers(objType.def);
    const hasDst = dst !== undefined && dst.wasm !== "none";
    const cases = [];
    for (let k = 0; k < fa.n; k++) {
      const body: IrInstr[] = [];
      if (hasDst) {
        const span = valueStructFieldSpan(objType.def, String(k));
        if (span !== undefined && span.count > 0) {
          this.intoList(body, () => {
            for (let m = 0; m < span.count; m++) {
              const member = all[span.start + m]!;
              this.emit({
                k: "groupGet",
                dst: dst!.index,
                src: recv.index,
                member: start + span.start + m,
                wasm: member.wasm,
                ...(span.count > 1 ? { dstMember: m } : {}),
              });
            }
          });
        }
      }
      cases.push({ body });
    }
    const fallback: IrInstr[] = [];
    this.intoList(fallback, () => {
      const kind = this.emitConstI32(TRAP_KIND_INDEX_OOB, "oobKind");
      const len = this.emitConstI32(fa.n, "oobLen");
      const spanOff = this.emitConstI32(expr.span.start, "oobSpan");
      const zero = this.emitConstI32(0, "oobZero");
      this.emit({
        k: "call",
        func: "__rho_trap",
        args: [kind.index, idx.index, len.index, spanOff.index, zero.index, zero.index],
      });
    });
    this.emit({ k: "switch", cond: idx.index, base: 0, cases, fallback });
  }

  /**
   * `a[i] = v` / `a[i] op= v`: the element-write sugar over `Array.set` and
   * over `Bytes.set`. For `=`, exactly the `set` builtin — receiver, index,
   * value (and the element's heap flag on an Array) in one call, with the
   * target's span riding the call as the trap site (the bounds check reports
   * the whole place, as `a.set(i, v)` reports its own call span). A compound
   * form reads the current element (a bounds-checked get with the same trap
   * span), applies the operator — string `+=` through the concat helper, an
   * operator-trait impl through its method, `/` and `%` by a constant through
   * the shared reduction — and writes the result back with one more `set`.
   */
  /**
   * The slice view's word pieces, optionally with the view's own bounds
   * check: `0 <= i < s.len` as the if-plus-trap shape the assert builtins
   * lower to, the kind-1 record carrying (index = i, length = s.len, the
   * site's offset). The owner and absolute address come back as scalar
   * temps for the existing `*_unchecked` runtime helpers to consume.
   */
  emitSliceAccessParts(
    slice: IrLocal,
    idx: IrLocal,
    span: Span,
    checked: boolean,
  ): { owner: IrLocal; addr: IrLocal } {
    let lenT: IrLocal | undefined;
    if (checked) {
      lenT = this.newTemp(I32_TYPE, "sliceLen");
      this.emit({ k: "groupGet", dst: lenT.index, src: slice.index, member: 2, wasm: "i32" });
      const zero = this.emitConstI32(0, "sliceZero");
      const neg = this.newTemp(I32_TYPE, "sliceNeg");
      this.emit({ k: "binop", dst: neg.index, op: "lt", wasm: "i32", lhs: idx.index, rhs: zero.index });
      const over = this.newTemp(I32_TYPE, "sliceOver");
      this.emit({ k: "binop", dst: over.index, op: "ge", wasm: "i32", lhs: idx.index, rhs: lenT.index });
      const bad = this.newTemp(I32_TYPE, "sliceBad");
      this.emit({ k: "binop", dst: bad.index, op: "or", wasm: "i32", lhs: neg.index, rhs: over.index });
      const trap = (): Extract<IrInstr, { k: "call" }> => {
        const kind = this.emitConstI32(TRAP_KIND_INDEX_OOB, "slice.trapKind");
        return {
          k: "call",
          func: "__rho_trap",
          args: [
            kind.index,
            idx.index,
            lenT!.index,
            this.emitConstI32(span.start, "slice.trapOffset").index,
            this.emitConstI32(0, "slice.trapNoMsg").index,
            this.emitConstI32(0, "slice.trapNoLen").index,
          ],
        };
      };
      this.emit({ k: "if", cond: bad.index, then: [trap()], else: [] });
    }
    const ownerT = this.newTemp(I32_TYPE, "sliceOwner");
    this.emit({ k: "groupGet", dst: ownerT.index, src: slice.index, member: 0, wasm: "i32" });
    const startT = this.newTemp(I32_TYPE, "sliceStart");
    this.emit({ k: "groupGet", dst: startT.index, src: slice.index, member: 1, wasm: "i32" });
    const addr = this.newTemp(I32_TYPE, "sliceAddr");
    this.emit({ k: "binop", dst: addr.index, op: "add", wasm: "i32", lhs: startT.index, rhs: idx.index });
    return { owner: ownerT, addr };
  }

  /**
   * The slice view's SIMD-window pieces: the view's own bounds check with
   * the window's width (`0 <= i && i <= s.len - width` — the subtraction
   * form keeps every compare exact without an overflow lane: `len - width`
   * ranges over [-width, max-width] for a length the creation check proved
   * non-negative, so the signed pair answers the mathematical `i + width <=
   * len` at every i32 point), the kind-1 record carrying (index = i,
   * length = s.len, the site's offset) — the same record the element check
   * fills — then the owner word and the element/byte index `start + i` the
   * unchecked window helpers consume (element units for the array-family
   * names, byte units for the bytes-family names — each helper scales by
   * its own stride at emission).
   */
  emitSliceWindowParts(
    slice: IrLocal,
    idx: IrLocal,
    span: Span,
    width: number,
    checked: boolean,
  ): { owner: IrLocal; addr: IrLocal } {
    let lenT: IrLocal | undefined;
    if (checked) {
      lenT = this.newTemp(I32_TYPE, "sliceLen");
      this.emit({ k: "groupGet", dst: lenT.index, src: slice.index, member: 2, wasm: "i32" });
      const widthT = this.emitConstI32(width, "sliceWin");
      const roomT = this.newTemp(I32_TYPE, "sliceRoom");
      this.emit({ k: "binop", dst: roomT.index, op: "sub", wasm: "i32", lhs: lenT.index, rhs: widthT.index });
      const zero = this.emitConstI32(0, "sliceZero");
      const neg = this.newTemp(I32_TYPE, "sliceNeg");
      this.emit({ k: "binop", dst: neg.index, op: "lt", wasm: "i32", lhs: idx.index, rhs: zero.index });
      const over = this.newTemp(I32_TYPE, "sliceOver");
      this.emit({ k: "binop", dst: over.index, op: "gt", wasm: "i32", lhs: idx.index, rhs: roomT.index });
      const bad = this.newTemp(I32_TYPE, "sliceBad");
      this.emit({ k: "binop", dst: bad.index, op: "or", wasm: "i32", lhs: neg.index, rhs: over.index });
      const trap = (): Extract<IrInstr, { k: "call" }> => {
        const kind = this.emitConstI32(TRAP_KIND_INDEX_OOB, "slice.trapKind");
        return {
          k: "call",
          func: "__rho_trap",
          args: [
            kind.index,
            idx.index,
            lenT!.index,
            this.emitConstI32(span.start, "slice.trapOffset").index,
            this.emitConstI32(0, "slice.trapNoMsg").index,
            this.emitConstI32(0, "slice.trapNoLen").index,
          ],
        };
      };
      this.emit({ k: "if", cond: bad.index, then: [trap()], else: [] });
    }
    const ownerT = this.newTemp(I32_TYPE, "sliceOwner");
    this.emit({ k: "groupGet", dst: ownerT.index, src: slice.index, member: 0, wasm: "i32" });
    const startT = this.newTemp(I32_TYPE, "sliceStart");
    this.emit({ k: "groupGet", dst: startT.index, src: slice.index, member: 1, wasm: "i32" });
    const addr = this.newTemp(I32_TYPE, "sliceAddr");
    this.emit({ k: "binop", dst: addr.index, op: "add", wasm: "i32", lhs: startT.index, rhs: idx.index });
    return { owner: ownerT, addr };
  }

  /**
   * `s[i] = v` / `s[i] op= v` on a slice view. The plain form is the view's
   * check (unless the caller is the unchecked hatch) plus the existing
   * `*_unchecked` write helper over (owner, start + i) with a borrowed
   * receiver — the array owns the stored reference afterwards, the view's
   * words and the owner's refcount untouched. A compound form reads the
   * current element (the view's own check + unchecked read), applies the
   * operator, writes back — the array compound's own shape, one scope
   * deeper. A byte view (`Slice[byte]`) rides the bytes helpers, whose
   * header shape (len at +12, data pointer at +20, byte-indexed payload)
   * both carriers share; the write keeps the value's low eight bits.
   */
  lowerSliceIndexAssign(stmt: AssignStmt, target: IndexTarget, objType: SliceType): void {
    const elem = objType.def.slice.elem;
    const bytesView = isByteType(elem);
    const slice = this.evalToTemp(target.object, "idxRecv");
    const idx = this.evalToTemp(target.indices[0]!, "idxArg");
    if (slice === undefined || idx === undefined) return;
    const trapSpan = target.span;

    const read = (dstLocal: IrLocal | undefined, checked: boolean): void => {
      const { owner, addr } = this.emitSliceAccessParts(slice!, idx!, trapSpan, checked);
      if (bytesView) {
        const instr: IrInstr =
          dstLocal !== undefined
            ? { k: "call", dst: dstLocal.index, func: "rho_bytes_get_unchecked", args: [owner.index, addr.index], borrowRecv: true, span: trapSpan }
            : { k: "call", func: "rho_bytes_get_unchecked", args: [owner.index, addr.index], borrowRecv: true, span: trapSpan };
        this.emit(instr);
        return;
      }
      // The array read carries the element's heap flag — or, for a GUARDED
      // group element, its variant mask (the same law `a[i]` spells): the
      // helper's in-place expansion is defined only over the three-arg shape
      // (recv, address, flag) and dups a heap element into the fresh owning
      // reference the read yields — the same law as `a[i]` and the
      // for-over-slice loop variable (the write-back's set then releases
      // the slot's old reference, so the read-modify-write stays balanced).
      const heapFlag = this.emitConstI32(guardedGroupElemMask(elem) ?? (isHeap(elem) ? 1 : 0), "elemHeap");
      const ubSliceW = unboxedArrayElem(elem);
      if (ubSliceW !== undefined) {
        // The view read over an unboxed array boxes (the `s` get, the
        // owner word borrowed — the view's owner is a kept reference).
        const tagSW = this.emitConstI32(ubSliceW.structTypeId, "elemTag");
        const instrU: IrInstr =
          dstLocal !== undefined
            ? { k: "call", dst: dstLocal.index, func: unboxedHelperName("get", ubSliceW.layout, true), args: [owner.index, addr.index, tagSW.index], borrowRecv: true, span: trapSpan }
            : { k: "call", func: unboxedHelperName("get", ubSliceW.layout, true), args: [owner.index, addr.index, tagSW.index], borrowRecv: true, span: trapSpan };
        this.emit(instrU);
        return;
      }
      // A group element rides the get family's `_b` twin under borrowRecv:
      // the owner word read out of the view is a kept reference (the view
      // lends it, never owns a count), so the owned body's release would
      // free the array under the live view — the first compound read then
      // clobbered the element with the free-list link. Scalars keep the
      // inline-expanded owned name under borrowRecv.
      const groupElem = groupArrayLayout(elem) !== undefined;
      const readName = `rho_array_get${arrayElemSuffix(elem)}_unchecked${groupElem ? "_b" : ""}`;
      const instr: IrInstr =
        dstLocal !== undefined
          ? { k: "call", dst: dstLocal.index, func: readName, args: [owner.index, addr.index, heapFlag.index], borrowRecv: true, resultConv: this.f32ResultConv(elem), span: trapSpan }
          : { k: "call", func: readName, args: [owner.index, addr.index, heapFlag.index], borrowRecv: true, span: trapSpan };
      this.emit(instr);
    };
    const write = (value: IrLocal, checked: boolean): void => {
      const { owner, addr } = this.emitSliceAccessParts(slice!, idx!, trapSpan, checked);
      if (bytesView) {
        this.emit({ k: "call", func: "rho_bytes_set_unchecked", args: [owner.index, addr.index, value.index], borrowRecv: true, span: trapSpan });
        return;
      }
      const ubSliceSet = unboxedArrayElem(elem);
      if (ubSliceSet !== undefined) {
        this.emit({
          k: "call",
          func: unboxedHelperName("set", ubSliceSet.layout, true),
          args: [owner.index, addr.index, value.index],
          borrowRecv: true,
          span: trapSpan,
        });
        return;
      }
      // The write's trailing word is the guarded element's variant mask (the
      // set body releases the OVERWRITTEN element's handle words under
      // `(mask >> tag) & 1` — the heap flag's 0 for a guarded element
      // skipped the release and every overwrite leaked the old word).
      const heapFlag = this.emitConstI32(guardedGroupElemMask(elem) ?? (isHeap(elem) ? 1 : 0), "elemHeap");
      // The write takes the same borrowed twin: the owner word is lent by
      // the view, so the owned set body's release freed the array after the
      // write and the next read answered the free-list link (the mutation
      // returned 20 instead of 1020).
      const groupElem = groupArrayLayout(elem) !== undefined;
      this.emit({
        k: "call",
        func: `rho_array_set${arrayElemSuffix(elem)}_unchecked${groupElem ? "_b" : ""}`,
        args: [owner.index, addr.index, value.index, heapFlag.index],
        argConv: [undefined, undefined, this.f32ArgConv(elem)],
        borrowRecv: true,
        span: trapSpan,
      });
    };

    if (stmt.op === "=") {
      const value = this.evalToTemp(stmt.value, "idxVal");
      if (value === undefined) return;
      write(value, true);
      return;
    }

    // Compound: the read uses the view's check, the operator is the
    // element's ordinary rule, the write-back is the plain form's helper.
    const elemWasm = wasmOf(elem);
    if (elemWasm === "none") {
      this.evalExpr(stmt.value, undefined);
      return;
    }
    const cur = this.newTemp(elem, "idxCur");
    read(cur, true);

    // Overloaded operator-trait compound assignment on a user struct/enum.
    if (elem.kind === "struct" || elem.kind === "enum") {
      const method = this.check.compoundAssignCalls.get(stmt);
      const rhs = this.evalToTemp(stmt.value, "rhs");
      if (method !== undefined && rhs !== undefined) {
        const result = this.newTemp(elem, "assignOp");
        this.emit({ k: "call", dst: result.index, func: method, args: [cur.index, rhs.index] });
        write(result, false);
      }
      return;
    }

    const irOp = irOpForCompoundAssign(stmt.op, elem);
    if (irOp === undefined) return;
    if (irOp === "div" || irOp === "rem") {
      const d = this.constDivisorValue(stmt.value, elem);
      if (d !== undefined) {
        const result = this.emitDivRemByConst(cur, d, irOp === "rem", elem);
        write(result, false);
        return;
      }
    }
    const rhs = this.evalToTemp(stmt.value, "rhs");
    if (rhs === undefined) return;
    let rhsOperand = rhs;
    if (stmt.op === "<<=" || stmt.op === ">>=") {
      rhsOperand = this.convertShiftCount(rhs, elem);
    }
    const result = this.newTemp(elem, "assignOp");
    if (isStringType(elem) && stmt.op === "+=") {
      // The element was read as a fresh reference, so the helper builds a
      // new string; the write-back overwrites the slot's old value, which
      // the runtime releases.
      this.emit({ k: "call", dst: result.index, func: "rho_str_concat", args: [cur.index, rhs.index] });
    } else {
      this.emit({
        k: "binop",
        dst: result.index,
        op: irOp,
        wasm: elemWasm as WasmVal,
        lhs: cur.index,
        rhs: rhsOperand.index,
        ...(narrowLawOf(elem) !== undefined ? { mask: narrowLawOf(elem)! } : {}),
      });
    }
    write(result, false);
  }

  lowerIndexAssign(stmt: AssignStmt, target: IndexTarget): void {
    // A user index write (`t[i] = v`, `t[i] op= v` through `impl Index for
    // T`): the checker synthesized the `set` call carrying the whole
    // statement — the plain form's arguments are the written index and
    // value, the compound form's second argument is the read-compute
    // expression whose read is the impl's own `get` call — and this lowers
    // that one call, mut receiver shape included.
    const userCall = this.check.userIndexAssignCalls.get(stmt);
    if (userCall !== undefined) {
      this.lowerCall(userCall, undefined);
      return;
    }
    // The builtin write is a ONE-component surface (the checker refuses a
    // list on it) — the guard keeps the lowerer honest on recovery tapes.
    const objType = this.typeOf(target.object);
    if (target.indices.length !== 1 && (objType.kind === "bytes" || isSlice(objType) || objType.kind === "array")) {
      this.evalExpr(target.object, undefined);
      for (const idx of target.indices) this.evalExpr(idx, undefined);
      this.evalExpr(stmt.value, undefined);
      return;
    }
    if (objType.kind === "bytes") {
      this.lowerBytesIndexAssign(stmt, target);
      return;
    }
    if (isSlice(objType)) {
      this.lowerSliceIndexAssign(stmt, target, objType);
      return;
    }
    if (objType.kind !== "array") {
      // Checker rejected; evaluate for effect.
      this.evalExpr(target.object, undefined);
      for (const idx of target.indices) this.evalExpr(idx, undefined);
      this.evalExpr(stmt.value, undefined);
      return;
    }
    const elem = objType.elem;
    // A loop-bound field path (lower/fieldbind.ts): the receiver is the
    // preheader binding's register and every access call rides it borrowed —
    // the write the local binding's spelling makes, with no retain or
    // release around the path walk.
    const boundRecv = this.boundFieldReceiverPath(target.object);
    const obj = boundRecv !== undefined ? boundRecv.local : this.evalToTemp(target.object, "idxRecv");
    const idx = this.evalToTemp(target.indices[0]!, "idxArg");
    if (obj === undefined || idx === undefined) return;
    // The indexed-place get/set pair's trailing word: the guarded element's
    // variant mask (the same law `a[i]` spells — the set body releases the
    // overwritten element's handle words under the element tag's guard, the
    // get body dups the read word under it; the heap flag's 0 for a guarded
    // element silenced both).
    const heapFlag = this.emitConstI32(guardedGroupElemMask(elem) ?? (isHeap(elem) ? 1 : 0), "elemHeap");
    const trapSpan = target.span;
    const boundBorrow = boundRecv !== undefined;

    if (stmt.op === "=") {
      const value = this.evalToTemp(stmt.value, "idxVal");
      if (value === undefined) return;
      const ubAssign = unboxedArrayElem(elem);
      if (ubAssign !== undefined) {
        this.emit({
          k: "call",
          func: unboxedHelperName("set", ubAssign.layout, false),
          args: [obj.index, idx.index, value.index],
          borrowRecv: true,
          span: trapSpan,
        });
        return;
      }
      this.emit({
        k: "call",
        func: `rho_array_set${arrayElemSuffix(elem)}${boundBorrow ? "_b" : ""}`,
        args: [obj.index, idx.index, value.index, heapFlag.index],
        argConv: [undefined, undefined, this.f32ArgConv(elem)],
        ...(boundBorrow ? { borrowRecv: true as const } : {}),
        span: trapSpan,
      });
      return;
    }

    // Compound assignment: cur = a[i] (bounds-checked read), then compute.
    const elemWasm = wasmOf(elem);
    if (elemWasm === "none") {
      this.evalExpr(stmt.value, undefined);
      return;
    }
    const cur = this.newTemp(elem, "idxCur");
    const ubCompound = unboxedArrayElem(elem);
    if (ubCompound !== undefined) {
      // The compound read boxes (the `s` get, borrowed receiver — the same
      // reference both calls share); the write-back below decomposes.
      const tagC = this.emitConstI32(ubCompound.structTypeId, "elemTag");
      this.emit({
        k: "call",
        dst: cur.index,
        func: unboxedHelperName("get", ubCompound.layout, false),
        args: [obj.index, idx.index, tagC.index],
        borrowRecv: true,
        span: trapSpan,
      });
    } else {
      this.emit({
        k: "call",
        dst: cur.index,
        func: `rho_array_get${arrayElemSuffix(elem)}${boundBorrow ? "_b" : ""}`,
        args: [obj.index, idx.index, heapFlag.index],
        // The read borrows the receiver instead of consuming it: the same
        // receiver temp is consumed afterwards by the write-back call below,
        // so the read must not take (and the RC pass must not elide) ownership
        // of the one reference both calls share. A bound receiver rides the
        // `_b` twin by name (the helper parity law).
        borrowRecv: true,
        resultConv: this.f32ResultConv(elem),
        span: trapSpan,
      });
    }

    // Overloaded operator-trait compound assignment on a user struct/enum.
    if (elem.kind === "struct" || elem.kind === "enum") {
      const method = this.check.compoundAssignCalls.get(stmt);
      const rhs = this.evalToTemp(stmt.value, "rhs");
      if (method !== undefined && rhs !== undefined) {
        const result = this.newTemp(elem, "assignOp");
        this.emit({ k: "call", dst: result.index, func: method, args: [cur.index, rhs.index] });
        const ubWb = unboxedArrayElem(elem);
        if (ubWb !== undefined) {
          this.emit({
            k: "call",
            func: unboxedHelperName("set", ubWb.layout, false),
            args: [obj.index, idx.index, result.index],
            borrowRecv: true,
            span: trapSpan,
          });
        } else {
          this.emit({
            k: "call",
            func: `rho_array_set${arrayElemSuffix(elem)}${boundBorrow ? "_b" : ""}`,
            args: [obj.index, idx.index, result.index, heapFlag.index],
            ...(boundBorrow ? { borrowRecv: true as const } : {}),
            span: trapSpan,
          });
        }
      }
      return;
    }

    const irOp = irOpForCompoundAssign(stmt.op, elem);
    if (irOp === undefined) return;
    if (irOp === "div" || irOp === "rem") {
      const d = this.constDivisorValue(stmt.value, elem);
      if (d !== undefined) {
        const result = this.emitDivRemByConst(cur, d, irOp === "rem", elem);
        this.emit({
          k: "call",
          func: `rho_array_set${arrayElemSuffix(elem)}${boundBorrow ? "_b" : ""}`,
          args: [obj.index, idx.index, result.index, heapFlag.index],
          argConv: [undefined, undefined, this.f32ArgConv(elem)],
          ...(boundBorrow ? { borrowRecv: true as const } : {}),
          span: trapSpan,
        });
        return;
      }
    }
    // A single-scalar interpolation appends without the intermediate
    // one-value string (the fresh element reference is consumed exactly like
    // concat's argument; the set below overwrites the slot as before).
    const elemScalar =
      stmt.op === "+=" && isStringType(elem) ? this.scalarAppendTarget(stmt.value) : undefined;
    if (elemScalar !== undefined) {
      const arg = this.evalToTemp(elemScalar.expr, "rhs");
      if (arg !== undefined) {
        const result = this.newTemp(elem, "assignOp");
        this.emit({ k: "call", dst: result.index, func: elemScalar.func, args: [cur.index, arg.index] });
        this.emit({
          k: "call",
          func: `rho_array_set${arrayElemSuffix(elem)}${boundBorrow ? "_b" : ""}`,
          args: [obj.index, idx.index, result.index, heapFlag.index],
          argConv: [undefined, undefined, this.f32ArgConv(elem)],
          ...(boundBorrow ? { borrowRecv: true as const } : {}),
          span: trapSpan,
        });
      }
      return;
    }
    const rhs = this.evalToTemp(stmt.value, "rhs");
    if (rhs === undefined) return;
    let rhsOperand = rhs;
    if (stmt.op === "<<=" || stmt.op === ">>=") {
      rhsOperand = this.convertShiftCount(rhs, elem);
    }
    const result = this.newTemp(elem, "assignOp");
    if (isStringType(elem) && stmt.op === "+=") {
      // The element was read as a fresh reference, so the helper builds a new
      // string; the set call overwrites the slot's old value, which the
      // runtime releases.
      this.emit({ k: "call", dst: result.index, func: "rho_str_concat", args: [cur.index, rhs.index] });
    } else {
      this.emit({
        k: "binop",
        dst: result.index,
        op: irOp,
        wasm: elemWasm as WasmVal,
        lhs: cur.index,
        rhs: rhsOperand.index,
        // Byte masking law: a compound assignment on a byte element masks.
        ...(narrowLawOf(elem) !== undefined ? { mask: narrowLawOf(elem)! } : {}),
      });
    }
    this.emit({
      k: "call",
      func: `rho_array_set${arrayElemSuffix(elem)}${boundBorrow ? "_b" : ""}`,
      args: [obj.index, idx.index, result.index, heapFlag.index],
      argConv: [undefined, undefined, this.f32ArgConv(elem)],
      ...(boundBorrow ? { borrowRecv: true as const } : {}),
      span: trapSpan,
    });
  }

  /**
   * The Bytes flavor of the index-write sugar: `b[i] = v` is exactly
   * `b.set(i, v)` — the bounds-checked store of the value's low eight bits,
   * with the whole `b[i]` expression as the trap-record site — and a compound
   * form reads the byte as its i32 value, applies the plain i32 operator
   * rule, and writes the result back; the store keeps the low eight bits,
   * which is the answer masking would give. No heap flag and no overwritten
   * reference to release: a Bytes element is a bare byte, not a pointer.
   */
  lowerBytesIndexAssign(stmt: AssignStmt, target: IndexTarget): void {
    // A loop-bound field path (lower/fieldbind.ts): the receiver is the
    // preheader binding's register, the call rides it borrowed.
    const boundRecv = this.boundFieldReceiverPath(target.object);
    const obj = boundRecv !== undefined ? boundRecv.local : this.evalToTemp(target.object, "idxRecv");
    const idx = this.evalToTemp(target.indices[0]!, "idxArg");
    if (obj === undefined || idx === undefined) return;
    const trapSpan = target.span;
    const boundBorrow = boundRecv !== undefined;

    if (stmt.op === "=") {
      const value = this.evalToTemp(stmt.value, "idxVal");
      if (value === undefined) return;
      this.emit({
        k: "call",
        func: boundBorrow ? "rho_bytes_set_b" : "rho_bytes_set",
        args: [obj.index, idx.index, value.index],
        ...(boundBorrow ? { borrowRecv: true as const } : {}),
        span: trapSpan,
      });
      return;
    }

    // Compound assignment: cur = b[i] (bounds-checked read), then compute.
    const cur = this.newTemp(I32_TYPE, "idxCur");
    this.emit({
      k: "call",
      dst: cur.index,
      func: boundBorrow ? "rho_bytes_get_b" : "rho_bytes_get",
      args: [obj.index, idx.index],
      // The read borrows the receiver instead of consuming it: the same
      // receiver temp is consumed afterwards by the write-back call below,
      // so the read must not take (and the RC pass must not elide) ownership
      // of the one reference both calls share. A bound receiver rides the
      // `_b` twin by name (the helper parity law).
      borrowRecv: true,
      span: trapSpan,
    });

    const irOp = irOpForCompoundAssign(stmt.op, I32_TYPE);
    if (irOp === undefined) {
      this.evalExpr(stmt.value, undefined);
      return;
    }
    if (irOp === "div" || irOp === "rem") {
      const d = this.constDivisorValue(stmt.value, I32_TYPE);
      if (d !== undefined) {
        const result = this.emitDivRemByConst(cur, d, irOp === "rem", I32_TYPE);
        this.emit({
          k: "call",
          func: boundBorrow ? "rho_bytes_set_b" : "rho_bytes_set",
          args: [obj.index, idx.index, result.index],
          ...(boundBorrow ? { borrowRecv: true as const } : {}),
          span: trapSpan,
        });
        return;
      }
    }
    const rhs = this.evalToTemp(stmt.value, "rhs");
    if (rhs === undefined) return;
    let rhsOperand = rhs;
    if (stmt.op === "<<=" || stmt.op === ">>=") {
      rhsOperand = this.convertShiftCount(rhs, I32_TYPE);
    }
    const result = this.newTemp(I32_TYPE, "assignOp");
    this.emit({
      k: "binop",
      dst: result.index,
      op: irOp,
      wasm: "i32",
      lhs: cur.index,
      rhs: rhsOperand.index,
    });
    this.emit({
      k: "call",
      func: boundBorrow ? "rho_bytes_set_b" : "rho_bytes_set",
      args: [obj.index, idx.index, result.index],
      ...(boundBorrow ? { borrowRecv: true as const } : {}),
      span: trapSpan,
    });
  }

  /**
   * The argument indices whose region this call's returned slice view
   * borrows (the slice-return law's caller half): the callee's
   * recorded owner parameters (`sliceReturnOwnerParams`, set when its body
   * proved the parameter law), kept to the positions this call actually
   * fills with owner-capable values — heap- or slice-typed, the only shapes
   * a view can root at. The marks let rc-insert's last-use move veto these
   * positions: the caller's binding must keep its own reference across the
   * call, because the returned view points into the argument's region and
   * the callee's frame-end drop of its parameter copy must not be that
   * region's last reference. `skipRecv` drops parameter 0 on the
   * borrowed-receiver (mut self) path, whose receiver argument is read
   * without any RC transfer and so can never move.
   */
  sliceReturnBorrowedArgs(sig: FnSignature, skipRecv: boolean): number[] | undefined {
    const owners = sig.sliceReturnOwnerParams;
    if (owners === undefined || owners.size === 0) return undefined;
    const idxs: number[] = [];
    for (const i of owners) {
      if (i >= sig.params.length) continue;
      if (skipRecv && i === 0) continue;
      const pt = sig.params[i]!.type;
      if (isHeap(pt) || isSlice(pt)) idxs.push(i);
    }
    return idxs.length > 0 ? idxs : undefined;
  }
};
}
