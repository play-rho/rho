/**
 * The query-surface prune's pins: the stored state of an open document is
 * cut (`pruneStateForQueries` — imported bodies and foreign-keyed table
 * entries leave the graph), and every served answer must be identical to
 * what the unpruned graph serves.
 *
 * The mechanism under test: `runAnalysis` prunes at the end, so the server's
 * document store holds the pruned state; the BEFORE side of each claim is
 * the same request set answered over the UNPRUNED assembly of the same text
 * (the documented `analysis` reuse contract: the caller's own `checkProject`
 * result handed to `createAnalysisDoc`), swapped into the same server's
 * store — one real request path, two graphs, no handler logic duplicated.
 *
 * The cross-document staleness pin rides the same server: an edit to one
 * document leaves every other document's answers byte-identical (and its
 * stored state untouched), and an edit to a shared import re-answers the
 * importers from the fresh graph, never from a stale one.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve as resolvePath } from "node:path";
import { pathToFileURL } from "node:url";
import { checkProject, tokenize, check, parse, scanComments } from "@play-rho/compiler";
import { declareStdDependency } from "./std-fixture.js";
import { LspServer, type LspPosition } from "../src/handlers.js";
import { projectScopesFor } from "../src/manifest.js";
import { createAnalysisDoc } from "../src/analysis/index.js";
import { slimCheckResultForQueries } from "../src/analysisJob.js";

/** The compiler entry points the document assembly runs with — the same
 * table `runAnalysis` holds, so both sides of every claim drive identical
 * machinery. */
const COMPILER = { tokenize, check, parse, scanComments };

/** The text-identity filter the publish path applies to a state's own
 * diagnostics: only spans inside the root text publish from the state. */
const ownText = (text: string, d: { start: number; end: number }): boolean =>
  d.start < text.length && d.end <= text.length;

/**
 * The disk resolver over the resolver law the repo's tool harness spells
 * (tools/import-resolver.mjs): an entry probe (`mod.rho`, exact) answers the
 * whole directory module — entry first, sibling units sorted, sub-modules'
 * trees, `*.test.rho` excluded — and any other candidate reads as a file
 * module. Rooted candidates (the dependency roots the loader hands over)
 * read as written; as-written spellings resolve against the importing file.
 */
function diskResolver(): (path: string, importingFile: string) => unknown {
  const readFileOrNull = (candidate: string): string | null => {
    try {
      return readFileSync(candidate, "utf8");
    } catch {
      return null;
    }
  };
  return (candidate, importingFile) => {
    const target =
      candidate.startsWith("/") || candidate.startsWith("./")
        ? resolvePath(candidate)
        : resolvePath(dirname(importingFile), candidate);
    const slashed = target.split("\\").join("/");
    if (basename(target) !== "mod.rho") {
      const source = readFileOrNull(target);
      return source === null ? null : { source, display: slashed };
    }
    const entry = readFileOrNull(target);
    if (entry === null) return null;
    const files = [{ path: slashed, source: entry }];
    const walk = (dir: string): void => {
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const item of entries) {
        const child = join(dir, item.name);
        if (item.isFile() && item.name.endsWith(".rho") && !item.name.endsWith(".test.rho")) {
          if (item.name === "mod.rho" && child === target) continue;
          const source = readFileOrNull(child);
          if (source !== null) files.push({ path: child.split("\\").join("/"), source });
        } else if (item.isDirectory() && existsSync(join(child, "mod.rho"))) {
          walk(child);
        }
      }
    };
    walk(dirname(target));
    return { entry: slashed, files };
  };
}

/** The std-dependent project the pins run over: util.rho plus a root whose
 * body exercises qualified std calls, builtin methods and a local module
 * call — every resolution family the prune could touch. */
function pruneProject(): { dir: string; utilUri: string; mainUri: string; util: string; main: string } {
  const dir = mkdtempSync(join(tmpdir(), "rho-lsp-prune-"));
  declareStdDependency(dir);
  const util = ["pub fn twice(x: i32) -> i32 {", "  x * 2", "}", ""].join("\n");
  const main = [
    'import "std/json";',
    'import "std/text";',
    'import "std/math";',
    'import "util";',
    "",
    "fn main() -> i32 {",
    "  let n = math.abs(-3);",
    '  let s = text.trim("  x  ");',
    "  let j = json.parse(string.intoBytes(s)).unwrapOr(json.obj([]));",
    "  util.twice(n) + s.len() + j.memberCount()",
    "}",
    "",
  ].join("\n");
  writeFileSync(join(dir, "util.rho"), util);
  writeFileSync(join(dir, "main.rho"), main);
  return {
    dir,
    utilUri: pathToFileURL(join(dir, "util.rho")).href,
    mainUri: pathToFileURL(join(dir, "main.rho")).href,
    util,
    main,
  };
}

