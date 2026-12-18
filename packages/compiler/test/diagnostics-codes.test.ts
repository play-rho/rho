import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DIAGNOSTIC_CODES } from "../src/diagnostics.js";

/**
 * The diagnostics drift census: the compiler's allocated codes, the exported
 * `DIAGNOSTIC_CODES` table (the same rows `rho doc`, the website and the
 * playground read), and the two spec pages must agree exactly. Any new raise
 * site must take the next unallocated number in its block and add a row here;
 * any spec edit must keep the same set. Breaking either direction fails this
 * suite, so the documented table can never drift from the compiler.
 */

const HERE = fileURLToPath(new URL(".", import.meta.url));
// dist/test/ → dist → the compiler package → packages → the repo root
const REPO_ROOT = join(HERE, "..", "..", "..", "..");
const DIST_SRC = join(HERE, "..", "src");

const CODE_RE = /^[EW]\d{4}$/;

function tableCodes(): string[] {
  return DIAGNOSTIC_CODES.map((row) => row.code);
}

describe("diagnostics code census", () => {
  it("the exported table is well-formed: unique, sorted within blocks, valid shapes", () => {
    const codes = tableCodes();
    assert.ok(codes.length > 0, "the table must not be empty");
    assert.equal(new Set(codes).size, codes.length, "codes must be unique");
    for (const row of DIAGNOSTIC_CODES) {
      assert.match(row.code, CODE_RE, `${row.code} must be an E####/W#### code`);
      assert.ok(row.phase.length > 0, `${row.code} needs a phase`);
      assert.ok(row.family.length > 0, `${row.code} needs a family`);
      assert.ok(row.summary.length > 0, `${row.code} needs a summary`);
      assert.ok(row.example.length > 0, `${row.code} needs an example message`);
    }
    // Ascending order within each prefix block (errors, then warnings — the
    // warning block is listed after the error blocks, not interleaved).
    const errors = codes.filter((c) => c.startsWith("E"));
    const warnings = codes.filter((c) => c.startsWith("W"));
    assert.deepEqual(errors, [...errors].sort(), "error codes must be listed in ascending order");
    assert.deepEqual(
      warnings,
      [...warnings].sort(),
      "warning codes must be listed in ascending order",
    );
    assert.equal(
      codes.indexOf(codes.find((c) => c.startsWith("W"))!),
      codes.length - warnings.length,
      "the warning rows must come after every error row",
    );
  });

  it("the policy's blocks are gap-free: E0001-E0009, E0100, E0200-E0219, E0900, W0200-W0202", () => {
    const codes = new Set(tableCodes());
    // The lexer block is contiguous E0001..E0009 (E0008 is the phase-wide
    // truncation note; it lives inside the block but names no family).
    for (let n = 1; n <= 9; n++) assert.ok(codes.has(`E000${n}`), `E000${n} must be allocated`);
    assert.ok(codes.has("E0100"), "E0100 must be allocated");
    // The checker block is contiguous E0200..E0217: one code per family, no
    // holes — E0213 is the build-feature-gates family (the simd-off surface
    // rejection), E0214 the value-type placements family, E0215 the
    // fixed-array indexing family (the compile-time index law), E0216 the
    // slice laws family (the view's placement and outlives refusals) and
    // E0217 the top-level-constant family (the scalar-literal initializer
    // law), E0218 the mutating-methods family (the mut-self refusal set)
    // and E0219 the From conversion impls family (the '?' operator's
    // cross-error-type conversion surface); the next new family takes
    // E0220.
    for (let n = 200; n <= 219; n++) assert.ok(codes.has(`E0${n}`), `E0${n} must be allocated`);
    // law) and E0218 the mutating-methods family (the mut-self lane's
    // refusal set); the next new family takes E0219.
    for (let n = 200; n <= 219; n++) assert.ok(codes.has(`E0${n}`), `E0${n} must be allocated`);
    assert.ok(codes.has("E0900"), "E0900 must be allocated");
    // The warning block is contiguous W0200..W0202: W0200 is the fallback
    // voice, W0201 the naming-style lint, W0202 the deprecation lint for the
    // legacy bare constructor builtins — the next warning family takes W0203.
    for (let n = 200; n <= 202; n++) assert.ok(codes.has(`W0${n}`), `W0${n} must be allocated`);
  });

  it("the compiled diagnostic surface emits exactly the documented set", () => {
    const compiled = new Set<string>();
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (entry.name.endsWith(".js")) {
          const text = readFileSync(path, "utf8");
          for (const match of text.matchAll(/["']([EW]\d{4})["']/g)) compiled.add(match[1]!);
        }
      }
    };
    walk(DIST_SRC);
    const documented = new Set(tableCodes());
    assert.deepEqual(
      [...compiled].sort(),
      [...documented].sort(),
      "the codes the compiled compiler can emit must match DIAGNOSTIC_CODES exactly",
    );
  });

  it("spec/overview.md's Diagnostics section documents exactly the allocated set", () => {
    const spec = readFileSync(join(REPO_ROOT, "spec", "overview.md"), "utf8");
    const start = spec.indexOf("### Diagnostics");
    assert.ok(start !== -1, "spec/overview.md must have a `### Diagnostics` section");
    const next = spec.indexOf("\n### ", start + 1);
    const section = spec.slice(start, next === -1 ? spec.length : next);
    const documented = new Set(section.match(/[EW]\d{4}/g) ?? []);
    assert.deepEqual(
      [...documented].sort(),
      [...new Set(tableCodes())].sort(),
      "the spec's Diagnostics section must name exactly the allocated codes",
    );
  });

  it("the site's spec page documents exactly the allocated set", () => {
    const html = readFileSync(
      join(REPO_ROOT, "packages", "site", "src", "spec", "index.html"),
      "utf8",
    );
    const documented = new Set(html.match(/[EW]\d{4}/g) ?? []);
    assert.deepEqual(
      [...documented].sort(),
      [...new Set(tableCodes())].sort(),
      "the site spec page must name exactly the allocated codes",
    );
  });

  it("each family holds exactly one code: family names are unique per phase block", () => {
    const seen = new Map<string, string>();
    for (const row of DIAGNOSTIC_CODES) {
      const key = `${row.phase}::${row.family}`;
      const prev = seen.get(key);
      assert.ok(
        prev === undefined || prev === row.code,
        `family '${row.family}' in phase '${row.phase}' is claimed by both ${prev} and ${row.code}`,
      );
      seen.set(key, row.code);
    }
  });
});
