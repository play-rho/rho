import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, checkProject } from "../src/index.js";
import { DIAGNOSTIC_CODES } from "../src/diagnostics.js";
import type { DiagnosticRepro } from "../src/diagnostics.js";
import type { Diagnostic as CoreDiagnostic } from "../src/span.js";
import type { ProjectScope } from "../src/project.js";

/**
 * The docs-table example census. Every registry row carries an `example` —
 * "a representative message from the family" — and that string is what
 * `rho --explain` prints and `docs/errors.md` renders, so a stale example
 * teaches users a message the compiler does not produce. This suite holds
 * every example against the real pipeline:
 *
 * - For most rows the row's own reproducer raises the example verbatim, and
 *   the pin is the equality.
 * - The remaining rows' examples are the voice of a SECOND shape in the
 *   family (a different clause of the same raise site, a different arm of
 *   the template). Each carries a second reproducer here, and the pin is
 *   again the equality — the docs table shows only messages a compiling
 *   program produced.
 *
 * A message-template edit that leaves its row's example behind fails the
 * equality pins; an example edited to something unreal fails both its
 * compile legs. Either direction, the table cannot drift silently.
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

/**
 * The second reproducers: one per row whose example is a family voice its
 * primary reproducer does not raise. Each entry was verified to raise its
 * row's example verbatim; the suite holds them to that.
 */
