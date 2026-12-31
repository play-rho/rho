// Export and extern signature diagnostics plus the value-struct carrier types.

import {
  ARRAY_ELEMENT_KINDS,
  INVOKE_AREA_BYTES,
  boundaryAbiValue,
  fnInvokeLayout,
  invokeSetValue,
  isArrayValue,
  isCollectionValue,
  isObjectValue,
  valueReachesPackedArray,
  type RhoAbiValueType,
} from "../abi.js";
import { RECOVERY_NAME } from "../ast.js";
import { boundaryTableValueReachesUnboxed } from "../grouparray.js";
import { Span } from "../span.js";
import { RhoType, isGroupType, isSlice, isVecValue, typeName } from "../types.js";
import { Checker } from "./core.js";
import { RESERVED_EXPORT_NAMES, exportRestriction, externRestriction } from "./names.js";
import { inlineGroupNoun } from "./overload-types.js";

/**
 * The checks every root-module export must pass before it becomes a wasm
 * export: the name does not collide with the module's own exports; the
 * signature stays inside the boundary value set (scalars plus `string`,
 * `Bytes` and `Array[byte]` — pointer/length pairs over the
 * `rho_abi_alloc`/`rho_abi_free` ownership contract — and the composite
 * kinds `struct`, `enum`, `Option[T]` and `Result[T, E]`, which cross as the
 * heap objects they already are, shaped by the section's v1 records over
 * `rho_abi_alloc_obj`/`rho_abi_free`; see `boundaryAbiValue` and
 * wasm/emit.ts); and — the export closure — every TYPE the signature reaches
 * through its composites is `pub` (E0304) and carries no member outside the
 * boundary set (E0305, the path spelled `fn → Type.field → Member`). Only
 * the type errors and the name collision are reported here; the caller has
 * already rejected the generic form.
 */
/**
 * The boundary element set an `Array[T]` crosses with: `byte` (the
 * byte-packed kind) plus the typed scalar arrays the ABI carries — the same
 * set abi.ts's `ARRAY_ELEMENT_KINDS` spells. An array over anything else —
 * strings, heap composites — has no section kind and refuses at the
 * boundary (E0305's array clause names it).
 */
function isBoundaryArrayElem(name: string): boolean {
  return name === "byte" || name in ARRAY_ELEMENT_KINDS;
}

/**
 * The fn-value boundary's invoke-set diagnostics: one fn parameter's own
 * signature stays inside the invoke set (the boundary scalars, `string`,
 * `Bytes`, `Array[byte]` and the typed scalar arrays — the kinds a host
 * builds and reads through `rho_abi_alloc` alone) and its packed layout
 * fits the module's fixed invoke area (`INVOKE_AREA_BYTES`). A member
 * outside the set, or a layout past the area, refuses at the declaration
 * with the set named — E0313, the invoke door has no other spelling.
 */
export function fnInvokeDiagnostics(checker: Checker, externName: string, fnType: Extract<RhoType, { kind: "fn" }>, span: Span): void {
  const refuseMember = (what: string, member: RhoType): void => {
    checker.error(
      externRestriction(
        externName,
        `carries a callback whose ${what} is a '${typeName(member)}' — an fn value's parameters and result carry the invoke set only (the boundary scalars, string, Bytes, Array[byte]): the invoke area has no composite spelling; pass the scalars instead, or capture the shape in the closure`,
      ),
      span,
      "E0313",
    );
  };
  const values: RhoAbiValueType[] = [];
  for (const param of fnType.params) {
    if (param.kind === "error") continue;
    const value = invokeSetValue(param);
    if (value === undefined) {
      refuseMember("parameter", param);
      return;
    }
    values.push(value);
  }
  const retUnit = fnType.ret.kind === "prim" && fnType.ret.name === "unit";
  let result: RhoAbiValueType | undefined;
  if (!retUnit) {
    if (fnType.ret.kind === "error") return;
    result = invokeSetValue(fnType.ret);
    if (result === undefined) {
      refuseMember("result", fnType.ret);
      return;
    }
  }
  const layout = fnInvokeLayout(values, result);
  if (layout.total > INVOKE_AREA_BYTES) {
    checker.error(
      externRestriction(
        externName,
        `carries a callback whose packed arguments need ${layout.total} bytes — the invoke area holds ${INVOKE_AREA_BYTES}: shorten the callback's parameter list (the area is a fixed region, never grown)`,
      ),
      span,
      "E0313",
    );
  }
}

/**
 * The clause naming WHY one member of a reached type cannot cross the host
 * boundary — the per-kind voice E0305 spells after the path. The member is
 * spelled by `typeName` in the message itself.
 */
