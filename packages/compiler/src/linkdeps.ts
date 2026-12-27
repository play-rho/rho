/**
 * The consumer side of the link (the link slices' binary-dependency path):
 * from a dependency's own `rho_abi` section — the truth, read through the
 * one reader — generate the SURFACE MODULE the consuming build compiles
 * against. One virtual rho source file spelling every door of the
 * dependency's link record as an `extern` under the link import key, so the
 * consumer's checker type-checks its calls against the signatures the
 * dependency SHIPPED (never a hand-spelled copy), and the lowering emits
 * the calls as wasm imports of the `$name` doors the dependency exports.
 *
 * The door names carry the `$` prefix no rho identifier can spell, so each
 * generated extern spells a rho-side name (the door key without the prefix;
 * a generic instantiation's key spelled with the checker's own `__`
 * mangling — `map[i32]` becomes `map__i32`, the same name the all-source
 * build's monomorphization carries) and the wasm field name rides the
 * extern's `wasmName` (the same channel the WASI shims' plain names ride).
 *
 * Zero Node-only dependencies for browser compatibility.
 */

import { readRhoAbi, type RhoAbiValueType } from "./abi.js";
import { linkImportModule } from "./link.js";

/** One binary dependency the consuming build links through the doors. */
export interface LinkDependency {
  /** The dependency's name (the import's first path segment that binds it). */
  name: string;
  /** The dependency's module bytes (its `*.wasm`). */
  wasm: Uint8Array;
}

/** The generated surface module: the rho source and the extern wasm-field map. */
export interface LinkDepSurface {
  /** The virtual module's rho source (parsed like any file). */
  source: string;
  /** Extern rho name -> the wasm field the import binds (the `$name` door). */
  externWasmFields: Map<string, string>;
  /**
   * The generic items the dependency offers over the link, by item name —
   * the inventory a consumer's unknown-name diagnostic consults to refuse
   * with the two fixes instead of a plain undefined-name.
   */
  genericItems: string[];
}

/**
 * The named types one surface's spellings reached: the `pub` declarations
 * the signatures need beside them (a struct, an enum, an extern type), in
 * first-reach order. `declared` dedupes by name — one shape, one
 * declaration, whichever door reached it first.
 */
interface SurfaceTypes {
  decls: string[];
  declared: Set<string>;
}

/**
 * The rho type spelling of one boundary value — the whole boundary set the
 * doors carry. The flat kinds spell their prim names; a composite spells
 * rho's own type grammar, no new surface syntax: `Array[T]` over the
 * element's spelling, `Option[T]`, `Result[T, E]`, the collections
 * (`Map[K, V]`, `Set[T]`), a tuple its recorded canonical name (`(i32,
 * string)`), `dynamic` the builtin — and the named shapes (a struct, an
 * enum, an extern type) spell the `pub` declaration they need into `types`
 * and answer the name. `flatWire` (the dep's `canonical-flat` policy row)
 * narrows the heap shapes: that dep's composite GROUP crossings ride the
 * flat member expansion — a wire the consumer's plain call convention does
 * not speak — so the surface keeps them out rather than spelling a call
 * that would mis-cross. A shape whose row cannot name the type it carried
 * stays unspellable either way — the packed-element array records its
 * element stride alone — so the door narrows out of the surface rather
 * than the spelling guessing.
 */
