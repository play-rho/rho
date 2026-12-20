import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compileProject, format, instantiateRho, rhoClockGroupFor } from "../packages/compiler/dist/src/index.js";

const SYNTAX_DIR = fileURLToPath(new URL("../tests/syntax/", import.meta.url));
const STD_DIR = fileURLToPath(new URL("../std/", import.meta.url));
const OVERVIEW = fileURLToPath(new URL("../spec/overview.md", import.meta.url));
const STYLE = fileURLToPath(new URL("../spec/style.md", import.meta.url));
const VERSIONS = fileURLToPath(new URL("../spec/versions.md", import.meta.url));
const ROADMAP = fileURLToPath(new URL("../spec/roadmap.md", import.meta.url));
const README = fileURLToPath(new URL("../README.md", import.meta.url));

/**
 * The syntax index (todo item 0): one small rho program per language
 * construct under `tests/syntax/`, each compiled, run and leak-checked by
 * this test, and each held against the prose that documents it. The three
 * laws, in the item's own words:
 *
 * (a) every index file compiles and runs through the real pipeline (its
 *     `std/test` suite answers 0, the run leaks nothing, the source is in
 *     canonical format) — a construct the language no longer carries fails
 *     here first, as a compile error;
 * (b) every file's keywords (the construct's spellings, carried by this
 *     inventory and named in the file's `// title:` line) must appear in the
 *     English spec (`spec/*.md`), and in README where the construct is
 *     showcased — deleting a construct from the docs turns the test red;
 * (c) every `###` heading of the overview's syntax sections (§2 Types, §3
 *     Statements, plus the §4 entries the language surface owns) must be
 *     covered by at least one index entry, and every section an entry names
 *     must still exist — adding documented syntax without an index entry
 *     turns the test red.
 *
 * Expectations live in this file and in the rho code's own checks, never in
 * a comment convention: the `// title:` line is display metadata whose
 * construct name this inventory echoes, exactly like the README's compiled
 * blocks are pinned by their markers in `tools/readme.test.mjs`.
 */

/**
 * The inventory: file → the keywords that name its construct. Keywords
 * match against backtick-stripped, whitespace-collapsed, lowercased text,
 * so a phrase the prose wraps across lines still matches. `spec` keywords
 * must appear in spec/overview.md, spec/style.md, spec/versions.md or
 * spec/roadmap.md. `readme` keywords must appear in README.md — set for the
 * constructs the README showcases in its fenced programs (keyed by the same
 * distinctive markers `tools/readme.test.mjs` pins) or names in its Status
 * summary. The first `spec` keyword is the primary: it must appear in the
 * file's `// title:` line, tying the title, the inventory and the spec
 * wording together. `sections` names the overview `###` headings the file
 * covers.
 */