function boundaryMemberClause(member: RhoType): string {
  if (member.kind === "fn") {
    return "a closure or fn value is a heap object the host ABI cannot pass — keep the member inside the module's own (non-exported) types, or spell the operation as an export the host calls";
  }
  if (member.kind === "prim" && isVecValue(member)) {
    return "the JavaScript/WebAssembly API cannot pass 128-bit vectors, so a SIMD vector never crosses the host boundary — carry the lanes as scalar members instead, or keep the member inside the module";
  }
  if (member.kind === "handle" && member.def.dynamic === true) {
    return "the builtin dynamic is an opaque JavaScript value the host table names — the wire trio reads composites by shape records, and a table row is not a shape a descriptor can spell, so the dynamic crosses at a signature's own position only; take the dynamic as the parameter or result itself, or carry the fields you need as ordinary boundary types";
  }
  if (member.kind === "dyn") {
    return "a trait object dispatches through a vtable the host ABI cannot carry — keep the member inside the module, or export a plain struct with the data the host needs";
  }
  if (isSlice(member)) {
    return "a slice view is a borrowing three-i32 group with no host ABI kind — export the owning array, or flatten the bounds into scalar parameters";
  }
  if (member.kind === "map" || member.kind === "set") {
    return "a Map/Set crosses the boundary only over the key kinds its table row serves (the integer scalars, bool, char, string, Bytes) — a composite key has no equality the boundary's insert door can carry; key the entries by a scalar or a string, or export the pairs as a plain struct";
  }
  if (member.kind === "weak") {
    return "a weak reference is a borrow the host cannot own — export the strong value, or drop the member from the exported shape";
  }
  if (member.kind === "array") {
    const elem = member.elem;
    if (elem.kind === "enum") {
      return "an array over enum values has no section kind (the element walk serves string and exported-struct elements) — export the elements as Array of a plain struct, or flatten them into a struct's fields";
    }
    return "the boundary carries Array[byte], the typed scalar arrays (Array of i32, i64, f32, f64, bool or char), Array[string], Array over an exported struct and Array over a '#[repr(packed)]' struct (the packed bytes cross out as one Uint8Array) — an array over this element has no element kind; flatten the elements into a plain struct's fields, or keep the member inside the module";
  }
  if (member.kind === "enum" && member.def.genericBase === "Result") {
    return "a Result nested inside a composite has no throw to ride — the error-throwing mapping only works at a signature's top level; move the Result to the export's own result type, or carry the arms in a plain struct";
  }
  if (member.kind === "enum" && member.def.genericBase === "Option") {
    return "an Option nested inside an Option collapses — both None and Some(None) read as null in JavaScript and the arms would collide; wrap the inner in a plain struct, or flatten the shape";
  }
  // The recursion clause: the caller reports it when a composite re-enters
  // itself on one path.
  return "the type reaches itself through its members — the section spells every field's and payload's shape inline, so a recursive type has no finite record to carry; break the cycle or restructure the type";
}

/**
 * The export-closure walk: one signature side's composites (heap structs,
 * boxed enums, Option, Result), checked member by member against the host
 * boundary. Each type the walk ENTERS must be `pub` (E0304 — the
 * private-in-public law: a type the module's ABI names and shapes cannot be
 * private), and each member it carries must stay inside the boundary value
 * set (E0305 for closures, trait objects, slice views, maps, sets, weak
 * references, heap-element arrays, nested Results and Option-in-Option;
 * E0220 keeps the value-struct family's own voice for inline-group members).
 * The message spells the PATH — `decode → Image.pixels → Slice[byte]` — one
 * segment per container crossing, the offending member's type last. The
 * walk reports the FIRST refusal it reaches (depth-first in declaration
 * order) and stops; the caller then skips the boundary-set check for that
 * signature side (the member law already said why).
 *
 * Returns true when a diagnostic was reported.
 */
/**
 * The two voices the walk reports through: a signature side's (`exported
 * function 'decode' takes a 'Image' parameter whose export closure ...`) and
 * an annotated type's own (`exported type 'Image' carries a member ...`).
 */
interface ClosureVoice {
  member(path: string[], member: RhoType, code: "E0220" | "E0305", clause: string): void;
  privacy(path: string[], type: RhoType): void;
}

function signatureClosureVoice(
  checker: Checker,
  fnName: string,
  what: "takes" | "returns",
  root: RhoType,
  span: Span,
): ClosureVoice {
  return {
    member(path, member, code, clause) {
      const pathText = [...path, typeName(member)].join(" → ");
      checker.error(
        exportRestriction(
          fnName,
          `${what} a '${typeName(root)}' whose export closure carries a member that cannot cross the host boundary: ${pathText} — ${clause}`,
        ),
        span,
        code,
      );
    },
    privacy(path, type) {
      const name = typeName(type);
      const pathText = [...path, name].join(" → ");
      checker.error(
        exportRestriction(
          fnName,
          `${what} a '${typeName(root)}' whose export closure reaches '${name}', which is not pub — every type a module export crosses the host ABI with is named and shaped there, so it must be pub (the path ${pathText}): make '${name}' pub, or #[export] a pub type instead`,
        ),
        span,
        "E0304",
        { data: { fix: "make-pub", name } },
      );
    },
  };
}

export function exportedTypeClosureVoice(checker: Checker, typeNameText: string, span: Span): ClosureVoice {
  return {
    member(path, member, code, clause) {
      const pathText = [...path, typeName(member)].join(" → ");
      checker.error(
        `exported type '${typeNameText}' carries a member that cannot cross the host boundary: ${pathText} — ${clause}`,
        span,
        code,
      );
    },
    privacy(path, type) {
      const name = typeName(type);
      const pathText = [...path, name].join(" → ");
      checker.error(
        `exported type '${typeNameText}' reaches '${name}', which is not pub — every type a module export crosses the host ABI with is named and shaped there, so it must be pub (the path ${pathText}): make '${name}' pub, or #[export] a pub type instead`,
        span,
        "E0304",
        { data: { fix: "make-pub", name } },
      );
    },
  };
}