const SECONDARY_REPROS: Record<string, DiagnosticRepro> = {
  // The hex-escape voice: the primary repro's `\q` raises the unknown-escape
  // arm; the example is the bad-hex-digits arm of the same scanner branch.
  E0005: { source: 'fn main() -> i32 { let s = "\\xZZ"; 0 }' },
  // The import statement's own semicolon (the plain `expected ';'` voice,
  // not the let-statement's): an `as`-less import followed straight by `let`.
  E0100: {
    source: 'import "lib" let x = 1\nfn main() -> i32 { 0 }',
    files: { "lib.rho": "pub fn a() -> i32 { 0 }" },
  },
  // The overload-set voice with the whole declared list: the real message
  // quotes and comma-joins every member's spelling, so the example is the
  // two-member shape.
  E0205: {
    source:
      "fn min(a: i32, b: i32) -> i32 { a }\nfn min(a: f64, b: f64) -> i32 { 0 }\nfn main() -> i32 { min(1, 2, 3) }",
  },
  // The impl-conformance voice with the example's own trait and type names.
  E0206: {
    source:
      "trait Shape { fn area(self) -> f64; }\nstruct Circle { r: f64 }\nimpl Shape for Circle { }\nfn main() -> i32 { 0 }",
  },
  // The loop-capture move refusal over an Array-named binding: the template
  // spells the binding's name twice.
  E0208: {
    source:
      "struct Point { x: i32 }\nfn main() -> i32 {\n  let xs = Point { x: 1 };\n  let mut total = 0;\n  for i in 0..3 {\n    let f = fn() -> i32 { return xs.x; };\n    total += f();\n  }\n  return total;\n}",
  },
  // The `main`-in-an-imported-file voice of the project driver.
  E0210: {
    source: 'import "lib";\nfn main() -> i32 { 0 }',
    files: { "lib.rho": "fn main() -> i32 { 0 }" },
  },
  // The dependency-root clause: the tried-list names the importing file's
  // directory AND the dependency's root.
  E0211: {
    source: 'import "std/jso";\nfn main() -> i32 { 0 }',
    files: {},
    scopes: [{ dir: "/toolchain", dependencies: [{ name: "std", root: "/toolchain/std" }] }],
  },
  // The relative-path ambiguity voice: with a relative display path the two
  // candidates print as `util.rho` and `util/mod.rho`, not absolute paths.
  E0212: {
    source: 'import "util";\nfn main() -> i32 { 0 }',
    path: "main.rho",
    files: {
      "util.rho": "pub fn a() -> i32 { 0 }",
      "util/mod.rho": "pub fn b() -> i32 { 0 }",
    },
  },
  // The stated #[requires] contract voice (the primary repro raises the
  // SIMD-builtin arm of the same gate).
  E0213: {
    source: "#[requires(simd)]\nfn fast() -> i32 { 1 }\nfn main() -> i32 { fast() }",
    features: [],
  },
  // The Map-value refusal with the example's own struct name (the capture
  // rides the env under the group-capture lift, so the Map value
  // side is the voice the example spells).
  E0214: {
    source: "value struct Point { x: i32 }\nfn main() -> i32 {\n  let m: Map[i32, Point] = Map.new();\n  return 0;\n}",
  },
  // The from-method shape refusal with the example's own error types.
  E0219: {
    source:
      "struct ParseErr { }\nstruct NetErr { }\nimpl From[ParseErr] for NetErr {\n  fn from(self) -> NetErr {\n    return NetErr { };\n  }\n}\nfn main() -> i32 { 0 }",
  },
  // The wrong-count voice at a generic call (`id[i32, i32](1)` on a
  // one-parameter generic), not the not-generic voice the primary raises.
  E0220: {
    source: "fn id[T](x: T) -> T { x }\nfn main() -> i32 { id[i32, i32](1) }",
  },
  // The module-name fix with the example's own spelling.
  E0224: {
    source: 'import "json.rho";\nfn main() -> i32 { 0 }',
    path: "main.rho",
    files: {},
  },
  // The bare `unreachable match arm` voice (an arm another ARM kills), not
  // the after-total voice of the same warning.
  W0200: {
    source:
      "fn f(b: bool) -> i32 {\n  match b {\n    true => 1,\n    false => 2,\n    true => 3,\n  }\n}\nfn main() -> i32 { 0 }",
  },
  // The function-name voice of the naming lint (`what` reads "functions and
  // methods", the primary's local reads "locals").
  W0201: { source: "fn text_sub() -> i32 { 0 }\nfn main() -> i32 { text_sub() }" },
  // The missing-doc lint with the example's own fn name.
  W0207: {
    source: "pub fn shout(w: i32, h: i32) -> i32 { w * h }\nfn main() -> i32 { 0 }",
    lint: true,
  },
  // The missing-module-example lint with the example's own unit name,
  // under the profile the example names.
  W0208: {
    source:
      "/// A tiny unit.\n///\n/// Prose but no example block.\npub fn id(x: i32) -> i32 { x }\nfn main() -> i32 { 0 }",
    path: "/rho-std-root/hex.rho",
    scopes: [{ dir: "/rho-work", dependencies: [{ name: "std", root: "/rho-std-root" }] }],
    lint: true,
    stdProfile: true,
  },
  // The shadowing lint with the example's own module name.
  W0210: {
    source:
      'import "json";\nfn main() -> i32 {\n  let json = json.make();\n  let _ = json.used();\n  0\n}',
    path: "main.rho",
    files: {
      "json.rho":
        "pub struct Box { n: i32 }\npub fn make() -> Box { Box { n: 0 } }\npub fn used(self: Box) -> i32 { self.n }",
    },
  },
};

