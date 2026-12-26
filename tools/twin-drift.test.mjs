/**
 * Drift guard between the compiler and the language server's local copies of
 * two pure helpers. Both duplicates exist for a reason — the LSP analysis
 * ships to the browser and must not import the compiler's passes (see the
 * header of packages/lsp/src/analysis.ts) — but a duplicate without a
 * cross-check is two implementations quietly becoming one bug each. These
 * tests are the synchronization:
 *
 * - fn signature lines: the compiler's formatter and `rho doc`'s fnSignature
 *   (packages/cli/src/doc.ts) print a declaration as written; the language
 *   server's formatFnSignature mirrors that spelling whenever the checker's
 *   resolved signature is not available. Every top-level fn of every std unit
 *   must come out of both printers byte-identical. (Impl and trait methods
 *   are outside the contract: the server's method displays deliberately show
 *   the receiver's type — `(self: Self)` — a pinned decision in the lsp
 *   suite, and `rho doc` lists the bare `self` spelling.)
 *
 * - offsetToLineCol: the compiler's span.ts helper and the LSP's lineColAt
 *   must answer every (source, offset) pair identically, 1-based, UTF-16
 *   code units.
 *
 * The compiler side is the law in both cases.
 */

import { describe, it } from "node:test";
import { LIBRARIES, unitComposite, unitNames } from "./package-catalog.mjs";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "../packages/compiler/dist/src/parser.js";
import { offsetToLineCol } from "../packages/compiler/dist/src/span.js";
import { fnSignature } from "../packages/cli/dist/doc.js";
import { formatFnSignature, lineColAt } from "../packages/lsp/dist/src/analysis/index.js";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const STD = join(ROOT, "packages", "std", "src");

/** Every std unit parsed clean: source text plus its top-level FnDecls. */
function stdCorpus() {
  const units = [];
  // The whole library surface: the std tree and every @rho-libs package —
  // the same set rho doc documents and the LSP serves.
  const trees = [{ dir: STD, label: (n) => n }];
  for (const lib of LIBRARIES) {
    const dir = join(ROOT, "packages", "rho-libs", lib.pkg, "src");
    trees.push({ dir, label: (n) => n });
  }
  for (const tree of trees) {
    // The module law's both shapes: a file module's own text, a directory
    // module's composite — the names rho doc documents and the LSP serves.
    for (const name of unitNames(tree.dir)) {
      const text = unitComposite(tree.dir, name);
      const parsed = parse(text);
      assert.deepEqual(
        parsed.diagnostics,
        [],
        `${name} must parse clean for the corpus to be meaningful`,
      );
      units.push({
        name,
        text,
        fns: parsed.module.items.filter((item) => item.kind === "FnDecl"),
      });
    }
  }
  return units;
}

describe("fn signature drift: rho doc vs the language server", () => {
  it("both printers agree on every top-level fn signature in std", () => {
    const corpus = stdCorpus();
    let total = 0;
    let absentReturn = 0;
    let generic = 0;
    for (const unit of corpus) {
      for (const fn of unit.fns) {
        total++;
        if (fn.returnType === undefined) absentReturn++;
        if (fn.typeParams !== undefined && fn.typeParams.length > 0) generic++;
        const fromDoc = fnSignature(fn);
        const fromLsp = formatFnSignature(fn);
        assert.equal(
          fromLsp,
          fromDoc,
          `std/${unit.name}: the two signature printers disagree on '${fn.name}'`,
        );
      }
    }
    // The corpus must stay real: hundreds of signatures, still covering both
    // shapes that once diverged (an omitted `-> unit` and a `[T]` list).
    assert.ok(total > 500, `the std fn corpus collapsed to ${total}`);
    assert.ok(absentReturn > 20, `no unit-returning fns left in std (${absentReturn})`);
    assert.ok(generic > 20, `no generic fns left in std (${generic})`);
  });

  it("the two drift-twin shapes, spelled exactly", () => {
    const corpus = stdCorpus();
    const byName = new Map();
    for (const unit of corpus) {
      for (const fn of unit.fns) byName.set(`${unit.name}#${fn.name}`, fn);
    }
    // A unit-returning fn: the absent return stays absent (no invented
    // `-> unit` — the author never wrote one).
    const extendFrom = byName.get("bytesio#extendFrom");
    assert.ok(extendFrom !== undefined, "std/bytesio lost fn extendFrom");
    // extendFrom writes through its `dst` parameter, so the one mutability
    // law spells it `mut dst` — and both printers carry the modifier.
    assert.equal(fnSignature(extendFrom), "pub fn extendFrom(mut dst: Bytes, src: Bytes)");
    assert.equal(formatFnSignature(extendFrom), "pub fn extendFrom(mut dst: Bytes, src: Bytes)");
    // A generic fn: the written `[K, V]` list is kept. omap.new takes no
    // witness value today — the constructor's own header states it — so
    // the exemplar's exact written shape is the one the source spells,
    // and both printers must carry it byte-identically.
    const omapNew = byName.get("omap#new");
    assert.ok(omapNew !== undefined, "std/omap lost fn new");
    assert.equal(
      fnSignature(omapNew),
      "pub fn new[K, V](less: (K, K) -> bool) -> Omap[K, V]",
    );
    assert.equal(
      formatFnSignature(omapNew),
      "pub fn new[K, V](less: (K, K) -> bool) -> Omap[K, V]",
    );
  });
});

describe("offsetToLineCol drift: compiler vs the language server", () => {
  // The corpus the audit names: CRLF line ends, astral characters, the end
  // of the document, and the empty string — plus every offset in each.
  const CORPORA = [
    "",
    "fn main() -> i32 {\n  0\n}\n",
    "fn main() -> i32 {\r\n  42\r\n}\r\n",
    'let s = "rho \u03c1 \u4e2d\u6587 \ud83d\ude80"\n',
    "no trailing newline",
    "\n\n\n",
  ];

  it("both helpers answer identically at every offset, including out of range", () => {
    for (const source of CORPORA) {
      const offsets = [
        -1,
        0,
        ...Array.from({ length: source.length }, (_, i) => i),
        source.length,
        source.length + 5,
      ];
      for (const offset of offsets) {
        assert.deepEqual(
          lineColAt(source, offset),
          offsetToLineCol(source, offset),
          `disagreement at offset ${offset} of ${JSON.stringify(source)}`,
        );
      }
    }
  });

  it("the shared semantics stay 1-based and UTF-16 counted", () => {
    // The astral emoji is two UTF-16 units: from its first unit to the
    // closing quote the column moves by two, in both helpers.
    const source = 'let s = "\ud83d\ude80";';
    const atEmoji = offsetToLineCol(source, source.indexOf("\ud83d"));
    const atQuote = offsetToLineCol(source, source.indexOf('"', source.indexOf("\ud83d")));
    assert.deepEqual(atEmoji, { line: 1, col: 10 });
    assert.deepEqual(atQuote, { line: 1, col: 12 });
    assert.deepEqual(offsetToLineCol("", 0), { line: 1, col: 1 });
    // CRLF: the \r belongs to the line, the \n starts the next one.
    assert.deepEqual(offsetToLineCol("a\r\nb", 3), { line: 2, col: 1 });
  });
});
