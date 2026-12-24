import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve as resolvePath } from "node:path";
import { pathToFileURL } from "node:url";
import {
  LspServer,
  type LspLocation,
  type LspPosition,
  type PublishDiagnosticsParams,
} from "../src/handlers.js";

/**
 * The disk-read and analysis caches behind diagnostics, references and
 * rename, each driven through the real handlers against real temp files:
 * the mtime-keyed project file cache under the import resolver, the
 * per-document analysis memo (the same text over the same disk answers from
 * the memo; a touched import never does), and the per-candidate importer
 * check memo behind references. Read counting rides the server's
 * `onProjectFileRead` hook, which fires only on real disk reads.
 */

interface Harness {
  server: LspServer;
  notifications: Array<{ method: string; params: unknown }>;
  reads: Map<string, number>;
  request: (method: string, params?: unknown) => any;
  notify: (method: string, params?: unknown) => void;
  open: (uri: string, text: string) => void;
  change: (uri: string, version: number, text: string) => void;
  save: (uri: string, text: string) => void;
  lastDiagnostics: (uri: string) => PublishDiagnosticsParams | undefined;
  publishCount: (uri: string) => number;
  readCount: (absolutePath: string) => number;
}

function createHarness(): Harness {
  const notifications: Array<{ method: string; params: unknown }> = [];
  const reads = new Map<string, number>();
  let nextId = 1;
  const server = new LspServer({
    sendNotification: (method, params) => notifications.push({ method, params }),
    onProjectFileRead: (path) => reads.set(resolvePath(path), (reads.get(resolvePath(path)) ?? 0) + 1),
  });
  return {
    server,
    notifications,
    reads,
    request(method: string, params?: unknown): any {
      const resp = server.handleMessage({
        jsonrpc: "2.0",
        id: nextId++,
        method,
        ...(params !== undefined ? { params } : {}),
      });
      assert.ok(resp !== undefined, `expected a response for ${method}`);
      if (resp.error !== undefined) {
        throw new Error(`${method} failed: ${resp.error.message}`);
      }
      return resp.result;
    },
    notify(method: string, params?: unknown): void {
      server.handleMessage({
        jsonrpc: "2.0",
        method,
        ...(params !== undefined ? { params } : {}),
      });
    },
    open(uri: string, text: string): void {
      this.notify("textDocument/didOpen", {
        textDocument: { uri, languageId: "rho", version: 1, text },
      });
    },
    change(uri: string, version: number, text: string): void {
      this.notify("textDocument/didChange", {
        textDocument: { uri, version },
        contentChanges: [{ text }],
      });
    },
    save(uri: string, text: string): void {
      this.notify("textDocument/didSave", { textDocument: { uri }, text });
    },
    lastDiagnostics(uri: string): PublishDiagnosticsParams | undefined {
      for (let i = notifications.length - 1; i >= 0; i--) {
        const n = notifications[i]!;
        if (n.method === "textDocument/publishDiagnostics") {
          const p = n.params as PublishDiagnosticsParams;
          if (p.uri === uri) return p;
        }
      }
      return undefined;
    },
    publishCount(uri: string): number {
      return notifications.filter(
        (n) =>
          n.method === "textDocument/publishDiagnostics" &&
          (n.params as PublishDiagnosticsParams).uri === uri,
      ).length;
    },
    readCount(absolutePath: string): number {
      return reads.get(resolvePath(absolutePath)) ?? 0;
    },
  };
}

/** The 0-based position of `needle`'s first occurrence. */
function positionOf(source: string, needle: string): LspPosition {
  const offset = source.indexOf(needle);
  assert.ok(offset >= 0, `fixture must contain '${needle}'`);
  const lines = source.slice(0, offset).split("\n");
  return { line: lines.length - 1, character: lines[lines.length - 1]!.length };
}

interface Project {
  dir: string;
  libPath: string;
  mainPath: string;
  libUri: string;
  mainUri: string;
  lib: string;
  main: string;
}

