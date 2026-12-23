/**
 * The canonical ABI planner (`rho build --component`, piece 2): the
 * flatten, layout and signature laws the component face's core exports
 * speak, over the same `rho_abi` section shapes every other consumer reads.
 *
 * The law is the WebAssembly component model's canonical ABI as the
 * wit-component toolchain validates it (probed word by word against
 * `wasm-tools component embed` + `component new`, wasm-tools 1.243): each
 * parameter flattens to core wasm values — a scalar one word at its width,
 * a string or a list the (ptr, len) pair, a record or tuple its members'
 * flattens concatenated, a variant (an enum, an Option, a Result) the
 * discriminant plus the cases' flattens joined per slot (two differing
 * numeric slot types join to i64, a shorter case pads with i32) — and when
 * the function's whole flattened parameter list passes sixteen words every
 * parameter lowers into memory instead, the core signature one pointer to
 * the packed canonical layouts. A result flattens the same way; exactly one
 * flat word returns flat, anything wider returns one pointer to the value's
 * canonical memory layout (the discriminant its smallest fitting u8/u16/u32
 * at offset 0, the payload at the aligned offset after it).
 *
 * The adapter (componentthunks.ts) lowers lifted parameters into the rho
 * heap objects the body reads and lifts the body's result back out — this
 * module is the arithmetic both directions share, so the wire, the layout
 * and the refusals cannot drift between them or from the WIT the world
 * generator spells.
 *
 * Zero Node-only dependencies for browser compatibility.
 */

import type { RhoAbiValueType } from "./abi.js";

/** The core wasm value types a flattened signature carries. */
export type CVal = "i32" | "i64" | "f32" | "f64";

/** The flat boundary's slot budget: at most 16 wasm values per signature side. */
export const MAX_FLAT_PARAMS = 16;

/** The component face's refusal kinds — what the adapters cannot carry. */
export type ComponentRefusal =
  | "handle"
  | "closure"
  | "map"
  | "set"
  | "cyclic shape"
  | "unknown pool kind";

/**
 * The kind the component face refuses a value for, or undefined when the
 * shape crosses. The walk is the one truth for both the WIT generator's
 * omissions (wit.ts reads it) and the thunk synthesis's refusal (the
 * compiler pipeline reads it) — a shape one side carries, the other does
 * too, or the face refuses both by the same name.
 *
 * `handleNames` carries the module's handle-face type names (the section's
 * `handles` rows on the generator's side, the IR's `exportHandle` defs on
 * the thunk side): the section spells a handle-marked struct's by-value
 * shape — the same record the `.d.ts` value view reads — while the core
 * export passes the live POINTER (the class face's crossing), so spelling
 * it as a record would hand a host the pointer rendered as its first
 * field. A struct (or a shape reaching one) whose name is on the list
 * refuses with the `handle` kind, and the export omits whole.
 */
export function componentRefusal(
  value: RhoAbiValueType,
  handleNames?: ReadonlySet<string>,
): ComponentRefusal | undefined {
  switch (value.kind) {
    case "handle":
      return "handle";
    case "fn":
      return "closure";
    case "map":
      return "map";
    case "set":
      return "set";
    case "type-ref":
      return "cyclic shape";
    case "struct":
      if (handleNames?.has(value.name) === true) return "handle";
      for (const f of value.fields) {
        const kind = componentRefusal(f.value, handleNames);
        if (kind !== undefined) return kind;
      }
      return undefined;
    case "scalar":
    case "string":
    case "bytes":
    case "array-byte":
    case "array-i32":
    case "array-i64":
    case "array-f32":
    case "array-f64":
    case "array-bool":
    case "array-char":
    case "array-string":
      return undefined;
    case "array-ref":
      return componentRefusal(value.elem, handleNames);
    case "tuple":
      for (const e of value.elems) {
        const kind = componentRefusal(e.value, handleNames);
        if (kind !== undefined) return kind;
      }
      return undefined;
    case "option":
      return componentRefusal(value.inner, handleNames);
    case "result":
      return componentRefusal(value.ok, handleNames) ?? componentRefusal(value.err, handleNames);
    case "enum":
      for (const v of value.variants) {
        for (const s of v.payloads) {
          const kind = componentRefusal(s.value, handleNames);
          if (kind !== undefined) return kind;
        }
      }
      return undefined;
    default:
      return "unknown pool kind";
  }
}

/**
 * The boundary scalar's canonical width: the C-family sizes the canonical
 * ABI spells (a bool and the 8-bit forms one byte, the 16-bit forms two,
 * char a 4-byte Unicode scalar value, the wide forms eight).
 */
