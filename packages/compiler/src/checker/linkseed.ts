/**
 * The `[lib.instantiate]` door keys: the manifest spelling's parser and the
 * type arguments' resolver — the seeding's parsing half (checker/mono.ts's
 * `seedLinkInstantiations` calls in). A key resolves through the REAL
 * parser and the checker's own type resolver, never a hand-rolled grammar:
 * the same resolution a written type annotation gets.
 */

import type { TypeExpr } from "../ast.js";
import { parse } from "../parser.js";
import { makeSpan } from "../span.js";
import type { RhoType } from "../types.js";

/** The zero span (the manifest keys carry no source span). */
export const ZERO_SPAN = makeSpan(0, 0);

/** A rho identifier's spelling (the item name the key names). */
function isIdentSpelling(text: string): boolean {
  if (text.length === 0) return false;
  const first = text[0]!;
  if (!((first >= "A" && first <= "Z") || (first >= "a" && first <= "z") || first === "_")) return false;
  for (const ch of text) {
    if (!((ch >= "A" && ch <= "Z") || (ch >= "a" && ch <= "z") || (ch >= "0" && ch <= "9") || ch === "_")) return false;
  }
  return true;
}

/** Split a bracket list's comma-separated spellings on top-level commas only. */
function splitTopLevelArgs(inner: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of inner) {
    if (ch === "[") depth++;
    else if (ch === "]") depth--;
    if (ch === "," && depth === 0) {
      out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur.trim().length > 0 || out.length > 0) out.push(cur.trim());
  return out.filter((a) => a.length > 0);
}

/**
 * Parse one `[lib.instantiate]` key: the item's name with its type
 * arguments — the bracket spelling (`map[i32]`, `Pair[i32, string]`) or the
 * checker's own mangled one (`map__i32`). Undefined when the key is neither.
 */
export function parseLinkInstantiationKey(key: string): { name: string; args: string[] } | undefined {
  const bracket = key.indexOf("[");
  if (bracket > 0 && key.endsWith("]")) {
    const name = key.slice(0, bracket);
    if (!isIdentSpelling(name)) return undefined;
    const args = splitTopLevelArgs(key.slice(bracket + 1, key.length - 1));
    return { name, args };
  }
  if (key.includes("__")) {
    const parts = key.split("__");
    const name = parts[0]!;
    const args = parts.slice(1);
    if (!isIdentSpelling(name) || args.some((a) => !isIdentSpelling(a) && !a.includes("["))) return undefined;
    return { name, args };
  }
  return undefined;
}

/**
 * Resolve one type-argument spelling to a RhoType through the real parser
 * and the checker's own type resolver — the same resolution a written type
 * annotation gets. Undefined (with the seed module's diagnostics rolled
 * back) when the spelling does not parse or names nothing; the seeding
 * emits its own pointed E0212 instead of a mislabeled one.
 */
export function resolveSpellingToType(
  spelling: string,
  checker: { resolveTypeExpr: (te: TypeExpr) => RhoType; diagnostics: unknown[] },
): RhoType | undefined {
  const parsed = parse(`fn __link_seed__() -> ${spelling} {}`);
  if (parsed.diagnostics.length > 0) return undefined;
  const item = parsed.module.items[0];
  if (item === undefined || item.kind !== "FnDecl" || item.returnType === undefined) return undefined;
  const before = checker.diagnostics.length;
  const type = checker.resolveTypeExpr(item.returnType);
  if (type.kind === "error") {
    checker.diagnostics.length = before;
    return undefined;
  }
  return type;
}