function rhoSpelling(value: RhoAbiValueType, types: SurfaceTypes, flatWire: boolean): string | undefined {
  switch (value.kind) {
    case "scalar":
      return value.name;
    case "string":
      return "string";
    case "bytes":
      return "Bytes";
    case "array-byte":
      return "Array[byte]";
    case "array-i32":
      return "Array[i32]";
    case "array-i64":
      return "Array[i64]";
    case "array-f32":
      return "Array[f32]";
    case "array-f64":
      return "Array[f64]";
    case "array-bool":
      return "Array[bool]";
    case "array-char":
      return "Array[char]";
    case "array-string": {
      if (flatWire) return undefined;
      return "Array[string]";
    }
    case "array-ref": {
      if (flatWire) return undefined;
      const elem = rhoSpelling(value.elem, types, flatWire);
      return elem === undefined ? undefined : `Array[${elem}]`;
    }
    case "option": {
      if (flatWire) return undefined;
      const inner = rhoSpelling(value.inner, types, flatWire);
      return inner === undefined ? undefined : `Option[${inner}]`;
    }
    case "result": {
      if (flatWire) return undefined;
      const ok = rhoSpelling(value.ok, types, flatWire);
      const err = rhoSpelling(value.err, types, flatWire);
      return ok === undefined || err === undefined ? undefined : `Result[${ok}, ${err}]`;
    }
    case "map": {
      if (flatWire) return undefined;
      const key = rhoSpelling(value.key, types, flatWire);
      const val = rhoSpelling(value.value, types, flatWire);
      return key === undefined || val === undefined ? undefined : `Map[${key}, ${val}]`;
    }
    case "set": {
      if (flatWire) return undefined;
      const elem = rhoSpelling(value.elem, types, flatWire);
      return elem === undefined ? undefined : `Set[${elem}]`;
    }
    case "tuple":
      // The section records the tuple's canonical spelling — the rho type
      // grammar's own tuple form — so the row spells as recorded.
      return flatWire ? undefined : value.name;
    case "struct":
      return flatWire ? undefined : declareStruct(value, types, flatWire) ? value.name : undefined;
    case "enum":
      return flatWire ? undefined : declareEnum(value, types, flatWire) ? value.name : undefined;
    case "dynamic":
      return "dynamic";
    case "extern-handle":
      return declareExternType(value, types) ? value.name : undefined;
    default:
      // The kinds a door never carries (an fn value, an unresolved pool
      // node) and the one row that cannot name its type: the surface names
      // it unspellable rather than guessing.
      return undefined;
  }
}

/**
 * Spell the `pub struct` declaration one signature reached: the fields in
 * their recorded declaration order, each spelled recursively (a nested
 * composite declares its own shape first). False when a field's row is
 * unspellable — the declaration never lands, and the signature that
 * reached it narrows with the door.
 */
function declareStruct(value: Extract<RhoAbiValueType, { kind: "struct" }>, types: SurfaceTypes, flatWire: boolean): boolean {
  if (types.declared.has(value.name)) return true;
  const fields: string[] = [];
  for (const field of value.fields) {
    const spelling = rhoSpelling(field.value, types, flatWire);
    if (spelling === undefined) return false;
    fields.push(`${field.name}: ${spelling}`);
  }
  types.declared.add(value.name);
  types.decls.push(`pub struct ${value.name} { ${fields.join(", ")} }`);
  return true;
}

/**
 * Spell the `pub enum` declaration one signature reached: the variants in
 * their recorded declaration order, a payload variant spelling its payload
 * list (`Dot(i32, string)`), a payload-less variant its bare name. False
 * when a payload's row is unspellable, like the struct's.
 */
function declareEnum(value: Extract<RhoAbiValueType, { kind: "enum" }>, types: SurfaceTypes, flatWire: boolean): boolean {
  if (types.declared.has(value.name)) return true;
  const variants: string[] = [];
  for (const variant of value.variants) {
    const payloads: string[] = [];
    for (const payload of variant.payloads) {
      const spelling = rhoSpelling(payload.value, types, flatWire);
      if (spelling === undefined) return false;
      payloads.push(spelling);
    }
    variants.push(payloads.length === 0 ? variant.name : `${variant.name}(${payloads.join(", ")})`);
  }
  types.declared.add(value.name);
  types.decls.push(`pub enum ${value.name} { ${variants.join(", ")} }`);
  return true;
}

/**
 * Spell the `extern "ns" type` declaration one extern-handle position
 * needs: the namespace and the declared name are what the row records.
 * False never today — the row is self-contained — the shape mirrors the
 * other declarations so a future kind rides the same refusal path.
 */
function declareExternType(value: Extract<RhoAbiValueType, { kind: "extern-handle" }>, types: SurfaceTypes): boolean {
  if (types.declared.has(value.name)) return true;
  types.declared.add(value.name);
  types.decls.push(`extern "${value.ns}" type ${value.name};`);
  return true;
}

/** The mangled spelling of a door key: the rho-side name the extern spells. */
export function linkDoorRhoName(key: string): string {
  const bracket = key.indexOf("[");
  if (bracket <= 0 || !key.endsWith("]")) return key;
  const name = key.slice(0, bracket);
  const args = key
    .slice(bracket + 1, key.length - 1)
    .split(/,\s*/)
    .filter((a) => a.length > 0);
  return `${name}__${args.join("__")}`;
}

