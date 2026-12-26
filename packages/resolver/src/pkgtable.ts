/**
 * One string field of a package's `[package]` table, read off its
 * rho.toml. The resolver needs two of these keys from trees it does not own
 * — a dependency's configured source root, and a vendored path target's
 * published name — and reads them with one narrow scan instead of the full
 * manifest grammar: the field's line under the `[package]` header, nothing
 * else judged. The header's key is read the way the full parser reads keys
 * — a quoted key is one basic string, so `["package"]` names the
 * `[package]` table exactly as the bare spelling does — and a quoted
 * spelling the parser refuses (the literal `'...'` key) stays unwrapped, so
 * the scan answers null exactly where the manifest is broken TOML. A table
 * the scan cannot read answers null, the caller's default; a value that is
 * not a quoted string answers null too — the full loader reports broken
 * manifests where the build runs.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The `[package].<field>` string value of the rho.toml at `pkgRoot`, or
 * null when the manifest is absent, unreadable, or carries no readable
 * string under that key.
 */
export function packageTableField(pkgRoot: string, field: string): string | null {
  let text: string;
  try {
    text = readFileSync(join(pkgRoot, "rho.toml"), "utf8");
  } catch {
    return null;
  }
  let current = "";
  for (const rawLine of text.split(/\r?\n/)) {
    const line = stripComment(rawLine).trim();
    if (line === "") continue;
    if (line.startsWith("[")) {
      const end = line.indexOf("]");
      if (end === -1) continue;
      current = headerKey(line.slice(1, end).trim());
      continue;
    }
    if (current !== "package") continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    if (line.slice(0, eq).trim() !== field) continue;
    const scanned = scanBasicString(line.slice(eq + 1).trim());
    return scanned !== null && scanned.tail === "" ? scanned.value : null;
  }
  return null;
}

/**
 * A table header's key as the full parser reads it: a quoted key is one
 * basic string — the spelling the parser accepts wherever a bare key
 * stands — so `["package"]` unwraps to `package`; the whole header key must
 * be that one string, and any other spelling (the literal `'...'` key the
 * parser refuses, or a string with trailing junk) stands as written.
 */
function headerKey(raw: string): string {
  if (raw.startsWith('"')) {
    const scanned = scanBasicString(raw);
    if (scanned !== null && scanned.tail === "") return scanned.value;
  }
  return raw;
}

/** A line with surrounding spaces removed and a full-line comment dropped. */
function stripComment(rawLine: string): string {
  let inBasic = false;
  let inLiteral = false;
  for (let i = 0; i < rawLine.length; i++) {
    const ch = rawLine[i]!;
    if (inBasic) {
      if (ch === "\\") i++;
      else if (ch === '"') inBasic = false;
      continue;
    }
    if (inLiteral) {
      if (ch === "'") inLiteral = false;
      continue;
    }
    if (ch === '"') inBasic = true;
    else if (ch === "'") inLiteral = true;
    else if (ch === "#") return rawLine.slice(0, i);
  }
  return rawLine;
}

/** One basic string at the start of `rest`, with the unscanned tail, or null.
 * Exported as the narrow scanner's one lexical door: the LSP manifest reader
 * delegates its basic-string branch here (its literal-string branch stays
 * its own). */
export function scanBasicString(rest: string): { value: string; tail: string } | null {
  if (!rest.startsWith('"')) return null;
  let value = "";
  let i = 1;
  for (;;) {
    if (i >= rest.length) return null;
    const ch = rest[i]!;
    if (ch === '"') {
      i += 1;
      break;
    }
    if (ch === "\\") {
      const esc = rest[i + 1];
      if (esc === undefined) return null;
      if (esc === "u") {
        const hex = rest.slice(i + 2, i + 6);
        if (!/^[0-9A-Fa-f]{4}$/.test(hex)) return null;
        value += String.fromCharCode(parseInt(hex, 16));
        i += 6;
        continue;
      }
      const known: Record<string, string> = {
        '"': '"',
        "\\": "\\",
        n: "\n",
        r: "\r",
        t: "\t",
        b: "\b",
        f: "\f",
      };
      if (!(esc in known)) return null;
      value += known[esc]!;
      i += 2;
      continue;
    }
    value += ch;
    i += 1;
  }
  return { value, tail: rest.slice(i).trim() };
}
