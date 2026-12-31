import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { check, checkProject, compile } from "../src/index.js";
import {
  DIAGNOSTIC_CODES,
  DIAGNOSTIC_BLOCKS,
  ERRORS_PAGE,
  errorsAnchor,
  registryEntry,
} from "../src/diagnostics.js";
import type { DiagnosticRepro } from "../src/diagnostics.js";
import type { Diagnostic as CoreDiagnostic } from "../src/span.js";
import type { ProjectScope } from "../src/project.js";

/**
 * The diagnostics drift census: the compiler's allocated codes, the exported
 * `DIAGNOSTIC_CODES` registry (the same rows `rho --explain`, `rho check`,
 * the LSP and the generated errors page read), and the spec surfaces must
 * agree exactly — the law's own section in `spec/internals/diagnostics.md`,
 * and the site's generated spec-page data (the /docs/spec page's registry
 * table, rendered from this registry at site-build time; the site's
 * built-output test re-pins the rendered page). The registry is
 * machine-readable all the way down: every row carries a name, phase,
 * family, summary, cause, fix, an example message and a minimal reproducer,
 * and the reproducer census below compiles each one and pins that it raises
 * exactly its code. Any new raise site must take the next unallocated number
 * in its block and land its registry row in the same commit; any spec edit
 * must keep the same set. Breaking either direction fails this suite, so the
 * documented table can never drift from the compiler.
 */

const HERE = fileURLToPath(new URL(".", import.meta.url));
// dist/test/ → dist → the compiler package → packages → the repo root
const REPO_ROOT = join(HERE, "..", "..", "..", "..");
const DIST_SRC = join(HERE, "..", "src");
// The site build's generated spec-page data (prepare.mjs writes it; the
// canonical `pnpm build` produces it before the suites run).
const SITE_SPEC_DATA = join(
  REPO_ROOT,
  "packages",
  "site",
  "app",
  "data",
  "generated",
  "spec.json",
);

const CODE_RE = /^[EW]\d{4}$/;
const NAME_RE = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

function tableCodes(): string[] {
  return DIAGNOSTIC_CODES.map((row) => row.code);
}

/**
 * Compile a row's reproducer the way the census compiles any program:
 * single-file when the repro carries no import candidates, project-shaped
 * when it does — `files` becomes the in-memory resolver, `scopes` the
 * dependency roots, `features` the `[build]` gate and `lint` the lint voice.
 */
