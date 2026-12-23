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

/** The rho type spelling of one boundary value (the flat set only). */
function rhoSpelling(value: RhoAbiValueType): string | undefined {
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
    default:
      // A composite crossing is outside the door boundary set (the producer
      // refuses one at the seed; the checker refuses one at the export
      // closure) — the surface names it unspellable rather than guessing.
      return undefined;
  }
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
  const lines: string[] = [
    `// The link surface of ${dep.name} — generated from the dependency's own`,
    `// rho_abi section (the truth), not from its sources. Do not edit: the`,
    `// signatures are what the dependency shipped; a stale copy refuses at`,
    `// the link verification instead of type-checking against one.`,
    "",
  ];
  for (const door of abi.link.doors) {
    const key = door.name.slice(1); // the door's `$` prefix
    const exportRow = exportByName.get(door.name);
    if (exportRow === undefined || exportRow.kind !== "fn") continue;
    const params: string[] = [];
    let spellable = true;
    exportRow.params.forEach((p, i) => {
      const spelling = rhoSpelling(p);
      if (spelling === undefined) {
        spellable = false;
        return;
      }
      const argName = exportRow.paramNames[i];
      params.push(`${argName !== undefined && argName !== "" ? argName : `arg${i}`}: ${spelling}`);
    });
    let result = "";
    if (exportRow.result !== undefined) {
      const spelling = rhoSpelling(exportRow.result);
      if (spelling === undefined) spellable = false;
      else result = ` -> ${spelling}`;
    }
    if (!spellable) {
      // The door carries a shape outside the door boundary set: the surface
      // leaves it out (the producer never writes one for a listed item — the
      // seeding refuses it; a hand-built section just narrows).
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
    lines.push(`extern "${moduleKey}" fn ${rhoName}(${params.join(", ")})${result};`);
    externWasmFields.set(rhoName, door.name);
  }
  return { source: lines.join("\n") + "\n", externWasmFields, genericItems };
}