describe("diagnostics example census", () => {
  it("every row's example is a message its primary reproducer raises, or a registered second voice raises", () => {
    const equalityRows: string[] = [];
    for (const row of DIAGNOSTIC_CODES) {
      if (row.repro === undefined) continue;
      const result = compileRepro(row.repro);
      const hits = result.diagnostics.filter((d: CoreDiagnostic) => d.code === row.code);
      const primary = hits.some((d) => d.message === row.example);
      if (primary) {
        equalityRows.push(row.code);
        continue;
      }
      const secondary = SECONDARY_REPROS[row.code];
      assert.ok(
        secondary !== undefined,
        `${row.code}: the example names no voice the primary reproducer raises ` +
          `and carries no secondary reproducer — fix the example or register the shape:\n` +
          `  example: ${row.example}\n` +
          `  primary: ${hits.map((d) => d.message).join(" | ")}`,
      );
      const second = compileRepro(secondary);
      const secondHits = second.diagnostics.filter((d: CoreDiagnostic) => d.code === row.code);
      assert.ok(
        secondHits.some((d) => d.message === row.example),
        `${row.code}: the secondary reproducer must raise the example verbatim\n` +
          `  example: ${row.example}\n` +
          `  raised : ${secondHits.map((d) => d.message).join(" | ")}`,
      );
    }
    // Every registered second voice is needed: a row the primary already
    // covers must not carry a stale entry.
    for (const code of Object.keys(SECONDARY_REPROS)) {
      assert.ok(
        equalityRows.includes(code) === false,
        `${code}: the secondary reproducer is stale — the primary already raises the example`,
      );
    }
    assert.ok(equalityRows.length > 0, "the equality group must not empty out");
  });

  it("the second voices are refusals or warnings by the severity law, like the primaries", () => {
    for (const [code, repro] of Object.entries(SECONDARY_REPROS)) {
      const row = registryRow(code);
      const result = compileRepro(repro);
      const hits = result.diagnostics.filter((d: CoreDiagnostic) => d.code === code);
      assert.ok(hits.length > 0, `${code}: the secondary reproducer raised nothing`);
      if (row.code.startsWith("E") && row.code !== "E0008") {
        assert.equal(result.ok, false, `${code}: an error code must refuse the compile`);
      } else {
        assert.ok(
          hits.every((d) => d.severity === "warning"),
          `${code}: every raised diagnostic must be a warning`,
        );
      }
    }
  });

  it("the position law on the thinnest pins: the use site, the index literal, the crossing, the spelling, the shadow", () => {
    // E0203 points at the read that precedes the first assignment.
    const e0203Src = "fn main() -> i32 { let x: i32; let y = x + 1; y }";
    const e0203 = check(e0203Src);
    const use = e0203.diagnostics.find((d) => d.code === "E0203");
    assert.equal(use!.start, e0203Src.indexOf("x + 1"), "E0203 spans the premature read");
    assert.equal(use!.end, use!.start + 1);

    // E0215 points at the out-of-range literal itself.
    const e0215Src = "fn main() -> i32 { let a: [i32; 3] = [1, 2, 3]; a[3] }";
    const e0215 = check(e0215Src);
    const idx = e0215.diagnostics.find((d) => d.code === "E0215");
    assert.equal(idx!.start, e0215Src.indexOf("a[3]") + 2, "E0215 spans the literal 3");
    assert.equal(idx!.end, idx!.start + 1);

    // E0210 lands in the imported FILE, on the misplaced main's name — the
    // offsets are workspace-absolute (the renderer un-does the base), so the
    // honest pin here is the file the diagnostic names.
    const e0210 = compileRepro(SECONDARY_REPROS.E0210!);
    const main = e0210.diagnostics.find((d) => d.code === "E0210") as (CoreDiagnostic & { file?: string });
    assert.equal(main.file, "lib.rho", "E0210 names the file whose main is misplaced");

    // E0224 spans the whole file-spelled import statement.
    const e0224 = compileRepro(SECONDARY_REPROS.E0224!);
    const spell = e0224.diagnostics.find((d) => d.code === "E0224") as (CoreDiagnostic & { file?: string });
    assert.equal(spell.file, "main.rho");
    assert.deepEqual([spell.start, spell.end], [0, 'import "json.rho";'.length]);

    // W0210 spans the shadowing binding's name.
    const w0211 = compileRepro(SECONDARY_REPROS.W0210!);
    const shadow = w0211.diagnostics.find((d) => d.code === "W0210") as (CoreDiagnostic & { file?: string });
    assert.equal(shadow.file, "main.rho");
    const shadowSrc = SECONDARY_REPROS.W0210!.source!;
    assert.equal(
      shadow.start,
      shadowSrc.indexOf("let json") + "let ".length,
      "W0210 spans the binding name",
    );
    assert.equal(shadow.end, shadow.start + "json".length);
  });
});

/** The registry row for `code` — asserted to exist before use. */
function registryRow(code: string) {
  const row = DIAGNOSTIC_CODES.find((r) => r.code === code);
  assert.ok(row !== undefined, `${code} must be a registry row`);
  return row!;
}