/** Whether a door key names a generic instantiation (the bracket spelling). */
export function linkDoorIsGeneric(key: string): boolean {
  return key.includes("[") && key.endsWith("]");
}

/** The generic item name of a door key (`map[i32]` -> `map`), or undefined. */
export function linkDoorItemName(key: string): string | undefined {
  if (!linkDoorIsGeneric(key)) return undefined;
  return key.slice(0, key.indexOf("["));
}

/**
 * Generate the surface module for one binary dependency, or undefined when
 * the bytes carry no readable `rho_abi` section (the caller's refusal names
 * the file) or no link record (a plain dynamic library — no doors to link
 * through; the consumer's refusal names the fix).
 */
export function generateLinkDepSurface(dep: LinkDependency): LinkDepSurface | undefined {
  const abi = readRhoAbi(dep.wasm);
  if (abi === undefined || abi.link === undefined) return undefined;
  const moduleKey = linkImportModule(dep.name);
  const externWasmFields = new Map<string, string>();
  const genericItems: string[] = [];
  // The generic-item dedupe rides a Set next to the output list (first-door
  // order kept) instead of an includes scan per generic door; the exports
  // are indexed once for the door walk below instead of a scan per door.
  const genericSeen = new Set<string>();
  const exportByName = new Map<string, (typeof abi.exports)[number]>();
  for (const row of abi.exports) if (!exportByName.has(row.name)) exportByName.set(row.name, row);
  // The canonical-flat wire: a dep whose capability list names the policy
  // crosses its composite GROUP doors as the flat member expansion — a
  // multi-value call convention the consumer's plain call does not speak —
  // so the surface keeps every heap shape out and spells the flat kinds
  // only (the one wire that is its own expansion either way).
  const flatWire = abi.capabilities.includes("canonical-flat");
  const types: SurfaceTypes = { decls: [], declared: new Set() };
  const header: string[] = [
    `// The link surface of ${dep.name} — generated from the dependency's own`,
    `// rho_abi section (the truth), not from its sources. Do not edit: the`,
    `// signatures are what the dependency shipped; a stale copy refuses at`,
    `// the link verification instead of type-checking against one.`,
    "",
  ];
  const externs: string[] = [];
  for (const door of abi.link.doors) {
    const key = door.name.slice(1); // the door's `$` prefix
    const exportRow = exportByName.get(door.name);
    if (exportRow === undefined || exportRow.kind !== "fn") continue;
    const params: string[] = [];
    let spellable = true;
    exportRow.params.forEach((p, i) => {
      const spelling = rhoSpelling(p, types, flatWire);
      if (spelling === undefined) {
        spellable = false;
        return;
      }
      const argName = exportRow.paramNames[i];
      params.push(`${argName !== undefined && argName !== "" ? argName : `arg${i}`}: ${spelling}`);
    });
    let result = "";
    if (exportRow.result !== undefined) {
      const spelling = rhoSpelling(exportRow.result, types, flatWire);
      if (spelling === undefined) spellable = false;
      else result = ` -> ${spelling}`;
    }
    if (!spellable) {
      // The door carries a shape the rows cannot spell (the packed-element
      // array's stride-only row, the kinds a door never carries): the
      // surface leaves it out rather than guessing — the producer never
      // writes one for a listed item (the seeding refuses it), and a
      // hand-built section just narrows. The declarations the failed walk
      // reached stay: valid shapes, spelled for the doors that did spell.
      continue;
    }
    const rhoName = linkDoorRhoName(key);
    if (linkDoorIsGeneric(key)) {
      const item = linkDoorItemName(key);
      if (item !== undefined && !genericSeen.has(item)) {
        genericSeen.add(item);
        genericItems.push(item);
      }
    }
    externs.push(`extern "${moduleKey}" fn ${rhoName}(${params.join(", ")})${result};`);
    externWasmFields.set(rhoName, door.name);
  }
  // The declarations the signatures reached ride before the doors (types
  // first, first-reach order, a blank line between the blocks); a surface
  // whose doors carry no named shape stays byte-identical to the flat-only
  // spelling.
  const lines = types.decls.length > 0 ? [...header, ...types.decls, "", ...externs] : [...header, ...externs];
  return { source: lines.join("\n") + "\n", externWasmFields, genericItems };
}
