/**
 * The generated errors page: `docs/errors.md`, rendered from the compiler's
 * diagnostic registry (`@play-rho/compiler/diagnostics`) — one anchor per
 * code, the registry text (name, phase, family, summary, cause, fix, an
 * example message) and the reproducer's own compiled output under each.
 *
 * The page is generated, never hand-edited: `tools/errors-page.test.mjs`
 * re-renders it and fails the suite the moment the file drifts from the
 * registry, and the compiler's census test compiles every reproducer
 * independently, so the text, the compiler's codes and the page can never
 * disagree in any direction. Regenerate by hand after a registry change:
 *
 *     node tools/gen-errors-page.mjs
 *
 * `rho --explain <CODE>`, `rho check`'s code notes and the LSP's
 * "more information" links all point at this page's anchors
 * (`docs/errors.md#E0208`).
 */

import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  check,
  checkProject,
  compile,
  locateDiagnostic,
  offsetToLineCol,
  DIAGNOSTIC_CODES,
  DIAGNOSTIC_BLOCKS,
  ERRORS_PAGE,
  TRAP_LIBRARY_KINDS,
} from "../packages/compiler/dist/src/index.js";

/** The label the page prints for the reproducer's root file. */
const ROOT_LABEL = "main.rho";

/**
 * Compile one registry row's reproducer exactly the way the compiler's
 * census compiles it: single-file when the repro carries no import
 * candidates, project-shaped when it does. Returns the diagnostics, the
 * root source and (project-shaped) the loaded module list, so the page can
 * print true per-file locations.
 */
function compileRepro(repro) {
  // The post-check rows (`compile: true`) type-check clean — their refusal
  // fires when the lowering names a shape the checker admits — so the
  // repro rides the full compile, the same way the census compiles it.
  if (repro.compile === true) {
    const result = compile(repro.source, {
      ...(repro.path !== undefined ? { path: repro.path } : {}),
      ...(repro.features !== undefined ? { build: { features: repro.features } } : {}),
    });
    return { diagnostics: result.diagnostics, modules: undefined };
  }
  const gate = repro.features !== undefined ? { features: repro.features } : {};
  const build = {
    ...gate,
    ...(repro.sharedRegionBytes !== undefined ? { sharedRegionBytes: repro.sharedRegionBytes } : {}),
    ...(repro.define !== undefined ? { define: repro.define } : {}),
    ...(repro.host !== undefined ? { host: repro.host } : {}),
    ...(repro.libInstantiate !== undefined ? { libInstantiate: repro.libInstantiate } : {}),
  };
  // The module-example lint's one selection is the lint command's
  // --std-profile root; a W0011 reproducer compiles as a profiled unit —
  // the repro source's own directory — exactly the way the census
  // compiles it.
  const lints =
    repro.stdProfile === true
      ? { all: true, stdProfile: [repro.path?.split("/").slice(0, -1).join("/") ?? "."] }
      : repro.lint === true
        ? { all: true }
        : undefined;
  if (repro.files === undefined) {
    const result = check(repro.source, {
      ...(repro.path !== undefined ? { path: repro.path } : {}),
      ...(repro.scopes !== undefined ? { scopes: repro.scopes } : {}),
      ...(build !== undefined ? { build } : {}),
      ...(lints !== undefined ? { lints } : {}),
    });
    return { diagnostics: result.diagnostics, modules: undefined };
  }
  const files = repro.files;
  const project = checkProject(repro.source, {
    ...(repro.path !== undefined ? { path: repro.path } : {}),
    ...(repro.scopes !== undefined ? { scopes: repro.scopes } : {}),
    ...(build !== undefined ? { build } : {}),
    ...(lints !== undefined ? { lints } : {}),
    ...(repro.linkDeps !== undefined ? { linkDeps: repro.linkDeps } : {}),
    resolve: (candidate) => files[candidate] ?? null,
  });
  return { diagnostics: project.diagnostics, modules: project.modules };
}