export function exportClosureWalk(
  checker: Checker,
  voice: ClosureVoice,
  root: RhoType,
): boolean {
  if (root.kind === "error") return false;

  /**
   * One branch of the walk. `path` carries the segments spelled so far (the
   * function's or type's head, then one `Container.member` segment per
   * crossing); the refused member's own spelling joins as the last segment
   * at the report sites. `active` holds the composite defs on THIS branch —
   * copied per descent like boundaryAbiValue's set, so a diamond walks its
   * two arms independently and only a re-entry on one path is a recursive
   * shape. `nested` mirrors boundaryAbiValue's depth law: false only at the
   * signature's own type (a top-level Result walks its arms — the
   * error-throwing mapping lives exactly there), true for every member
   * position (a nested Result has no throw to ride; an Option inside an
   * Option collapses at any depth, both reading as null).
   */
  const visit = (type: RhoType, path: string[], active: Set<object>, nested: boolean): boolean => {
    if (type.kind === "error") return false;
    // The element-walking collections: each rides its own section kind, so
    // the walk judges the key/elem against the boundary key law (the same
    // one abi.ts's mapping applies — the integer scalars, bool, char, string
    // and Bytes; a composite or float key has no insert-door equality) and
    // descends into the value edge like any member position.
    if (type.kind === "map") {
      const keyOk =
        type.key.kind === "bytes" ||
        (type.key.kind === "prim" && type.key.name !== "unit" && type.key.name !== "f32" && type.key.name !== "f64");
      if (!keyOk) {
        voice.member([...path, `${typeName(type)}.key`], type.key, "E0305", boundaryMemberClause(type));
        return true;
      }
      if (visit(type.val, [...path, `${typeName(type)}.value`], active, true)) return true;
      return false;
    }
    if (type.kind === "set") {
      const elemOk =
        type.elem.kind === "bytes" ||
        (type.elem.kind === "prim" && type.elem.name !== "unit" && type.elem.name !== "f32" && type.elem.name !== "f64");
      if (!elemOk) {
        voice.member([...path, `${typeName(type)}.elem`], type.elem, "E0305", boundaryMemberClause(type));
        return true;
      }
      return false;
    }
    // Composites are the only kinds the walk ENTERS; everything else is one
    // leaf judgement (in the set, or refused with its kind's clause).
    if (type.kind === "struct") {
      if (type.def.value === true) {
        voice.member(
          path,
          type,
          "E0220",
          `${inlineGroupNoun(type)} is an inline group of wasm locals and cannot cross the host boundary, so no composite carrying one can either — export a plain struct instead`,
        );
        return true;
      }
      if (active.has(type.def)) {
        voice.member(path, type, "E0305", boundaryMemberClause(type));
        return true;
      }
      // The privacy law first: a reached type that is not pub refuses before
      // its members are judged (the fix is at the declaration, not the
      // members).
      const bare = type.def.genericBase ?? type.def.name;
      const entry = checker.typeDecls.get(bare);
      if (entry !== undefined && !entry.isPub) {
        voice.privacy(path, type);
        return true;
      }
      const branch = new Set(active);
      branch.add(type.def);
      for (const field of type.def.fields) {
        if (visit(field.type, [...path, `${typeName(type)}.${field.name}`], branch, true)) return true;
      }
      return false;
    }
    if (type.kind === "enum") {
      if (type.def.inline === true) {
        voice.member(
          path,
          type,
          "E0220",
          `${inlineGroupNoun(type)} is an inline group of wasm locals and cannot cross the host boundary, so no composite carrying one can either — export a plain struct instead`,
        );
        return true;
      }
      if (active.has(type.def)) {
        voice.member(path, type, "E0305", boundaryMemberClause(type));
        return true;
      }
      const bare = type.def.genericBase ?? type.def.name;
      const entry = checker.typeDecls.get(bare);
      if (entry !== undefined && !entry.isPub) {
        voice.privacy(path, type);
        return true;
      }
      // The nested-composite rules the boundary table carries (the same
      // depth law boundaryAbiValue walks): a Result has no mapping layer
      // inside a composite — the error-throwing mapping lives exactly at a
      // signature's top level — and an Option inside an Option collapses at
      // any depth (both None and Some(None) read as null in JavaScript).
      if (type.def.genericBase === "Result") {
        if (nested) {
          voice.member(path, type, "E0305", boundaryMemberClause(type));
          return true;
        }
        const branch = new Set(active);
        branch.add(type.def);
        const okType = type.def.typeArgs?.[0];
        const errType = type.def.typeArgs?.[1];
        if (okType !== undefined) {
          if (visit(okType, [...path, `${typeName(type)}.Ok`], branch, true)) return true;
        }
        if (errType !== undefined) {
          if (visit(errType, [...path, `${typeName(type)}.Err`], branch, true)) return true;
        }
        return false;
      }
      if (type.def.genericBase === "Option") {
        const inner = type.def.typeArgs?.[0];
        if (inner === undefined || (inner.kind === "enum" && inner.def.genericBase === "Option")) {
          voice.member(path, type, "E0305", boundaryMemberClause(type));
          return true;
        }
        const branch = new Set(active);
        branch.add(type.def);
        return visit(inner, [...path, `${typeName(type)}.Some`], branch, true);
      }
      const branch = new Set(active);
      branch.add(type.def);
      for (const variant of type.def.variants) {
        for (const slot of variant.slots) {
          if (visit(slot.type, [...path, `${typeName(type)}.${variant.name}`], branch, true)) return true;
        }
      }
      return false;
    }
    // Leaf kinds: the boundary set's own crossings pass; everything else
    // refuses with its kind's clause. A SIMD vector member never crosses
    // (no 128-bit wire) — the clause names the scalar-members cure.
    if (type.kind === "prim") {
      if (isVecValue(type)) {
        voice.member(path, type, "E0305", boundaryMemberClause(type));
        return true;
      }
      return false; // the scalars and string cross
    }
    if (type.kind === "bytes") return false;
    // A handle is a leaf crossing     // A handle is a leaf crossing at any depth: the wire is the
    // module-side object's pointer, the edge is self-contained, and the
    // drop walk releases the host table's row — no shape to walk. The
    //     // builtin `dynamic` is the one handle that does NOT ride that does NOT ride
    // member positions: the wire trio reads composites by shape records,
    // and the dynamic's identity is the host table's row, not a shape a
    // descriptor can spell — it crosses at a signature's own position only.
    if (type.kind === "handle" && type.def.dynamic === true) {
      if (nested) {
        voice.member(path, type, "E0305", boundaryMemberClause(type));
        return true;
      }
      return false;
    }
    if (type.kind === "handle") return false;
    if (type.kind === "array") {
      const elem = type.elem;
      // The element kinds the boundary carries: byte-packed, the typed
      // scalar arrays, the string elements (their own kind) — an exported
      // struct or tuple element, whose own walk (privacy, members) runs
      // like a member position — and a `#[repr(packed)]` struct element,
      // whose whole packed bytes cross as one `array-packed` kind (no
      // member walk of its own; the out-only direction law is the
      // signature legs', not the closure's).
      if (elem.kind === "prim" && (isBoundaryArrayElem(elem.name) || elem.name === "string")) return false;
      if (elem.kind === "struct" && elem.def.packed === true) return false;
      if (elem.kind === "struct" && elem.def.value !== true) {
        return visit(elem, path, active, true);
      }
      voice.member(path, type, "E0305", boundaryMemberClause(type));
      return true;
    }
    voice.member(path, type, "E0305", boundaryMemberClause(type));
    return true;
  };

  return visit(root, [], new Set(), false);
}

