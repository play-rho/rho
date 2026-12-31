import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, checkProject } from "../src/index.js";
import { DIAGNOSTIC_CODES } from "../src/diagnostics.js";
import type { DiagnosticRepro } from "../src/diagnostics.js";
import type { Diagnostic as CoreDiagnostic } from "../src/span.js";
import type { ProjectScope } from "../src/project.js";

/**
 * The docs-table example pins that the drift census cannot express. Every
 * registry row's `example` IS the message its own reproducer fires — the
 * equality itself is the drift census's pin (diagnostics-codes.test.ts:
 * `rho --explain` and docs/errors.md quote the compiler verbatim) — and the
 * rows' cures retired the old second-voice reproducers this file once kept
 * for rows whose examples quoted another arm of the family. What remains
 * unique here is the position law on the thinnest pins: the exact span (or
 * file) a few codes land on, read straight off the registry's reproducers.
 */

/** Compile a repro exactly the way the drift census (diagnostics-codes) does. */
function compileRepro(repro: DiagnosticRepro): { ok: boolean; diagnostics: CoreDiagnostic[] } {
  const gate = repro.features !== undefined ? { features: repro.features } : {};
  const build = {
    ...gate,
    ...(repro.sharedRegionBytes !== undefined ? { sharedRegionBytes: repro.sharedRegionBytes } : {}),
    ...(repro.define !== undefined ? { define: repro.define } : {}),
    ...(repro.host !== undefined ? { host: repro.host } : {}),
    ...(repro.libInstantiate !== undefined ? { libInstantiate: repro.libInstantiate } : {}),
  };
  const lints =
    repro.lint === true
      ? repro.stdProfile === true
        ? { all: true, stdProfile: [repro.path?.split("/").slice(0, -1).join("/") ?? "."] }
        : { all: true }
      : undefined;
  if (repro.files === undefined) {
    return check(repro.source, {
      ...(repro.path !== undefined ? { path: repro.path } : {}),
      ...(repro.scopes !== undefined ? { scopes: repro.scopes as ProjectScope[] } : {}),
      ...(build !== undefined ? { build } : {}),
      ...(lints !== undefined ? { lints } : {}),
    });
  }
  const files = repro.files;
  return checkProject(repro.source, {
    ...(repro.path !== undefined ? { path: repro.path } : {}),
    ...(repro.scopes !== undefined ? { scopes: repro.scopes as ProjectScope[] } : {}),
    ...(build !== undefined ? { build } : {}),
    ...(lints !== undefined ? { lints } : {}),
    ...(repro.linkDeps !== undefined ? { linkDeps: repro.linkDeps } : {}),
    resolve: (candidate: string) => files[candidate] ?? null,
  });
}

/** The registry row for `code` — asserted to exist before use. */
function registryRow(code: string) {
  const row = DIAGNOSTIC_CODES.find((r) => r.code === code);
  assert.ok(row !== undefined, `${code} must be a registry row`);
  assert.ok(row.repro !== undefined, `${code} must carry a reproducer`);
  return row.repro!;
}

describe("diagnostics example positions", () => {
  it("the position law on the thinnest pins: the use site, the index literal, the crossing, the spelling, the shadow", () => {
    // E0215 points at the read that precedes the first assignment.
    const e0203Src = "fn main() -> i32 { let x: i32; let y = x + 1; y }";
    const e0203 = check(e0203Src);
    const use = e0203.diagnostics.find((d) => d.code === "E0215");
    assert.equal(use!.start, e0203Src.indexOf("x + 1"), "E0215 spans the premature read");
    assert.equal(use!.end, use!.start + 1);

    // E0221 points at the out-of-range literal itself.
    const e0215Src = "fn main() -> i32 { let a: [i32; 3] = [1, 2, 3]; a[3] }";
    const e0215 = check(e0215Src);
    const idx = e0215.diagnostics.find((d) => d.code === "E0221");
    assert.equal(idx!.start, e0215Src.indexOf("a[3]") + 2, "E0221 spans the literal 3");
    assert.equal(idx!.end, idx!.start + 1);

    // E0200 lands in the imported FILE, on the misplaced main's name — the
    // offsets are workspace-absolute (the renderer un-does the base), so the
    // honest pin here is the file the diagnostic names.
    const e0210 = compileRepro(registryRow("E0200"));
    const main = e0210.diagnostics.find((d) => d.code === "E0200") as (CoreDiagnostic & { file?: string });
    assert.equal(main.file, "vec.rho", "E0200 names the file whose main is misplaced");

    // E0203 spans the whole file-spelled import statement.
    const e0224 = compileRepro(registryRow("E0203"));
    const spell = e0224.diagnostics.find((d) => d.code === "E0203") as (CoreDiagnostic & { file?: string });
    assert.equal(spell.file, "main.rho");
    assert.deepEqual([spell.start, spell.end], [0, 'import "json.rho";'.length]);

    // W0009 spans the shadowing binding's name.
    const w0211 = compileRepro(registryRow("W0009"));
    const shadow = w0211.diagnostics.find((d) => d.code === "W0009") as (CoreDiagnostic & { file?: string });
    assert.equal(shadow.file, "main.rho");
    const shadowSrc = registryRow("W0009").source!;
    assert.equal(
      shadow.start,
      shadowSrc.indexOf("let json") + "let ".length,
      "W0009 spans the binding name",
    );
    assert.equal(shadow.end, shadow.start + "json".length);
  });
});
