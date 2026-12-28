/**
 * The grammar lockstep test: every `.rho` file under `examples/`, `std/` and
 * `tests/syntax/`, plus every fenced ```rho block in `README.md`, parses with
 * the generated tree-sitter grammar and produces zero ERROR and zero MISSING
 * nodes.
 *
 * Its purpose is to go red when the language and the grammar drift: rho gains
 * a spelling without a grammar change and a corpus file stops parsing, or the
 * grammar loses a shape the corpus uses. The drift guards at the bottom pin
 * the reverse direction too — the major rho constructs must keep parsing even
 * if the corpus has not exercised them yet.
 *
 * The parser is the real generated grammar (src/parser.c + src/scanner.c)
 * loaded through the pinned node binding. On a fresh checkout the leg
 * bootstraps itself once (`npm install` in this directory, then one node-gyp
 * build); afterwards parsing the whole corpus takes well under a second.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const PKG_DIR = fileURLToPath(new URL(".", import.meta.url));
const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const ADDON_PATH = join(PKG_DIR, "build", "Release", "tree_sitter_rho_binding.node");

/** Every `.rho` file under `dir`, in sorted order. */
function rhoFiles(dir) {
  const out = [];
  const visit = (full) => {
    if (statSync(full).isDirectory()) {
      for (const child of readdirSync(full).sort()) visit(join(full, child));
    } else if (full.endsWith(".rho")) {
      out.push(full);
    }
  };
  for (const entry of readdirSync(dir).sort()) visit(join(dir, entry));
  return out;
}

/** The fenced ```rho blocks of README.md, in source order. */
function readmeBlocks() {
  const text = readFileSync(join(REPO_ROOT, "README.md"), "utf8");
  const blocks = [];
  const pattern = /^```rho\n([\s\S]*?)^```$/gm;
  let match;
  while ((match = pattern.exec(text)) !== null) blocks.push(match[1]);
  return blocks;
}

/**
 * Load the pinned toolchain, bootstrapping it on a fresh checkout. A broken
 * environment surfaces the exact command and error — the test never fakes a
 * pass with a stand-in parser.
 */
function loadParser() {
  const missing = [];
  if (!existsSync(join(PKG_DIR, "node_modules", "tree-sitter"))) missing.push("node_modules");
  if (!existsSync(ADDON_PATH)) missing.push("build/Release");
  if (missing.length > 0) {
    console.log(
      `tree-sitter-rho lockstep: first run on this checkout — installing the pinned toolchain (${missing.join(", ")} missing)`,
    );
    // --omit=dev keeps the bootstrap to the registry-side runtime packages:
    // the node binding (whose prebuilds load without compile) and node-gyp
    // for the addon build below. The CLI that regenerates src/parser.c is a
    // devDependency and downloads its binary from GitHub — maintainer
    // territory, documented in the README, never needed to run the tests.
    try {
      execFileSync("npm", ["install", "--no-audit", "--no-fund", "--omit=dev"], { cwd: PKG_DIR, stdio: "inherit" });
    } catch (error) {
      throw new Error(
        `tree-sitter-rho lockstep: 'npm install --omit=dev' failed inside tools/tree-sitter — run 'npm install' there by hand and retry. ${error.message}`,
      );
    }
  }
  const stale =
    existsSync(ADDON_PATH) &&
    (statSync(join(PKG_DIR, "src", "parser.c")).mtimeMs > statSync(ADDON_PATH).mtimeMs ||
      (existsSync(join(PKG_DIR, "src", "scanner.c")) &&
        statSync(join(PKG_DIR, "src", "scanner.c")).mtimeMs > statSync(ADDON_PATH).mtimeMs));
  if (stale) {
    console.log(
      "tree-sitter-rho lockstep: src/parser.c is newer than the built addon (a rebase or merge regenerated the grammar) — rebuilding",
    );
  }
  if (!existsSync(ADDON_PATH) || stale) {
    console.log("tree-sitter-rho lockstep: building the grammar addon (node-gyp rebuild)");
    try {
      execFileSync("npm", ["run", "build"], { cwd: PKG_DIR, stdio: "inherit" });
    } catch (error) {
      throw new Error(
        `tree-sitter-rho lockstep: 'npm run build' failed inside tools/tree-sitter — run it by hand and retry. ${error.message}`,
      );
    }
  }
  const req = createRequire(join(PKG_DIR, "lockstep.test.mjs"));
  const Parser = req("tree-sitter");
  const Rho = req(ADDON_PATH);
  const parser = new Parser();
  parser.setLanguage(Rho);
  return parser;
}