const INDEX = [
  { file: "let-bindings.rho", spec: ["let mut", "shadows the earlier binding"], sections: [] },
  { file: "compound-assign.rho", spec: ["compound assignment"], readme: [], sections: [] },
  { file: "deferred-init.rho", spec: ["deferred initialization"], sections: [] },
  { file: "functions.rho", spec: ["recursion", "mandatory type annotations"], readme: ["recursion"], sections: [] },
  { file: "if-else.rho", spec: ["else if"], readme: ["fib(n - 1) + fib(n - 2)"], sections: [] },
  { file: "while.rho", spec: ["break", "continue"], sections: [] },
  { file: "for-ranges.rho", spec: ["a..b", "for x in a..b", "exact at the top of `i64`"], readme: ["for n in 1..5"], sections: [] },
  {
    file: "for-collections.rho",
    spec: ["map pairs", "for (k, v) in map", "walks the table's own slots", "decoded IN PLACE"],
    readme: ["(key, value)"],
    sections: [],
  },
  { file: "for-index.rho", spec: ["for i, v in items"], sections: [] },
  { file: "loop.rho", spec: ["divergence typing", "break value"], sections: ["`loop`"] },
  { file: "loop-labels.rho", spec: ["loop labels"], sections: [] },
  { file: "destructure-let.rho", spec: ["let (a, b) = t"], sections: [] },
  { file: "match.rho", spec: ["pattern", "pat if cond => body", "exhaustiveness"], sections: ["`match`"] },
  { file: "if-let.rho", spec: ["if let", "`if let` and `while let`"], readme: ["if let"], sections: ["`if let` and `while let`"] },
  { file: "while-let.rho", spec: ["while let"], readme: ["while let"], sections: ["`if let` and `while let`"] },
  {
    file: "int-literals.rho",
    spec: ["wrap window", "0xFFbyte", "-9223372036854775807i64 - 1"],
    readme: [],
    sections: ["Primitive types"],
  },
  { file: "primitive-types.rho", spec: ["unit"], sections: ["Primitive types"] },
  { file: "byte-type.rho", spec: ["byte", "masked to the low"], sections: ["Primitive types"] },
  {
    file: "floats.rho",
    spec: ["nearest()", "copysign(y)", "zeros order by sign"],
    readme: [],
    sections: ["Primitive types"],
  },
  {
    file: "float-bits.rho",
    spec: ["toBits()", "f64_from_bits(b)"],
    readme: [],
    sections: ["Primitive types"],
  },
  { file: "v128.rho", spec: ["SIMD", "f32x4Splat", "f32x4ExtractLane"], sections: ["SIMD vectors: `V128`"] },
  {
    file: "operators.rho",
    spec: ["short-circuit", "-7 / 2 is -3"],
    sections: ["Operators and precedence"],
  },
  {
    file: "casts.rho",
    spec: ["expr as Type", "truncate, saturate"],
    sections: ["Casts: `expr as Type`"],
  },
  {
    file: "casts-char-string.rho",
    spec: ["char -> string", "'x' as string", "s += c"],
    sections: ["Casts: `expr as Type`"],
  },
  {
    file: "operator-overload.rho",
    spec: ["operator overloading", "impl Add for Vec2", "cmp(self, other: T) -> i32"],
    readme: ["impl Add for Vec2"],
    sections: ["Operator overloading"],
  },
  {
    file: "structs.rho",
    spec: ["structs", "struct Name { field: T }", "struct Name[T]"],
    readme: ["struct Circle"],
    sections: ["Composite types"],
  },
  { file: "struct-update.rho", spec: ["..base", "pun"], readme: [], sections: ["Composite types"] },
  {
    file: "enums.rho",
    spec: ["enums", "enum Tree[T]", "recursive"],
    readme: ["Tree.Fork(left, value, right)"],
    sections: ["Composite types"],
  },
  {
    file: "tuples.rho",
    spec: ["tuples", "t.1.0", "no single-element tuples"],
    readme: ['(3, "wasm")'],
    sections: ["Composite types"],
  },
  {
    file: "traits.rho",
    spec: ["traits", "impl Name for Type", "devirtualizes"],
    readme: ["impl Shape for Circle"],
    sections: ["Composite types"],
  },
  {
    file: "trait-bounds.rho",
    spec: ["trait bounds", "fn draw[T: Shape](x: T)", "struct Box[T: Draw]"],
    readme: ["fn draw[T: Shape](s: T) -> i32"],
    sections: ["Composite types"],
  },
  {
    file: "dyn-trait.rho",
    spec: ["dyn Trait", "downcasting", "vtable"],
    readme: ["Array[dyn Shape]"],
    sections: ["Dynamic dispatch: `dyn Trait`"],
  },
  { file: "weak.rho", spec: ["weak", "weak[T]", "weak_upgrade"], readme: ["weak[T]"], sections: ["Composite types"] },
  {
    file: "generics.rho",
    spec: ["generics", "fn id[T](x: T) -> T", "impl Name[T] { ... }", "monomorphic self-recursion"],
    readme: ["generic types and functions"],
    sections: ["Generics", "Composite types"],
  },
  {
    file: "generics-call-type-args.rho",
    spec: ["id[i32](5)", "Map.new[string, i32]()", "Result.Err[i32, string](e)"],
    readme: ["id[i32](5)"],
    sections: ["Generics"],
  },
  { file: "overloads.rho", spec: ["overload", "overload set"], sections: ["Function overloads"] },
  { file: "defaults.rho", spec: ["default parameter values", "= expr"], sections: ["Default parameter values"] },
  {
    file: "closures.rho",
    spec: ["captures", "captures are by value", "shared cell"],
    readme: ["fn(x: i32) -> i32 { x + 1 }"],
    sections: ["Closures and function values"],
  },
  {
    file: "closures-light.rho",
    spec: ["fn(a, b) => expr"],
    sections: ["Closures and function values"],
  },
  {
    file: "method-values.rho",
    spec: ["method value", "bare function name"],
    sections: ["Closures and function values"],
  },
  {
    file: "option-result.rho",
    spec: ["option", "Some(T) or None", "Ok(T) or Err(E)"],
    readme: ["Result.Err"],
    sections: ["Built-in generic and collection types"],
  },
  {
    file: "option-methods.rho",
    spec: ["unwrapOr(fallback)", "andThen(f)", "mapErr(f)"],
    readme: ["unwrapOr"],
    sections: ["Built-in generic and collection types"],
  },
  {
    file: "question-operator.rho",
    spec: ["?", "to return the failure"],
    readme: ["`?`"],
    sections: ["Built-in generic and collection types"],
  },
  {
    file: "from-conversion.rho",
    spec: ["impl From", "impl From[E] for F"],
    sections: ["Built-in generic and collection types"],
  },
  {
    file: "arrays.rho",
    spec: ["array", "insert(at, v)", "removeAt(at)", "first()/last()"],
    readme: [],
    sections: ["Built-in generic and collection types"],
  },
  {
    file: "maps.rho",
    spec: ["map", "getOr(key, fallback)", "hash table (FNV-1a"],
    readme: ["for (name, price) in prices"],
    sections: ["Built-in generic and collection types"],
  },
  { file: "sets.rho", spec: ["set", "Set[T]"], sections: ["Built-in generic and collection types"] },
  { file: "bytes.rho", spec: ["growable byte buffer"], sections: ["Built-in generic and collection types"] },
  {
    file: "collection-literals.rho",
    spec: ["collection literals", "trailing comma", "The empty `{}` is the empty map"],
    sections: ["Collection literals and constructor sugar"],
  },
  {
    file: "constructor-sugar.rho",
    spec: ["constructor sugar", "Array.new()", "Bytes.new(n)"],
    readme: [],
    sections: ["Collection literals and constructor sugar"],
  },
  {
    file: "indexing.rho",
    spec: ["a[i] = v", "indexed place"],
    sections: ["Indexing sugar"],
  },
  {
    file: "get-unchecked.rho",
    spec: ["getUnchecked"],
    readme: ["getUnchecked"],
    sections: ["Indexing sugar"],
  },
  {
    file: "value-struct.rho",
    spec: ["value struct"],
    readme: ["value struct"],
    sections: ["Value types: `value struct`"],
  },
  {
    file: "fixed-arrays.rho",
    spec: ["[T; N]", "compile-time integer literal"],
    readme: ["[T; N]"],
    sections: ["Fixed-size arrays: `[T; N]`"],
  },
  {
    file: "slices.rho",
    spec: ["slice", "Slice[T]", "xs[start..end]"],
    readme: ["Slice[T]"],
    sections: ["Slices"],
  },
  {
    file: "slice-field-paths.rho",
    spec: ["paths", "field-path", "freeze"],
    sections: ["Slices"],
  },
  {
    file: "inline-enums.rho",
    spec: ["inline enums", "two-layout law", "inline enum"],
    readme: [],
    sections: ["Inline enums: the two-layout law"],
  },
  {
    file: "mut-self.rho",
    spec: ["mut self", "fn bump(mut self)"],
    readme: ["mut self"],
    sections: ["Mutating methods: `mut self`"],
  },
  {
    file: "mutability.rho",
    spec: ["one mutability law", "for mut", "mut xs"],
    sections: ["The one mutability law"],
  },
  {
    file: "drop.rho",
    spec: ["impl Drop for S", "fn drop(mut self)", "strong count reaches zero", "before the memory returns to the free list", "reverse declaration order"],
    readme: [],
    sections: ["The drop hook: `impl Drop`"],
  },
  {
    file: "strings.rho",
    spec: ["strings", "charsCount()", "charAt(i)"],
    sections: ["Strings"],
  },
  {
    file: "string-escapes.rho",
    spec: ["string", "\\xNN", "\\u{...}"],
    sections: ["Strings"],
  },
  {
    file: "interpolation.rho",
    spec: ["interpolation", "${expr}", "depth-counted"],
    readme: ['println("${n} x ${n} = ${n * n}")'],
    sections: ["Strings"],
  },
  {
    file: "format-specs.rho",
    spec: ["format specs", "${expr:spec}", "42:08 is 00000042"],
    readme: ['"${x:.2}"'],
    sections: ["Strings"],
  },
  {
    file: "printing.rho",
    spec: ["eprintln"],
    readme: ["fd_write"],
    sections: ["Printing"],
  },
  {
    file: "show-trait.rho",
    spec: ["show", "trait Show { fn show(self) -> string; }"],
    readme: ["Show"],
    sections: ["Printing"],
  },
  { file: "const.rho", spec: ["const NAME: T = EXPR"], sections: ["Top-level constants"] },
  {
    file: "imports.rho",
    spec: ["imports", "method-call sugar", "circular import"],
    readme: ["import \"vector.rho\";"],
    sections: ["Imports and multi-file programs"],
  },
  {
    file: "imports-std.rho",
    spec: ["std", "import \"std/json\";"],
    readme: ["import \"std/json\";"],
    sections: ["Imports and multi-file programs"],
  },
  { file: "pub.rho", spec: ["pub", "pub fn"], sections: [] },
];