/** The 0-based position of `needle`'s first occurrence, advanced `extra`. */
function positionOf(source: string, needle: string, extra = 0): LspPosition {
  const offset = source.indexOf(needle);
  assert.ok(offset >= 0, `fixture must contain '${needle}'`);
  const lines = source.slice(0, offset).split("\n");
  return { line: lines.length - 1, character: lines[lines.length - 1]!.length + extra };
}

/**
 * The unpruned assembly of `text`: the exact shape a pre-prune server held —
 * the caller's own project check handed to `createAnalysisDoc` (the
 * documented reuse contract), the project tables cut from the same check.
 * A separate `checkProject` run from the server's own, so the two sides are
 * independent graphs and an answer difference can only be the prune.
 */
function unprunedStateOf(
  uri: string,
  text: string,
  path: string,
): Record<string, unknown> {
  const projectCheck = checkProject(text, {
    path,
    resolve: diskResolver() as never,
    scopes: projectScopesFor(path),
    lints: { targets: [path] },
  });
  const slim = slimCheckResultForQueries(projectCheck.check);
  const doc = createAnalysisDoc(COMPILER, text, {
    path,
    resolve: diskResolver() as never,
    scopes: projectScopesFor(path),
    lints: { targets: [path] },
    analysis: slim,
  });
  return {
    uri,
    version: 1,
    text: doc.text,
    tokens: doc.tokens,
    comments: doc.comments,
    module: doc.module,
    analysis: doc.analysis,
    diagnostics: doc.diagnostics,
    project: {
      modules: projectCheck.modules,
      functions: slim.functions,
      overloads: slim.overloads,
      consts: slim.consts,
      ctx: slim.ctx,
    },
  };
}

/** One server driven through the pin's request set. Publishes are recorded;
 * `answers(uri)` runs every served query over the stored state. */
function serverHarness(notifications: Array<{ method: string; params: any }>) {
  const server = new LspServer({
    sendNotification: (method, params) => notifications.push({ method, params }),
  });
  let nextId = 1;
  const request = (method: string, params?: unknown): any => {
    const resp = server.handleMessage({
      jsonrpc: "2.0",
      id: nextId++,
      method,
      ...(params !== undefined ? { params } : {}),
    });
    assert.ok(resp !== undefined, `expected a response for ${method}`);
    if (resp.error !== undefined) throw new Error(`${method} failed: ${resp.error.message}`);
    return resp.result;
  };
  const answers = (uri: string, text: string): Record<string, unknown> => {
    const at = (needle: string, extra = 0): LspPosition => positionOf(text, needle, extra);
    const td = { textDocument: { uri } };
    const probes: Array<[string, LspPosition]> = [
      ["hover math.abs", at("math.abs", 5)],
      ["hover text.trim", at("text.trim", 5)],
      ["hover json.parse", at("json.parse", 5)],
      ["hover intoBytes", at("string.intoBytes", 7)],
      ["hover json.obj", at("json.obj", 4)],
      ["hover unwrapOr", at(".unwrapOr(", 10)],
      ["hover s.len", at("s.len()", 2)],
      ["hover memberCount", at("j.memberCount()", 2)],
      ["hover util.twice", at("util.twice", 5)],
      ["hover local n", at("util.twice(n)", 11)],
      ["hover main fn", at("fn main", 3)],
      ["sigHelp parse call", at("json.parse(", 10)],
      ["sigHelp trim call", at("text.trim(", 10)],
      ["sigHelp twice call", at("util.twice(", 11)],
      ["sigHelp unwrapOr call", at(".unwrapOr(", 10)],
      ["completion after j.", at("j.memberCount()", 1)],
      ["completion after text.", at("text.trim", 4)],
      ["completion after json.", at("json.parse", 4)],
      ["completion on local", at("util.twice(n)", 11)],
      ["definition twice", at("util.twice", 5)],
      ["definition trim", at("text.trim", 5)],
      ["definition parse", at("json.parse", 5)],
      ["definition memberCount", at("j.memberCount()", 2)],
      ["definition local n", at("util.twice(n)", 11)],
      ["definition import line", at('import "util"', 7)],
      ["references twice", at("util.twice", 5)],
      ["references trim", at("text.trim", 5)],
      ["highlight local n", at("util.twice(n)", 11)],
      ["highlight main fn", at("fn main", 3)],
    ];
    const out: Record<string, unknown> = {};
    for (const [label, position] of probes) {
      out[`hover ${label}`] = request("textDocument/hover", { ...td, position });
      out[`sigHelp ${label}`] = request("textDocument/signatureHelp", { ...td, position });
      out[`definition ${label}`] = request("textDocument/definition", { ...td, position });
      out[`references ${label}`] = request("textDocument/references", {
        ...td,
        position,
        context: { includeDeclaration: true },
      });
      out[`highlight ${label}`] = request("textDocument/documentHighlight", { ...td, position });
      out[`callItem ${label}`] = request("textDocument/prepareCallHierarchy", { ...td, position });
    }
    out["completion after j."] = request("textDocument/completion", {
      ...td,
      position: at("j.memberCount()", 1),
    });
    out["completion after text."] = request("textDocument/completion", {
      ...td,
      position: at("text.trim", 4),
    });
    out["completion after json."] = request("textDocument/completion", {
      ...td,
      position: at("json.parse", 4),
    });
    out["completion on local"] = request("textDocument/completion", {
      ...td,
      position: at("util.twice(n)", 11),
    });
    out["symbols"] = request("textDocument/documentSymbol", td);
    const callItem = out["callItem hover util.twice"] as Array<Record<string, unknown>> | null;
    if (Array.isArray(callItem) && callItem.length > 0) {
      out["incoming twice"] = request("callHierarchy/incomingCalls", { item: callItem[0] });
      out["outgoing twice"] = request("callHierarchy/outgoingCalls", { item: callItem[0] });
    }
    const mainItem = out["callItem hover main fn"] as Array<Record<string, unknown>> | null;
    if (Array.isArray(mainItem) && mainItem.length > 0) {
      out["incoming main"] = request("callHierarchy/incomingCalls", { item: mainItem[0] });
      out["outgoing main"] = request("callHierarchy/outgoingCalls", { item: mainItem[0] });
    }
    return out;
  };
  return { server, request, answers };
}

