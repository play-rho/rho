/**
 * The retention-shape pin: documents added to one open project grow the
 * session's retention by the per-document marginal, not by another
 * whole-closure copy.
 *
 * The lsp-retention design note's measurement basis: the first open
 * document of a project pays the session-fixed mass (the manifest scopes,
 * the served sources' text, the parsed-module supply's pristine parses)
 * plus its own analysis graph; every document after it must pay only its
 * own graph — the layers below the graph are the session's shared mass.
 * The failure shapes this pin holds the line against: a broken std route
 * (nothing resolves — caught by the resolved-closure gate), and a lost
 * below-graph share (each added document re-holds the closure's text or
 * re-parses the closure into its own graph — caught by the shape bounds).
 *
 * The assertions are heap SHAPE, never a wall clock: the bounds have the
 * whole interning margin (the closure's ~1 MB of text) between the
 * predicted value and the line, and the whole pin skips with a named line
 * when the calibration kernel says the machine's clock is misbiased (the
 * wall-pin law — a loaded machine's gc'd heaps page-account differently,
 * and a shape pin must not manufacture a red from that).
 *
 * The measurement runs in a child process spawned with --expose-gc: the
 * suite's own process never forces collections, and the child's heap is
 * measured against nothing but itself.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { calibrationReading } from "@play-rho/compiler/calibration";
import { declareStdDependency } from "./std-fixture.js";

/** Open documents per measured session: past the first, every one is a marginal. */
const K_DOCS = 4;

interface ChildResult {
  heaps: number[];
  base: number;
  module_count: number;
  functions_size: number;
  type_of_size: number;
  published_diagnostics: number;
}

/** The child's script: build the project, open the documents one at a time,
 * gc after each settle, and print the heaps as one RESULT line. */
function childScript(serverUrl: string, projectDir: string, docUris: string[], docTexts: string[]): string {
  return `
import { LspServer } from ${JSON.stringify(serverUrl)};
const projectDir = ${JSON.stringify(projectDir)};
const uris = ${JSON.stringify(docUris)};
const texts = ${JSON.stringify(docTexts)};
const gc = globalThis.gc;
if (typeof gc !== "function") {
  console.error("child needs --expose-gc");
  process.exit(1);
}
const settle = async () => {
  gc(); gc();
  await new Promise((r) => setTimeout(r, 20));
  gc();
};
const heap = () => process.memoryUsage().heapUsed;
let published = 0;
const s = new LspServer({
  sendNotification: (method, params) => {
    if (method === "textDocument/publishDiagnostics") published += params.diagnostics.length;
  },
  workerAnalysis: false,
  onProjectFileRead: () => {},
});
s.handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: { processId: null, rootUri: null, capabilities: {} } });
await settle();
const base = heap();
const heaps = [];
for (let i = 0; i < uris.length; i++) {
  s.handleMessage({
    jsonrpc: "2.0",
    method: "textDocument/didOpen",
    params: { textDocument: { uri: uris[i], languageId: "rho", version: 1, text: texts[i] } },
  });
  await s.whenSettled(uris[i]);
  await settle();
  heaps.push(heap());
}
let moduleCount = 0;
let functionsSize = 0;
let typeOfSize = 0;
for (const uri of uris) {
  const state = s.getDocument(uri);
  if (state === undefined) { console.error("no stored state"); process.exit(1); }
  moduleCount += state.project?.modules?.length ?? 0;
  functionsSize += state.project?.functions?.size ?? 0;
  typeOfSize += state.analysis?.typeOf?.size ?? 0;
}
process.stdout.write("RESULT:" + JSON.stringify({
  heaps, base, module_count: moduleCount, functions_size: functionsSize,
  type_of_size: typeOfSize, published_diagnostics: published,
}));
process.exit(0);
`;
}

function docText(i: number): string {
  return [
    'import "std/json";',
    'import "std/text";',
    'import "std/math";',
    'import "util";',
    "",
    `fn main${i}() -> i32 {`,
    `  let n = math.abs(-${i + 3});`,
    '  let s = text.trim("  x  ");',
    "  let j = json.parse(string.intoBytes(s)).unwrapOr(json.obj([]));",
    "  util.twice(n) + s.len() + j.memberCount()",
    "}",
    "",
  ].join("\n");
}

