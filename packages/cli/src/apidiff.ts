/**
 * `rho api diff <from.wasm> <to.wasm>` — the API stability tool
 * spec/versions.md's "Enforcement today, tooling tomorrow" section calls
 * for: diff two builds' `rho_abi` sections (the export, type and import
 * tables — the module's public surface) and classify every change against
 * that policy's classes.
 *
 * The classification reads spec/versions.md's own law, applied to a
 * module's public API:
 *
 * - **breaking** — the semver major class (the minor, while the major is
 *   0): an export removed or renamed (a rename reads as remove + add), an
 *   export's signature changed — its parameters, their names, its result,
 *   its callability — a variadic spelling gained or lost (the generated
 *   declarations' JS shape changes), an exported type removed or whose
 *   shape changed in any row (fields, variants, size, tag), or an import
   * the module's host must newly provide or whose signature moved (a
 *   consumer embedding the module must now supply more).
 * - **additive** — the minor class: an export added, an exported type
 *   added, an import removed (the host's obligations only shrink).
 * - **patch** — the fix class, invisible to a correct caller: a trailing
 *   parameter's default value changed (the parameter stays optional with
 *   the same type; the glue fills a different spelled constant), or the
 *   export's/entry's order moved without any row changing.
 *
 * The output is one line per change with its class, a summary tally, and
 * the exit: 0 when only additive/patch changes were found, 1 when a
 * breaking change is present (documented in the command's help). Reading
 * the modules is the caller's job — this module answers pure functions over
 * the reader's decoded tables, so the pins drive the classification
 * directly.
 */

import type { RhoAbi, RhoAbiExport, RhoAbiValueType } from "@play-rho/compiler";

/** One classified change between two builds' public surfaces. */
export interface ApiChange {
  /** The spec class: breaking, additive or patch. */
  class: "breaking" | "additive" | "patch";
  /** The surface row the change is about: an export, a type or an import. */
  subject: "export" | "type" | "import";
  /** The row's name: the export name, the type's declared name, or the import's `module.name`. */
  name: string;
  /** One human line: what changed. */
  message: string;
}

/** The boundary spelling of one value type, for the change lines. */
function spell(value: RhoAbiValueType | undefined): string {
  if (value === undefined) return "()";
  switch (value.kind) {
    case "scalar":
      return value.name ?? "scalar";
    case "string":
      return "string";
    case "bytes":
      return "bytes";
    case "array-byte":
    case "array-i32":
    case "array-i64":
    case "array-f32":
    case "array-f64":
    case "array-bool":
    case "array-char":
      return value.kind;
    case "struct":
      return `${value.name}(${value.fields.map((f) => f.name).join(", ")})`;
    case "enum":
      return `${value.name}(${value.variants.map((v) => v.name).join(" | ")})`;
    case "option":
      return "option";
    default:
      return value.kind;
  }
}

/** The signature spelling of one fn-shaped row. */
function signature(row: { params: RhoAbiValueType[]; result?: RhoAbiValueType }): string {
  return `(${row.params.map(spell).join(", ")}) -> ${spell(row.result)}`;
}

/** Order-sensitive equality of two value-type lists, by their declared shape. */
function sameShape(a: RhoAbiValueType | RhoAbiValueType[] | undefined, b: RhoAbiValueType | RhoAbiValueType[] | undefined): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** The default rows' spelling, for the change lines. */
function defaultsOf(row: RhoAbiExport): string {
  return JSON.stringify(row.paramDefaults ?? []);
}

/**
 * Classify every change between `from` and `to`'s public tables. Export
 * order is identity (the section's order is the declaration order a
 * consumer reads); the change lines follow: removals, additions, then the
 * per-export shape checks, then types, then imports.
 */