describe("the query-surface prune keeps every served answer identical", () => {
  it("hover, signature help, definition, references, highlight, completion, symbols and call hierarchy answer the same over the pruned store as over the unpruned graph", () => {
    const p = pruneProject();
    const notifications: Array<{ method: string; params: any }> = [];
    try {
      const h = serverHarness(notifications);
      h.server.handleMessage({
        jsonrpc: "2.0",
        id: 0,
        method: "initialize",
        params: { processId: null, rootUri: null, capabilities: {} },
      });
      h.server.handleMessage({
        jsonrpc: "2.0",
        method: "textDocument/didOpen",
        params: { textDocument: { uri: p.mainUri, languageId: "rho", version: 1, text: p.main } },
      });

      // The store holds the pruned state (the job pruned at the end): the
      // foreign mass is really gone — imported bodies are empty blocks and
      // the node-keyed tables carry no foreign keys — or the pin below would
      // pass vacuously against an unpruned store.
      const store = (
        h.server as unknown as { documents: Map<string, Record<string, unknown>> }
      ).documents;
      const pruned = store.get(p.mainUri);
      assert.ok(pruned !== undefined, "the document must be stored");
      const rootLen = p.main.length;
      const prunedAnalysis = pruned.analysis as Record<string, unknown>;
      const typeOf = prunedAnalysis.typeOf as Map<unknown, unknown>;
      assert.ok(typeOf.size > 0, "the pruned state keeps the root's typeOf entries");
      for (const [key] of typeOf) {
        const span = (key as { span?: { start: number } }).span;
        assert.ok(
          span === undefined || span.start < rootLen,
          `every kept typeOf key must sit inside the root text (foreign key at ${span?.start})`,
        );
      }
      let foreignBodies = 0;
      const module = pruned.module as { items: Array<Record<string, unknown>> };
      for (const item of module.items) {
        if (item.kind === "FnDecl" && (item.span as { start: number }).start >= rootLen) {
          foreignBodies++;
          assert.equal(
            (item.body as { stmts: unknown[] }).stmts.length,
            0,
            "an imported fn's body is cut to the empty block",
          );
        }
      }
      assert.ok(foreignBodies > 0, "the fixture's import closure must carry foreign fns");

      // The AFTER side: every request answered over the pruned store.
      const after = h.answers(p.mainUri, p.main);

      // The BEFORE side: the unpruned assembly of the same text, swapped
      // into the same store — the exact shape the pre-prune server held.
      const unpruned = unprunedStateOf(p.mainUri, p.main, join(p.dir, "main.rho"));
      store.set(p.mainUri, unpruned);
      const before = h.answers(p.mainUri, p.main);

      const keys = Object.keys(before);
      assert.ok(keys.length >= 120, `the corpus must be wide, got ${keys.length} answers`);
      for (const key of keys) {
        assert.deepEqual(
          after[key],
          before[key],
          `${key} changed across the prune`,
        );
      }

      // Diagnostics: the pruned state keeps the served diagnostics byte-equal
      // to the unpruned graph's own-text findings.
      const prunedDiags = (pruned.diagnostics as Array<{ start: number; end: number }>).filter((d) =>
        ownText(p.main, d),
      );
      const unprunedDiags = (unpruned.diagnostics as Array<{ start: number; end: number }>).filter((d) =>
        ownText(p.main, d),
      );
      assert.deepEqual(prunedDiags, unprunedDiags, "the served diagnostics changed across the prune");
      const publishes = notifications.filter((n) => n.method === "textDocument/publishDiagnostics");
      assert.equal(publishes.length, 1, "one publish");
      assert.equal(
        (publishes[0]!.params as { diagnostics: unknown[] }).diagnostics.length,
        0,
        "the fixture publishes clean",
      );
    } finally {
      rmSync(p.dir, { recursive: true, force: true });
    }
  });
});

