// The type checker, the `#[repr(packed)]` struct's field eligibility law —
// Checker members on the Show precedent (the packed layout).

import { TypeExpr } from "../ast.js";
import { RhoType, isHeap, isVecValue, packedFieldTypeLegal, typeName } from "../types.js";
import { Checker, CheckerCtor } from "./core.js";

export function WithPacked<TBase extends CheckerCtor>(Base: TBase) {
return class extends Base {
  /**
   * The eligibility law for one field of a `#[repr(packed)]` struct — the
   * value-struct law tightened to the packed layout's needs. Refused, each
   * naming the field (E0219, the inline-group family's code):
   * - a heap-typed field (string, arrays, plain structs, ...) — never a heap
   *   type: the packed struct stores raw bytes, and an RC-managed value has
   *   no byte width;
   * - a non-packed value-struct field — the word-slot law has no byte
   *   offsets to speak; mark the nested struct `#[repr(packed)]`;
   * - an inline-enum field — the item's field law admits scalars, fixed
   *   arrays and packed structs only (the enum's tag-plus-payload word
   *   layout stays outside the packed form);
   * - a fixed array over a non-packed-legal element (a value struct that is
   *   not packed, or an inline enum), recursively;
   * - a self-referential field, a slice field (E0221) and V128 — the value
   *   struct law's own refusals, unchanged here.
   */
  checkPackedStructFieldType(field: { name: string; type: TypeExpr }, ft: RhoType, ownerName: string): boolean {
    if (ft.kind === "error") return false;
    // Self-containment first: the packed struct is an inline group, a cycle
    // has no finite layout.
    if (this.valueStructReaches(ft, ownerName, new Set())) {
      this.error(
        `field '${field.name}' of packed struct '${ownerName}' cannot hold '${typeName(ft)}': a packed struct cannot contain itself (directly or through another packed struct) — an inline group needs a finite layout; hold the cycle through a plain struct or a collection instead`,
        field.type.span,
        "E0219",
      );
      return false;
    }
    if (isHeap(ft)) {
      this.error(
        `field '${field.name}' of packed struct '${ownerName}' cannot hold '${typeName(ft)}': a packed struct's field is never a heap type — a scalar, a fixed array over packed-legal elements, or another '#[repr(packed)]' struct; the packed layout stores raw bytes and has no place for an RC-managed value`,
        field.type.span,
        "E0219",
      );
      return false;
    }
    // A slice field: the value struct law's refusal, unchanged.
    if (!this.refuseSlicePlacement(ft, field.type.span, "struct field")) {
      return false;
    }
    if (isVecValue(ft)) {
      this.refuseHeapValue(ft, field.type.span, `field '${field.name}' of packed struct '${ownerName}'`);
      return false;
    }
    // The packed-legality law: scalars (every non-heap primitive with a
    // packed byte width), fixed arrays over packed-legal elements, and
    // packed structs. A non-packed value struct has word-slot offsets — no
    // byte layout to embed; an inline enum's tag-plus-payload words are
    // likewise outside the packed field law.
    if (!packedFieldTypeLegal(ft)) {
      const nested =
        ft.kind === "struct" && ft.def.value === true
          ? ` — the word-slot group has no byte offsets to embed; mark it '#[repr(packed)]'`
          : "";
      this.error(
        `field '${field.name}' of packed struct '${ownerName}' cannot hold '${typeName(ft)}': a packed struct's field is a scalar, a fixed array over packed-legal elements, or another '#[repr(packed)]' struct${nested}`,
        field.type.span,
        "E0219",
      );
      return false;
    }
    return true;
  }

  /** Whether `type` is, or contains (through value-struct fields only), a value struct named `name`. */
  valueStructReaches(type: RhoType, name: string, seen: Set<string>): boolean {
    if (type.kind !== "struct" || type.def.value !== true) return false;
    if (typeName(type) === name) return true;
    if (seen.has(typeName(type))) return false;
    seen.add(typeName(type));
    return type.def.fields.some((f) => this.valueStructReaches(f.type, name, seen));
  }
};
}
