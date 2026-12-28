/**
 * Black-box tests of `rho doc`: the API reference the CLI emits as markdown.
 * Each run starts the built CLI as a new process, exactly the way a user
 * does. The laws pinned here: the pub surface only (non-pub items are never
 * listed), signatures spelled exactly, `///` doc-comment runs rendered as
 * the item's description under the stated convention (contiguous lines
 * ending directly above the declaration; a blank line, a plain `//` comment
 * or a `////` rule ends a run), project mode documents the manifest's entry
 * module only, `--builtins` renders from the compiler's tables (complete on
 * both sides), and two runs over the same input are byte-identical.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  RHO_BUILTIN_FUNCTIONS,
  RHO_BUILTIN_METHODS,
  RHO_BUILTIN_TRAITS,
  RHO_BUILTIN_TYPES,
  RHO_PRIMITIVE_FUNCTIONS,
} from "@play-rho/compiler/builtins-doc";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

/** Run the CLI and return its exit status and output. */
function rho(...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run the CLI from inside `dir`, so manifest discovery sees that tree. */
function rhoIn(dir, ...args) {
  const proc = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: dir });
  if (proc.error) throw proc.error;
  return { status: proc.status, stdout: proc.stdout ?? "", stderr: proc.stderr ?? "" };
}

/** Run `body` with a scratch directory, removed afterwards. */
async function inScratch(body) {
  const dir = mkdtempSync(join(tmpdir(), "rho-doc-"));
  try {
    return await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const DOC_EXAMPLE = [
  "/// Encode `b` as lower-case (\"00ff\") or upper-case hex,",
  "/// two digits per byte.",
  "pub fn encode(b: Bytes, upper: bool) -> string {",
  "  \"\"",
  "}",
  "",
  "pub struct Pair {",
  "  a: i32,",
  "  b: i32,",
  "}",
  "",
  "/// A color: named or RGB.",
  "pub enum Color {",
  "  Named(string),",
  "  Rgb(i32, i32, i32),",
  "}",
  "",
  "pub trait Eq {",
  "  fn eq(self, other: Self) -> bool;",
  "}",
  "",
  "impl Eq for Pair {",
  "  fn eq(self, other: Pair) -> bool {",
  "    self.a == other.a && self.b == other.b",
  "  }",
  "}",
  "",
  "fn helper() -> i32 {",
  "  1",
  "}",
  "",
  "fn main() -> i32 {",
  "  0",
  "}",
  "",
].join("\n");

describe("rho doc: a single file", () => {
  it("documents the pub surface, with the /// run as the description", async () => {
    await inScratch(async (dir) => {
      const file = join(dir, "hexy.rho");
      writeFileSync(file, DOC_EXAMPLE);
      const run = rho("doc", file);
      assert.equal(run.status, 0, run.stderr);
      const out = run.stdout;
      // The module title is the file stem.
      assert.ok(out.startsWith("# hexy\n"), `expected the stem heading, got:\n${out.slice(0, 80)}`);
      // The fn, with its exact signature and both doc lines.
      assert.ok(out.includes("```rho\npub fn encode(b: Bytes, upper: bool) -> string\n```"), out);
      assert.ok(out.includes('Encode `b` as lower-case ("00ff") or upper-case hex,\ntwo digits per byte.'), out);
      // Structs with fields, enums with variants, traits with methods.
      assert.ok(out.includes("pub struct Pair"), out);
      assert.ok(out.includes("- `a: i32`"), out);
      assert.ok(out.includes("pub enum Color"), out);
      assert.ok(out.includes("- `Named(string)`"), out);
      assert.ok(out.includes("- `Rgb(i32, i32, i32)`"), out);
      assert.ok(out.includes("pub trait Eq"), out);
      assert.ok(out.includes("- `fn eq(self, other: Self) -> bool`"), out);
      // Impls: heading as written, methods listed.
      assert.ok(out.includes("### `impl Eq for Pair`"), out);
      // Non-pub items are not the API: the helper and main are absent.
      assert.ok(!out.includes("helper"), out);
      assert.ok(!out.includes("fn main("), out);
      // Determinism: a second run is byte-identical.
      const again = rho("doc", file);
      assert.equal(again.status, 0);
      assert.equal(again.stdout, out, "two runs over one file must be byte-identical");
    });
  });

  it("titles an aliased module with its stem — the alias is the importer's local name", async () => {
    await inScratch(async (dir) => {
      // The importer binds `hexy.rho` under an alias; `rho doc` documents the
      // FILE, and the file's title is its stem — the alias never appears.
      writeFileSync(join(dir, "hexy.rho"), "pub fn encode(b: Bytes) -> string {\n  \"\"\n}\n");
      writeFileSync(
        join(dir, "main.rho"),
        'import "hexy" as h;\nfn main() -> i32 {\n  h.encode(Bytes.new()).len()\n}\n',
      );
      const run = rho("doc", join(dir, "hexy.rho"));
      assert.equal(run.status, 0, run.stderr);
      assert.ok(run.stdout.startsWith("# hexy\n"), `expected the stem heading, got:\n${run.stdout.slice(0, 80)}`);
      assert.ok(!run.stdout.includes("as h"), "the importer's alias is not the module's name");
      // The importing project still compiles — the alias law changes nothing
      // about the documented surface.
      const check = rho("check", join(dir, "main.rho"));
      assert.equal(check.status, 0, check.stderr);
    });
  });

  it("omits descriptions when a declaration carries no /// run", async () => {
    await inScratch(async (dir) => {
      const file = join(dir, "bare.rho");
      writeFileSync(file, "pub fn one(x: i32) -> i32 {\n  x\n}\n");
      const run = rho("doc", file);
      assert.equal(run.status, 0, run.stderr);
      // The whole document is pinned: the signature block is the item,
      // with no description paragraph anywhere.
      assert.equal(
        run.stdout,
        [
          "# bare",
          "",
          "## Functions",
          "",
          "### `one`",
          "",
          "```rho",
          "pub fn one(x: i32) -> i32",
          "```",
          "",
        ].join("\n"),
      );
    });
  });

  it("follows the doc-comment convention: what breaks a run", async () => {
    await inScratch(async (dir) => {
      const file = join(dir, "gaps.rho");
      writeFileSync(
        file,
        [
          "/// A run a blank line detaches: not this fn's description.",
          "",
          "/// Attached directly: the blank line above ended the other run.",
          "pub fn a() -> i32 {",
          "  1",
          "}",
          "",
          "/// A run a plain comment hides.",
          "// internal note",
          "pub fn b() -> i32 {",
          "  2",
          "}",
          "",
          "/// A run a rule comment hides.",
          "//// rule",
          "pub fn c() -> i32 {",
          "  3",
          "}",
          "",
          "/// First line of the run.",
          "/// Second line, same run.",
          "pub fn d() -> i32 {",
          "  4",
          "}",
          "",
        ].join("\n"),
      );
      const run = rho("doc", file);
      assert.equal(run.status, 0, run.stderr);
      const out = run.stdout;
      assert.ok(out.includes("Attached directly"), "the directly attached run must render");
      assert.ok(!out.includes("a run a blank line detaches"), "a blank line ends a run");
      assert.ok(!out.includes("a run a plain comment hides"), "a plain // comment ends a run");
      assert.ok(!out.includes("a run a rule comment hides"), "a //// rule is not a doc line");
      assert.ok(out.includes("First line of the run.\nSecond line, same run."), out);
    });
  });

  it("refuses a file that does not parse, the way rho check reports it", async () => {
    await inScratch(async (dir) => {
      const file = join(dir, "broken.rho");
      writeFileSync(file, "pub fn )( {\n");
      const run = rho("doc", file);
      assert.equal(run.status, 1);
      assert.match(run.stderr, /error/);
      assert.equal(run.stdout, "");
    });
  });

  it("a module directory whose sibling does not parse refuses naming that file, nothing rendered", async () => {
    await inScratch(async (dir) => {
      // The walk parses every file it reads; one refusal is the whole
      // command's refusal. The diagnostic names the offending file at its
      // own position, stdout stays empty (no half page riding the exit), and
      // the parse-clean siblings are not silently dropped either — the run
      // is a refusal, not a partial document.
      const moduleDir = join(dir, "mod");
      mkdirSync(moduleDir);
      writeFileSync(join(moduleDir, "mod.rho"), "/// The entry.\npub fn ok() -> i32 {\n  1\n}\n");
      writeFileSync(join(moduleDir, "broken.rho"), "pub fn )( {\n");
      writeFileSync(join(moduleDir, "sibling.rho"), "pub fn fine() -> i32 {\n  2\n}\n");
      const run = rho("doc", moduleDir);
      assert.equal(run.status, 1);
      assert.equal(run.stdout, "", "no half page rides a refusal");
      assert.match(run.stderr, /broken\.rho/);
      assert.match(run.stderr, /error\[E0100\]/);
      // And the clean tree of the same shape documents: the refusal is the
      // broken file's, not the walk's.
      rmSync(join(moduleDir, "broken.rho"));
      const clean = rho("doc", moduleDir);
      assert.equal(clean.status, 0, clean.stderr);
      assert.ok(clean.stdout.includes("pub fn fine() -> i32"), clean.stdout);
    });
  });

  it("a package-like folder whose unit does not parse refuses the tree page the same way", async () => {
    await inScratch(async (dir) => {
      // No mod.rho, no manifest: the package-tree page. A file the walk
      // cannot parse must refuse it — a summary that falls back to the
      // module's own name (`- **broken** — broken`) with exit 0 was the
      // half-truth the audit feared; the refusal names the file instead.
      const folder = join(dir, "pkg");
      mkdirSync(folder);
      writeFileSync(join(folder, "broken.rho"), "pub fn )( {\n");
      writeFileSync(join(folder, "good.rho"), "pub fn fine() -> i32 {\n  2\n}\n");
      const run = rho("doc", folder);
      assert.equal(run.status, 1, "a half-rendered tree page with exit 0 would be the bug");
      assert.equal(run.stdout, "");
      assert.match(run.stderr, /broken\.rho/);
      assert.match(run.stderr, /error\[E0100\]/);
      // The clean twin answers the tree page, exit 0.
      rmSync(join(folder, "broken.rho"));
      const clean = rho("doc", folder);
      assert.equal(clean.status, 0, clean.stderr);
      assert.equal(clean.stdout, "# pkg\n\n- **good** — good\n");
    });
  });

  it("an empty directory is refused: neither a module, nor a package tree, nor a project", async () => {
    await inScratch(async (dir) => {
      const empty = join(dir, "void");
      mkdirSync(empty);
      const run = rho("doc", empty);
      assert.equal(run.status, 2);
      assert.equal(run.stdout, "");
      assert.match(run.stderr, /no rho\.toml found in/);
      assert.match(run.stderr, /rho init/);
    });
  });

  it("an internal overload set never appears; a pub overload is rejected first", async () => {
    await inScratch(async (dir) => {
      // An internal set is not the API: the doc lists the pub fn only, and
      // the output is byte-identical to the same file without the set (same
      // stem, so the heading matches too).
      mkdirSync(join(dir, "with-set"));
      mkdirSync(join(dir, "plain"));
      const withSet = join(dir, "with-set", "enc.rho");
      writeFileSync(
        withSet,
        [
          "/// Public surface.",
          "pub fn enc(v: i32) -> i32 {",
          "  inner(v)",
          "}",
          "",
          "fn inner(v: i32) -> i32 {",
          "  v + 1",
          "}",
          "",
          "fn inner(v: string) -> i32 {",
          "  v.len() as i32",
          "}",
          "",
        ].join("\n"),
      );
      const withSetOut = rho("doc", withSet);
      assert.equal(withSetOut.status, 0, withSetOut.stderr);
      const plain = join(dir, "plain", "enc.rho");
      writeFileSync(
        plain,
        ["/// Public surface.", "pub fn enc(v: i32) -> i32 {", "  v + 1", "}"].join("\n"),
      );
      const plainOut = rho("doc", plain);
      assert.equal(plainOut.status, 0, plainOut.stderr);
      assert.equal(withSetOut.stdout, plainOut.stdout, "an internal overload set is invisible to rho doc");
      assert.ok(withSetOut.stdout.includes("pub fn enc(v: i32) -> i32"), withSetOut.stdout);
      assert.ok(!withSetOut.stdout.includes("inner"), withSetOut.stdout);

      // A pub member of a set is a compile error before any tool runs: the
      // pub rejection fires with the ABI boundary named.
      const pubSet = join(dir, "pub-set.rho");
      writeFileSync(
        pubSet,
        ["pub fn f(a: i32) -> i32 {", "  a", "}", "", "pub fn f(a: string) -> i32 {", "  1", "}"].join("\n"),
      );
      const pubSetOut = rho("doc", pubSet);
      assert.equal(pubSetOut.status, 1);
      assert.match(pubSetOut.stderr, /cannot join an overload set/);
      assert.equal(pubSetOut.stdout, "");
    });
  });

  it("--out writes the file and reports it; stdout stays clean", async () => {
    await inScratch(async (dir) => {
      const file = join(dir, "one.rho");
      writeFileSync(file, "/// The number one.\npub fn one() -> i32 {\n  1\n}\n");
      const outPath = join(dir, "sub", "one.md");
      const run = rho("doc", file, "--out", outPath);
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout, `wrote ${outPath} (${readFileSync(outPath, "utf8").length} bytes)\n`);
      const written = readFileSync(outPath, "utf8");
      assert.ok(written.includes("The number one."), written);
      // Determinism across --out runs too.
      const again = rho("doc", file, "--out", outPath);
      assert.equal(again.status, 0);
      assert.equal(readFileSync(outPath, "utf8"), written);
    });
  });

  it("trait and impl methods carry their own /// runs, in the JSON and the markdown", async () => {
    await inScratch(async (dir) => {
      const file = join(dir, "methods.rho");
      writeFileSync(
        file,
        [
          "/// A growable flag bag.",
          "pub struct Bag {",
          "  bits: i32,",
          "}",
          "",
          "/// Equality of bags.",
          "pub trait Eq {",
          "  /// True when both bags hold the same flags.",
          "  fn eq(self, other: Self) -> bool;",
          "}",
          "",
          "/// The bag equality, bit-wise.",
          "impl Eq for Bag {",
          "  /// Bit-for-bit equality of the two masks.",
          "  fn eq(self, other: Bag) -> bool {",
          "    self.bits == other.bits",
          "  }",
          "}",
          "",
        ].join("\n"),
      );
      // The JSON level: the additive `doc` field on each method entry.
      const { generateApiDoc } = await import("../dist/doc.js");
      const source = readFileSync(file, "utf8");
      const doc = generateApiDoc(source, { path: file, name: "methods" });
      assert.equal(doc.diagnostics.length, 0, doc.diagnostics.map((d) => d.message).join("; "));
      assert.equal(doc.traits.length, 1);
      assert.deepEqual(
        doc.traits[0].methods.map((m) => m.doc),
        ["True when both bags hold the same flags."],
      );
      assert.equal(doc.impls.length, 1);
      assert.deepEqual(
        doc.impls[0].methods.map((m) => m.doc),
        ["Bit-for-bit equality of the two masks."],
      );
      // The markdown level: each documented method's run rides under its
      // bullet as an indented continuation; undocumented methods (none here)
      // render the bare bullet.
      const run = rho("doc", file);
      assert.equal(run.status, 0, run.stderr);
      assert.ok(run.stdout.includes("- `fn eq(self, other: Self) -> bool`\n\n  True when both bags hold the same flags."), run.stdout);
      assert.ok(run.stdout.includes("- `fn eq(self, other: Bag) -> bool`\n\n  Bit-for-bit equality of the two masks."), run.stdout);
      // The trait's and impl's own runs still render above their method lists.
      assert.ok(run.stdout.includes("Equality of bags."), run.stdout);
      assert.ok(run.stdout.includes("The bag equality, bit-wise."), run.stdout);
      // Determinism.
      const again = rho("doc", file);
      assert.equal(again.stdout, run.stdout);
    });
  });
});

describe("rho doc: a project", () => {
  it("documents the manifest's entry module only, titled with the project name", async () => {
    await inScratch(async (dir) => {
      const project = join(dir, "app");
      mkdirSync(join(project, "src"), { recursive: true });
      writeFileSync(
        join(project, "rho.toml"),
        ['[package]', 'name = "app"', 'version = "0.1.0"', ""].join("\n"),
      );
      writeFileSync(
        join(project, "src", "main.rho"),
        [
          'import "lib";',
          "",
          "/// The entry's own export.",
          "pub fn main_value() -> i32 {",
          "  lib_double(2)",
          "}",
          "",
          "fn main() -> i32 {",
          "  0",
          "}",
          "",
        ].join("\n"),
      );
      writeFileSync(
        join(project, "src", "lib.rho"),
        [
          "/// A library unit's export: part of the project's source, not of",
          "/// the root module's documented surface.",
          "pub fn lib_double(x: i32) -> i32 {",
          "  x * 2",
          "}",
          "",
        ].join("\n"),
      );
      const run = rhoIn(project, "doc");
      assert.equal(run.status, 0, run.stderr);
      const out = run.stdout;
      assert.ok(out.startsWith("# app\n"), out.slice(0, 40));
      assert.ok(out.includes("pub fn main_value() -> i32"), out);
      assert.ok(out.includes("The entry's own export."), out);
      assert.ok(!out.includes("lib_double(x: i32) -> i32"), "an imported module's pub fns are not the root's API");
      assert.ok(!out.includes("part of the project's source"), out);
    });
  });

  it("documents a project whose source gates items on a declared [features] name", async () => {
    await inScratch(async (dir) => {
      const project = join(dir, "feat");
      mkdirSync(join(project, "src"), { recursive: true });
      writeFileSync(
        join(project, "rho.toml"),
        ['[package]', 'name = "feat"', 'version = "0.1.0"', "", "[features]", "png = false", ""].join("\n"),
      );
      writeFileSync(
        join(project, "src", "main.rho"),
        [
          "/// Decode a PNG.",
          "#[cfg(png)]",
          "pub fn decode_png(b: Bytes) -> i32 {",
          "  b.len()",
          "}",
          "",
          "/// The always-present reader.",
          "pub fn rows() -> i32 {",
          "  1",
          "}",
          "",
          "fn main() -> i32 {",
          "  0",
          "}",
          "",
        ].join("\n"),
      );
      const run = rhoIn(project, "doc");
      assert.equal(run.status, 0, run.stderr);
      assert.ok(run.stdout.includes("pub fn decode_png"), run.stdout);
      assert.ok(run.stdout.includes("Decode a PNG."), run.stdout);
      assert.ok(run.stdout.includes("pub fn rows() -> i32"), run.stdout);
    });
  });

  it("a library project's pub struct, enum, trait and const are all listed", async () => {
    await inScratch(async (dir) => {
      // A library project: no `main` anywhere — the documented surface is
      // the root file's pub items of every kind. `pub` marks the module's
      // surface the same way on each of them.
      const project = join(dir, "shapes");
      mkdirSync(join(project, "src"), { recursive: true });
      writeFileSync(
        join(project, "rho.toml"),
        ['[package]', 'name = "shapes"', 'version = "0.1.0"', ""].join("\n"),
      );
      writeFileSync(
        join(project, "src", "main.rho"),
        [
          "/// A point on the plane.",
          "pub struct Point {",
          "  x: i32,",
          "  y: i32,",
          "}",
          "",
          "/// A fill: solid or none.",
          "pub enum Fill {",
          "  Solid(i32),",
          "  None",
          "}",
          "",
          "/// Something that renders itself.",
          "pub trait Render {",
          "  fn render(self) -> i32;",
          "}",
          "",
          "/// The renderer's version contract.",
          "pub const VERSION: i32 = 3;",
          "",
          "/// The version's doubles, as an aggregate constant and a constant expression.",
          "pub const LIMITS: Array[i32] = [1, 2, 3];",
          "pub const DOUBLE: i32 = VERSION * 2;",
          "",
          "struct Internal {",
          "  hidden: i32,",
          "}",
          "",
          "impl Render for Point {",
          "  fn render(self) -> i32 {",
          "    self.x + self.y",
          "  }",
          "}",
          "",
        ].join("\n"),
      );
      const run = rhoIn(project, "doc");
      assert.equal(run.status, 0, run.stderr);
      const out = run.stdout;
      // Every pub kind is listed, with its section and exact signature.
      assert.ok(out.includes("## Structs"), out);
      assert.ok(out.includes("```rho\npub struct Point\n```"), out);
      assert.ok(out.includes("## Enums"), out);
      assert.ok(out.includes("```rho\npub enum Fill\n```"), out);
      assert.ok(out.includes("- `Solid(i32)`"), out);
      assert.ok(out.includes("- `None`"), out);
      assert.ok(out.includes("## Traits"), out);
      assert.ok(out.includes("```rho\npub trait Render\n```"), out);
      assert.ok(out.includes("## Constants"), out);
      assert.ok(out.includes("```rho\npub const VERSION: i32 = 3\n```"), out);
      // The aggregate family's contract lines carry the initializer's own
      // value — the literal spelling, or the constant expression the checker
      // folds once.
      assert.ok(out.includes("```rho\npub const LIMITS: Array[i32] = [1, 2, 3]\n```"), out);
      assert.ok(out.includes("```rho\npub const DOUBLE: i32 = VERSION * 2\n```"), out);
      // Descriptions ride the /// runs; a non-pub item is not the API, and
      // impls stay listed as before.
      assert.ok(out.includes("A point on the plane."), out);
      assert.ok(out.includes("The renderer's version contract."), out);
      assert.ok(!out.includes("Internal"), out);
      assert.ok(!out.includes("hidden"), out);
      assert.ok(out.includes("### `impl Render for Point`"), out);
      // Deterministic across runs.
      const again = rhoIn(project, "doc");
      assert.equal(again.status, 0);
      assert.equal(again.stdout, out);
    });
  });
});

describe("rho doc: doc-comment placement edges", () => {
  it("a /// run attached to nothing renders nowhere and never leaks onto another item", async () => {
    await inScratch(async (dir) => {
      const file = join(dir, "orphans.rho");
      // Every orphan here sits AFTER the file's first item: a `///` run at
      // the very top of a file is the module's description (pinned in its
      // own describe below), so an orphan must be buried mid-file to be one.
      writeFileSync(
        file,
        [
          'extern "env" fn host_read(n: i32) -> i32;',
          "",
          "/// An orphan above a private fn: the fn is not the API either.",
          "fn helper(x: i32) -> i32 {",
          "  x",
          "}",
          "",
          "/// Directly attached: the blank line above ended the orphan run.",
          "pub fn found() -> i32 {",
          "  1",
          "}",
          "",
          "/// A trailing orphan at end of file, attached to nothing after it.",
        ].join("\n"),
      );
      const run = rho("doc", file);
      assert.equal(run.status, 0, run.stderr);
      const out = run.stdout;
      for (const orphan of [
        "An orphan above an extern",
        "An orphan above a private fn",
        "A trailing orphan at end of file",
      ]) {
        assert.ok(!out.includes(orphan), `the orphan '${orphan}' must not render: ${out}`);
      }
      assert.ok(out.includes("Directly attached"), "the attached run renders");
      // The extern itself is not the documented surface.
      assert.ok(!out.includes("host_read"), out);
      // And the next item after an orphan inherits nothing.
      assert.ok(!out.includes("An orphan above a private fn.\nDirectly"), out);
    });
  });

  it("the run-ending convention holds before structs, enums and traits", async () => {
    await inScratch(async (dir) => {
      const file = join(dir, "shapes.rho");
      // The anchor struct is the file's first item, so the detached runs
      // below it are genuinely mid-file (a run at the very top of a file is
      // the module's description, pinned separately).
      writeFileSync(
        file,
        [
          "pub struct Anchor {",
          "  z: i32,",
          "}",
          "",
          "/// A run a blank line detaches from the struct.",
          "",
          "/// Attached to the struct.",
          "pub struct P {",
          "  x: i32,",
          "}",
          "",
          "/// A run a plain comment hides from the enum.",
          "// internal",
          "pub enum C {",
          "  A,",
          "}",
          "",
          "/// Attached to the trait.",
          "pub trait T {",
          "  fn m(self) -> i32;",
          "}",
          "",
        ].join("\n"),
      );
      const run = rho("doc", file);
      assert.equal(run.status, 0, run.stderr);
      const out = run.stdout;
      assert.ok(out.includes("Attached to the struct."), out);
      assert.ok(!out.includes("A run a blank line detaches"), "a blank line ends the run");
      assert.ok(!out.includes("A run a plain comment hides"), "a plain comment ends the run");
      assert.ok(out.includes("Attached to the trait."), out);
    });
  });

  it("an empty unit documents just the heading", async () => {
    await inScratch(async (dir) => {
      const file = join(dir, "empty.rho");
      writeFileSync(file, "fn main() -> i32 {\n  0\n}\n");
      const run = rho("doc", file);
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout, "# empty\n");
    });
  });

  it("non-ASCII doc text renders verbatim, byte-stable across runs", async () => {
    await inScratch(async (dir) => {
      const file = join(dir, "unicode.rho");
      writeFileSync(
        file,
        [
          "/// Héllo wörld — 😀 naive façade: über alles.",
          "/// 第二行：中文说明。",
          "pub fn greet(name: string) -> string {",
          '  ""',
          "}",
          "",
        ].join("\n"),
      );
      const run = rho("doc", file);
      assert.equal(run.status, 0, run.stderr);
      assert.ok(
        run.stdout.includes("Héllo wörld — 😀 naive façade: über alles.\n第二行：中文说明。"),
        `verbatim unicode expected, got: ${run.stdout}`,
      );
      const again = rho("doc", file);
      assert.equal(again.stdout, run.stdout, "two runs must be byte-identical");
    });
  });
});