describe("no cross-document staleness at the pruned store", () => {
  it("an edit to one document leaves the other documents' answers byte-identical and their states untouched", () => {
    const p = pruneProject();
    const notifications: Array<{ method: string; params: any }> = [];
    try {
      const h = serverHarness(notifications);
      h.server.handleMessage({
        jsonrpc: "2.0",
        id: 0,
        method: "initialize",
        params: { processId: null, rootUri: null, capabilities: {} },
      });
      // Two roots of one project, plus the shared util.rho itself, open.
      const main2 = p.main.replace("fn main()", "fn another()").replace("util.twice(n) + s.len() + j.memberCount()", "util.twice(n) + s.len() + j.memberCount() + 0");
      writeFileSync(join(p.dir, "second.rho"), main2);
      const secondUri = pathToFileURL(join(p.dir, "second.rho")).href;
      h.server.handleMessage({
        jsonrpc: "2.0",
        method: "textDocument/didOpen",
        params: { textDocument: { uri: p.mainUri, languageId: "rho", version: 1, text: p.main } },
      });
      h.server.handleMessage({
        jsonrpc: "2.0",
        method: "textDocument/didOpen",
        params: { textDocument: { uri: secondUri, languageId: "rho", version: 1, text: main2 } },
      });
      h.server.handleMessage({
        jsonrpc: "2.0",
        method: "textDocument/didOpen",
        params: { textDocument: { uri: p.utilUri, languageId: "rho", version: 1, text: p.util } },
      });

      const before = h.answers(p.mainUri, p.main);
      const store = (
        h.server as unknown as { documents: Map<string, Record<string, unknown>> }
      ).documents;
      const mainStateBefore = store.get(p.mainUri);

      // The edit lands in `second.rho` — a document main.rho does not import.
      const edited = main2.replace("+ 0", "+ 1");
      h.server.handleMessage({
        jsonrpc: "2.0",
        method: "textDocument/didChange",
        params: {
          textDocument: { uri: secondUri, version: 2 },
          contentChanges: [{ text: edited }],
        },
      });

      const after = h.answers(p.mainUri, p.main);
      for (const key of Object.keys(before)) {
        assert.deepEqual(after[key], before[key], `${key} changed on an unrelated document's edit`);
      }
      assert.ok(
        store.get(p.mainUri) === mainStateBefore,
        "an unrelated document's edit must not re-analyze main.rho (its stored state object is untouched)",
      );

      // The other direction: the edit lands in the SHARED import — the
      // importers must re-answer from the fresh graph, never a stale one.
      const utilEdited = p.util.replace("x * 2", "x * 3");
      h.server.handleMessage({
        jsonrpc: "2.0",
        method: "textDocument/didChange",
        params: {
          textDocument: { uri: p.utilUri, version: 2 },
          contentChanges: [{ text: utilEdited }],
        },
      });
      const hoverAfterImportEdit = h.server.handleMessage({
        jsonrpc: "2.0",
        id: 999,
        method: "textDocument/hover",
        params: {
          textDocument: { uri: p.mainUri },
          position: positionOf(p.main, "util.twice", 5),
        },
      });
      assert.ok(hoverAfterImportEdit !== undefined);
      const result = (hoverAfterImportEdit as { result: { contents: { value: string } } | null }).result;
      assert.ok(result !== null, "hover on the imported fn answers after the import moved");
      assert.match(
        result.contents.value,
        /x: i32\) -> i32/,
        `the fresh signature answers: ${result.contents.value}`,
      );
      assert.ok(
        store.get(p.mainUri) !== mainStateBefore,
        "a shared import's edit re-analyzes its importer (a fresh state object lands)",
      );
    } finally {
      rmSync(p.dir, { recursive: true, force: true });
    }
  });
});
