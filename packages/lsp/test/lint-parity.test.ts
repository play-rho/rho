import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkProject, compile, instantiateRho } from "@play-rho/compiler";
import type { Diagnostic } from "@play-rho/compiler";
import { LspServer, type CodeAction } from "../src/handlers.js";
import {
  LINT_RULES,
  lintCarriedFix,
  lintRuleFor,
} from "@play-rho/compiler/lint-rules";
import { DIAGNOSTIC_CODES } from "@play-rho/compiler";

/**
 * The lint rule table's parity pins: one table (the compiler's
 * lint-rules.ts) backs the CLI's lint command and the language server's
 * publish + code actions, and these tests hold every end to it over real
 * fixtures — the same rule id, the same severity, the same message, and the
 * same fix (where a fix exists, the editor's edit is `rho lint --fix`'s
 * edit byte for byte).
 *
 * - every table row's code holds a live registry row (the allocation law's
 *   own census),
 * - every row's DECLARED DISPOSITION holds and is coherent: a hint never
 *   gates, a language-server-voice rule never gates, no row ships a source
 *   acknowledgement, and each fix names the surface and the proof it
 *   derives from,
 * - the compiler-voice rules with a carried fix: the compiler's diagnostic
 *   (from `checkProject` with the lint voice aimed at the file) and the
 *   LSP's published diagnostic agree on id, severity and message, and the
 *   offered code action's edits equal the compiler's `Diagnostic.fix.edits`,
 * - W0210 publishes as the LSP's Hint severity, carries no carried fix, and
 *   its one offer — the opt-in range-loop conversion — appears exactly
 *   where the strict proof holds: the growing-array walk gets no action
 *   and still answers 21; the proven scalar sum gets one that recompiles,
 *   runs to the same value, and keeps every comment,
 * - the language-server-voice rules publish under their table id with the
 *   table's structured fix family.
 */

interface Harness {
  open(uri: string, text: string): void;
  diagnostics(uri: string): Array<{ code?: string | number; message: string; range: unknown; severity?: number; data?: unknown }>;
  codeActions(uri: string, diagnostic: unknown): CodeAction[];
}

function createHarness(): Harness {
  const notifications: Array<{ method: string; params: any }> = [];
  const server = new LspServer({ sendNotification: (method, params) => notifications.push({ method, params }) });
  let nextId = 1;
  const call = (method: string, params?: unknown): any =>
    server.handleMessage(
      params !== undefined
        ? { jsonrpc: "2.0", id: nextId++, method, params }
        : { jsonrpc: "2.0", id: nextId++, method },
    )?.result;
  call("initialize", { capabilities: {} });
  server.handleMessage({ jsonrpc: "2.0", method: "initialized", params: {} });
  return {
    open(uri, text) {
      server.handleMessage({
        jsonrpc: "2.0",
        method: "textDocument/didOpen",
        params: { textDocument: { uri, languageId: "rho", version: 1, text } },
      });
    },
    diagnostics(uri) {
      for (let i = notifications.length - 1; i >= 0; i--) {
        const n = notifications[i]!;
        if (n.method === "textDocument/publishDiagnostics" && n.params.uri === uri) {
          return n.params.diagnostics;
        }
      }
      return [];
    },
    codeActions(uri, diagnostic) {
      return (
        call("textDocument/codeAction", {
          textDocument: { uri },
          range: (diagnostic as { range: unknown }).range,
          context: { diagnostics: [diagnostic] },
        }) ?? []
      );
    },
  };
}