/** §4 headings the example-project and doc tests own, not the syntax index. */
const EXEMPT_SECTIONS = new Map([
  ["Path dependencies", "covered by the example projects' manifests (tools/examples.test.mjs projects leg)"],
  ["npm dependencies", "covered by the publish/package tests, not a single-file construct"],
  ["Tests", "this whole index leg IS the Tests section's law: every file here is a *.rho suite judged by its exit status"],
  ["Documentation", "covered by tools/doc-examples.test.mjs over std's /// runs"],
  ["Debug builds", "a build mode, not a construct — the index compiles every file in the default (release) build, and the debug laws (overflow traps, the located records) are pinned by tools/debug-overflow.test.mjs and the trap/stack-budget probes"],
  ["The leak report and the cycle lint", "tooling, not a construct — the side table's laws are pinned end-to-end by the compiler's alloc-log suite and the alloclog/ claimcheck probes (including the byte-identical off build), the W0207 fire/silence laws by the compiler's cycle-lint suite, and the host histogram by the CLI's leak-report suite"],
]);

/** Backtick-stripped, whitespace-collapsed, lowercased text for prose search. */
function normalized(text) {
  return text.replace(/[`]/g, "").replace(/\s+/g, " ").toLowerCase();
}

/** The same normalization on one keyword, so both sides strip the markup. */
function normKeyword(keyword) {
  return normalized(keyword);
}

const SPEC_TEXT = [readFileSync(OVERVIEW, "utf8"), readFileSync(STYLE, "utf8"), readFileSync(VERSIONS, "utf8"), readFileSync(ROADMAP, "utf8")]
  .map(normalized)
  .join("\n");
const README_TEXT = normalized(readFileSync(README, "utf8"));

/** The `// title:` line's text, or null. */
function titleOf(source) {
  const match = /^\/\/ title: (.*)$/m.exec(source);
  return match === null ? null : match[1].trim();
}

function listIndexFiles() {
  return readdirSync(SYNTAX_DIR)
    .filter((name) => name.endsWith(".rho"))
    .sort();
}

/**
 * The disk resolver the CLI compiles with: an import path as written,
 * resolved against the importing file's directory; null when unread. The
 * module fixtures under tests/syntax/modules/ answer this way, and the
 * builtin `std` dependency answers `import "std/…";` for every file.
 */
function resolveImport(path, importingFile) {
  try {
    return readFileSync(resolve(resolve(importingFile, ".."), path), "utf8");
  } catch {
    return null;
  }
}

async function runFile(file) {
  const source = readFileSync(join(SYNTAX_DIR, file), "utf8");
  const compiled = compileProject(source, {
    path: join(SYNTAX_DIR, file),
    resolve: resolveImport,
    scopes: [{ dir: SYNTAX_DIR.replace(/[/\\]+$/, ""), dependencies: [{ name: "std", root: STD_DIR.replace(/[/\\]+$/, "") }] }],
  });
  assert.equal(
    compiled.result.ok,
    true,
    `compile failed:\n${compiled.result.diagnostics.map((d) => `${d.severity}: ${d.message}`).join("\n")}`,
  );
  // The host plays the CLI: the builtin rho_clock group binds when the wasm
  // declares it, stdin reads end of input, stdout goes nowhere — the suites
  // print their own report lines.
  const clock = rhoClockGroupFor(compiled.result.wasm);
  const opts = clock === undefined ? undefined : { imports: clock };
  const instance = await instantiateRho(compiled.result.wasm.slice(), () => {}, () => null, opts);
  const result = instance.exports.main();
  const live = instance.exports.__rho_live_objects();
  return { source, result, live, exports: instance.exports };
}

/** The overview's `###` headings inside one `## N.` section, in order. */
function headingsOf(markdown, sectionNumber) {
  const start = markdown.indexOf(`## ${sectionNumber}.`);
  assert.ok(start !== -1, `spec/overview.md carries a section ${sectionNumber}`);
  const rest = markdown.slice(start + `## ${sectionNumber}.`.length);
  const next = rest.search(/^## \d+\./m);
  const body = next === -1 ? rest : rest.slice(0, next);
  return [...body.matchAll(/^### (.+)$/gm)].map((m) => m[1].trim());
}

describe("syntax index (tests/syntax/*.rho)", () => {
  const files = listIndexFiles();
  const byFile = new Map(INDEX.map((entry) => [entry.file, entry]));

  it("has an index of the language's constructs to run", () => {
    assert.ok(files.length >= 40, `expected the syntax index files, found ${files.length}`);
  });

  it("carries exactly one index entry per file, in both directions", () => {
    const missingEntry = files.filter((file) => !byFile.has(file));
    const missingFile = INDEX.filter((entry) => !files.includes(entry.file)).map((entry) => entry.file);
    assert.deepEqual(
      missingEntry,
      [],
      `index files with no inventory entry (add one — the entry is where the construct's keywords live): ${missingEntry.join(", ")}`,
    );
    assert.deepEqual(missingFile, [], `inventory entries whose file is gone: ${missingFile.join(", ")}`);
  });

  it("titles every file exactly once with its construct's name", () => {
    const titles = new Map();
    for (const file of files) {
      const title = titleOf(readFileSync(join(SYNTAX_DIR, file), "utf8"));
      assert.ok(title !== null, `${file}: missing '// title:' header line`);
      assert.ok(!titles.has(title), `duplicate index title '${title}' (${file} and ${titles.get(title)})`);
      titles.set(title, file);
      const entry = byFile.get(file);
      const primary = entry.spec[0].toLowerCase();
      assert.ok(
        title.toLowerCase().includes(primary),
        `${file}: the title must name the construct its inventory entry checks ('${entry.spec[0]}') — the title is the index's display row`,
      );
    }
  });

  it("documents every entry's keywords in the spec", () => {
    const failures = [];
    for (const entry of INDEX) {
      for (const keyword of entry.spec) {
        if (!SPEC_TEXT.includes(normKeyword(keyword))) {
          failures.push(`${entry.file}: keyword '${keyword}' appears in no spec/*.md — the construct's documentation moved or vanished`);
        }
      }
    }
    assert.deepEqual(failures, []);
  });

  it("keeps the README showcasing every entry marked for it", () => {
    const failures = [];
    for (const entry of INDEX) {
      for (const keyword of entry.readme ?? []) {
        if (!README_TEXT.includes(normKeyword(keyword))) {
          failures.push(`${entry.file}: README no longer carries '${keyword}' — the showcased construct or the Status summary lost its mention`);
        }
      }
    }
    assert.deepEqual(failures, []);
  });

  it("covers every documented syntax section of the overview with an index entry", () => {
    const markdown = readFileSync(OVERVIEW, "utf8");
    const covered = new Set(INDEX.flatMap((entry) => entry.sections));
    const failures = [];
    for (const section of [2, 3]) {
      for (const heading of headingsOf(markdown, section)) {
        if (!covered.has(heading)) {
          failures.push(`overview §${section} documents '${heading}' with no index entry — add tests/syntax coverage and inventory it`);
        }
      }
    }
    for (const heading of headingsOf(markdown, 4)) {
      if (!covered.has(heading) && !EXEMPT_SECTIONS.has(heading)) {
        failures.push(
          `overview §4 documents '${heading}' with no index entry — cover it or exempt it with a reason (the exempt set is the law, not a habit)`,
        );
      }
    }
    assert.deepEqual(failures, []);
  });

  it("maps every entry's section to a heading the overview still carries", () => {
    const markdown = readFileSync(OVERVIEW, "utf8");
    const present = new Set([2, 3, 4].flatMap((n) => headingsOf(markdown, n)));
    const failures = [];
    for (const entry of INDEX) {
      for (const heading of entry.sections) {
        if (!present.has(heading) && !EXEMPT_SECTIONS.has(heading)) {
          failures.push(`${entry.file}: section '${heading}' exists in no overview heading — the construct's section moved or was deleted`);
        }
      }
    }
    for (const heading of EXEMPT_SECTIONS.keys()) {
      if (!present.has(heading)) {
        failures.push(`exempt section '${heading}' is no longer an overview heading — drop the exemption`);
      }
    }
    assert.deepEqual(failures, []);
  });

  for (const entry of INDEX) {
    it(`${entry.file}: every check passes, leaks nothing, is formatter-clean`, async () => {
      const { source, result, live, exports } = await runFile(entry.file);
      assert.equal(result, 0, `${entry.file}: test.exitCode must be 0 — a check failed`);
      assert.equal(live, 0, "__rho_live_objects() must be 0 after main() returns");
      assert.equal(format(source), source, `${entry.file}: index files must be in canonical format`);
      // The pub law's export half: a root file's `pub fn` is a host export.
      if (entry.file === "pub.rho") {
        assert.equal(typeof exports.visible, "function", "the root file's `pub fn visible` must be a wasm export");
      }
    });
  }
});
