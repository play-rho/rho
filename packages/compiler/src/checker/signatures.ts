// Export and extern signature diagnostics plus the value-struct carrier types — moved verbatim from checker.ts.

import { boundaryAbiValue, isArrayValue, isObjectValue } from "../abi.js";
import { Span } from "../span.js";
import { RhoType, isV128, typeName } from "../types.js";
import { Checker } from "./core.js";
import { RESERVED_EXPORT_NAMES, exportRestriction, externRestriction } from "./names.js";
import { inlineGroupNoun } from "./overload-types.js";

/**
 * The checks every root-module `pub fn` must pass before it becomes a wasm
 * export: the signature stays inside the boundary value set (scalars plus,
 * this milestone, `string`, `Bytes` and `Array[byte]` — pointer/length pairs
 * over the `rho_abi_alloc`/`rho_abi_free` ownership contract — and the
 * composite kinds `struct`, `enum`, `Option[T]` and `Result[T, E]`, which
 * cross as the heap objects they already are, shaped by the section's v1
 * records over `rho_abi_alloc_obj`/`rho_abi_free`; see `boundaryAbiValue`
 * and wasm/emit.ts) and the name does not collide with the module's own
 * exports. Only the type errors and the name collision are reported here;
 * the caller has already rejected the generic form.
 */
/**
 * The first value struct — or INLINE enum — a boundary type reaches, through
 * heap composites (struct fields, enum payloads, Option/Result inners, weak
 * inners) — the carrier an E0214/E0223 boundary diagnostic names when the
 * offending group is not the parameter itself but a field inside it.
 * Collections are not walked: their element types are refused at the type
 * position, and the boundary set has no collection-composite kind to begin
 * with.
 */
export function valueStructInsideBoundary(type: RhoType, depth: number): RhoType | undefined {
  if (depth > 8) return undefined;
  if (type.kind === "struct") {
    if (type.def.value === true) return type;
    for (const field of type.def.fields) {
      const hit = valueStructInsideBoundary(field.type, depth + 1);
      if (hit !== undefined) return hit;
    }
    return undefined;
  }
  if (type.kind === "enum") {
    if (type.def.inline === true) return type;
    for (const variant of type.def.variants) {
      for (const slot of variant.slots) {
        const hit = valueStructInsideBoundary(slot.type, depth + 1);
        if (hit !== undefined) return hit;
      }
    }
    return undefined;
  }
  if (type.kind === "weak") return valueStructInsideBoundary(type.inner, depth + 1);
  return undefined;
}

export function exportSignatureDiagnostics(
  checker: Checker,
  name: string,
  nameSpan: Span,
  params: { type: RhoType; nameSpan: Span }[],
  returnType: RhoType,
): void {
  if (RESERVED_EXPORT_NAMES.has(name)) {
    checker.error(
      exportRestriction(name, "collides with a name the compiled module exports; pick another"),
      nameSpan,
      "E0201",
    );
  }
  for (const param of params) {
    if (param.type.kind === "error") continue;
    // A value struct never crosses the host boundary (E0214): it is an
    // inline group of wasm locals, and the ABI carries single values and
    // heap pointers — directly, or nested inside a composite parameter
    // (the section cannot record an inline group, so the whole composite
    // refuses with it). Checked first so the diagnostic names the
    // value-type law; the refused site skips the boundary set's message.
    if (!checker.refuseValueStructPlacement(param.type, param.nameSpan, "export boundary")) {
      continue;
    }
    const inside = valueStructInsideBoundary(param.type, 0);
    if (inside !== undefined) {
      checker.error(
        exportRestriction(
          name,
          `takes a '${typeName(param.type)}' parameter that contains '${typeName(inside)}' — ${inlineGroupNoun(inside)} is an inline group of wasm locals and cannot cross the host boundary, so no composite carrying one can either; export a plain struct instead`,
        ),
        param.nameSpan,
        "E0214",
      );
      continue;
    }
    const ok = boundaryAbiValue(param.type) !== undefined;
    if (!ok) {
      checker.error(
        exportRestriction(
          name,
          isV128(param.type)
            ? `takes a V128 parameter — the JavaScript/WebAssembly API cannot pass 128-bit vectors, so V128 never crosses the host boundary; keep it inside the module's own (non-pub) functions`
            : `takes a '${typeName(param.type)}' parameter — exported parameters support i32, i64, f32, f64, byte, bool, char, string, Bytes, Array[byte], the typed scalar arrays (Array of i32, i64, f32, f64, bool or char), structs, enums, Option and Result so far`,
        ),
        param.nameSpan,
        "E0201",
      );
    }
  }
  if (returnType.kind !== "error") {
    // A result may be any boundary value, or unit (nothing comes back — the
    // section simply omits it, which `boundaryAbiValue` does not cover).
    // A value struct refuses first with its own E0214 wording, directly or
    // nested inside a composite result.
    if (!checker.refuseValueStructPlacement(returnType, nameSpan, "export boundary")) {
      return;
    }
    const inside = valueStructInsideBoundary(returnType, 0);
    if (inside !== undefined) {
      checker.error(
        exportRestriction(
          name,
          `returns a '${typeName(returnType)}' that contains '${typeName(inside)}' — ${inlineGroupNoun(inside)} is an inline group of wasm locals and cannot cross the host boundary, so no composite carrying one can either; export a plain struct instead`,
        ),
        nameSpan,
        "E0214",
      );
      return;
    }
    const ok =
      returnType.kind === "prim" && returnType.name === "unit"
        ? true
        : boundaryAbiValue(returnType) !== undefined;
    if (!ok) {
      checker.error(
        exportRestriction(
          name,
          isV128(returnType)
            ? `returns V128 — the JavaScript/WebAssembly API cannot pass 128-bit vectors, so V128 never crosses the host boundary; keep it inside the module's own (non-pub) functions`
            : `returns '${typeName(returnType)}' — exported results support i32, i64, f32, f64, byte, bool, char, unit, string, Bytes, Array[byte], the typed scalar arrays (Array of i32, i64, f32, f64, bool or char), structs, enums, Option and Result so far`,
        ),
        nameSpan,
        "E0201",
      );
    }
  }
}