function scalarCell(name: string | undefined): { size: number; align: number; val: CVal } | undefined {
  switch (name) {
    case "byte":
    case "u8":
    case "i8":
    case "bool":
      return { size: 1, align: 1, val: "i32" };
    case "u16":
    case "i16":
      return { size: 2, align: 2, val: "i32" };
    case "i32":
    case "u32":
    case "char":
      return { size: 4, align: 4, val: "i32" };
    case "i64":
    case "u64":
      return { size: 8, align: 8, val: "i64" };
    case "f32":
      return { size: 4, align: 4, val: "f32" };
    case "f64":
      return { size: 8, align: 8, val: "f64" };
    default:
      return undefined;
  }
}

/** `align_to(n, a)` for the powers of two the canonical layouts carry. */
function alignTo(n: number, a: number): number {
  return (n + a - 1) & ~(a - 1);
}

/**
 * The smallest fitting discriminant cell: u8 up to 256 cases, u16 to 65536,
 * u32 beyond. The layout law spells the cell's size; the flat form's
 * discriminant word is always i32 either way.
 */
export function discriminantSize(cases: number): 1 | 2 | 4 {
  if (cases <= 256) return 1;
  if (cases <= 65536) return 2;
  return 4;
}

/**
 * One value's canonical memory layout: the size and alignment a pointer-form
 * crossing (or a result area) spells, with every composite member's offset.
 * Undefined for a refused kind or an unknown scalar name.
 */
export function memLayout(
  value: RhoAbiValueType,
): { size: number; align: number; members?: { offset: number; value: RhoAbiValueType }[] } | undefined {
  switch (value.kind) {
    case "scalar":
      return scalarCell(value.name);
    case "string":
    case "bytes":
    case "array-byte":
    case "array-i32":
    case "array-i64":
    case "array-f32":
    case "array-f64":
    case "array-bool":
    case "array-char":
    case "array-string":
    case "array-ref":
    case "map":
    case "set":
      // The (ptr, count) pair every list form rides.
      return { size: 8, align: 4 };
    case "tuple":
    case "struct": {
      const fields = value.kind === "struct" ? value.fields : value.elems;
      let offset = 0;
      let align = 1;
      const members: { offset: number; value: RhoAbiValueType }[] = [];
      for (const field of fields) {
        const layout = memLayout(field.value);
        if (layout === undefined) return undefined;
        offset = alignTo(offset, layout.align);
        members.push({ offset, value: field.value });
        offset += layout.size;
        align = Math.max(align, layout.align);
      }
      return { size: alignTo(Math.max(offset, 1), align), align, members };
    }
    case "enum":
    case "option":
    case "result": {
      const cases: RhoAbiValueType[][] =
        value.kind === "enum"
          ? value.variants.map((v) => v.payloads.map((p) => p.value))
          : value.kind === "option"
            ? [[value.inner], []]
            : [[value.ok], [value.err]];
      const ds = discriminantSize(cases.length);
      let maxAlign: number = ds;
      let maxSize = 0;
      for (const payloads of cases) {
        // One case's payload lays out as the record its slot list spells.
        const caseLayout = memLayout({
          kind: "tuple",
          name: "",
          size: 0,
          tag: 0,
          elems: payloads.map((p, i) => ({ offset: 0, value: p })),
        });
        if (caseLayout === undefined) return undefined;
        maxAlign = Math.max(maxAlign, caseLayout.align);
        maxSize = Math.max(maxSize, caseLayout.size);
      }
      const payloadOffset = alignTo(ds, maxAlign);
      return {
        size: alignTo(payloadOffset + Math.max(maxSize, 1), maxAlign),
        align: maxAlign,
      };
    }
    default:
      // `handle`, `fn`, `type-ref`: refused kinds have no layout.
      return undefined;
  }
}

/** One variant case's laid-out payload members (their canonical offsets). */
export interface CaseLayout {
  members: { offset: number; value: RhoAbiValueType }[];
}

/**
 * A variant kind's per-case layout: the discriminant's size, the payload
 * offset every case's members start at, and each case's members at their
 * canonical offsets (the writer and the post-return's freeing walk both
 * read this — a merged member list would collide across cases).
 */
export function variantLayout(
  value: Extract<RhoAbiValueType, { kind: "enum" | "option" | "result" }>,
): {
  size: number;
  align: number;
  discrSize: 1 | 2 | 4;
  payloadOffset: number;
  cases: CaseLayout[];
} | undefined {
  const cases: RhoAbiValueType[][] =
    value.kind === "enum"
      ? value.variants.map((v) => v.payloads.map((p) => p.value))
      : value.kind === "option"
        ? [[value.inner], []]
        : [[value.ok], [value.err]];
  const ds = discriminantSize(cases.length);
  let maxAlign: number = ds;
  let maxSize = 0;
  for (const payloads of cases) {
    const caseLayout = memLayout({
      kind: "tuple",
      name: "",
      size: 0,
      tag: 0,
      elems: payloads.map((p) => ({ offset: 0, value: p })),
    });
    if (caseLayout === undefined) return undefined;
    maxAlign = Math.max(maxAlign, caseLayout.align);
    maxSize = Math.max(maxSize, caseLayout.size);
  }
  const payloadOffset = alignTo(ds, maxAlign);
  const laid: CaseLayout[] = [];
  for (const payloads of cases) {
    const members: { offset: number; value: RhoAbiValueType }[] = [];
    let offset = payloadOffset;
    for (const p of payloads) {
      const layout = memLayout(p);
      if (layout === undefined) return undefined;
      offset = alignTo(offset, layout.align);
      members.push({ offset, value: p });
      offset += layout.size;
    }
    laid.push({ members });
  }
  return {
    size: alignTo(payloadOffset + Math.max(maxSize, 1), maxAlign),
    align: maxAlign,
    discrSize: ds,
    payloadOffset,
    cases: laid,
  };
}