export function diffAbi(from: RhoAbi, to: RhoAbi): ApiChange[] {
  const changes: ApiChange[] = [];

  const fromExports = new Map(from.exports.map((row) => [row.name, row]));
  const toExports = new Map(to.exports.map((row) => [row.name, row]));

  for (const row of from.exports) {
    if (!toExports.has(row.name)) {
      changes.push({ class: "breaking", subject: "export", name: row.name, message: `export '${row.name}' removed` });
    }
  }
  for (const row of to.exports) {
    if (!fromExports.has(row.name)) {
      const shape = row.kind === "fn" ? ` ${signature(row)}` : "";
      changes.push({
        class: "additive",
        subject: "export",
        name: row.name,
        message: `export '${row.name}' added (${row.kind}${shape})`,
      });
    }
  }
  for (const [name, before] of fromExports) {
    const after = toExports.get(name);
    if (after === undefined) continue; // removed, already reported
    if (before.kind !== after.kind) {
      changes.push({
        class: "breaking",
        subject: "export",
        name,
        message: `export '${name}' kind changed: ${before.kind} became ${after.kind}`,
      });
      continue;
    }
    if (before.kind === "fn") {
      if (!sameShape(before.params, after.params) || !sameShape(before.result, after.result)) {
        changes.push({
          class: "breaking",
          subject: "export",
          name,
          message: `export '${name}' signature changed: ${signature(before)} became ${signature(after)}`,
        });
      }
      if (JSON.stringify(before.paramNames) !== JSON.stringify(after.paramNames)) {
        changes.push({
          class: "breaking",
          subject: "export",
          name,
          message: `export '${name}' parameter names changed: [${before.paramNames.join(", ")}] became [${after.paramNames.join(", ")}]`,
        });
      }
      if (defaultsOf(before) !== defaultsOf(after)) {
        changes.push({
          class: "patch",
          subject: "export",
          name,
          message: `export '${name}' parameter defaults changed`,
        });
      }
      const beforeUncallable = before.uncallable !== undefined;
      const afterUncallable = after.uncallable !== undefined;
      if (beforeUncallable !== afterUncallable) {
        changes.push({
          class: "breaking",
          subject: "export",
          name,
          message:
            afterUncallable
              ? `export '${name}' became uncallable: ${after.uncallable}`
              : `export '${name}' became callable`,
        });
      }
      const beforeVariadic = from.variadicExports.includes(name);
      const afterVariadic = to.variadicExports.includes(name);
      if (beforeVariadic !== afterVariadic) {
        changes.push({
          class: "breaking",
          subject: "export",
          name,
          message: `export '${name}' ${afterVariadic ? "became variadic" : "is no longer variadic"} (the declared JS rest shape changes)`,
        });
      }
    }
  }

  // The exported types: identity by declared name; any shape row differing
  // is a break (the JS constructor's shape changed).
  const typeName = (t: RhoAbiValueType): string => (t as { name?: string }).name ?? t.kind;
  const fromTypes = new Map(from.types.map((t) => [typeName(t), t]));
  const toTypes = new Map(to.types.map((t) => [typeName(t), t]));
  for (const [name, t] of fromTypes) {
    if (!toTypes.has(name)) {
      changes.push({ class: "breaking", subject: "type", name, message: `exported type '${name}' removed` });
    }
  }
  for (const [name, t] of toTypes) {
    if (!fromTypes.has(name)) {
      changes.push({ class: "additive", subject: "type", name, message: `exported type '${name}' added (${t.kind})` });
    }
  }
  for (const [name, before] of fromTypes) {
    const after = toTypes.get(name);
    if (after === undefined) continue;
    if (JSON.stringify(before) !== JSON.stringify(after)) {
      changes.push({
        class: "breaking",
        subject: "type",
        name,
        message: `exported type '${name}' shape changed`,
      });
    }
  }

  // The imports: the host's obligations. Added or signature-moved is
  // breaking (a consumer's host must provide more); removed is additive
  // (the obligations only shrink).
  const importKey = (row: { module: string; name: string }) => `${row.module}.${row.name}`;
  const fromImports = new Map(from.imports.map((row) => [importKey(row), row]));
  const toImports = new Map(to.imports.map((row) => [importKey(row), row]));
  for (const [key, row] of fromImports) {
    const after = toImports.get(key);
    if (after === undefined) {
      changes.push({
        class: "additive",
        subject: "import",
        name: key,
        message: `import '${key}' removed (the host's obligations shrink)`,
      });
      continue;
    }
    if (!sameShape(row.params, after.params) || !sameShape(row.result, after.result)) {
      changes.push({
        class: "breaking",
        subject: "import",
        name: key,
        message: `import '${key}' signature changed: ${signature(row)} became ${signature(after)}`,
      });
    }
  }
  for (const [key, row] of toImports) {
    if (!fromImports.has(key)) {
      changes.push({
        class: "breaking",
        subject: "import",
        name: key,
        message: `import '${key}' added (the host must now provide it) ${signature(row)}`,
      });
    }
  }

  return changes;
}

/** The one-line spelling of a change, the command's output row. */
export function renderChange(change: ApiChange): string {
  return `${change.class}: ${change.message}`;
}

/** The summary tally line. */
export function renderTally(changes: ApiChange[]): string {
  const count = (cls: ApiChange["class"]) => changes.filter((c) => c.class === cls).length;
  return `summary: ${count("breaking")} breaking, ${count("additive")} additive, ${count("patch")} patch`;
}

/** True when any change is breaking — the command's exit law. */
export function hasBreaking(changes: ApiChange[]): boolean {
  return changes.some((c) => c.class === "breaking");
}