/** A two-file project: main.rho imports lib.rho. */
function project(): Project {
  const dir = mkdtempSync(join(tmpdir(), "rho-lsp-cache-"));
  const lib = ["pub fn helper(x: i32) -> i32 {", "  x + 1", "}", ""].join("\n");
  const main = [
    'import "lib";',
    "",
    "fn main() -> i32 {",
    "  lib.helper(1) + lib.helper(2)",
    "}",
    "",
  ].join("\n");
  const libPath = join(dir, "lib.rho");
  const mainPath = join(dir, "main.rho");
  writeFileSync(libPath, lib);
  writeFileSync(mainPath, main);
  return {
    dir,
    libPath,
    mainPath,
    libUri: pathToFileURL(libPath).href,
    mainUri: pathToFileURL(mainPath).href,
    lib,
    main,
  };
}

/** A real mtime bump past any cached value, immune to timer coalescing. */
function bumpMtime(path: string): void {
  const later = new Date(Date.now() + 100);
  utimesSync(path, later, later);
}

describe("the project file read cache", () => {
  it("a fresh keystroke over unchanged imports does not re-read them", () => {
    const p = project();
    try {
      const h = createHarness();
      h.open(p.mainUri, p.main);
      assert.equal(h.readCount(p.libPath), 1, "the import is read once at open");

      // Two keystrokes, each fresh text over the same untouched disk: the
      // resolver answers from the mtime cache both times.
      h.change(p.mainUri, 2, `${p.main}// a\n`);
      h.change(p.mainUri, 3, `${p.main}// a\n// b\n`);
      assert.equal(h.readCount(p.libPath), 1, "unchanged imports are not re-read");
      assert.equal(h.publishCount(p.mainUri), 3, "every change still publishes");
      assert.deepEqual(h.lastDiagnostics(p.mainUri)?.diagnostics, [], "diagnostics stay clean");
    } finally {
      rmSync(p.dir, { recursive: true, force: true });
    }
  });
});