/**
 * One diagnostic as the page prints it: `file:line:col: severity[code]:
 * message`, resolved to the true per-file position when the compile was
 * project-shaped (the loaded module list carries the composite offsets).
 */
function formatReproDiagnostic(diag, modules, rootSource) {
  // The severity prints as the diagnostic carries it: the registry's
  // vocabulary is error, warning and hint (the lint table's advisory voice).
  const severity = diag.severity;
  if (modules === undefined) {
    const loc = offsetToLineCol(rootSource, diag.start);
    return `${ROOT_LABEL}:${loc.line}:${loc.col}: ${severity}[${diag.code}]: ${diag.message}`;
  }
  const { module, local } = locateDiagnostic(diag, modules);
  const label = module.base === 0 ? ROOT_LABEL : module.path;
  const loc = offsetToLineCol(module.source, local.start);
  return `${label}:${loc.line}:${loc.col}: ${severity}[${diag.code}]: ${diag.message}`;
}

/** The whole page as one markdown string, from the live registry. */
export function renderErrorsPage() {
  const out = [];
  out.push("<!-- Generated by tools/gen-errors-page.mjs from the compiler's");
  out.push("     diagnostic registry — do not edit by hand. Regenerate:");
  out.push("     node tools/gen-errors-page.mjs -->");
  out.push("");
  out.push("# Diagnostic codes");
  out.push("");
  out.push(
    "Every diagnostic the rho compiler emits carries a stable code. The registry below",
    "is the compiler's own table (`@play-rho/compiler/diagnostics`) — one row per",
    "allocated code, with the phase block it belongs to, the family it names, what the",
    "family covers, the rule behind the code, the repair, a representative message and",
    "a minimal reproducer whose compiled output this page renders verbatim. A raise",
    "site without a registry entry fails the census test, so this page, `rho --explain`",
    "and the compiler's codes cannot drift apart.",
  );
  out.push("");
  out.push(
    "Reach a code from everywhere: `rho --explain E0208` prints its row in the",
    "terminal, `rho check` names this page's anchor under every code it reports, and",
    "the language server attaches the same anchor to each diagnostic as the code's",
    "\"more information\" link.",
  );
  out.push("");
  out.push("## The blocks");
  out.push("");
  out.push(
    "Codes are grouped by phase into blocks, one code per family, allocated",
    "contiguously, never reused. The next new family takes the next unallocated",
    "number in its block; a new rule takes a new family code, and a message joins an",
    "existing code only when the fix is identical. The registry entry lands in the",
    "commit that adds the raise site.",
  );
  out.push("");
  out.push("| block | phase | covers |");
  out.push("|---|---|---|");
  for (const block of DIAGNOSTIC_BLOCKS) {
    const state = block.reserved === true
      ? "reserved — no codes allocated yet"
      : `allocated through the current set; the next family takes \`${block.next}\``;
    out.push(`| \`${block.prefix}xx\` | ${block.phase} | ${block.purpose} — ${state} |`);
  }
  out.push("");
  out.push("## The library trap entry's kinds");
  out.push("");
  out.push(
    "A trap is the language's one unrecoverable failure, and its kinds are the ABI's",
    "runtime vocabulary (`spec/abi.md`, the trap record's table), not diagnostic codes:",
    "they name what a RUNNING program hit, after the compile has already said yes. The",
    "std trap entry — `import \"std/trap\";` then `trap.raise(kind, a, b, c)` — is the",
    "sanctioned door a library raises one through: it takes a kind from the closed set",
    "below and up to three integer operand words, and the call site IS the trap site.",
    "A message is not part of the record: the rendered operands and the panic hook",
    "speak. The library kinds spend all three operand words on their own, so their",
    "site rides the record's message-pointer word and every host resolves it to",
    "file:line:col the way it resolves any other kind's.",
  );
  out.push("");
  out.push(
    "**What a library raises through this door:** a caller's program bug of the class an",
    "index form already is — a shape broadcasting cannot resolve, an arity the rank",
    "refuses, a buffer that changed under the library's only defense. No return value",
    "can answer such a failure honestly; the only correct behavior is to stop with a",
    "record naming the caller's line.",
  );
  out.push("");
  out.push(
    "**What it never raises for:** input a caller can validate. A parse failure, a",
    "missing file, a quantile outside its range — anything the caller could check ahead",
    "of the call answers a typed error (a `Result` whose payload names the numbers),",
    "because a typed error can be matched, retried and reported, while a trap ends the",
    "run. A library that traps on validatable input steals the caller's recovery.",
  );
  out.push("");
  out.push("| kind | `TrapKind` variant | the record's operand words | what raises it |");
  out.push("|---|---|---|---|");
  for (const kind of TRAP_LIBRARY_KINDS) {
    out.push(`| ${kind.number} — ${kind.name} | \`${kind.variant}\` | ${kind.operands} | ${kind.use} |`);
  }
  out.push("");
  out.push("## The codes");
  out.push("");
  for (const row of DIAGNOSTIC_CODES) {
    out.push(`<a id="${row.code}"></a>`);
    out.push("");
    out.push(`### ${row.code} — ${row.name}`);
    out.push("");
    out.push(`\`${row.code}\` · ${row.phase} · ${row.family}`);
    out.push("");
    out.push(row.summary);
    out.push("");
    out.push(`**Cause.** ${row.cause}`);
    out.push("");
    out.push(`**Fix.** ${row.fix}`);
    out.push("");
    out.push(`**Example message.**`);
    out.push("");
    out.push("```text");
    out.push(row.example);
    out.push("```");
    out.push("");
    if (row.exampleNotes !== undefined && row.exampleNotes.length > 0) {
      out.push("**Example notes.** — the secondary labels the code's diagnostics carry where the checker knows the root cause's second place (the CLI prints each under its `note:` line, the language server maps them to related information):");
      out.push("");
      for (const note of row.exampleNotes) {
        out.push("```text");
        out.push(`note: ${note}`);
        out.push("```");
        out.push("");
      }
    }
    if (row.repro === undefined) {
      if (row.phase === "language server") {
        out.push(
          `**Reproducer.** none — ${row.code} rides the language server's lint voice over the open buffer, not a compile; the server's own suites pin where it fires.`,
        );
      } else {
        out.push(
          `**Reproducer.** none — ${row.code} is a compiler-internal code; no rho program can raise it (the message names a compiler bug to report).`,
        );
      }
      out.push("");
      continue;
    }
    out.push("**Reproducer** — a minimal program that raises the code, followed by what the compiler reports:");
    out.push("");
    out.push("```rho");
    out.push(row.repro.source);
    out.push("```");
    out.push("");
    out.push("```text");
    const compiled = compileRepro(row.repro);
    const hits = compiled.diagnostics.filter((d) => d.code === row.code);
    if (hits.length === 0) {
      throw new Error(
        `registry reproducer for ${row.code} raised nothing (raised: ` +
          `${[...new Set(compiled.diagnostics.map((d) => d.code))].join(", ") || "no diagnostics"}) — ` +
          `the census (packages/compiler/test/diagnostics-codes.test.ts) pins every row's reproducer; fix the row`,
      );
    }
    for (const hit of hits) {
      out.push(formatReproDiagnostic(hit, compiled.modules, row.repro.source));
    }
    out.push("```");
    out.push("");
  }
  return out.join("\n");
}

/** Write the page into the repository. */
export function main() {
  const page = renderErrorsPage();
  const path = fileURLToPath(new URL(`../${ERRORS_PAGE}`, import.meta.url));
  writeFileSync(path, page);
  console.log(`wrote ${ERRORS_PAGE} (${page.length} bytes, ${DIAGNOSTIC_CODES.length} codes)`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main();
}