describe("rho doc --builtins", () => {
  it("renders the compiler's tables completely, on both sides", () => {
    const run = rho("doc", "--builtins");
    assert.equal(run.status, 0, run.stderr);
    const out = run.stdout;
    // The Functions section lists exactly the visible builtins — the
    // std-only law keeps the runtime primitives off the page — and names
    // none of them.
    const fnSection = out.slice(out.indexOf("## Functions"), out.indexOf("## Types"));
    for (const fn of RHO_BUILTIN_FUNCTIONS) {
      assert.ok(fnSection.includes(`### \`${fn.name}\``), `missing function ${fn.name}`);
      assert.ok(fnSection.includes(fn.detail), `missing signature of ${fn.name}: ${fn.detail}`);
      assert.ok(fnSection.includes(fn.documentation), `missing documentation of ${fn.name}`);
    }
    assert.equal(RHO_BUILTIN_FUNCTIONS.length, 38, "the visible builtin surface is the thirty-eight-name law (the print family, readLine, the checking trio, externBound, setPanicHook, the threads tier's 21 atomic operations, the 7 memory statistics)");
    for (const prim of RHO_PRIMITIVE_FUNCTIONS) {
      assert.ok(!out.includes(`### \`${prim.name}\``), `primitive ${prim.name} must not render on the page`);
    }
    // The runtime primitives are pointed at their internals home, never
    // listed.
    assert.ok(out.includes("spec/internals/primitives.md"), "the page names the primitives' documentation home");
    // Every builtin type's documentation; method groups per spelled receiver.
    for (const type of RHO_BUILTIN_TYPES) {
      assert.ok(out.includes(type.documentation), `missing type documentation of ${type.name}`);
    }
    for (const surface of RHO_BUILTIN_METHODS) {
      // Each surface renders under its type's heading — the table's plain
      // name (`Array`), not the spelled receiver (`Array[T]`) — with every
      // method carrying signature and documentation. A type whose name IS
      // the bracketed spelling (`[T; N]`, the fixed array) headings under
      // its own spelling.
      const base =
        surface.type.startsWith("[") || surface.type.indexOf("[") === -1
          ? surface.type
          : surface.type.slice(0, surface.type.indexOf("["));
      assert.ok(out.includes(`### \`${base}\``), `missing type section for ${base}`);
      for (const method of surface.methods) {
        assert.ok(out.includes(`#### \`${method.name}\``), `missing ${surface.type} method ${method.name}`);
        assert.ok(out.includes(method.signature), `missing signature of ${surface.type}.${method.name}`);
        assert.ok(out.includes(method.documentation), `missing documentation of ${surface.type}.${method.name}`);
      }
    }
    // Option and Result carry their own method tables beside the
    // match/? vocabulary (isSome/isNone/isOk/isErr, unwrapOr, map/mapErr/
    // andThen): the surfaces above are iterated generically, so pin the two
    // enums' sections by name — removing either from the doc table must
    // fail here, not silently shrink the loop.
    assert.ok(out.includes("### `Option`"), out.slice(0, 400));
    assert.ok(out.includes("### `Result`"), out.slice(0, 400));
    assert.ok(out.includes("fn isSome() -> bool"), "the Option table's tag reads must render");
    assert.ok(out.includes("fn mapErr(f: fn(E) -> F) -> Result[T, F]"), "the Result table's mapErr must render");
    // Every predefined trait renders under Traits with its impl surface;
    // the table mirrors the checker's synthetic declarations, so a trait
    // added or removed on either side fails here.
    for (const trait of RHO_BUILTIN_TRAITS) {
      assert.ok(out.includes(`### \`${trait.name}\``), `missing trait section for ${trait.name}`);
      assert.ok(out.includes(trait.detail), `missing detail of trait ${trait.name}`);
      assert.ok(out.includes(trait.documentation), `missing documentation of trait ${trait.name}`);
      for (const method of trait.methods) {
        assert.ok(out.includes(`#### \`${method.name}\``), `missing ${trait.name} method ${method.name}`);
        assert.ok(out.includes(method.signature), `missing signature of ${trait.name}.${method.name}`);
        assert.ok(out.includes(method.documentation), `missing documentation of ${trait.name}.${method.name}`);
      }
    }
    assert.ok(out.includes("## Traits"), "the traits section must exist");
    assert.ok(out.includes("fn show(self) -> string"), "the Show trait's method must render");
    // Determinism.
    const again = rho("doc", "--builtins");
    assert.equal(again.stdout, out, "two --builtins runs must be byte-identical");
  });

  it("refuses a file argument next to --builtins", async () => {
    await inScratch(async (dir) => {
      const file = join(dir, "x.rho");
      writeFileSync(file, "fn main() -> i32 {\n  0\n}\n");
      const run = rho("doc", file, "--builtins");
      assert.equal(run.status, 2);
      assert.match(run.stderr, /--builtins/);
    });
  });

  it("--out writes the builtin reference to the file; stdout stays clean", async () => {
    await inScratch(async (dir) => {
      const outPath = join(dir, "sub", "builtins.md");
      const run = rho("doc", "--builtins", "--out", outPath);
      assert.equal(run.status, 0, run.stderr);
      // The count is UTF-8 bytes (the reference is not all ASCII, so a JS
      // string length would not do).
      assert.equal(run.stdout, `wrote ${outPath} (${readFileSync(outPath).length} bytes)\n`);
      // The file carries the complete tables, same as the stdout render.
      const written = readFileSync(outPath, "utf8");
      for (const fn of RHO_BUILTIN_FUNCTIONS) {
        assert.ok(written.includes(`### \`${fn.name}\``), `missing function ${fn.name}`);
      }
      const viaStdout = rho("doc", "--builtins");
      assert.equal(viaStdout.status, 0, viaStdout.stderr);
      assert.equal(written, viaStdout.stdout, "--out's file and stdout mode must render identically");
      // Determinism across repeated --out runs.
      const again = rho("doc", "--builtins", "--out", outPath);
      assert.equal(again.status, 0);
      assert.equal(readFileSync(outPath, "utf8"), written);
    });
  });
});