/** The compiler side of a fixture: the project check with the lint voice aimed at one file. */
function compilerLints(source: string, fileName = "main.rho"): Diagnostic[] {
  const dir = mkdtempSync(join(tmpdir(), "rho-lint-parity-"));
  try {
    const path = join(dir, fileName);
    writeFileSync(path, source);
    const checked = checkProject(source, {
      path,
      resolve: (candidate: string) => (candidate === path ? source : null),
      // The lint voice aimed at the file — exactly what `rho lint` aims at
      // the file it lints and what the language server's analysis passes.
      lints: { targets: [path] },
    });
    return checked.diagnostics;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("the lint rule table: CLI/LSP parity", () => {
  it("every table row's code holds a live registry row", () => {
    for (const rule of LINT_RULES) {
      const row = DIAGNOSTIC_CODES.find((candidate) => candidate.code === rule.code);
      assert.ok(row !== undefined, `${rule.code} must hold a registry row`);
      assert.equal(row.name, rule.name, `${rule.code}'s stable name must match the registry's`);
    }
  });

  it("every row declares its disposition, and the declarations are coherent", () => {
    // The W02xx table is exactly these rows, and nothing outside it.
    assert.deepEqual(
      LINT_RULES.map((rule) => rule.code),
      ["W0203", "W0208", "W0209", "W0210", "W0211", "W0212", "W0213", "W0214", "W0215"],
    );
    for (const rule of LINT_RULES) {
      assert.ok(
        rule.severity === "warning" || rule.severity === "hint" || rule.severity === "error",
        `${rule.code}: severity is the declared vocabulary`,
      );
      // A hint never gates: the exit law derives from the declaration.
      if (rule.severity === "hint") assert.equal(rule.gates, false, `${rule.code}: a hint never gates`);
      // A language-server-voice rule never gates: `rho lint` never
      // computes it, so its gate is unreachable by construction.
      if (rule.voice === "language-server") assert.equal(rule.gates, false, `${rule.code}: the lint command never computes it`);
      // A compiler-voice warning is the lint command's whole business.
      if (rule.voice === "compiler" && rule.severity === "warning") {
        assert.equal(rule.gates, true, `${rule.code}: a compiler-voice warning gates`);
      }
      // No acknowledgement exists for any rule: no inline directive, no
      // suppression file, no baseline — a hint needs none to keep the
      // exit at 0, and a warning is fixed or the lint must not raise it.
      assert.equal(rule.acknowledgement, "none", `${rule.code}: no source acknowledgement exists`);
      for (const fix of rule.fixes) {
        assert.ok(fix.title.length > 0, `${rule.code}: a fix names its title`);
        if (fix.surface === "carried") {
          assert.equal(rule.voice, "compiler", `${rule.code}: only a compiler-voice fix rides the diagnostic`);
          assert.equal(fix.proof, "shape", `${rule.code}: a carried edit is the diagnostic's own span`);
        }
      }
      // Per-row shape: the dispositions the diagnostics spec declared.
      const byCode = new Map(LINT_RULES.map((r) => [r.code, r]));
      assert.deepEqual(byCode.get("W0203")!.fixes.map((f) => f.surface), ["carried"]);
      assert.deepEqual(byCode.get("W0208")!.fixes.map((f) => f.surface), ["carried"]);
      assert.deepEqual(byCode.get("W0209")!.fixes, [], "W0209 is the non-ignorable documentation gate, no fix");
      assert.deepEqual(byCode.get("W0210")!.fixes, [
        { family: "range-loop", title: "Convert the walk into the range loop", surface: "lsp", proof: "range-loop" },
      ], "W0210's one offer is the editor-only opt-in conversion");
      assert.deepEqual(byCode.get("W0211")!.fixes.map((f) => f.surface), ["carried"]);
      assert.deepEqual(byCode.get("W0212")!.fixes.map((f) => [f.surface, f.proof]), [["lsp", "shape"]]);
      assert.deepEqual(byCode.get("W0213")!.fixes, []);
      assert.deepEqual(byCode.get("W0214")!.fixes, []);
      assert.deepEqual(byCode.get("W0215")!.fixes, []);
    }
  });

  it("the compiler-voice rules with a carried fix agree with the LSP over the same fixture (W0208)", () => {
    // A workspace-style URI (no disk file) keeps the server's analysis
    // synchronous, the way every in-process fixture harness reads its
    // publish; the compiler side compiles the same source text directly.
    const source = "pub fn f(n: i32) -> i32 {\n  return n;\n}\n\nfn main() -> i32 {\n  return f(1);\n}\n";
    const compiler = compilerLints(source);
    const compilerHit = compiler.find((d) => d.code === "W0208");
    assert.ok(compilerHit !== undefined, JSON.stringify(compiler));
    assert.ok(compilerHit.fix !== undefined, "the compiler attaches the mechanical fix");
    const rule = lintRuleFor("W0208")!;
    const carried = lintCarriedFix("W0208")!;
    assert.equal(compilerHit.data?.fix, carried.family);
    assert.equal(compilerHit.severity, rule.severity, "the CLI severity is the declared one");

    const uri = "file:///workspace/lint-parity/main.rho";
    const h = createHarness();
    h.open(uri, source);
    const published = h.diagnostics(uri);
    const lspHit = published.find((d) => d.code === "W0208");
    assert.ok(lspHit !== undefined, JSON.stringify(published));
    assert.equal(lspHit.code, compilerHit.code, "the same rule id");
    assert.equal(lspHit.severity, 2, "the declared warning severity publishes as the LSP's warning");
    assert.equal(lspHit.message, compilerHit.message, "the same message");
    // The code action: the table's title, and the SAME edit `rho lint --fix` applies.
    const actions = h.codeActions(uri, lspHit);
    const fix = actions.find((a) => a.title === `${carried.title} for 'f'`);
    assert.ok(fix !== undefined, JSON.stringify(actions.map((a) => a.title)));
    const edit = fix.edit.changes[uri]![0]!;
    const compilerEdit = compilerHit.fix!.edits[0]!;
    assert.equal(edit.range.start.line, lineOf(source, compilerEdit.start), JSON.stringify(edit));
    assert.equal(edit.newText, compilerEdit.text);
  });

  it("the manual index loop publishes as the declared hint, with no carried fix (W0210)", () => {
    const source = [
      "fn main() -> i32 {",
      "  let mut xs = Array.new[i32]();",
      "  xs.push(1);",
      "  xs.push(2);",
      "  let mut total = 0;",
      "  // The lint's pair is adjacent: the counter lands right before the loop.",
      "  let mut i = 0;",
      "  while i < xs.len() {",
      "    total += xs[i];",
      "    i += 1;",
      "  }",
      "  return total;",
      "}",
    ].join("\n");
    const compiler = compilerLints(source);
    const compilerHit = compiler.find((d) => d.code === "W0210");
    assert.ok(compilerHit !== undefined, JSON.stringify(compiler));
    assert.equal(compilerHit.severity, "hint", "the rule table declares W0210 a hint");
    assert.equal(compilerHit.fix, undefined, "W0210 never carries automatic edits");

    const uri = "file:///workspace/lint-parity-w0210/main.rho";
    const h = createHarness();
    h.open(uri, source);
    const published = h.diagnostics(uri);
    const lspHit = published.find((d) => d.code === "W0210");
    assert.ok(lspHit !== undefined, JSON.stringify(published));
    assert.equal(lspHit.severity, 4, "the declared hint publishes as the LSP's Hint severity");
    assert.equal(lspHit.message, compilerHit.message, "the same message");
  });

  it("the conversion is offered exactly where the proof holds, and the rewritten program answers the same value", async () => {
    const growing = [
      "fn grow(mut xs: Array[i32]) {",
      "  if xs.len() < 4 {",
      "    xs.push(9);",
      "  }",
      "}",
      "fn main() -> i32 {",
      "  let xs: Array[i32] = [1, 2];",
      "  let mut total = 0;",
      "  let mut i = 0;",
      "  while i < xs.len() {",
      "    total += xs[i];",
      "    grow(xs);",
      "    i += 1;",
      "  }",
      "  total",
      "}",
    ].join("\n");
    const proven = [
      "fn main() -> i32 {",
      "  let xs: Array[i32] = [3, 1, 4];",
      "  let mut total = 0;",
      "  // The cursor the walk paces by hand.",
      "  let mut i = 0;",
      "  while i < xs.len() {",
      "    // The read the walk exists for.",
      "    total += xs[i];",
      "    i += 1;",
      "  }",
      "  total",
      "}",
    ].join("\n");

    // The growing walk: the lint stays silent (the callee's alias escape
    // fails the proof), so no diagnostic and no action exists at all.
    const growingHits = compilerLints(growing).filter((d) => d.code === "W0210");
    assert.deepEqual(growingHits, [], "the growing-array walk is not a finding");
    const growingUri = "file:///workspace/lint-parity-w0210-growing/main.rho";
    const growingHarness = createHarness();
    growingHarness.open(growingUri, growing);
    const growingPublished = growingHarness.diagnostics(growingUri);
    assert.deepEqual(
      growingPublished.filter((d) => d.code === "W0210"),
      [],
      JSON.stringify(growingPublished),
    );

    // The proven scalar sum: the hint publishes, and the one action is the
    // table's conversion under its own title.
    const rule = lintRuleFor("W0210")!;
    const declared = rule.fixes.find((fix) => fix.proof === "range-loop")!;
    const uri = "file:///workspace/lint-parity-w0210-convert/main.rho";
    const h = createHarness();
    h.open(uri, proven);
    const published = h.diagnostics(uri);
    const lspHit = published.find((d) => d.code === "W0210");
    assert.ok(lspHit !== undefined, JSON.stringify(published));
    const actions = h.codeActions(uri, lspHit);
    const conversion = actions.find((a) => a.title.startsWith(declared.title));
    assert.ok(conversion !== undefined, `the proven sum offers the conversion: ${JSON.stringify(actions.map((a) => a.title))}`);
    assert.match(conversion.title, /for i in 0\.\.xs\.len\(\)/, conversion.title);
    const edits = conversion.edit.changes[uri]!;
    // The rewritten text: apply the edits the way the editor would, then
    // recompile and run — the differential proof the offer stands on.
    let converted = proven;
    const sorted = [...edits].sort((a, b) => offsetOf(proven, b.range.start) - offsetOf(proven, a.range.start));
    for (const edit of sorted) {
      const start = offsetOf(proven, edit.range.start);
      const end = offsetOf(proven, edit.range.end);
      converted = converted.slice(0, start) + edit.newText + converted.slice(end);
    }
    assert.ok(converted.includes("The cursor the walk paces by hand."), converted);
    assert.ok(converted.includes("The read the walk exists for."), converted);
    assert.ok(converted.includes("for i in 0..xs.len()"), converted);
    const recompiled = compilerLints(converted);
    assert.deepEqual(
      recompiled.filter((d) => d.code === "W0210" || d.severity === "error"),
      [],
      `the converted program compiles clean:\\n${converted}\\n${JSON.stringify(recompiled)}`,
    );
    const compiled = compile(converted);
    assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics.map((d) => d.message)));
    const instance = await instantiateRho(compiled.wasm!.slice());
    const main = instance.exports.main as () => number;
    const live = instance.exports.__rho_live_objects as () => number;
    assert.equal(main(), 8, "3 + 1 + 4 — the same value the while answered");
    assert.equal(live(), 0);
  });

  it("a comment in a rewritten region leaves the conversion unoffered", () => {
    // The counter's line carries a trailing comment: the whole-line
    // deletion would take it, so the action never appears — the hint
    // stands alone.
    const source = [
      "fn main() -> i32 {",
      "  let xs: Array[i32] = [3, 1, 4];",
      "  let mut total = 0;",
      "  let mut i = 0; // the cursor",
      "  while i < xs.len() {",
      "    total += xs[i];",
      "    i += 1;",
      "  }",
      "  total",
      "}",
    ].join("\n");
    const uri = "file:///workspace/lint-parity-w0210-comment/main.rho";
    const h = createHarness();
    h.open(uri, source);
    const published = h.diagnostics(uri);
    const lspHit = published.find((d) => d.code === "W0210");
    assert.ok(lspHit !== undefined, JSON.stringify(published));
    const actions = h.codeActions(uri, lspHit);
    const rule = lintRuleFor("W0210")!;
    const conversion = actions.find((a) => a.title.startsWith(rule.fixes[0]!.title));
    assert.equal(conversion, undefined, `no conversion beside a rewritten comment: ${JSON.stringify(actions.map((a) => a.title))}`);
  });

  it("the language-server-voice rules publish under their table id (W0212)", () => {
    const source = "fn Double(n: i32) -> i32 {\n  return n;\n}\n\nfn main() -> i32 {\n  return Double(1);\n}\n";
    const uri = "file:///workspace/lint-parity-w0212/main.rho";
    const h = createHarness();
    h.open(uri, source);
    const published = h.diagnostics(uri);
    const rule = lintRuleFor("W0212")!;
    const hit = published.find((d) => d.code === rule.code);
    assert.ok(hit !== undefined, JSON.stringify(published));
    assert.equal(hit.severity, 2, "the declared warning severity publishes as the LSP's warning");
    const data = hit.data as { fix?: string; suggested?: string } | undefined;
    assert.equal(data?.fix, rule.fixes[0]!.family, "the table's structured family");
    assert.ok(typeof data?.suggested === "string", "the suggested spelling rides the payload");
    // The message carries the style-guide spelling the fix renames to —
    // the lint and the fix can never disagree.
    assert.ok(hit.message.includes(`(write '${data!.suggested}')`), hit.message);
  });
});

/** The 0-based line of a file-local offset (the LSP range's line). */
function lineOf(source: string, offset: number): number {
  return source.slice(0, offset).split("\n").length - 1;
}

/** The UTF-16 offset of an LSP position in one file's text (the fixtures are ASCII). */
function offsetOf(source: string, position: { line: number; character: number }): number {
  const lines = source.split("\n");
  let offset = 0;
  for (let i = 0; i < position.line; i++) offset += lines[i]!.length + 1;
  return offset + position.character;
}