/**
 * Whether a type is a COMPOSITE the export closure walks into: a heap
 * struct (the direct value-struct/slice/inline-enum placements refuse
 * before this runs), a boxed enum, or the Option/Result generics over them.
 * Every other kind is one leaf judgement the boundary set settles.
 */
export function isClosureComposite(type: RhoType): boolean {
  if (type.kind === "struct") return type.def.value !== true;
  if (type.kind === "enum") return type.def.inline !== true;
  // A table kind walks its key/value edges through the closure walk (the
  // key law, then the value edges' privacy and member law), so its refusal
  // spells the path that reached the trouble like any composite's.
  if (type.kind === "map" || type.kind === "set") return true;
  return false;
}

/**
 * The boundary carve-out's collector: every enum def a boundary signature
 * (an export fn's params/result, an extern's, a link door's, or an
 * `#[export]`-annotated type's shape) reaches, marked on
 * `checker.boundaryEnumNames` — the guarded inline lever's qualification
 * excludes them, so the finalize sweep lays them out boxed and the boundary
 * wire keeps its heap-composite spelling (spec/abi.md's composite law).
 * The walk crosses arrays, maps, sets, weak refs and struct fields
 * transitively; a struct field's embedded enum is part of the crossing
 * shape's own layout, so it boxes with the outer shape. `seen` guards the
 * struct recursion (a self-referential box: `struct Node { next: ?Node }`).
 */
export function markBoundaryEnums(checker: Checker, type: RhoType, seen?: Set<unknown>): void {
  switch (type.kind) {
    case "enum": {
      const name = type.def.name;
      checker.boundaryEnumNames.add(name);
      const dot = name.lastIndexOf(".");
      if (dot >= 0) checker.boundaryEnumNames.add(name.slice(dot + 1));
      checker.boundaryEnumNames.add(typeName(type));
      break;
    }
    case "struct": {
      const seenSet = seen ?? new Set<unknown>();
      if (seenSet.has(type.def)) return;
      seenSet.add(type.def);
      for (const field of type.def.fields) markBoundaryEnums(checker, field.type, seenSet);
      break;
    }
    case "array":
    case "set":
      markBoundaryEnums(checker, type.elem, seen);
      break;
    case "map":
      markBoundaryEnums(checker, type.key, seen);
      markBoundaryEnums(checker, type.val, seen);
      break;
    case "weak":
      markBoundaryEnums(checker, type.inner, seen);
      break;
    default:
      break;
  }
}