describe("the per-document analysis memo", () => {
  it("the same text over an unchanged disk answers from the memo", () => {
    const p = project();
    try {
      const h = createHarness();
      h.open(p.mainUri, p.main);
      const edited = `${p.main}// edited\n`;
      h.change(p.mainUri, 2, edited);
      const afterChange = h.lastDiagnostics(p.mainUri);
      assert.ok(afterChange !== undefined);
      const libReads = h.readCount(p.libPath);

      // didSave with the text the server already holds: the same analysis
      // answers from the memo — no disk read, identical diagnostics.
      h.save(p.mainUri, edited);
      const afterSave = h.lastDiagnostics(p.mainUri);
      assert.ok(afterSave !== undefined);
      assert.deepEqual(afterSave.diagnostics, afterChange.diagnostics);
      assert.equal(h.readCount(p.libPath), libReads, "no import is re-read");
      assert.equal(h.server.getDocument(p.mainUri)?.version, 2, "the stored version rides the memo");
    } finally {
      rmSync(p.dir, { recursive: true, force: true });
    }
  });

  it("a touched import re-analyzes the same text and publishes its change", () => {
    const p = project();
    try {
      const h = createHarness();
      h.open(p.mainUri, p.main);
      const edited = `${p.main}// edited\n`;
      h.change(p.mainUri, 2, edited);
      assert.deepEqual(h.lastDiagnostics(p.mainUri)?.diagnostics, [], "clean before the touch");

      // The import gains a type error on disk; the same open text must see it.
      writeFileSync(p.libPath, 'pub fn helper(x: i32) -> i32 {\n  "no"\n}\n');
      bumpMtime(p.libPath);
      h.change(p.mainUri, 3, edited);
      const diags = h.lastDiagnostics(p.mainUri)?.diagnostics ?? [];
      assert.ok(
        diags.some((d) => d.message.includes("lib.rho:")),
        `the imported module's error surfaces: ${JSON.stringify(diags)}`,
      );
      assert.equal(h.readCount(p.libPath), 2, "the touched import is re-read exactly once");
    } finally {
      rmSync(p.dir, { recursive: true, force: true });
    }
  });

  it("a fresh text never answers from the memo and publishes its own view", () => {
    const p = project();
    try {
      const h = createHarness();
      h.open(p.mainUri, p.main);
      const broken1 = `import "lib";\nfn main() -> i32 {\n  let x: i32 = "no";\n  lib.helper(1)\n}\n`;
      h.change(p.mainUri, 2, broken1);
      const first = h.lastDiagnostics(p.mainUri)?.diagnostics ?? [];
      assert.equal(first.length, 1, "the local type error publishes");

      // The same text again: the memo answers with the identical analysis.
      h.change(p.mainUri, 3, broken1);
      const repeat = h.lastDiagnostics(p.mainUri)?.diagnostics ?? [];
      assert.deepEqual(repeat, first, "the memo hit stays accurate");

      // A real keystroke: the fresh analysis reports the new text's error.
      const broken2 = broken1.replace("let x: i32", "let x: f32");
      h.change(p.mainUri, 4, broken2);
      const fresh = h.lastDiagnostics(p.mainUri)?.diagnostics ?? [];
      assert.equal(fresh.length, 1, "the new text's own error publishes");
      assert.notDeepEqual(fresh, first, "the fresh view differs from the memoized one");
      const doc = h.server.getDocument(p.mainUri);
      assert.ok(doc !== undefined && doc.text.includes("f32"), "the stored document is the newest text");
    } finally {
      rmSync(p.dir, { recursive: true, force: true });
    }
  });

  it("a burst mixing fresh and repeated texts publishes once per change, never stale", () => {
    const p = project();
    try {
      const h = createHarness();
      h.open(p.mainUri, p.main);
      const t2 = `${p.main}// t2\n`;
      h.change(p.mainUri, 2, t2);
      h.change(p.mainUri, 3, p.main);
      h.change(p.mainUri, 4, t2);
      assert.equal(h.publishCount(p.mainUri), 4, "one publish per change");

      // The t2 re-publish must equal the earlier t2 publish: the memo may
      // answer it, but only with the analysis of this exact text.
      const publications = h.notifications.filter(
        (n) =>
          n.method === "textDocument/publishDiagnostics" &&
          (n.params as PublishDiagnosticsParams).uri === p.mainUri,
      ) as Array<{ params: PublishDiagnosticsParams }>;
      assert.deepEqual(publications[1]!.params.diagnostics, publications[3]!.params.diagnostics);
      const doc = h.server.getDocument(p.mainUri);
      assert.ok(doc !== undefined && doc.text === t2, "the stored document is the newest text");
    } finally {
      rmSync(p.dir, { recursive: true, force: true });
    }
  });

  it("a missing import whose file is CREATED re-analyzes the same text", () => {
    // A project whose lib does not exist yet: the import is a failed
    // resolution, which joins the memo's snapshot as an absence — its
    // creation must break the match even though the open text never changes.
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-cache-"));
    try {
      const lib = ["pub fn helper(x: i32) -> i32 {", "  x + 1", "}", ""].join("\n");
      const main = 'import "lib";\n\nfn main() -> i32 {\n  lib.helper(1)\n}\n';
      const libPath = join(dir, "lib.rho");
      const mainPath = join(dir, "main.rho");
      writeFileSync(mainPath, main);
      const mainUri = pathToFileURL(mainPath).href;
      const h = createHarness();

      h.open(mainUri, main);
      const stale = h.lastDiagnostics(mainUri)?.diagnostics ?? [];
      assert.ok(
        stale.some((d) => d.message.includes("cannot resolve import")),
        `the missing import is diagnosed: ${JSON.stringify(stale)}`,
      );

      // A same-text publish while the file is still missing answers from the
      // memo (the disk state is unchanged) and re-serves the same law.
      h.change(mainUri, 2, main);
      assert.deepEqual(
        h.lastDiagnostics(mainUri)?.diagnostics,
        stale,
        "an unchanged disk (the file still missing) stays memoized",
      );

      // The lib appears on disk; the same text must now resolve it.
      writeFileSync(libPath, lib);
      h.change(mainUri, 3, main);
      const fresh = h.lastDiagnostics(mainUri)?.diagnostics ?? [];
      assert.deepEqual(fresh, [], `the created import resolves: ${JSON.stringify(fresh)}`);
      assert.equal(h.readCount(libPath), 1, "the created file is read exactly once");

      // The memo rides the created file's real mtime: another same-text
      // publish answers from the memo and stays clean.
      h.change(mainUri, 4, main);
      assert.deepEqual(h.lastDiagnostics(mainUri)?.diagnostics, [], "the memo hit stays clean");
      assert.equal(h.readCount(libPath), 1, "no re-read on the memo hit");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a created import file that is DELETED again returns the import to the cannot-resolve view", () => {
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-cache-"));
    try {
      const lib = ["pub fn helper(x: i32) -> i32 {", "  x + 1", "}", ""].join("\n");
      const main = 'import "lib";\n\nfn main() -> i32 {\n  lib.helper(1)\n}\n';
      const libPath = join(dir, "lib.rho");
      const mainPath = join(dir, "main.rho");
      writeFileSync(mainPath, main);
      writeFileSync(libPath, lib);
      const mainUri = pathToFileURL(mainPath).href;
      const h = createHarness();

      h.open(mainUri, main);
      assert.deepEqual(h.lastDiagnostics(mainUri)?.diagnostics, [], "clean while the lib exists");

      // The lib vanishes: the served-file snapshot's mtime is gone, so the
      // same text re-analyzes and the import line goes back to cannot-resolve.
      rmSync(libPath);
      h.change(mainUri, 2, main);
      const diags = h.lastDiagnostics(mainUri)?.diagnostics ?? [];
      assert.ok(
        diags.some((d) => d.message.includes("cannot resolve import")),
        `the deleted import is diagnosed again: ${JSON.stringify(diags)}`,
      );

      // And its re-creation is seen again through the same-text law.
      writeFileSync(libPath, lib);
      h.change(mainUri, 3, main);
      assert.deepEqual(h.lastDiagnostics(mainUri)?.diagnostics, [], "re-created resolves again");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a content swap that PRESERVES the mtime stays invisible (the mtime-keyed law's edge)", () => {
    // PINNED AS-IS (2026 coverage audit): the invalidation key is the
    // mtime, nothing else. A disk write that puts the file's mtime back —
    // a backup/restore tool, a `cp -p`, a VCS checkout restoring times —
    // swaps the text behind the cache's back, and the memo keeps serving
    // the view of the OLD text. This is the documented law's blind spot,
    // not a bug to fix here: every real editor write bumps the mtime (the
    // touched-import test above), so the blind spot needs an unusual
    // writer to reach. The pin exists so the law is a decision, not an
    // accident — a future stat-based (size/mtime pair) key changes this
    // test on purpose.
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-cache-"));
    try {
      const good = ["pub fn helper(x: i32) -> i32 {", "  x + 1", "}", ""].join("\n");
      const broken = 'pub fn helper(x: i32) -> i32 {\n  "no"\n}\n';
      const main = 'import "lib";\n\nfn main() -> i32 {\n  lib.helper(1)\n}\n';
      const libPath = join(dir, "lib.rho");
      const mainPath = join(dir, "main.rho");
      writeFileSync(mainPath, main);
      writeFileSync(libPath, good);
      // Fix the lib's mtime to a known whole-ms instant BEFORE the first
      // analysis, so the snapshot's key and the restored key are the same
      // float (utimesSync with a Date is ms-precise).
      const fixed = new Date(Date.now() - 10000);
      utimesSync(libPath, fixed, fixed);
      assert.equal(statSync(libPath).mtimeMs, fixed.getTime(), "the fixed mtime is exact");
      const mainUri = pathToFileURL(mainPath).href;
      const h = createHarness();

      const edited = `${main}// edited\n`;
      h.open(mainUri, main);
      h.change(mainUri, 2, edited);
      assert.deepEqual(h.lastDiagnostics(mainUri)?.diagnostics, [], "clean before the swap");

      // The swap: broken text, same mtime. The same-text publish answers
      // from the memo — still the clean view of the OLD text.
      writeFileSync(libPath, broken);
      utimesSync(libPath, fixed, fixed);
      h.change(mainUri, 3, edited);
      assert.deepEqual(
        h.lastDiagnostics(mainUri)?.diagnostics,
        [],
        "the same-mtime swap is invisible to the mtime-keyed law",
      );

      // A real touch breaks the memo and the broken text surfaces.
      bumpMtime(libPath);
      h.change(mainUri, 4, edited);
      const diags = h.lastDiagnostics(mainUri)?.diagnostics ?? [];
      assert.ok(
        diags.some((d) => d.message.includes("lib.rho:")),
        `a real touch sees the swapped text: ${JSON.stringify(diags)}`,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("an import file RENAMED to a new name re-analyzes the same text into cannot-resolve", () => {
    // The rename is a delete at the old path plus a create at the new one;
    // the memo's snapshot only ever knew the old path, whose stat now
    // fails — the mismatch forces the fresh analysis, and the import (still
    // spelled lib.rho) lands in the cannot-resolve view even though some
    // file with the same text exists under a different name.
    const dir = mkdtempSync(join(tmpdir(), "rho-lsp-cache-"));
    try {
      const lib = ["pub fn helper(x: i32) -> i32 {", "  x + 1", "}", ""].join("\n");
      const main = 'import "lib";\n\nfn main() -> i32 {\n  lib.helper(1)\n}\n';
      const libPath = join(dir, "lib.rho");
      const mainPath = join(dir, "main.rho");
      writeFileSync(mainPath, main);
      writeFileSync(libPath, lib);
      const mainUri = pathToFileURL(mainPath).href;
      const h = createHarness();

      h.open(mainUri, main);
      assert.deepEqual(h.lastDiagnostics(mainUri)?.diagnostics, [], "clean before the rename");

      renameSync(libPath, join(dir, "lib2.rho"));
      h.change(mainUri, 2, main);
      const diags = h.lastDiagnostics(mainUri)?.diagnostics ?? [];
      assert.ok(
        diags.some((d) => d.message.includes("cannot resolve import")),
        `the renamed-away import is diagnosed: ${JSON.stringify(diags)}`,
      );

      // Renaming it back resolves again through the same-text law.
      renameSync(join(dir, "lib2.rho"), libPath);
      h.change(mainUri, 3, main);
      assert.deepEqual(h.lastDiagnostics(mainUri)?.diagnostics, [], "renamed back resolves again");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the candidate importer check memo", () => {
  it("a second references request over an unchanged disk re-checks nothing", () => {
    const p = project();
    try {
      const h = createHarness();
      h.open(p.libUri, p.lib);
      const caret = positionOf(p.lib, "pub fn helper");
      caret.character += "pub fn ".length;
      const params = {
        textDocument: { uri: p.libUri },
        position: caret,
        context: { includeDeclaration: true },
      };
      const refs = h.request("textDocument/references", params) as LspLocation[];
      assert.equal(refs.length, 3, "the declaration plus both qualified uses");
      // The importer is closed, so the candidate check reads it from disk;
      // the lib itself is OPEN — the overlay serves its buffer text and no
      // disk read happens behind the answer.
      assert.equal(h.readCount(p.mainPath), 1, "the importer is read once");
      assert.equal(h.readCount(p.libPath), 0, "the open lib is served by the overlay");

      const refsAgain = h.request("textDocument/references", params) as LspLocation[];
      assert.deepEqual(refsAgain, refs, "the answer is identical");
      assert.equal(h.readCount(p.mainPath), 1, "no importer is re-read");
      assert.equal(h.readCount(p.libPath), 0, "no import is re-read either");
    } finally {
      rmSync(p.dir, { recursive: true, force: true });
    }
  });

  it("an edited importer is re-checked and its new use appears", () => {
    const p = project();
    try {
      const h = createHarness();
      h.open(p.libUri, p.lib);
      const caret = positionOf(p.lib, "pub fn helper");
      caret.character += "pub fn ".length;
      const params = {
        textDocument: { uri: p.libUri },
        position: caret,
        context: { includeDeclaration: true },
      };
      const refs = h.request("textDocument/references", params) as LspLocation[];
      assert.equal(refs.length, 3);

      // The importer gains a third use on disk; the next request must see it.
      const grown = p.main.replace(
        "lib.helper(1) + lib.helper(2)",
        "lib.helper(1) + lib.helper(2) + lib.helper(3)",
      );
      writeFileSync(p.mainPath, grown);
      bumpMtime(p.mainPath);
      const refsGrown = h.request("textDocument/references", params) as LspLocation[];
      assert.equal(refsGrown.length, 4, "the new use is found");
      assert.equal(h.readCount(p.mainPath), 2, "the edited importer is re-read exactly once");
    } finally {
      rmSync(p.dir, { recursive: true, force: true });
    }
  });
});

describe("the imported-unit overlay edit refresh", () => {
  it("editing an open imported unit refreshes the importer's diagnostics and tables without a restart", () => {
    const p = project();
    try {
      const h = createHarness();
      h.open(p.mainUri, p.main);
      h.open(p.libUri, p.lib);
      assert.deepEqual(h.lastDiagnostics(p.mainUri)?.diagnostics, [], "clean before the edit");
      const hoverParams = {
        textDocument: { uri: p.mainUri },
        position: positionOf(p.main, "helper"),
      };
      const before = h.request("textDocument/hover", hoverParams) as {
        contents: { value: string };
      } | null;
      assert.ok(before !== null, "the import's call hovers before the edit");
      assert.ok(!before.contents.value.includes("y: i32"), "one parameter before the edit");

      // The imported unit gains a type error in the open buffer: the next
      // keystroke on the importer must serve the NEW text — the snapshot's
      // buffer entry no longer matches, so nothing answers from the previous
      // analysis and the error surfaces on the import line.
      const broken = 'pub fn helper(x: i32) -> i32 {\n  let bad: i32 = "no";\n  x + 1\n}\n';
      h.change(p.libUri, 2, broken);
      const libOwn = h.lastDiagnostics(p.libUri)?.diagnostics ?? [];
      assert.ok(libOwn.length > 0, "the broken buffer's own publish shows the error");
      h.change(p.mainUri, 2, `${p.main}// keystroke\n`);
      const importerDiags = h.lastDiagnostics(p.mainUri)?.diagnostics ?? [];
      assert.ok(
        importerDiags.some((d) => d.message.includes("lib.rho:")),
        `the imported unit's error refreshes on the importer: ${JSON.stringify(importerDiags)}`,
      );

      // The buffer is repaired: the next keystroke clears the error again —
      // the refresh is exact in both directions, still on the same server.
      h.change(p.libUri, 3, p.lib);
      const libRepaired = h.lastDiagnostics(p.libUri)?.diagnostics ?? [];
      assert.ok(
        libRepaired.every((d) => d.severity !== 1),
        `the repaired buffer's own publish carries no error: ${JSON.stringify(libRepaired)}`,
      );
      h.change(p.mainUri, 3, p.main);
      assert.deepEqual(
        h.lastDiagnostics(p.mainUri)?.diagnostics,
        [],
        `the repaired import clears the importer's panel: ${JSON.stringify(h.lastDiagnostics(p.mainUri)?.diagnostics)}`,
      );

      // The tables refresh too: the unit's signature gains a second
      // parameter in the buffer, and the importer's hover — served from the
      // same analysis the diagnostics publish from — spells it.
      const grown = 'pub fn helper(x: i32, y: i32) -> i32 {\n  x + y\n}\n';
      h.change(p.libUri, 4, grown);
      h.change(p.mainUri, 4, p.main.replace("lib.helper(1) + lib.helper(2)", "lib.helper(1, 2) + lib.helper(3, 4)"));
      assert.deepEqual(h.lastDiagnostics(p.mainUri)?.diagnostics, [], "the grown signature checks clean");
      const after = h.request("textDocument/hover", hoverParams) as {
        contents: { value: string };
      } | null;
      assert.ok(after !== null, "the import's call hovers after the edit");
      assert.ok(
        after.contents.value.includes("(x: i32, y: i32)"),
        `the hover serves the refreshed signature: ${after.contents.value}`,
      );
    } finally {
      rmSync(p.dir, { recursive: true, force: true });
    }
  });
});
