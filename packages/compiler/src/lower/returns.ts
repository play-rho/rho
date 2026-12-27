// The lowering pass, returns, the Result-main epilogue and the print/text helpers.

import { Expr, ReturnStmt } from "../ast.js";
import { offsetToLineCol } from "../span.js";
import type { Span } from "../span.js";
import { IrInstr, IrLocal, TRAP_KIND_RESULT_ERR } from "../ir.js";
import {
  ARRAY_HEAP_TYPE_TAG,
  EnumType,
  RhoType,
  VariantLayout,
  WasmVal,
  wasmOf,
} from "../types.js";
import {
  BOOL_TYPE,
  I32_TYPE,
  STRING_TYPE,
  isStringType,
  isUnitType,
  textFormatter,
  unboxedArrayElem,
  unboxedHelperName,
} from "./shared.js";
import type { LowererCtor } from "./core.js";

export function WithReturns<TBase extends LowererCtor>(Base: TBase) {
return class extends Base {

  lowerReturn(stmt: ReturnStmt): void {
    const ret = this.currentSig?.returnType ?? { kind: "prim" as const, name: "unit" as const, wasm: "none" as const, heap: false };
    if (stmt.value === undefined) {
      this.emitDefersAll();
      this.emit({ k: "return" });
      return;
    }
    if (this.resultMain !== undefined) {
      // The Result-main epilogue: the Ok side is an exit (the defers run
      // before the scalar returns), the Err side ends in the failure trap —
      // a trap runs no defers, exactly as it runs no Drop.
      this.emitResultMainReturn(stmt.value, stmt.span, () => this.emitDefersAll());
      return;
    }
    if (isUnitType(ret)) {
      this.evalExpr(stmt.value, undefined);
      this.emitDefersAll();
      this.emit({ k: "return" });
      return;
    }
    // A boundary crossing whose answer is an unboxed-element array: the
    // return boxes every element into the twin the ABI row spells (see
    // `evalBoundaryBoxedArray`). The fn IS the boundary — every return of
    // an exported fn crosses — so the boxing rides the return statement.
    if (
      this.currentSig?.isExport === true &&
      ret.kind === "array" &&
      unboxedArrayElem(ret.elem) !== undefined
    ) {
      const twin = this.evalBoundaryBoxedArray(stmt.value, ret.elem, "ret");
      this.emitDefersAll();
      if (twin !== undefined) {
        this.emit({ k: "return", src: twin.index });
      } else {
        this.emit({ k: "return" });
      }
      return;
    }
    const temp = this.evalToTemp(stmt.value, "ret", true);
    // The return value exists first; then the function's defers run, last
    // registered first; then the frame actually returns.
    this.emitDefersAll();
    if (temp !== undefined) {
      this.emit({ k: "return", src: temp.index });
    } else {
      this.emit({ k: "return" });
    }
  }

  /**
   * The boundary's boxed twin: evaluate `value` — an `Array[T]` expression
   * whose element rides the unboxed s-family storage — and build the BOXED
   * array the boundary's `array-ref` row spells: word-pointer slots, one
   * heap `T` per slot, the layout the host's deep-copy walk reads element by
   * element. The module's own storage stays unboxed (the s-family's win);
   * the crossing hands the host exactly the shape the section row names,
   * element by element — the copy the boundary law performs anyway, moved
   * module-side. The source array local dies at its last read (rc-insert
   * releases it); the twin transfers to the caller like any return value.
   * Returns undefined when the operand is ill-typed (the compile already
   * failed; the caller keeps the wasm valid).
   */
  evalBoundaryBoxedArray(value: Expr, elem: RhoType, label: string): IrLocal | undefined {
    const arr = this.evalToTemp(value, `${label}Arr`);
    if (arr === undefined) return undefined;
    return this.boxUnboxedArrayLocal(arr, elem, label);
  }

  /**
   * The boxing itself over an already-held array local: `len` elements, one
   * boxed `T` per slot pushed into the twin. The source local dies at its
   * last read (rc-insert releases it); the twin transfers like a return.
   */
  boxUnboxedArrayLocal(src: IrLocal, elem: RhoType, label: string): IrLocal {
    const ub = unboxedArrayElem(elem)!;
    const arrType: RhoType = { kind: "array", elem };
    const lenArg = this.newTemp(arrType, `${label}LenArg`);
    this.emit({ k: "loadLocal", dst: lenArg.index, src: src.index, wasm: "i32" });
    const len = this.newTemp(I32_TYPE, `${label}Len`);
    this.emit({ k: "call", dst: len.index, func: "rho_array_len", args: [lenArg.index] });
    const tag = this.emitConstI32(ARRAY_HEAP_TYPE_TAG, `${label}Tag`);
    const twin = this.newTemp(arrType, `${label}Boxed`);
    this.emit({ k: "call", dst: twin.index, func: "rho_array_new_cap", args: [tag.index, len.index] });
    const counter = this.newTemp(I32_TYPE, `${label}I`);
    const zero = this.emitConstI32(0, `${label}Zero`);
    this.emit({ k: "storeLocal", dst: counter.index, src: zero.index, wasm: "i32" });
    const condTemp = this.newTemp(BOOL_TYPE, `${label}Cond`);
    const condInstrs: IrInstr[] = [];
    this.intoList(condInstrs, () => {
      const left = this.newTemp(I32_TYPE, `${label}Left`);
      this.emit({ k: "loadLocal", dst: left.index, src: counter.index, wasm: "i32" });
      this.emit({ k: "binop", dst: condTemp.index, op: "lt", wasm: "i32", lhs: left.index, rhs: len.index });
    });
    const bodyInstrs: IrInstr[] = [];
    this.intoList(bodyInstrs, () => {
      // item = arr.sGet(i): the boxing element read — a fresh heap `T` per
      // slot (the same call the elemBoxed field-write round-trip stages),
      // the receiver borrowed like every element walk's.
      const recv = this.newTemp(arrType, `${label}Recv`);
      this.emit({ k: "loadLocal", dst: recv.index, src: src.index, wasm: "i32" });
      const idx = this.newTemp(I32_TYPE, `${label}Idx`);
      this.emit({ k: "loadLocal", dst: idx.index, src: counter.index, wasm: "i32" });
      const itemTag = this.emitConstI32(ub.structTypeId, `${label}ItemTag`);
      const item = this.newTemp(elem, `${label}Item`);
      this.emit({
        k: "call",
        dst: item.index,
        func: unboxedHelperName("get", ub.layout, false),
        args: [recv.index, idx.index, itemTag.index],
        borrowRecv: true,
      });
      // twin.push(item): the word-slot push moves the fresh element in, the
      // same transfer law the array literal's pushes keep.
      const pushRecv = this.newTemp(arrType, `${label}PushRecv`);
      this.emit({ k: "loadLocal", dst: pushRecv.index, src: twin.index, wasm: "i32" });
      const pushItem = this.newTemp(elem, `${label}PushItem`);
      this.emit({ k: "loadLocal", dst: pushItem.index, src: item.index, wasm: "i32" });
      this.emit({ k: "call", func: "rho_array_push", args: [pushRecv.index, pushItem.index] });
      const step = this.newTemp(I32_TYPE, `${label}Step`);
      const one = this.emitConstI32(1, `${label}One`);
      this.emit({ k: "binop", dst: step.index, op: "add", wasm: "i32", lhs: counter.index, rhs: one.index });
      this.emit({ k: "storeLocal", dst: counter.index, src: step.index, wasm: "i32" });
    });
    this.emit({ k: "while", condInstrs, cond: condTemp.index, body: bodyInstrs });
    return twin;
  }

  /**
   * The Result-main epilogue: evaluate the `Result[T, E]` value a `main` is
   * about to return and split it the way the runtime contract needs.
   *
   * - `Ok(v)`: extract the payload and return it as the scalar main result —
   *   byte-for-byte the exit a `v`-typed main would have produced (the value
   *   printed by a quiet host, the status relayed by `_start`). The Result
   *   object itself stays a frame local, released by the ordinary frame-end
   *   disposal walk.
   * - `Err(e)`: the run is a failed run. One diagnostic line goes to stderr —
   *   `error: <payload> at <file>:<line>:<col>` — where the payload renders
   *   exactly the way `print` renders the same value (the Show source shape
   *   for an enum: `NotFound`, `NotFound(3)`, `NotFound("gone")`), and the
   *   position is the source site that produced the Err (an explicit
   *   `return`, a `?` site, or main's tail). The trap record then carries
   *   kind `TRAP_KIND_RESULT_ERR` (with the payload's string address when E
   *   is `string`, so a host can quote it) and the function traps — the same
   *   shape an `assert` failure takes, which is what makes the diagnostic
   *   and the nonzero exit work under every engine, wasmtime included.
   */
  emitResultMainReturn(value: Expr, site: Span, after: () => void): void {
    const main = this.resultMain!;
    const resTemp = this.evalToTemp(value, "mainRes");
    if (resTemp === undefined) {
      // Ill-typed operand (compile already failed): keep the wasm valid.
      after();
      this.emit({ k: "return" });
      return;
    }
    const resultEnum = main.fnType as EnumType;
    const okVariant = resultEnum.def.variants[0]!;
    const errVariant = resultEnum.def.variants[1]!;
    const tagTemp = this.newTemp(I32_TYPE, "mainTag");
    const zeroTemp = this.newTemp(I32_TYPE, "okTag");
    const isOkTemp = this.newTemp(BOOL_TYPE, "mainIsOk");
    this.emit({ k: "enumTag", dst: tagTemp.index, local: resTemp.index });
    this.emit({ k: "const", dst: zeroTemp.index, wasm: "i32", value: 0 });
    this.emit({
      k: "binop",
      dst: isOkTemp.index,
      op: "eq",
      wasm: "i32",
      lhs: tagTemp.index,
      rhs: zeroTemp.index,
    });

    const thenList: IrInstr[] = [];
    this.intoList(thenList, () => {
      // A unit main returns nothing on the Ok path; the branch must still
      // terminate explicitly, or the code after the `if` would run on Ok.
      if (wasmOf(main.okType) === "none") {
        after();
        this.emit({ k: "return" });
        return;
      }
      const okTemp = this.newTemp(main.okType, "mainOk");
      this.emit({
        k: "loadPayload",
        dst: okTemp.index,
        local: resTemp.index,
        slot: 0,
        offset: okVariant.slots[0]!.offset,
        wasm: wasmOf(main.okType) as WasmVal,
        heap: okVariant.slots[0]!.heap,
      });
      after();
      this.emit({ k: "return", src: okTemp.index });
    });

    const elseList: IrInstr[] = [];
    this.intoList(elseList, () => {
      this.emitResultMainErr(resTemp, errVariant, main.errType, site);
    });

    this.emit({ k: "if", cond: isOkTemp.index, then: thenList, else: elseList });
  }

  /**
   * The Err side of the Result-main epilogue: extract the payload from the
   * `Result` value in `res`, print the diagnostic line, stamp the record and
   * trap. See `emitResultMainErrDiagnose` for the line's exact shape.
   */
  emitResultMainErr(
    res: IrLocal,
    errVariant: VariantLayout,
    errType: RhoType,
    site: Span,
  ): void {
    // The payload, when the error type carries one the module can hold.
    let payload: IrLocal | undefined;
    if (wasmOf(errType) !== "none") {
      payload = this.newTemp(errType, "mainErr");
      this.emit({
        k: "loadPayload",
        dst: payload.index,
        local: res.index,
        slot: 0,
        offset: errVariant.slots[0]!.offset,
        wasm: wasmOf(errType) as WasmVal,
        heap: errVariant.slots[0]!.heap,
      });
    }
    this.emitResultMainErrDiagnose(payload, errType, site);
  }

  /**
   * The Err diagnostic of a Result main whose payload is already extracted
   * (the `?` short-circuit path).
   */
  emitResultMainErrPayload(payload: IrLocal, errType: RhoType, site: Span): void {
    this.emitResultMainErrDiagnose(payload, errType, site);
  }

  /**
   * The failure line itself: `error: <payload> at <file>:<line>:<col>` on
   * stderr, then the kind-7 trap record and the trap that ends the run. The
   * payload renders exactly the way `print` renders the same value — a
   * printable scalar through its formatter, a string raw, an enum through
   * the Show impl the checker resolved for the epilogue (`mainErrShow`: a
   * user impl, else the synthesized default — `NotFound`, `NotFound(3)`,
   * `NotFound("gone")`, `Bad(3, "x")` in the Show source shape); an enum no
   * printer can serve falls back to the matched variant's name. The record
   * carries the payload string's address when E is `string`, so a host can
   * quote the exact payload.
   */
  emitResultMainErrDiagnose(payload: IrLocal | undefined, errType: RhoType, site: Span): void {
    // `error: ` — a static immortal word.
    this.emitPrintStatic("error: ", 0);

    let recordText: IrLocal | undefined;
    if (errType.kind === "enum") {
      const showFn = this.check.mainErrShow;
      if (showFn !== undefined && payload !== undefined) {
        const text = this.newTemp(STRING_TYPE, "mainErrText");
        this.emit({ k: "call", dst: text.index, func: showFn, args: [payload.index] });
        recordText = text;
      } else {
        recordText = this.emitEnumVariantName(payload, errType);
      }
    } else if (payload !== undefined) {
      recordText = this.localAsText(payload, errType, "mainErrText");
    }
    if (recordText !== undefined) {
      if (isStringType(errType)) {
        // The print consumes its string (rho_print drops it); the trap record
        // below carries the ORIGINAL's address, so the printed text rides a
        // dup and the original is consumed exactly once, by the record's call.
        const printCopy = this.newTemp(STRING_TYPE, "errPrintCopy");
        this.emit({ k: "dup", dst: printCopy.index, src: recordText.index });
        this.emitPrintText(printCopy);
      } else {
        // No recorded payload address: the print consumes the rendered text
        // outright — a fresh string off the Show call, or the static word the
        // fallback loaded (rho_print's drop is a no-op on pool immortals).
        this.emitPrintText(recordText);
      }
    }

    // ` at <file>:<line>:<col>\n` — the producing site, baked in at compile
    // time from the module's source and display path.
    this.emitPrintStatic(this.siteSuffix(site), 1);

    // The record: kind 7, the payload string's address when there is one,
    // and the source offset the host resolves to the same file:line:col.
    const recordPayload =
      recordText !== undefined && isStringType(errType)
        ? recordText
        : this.emitConstI32(0, "err.noPayload");
    this.emit({
      k: "call",
      func: "__rho_trap",
      args: [
        this.emitConstI32(TRAP_KIND_RESULT_ERR, "err.kind").index,
        recordPayload.index,
        this.emitConstI32(0, "err.zeroLength").index,
        this.emitConstI32(site.start, "err.offset").index,
        this.emitConstI32(0, "err.zeroMsgPtr").index,
        this.emitConstI32(0, "err.zeroMsgLen").index,
      ],
    });
  }

  /** `rho_print(fd 2, text, newline 0)` for an already-rendered text local. */
  emitPrintText(text: IrLocal): void {
    const fd = this.emitConstI32(2, "fd");
    const nonewline = this.emitConstI32(0, "nonewline");
    this.emit({ k: "call", func: "rho_print", args: [fd.index, text.index, nonewline.index] });
  }

  /** Emit `rho_print(fd 2, text, newline)` for a compile-time string. */
  emitPrintStatic(text: string, newline: number): void {
    const entry = this.addString(text);
    const str = this.newTemp(STRING_TYPE, "errStatic");
    this.emit({ k: "loadStaticString", dst: str.index, dataOffset: entry.offset, len: entry.len });
    const fd = this.emitConstI32(2, "fd");
    const nl = this.emitConstI32(newline, "newline");
    this.emit({ k: "call", func: "rho_print", args: [fd.index, str.index, nl.index] });
  }

  /**
   * The ` at <file>:<line>:<col>` suffix for a source span: the same
   * file:line:col spelling the compile diagnostics and the trap reports use,
   * computed from the module's own source and display path. The newline
   * itself is not part of the text — the print's newline flag adds it.
   * Without either (a host that compiled without them) the suffix stays
   * position-less — the payload line still says what failed.
   */
  siteSuffix(site: Span): string {
    if (this.sourceText === undefined || this.displayPath === undefined) {
      return "";
    }
    const lineCol = offsetToLineCol(this.sourceText, site.start);
    const file = this.displayPath.length > 0 ? this.displayPath : "<main>";
    return ` at ${file}:${lineCol.line}:${lineCol.col}`;
  }

  /**
   * Render an enum value as its matched variant's name: a dispatch over the
   * enum def's tags, each arm loading one static immortal word. The value
   * local must already hold the enum object.
   */
  emitEnumVariantName(value: IrLocal | undefined, type: RhoType): IrLocal | undefined {
    const text = this.newTemp(STRING_TYPE, "errVariant");
    this.emit({ k: "declareLocal", local: text.index });
    const word = (name: string): IrInstr[] => {
      const entry = this.addString(name);
      return [{ k: "loadStaticString", dst: text.index, dataOffset: entry.offset, len: entry.len }];
    };
    if (value === undefined || type.kind !== "enum") {
      // Unreachable when the checker admitted the type; keep wasm valid.
      this.emitInstrs(word("<error>"));
      return text;
    }
    const tagTemp = this.newTemp(I32_TYPE, "errTag");
    this.emit({ k: "enumTag", dst: tagTemp.index, local: value.index });
    // One `if` chain, built bottom-up like the match dispatch: variant counts
    // are small and the path runs once, on the way out.
    let chain: IrInstr[] = word(type.def.variants[type.def.variants.length - 1]!.name);
    for (let i = type.def.variants.length - 2; i >= 0; i--) {
      const tag = this.emitConstI32(i, "variantTag");
      const eq = this.newTemp(BOOL_TYPE, "tagEq");
      this.emit({ k: "binop", dst: eq.index, op: "eq", wasm: "i32", lhs: tagTemp.index, rhs: tag.index });
      chain = [{ k: "if", cond: eq.index, then: word(type.def.variants[i]!.name), else: chain }];
    }
    this.emitInstrs(chain);
    return text;
  }

  /**
   * Render a LOCAL of a printable type as text — the local-based twin of
   * `evalAsText`: strings pass through, bools pick a static word, every other
   * printable scalar goes through its formatter call.
   */
  localAsText(local: IrLocal, type: RhoType, label: string): IrLocal | undefined {
    if (isStringType(type)) return local;
    if (type.kind === "prim" && type.name === "bool") {
      const text = this.newTemp(STRING_TYPE, label);
      this.emit({ k: "declareLocal", local: text.index });
      const word = (value: string): IrInstr[] => {
        const entry = this.addString(value);
        return [{ k: "loadStaticString", dst: text.index, dataOffset: entry.offset, len: entry.len }];
      };
      this.emit({ k: "if", cond: local.index, then: word("true"), else: word("false") });
      return text;
    }
    const formatter = textFormatter(type);
    if (formatter === undefined) return undefined;
    const text = this.newTemp(STRING_TYPE, label);
    this.emit({ k: "call", dst: text.index, func: formatter, args: [local.index] });
    return text;
  }
};
}