export function exportSignatureDiagnostics(
  checker: Checker,
  name: string,
  nameSpan: Span,
  params: { type: RhoType; nameSpan: Span }[],
  returnType: RhoType,
): void {
  // The parser's recovery placeholder never speaks: a function whose name
  // the parser could not read already reports that spot, so its export law
  // stays silent (no user-facing message ever quotes the placeholder).
  if (name === RECOVERY_NAME) return;
  if (RESERVED_EXPORT_NAMES.has(name)) {
    checker.error(
      exportRestriction(name, "collides with a name the compiled module exports; pick another"),
      nameSpan,
      "E0300",
    );
  }
  for (const param of params) markBoundaryEnums(checker, param.type);
  markBoundaryEnums(checker, returnType);
  for (const param of params) {
    if (param.type.kind === "error") continue;
    // An fn value at an EXPORT position refuses (E0312): the closure-out
    // door — the registration table and `rho_invoke` — serves the extern
    // (import) side only; an export's surface has no fn-value door.
    if (param.type.kind === "fn") {
      checker.error(
        exportRestriction(
          name,
          `takes an 'fn' parameter — an fn value crosses OUT to the host only as an extern's parameter (the registration table and rho_invoke serve the import side); declare an extern that receives the callback and pass it there, or change the parameter to a boundary kind`,
        ),
        param.nameSpan,
        "E0312",
      );
      continue;
    }
    // A value struct, a slice view and an inline enum never cross the host
    // boundary (E0220/E0222/E0223): inline groups and borrowing views, and
    // the ABI carries single values and heap pointers. Checked first so the
    // diagnostic names the group laws; the refused site skips the closure
    // walk and the boundary set's message.
    if (!checker.refuseValueStructPlacement(param.type, param.nameSpan, "export boundary")) {
      continue;
    }
    // The packed-element array's direction law: the kind crosses OUT only —
    // the boundary has no door that builds the module's packed-element
    // array shape — so a parameter (or any shape a parameter builds, a
    // field or payload the walk reaches) refuses naming the cure. The
    // closure walk below would admit the member (the bytes read fine), so
    // the gate runs BEFORE it, over the resolved tree.
    const resolvedParam = boundaryAbiValue(param.type);
    if (resolvedParam !== undefined && valueReachesPackedArray(resolvedParam)) {
      checker.error(
        exportRestriction(
          name,
          `takes a '${typeName(param.type)}' parameter — Array over a '#[repr(packed)]' struct crosses OUT only (a result hands the host the packed bytes as one Uint8Array); take 'Bytes' or the element fields as parameters instead`,
        ),
        param.nameSpan,
        "E0300",
      );
      continue;
    }
    // The table edge the boundary conversion cannot serve: a Map (or Set)
    // whose value edge reaches an unboxed-element array — the module would
    // have to rebuild the table entry by entry at the crossing and the
    // entry protocol has no spelling there — refuses naming the cure, the
    // same move the packed gate above makes, so a shape the boundary admits
    // always crosses exactly as the rows spell.
    if (boundaryTableValueReachesUnboxed(param.type)) {
      checker.error(
        exportRestriction(
          name,
          `takes a '${typeName(param.type)}' parameter — a Map or Set whose values reach an Array over a struct with unboxed inline storage crosses no door yet (the table's entries cannot be rebuilt at the boundary); gather the rows as an Array of structs, or spell the value as Bytes or the element fields`,
        ),
        param.nameSpan,
        "E0300",
      );
      continue;
    }
    // The export closure: a composite parameter walks member by member —
    // the privacy law (E0304) and the boundary member law (E0305/E0220,
    // the path spelled out). A composite the walk judged — refused OR clean
    // — skips the boundary-set check below: a clean composite is inside the
    // set by construction, and a refused one already named the path.
    if (isClosureComposite(param.type)) {
      exportClosureWalk(
        checker,
        signatureClosureVoice(checker, name, "takes", param.type, param.nameSpan),
        param.type,
      );
      continue;
    }
    const ok = boundaryAbiValue(param.type) !== undefined;
    if (!ok) {
      checker.error(
        exportRestriction(
          name,
          isVecValue(param.type)
            ? `takes a ${typeName(param.type)} parameter — the JavaScript/WebAssembly API cannot pass 128-bit vectors, so SIMD vectors never cross the host boundary; keep them inside the module's own (non-pub) functions`
            : `takes a '${typeName(param.type)}' parameter — exported parameters support i32, i64, f32, f64, byte, bool, char, string, Bytes, Array[byte], the typed scalar arrays (Array of i32, i64, f32, f64, bool or char), Array[string], Array over an exported struct, structs, tuples, enums, Option, Result, Map and Set so far`,
        ),
        param.nameSpan,
        "E0300",
      );
    }
  }
  if (returnType.kind !== "error") {
    // A result may be any boundary value, or unit (nothing comes back — the
    // section simply omits it, which `boundaryAbiValue` does not cover).
    // The direct placements refuse first with their own wording, then the
    // closure walk takes composites (the same law the parameters run).
    if (!checker.refuseValueStructPlacement(returnType, nameSpan, "export boundary")) {
      return;
    }
    // The fn-value position law on the result side (E0312), before the
    // closure walk: an export's surface has no fn-value door yet.
    if (returnType.kind === "fn") {
      checker.error(
        exportRestriction(
          name,
          `returns an 'fn' value — an fn value crosses OUT to the host only as an extern's parameter (the registration table and rho_invoke serve the import side); declare an extern that receives the callback and pass it there, or return a boundary kind`,
        ),
        nameSpan,
        "E0312",
      );
      return;
    }
    if (returnType.kind !== "prim" && isClosureComposite(returnType)) {
      // The table edge the boundary conversion cannot serve (the parameter
      // gate's law, spelled for the result side before the closure walk).
      if (boundaryTableValueReachesUnboxed(returnType)) {
        checker.error(
          exportRestriction(
            name,
            `returns '${typeName(returnType)}' — a Map or Set whose values reach an Array over a struct with unboxed inline storage crosses no door yet (the table's entries cannot be rebuilt at the boundary); gather the rows as an Array of structs, or spell the value as Bytes or the element fields`,
          ),
          nameSpan,
          "E0300",
        );
        return;
      }
      exportClosureWalk(
        checker,
        signatureClosureVoice(checker, name, "returns", returnType, nameSpan),
        returnType,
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
          isVecValue(returnType)
            ? `returns ${typeName(returnType)} — the JavaScript/WebAssembly API cannot pass 128-bit vectors, so SIMD vectors never cross the host boundary; keep them inside the module's own (non-pub) functions`
            : `returns '${typeName(returnType)}' — exported results support i32, i64, f32, f64, byte, bool, char, unit, string, Bytes, Array[byte], the typed scalar arrays (Array of i32, i64, f32, f64, bool or char), Array[string], Array over an exported struct, structs, tuples, enums, Option, Result, Map and Set so far`,
        ),
        nameSpan,
        "E0300",
      );
    }
  }
}