/** Collect every ERROR/MISSING node with its position, for the failure report. */
function errorNodes(node, out = []) {
  if (node.type === "ERROR" || node.isMissing) {
    out.push(
      `${node.type} at ${node.startPosition.row + 1}:${node.startPosition.column + 1}` +
        ` — ${JSON.stringify(node.text.slice(0, 60))}`,
    );
  }
  for (const child of node.children) errorNodes(child, out);
  return out;
}

describe("tree-sitter rho lockstep", () => {
  const corpus = [
    ...rhoFiles(join(REPO_ROOT, "examples")),
    ...rhoFiles(join(REPO_ROOT, "packages", "std", "src")),
    ...rhoFiles(join(REPO_ROOT, "tests", "syntax")),
  ];
  const blocks = readmeBlocks();

  it("finds a non-empty corpus (a broken glob must not pass silently)", () => {
    assert.ok(corpus.length > 100, `examples/ + std/ + tests/syntax/ yielded only ${corpus.length} files`);
    assert.ok(blocks.length > 0, "README.md yielded no ```rho blocks");
  });

  it("parses every corpus file and README block with zero errors", () => {
    const parser = loadParser();
    const failures = [];
    let parsed = 0;
    for (const file of corpus) {
      const source = readFileSync(file, "utf8");
      const tree = parser.parse(source);
      parsed += 1;
      const errors = errorNodes(tree.rootNode);
      if (errors.length > 0) {
        failures.push(`${file}\n  ${errors.slice(0, 5).join("\n  ")}`);
      }
    }
    for (const [index, block] of blocks.entries()) {
      const tree = parser.parse(block);
      const errors = errorNodes(tree.rootNode);
      if (errors.length > 0) {
        failures.push(`README.md block ${index + 1}\n  ${errors.slice(0, 5).join("\n  ")}`);
      }
    }
    console.log(
      `tree-sitter rho lockstep: parsed ${corpus.length} files + ${blocks.length} README blocks ` +
        `(${parsed} parses, ${failures.length} with errors)`,
    );
    assert.equal(
      failures.length,
      0,
      `the grammar and the tree have drifted; ${failures.length} unit(s) no longer parse:\n${failures.join("\n")}`,
    );
  });

  it("keeps the major rho constructs parseable (grammar regression guard)", () => {
    const parser = loadParser();
    // One snippet per language surface. If a grammar change drops a
    // construct the corpus has not reached yet, this goes red here.
    const guards = [
      ["struct literal with punning and update", 'fn f() -> i32 {\n  let base = Point { x: 1, y: 2 };\n  let p = Point { x: 3, ..base };\n  p.x + p.y\n}\nstruct Point {\n  x: i32,\n  y: i32,\n}\n'],
      ["dotted path and variant pattern", 'enum R {\n  Ok(i32),\n  Bad,\n}\nfn f(r: R) -> i32 {\n  match r {\n    R.Ok(v) => v,\n    R.Bad => 0,\n  }\n}\n'],
      ["current . path in expressions", 'fn f(s: string) -> i32 {\n  s.len()\n}\n'],
      ["string interpolation with format spec", 'fn f(v: f64) -> string {\n  "${v:.2} and ${v:08}"\n}\n'],
      ["generics with bounds", 'struct Box[T: Draw + Hashable] {\n  item: T,\n}\ntrait Draw {\n  fn draw(self) -> string;\n}\n'],
      ["trait impl with type arguments", 'impl From[i32] for f64 {\n  fn from(v: i32) -> f64 {\n    v as f64\n  }\n}\n'],
      ["operator impl with right-hand type argument", 'struct Arr[T] {\n  data: Array[T],\n}\nimpl[T] Mul[f64] for Arr[T] {\n  fn mul(self, other: f64) -> Arr[T] {\n    return Arr[T] { data: self.data };\n  }\n}\n'],
      ["value struct and dyn trait", 'value struct Pixel {\n  a: i32,\n}\nfn f(ps: Array[dyn Draw]) -> i32 {\n  ps.len()\n}\ntrait Draw {}\n'],
      ["labeled loops and break label", 'fn f() -> i32 {\n  outer: for i in 0..4 {\n    inner: while true {\n      break outer;\n    }\n  }\n  0\n}\n'],
      ["while let and if let", 'fn f() -> i32 {\n  let mut i = 0;\n  while let Some(c) = "ab".charAt(i) {\n    i += 1;\n  }\n  if let Some(v) = "ab".charAt(0) {\n    return v as i32;\n  }\n  0\n}\n'],
      ["let else early-exit binding", 'fn f(o: Option[i32]) -> i32 {\n  let Some(v) = o else { return -1; };\n  let Option.Some((a, b)) = Option.Some((1, 2)) else {\n    return a + b;\n  };\n  v + a + b\n}\n'],
      ["deferred init and tuple destructure", 'fn f() -> i32 {\n  let later: i32;\n  later = 7;\n  let (a, b) = (1, 2);\n  later + a + b\n}\n'],
      ["closures both spellings", 'fn f() -> i32 {\n  let g = fn(x) => x + 1;\n  let h = fn(x: i32) -> i32 {\n    x * 2\n  };\n  g(1) + h(2)\n}\n'],
      ["map set and bytes literals", 'fn f() -> i32 {\n  let m: Map[string, i32] = { "k": 1 };\n  let one: Set[i32] = { 5, };\n  let xs: Bytes = b"\\x00\\n";\n  m.get("k").unwrapOr(0) + one.len() + xs.len()\n}\n'],
      ["extern and const", 'extern "rho_clock" fn monotonicMs() -> f64;\nconst MAX_RETRY: i32 = 3;\nfn f() -> i32 {\n  MAX_RETRY\n}\n'],
      ["extern handle type and class", 'extern "dom" type Blob;\nextern "dom" class Window {\n  new(title: string);\n  fn open(self, title: string, w: f64) -> Pane;\n  static fn defaultTitle() -> string;\n  get title() -> string;\n  set title(value: string);\n}\n'],
      ["aggregate constants — literals, nesting and constant expressions", 'struct Range {\n  lo: i32,\n  hi: i32,\n}\nconst TABLE: Array[i32] = [1, 2, 3];\nconst SPAN: Range = Range { lo: 1, hi: 2 };\nconst PAIR: (i32, string) = (7, "tup");\nconst BASE: i32 = 21;\nconst TWICE: i32 = BASE * 2;\nfn f() -> i32 {\n  SPAN.lo + PAIR.0 + TWICE\n}\n'],
      ["comptime constant initializer", 'fn build(n: i32) -> Array[i32] {\n  let mut t: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < n {\n    t.push(i * i);\n    i += 1;\n  }\n  t\n}\nconst SQUARES: Array[i32] = comptime build(16);\nfn f() -> i32 {\n  SQUARES.len()\n}\n'],
      ["aliased import", 'import "std/hex" as hx;\nfn f() -> i32 {\n  hx.encode(Bytes.new(), false).len()\n}\n'],
      ["cfg target arms", '#[cfg(target(browser))]\nfn shim() -> i32 { 1 }\n#[cfg(not(target(browser)))]\nfn shim() -> i32 { 2 }\n#[cfg(target(node))]\nfn files() -> i32 { 3 }\nfn f() -> i32 {\n  shim() + files()\n}\n'],
      ["or and range patterns with guards", 'fn f(n: i32) -> string {\n  match n {\n    1 | 2 => "low",\n    3..=9 => "mid",\n    _ if n > 100 => "big",\n    _ => "other",\n  }\n}\n'],
      ["bracket index lists through impl Index", 'struct Grid {\n  cells: Array[i32],\n}\nimpl Index for Grid {\n  type Item = i32;\n  fn get(self, i: i32) -> i32 {\n    return self.cells[i];\n  }\n  fn get(self, i: i32, j: i32) -> i32 {\n    return self.cells[i] + self.cells[j];\n  }\n  fn set(mut self, i: i32, v: i32) {\n    self.cells[i] = v;\n  }\n  fn set(mut self, i: i32, j: i32, v: i32) {\n    self.cells[i] = v;\n  }\n}\nfn f() -> i32 {\n  let mut g = Grid { cells: [1, 2, 3, 4] };\n  g[0, 3] = 9;\n  g[1, 2] += 4;\n  g[0]\n}\n'],
      ["slices and for with index", 'fn f(v: Slice[i32]) -> i32 {\n  let s = v[1..3];\n  for i, x in s {\n    if x < 0 {\n      return i;\n    }\n  }\n  -1\n}\n'],
      ["range values with step, rev and len", 'fn f() -> i32 {\n  let r = 0..5;\n  let inc = 0..=5;\n  let stepped = r.step(2).rev();\n  let n = r.len();\n  let m = (0..=5).step(2).len();\n  n + m + stepped.len()\n}\n'],
      ["open slices", 'fn f(xs: Array[i32]) -> i32 {\n  let a = xs[..2];\n  let b = xs[1..];\n  let c = xs[..];\n  a.len() + b.len() + c.len()\n}\n'],
      ["range precedence — endpoints at the loosest level", 'fn f(n: i32) -> i32 {\n  let r = 0..n - 1;\n  for x in 0..n - 1 {\n    if x < 0 {\n      break;\n    }\n  }\n  r.len()\n}\n'],
      ["mut self receiver and default parameter", 'struct C {\n  n: i32,\n}\nimpl C {\n  pub fn bump(mut self, by: i32 = 1) -> C {\n    C { n: self.n + by }\n  }\n}\n'],
      ["fixed arrays and casts", 'fn f() -> i32 {\n  let grid: [i32; 4] = [1, 2, 3, 4];\n  grid.get(0).unwrapOr(0) as i64 as i32\n}\n'],
      ["const generics — parameters, constant arguments, dimensions", 'struct Mat[const R: i32, const C: i32] {\n  d: Array[f64],\n}\nconst SIZE: i32 = 4;\nfn sumTo[const N: i32](xs: [f64; N]) -> f64 {\n  let mut t = 0.0;\n  for x in xs {\n    t += x;\n  }\n  t\n}\next[const N: i32] Tile[N] {\n  fn tag(self) -> i32 {\n    N\n  }\n}\nimpl Mat[2, 3] {\n  fn dims(self) -> i32 {\n    self.rows()\n  }\n}\nfn f() -> i32 {\n  let grid: [f64; SIZE * 2] = [1.0; SIZE * 2];\n  let e = Mat[2, 3] { d: Array.new(6, 0.0) };\n  sumTo([3.0; N2]) + e.d[0] as i32\n}\nstruct Tile[const N: i32] {\n  v: i32,\n}\nconst N2: i32 = 2;\n'],
      ["fallible cast and try over it", 'fn f(s: string) -> i32 {\n  (s as? i32).unwrapOr(0) + s.charsCount() as? i32?\n}\n'],
      ["question operator", 'enum E {\n  Lost(string),\n}\nfn dig() -> Result[i32, E] {\n  Ok(1)\n}\nfn work() -> Result[i32, E] {\n  let n = dig()?;\n  Ok(n)\n}\n'],
      ["binary and 0x/0b literals with suffixes", 'fn f() -> i32 {\n  0xFFbyte as i32 + 0b1010 + 1_000_000i64 as i32\n}\n'],
      ["doc comments attach as nodes", '/// The doc line above a fn.\nfn f() -> i32 {\n  1\n}\n'],
      ["item attributes and module inner attribute", '#![requires(threads)]\n#[cfg(simd)]\nfn fast() -> i32 {\n  1\n}\n#[cfg(not(relaxed-simd))]\nfn mid() -> i32 {\n  2\n}\nstruct S {\n  n: i32,\n}\nimpl S {\n  #[requires(simd)]\n  pub fn n(self: S) -> i32 {\n    self.n\n  }\n}\n'],
      ["loop expression with break value", 'fn f() -> i32 {\n  let found = loop {\n    if true {\n      break 7;\n    }\n  };\n  loop {\n    break;\n  }\n  found\n}\n'],
      ["zip for over two sequences", 'fn f() -> i32 {\n  let mut acc = 0;\n  outer: for a, b in [1, 2], [10, 20] {\n    acc += a * b;\n  }\n  acc\n}\n'],
      ["raw triple-quoted strings", 'fn f() -> string {\n  let one = """a "b" c""";\n  let multi = """\n    {\n      "k": "v",\n      "re": "^\\\\d{3}$"\n    }\n    """;\n  let guarded = """a\\"""b""";\n  let tail = """abc\\"""";\n  one + multi + guarded + tail\n}\n'],
    ];
    const failures = [];
    for (const [name, source] of guards) {
      const tree = parser.parse(source);
      const errors = errorNodes(tree.rootNode);
      if (errors.length > 0) failures.push(`${name}: ${errors.slice(0, 3).join("; ")}`);
    }
    assert.equal(
      failures.length,
      0,
      `the grammar lost constructs rho has:\n${failures.join("\n")}`,
    );
  });
});