/**
 * The checks every extern declaration must pass before its call sites compile
 * to a wasm import: the signature stays inside the FLAT boundary value set
 * (`boundaryAbiValue` — scalars plus `string`, `Bytes` and `Array[byte]`),
 * plus `unit` as a result. A rich value crosses as ONE wasm i32 — the heap
 * object's pointer, its length in the header at +12 — so the import keeps
 * the flat scalar shape an import section spells; the ownership law is the
 * export side's read backwards: a rich parameter is a BORROW (the module
 * owns the object, releases it through its own reference counting after the
 * call, and the host must not retain the pointer past the call), and a rich
 * result is a pointer the host allocated through the module's exported
 * `rho_abi_alloc` (0 reports allocation failure and the call site traps —
 * see wasm/abiwrappers.ts, wasm/emit.ts). The composite kinds (`struct`,
 * `enum`, `Option`, `Result`) and the typed scalar arrays (`Array[i32]` and
 * friends) cross on the EXPORT side (rho_abi v1 / collections by copy) but
 * stay rejected here: an extern's composite or array parameter would
 * hand the host a borrow of a whole object tree (or of a slot-strided
 * element buffer) and its result would ask the host to build one — both
 * valid future mappings, not yet wired through the glue's import wrappers.
 * Anything richer still (a tuple, an Array[string], a closure/fn-typed
 * parameter) has no mapping layer to travel by.
 * Each diagnostic names the offending parameter (unlike the export wording,
 * which names only the type): an extern's params come from a signature the
 * author wrote, and the fix is per parameter.
 */
export function externSignatureDiagnostics(
  checker: Checker,
  name: string,
  params: { name: string; type: RhoType; nameSpan: Span }[],
  returnType: RhoType,
  returnSpan: Span,
): void {
  for (const param of params) {
    if (param.type.kind === "error") continue;
    // A value struct never crosses the host boundary (E0214) — checked
    // first so the diagnostic names the value-type law.
    if (!checker.refuseValueStructPlacement(param.type, param.nameSpan, "extern boundary")) {
      continue;
    }
    const value = boundaryAbiValue(param.type);
    const ok = value !== undefined && !isObjectValue(value) && !isArrayValue(value);
    if (!ok) {
      checker.error(
        externRestriction(
          name,
          isV128(param.type)
            ? `takes a V128 parameter ('${param.name}') — the JavaScript/WebAssembly API cannot pass 128-bit vectors, so V128 never crosses the host boundary; keep it inside the module's own functions`
            : `takes a '${typeName(param.type)}' parameter ('${param.name}') — extern parameters support i32, i64, f32, f64, byte, bool, char, string, Bytes and Array[byte] so far (the typed scalar arrays are export-side only)`,
        ),
        param.nameSpan,
        "E0202",
      );
    }
  }
  if (returnType.kind !== "error") {
    // A result may be any boundary value, or unit (nothing comes back — the
    // section simply omits it, which `boundaryAbiValue` does not cover).
    // A value struct refuses first with its own E0214 wording.
    if (!checker.refuseValueStructPlacement(returnType, returnSpan, "extern boundary")) {
      return;
    }
    const value =
      returnType.kind === "prim" && returnType.name === "unit" ? undefined : boundaryAbiValue(returnType);
    const ok =
      value === undefined
        ? returnType.kind === "prim" && returnType.name === "unit"
        : !isObjectValue(value) && !isArrayValue(value);
    if (!ok) {
      checker.error(
        externRestriction(
          name,
          isV128(returnType)
            ? `returns V128 — the JavaScript/WebAssembly API cannot pass 128-bit vectors, so V128 never crosses the host boundary; keep it inside the module's own functions`
            : `returns '${typeName(returnType)}' — extern results support i32, i64, f32, f64, byte, bool, char, unit, string, Bytes and Array[byte] so far (the typed scalar arrays are export-side only)`,
        ),
        returnSpan,
        "E0202",
      );
    }
  }
}