/**
 * The checks every extern declaration must pass before its call sites compile
 * to a wasm import: a PARAMETER stays inside the boundary value set
 * (`boundaryAbiValue`) — scalars plus `string`, `Bytes`, `Array[byte]`, the
 * typed scalar arrays (`Array[i32]` and friends), the element-walking
 * collections (`Array[string]`, `Array[struct]`, `Map`, `Set`) and the
 * composite kinds `struct`/`tuple`/`enum`/`Option` — plus `unit` as a
 * result, whose set stays FLAT (scalars, `string`, `Bytes`, `Array[byte]`). Every value crosses as ONE
 * wasm i32 — the heap object's pointer, its length in the header at +12 — so
 * the import keeps the flat scalar shape an import section spells; the
 * ownership law is the export side's read backwards: a rich parameter is a
 * BORROW (the module owns the object, releases it through its own reference
 * counting after the call, and the host must not retain a borrowed view past
 * the call), and a rich result is a pointer the host allocated through the
 * module's exported `rho_abi_alloc` (0 reports allocation failure and the
 * call site traps — see wasm/abiwrappers.ts, wasm/emit.ts).
 *
 * The composite kinds and the typed scalar arrays ride the SAME closure law
 * the export side runs (`exportClosureWalk`): every type the signature
 * reaches must be `pub` (E0304) and carry no member outside the boundary set
 * (E0305, the path spelled `fn → Type.field → Member`), because the section's
 * import row spells the shape inline and the host decodes the borrowed tree
 * through it. A top-level `Result` stays refused on this side: the
 * error-throwing mapping lives at a signature's own result position, and an
 * extern has no result position the host answers — its Err arm has no
 * receiver.
 *
 * Anything richer still (a closure/fn-typed parameter) has no mapping layer
 * to travel by.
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
  for (const param of params) markBoundaryEnums(checker, param.type);
  markBoundaryEnums(checker, returnType);
  for (const param of params) {
    if (param.type.kind === "error") continue;
    // An fn PARAMETER is the closures-out crossing     // An fn PARAMETER is the closures-out crossing: the
    // module registers the closure and the host receives a callable that
    // enters `rho_invoke`. Its own signature stays in the invoke set —
    // checked here with its located voice; everything else about the
    // parameter is legal by construction.
    if (param.type.kind === "fn") {
      fnInvokeDiagnostics(checker, name, param.type, param.nameSpan);
      continue;
    }
    // A value struct never crosses the host boundary (E0220) — checked
    // first so the diagnostic names the value-type law.
    if (!checker.refuseValueStructPlacement(param.type, param.nameSpan, "extern boundary")) {
      continue;
    }
    // A top-level Result refuses before the closure walk runs: the walk would
    // accept its arms (the export law lets a Result through at a signature's
    // own result position), but an extern parameter has no throwing mapping
    // to ride — the host RECEIVES the value, nothing hands an Err arm back.
    if (param.type.kind === "enum" && param.type.def.genericBase === "Result") {
      checker.error(
        externRestriction(
          name,
          `takes a '${typeName(param.type)}' parameter ('${param.name}') — a Result has no receiving mapping on the extern side: the error-throwing mapping only answers a module export's own result, so the host cannot read an Err arm here; pass the Ok type directly, or carry the arms in a plain struct`,
        ),
        param.nameSpan,
        "E0301",
      );
      continue;
    }
    // The table edge the boundary conversion cannot serve (the export side's
    // gate, spelled for the extern's parameters — the module hands these to
    // the host and the same table-rebuild gap applies): a Map or Set whose
    // value edge reaches an unboxed-element array refuses naming the cure.
    if (boundaryTableValueReachesUnboxed(param.type)) {
      checker.error(
        externRestriction(
          name,
          `takes a '${typeName(param.type)}' parameter ('${param.name}') — a Map or Set whose values reach an Array over a struct with unboxed inline storage crosses no door yet (the table's entries cannot be rebuilt at the boundary); gather the rows as an Array of structs, or spell the value as Bytes or the element fields`,
        ),
        param.nameSpan,
        "E0301",
      );
      continue;
    }
    // The composite kinds and the typed scalar arrays run the export
    // closure's walk (the same privacy and member laws — the section spells
    // the shape either way); a composite the walk judged — refused OR clean —
    // skips the flat set's message below, exactly like the export side.
    if (isClosureComposite(param.type)) {
      exportClosureWalk(checker, externClosureVoice(checker, name, param.type, param.nameSpan), param.type);
      continue;
    }
    const value = boundaryAbiValue(param.type);
    const ok = value !== undefined;
    if (!ok) {
      checker.error(
        externRestriction(
          name,
          isVecValue(param.type)
            ? `takes a ${typeName(param.type)} parameter ('${param.name}') — the JavaScript/WebAssembly API cannot pass 128-bit vectors, so SIMD vectors never cross the host boundary; keep them inside the module's own functions`
            : `takes a '${typeName(param.type)}' parameter ('${param.name}') — extern parameters support i32, i64, f32, f64, byte, bool, char, string, Bytes, Array[byte], the typed scalar arrays (Array of i32, i64, f32, f64, bool or char), Array[string], Array over an exported struct, structs, tuples, enums, Option and Map/Set so far`,
        ),
        param.nameSpan,
        "E0301",
      );
    }
  }
  if (returnType.kind !== "error") {
    // A result stays in the FLAT set: scalars, string, Bytes, Array[byte] —
    // or unit (nothing comes back — the section simply omits it, which
    // `boundaryAbiValue` does not cover). A value struct refuses first with
    // its own E0220 wording.
    if (!checker.refuseValueStructPlacement(returnType, returnSpan, "extern boundary")) {
      return;
    }
    // The flat-boundary lift, the result side: under
    // `[abi] canonical = "flat"` an INLINE GROUP result rides a multi-value
    // import — the host returns the member words the group's flat
    // expansion spells, the import row records the shape, and the call
    // site collects member-wise. `boundaryAbiValue`'s spellable-record law
    // is the same gate the export side runs.
    if (checker.canonicalFlat === true && isGroupType(returnType) && boundaryAbiValue(returnType) !== undefined) {
      return;
    }
    const value =
      returnType.kind === "prim" && returnType.name === "unit" ? undefined : boundaryAbiValue(returnType);
    // An fn result refuses with the position law (E0312): the fn kind rides
    // a PARAMETER of an extern — the result side's flat set has no fn door.
    if (value !== undefined && value.kind === "fn") {
      checker.error(
        externRestriction(
          name,
          `returns an 'fn' value — an fn value crosses OUT to the host only as an extern's parameter (the registration table and rho_invoke serve the parameter side); return a boundary kind, or take a callback parameter instead`,
        ),
        returnSpan,
        "E0312",
      );
      return;
    }
    const ok =
      value === undefined
        ? returnType.kind === "prim" && returnType.name === "unit"
        : value.kind === "extern-handle" ||
          value.kind === "dynamic" ||
          (!(isObjectValue(value) || isArrayValue(value) || isCollectionValue(value)) && value.kind !== "array-packed");
    if (!ok) {
      checker.error(
        externRestriction(
          name,
          isVecValue(returnType)
            ? `returns ${typeName(returnType)} — the JavaScript/WebAssembly API cannot pass 128-bit vectors, so SIMD vectors never cross the host boundary; keep them inside the module's own functions`
            : `returns '${typeName(returnType)}' — extern results support i32, i64, f32, f64, byte, bool, char, unit, string, Bytes and Array[byte] so far (the composite kinds, the typed scalar arrays and the element-walking collections are parameter-side only, and Array over a '#[repr(packed)]' struct crosses OUT of a module only — this side has no builder door for the packed-element array shape)`,
        ),
        returnSpan,
        "E0301",
      );
    }
  }
}

/**
 * The link-door face of the extern signature law: the `rho.link.<dep>`
 * externs the generated link surface spells (and a hand-written one must
 * keep). The door is the export another rho module calls — the same body,
 * the same conversion machinery both sides compiled from the rows — so its
 * signature carries the EXPORT boundary's own set on BOTH positions: a
 * parameter lifts out exactly like an export's result does, a result
 * unboxes in exactly like an export's parameter does. The checks are the
 * export law's, voiced for the door: the value-struct, slice and
 * inline-enum placements refuse (E0220/E0222/E0223), an fn value refuses
 * (E0312 — no table the two modules share), the packed-element array's
 * out-only direction and the table edge the crossing cannot serve refuse,
 * composites run the closure walk (privacy E0304, members E0305), and
 * every position must spell as a boundary value (`boundaryAbiValue`) —
 * the set the section's rows spell whole.
 */