/**
 * One value's flattened form: the core wasm words it occupies at the top
 * level of a signature. Undefined for a refused kind or an unknown scalar.
 */
export function flattenType(value: RhoAbiValueType): CVal[] | undefined {
  switch (value.kind) {
    case "scalar": {
      const cell = scalarCell(value.name);
      return cell === undefined ? undefined : [cell.val];
    }
    case "string":
    case "bytes":
    case "array-byte":
    case "array-i32":
    case "array-i64":
    case "array-f32":
    case "array-f64":
    case "array-bool":
    case "array-char":
    case "array-string":
    case "array-ref":
    case "map":
    case "set":
      return ["i32", "i32"];
    case "tuple":
    case "struct": {
      const fields = value.kind === "struct" ? value.fields : value.elems;
      const flat: CVal[] = [];
      for (const field of fields) {
        const part = flattenType(field.value);
        if (part === undefined) return undefined;
        flat.push(...part);
      }
      return flat;
    }
    case "enum":
    case "option":
    case "result": {
      const cases: RhoAbiValueType[][] =
        value.kind === "enum"
          ? value.variants.map((v) => v.payloads.map((p) => p.value))
          : value.kind === "option"
            ? [[value.inner], []]
            : [[value.ok], [value.err]];
      const flat: CVal[] = [];
      for (const payloads of cases) {
        const cr = flattenType({
          kind: "tuple",
          name: "",
          size: 0,
          tag: 0,
          elems: payloads.map((p, i) => ({ offset: 0, value: p })),
        });
        if (cr === undefined) return undefined;
        for (let i = 0; i < cr.length; i++) {
          const word = cr[i]!;
          if (i >= flat.length) {
            flat.push(word);
          } else if (flat[i] !== word) {
            // Two differing numeric slot types join to i64 — the widest
            // word both reinterprets into.
            flat[i] = "i64";
          }
        }
      }
      return ["i32", ...flat];
    }
    default:
      return undefined;
  }
}

/** The signature plan one component export carries. */
export interface CoreSig {
  /**
   * The core wasm parameters. `paramsInMemory` false: the flattened words
   * in order. True: one i32 — the pointer to the packed canonical layouts
   * (the caller lowered every parameter there, each at its own aligned
   * offset in signature order).
   */
  params: CVal[];
  paramsInMemory: boolean;
  /**
   * The core wasm results. One flat word returns flat; the empty list is a
   * unit result; anything wider answers one i32 — the pointer to the
   * result's canonical layout area (`resultIsArea`).
   */
  results: CVal[];
  resultIsArea: boolean;
}

/**
 * Plan one export's core signature off its boundary shapes. Undefined when
 * any shape carries a refused kind — the caller omits the export (the
 * refusal kind is `componentRefusal`'s answer, already known by the walk
 * that got here).
 */
export function planSignature(
  paramShapes: RhoAbiValueType[],
  resultShape: RhoAbiValueType | undefined,
): CoreSig | undefined {
  const flatParams: CVal[] = [];
  for (const p of paramShapes) {
    const part = flattenType(p);
    if (part === undefined) return undefined;
    flatParams.push(...part);
    if (flatParams.length > MAX_FLAT_PARAMS) {
      // The whole parameter list lowers into memory: one pointer, each
      // parameter at its own aligned offset in signature order.
      return { params: ["i32"], paramsInMemory: true, ...planResults(resultShape) };
    }
  }
  return {
    params: flatParams,
    paramsInMemory: false,
    ...planResults(resultShape),
  };
}

/** The result side of a signature plan. */
function planResults(resultShape: RhoAbiValueType | undefined): {
  results: CVal[];
  resultIsArea: boolean;
} {
  if (resultShape === undefined) return { results: [], resultIsArea: false };
  const flat = flattenType(resultShape);
  if (flat === undefined) return { results: [], resultIsArea: false };
  if (flat.length === 1) return { results: flat, resultIsArea: false };
  return { results: ["i32"], resultIsArea: true };
}