describe("rho doc: the module's own doc-comment run", () => {
  it("a /// run opening the file renders as the module description, sections and blocks included", async () => {
    await inScratch(async (dir) => {
      const file = join(dir, "moddoc.rho");
      writeFileSync(
        file,
        [
          "// version: 1.0.0",
          "/// moddoc — the module's own description, stamped below the version.",
          "///",
          "/// THE LAW. The file-header run renders as the page intro.",
          "///",
          "/// # Example",
          "///",
          "/// Prints 42.",
          "///",
          "/// ```rho",
          "/// import \"moddoc.rho\";",
          "///",
          "/// fn main() -> i32 {",
          "///   println(theAnswer());",
          "///   0",
          "/// }",
          "/// ```",
          "",
          "/// The answer, doubled for safety.",
          "///",
          "/// # Example",
          "///",
          "/// ```rho",
          "/// theAnswer()",
          "/// ```",
          "pub fn theAnswer() -> i32 {",
          "  42",
          "}",
          "",
        ].join("\n"),
      );
      const run = rho("doc", file);
      assert.equal(run.status, 0, run.stderr);
      const out = run.stdout;
      // The module description renders right under the title, sections as
      // ## headings (the module level), the fenced block as a fence.
      assert.ok(
        out.includes(
          [
            "# moddoc",
            "",
            "moddoc — the module's own description, stamped below the version.",
            "",
            "THE LAW. The file-header run renders as the page intro.",
            "",
            "## Example",
            "",
            "Prints 42.",
            "",
            "```rho",
            "import \"moddoc.rho\";",
          ].join("\n"),
        ),
        `expected the module description with its section and fence, got:\n${out.slice(0, 600)}`,
      );
      // The fn's own run renders under the item, sections at ####.
      assert.ok(out.includes("The answer, doubled for safety."), out);
      assert.ok(out.includes("#### Example"), out);
      assert.ok(out.includes("```rho\ntheAnswer()\n```"), out);
      // Determinism.
      const again = rho("doc", file);
      assert.equal(again.stdout, out);
    });
  });

  it("a run glued onto the first item is the item's doc — the classic shape keeps its description", async () => {
    await inScratch(async (dir) => {
      const file = join(dir, "classic.rho");
      writeFileSync(
        file,
        [
          "// classic — a header that stays prose comments.",
          "",
          "/// Encodes bytes.",
          "pub fn encode(b: Bytes) -> string {",
          '  ""',
          "}",
          "",
        ].join("\n"),
      );
      const run = rho("doc", file);
      assert.equal(run.status, 0, run.stderr);
      const out = run.stdout;
      // No module description: the file has none. The item keeps its doc.
      assert.ok(!out.includes("classic — a header"), out);
      assert.ok(out.includes("Encodes bytes."), out);
      // And the run is under the item's heading, not under the title.
      const titleAt = out.indexOf("# classic");
      const fnAt = out.indexOf("### `encode`");
      assert.ok(out.indexOf("Encodes bytes.") > fnAt, "the item doc renders under its item");
      assert.ok(titleAt < fnAt);
    });
  });
});