function compileRepro(repro: DiagnosticRepro): { ok: boolean; diagnostics: CoreDiagnostic[] } {
  // The post-check rows (`compile: true`) type-check clean — their refusal
  // fires when the lowering names a shape the checker admits — so the
  // repro rides the full compile and the diagnostic comes out of the
  // lowering stage's driver (E0400's frame-budget abort), not the checker.
  if (repro.compile === true) {
    return compile(repro.source, {
      ...(repro.path !== undefined ? { path: repro.path } : {}),
      ...(repro.features !== undefined ? { build: { features: repro.features } } : {}),
    });
  }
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

describe("diagnostics code census", () => {
  it("the exported table is well-formed: unique, sorted within blocks, valid shapes", () => {
    const codes = tableCodes();
    assert.ok(codes.length > 0, "the table must not be empty");
    assert.equal(new Set(codes).size, codes.length, "codes must be unique");
    for (const row of DIAGNOSTIC_CODES) {
      assert.match(row.code, CODE_RE, `${row.code} must be an E####/W#### code`);
      assert.match(
        row.name,
        NAME_RE,
        `${row.code} needs a kebab-case short name, got '${row.name}'`,
      );
      assert.ok(row.phase.length > 0, `${row.code} needs a phase`);
      assert.ok(row.family.length > 0, `${row.code} needs a family`);
      assert.ok(row.summary.length > 0, `${row.code} needs a summary`);
      assert.ok(row.cause.length > 0, `${row.code} needs a cause`);
      assert.ok(row.fix.length > 0, `${row.code} needs a fix`);
      assert.ok(row.example.length > 0, `${row.code} needs an example message`);
      if (row.exampleNotes !== undefined) {
        assert.ok(
          Array.isArray(row.exampleNotes) && row.exampleNotes.length > 0,
          `${row.code}'s exampleNotes, when present, must list at least one note`,
        );
        for (const note of row.exampleNotes) {
          assert.ok(note.length > 0, `${row.code} carries an empty example note`);
        }
      }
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

  it("every row's short name is unique — prose and pages reach a code by its name", () => {
    const seen = new Map<string, string>();
    for (const row of DIAGNOSTIC_CODES) {
      const prev = seen.get(row.name);
      assert.ok(
        prev === undefined,
        `short name '${row.name}' is taken by both ${prev} and ${row.code}`,
      );
      seen.set(row.name, row.code);
    }
  });

  it("every row has a reproducer, except the internal rows and the server's lint rows", () => {
    // The internal set is exactly the emit block's two verifier tripwires —
    // both compiler bugs no rho program can raise, both exempt from the
    // reproducer compile.
    const INTERNAL_CODES = new Set(["E9000", "E9001"]);
    for (const row of DIAGNOSTIC_CODES) {
      if (row.internal === true) {
        assert.ok(
          INTERNAL_CODES.has(row.code),
          `only E9000 (the RC balance tripwire) and E9001 (the unwind landing pad verification) are internal; ${row.code} claimed it`,
        );
        assert.equal(
          row.repro,
          undefined,
          `${row.code} is internal: no rho program raises it, so it carries no reproducer`,
        );
        continue;
      }
      if (row.phase === "language server") {
        // The server's lint voice rides the open buffer's analysis, not a
        // compile — there is nothing a compile reproducer could pin here,
        // and the server's own suites pin each lint's firing.
        assert.equal(
          row.repro,
          undefined,
          `${row.code} is a server lint: it carries no compile reproducer`,
        );
        continue;
      }
      assert.ok(row.repro !== undefined, `${row.code} needs a reproducer`);
      assert.ok(
        row.repro.source.length > 0,
        `${row.code}'s reproducer must carry source`,
      );
    }
    // The two no-repro shapes hold exactly: internal is E9000 alone; the
    // server rows are the warning block's append-only lint tail.
    const noRepro = DIAGNOSTIC_CODES.filter((row) => row.repro === undefined);
    for (const row of noRepro) {
      assert.ok(
        row.internal === true || row.phase === "language server",
        `${row.code} has no reproducer but is neither internal nor a server lint`,
      );
    }
  });

  it("every reproducer compiles and raises exactly its code", async () => {
    const failures: string[] = [];
    for (const row of DIAGNOSTIC_CODES) {
      if (row.repro === undefined) continue;
      const result = compileRepro(row.repro);
      const hits: CoreDiagnostic[] = result.diagnostics.filter(
        (d: CoreDiagnostic) => d.code === row.code,
      );
      if (hits.length === 0) {
        failures.push(
          `${row.code}: the reproducer raised ${JSON.stringify(
            result.diagnostics.map((d: CoreDiagnostic) => [d.code, d.message]),
          )}`,
        );
        continue;
      }
      // The severity law: an E code refuses the compile, a W code warns or
      // hints at the lint table's declared severity (W0012, the one hint,
      // advises without gating).
      const isError = row.code.startsWith("E") && row.code !== "E0008";
      if (isError) {
        assert.equal(result.ok, false, `${row.code}: the reproducer must fail the compile`);
      } else {
        assert.ok(
          hits.every((d) => d.severity === "warning" || d.severity === "hint"),
          `${row.code}: every raised diagnostic must be a warning or a declared hint`,
        );
      }
    }
    assert.equal(failures.length, 0, `reproducers that raised nothing:\n${failures.join("\n")}`);
  });

  it("every row's example message is the text its reproducer fires — `rho --explain` and the errors page quote the compiler verbatim", () => {
    // The `example` field is not a paraphrase: `rho --explain` prints it and
    // docs/errors.md renders it as the family's sample message, so the
    // reproducer must fire exactly that string (leading/trailing whitespace
    // normalized; the body compares byte-for-byte). A drift in either
    // direction — the compiler rewording a message, the registry quoting a
    // stale one — breaks this pin.
    const drifted: string[] = [];
    for (const row of DIAGNOSTIC_CODES) {
      if (row.repro === undefined) continue;
      const result = compileRepro(row.repro);
      const hit = result.diagnostics.find((d: CoreDiagnostic) => d.code === row.code);
      if (hit === undefined) continue; // the code census above reports this
      if (hit.message.trim() !== row.example.trim()) {
        drifted.push(
          `${row.code}: the registry's example says\n  ${JSON.stringify(row.example)}\nbut the reproducer fires\n  ${JSON.stringify(hit.message)}`,
        );
      }
    }
    assert.equal(
      drifted.length,
      0,
      `${drifted.length} row(s) whose example message drifted from the fired text:\n${drifted.join("\n")}`,
    );
  });

  it("the server's rows continue the warning block: W0001-W0008 checker, W0009 the driver, W0010-W0013 checker and rho lint, W0014-W0018 the server's rows", () => {
    const compilerWarnings = DIAGNOSTIC_CODES.filter(
      (row) => row.code.startsWith("W") && row.phase !== "language server",
    );
    const serverLints = DIAGNOSTIC_CODES.filter(
      (row) => row.phase === "language server",
    );
    for (const row of compilerWarnings) assert.ok(row.code.startsWith("W00"), row.code);
    assert.deepEqual(
      serverLints.map((row) => row.code),
      ["W0014", "W0015", "W0016", "W0017", "W0018"],
      "the server's rows must continue the warning block append-only",
    );
  });

  it("the registry answers every code: registryEntry maps code → row", () => {
    for (const row of DIAGNOSTIC_CODES) {
      assert.equal(registryEntry(row.code), row, `${row.code} must resolve through registryEntry`);
    }
    assert.equal(registryEntry("E9999"), undefined, "an unallocated code resolves to nothing");
  });

  it("the errors page anchors resolve: one path, one anchor per code", () => {
    assert.match(ERRORS_PAGE, /^docs\/.*\.md$/, "the errors page lives under docs/");
    const anchors = DIAGNOSTIC_CODES.map((row) => errorsAnchor(row.code));
    assert.equal(new Set(anchors).size, anchors.length, "anchors must be unique");
    for (const anchor of anchors) {
      assert.ok(anchor.includes("#"), `anchor '${anchor}' must carry the code's fragment`);
    }
  });

  it("the policy's blocks are gap-free through each block's next code", () => {
    const codes = new Set(tableCodes());
    // The lexer block is contiguous E0001..E0011 (E0008 is the phase-wide
    // truncation note; it lives inside the block but names no family; E0010
    // is the path-separator family — `.` is the one separator, so a double
    // pair lexes as the pointed error; E0011 is the raw-string-layout
    // family — the C#/Kotlin indentation and line-shape laws of the
    // `"""…"""` literal).
    for (let n = 1; n <= 9; n++) assert.ok(codes.has(`E000${n}`), `E000${n} must be allocated`);
    assert.ok(codes.has("E0010"), "E0010 must be allocated");
    assert.ok(codes.has("E0011"), "E0011 must be allocated");
    assert.ok(codes.has("E0100"), "E0100 must be allocated");
    // The checker block is contiguous E0206..E0238: one code per family, no
    // holes — E0220 the value-type placements family (value structs and
    // the SIMD vector, the inline-group law), E0221 the
    // fixed-array indexing family (the compile-time index law), E0222 the
    // slice laws family (the view's placement and outlives refusals), E0210
    // the top-level-constant family (the scalar-literal initializer law),
    // E0217 the mut-self family (the mut-self refusal set), E0232 the From
    // conversion impls family (the '?' operator's cross-error-type
    // conversion surface), E0227 the explicit-type-arguments family (the
    // `f[T](...)` valve's refusals and every type-expression arity law),
    // E0233 the drop hook's impl
    // law family, E0234 the trait impl membership family (an impl carries
    // exactly its trait's requirements), E0223 the inline-enum placements
    // family (the carriers that would box an inline enum), E0203 the import
    // file spellings family, E0302-E0305 the #[export] attribute and
    // export-closure families (boundary families — the export/extern surface, with the
    // instantiation, link, throws, fn-value, worker, extern-class, async and
    // trap-entry families, sits in the E03 block), E0228 the generic-declaration family (the
    // declaration and instantiation laws), E0229 closure inference (the
    // light `=>` closure's wall), E0219 the Map/Set key-type law, E0224 the
    // type-less collection construction family (the ergonomics landing —
    // nothing defaults silently to i32), E0211 the build-time constant
    // override family (the build-define landing's mismatch law), E0209
    // the float literal fit family (a literal that rounds to infinity, or a
    // non-zero literal that rounds to zero, refuses naming the neighbors),
    // E0235 the
    // associated-member binding law (an impl binds exactly its trait's
    // associated types and consts), E0236 the impl-ownership and
    // extension-method families (the generic-methods landing), E0212 the comptime
    // evaluation law (the compile-time refusals), E0204 the binary dependency
    // link families (no readable section or link record, an unlisted generic
    // call), E0306 the [lib.instantiate] instantiation list family (a key
    // that is not an instantiation spelling of the package), and E0307 the
    // link door boundary family (an instantiation whose signature leaves the
    // flat boundary set), E0213 the const-generic-argument family (the const
    // parameter's law), E0308 the real-time allocation law (the #[real_time]
    // transitive proof), E0309-E0311 the throws extern's wrap families (the
    // boundary catch law's double wrap, its optional-dispatch and its
    // unit-return refusals), E0312 the fn-value position family (an fn value
    // crosses OUT only as an extern's parameter) and E0313 the fn invoke set
    // family (the callback's signature carries the invoke set within the
    // area bound), E0214 the layout constants' shape family (sizeOf /
    // alignOf / offsetOf asked off the law), E0314 the worker export's
    // module law (a worker-marked export beside a required extern), E0315
    // the extern class member law
    // (one host door per declared shape), E0316 the async marks' laws
    // (the async surface's await and registration laws), E0205 the import
    // visibility law (a cross-module use of a non-pub declaration), E0218
    // the unboxed twin write law (the lost field write through an
    // unboxed-element array's boxed twin), E0317 the trap entry's surface
    // (an entry taken as a first-class fn value — a record with no site),
    // E0237 the impl block bounds (the bounded impl's candidate gate — the
    // refusal names the missing bound and the block), E0238 the index
    // overload surface (no overload's answer is a Result or an Option), and
    // E0206 the ambiguous imported trait family (a bare imported trait name
    // two or more imports declare); the next new checker family takes
    // E0239. The boundary block's capability gates are contiguous
    // E0318..E0323 — E0318 the build-feature-gates family (the simd-off
    // surface rejection), E0319 the panic hook's composite-only registration
    // family, E0320 the host surface's wasi-tier gate (the build's [host]
    // wasi setting refuses every need whose tier it withholds), E0321 the
    // target-arm coverage family (a name whose every declaration is
    // target-selected keeps no arm under this build's target and no
    // fallback), E0322 the handle capability law (an extern handle is a
    // capability: no clone, no export-side mark) and E0323 the shared
    // region's build contract (a shared-region-bytes build without the
    // threads tier — the manifest loader's deliberate pass-through judged
    // at the compile boundary); the next boundary family takes E0324.
    // The post-check lowering block is contiguous E0400..E0400 — E0400 the
    // function frame budget (the lowering's named refusal for a source frame
    // past the substrate's 45000-slot ceiling, the sibling law the inliner's
    // splice gate already enforced on its own growth); the next post-check
    // family takes E0401.
    for (let n = 200; n <= 238; n++) assert.ok(codes.has(`E0${n}`), `E0${n} must be allocated`);
    for (let n = 300; n <= 323; n++) assert.ok(codes.has(`E0${n}`), `E0${n} must be allocated`);
    assert.ok(codes.has("E0400"), "E0400 must be allocated");
    assert.ok(codes.has("E9000"), "E9000 must be allocated");
    // The warning block is contiguous W0001..W0009: W0001 is the fallback
    // voice and W0002 the naming-style lint (the deprecation lint that once
    // held today's W0014 slot left with the bare constructor builtins it
    // warned on, and the block renumbered), W0003 the
    // struct-reference-cycle lint, W0004 the redundant-widening cast, W0005
    // the checker's unknown-build-time-override warning (the build-define
    // landing), W0006 the worker export's discarded-output warning (the
    // #[export(worker)] landing), W0007 the checker's unawaited-future
    // warning (the async surface's leak law), W0008 the
    // qualified-builtin-constructor style lint (the bare-constructor
    // landing), W0010-W0012 the lint command's documentation-coverage and
    // manual-index-loop lints, W0013 the manual-unwrap-or style lint,
    // W0014-W0017 the language server's lint voice (the camelCase law, the
    // discarded statement values, the float equality and the reference
    // cycles), W0018 the language server's too-large-document skip (the
    // degrade law's one diagnostic), and W0009 the driver's
    // module-shadowing lint. The next lint family takes W0019.
    for (let n = 1; n <= 18; n++)
      assert.ok(codes.has(`W00${String(n).padStart(2, "0")}`), `W00${n} must be allocated`);
  });

  it("every allocated code sits in a documented block, and reserved blocks stay empty", () => {
    const blockByPrefix = new Map(DIAGNOSTIC_BLOCKS.map((b) => [b.prefix, b]));
    for (const row of DIAGNOSTIC_CODES) {
      const block = blockByPrefix.get(row.code.slice(0, 3));
      assert.ok(
        block !== undefined,
        `${row.code}'s block ${row.code.slice(0, 3)}xx is not in DIAGNOSTIC_BLOCKS`,
      );
      assert.ok(
        block.reserved !== true,
        `${row.code} sits in reserved block ${block.prefix}xx — allocate it in an open block`,
      );
    }
    for (const block of DIAGNOSTIC_BLOCKS) {
      const allocated = DIAGNOSTIC_CODES.filter((row) => row.code.startsWith(block.prefix));
      if (block.reserved === true) {
        assert.equal(
          allocated.length,
          0,
          `reserved block ${block.prefix}xx holds codes: ${allocated.map((r) => r.code).join(", ")}`,
        );
        assert.equal(
          block.next,
          undefined,
          `reserved block ${block.prefix}xx takes no allocations, so it names no next code`,
        );
      } else {
        assert.ok(
          allocated.length > 0,
          `open block ${block.prefix}xx holds no codes — mark it reserved until one lands`,
        );
        assert.ok(block.next !== undefined, `open block ${block.prefix}xx must name its next code`);
      }
    }
  });

  it("each block's documented next code is its first free slot", () => {
    for (const block of DIAGNOSTIC_BLOCKS) {
      if (block.next === undefined) continue;
      assert.match(block.next, CODE_RE, `${block.prefix}'s next code must be an E####/W#### code`);
      assert.equal(
        registryEntry(block.next),
        undefined,
        `${block.prefix}'s documented next code ${block.next} is already allocated`,
      );
      const base = Math.max(Number(block.prefix.slice(1)) * 100, 1);
      let n = base;
      const used = new Set(
        DIAGNOSTIC_CODES.filter((row) => row.code.startsWith(block.prefix)).map(
          (row) => Number(row.code.slice(1)),
        ),
      );
      while (used.has(n)) n++;
      assert.equal(
        block.next,
        `${block.prefix[0]}${String(n).padStart(4, "0")}`,
        `${block.prefix}'s documented next code must be its first free slot`,
      );
    }
  });

  it("the compiled diagnostic surface emits exactly the documented set", () => {
    const compiled = new Set<string>();
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (entry.name.endsWith(".js")) {
          // The registry module itself is data, not raise sites — its table
          // and blocks carry every code as a literal by design, so it never
          // counts as surface. Every other module's code literals are raise
          // sites, and each must hold a registry row.
          if (path.endsWith(join("src", "diagnostics.js"))) continue;
          const text = readFileSync(path, "utf8");
          for (const match of text.matchAll(/["']([EW]\d{4})["']/g)) compiled.add(match[1]!);
        }
      }
    };
    walk(DIST_SRC);
    // The language server's lint voice raises codes too (the W00xx block's
    // append-only tail); its compiled analysis walks as surface like any
    // other raise site, so a server lint without a registry row fails here.
    walk(join(REPO_ROOT, "packages", "lsp", "dist", "src"));
    const documented = new Set(tableCodes());
    assert.deepEqual(
      [...compiled].sort(),
      [...documented].sort(),
      "the codes the compiled compiler can emit must match DIAGNOSTIC_CODES exactly",
    );
  });

  it("spec/internals/diagnostics.md documents exactly the allocated set", () => {
    const spec = readFileSync(join(REPO_ROOT, "spec", "internals", "diagnostics.md"), "utf8");
    const start = spec.indexOf("# Diagnostics");
    assert.ok(start !== -1, "spec/internals/diagnostics.md must carry a `# Diagnostics` section");
    const next = spec.indexOf("\n## ", start + 1);
    const section = spec.slice(start, next === -1 ? spec.length : next);
    const documented = new Set(section.match(/[EW]\d{4}/g) ?? []);
    assert.deepEqual(
      [...documented].sort(),
      [...new Set(tableCodes())].sort(),
      "the spec's Diagnostics section must name exactly the allocated codes",
    );
  });

  it(
    "the site's generated spec page data documents exactly the allocated set",
    {
      skip: existsSync(SITE_SPEC_DATA)
        ? false
        : "the site is not built — the canonical loop builds first (pnpm build); the site's own built-output leg re-pins the rendered page against this registry",
    },
    () => {
      // The /docs/spec page's diagnostics table is generated by the site
      // build (prepare.mjs's specDiagnosticsRows, the same DIAGNOSTIC_CODES
      // table the errors page's index renders) — the hand-ported HTML and
      // its per-landing hand edits are gone. This leg holds the GENERATOR's
      // output to the registry; the site's built-output test holds the
      // rendered dist page to it, so registry → generated data → rendered
      // page is pinned end to end.
      const body = JSON.parse(readFileSync(SITE_SPEC_DATA, "utf8")).body as string;
      const documented = new Set(body.match(/[EW]\d{4}/g) ?? []);
      assert.deepEqual(
        [...documented].sort(),
        [...new Set(tableCodes())].sort(),
        "the site spec page's generated data must name exactly the allocated codes",
      );
    },
  );

  it("each family holds exactly one code: family names are unique per phase block", () => {
    const seen = new Map<string, string>();
    for (const row of DIAGNOSTIC_CODES) {
      const key = `${row.phase}.${row.family}`;
      const prev = seen.get(key);
      assert.ok(
        prev === undefined || prev === row.code,
        `family '${row.family}' in phase '${row.phase}' is claimed by both ${prev} and ${row.code}`,
      );
      seen.set(key, row.code);
    }
  });
});