export function linkDoorSignatureDiagnostics(
  checker: Checker,
  name: string,
  params: { name: string; type: RhoType; nameSpan: Span }[],
  returnType: RhoType,
  returnSpan: Span,
): void {
  const refuse = (why: string, span: Span): void => {
    checker.error(
      externRestriction(
        name,
        `${why} — a link door's signature carries the export boundary's own set on parameters and results alike (the scalars, string, Bytes, the arrays, structs, tuples, enums, Option, Result, Map and Set); narrow the door's shape`,
      ),
      span,
      "E0301",
    );
  };
  for (const param of params) markBoundaryEnums(checker, param.type);
  markBoundaryEnums(checker, returnType);
  for (const param of params) {
    if (param.type.kind === "error") continue;
    // An fn PARAMETER refuses with the position law (E0312), the result
    // side's clause mirrored: no table the two modules share, so no door
    // carries a callable in either direction (each module's `rho_invoke`
    // dispatches through its OWN funcref table; the producer side refuses
    // the kind at every door it can write — the export's E0312 and the
    // instantiation seed's E0307 — so a hand-written one refuses too).
    if (param.type.kind === "fn") {
      checker.error(
        externRestriction(
          name,
          `takes an 'fn' parameter — an fn value crosses between two modules through no shared table (the caller's closures register in the caller's own table); take a boundary kind instead`,
        ),
        param.nameSpan,
        "E0312",
      );
      continue;
    }
    if (!checker.refuseValueStructPlacement(param.type, param.nameSpan, "link door boundary")) continue;
    // The packed-element array's direction law, the export side's gate
    // spelled for the door: the kind crosses OUT only, so a parameter (or
    // any shape a parameter builds) refuses naming the cure — the closure
    // walk below would admit the member.
    const resolvedParam = boundaryAbiValue(param.type);
    if (resolvedParam !== undefined && valueReachesPackedArray(resolvedParam)) {
      refuse(
        `takes a '${typeName(param.type)}' parameter — Array over a '#[repr(packed)]' struct crosses OUT only (a result hands the caller the packed bytes as one value); take 'Bytes' or the element fields as parameters instead`,
        param.nameSpan,
      );
      continue;
    }
    // The table edge the boundary conversion cannot serve (the export side's
    // gate, spelled for the door's parameters — the consumer hands these to
    // the dependency and the same table-rebuild gap applies).
    if (boundaryTableValueReachesUnboxed(param.type)) {
      refuse(
        `takes a '${typeName(param.type)}' parameter — a Map or Set whose values reach an Array over a struct with unboxed inline storage crosses no door yet (the table's entries cannot be rebuilt at the boundary); gather the rows as an Array of structs, or spell the value as Bytes or the element fields`,
        param.nameSpan,
      );
      continue;
    }
    if (isClosureComposite(param.type)) {
      exportClosureWalk(checker, signatureClosureVoice(checker, name, "takes", param.type, param.nameSpan), param.type);
      continue;
    }
    if (boundaryAbiValue(param.type) === undefined) {
      refuse(`takes a '${typeName(param.type)}' parameter`, param.nameSpan);
    }
  }
  if (returnType.kind === "error") return;
  if (!checker.refuseValueStructPlacement(returnType, returnSpan, "link door boundary")) return;
  // The fn-value position law on the result side (E0312): no table the two
  // modules share, so no door carries a callable home.
  if (returnType.kind === "fn") {
    checker.error(
      externRestriction(
        name,
        `returns an 'fn' value — an fn value crosses between two modules through no shared table (the callee's closures are its own registration surface); return a boundary kind`,
      ),
      returnSpan,
      "E0312",
    );
    return;
  }
  if (returnType.kind !== "prim" && isClosureComposite(returnType)) {
    if (boundaryTableValueReachesUnboxed(returnType)) {
      refuse(
        `returns '${typeName(returnType)}' — a Map or Set whose values reach an Array over a struct with unboxed inline storage crosses no door yet (the table's entries cannot be rebuilt at the boundary); gather the rows as an Array of structs, or spell the value as Bytes or the element fields`,
        returnSpan,
      );
      return;
    }
    exportClosureWalk(checker, signatureClosureVoice(checker, name, "returns", returnType, returnSpan), returnType);
    return;
  }
  const ok =
    returnType.kind === "prim" && returnType.name === "unit"
      ? true
      : boundaryAbiValue(returnType) !== undefined;
  if (!ok) {
    refuse(`returns '${typeName(returnType)}'`, returnSpan);
  }
}

/**
 * The extern side's voice for the closure walk: the same path-spelled
 * diagnostics the export voice carries, headed by the extern's own noun —
 * the section's import row spells the shape exactly like an export's does,
 * so the law (pub in public, members inside the boundary set) is one law.
 */
export function externClosureVoice(
  checker: Checker,
  fnName: string,
  root: RhoType,
  span: Span,
): ClosureVoice {
  return {
    member(path, member, code, clause) {
      const pathText = [...path, typeName(member)].join(" → ");
      checker.error(
        externRestriction(
          fnName,
          `takes a '${typeName(root)}' parameter whose boundary closure carries a member that cannot cross the host boundary: ${pathText} — ${clause}`,
        ),
        span,
        code,
      );
    },
    privacy(path, type) {
      const name = typeName(type);
      const pathText = [...path, name].join(" → ");
      checker.error(
        externRestriction(
          fnName,
          `takes a '${typeName(root)}' parameter whose boundary closure reaches '${name}', which is not pub — every type an extern's signature crosses the host ABI with is named and shaped there, so it must be pub (the path ${pathText}): make '${name}' pub`,
        ),
        span,
        "E0304",
        { data: { fix: "make-pub", name } },
      );
    },
  };
}