describe("retention shape: documents grow a project's session by the per-document marginal", () => {
  it("the first document pays the closure; every document after pays its own graph only", async () => {
    const calibration = calibrationReading();
    if (calibration.verdict === "loaded") {
      const message =
        `machine uniformly slow (calibration kernel ${calibration.observedMs.toFixed(1)}ms vs its ` +
        `${calibration.referenceMs.toFixed(1)}ms quiet reference — ${calibration.ratio.toFixed(1)}x): the ` +
        `retention-shape pin skips rather than assert heap shape on a misbiased clock (a loaded machine's ` +
        `gc'd heaps page-account differently; RHO_WALLPINS=1 does not force this guard)`;
      console.log(`SKIP: ${message}`);
      return;
    }

    const projectDir = mkdtempSync(join(tmpdir(), "rho-lsp-retention-"));
    try {
      declareStdDependency(projectDir);
      writeFileSync(
        join(projectDir, "util.rho"),
        ["pub fn twice(x: i32) -> i32 {", "  x * 2", "}", ""].join("\n"),
      );
      const uris: string[] = [];
      const texts: string[] = [];
      for (let i = 0; i < K_DOCS; i++) {
        const text = docText(i);
        writeFileSync(join(projectDir, `main${i}.rho`), text);
        uris.push(pathToFileURL(join(projectDir, `main${i}.rho`)).href);
        texts.push(text);
      }

      const serverUrl = pathToFileURL(fileURLToPath(new URL("../src/handlers.js", import.meta.url))).href;
      const scriptPath = join(projectDir, "measure.mjs");
      writeFileSync(scriptPath, childScript(serverUrl, projectDir, uris, texts));

      const stdout = await new Promise<string>((resolve, reject) => {
        const child = spawn(process.execPath, ["--expose-gc", scriptPath], {
          stdio: ["ignore", "pipe", "pipe"],
        });
        let out = "";
        let err = "";
        child.stdout.on("data", (chunk: Buffer) => {
          out += chunk.toString();
        });
        child.stderr.on("data", (chunk: Buffer) => {
          err += chunk.toString();
        });
        child.on("error", reject);
        child.on("close", (code) => {
          const at = out.indexOf("RESULT:");
          if (code !== 0 || at === -1) {
            reject(new Error(`measurement child failed (exit ${code}): ${err || out}`));
          } else {
            resolve(out.slice(at + "RESULT:".length).trim());
          }
        });
      });
      const result = JSON.parse(stdout) as ChildResult;

      // The resolved-closure gate: the std route carried the 30+-module
      // closure, its name-keyed tables filled, and the fixture published
      // nothing (the note's broken fixture failed exactly here, silently).
      assert.ok(
        result.published_diagnostics === 0,
        `the fixture must publish clean; got ${result.published_diagnostics} diagnostics — the std route or the fixture body broke`,
      );
      assert.ok(
        result.module_count >= K_DOCS * 20,
        `the closure did not resolve (${result.module_count} project modules over ${K_DOCS} documents, needs >= ${K_DOCS * 20})`,
      );
      assert.ok(result.functions_size > 0 && result.type_of_size > 0, "the resolved closure's tables are empty");

      // The shape: the first document pays the session-fixed mass plus its
      // graph; every later document pays only its own graph — the served
      // text (~1 MB) and the parses stay the session's, never a per-document
      // copy. Both bounds keep the whole interning margin between the
      // predicted values and the line, and both hold with the margin GROWING
      // once the query-surface prune shrinks the per-document graph.
      const first = (result.heaps[0] ?? 0) - result.base;
      const marginals: number[] = [];
      for (let i = 1; i < result.heaps.length; i++) {
        marginals.push((result.heaps[i] ?? 0) - (result.heaps[i - 1] ?? 0));
      }
      const worst = Math.max(...marginals);
      assert.ok(first > 0, `the first document retained nothing (${first} bytes)`);
      assert.ok(
        worst > 0,
        `a later document retained nothing (${worst} bytes) — that is not sharing, that is a lost graph`,
      );
      const interningMargin = 512 * 1024;
      assert.ok(
        worst <= first - interningMargin,
        `a later document cost ${worst} bytes against the first document's ${first} — the gap must clear the ` +
          `${interningMargin} interning margin (the closure's text re-held per document), measured gap ${first - worst}`,
      );
      assert.ok(
        worst <= Math.floor(first * 0.97),
        `a later document cost ${(worst / first).toFixed(3)}x the first document's mass — the ratio bound is 0.97 ` +
          "(a whole-closure re-copy per document measures at or above 1.0x)",
      );
    } finally {
      rmSync(projectDir, { recursive: true, force: true });
    }
  });
});
