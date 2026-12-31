// Seeded compiler fuzz for rho — the tool AGENTS.md promises.
//
// Strategies, all driven by one seeded PRNG so every run is reproducible:
//   gen     grammar-generated programs (compilable or cleanly rejected).
//           Weighted shapes: the classic soup plus one focused generator per
//           surface the soup never touched — match (payload variants,
//           guards, or/range/wildcard arms), generics [T] over two
//           instantiations, weak_new/weak_upgrade on structs, Bytes
//           push/get/len with the byte masking law, closures capturing heap
//           values (string/array by reference, struct by move, `let mut` as
//           a shared cell), string `+`/`+=` build-up loops, numeric `as`
//           casts (truncate/saturate/clamp/wrap laws), and `?` on Result
//           chains, char literals/escapes/astral code points, `pub fn`
//           exports over boundary types (each fn carrying one of the
//           attribute grammar's export spellings — bare, quoted rename,
//           worker, the comma form — and occasionally a doc run above the
//           mark; the classic soup decorates its decls with the cfg family
//           and the module header's #![requires(simd)]), tuple
//           destructuring and tuple
//           match arms, and interpolation edge shapes (a close brace, a
//           char, a block expr, literal braces), collection literals
//           (`[a, b]`, `{k: v}`, `{a, b,}` with dedup and the one-element
//           trailing comma, `[]` under an annotation, the Type.new() sugar
//           with a Bytes.new(n) count, statement-leading brace blocks and
//           block-with-tail), deferred initialization (`let x: T;` — the
//           join, loop-body and returning-branch assignment shapes the
//           definite-assignment rules accept, heap-typed null slots and a
//           post-assignment closure capture), loop labels (break/continue
//           on a named outer loop from any depth, sibling loops sharing a
//           name), function overload sets (arity, exact-type, cast-steered
//           and literal-re-inference resolution, each call pinned to the
//           member it must resolve to), and the bounds pass's
//           provable loop shapes — condition-length reads
//           (`while k < a.len()`, the body reading exactly that array and
//           changing no length), descending walks (`let mut j = a.len() - 1;
//           while j >= 0 { ...; j -= 1 }`), for-range over a length — in
//           .get/.set and a[i]/a[i]=v sugar over Array[i32] and Bytes, each
//           emitted with a JS mirror of the loop semantics, alongside the
//           shapes that must be REFUSED (a push in a condition-length body,
//           a rebound walked array, a skipped step) so the elision
//           differential keeps both sides honest — plus the deepened
//           new-surface shapes: `if let`/`else if let` chains (refutable
//           struct, tuple, nested and charAt patterns), `while let`
//           (Option drains, labeled charAt walks, a labeled for carrying a
//           while let that breaks the outer label), `main -> Result[T, E]`
//           as one `?` chain (helpers, a loop of `?`, an `if let Ok` tail),
//           the Option/Result builtin method chains (isSome/isOk/unwrapOr/
//           map over a closure or a first-class fn/mapErr/andThen), struct
//           update (`P { x: 7, ..base }` subsets, base-only copies, a base
//           as call, the copy law under a later base write, the generic
//           spellings), `c as string` + `s += c` UTF-8 byte laws, and
//           math.pi()/e() through a std import (comparisons, truncation
//           folds, exact sqrt/pow) — plus the cov8 shapes: interpolation
//           format specs (`${v:+8.2}` — the knob grammar under
//           std/fmt.Spec's law, each site's exact bytes pinned by a
//           differential-validated mirror), the `loop` construct (plain,
//           labeled, continue-on-label, the diverging tail a checker proves,
//           nested in a for), slice views beyond the first window (computed
//           bounds, Bytes roots, re-slice chains, Slice[T] parameters, the
//           kernel per-iteration re-slice idiom), and the std call surface
//           (sort.byCmp/sortBy/binarySearch/fill/retain over light
//           closures, plus the arrays/iter/text combinators — one focused
//           generator per draw, mirror-checked) — plus the cov9 families:
//           value structs and `[T; N]` fixed arrays (the data-layout trio's
//           other two ships: inline storage, independent copies, churn
//           loops, unrolled iteration, `toArray()`), `dyn` trait objects
//           through closures (captured, passed, returned, per-iteration),
//           method-call sugar resolving over imported std (both spellings
//           in one program; the two-unit ambiguity kept as a clean
//           rejection), slice aliasing across a call boundary (a helper
//           writes through a view, the caller reads live through the same
//           view and its re-slices), and dependency-scoped multi-file
//           projects (a `[dependencies]` root routing `name/…` imports
//           into a vendor tree whose own manifest table routes deeper),
//           the fallible `as?` conversions (`impl TryFrom[S] for T`
//           answers the Result, `impl From[S] for T` serves the plain
//           `as`, both Result arms observed), the constant family
//           (scalar constant expressions, aggregate constants of every
//           shape, `const NAME: T = comptime f(args);` evaluated at
//           compile time), and the `for a, b in xs, ys` zip form (plain,
//           labeled, mixed string/array, a slice root beside a sibling
//           array) — plus the combination families, the surfaces only
//           compositions reach: value slices through generic functions
//           beside `Slice[dyn Trait]` views (window/firstOf/foldAt over
//           i32, string and a value struct, an indexed for and an element
//           method call through the trait-object view), the threads tier's
//           cfg(threads)/cfg(not(threads)) dual-arm file with the
//           attribute marks stacked beside it (export(worker) on the
//           dropped pub worker, repr(packed) on the struct the kept arm
//           reads, a doc run, a second cfg(target) pair) and the const
//           pool read from both arms, and the mixed nests (a match per
//           element in a while walk, a while-let drain inside one arm, an
//           if / else-if-let charAt chain inside another, a second match
//           with a const-reading guard and an if-let inside a tuple
//           match's arm) — plus the grammar-widening families (the round-3
//           note's parked pair): the okOr bridge (`opt.okOr(err)` answered
//           through matches, unwrapOr and isErr, its `?` composition inside
//           a `-> Result[..]` fn — the cross-kind lift a bare Option `?`
//           cannot take — beside the same-kind Option `?`, receivers from
//           literals, typed locals, Map.get and helper answers), and the
//           offset-window loops (element sites riding `base + counter` over
//           a loop-invariant constant, param-fed local or length-read local,
//           beside the plain `arr[counter]` form, over Array and Bytes —
//           maps, the exact-order reduction, the in-place RMW and the
//           aliased two-array call; fixed-array receivers stay undrawn,
//           their dispatch admission being the exact counter)
//   expr    pure i32 expression programs with an exact JS oracle (finds
//           miscompiles, not just crashes)
//   mut     token-level mutations of examples/ + demo/ sources — one draw in
//           six is STRUCTURAL, aimed inside the new constructs (swap slice
//           or range bounds, drop or junk a format-spec knob, close a brace
//           after a closure arrow, insert a `break` operand, flip `mut
//           self`), and the token pool carries the cov8 spellings (.., ..=,
//           =>, loop/break/continue, spec texts)
//   stress  deep nesting / wide declarations / long chains, size-bounded —
//           the if-let shapes included (a deep if-let nest, a wide
//           else-if-let chain, a labeled while-let nest) and a labeled
//           `loop` nest whose innermost breaks the outermost label
//   multi   generated multi-file import graphs through compileProject —
//           one project in three carries Option/Result in struct fields and
//           enum payloads of BOTH units with bare and qualified builtin
//           ctor spellings mixed (the bare-ctor gate shape, shadow user
//           variants included), and one in five (cov8) is a lib module
//           importing the new std units (arrays/iter/text/sort) with main
//           calling the std surface across the module boundary, and one in
//           eight (cov9) is a dependency-scoped project: a `[dependencies]`
//           vendor tree whose own manifest routes a deeper dependency, the
//           scopes the host hands compileProject
//   extern  programs with `extern "env"` declarations plus a matching host
//           import table, so the module actually instantiates and runs (the
//           only mode that generates host imports; every other program
//           stays host-free)
//   inflate seeded mutation of real zlib/gzip/raw streams: compress a
//           generated payload with Node's zlib, damage the bytes, and feed
//           the result to std/inflate inside a generated one-call driver —
//           the only mode that exercises a std unit's runtime against
//           random data (see its own oracle below)
//   surface multi-file projects over the build surfaces: the threads tier
//           on and off around a cfg dual-arm module, the reserved core/raw
//           import from user code, the interception decoys (a local file
//           and a vendored route named core), the oom hook/trap pair, each
//           with a JS mirror of the value the build must produce
//   manifest valid-but-weird rho.toml texts and byte/token mutations of
//           them, laid out under a fresh temp directory — the loader's
//           every refusal a ManifestError with a complete (syntax errors:
//           positioned) message, its every answer a Manifest whose fields
//           obey their law, the scope walk and the publication projection
//           never throwing anything else, and the CLI loader agreeing with
//           the resolver's authoring reader on the shared tables' accept
//           set
//   supply  the parsed-module supply, driven the way the language server
//           drives it: harvested entries replay byte- and behavior-
//           identically, validation catches (a moved text, a foreign
//           vocabulary) miss into the fresh parse, and plausible lies
//           (a foreign AST, poisoned diagnostics) never throw and never
//           break the produced module's run
//   routes  manifest/resolver shapes the valid-but-weird manifest family
//           never draws: `[package].source` roots at every law's edge
//           (valid spellings beside a missing root, a root that names a
//           file, absolute and `..`-climbing spellings) and
//           `[dependencies]` tables at theirs (path deps inside the
//           project and every refusing shape — missing, a file, the
//           project itself, climbs; the route/package and npm spellings;
//           two routes at one npm package with conflicting ranges; two
//           spellings whose routes collide; `std` in every mood; a
//           duplicate TOML key) — the pipeline either succeeds or refuses
//           with the pointed law named, and a compile through the answered
//           scopes never loads a file the declared routes do not account
//           for (an undeclared route never resolves)
//   fmtgen  the formatter contract over the grammar-generated corpus with
//           comments the generators never place: whole-line, trailing,
//           doc-run, block-comment and between-tokens insertions at every
//           line boundary of a fresh genProgram draw — fmt∘fmt
//           idempotence, the never-lose-a-comment count, the AST equality,
//           and (for plain whole-line insertions) the parse itself must
//           survive every placement
//   smap    the sourcemap laws over compiled programs: the map is v3,
//           single-line, its decoded mappings ascend by module byte offset
//           inside the emitted wasm, every source names a file the compile
//           loaded with the verbatim text embedded, each mapping's
//           line/column resolves back to its own file's text (never a
//           neighbor's), the embedded spelling's section decodes to the
//           same document, and — over projects every file of which keeps a
//           statement — the map's file set equals the compiled unit set
// Oracles, applied to every strategy:
//   - the compiler never throws an undiagnosed error (any throw is a bug)
//   - every diagnostic obeys the span law: 0 <= start <= end <= len
//   - compiled programs: run twice, identical stdout and main() result,
//     no leaked objects at exit, no OOM (bounded programs only)
//   - bounds-shape gen programs carry two extra pins: main() must equal the
//     generator's JS mirror of the loop semantics (i32 wrap included), and
//     the compiled element accesses must show exactly the expected elision
//     verdict — every site renamed to *_unchecked, none, or exactly the
//     provable loops' sites in the mixed programs
//   - formatter invariants on anything that parses: fmt output parses,
//     fmt∘fmt is idempotent, no comment is ever lost, and when the printer
//     cannot place a comment formatResult returns the source untouched
//   - formatter semantics: when a program actually ran, the formatted text
//     is compiled and run too and must print the same stdout and return the
//     same main() value (skips counted honestly in the summary)
//   - formatter AST equality: for every parseable program, the formatted
//     text re-parses to the same AST up to spans — the run-based oracle's
//     skips never leave a structural change unobserved
//   - inflate mode's own oracle: a damaged stream never traps, never leaks,
//     answers only the unit's documented error tags, and when rho accepts
//     the stream Node's zlib must accept it too with the identical output
//     length and CRC-32 (rho may reject what Node accepts — the trailing-
//     data strictness is documented — the reverse would be a decoder bug)
//
// Usage: node tools/fuzz.mjs [--seeds N] [--start S] [--mode MODE] [--quiet]
//        [--emit-rate N] — generate N gen programs + N multi projects and
//        print each tracked surface's emission rate per 1000 (no compilation)
//        [--run-mib N] — per-child resident-memory ceiling in MiB (default
//        2048, the 2 GiB law) [--run-seconds S] — per-child wall timeout
//        (default 30; mut keeps its own 1.2 s) [--log FILE] — append the
//        per-seed resume boundary and quarantine notices to FILE
// Any violation is written to tools/fuzz-fail/ with the seed and mode, and
// the process exits 1.
//
// Every executable program a seed draws runs in its own child process under
// the memory watchdog (tools/memwatch.py — override the path with
// RHO_MEMWATCH; the run refuses to start unbounded when it is missing,
// exiting 125). The watchdog wraps each child in a hard per-process
// resident-memory budget and a wall timeout, so the one thing the
// generators cannot bound by construction — native memory inside V8's lazy
// compilation of a huge generated function — costs the child its budget,
// never the campaign its window. A breached seed is QUARANTINED, not
// abandoned as an ordinary trap or engine boundary: the record lands in
// tools/fuzz-quarantine/<mode>-<seed>.json with the seed, mode, generator
// kind, observed peak and a replay hint, and the window moves on to the
// next seed — a memory kill is never retried or re-entered. The resume
// boundary is logged per seed BEFORE the generated program is entered
// (`seed N started (mode=M)`; stdout unless --quiet, always to --log), so
// a supervisor resuming an interrupted window resumes AFTER the last
// started seed and never re-runs the failing draw. A seed counts as
// executed only when its run completed under the child budget — a compile
// alone, an instantiation alone or a killed child never counts clean. The
// window's exit status stays tied to the compiler's verdicts: a quarantine
// is the containment working and is named in the summary and in the
// records, not reded on top — a watchdog red would make every ordinary
// full-mix window red until the underlying engine class is cured, hiding
// the compiler's own failures behind the fence. The watchdog is the runner
// the compile pipeline itself; the harness must still be launched under
// it (the lane rule), which bounds the in-thread compile the same way.
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import childProcess from "node:child_process";
import zlib from "node:zlib";
import os from "node:os";
import { basename, join, dirname } from "node:path";
import { unitComposite } from "./package-catalog.mjs";
import { fileURLToPath } from "node:url";
import {
  compile,
  check,
  parse,
  formatResult,
  instantiateRho,
  compileProject,
} from "../packages/compiler/dist/src/index.js";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..");
const failDir = join(here, "fuzz-fail");

// ---------- PRNG ----------
function mulberry32(seed) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class R {
  constructor(seed) {
    this.next = mulberry32(seed);
  }
  f() {
    return this.next();
  }
  int(lo, hi) {
    return lo + Math.floor(this.next() * (hi - lo + 1));
  }
  pick(arr) {
    return arr[Math.floor(this.next() * arr.length)];
  }
  chance(p) {
    return this.next() < p;
  }
  shuffle(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(this.next() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }
}

// ---------- grammar generation ----------
// Generates programs that are *shaped* like rho but not guaranteed valid.
// The oracle only needs: no crash, diagnostics sane, and for compilable
// programs determinism + leak-freedom.
const TYPES = ["i32", "i64", "f64", "bool", "string", "byte", "char"];
const LITERALS = ["0", "1", "7", "-3", "42", "255", "0xFF", "1.5", "-2.0", "true", "false",
  '"hi"', '""', '"a${1+2}b"', "'x'", "'\\n'", "200byte", "0x10i64",
  // interpolation format specs (`${expr:spec}`): well-formed knob spellings
  // plus the malformed shapes the parser must refuse with a pointed E0100
  // (never a throw) — the grammar and the mutation corpus both exercise them
  // once show-trait sits in the corpus.
  '"${1+2:.2}"', '"${255:x} ${255:X} ${255:o} ${255:b}"', '"${7:08}"', '"${7:<6}"',
  '"${7:+5}"', '"hi${s:5}"', '"${1:z}"', '"${1:}"', '"${1:3<}"', '"${1:.}"'];

function genExpr(r, depth) {
  if (depth <= 0 || r.chance(0.35)) {
    return r.chance(0.5) ? r.pick(LITERALS) : `x${r.int(0, 3)}`;
  }
  switch (r.int(0, 11)) {
    case 0: return `(${genExpr(r, depth - 1)} + ${genExpr(r, depth - 1)})`;
    case 1: return `(${genExpr(r, depth - 1)} - ${genExpr(r, depth - 1)})`;
    case 2: return `(${genExpr(r, depth - 1)} * ${genExpr(r, depth - 1)})`;
    case 3: return `(${genExpr(r, depth - 1)} == ${genExpr(r, depth - 1)})`;
    case 4: return `(${genExpr(r, depth - 1)} < ${genExpr(r, depth - 1)})`;
    case 5: return `(${genExpr(r, depth - 1)} & ${genExpr(r, depth - 1)})`;
    case 6: return `(${genExpr(r, depth - 1)} | ${genExpr(r, depth - 1)})`;
    case 7: return `(-${genExpr(r, depth - 1)})`;
    case 8: return `(if ${genExpr(r, depth - 1)} { ${genExpr(r, depth - 1)} } else { ${genExpr(r, depth - 1)} })`;
    case 9: return `s${r.int(0, 1)}.len()`;
    case 10: return `${r.pick(["a", "m", "s0"])}${r.pick(["", ".len()", "[0]"])}`;
    default: return `${genExpr(r, depth - 1)} ${r.pick(["<", "&&", "||", "+"])} ${genExpr(r, depth - 1)}`;
  }
}

function genStmt(r, depth, indent) {
  const pad = "  ".repeat(indent);
  if (depth <= 0) return `${pad}let v${r.int(0, 5)} = ${genExpr(r, 1)};\n`;
  switch (r.int(0, 8)) {
    case 0: return `${pad}let x${r.int(0, 9)} = ${genExpr(r, 2)};\n`;
    case 1: return `${pad}let mut m${r.int(0, 5)} = ${genExpr(r, 2)};\n`;
    case 2: return `${pad}if ${genExpr(r, 2)} {\n${genStmt(r, depth - 1, indent + 1)}${pad}}\n`;
    case 3: return `${pad}if ${genExpr(r, 2)} {\n${genStmt(r, depth - 1, indent + 1)}${pad}} else {\n${genStmt(r, depth - 1, indent + 1)}${pad}}\n`;
    case 4: return `${pad}while x0 < 3 {\n${pad}  x0 = x0 + 1;\n${pad}}\n`;
    case 5: return `${pad}m${r.int(0, 5)} += ${r.int(1, 9)};\n`;
    case 6: return `${pad}println(${genExpr(r, 1)});\n`;
    // Statement-position paren/bracket lines: a leading `(` or `[` always
    // begins a fresh statement, never a postfix glued onto a preceding
    // block-like value (the parser's stmt-head law). The values are
    // discarded; x0 is in scope everywhere genStmt runs.
    case 7: return `${pad}(x0 + ${r.int(1, 9)});\n`;
    default: return r.chance(0.5) ? `${pad}[${r.int(0, 9)}, ${r.int(0, 9)}];\n` : `${pad}let _ = ${genExpr(r, 2)};\n`;
  }
}

// The classic soup: the historical gen shape, kept as-is except for one
// spelling fix (Set.add, not Set.insert — the checker only knows `add`).
function genClassicProgram(r) {
  let s = "";
  // Optional struct and enum decls. The attribute decoration rides the
  // decls the oracle can see: `helper` is called by nothing, so the dropping
  // cfg forms cannot break it; P is constructed by main in some shapes, so
  // only predicates the default build answers may decorate it.
  if (r.chance(0.4)) s += genAttrLines(r, "struct") + `struct P {\n  x: i32,\n  y: i32\n}\n`;
  if (r.chance(0.3)) s += genAttrLines(r, "enum") + `enum E {\n  A,\n  B(i32)\n}\n`;
  if (r.chance(0.25)) s += genAttrLines(r, "trait") + `trait G {\n  fn g(self) -> i32;\n}\n`;
  if (r.chance(0.2)) s += genAttrLines(r, "uncalledFn") + `fn helper(n: i32) -> i32 {\n  return n * 2;\n}\n`;
  // A closure value (exercises the fat-object paths).
  if (r.chance(0.3)) s += `fn main() -> i32 {\n  let f = fn(a: i32) -> i32 { return a + 1; };\n  let mut x0 = f(1);\n`;
  else s += `fn main() -> i32 {\n  let mut x0 = ${r.int(0, 9)};\n`;
  const stmts = r.int(1, 6);
  for (let i = 0; i < stmts; i++) s += genStmt(r, r.int(1, 3), 1);
  // Some collections.
  if (r.chance(0.4)) {
    s += `  let a: Array[i32] = Array.new();\n  a.push(${r.int(0, 9)});\n  a.push(${r.int(0, 9)});\n  let mut acc = 0;\n  for v in a {\n    acc += v;\n  }\n`;
  }
  if (r.chance(0.3)) {
    s += `  let mut set: Set[string] = Set.new();\n  set.add("k");\n  let n = set.len();\n`;
  }
  // New-in-0.1 surfaces: tuples, dyn Trait boxes, operator traits, for-over-Map.
  if (r.chance(0.35)) {
    s += `  let t = (${r.int(0, 9)}, "${r.pick(["a", "bb", "ccc"])}");\n  let (tn, ts) = t;\n  x0 += tn + ts.len();\n`;
  }
  if (r.chance(0.35)) {
    s += `  let mut m2: Map[string, i32] = Map.new();\n  m2.set("k${r.int(0, 9)}", ${r.int(1, 9)});\n  m2.set("z", ${r.int(1, 9)});\n  for (wk, wv) in m2 {\n    x0 += wv * wk.len();\n  }\n`;
  }
  if (r.chance(0.3)) {
    // P implements Cmp and Add so ordering and compound assignment route
    // through the impls; the generated comparisons exercise the sign-only
    // dispatch and the assign-back paths.
    s = `struct P {\n  x: i32,\n  y: i32\n}\nimpl Cmp for P {\n  fn cmp(self, other: P) -> i32 {\n    return self.x - other.x;\n  }\n}\nimpl Add for P {\n  fn add(self, other: P) -> P {\n    P { x: self.x + other.x, y: self.y + other.y }\n  }\n}\n` + s;
    // Punning shape: when the coin says so, one constructor puns — locals
    // spelled to match the fields, the literal spelling the bare names —
    // and the struct update puns the field it overrides. Punned and
    // longhand must behave identically (the pun desugars to the longhand)
    // and the formatter must print each back as written.
    if (r.chance(0.5)) {
      s += `  let x = ${r.int(0, 5)};\n  let y = ${r.int(0, 5)};\n  let p1 = P { x, y };\n  let p2 = P { x: ${r.int(0, 5)}, y: ${r.int(0, 5)} };\n  let p3 = P { y, x: ${r.int(0, 5)}, ..p1 };\n  x0 += p3.x + p3.y;\n`;
    } else {
      s += `  let p1 = P { x: ${r.int(0, 5)}, y: ${r.int(0, 5)} };\n  let p2 = P { x: ${r.int(0, 5)}, y: ${r.int(0, 5)} };\n`;
    }
    s += `  p1 += p2;\n  if p1 < p2 {\n    x0 += 1;\n  }\n  if p1 > p2 {\n    x0 += 2;\n  }\n`;
  }
  if (r.chance(0.3)) {
    s = `trait Area {\n  fn area(self) -> i32;\n}\nstruct C {\n  r: i32\n}\nimpl Area for C {\n  fn area(self) -> i32 {\n    return self.r * self.r;\n  }\n}\nstruct S {\n  w: i32\n}\nimpl Area for S {\n  fn area(self) -> i32 {\n    return self.w;\n  }\n}\n` + s;
    s += `  let shapes: Array[dyn Area] = Array.new();\n  shapes.push(C { r: ${r.int(1, 4)} });\n  shapes.push(S { w: ${r.int(1, 4)} });\n  for sh in shapes {\n    x0 += sh.area();\n  }\n`;
  }
  // Guarded early returns keep the program total.
  s += `  if x0 > 1000000 {\n    return 1;\n  }\n  return ${r.chance(0.5) ? "0" : genExpr(r, 2)};\n}\n`;
  // A stray comment somewhere (the formatter must never lose it).
  if (r.chance(0.35)) {
    const lines = s.split("\n");
    const at = r.int(1, lines.length - 1);
    lines.splice(at, 0, "  // " + r.pick(["fuzz", "section", "x".repeat(r.int(1, 40))]));
    s = lines.join("\n");
  }
  // The module-level contract, last so it stays the file's first line: the
  // header attribute's own formatter unit (moduleAttrs unshifts to the
  // front) and the parser's before-the-first-item law both need it there.
  if (r.chance(0.15)) s = "#![requires(simd)]\n" + s;
  return s;
}

// ---------- focused new-surface generators ----------
// Each builds a full program around one surface the classic soup never
// touched, with enough random variation to explore it. Every shape emitted
// here was verified against the real checker (a rejected seed is wasted
// budget), so the focused generators stay inside spellings the checker
// accepts. Known limits respected: match arm bodies are value expressions
// or blocks (never a bare `place op= ...`), a match covers every variant of
// its own scrutinee (guards get a same-variant binding fallback), user
// variant paths are always qualified, and nested constructor patterns never
// carry exhaustiveness on their own. Index syntax exists now (`a[i]` reads
// like a.get(i), `a[i] = v` writes like a.set(i, v) — the bounds-shape
// generators below use both spellings), but only Array[T] supports index
// ASSIGNMENT, so no Bytes write is ever emitted.

/** Drops a `// word` comment on a random inner line (the printer must keep it). */
function sprinkleComment(r, s) {
  if (!r.chance(0.4)) return s;
  const lines = s.split("\n");
  const at = r.int(1, lines.length - 1);
  lines.splice(at, 0, "  // " + r.pick(["fuzz", "arm", "note", "x".repeat(r.int(1, 30))]));
  return lines.join("\n");
}

// ---------- attribute decoration ----------
// The attribute grammar's spellings, emitted at known-safe sites so the
// formatter oracles (AST equality, fmt∘fmt idempotence, the comment law and
// the semantic rerun) exercise every mark the language carries. Only
// spellings provably harmless at their site ride: cfg forms whose predicate
// the DEFAULT build answers (features ["simd"], target wasm) keep the item
// compiled in, so a decorated item main calls cannot drop out; the dropping
// forms land only on the uncalled `helper`, where a dropped arm breaks no
// caller; requires(simd) states a contract the default set satisfies;
// real_time rides only the allocation-free helper body; the export marks
// name pub fns whose boundary types already cross; repr(packed) changes a
// field layout the generated reads handle (tests/syntax/packed-structs.rho
// pins the shape). A doc run occasionally rides above the marks — the
// doc-attachment shape the export surface's docs record carries.
function genAttrLines(r, kind) {
  // Kept under the default build: the item stays compiled in.
  const keptCfg = ["cfg(simd)", "cfg(target(wasm))", "cfg(not(threads))", "cfg(not(target(node)))"];
  // Dropped under the default build: safe only on items nothing calls.
  const droppedCfg = ["cfg(not(simd))", "cfg(threads)", "cfg(relaxed-simd)", "cfg(target(node))", "cfg(not(target(wasm)))"];
  const lines = [];
  if (r.chance(0.25)) lines.push("/// doc " + r.pick(["one", "two words", "with ${x} nowhere"]));
  if (kind === "exportFn") {
    // The export mark's argument spellings: bare, quoted rename, worker,
    // the comma form (rename first).
    lines.push(r.pick([
      "#[export]",
      `#[export("jsName${r.int(0, 9)}")]`,
      "#[export(worker)]",
      "#[export(\"jsName\", worker)]",
    ]));
    return lines.length === 0 ? "" : lines.join("\n") + "\n";
  }
  if (r.chance(0.5)) lines.push(`#[${r.pick(kind === "uncalledFn" ? [...keptCfg, ...droppedCfg] : keptCfg)}]`);
  if (kind === "uncalledFn") {
    if (r.chance(0.2)) lines.push("#[requires(simd)]");
    if (r.chance(0.15)) lines.push("#[real_time]");
  }
  if (kind === "struct" && r.chance(0.25)) lines.push("#[repr(packed)]");
  return lines.length === 0 ? "" : lines.join("\n") + "\n";
}

const MATCH_ENUM_NAMES = ["E", "Shape", "Tok", "Node"];
const MATCH_VARIANT_NAMES = ["A", "B", "C"];

/** match on a payload enum (wildcard / guard / binding arms) driving an i32 result. */
function genMatchProgram(r) {
  const eName = r.pick(MATCH_ENUM_NAMES);
  const nV = r.int(2, 3);
  const variants = [];
  for (let i = 0; i < nV; i++) {
    variants.push({ name: MATCH_VARIANT_NAMES[i], arity: i === 0 ? r.int(0, 2) : r.int(1, 3) });
  }
  let s = `enum ${eName} {\n`;
  s += variants.map((v) => (v.arity === 0 ? v.name : `${v.name}(${new Array(v.arity).fill("i32").join(", ")})`)).join(",\n");
  s += ",\n}\n";

  // Arm plan. A wildcard (when used) absorbs the last variant; a guard
  // never carries exhaustiveness, so its variant always gets an unguarded
  // binding arm right after it. Every arm body is an i32 expression over
  // the bindings it binds, so all arms agree on the match type.
  const wildcard = r.chance(0.35);
  const payloadIdx = variants.findIndex((v) => v.arity > 0);
  const guardIdx = !wildcard && payloadIdx >= 0 && r.chance(0.45) ? payloadIdx : -1;
  const covered = wildcard ? variants.slice(0, -1) : variants;
  const armOf = (v, bigValues) => {
    const binds = Array.from({ length: v.arity }, (_, i) => `b${i}`);
    const k = r.int(0, 9);
    const rhs = binds.length === 0
      ? String(k + 1)
      : binds.length === 1
        ? `(b0 * ${r.int(2, 5)} + ${k})`
        : `(${binds.join(" + ")} + ${k})`;
    const pat = `${eName}.${v.name}(${binds.join(", ")})`;
    return { pat, rhs };
  };
  const arms = [];
  for (const v of covered) {
    if (variants.indexOf(v) === guardIdx) {
      const guarded = armOf(v, true);
      arms.push(`${guarded.pat} if b0 > ${r.int(30, 150)} => ${guarded.rhs},`);
      const plain = armOf(v, false);
      arms.push(`${plain.pat} => ${plain.rhs},`);
    } else {
      const a = armOf(v, false);
      arms.push(`${a.pat} => ${a.rhs},`);
    }
  }
  if (wildcard) arms.push(`_ => ${r.int(1, 9)},`);
  const matchExpr = `match e {\n    ${arms.join("\n    ")}\n  }`;

  const ctor = (v) => {
    const n = v.arity === 0 ? 0 : v.arity;
    const vals = Array.from({ length: n }, () => r.int(0, 220));
    return vals.length === 0 ? `${eName}.${v.name}` : `${eName}.${v.name}(${vals.join(", ")})`;
  };
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  if (r.chance(0.5)) {
    // The match drives a helper function; main feeds it every variant.
    s += `fn score(e: ${eName}) -> i32 {\n  ${matchExpr}\n}\n`;
    for (const v of variants) main += `  x0 += score(${ctor(v)});\n`;
  } else {
    // Inline matches; each scrutinee gets the same total arm set.
    for (const v of variants) {
      main += `  let e = ${ctor(v)};\n  x0 += ${matchExpr};\n`;
    }
  }
  // An integer dispatch: or-patterns, a range, a guard, then the wildcard.
  if (r.chance(0.3)) {
    const lo = r.int(0, 3);
    s += `fn bucket(n: i32) -> i32 {\n  match n {\n    ${lo} => ${r.int(1, 5)},\n    ${lo + 1} | ${lo + 2} => ${r.int(1, 5)},\n    ${lo + 3}..=${lo + 8} => ${r.int(1, 5)},\n    x if x % 2 == 0 => ${r.int(1, 5)},\n    _ => ${r.int(1, 5)},\n  }\n}\n`;
    main += `  for n in 0..${r.int(6, 12)} {\n    x0 += bucket(n);\n  }\n`;
  }
  main += `  return x0;\n}\n`;
  return sprinkleComment(r, s + main);
}

/** A generic fn [T] with two (or more) monomorphizations at inferred sites. */
function genGenericProgram(r) {
  let s = "";
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  // (a) identity over i32 + string, plus one of struct / bool / i64.
  s += `fn id[T](x: T) -> T {\n  x\n}\n`;
  main += `  x0 += id(${r.int(1, 99)});\n`;
  main += `  x0 += id("${r.pick(["ab", "k", "wxyz"])}").len();\n`;
  const extra = r.int(0, 2);
  if (extra === 0) {
    s += `struct P {\n  x: i32,\n}\n`;
    main += `  x0 += id(P { x: ${r.int(1, 9)} }).x;\n`;
  } else if (extra === 1) {
    main += `  if id(true) {\n    x0 += 1;\n  }\n`;
  } else {
    main += `  if id(${r.int(1, 99)}i64) > ${r.int(0, 9)} {\n    x0 += 2;\n  }\n`;
  }
  // (b) generic over Array[T]: len is meaningful for any element type.
  if (r.chance(0.5)) {
    s += `fn size[T](xs: Array[T]) -> i32 {\n  xs.len()\n}\n`;
    main += `  let ga: Array[i32] = Array.new();\n  ga.push(${r.int(1, 9)});\n  ga.push(${r.int(1, 9)});\n  let gs: Array[string] = Array.new();\n  gs.push("${r.pick(["ab", "k"])}");\n  x0 += size(ga) * 10 + size(gs);\n`;
  }
  // (c) two type parameters, both inferred at each call.
  if (r.chance(0.3)) {
    s += `fn pick2[S, D](one: S, two: D) -> i32 {\n  1\n}\n`;
    main += `  x0 += pick2(${r.int(1, 9)}, "${r.pick(["a", "bb"])}") + pick2("${r.pick(["a", "bb"])}", ${r.int(1, 9)});\n`;
  }
  // (c2) explicit type arguments: a typed call pins the parameter, a
  // zero-sample constructor names what no argument could carry, a prefix of
  // the list pins the head and infers the tail, and the sugar list names the
  // instantiation. Every spelling is valid; the oracle folds their values
  // into x0 like every other site.
  if (r.chance(0.6)) {
    main += `  x0 += id[i32](${r.int(1, 9)});\n`;
    main += `  x0 += id[string]("${r.pick(["ab", "k"])}").len();\n`;
  }
  if (r.chance(0.4)) {
    s += `fn zero[T]() -> i32 {\n  1\n}\n`;
    main += `  x0 += zero[i64]();\n`;
  }
  if (r.chance(0.35)) {
    s += `fn pick2[S, D](one: S, two: D) -> i32 {\n  1\n}\n`;
    main += `  x0 += pick2(${r.int(1, 9)}, "${r.pick(["a", "bb"])}") + pick2[i32](${r.int(1, 9)}, "${r.pick(["a", "bb"])}");\n`;
  }
  if (r.chance(0.4)) {
    main += `  let gm = Map.new[string, i32]();\n  gm.set("k${r.int(0, 9)}", ${r.int(1, 9)});\n  x0 += gm.len();\n`;
  }
  // (d) generic struct with an inherent impl method.
  if (r.chance(0.35)) {
    s += `struct Pair[T] {\n  a: T,\n  b: T,\n}\nimpl Pair[T] {\n  fn second(self) -> T {\n    self.b\n  }\n}\n`;
    main += `  let pr = Pair { a: ${r.int(0, 9)}, b: ${r.int(1, 9)} };\n  x0 += pr.second() * 10;\n  let qs = Pair { a: "x", b: "${r.pick(["yz", "w"])}" };\n  x0 += qs.second().len();\n`;
  }
  main += `  return x0;\n}\n`;
  return sprinkleComment(r, s + main);
}

/** weak_new / weak_upgrade over a struct, with the may-fail None path. */
function genWeakProgram(r) {
  const sName = r.pick(["Sensor", "Cell", "Node"]);
  const twoFields = r.chance(0.4);
  let s = `struct ${sName} {\n  v: i32,\n${twoFields ? "  w: i32,\n" : "}\n"}`;
  if (twoFields) s += "}\n";
  const a = r.int(1, 40);
  const b = r.int(41, 90);
  const c = r.int(1, 20);
  const readBody = twoFields ? `sensor.v + sensor.w` : `sensor.v`;
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  if (r.chance(0.5)) {
    // Helper-fn shape: the weak handle crosses a call boundary.
    s += `fn read(observer: weak[${sName}]) -> i32 {\n  match weak_upgrade(observer) {\n    Some(sensor) => ${readBody},\n    None => -1,\n  }\n}\n`;
    main += `  let mut it = ${sName} { v: ${a}${twoFields ? `, w: ${c}` : ""} };\n`;
    main += `  let ob = weak_new(it);\n  let before = read(ob);\n`;
    main += `  it = ${sName} { v: ${b}${twoFields ? `, w: ${r.int(1, 9)}` : ""} };\n`;
    main += `  let after = read(ob);\n  x0 += before * 100 + after;\n`;
  } else {
    // Inline shape: two live weaks, then the first object dies.
    main += `  let mut it = ${sName} { v: ${a}${twoFields ? `, w: ${c}` : ""} };\n`;
    main += `  let w1 = weak_new(it);\n`;
    main += `  let other = ${sName} { v: ${b}${twoFields ? `, w: ${r.int(1, 9)}` : ""} };\n`;
    main += `  let w2 = weak_new(other);\n`;
    main += `  let g1 = match weak_upgrade(w1) {\n    Some(x) => ${twoFields ? "x.v + x.w" : "x.v"},\n    None => -1,\n  };\n`;
    main += `  let g2 = match weak_upgrade(w2) {\n    Some(x) => ${twoFields ? "x.v + x.w" : "x.v"},\n    None => -1,\n  };\n`;
    main += `  it = ${sName} { v: ${c}${twoFields ? `, w: ${r.int(1, 9)}` : ""} };\n`;
    main += `  let g3 = match weak_upgrade(w1) {\n    Some(x) => ${twoFields ? "x.v + x.w" : "x.v"},\n    None => -1,\n  };\n`;
    main += `  x0 += g1 * 100 + g2 * 10 + g3;\n`;
  }
  main += `  return x0;\n}\n`;
  return sprinkleComment(r, s + main);
}

/** Bytes push/get/len loops plus the 8-bit byte arithmetic law. */
function genBytesProgram(r) {
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n  let buf: Bytes = Bytes.new();\n`;
  const n = r.int(2, 5);
  for (let i = 0; i < n; i++) {
    const v = r.chance(0.85) ? r.int(0, 255) : r.int(256, 511); // >255 rides the push mask
    main += `  buf.push(${v});\n`;
  }
  main += `  for b in buf {\n    x0 += b as i32;\n  }\n`;
  main += `  x0 += buf.len() * ${r.int(2, 9)};\n`;
  // In-range gets: byte + byte masks to 8 bits, shifts shift zeros in.
  const i1 = r.int(0, n - 1);
  const i2 = r.int(0, n - 1);
  main += `  let g1 = buf.get(${i1});\n  let g2 = buf.get(${i2});\n  x0 += (g1 + g2) as i32;\n`;
  if (r.chance(0.5)) main += `  x0 += (g1 << 1) as i32 + (g2 >> 2) as i32;\n`;
  if (r.chance(0.5)) {
    // The pinned byte law: + masks, - wraps, >> shifts zeros in.
    main += `  let a: byte = 200;\n  let b: byte = 100;\n  if a + b == 44 {\n    x0 += 1;\n  }\n  if b - a == 156 {\n    x0 += 2;\n  }\n  if a >> 3 == 25 {\n    x0 += 4;\n  }\n`;
  }
  main += `  return x0;\n}\n`;
  return sprinkleComment(r, main);
}

/** Closures capturing heap values: string/array by reference, struct by move, `let mut` as a shared cell. */
function genCaptureProgram(r) {
  let s = "";
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  // The devirt shapes (argtwice/factory/loopcall/pickcall) ride the same
  // pool: closure values passed through a helper argument (the inliner opens
  // the callee and the post-inline devirtualization pass re-proves the
  // dispatch), returned from a factory, created per loop iteration, and
  // selected by an if-else — the shapes whose dispatch the lowerer's own
  // facts lose and the pass must recover. Value-level shapes; the mode's
  // determinism/leak oracles own correctness.
  const shapes = r.shuffle(["string", "array", "struct", "mutcell", "nested", "argtwice", "factory", "loopcall", "pickcall"]).slice(0, r.int(1, 3));
  let tag = 0;
  for (const shape of shapes) {
    const t = tag++;
    if (shape === "string") {
      // Reference capture: the original stays usable after the closure.
      main += `  let s${t} = "${r.pick(["abc", "hello", "x"])}";\n`;
      main += `  let f${t} = fn() -> i32 {\n    s${t}.len()\n  };\n`;
      main += `  let g${t} = fn(k: i32) -> i32 {\n    s${t}.len() + k\n  };\n`;
      main += `  x0 += f${t}() * 10 + g${t}(${r.int(1, 5)}) + s${t}.len();\n`;
    } else if (shape === "array") {
      // Reference capture, and pushes after the capture are visible through it.
      main += `  let a${t}: Array[i32] = Array.new();\n`;
      const pushes = r.int(1, 3);
      for (let i = 0; i < pushes; i++) main += `  a${t}.push(${r.int(1, 9)});\n`;
      main += `  let f${t} = fn() -> i32 {\n    a${t}.len() * 10 + a${t}.getUnchecked(0)\n  };\n`;
      main += `  a${t}.push(${r.int(1, 9)});\n`;
      main += `  x0 += f${t}() + a${t}.len();\n`;
    } else if (shape === "struct") {
      // Move capture: the original is consumed and never touched again.
      s += `struct Q${t} {\n  x: i32,\n}\n`;
      main += `  let q${t} = Q${t} { x: ${r.int(1, 20)} };\n`;
      main += `  let pre${t} = q${t}.x;\n`;
      main += `  let f${t} = fn() -> i32 {\n    q${t}.x\n  };\n`;
      main += `  x0 += f${t}() * 10 + pre${t};\n`;
    } else if (shape === "mutcell") {
      if (r.chance(0.5)) {
        // A captured `let mut` i32 becomes one shared heap cell.
        main += `  let mut t${t} = 0;\n`;
        main += `  let earn${t} = fn(k: i32) -> unit {\n    t${t} += k;\n  };\n`;
        main += `  earn${t}(${r.int(1, 9)});\n  earn${t}(${r.int(1, 9)});\n`;
        main += `  x0 += t${t} * 10;\n`;
      } else {
        // A captured `let mut` struct: writes through the closure are visible.
        s += `struct R${t} {\n  x: i32,\n}\n`;
        main += `  let mut r${t} = R${t} { x: ${r.int(1, 9)} };\n`;
        main += `  let bump${t} = fn() -> unit {\n    r${t}.x += 1;\n  };\n`;
        main += `  bump${t}();\n  bump${t}();\n  x0 += r${t}.x;\n`;
      }
    } else if (shape === "nested") {
      // A closure factory: the inner capture sources from the outer env.
      main += `  let n${t} = "${r.pick(["abcd", "xy"])}";\n`;
      main += `  let mk${t} = fn() -> (i32) -> i32 {\n    fn(k: i32) -> i32 {\n      n${t}.len() + k\n    }\n  };\n`;
      main += `  let f${t} = mk${t}();\n  x0 += f${t}(${r.int(1, 5)}) + n${t}.len();\n`;
    } else if (shape === "argtwice") {
      // The closure crosses a call boundary as an ARGUMENT and is invoked
      // twice inside the callee: the lowerer's devirt fact dies at the
      // argument transfer; the inliner opens the helper and the pass
      // re-proves both dispatches through the moved parameter.
      s += `fn twice${t}(f: (i32) -> i32, v: i32) -> i32 {\n  f(f(v))\n}\n`;
      const k = r.int(1, 9);
      main += `  let add${t} = fn(a: i32) -> i32 {\n    a + ${k}\n  };\n`;
      main += `  x0 += twice${t}(add${t}, ${r.int(0, 20)});\n`;
    } else if (shape === "factory") {
      // A fn that RETURNS a closure built over its parameter: the returned
      // value escapes the callee's frame, the call's result dispatches.
      s += `fn mk${t}(k: i32) -> (i32) -> i32 {\n  fn(x: i32) -> i32 {\n    x * k + 1\n  }\n}\n`;
      const k = r.int(2, 6);
      main += `  let g${t} = mk${t}(${k});\n  x0 += g${t}(${r.int(0, 9)});\n`;
    } else if (shape === "loopcall") {
      // A fresh closure object per iteration, called in the same pass — the
      // loop-stability shape of the pass's fixpoint walk (each iteration's
      // object is new, the site's callee is that iteration's local).
      const ks = r.int(1, 3);
      main += `  let mut acc${t} = 0;\n  for i${t} in 0..${ks} {\n    let h${t} = fn(y: i32) -> i32 {\n      y + i${t}\n    };\n    acc${t} += h${t}(10);\n  }\n  x0 += acc${t};\n`;
    } else {
      // An if-else over two closure values picks one; the pick dispatches.
      const cond = r.chance(0.5);
      main += `  let ca${t} = fn(a: i32) -> i32 {\n    a + 1\n  };\n`;
      main += `  let cb${t} = fn(a: i32) -> i32 {\n    a * 2\n  };\n`;
      main += `  let pick${t} = if ${cond} { ca${t} } else { cb${t} };\n`;
      main += `  x0 += pick${t}(${r.int(1, 9)});\n`;
    }
  }
  main += `  return x0;\n}\n`;
  return sprinkleComment(r, s + main);
}

/** String concatenation with + and += inside a loop (the amortized in-place law). */
function genStringProgram(r) {
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  // A char local declared up front: the interpolation shapes may embed it.
  // C0 controls ride the pool at a low rate — raw bytes and the `\0`
  // spelling alike — so the formatter's control-char law (the printer
  // spells them, the AST never changes) is fuzzed on every run.
  const ch = r.chance(0.1)
    ? String.fromCharCode(r.pick([0, 1, 7, 11, 12, 27]))
    : r.pick(["q", "A", "z", "\\n", "\\'", "\\t", "\\0"]);
  main += `  let ch = '${ch}';\n`;
  main += `  x0 += ch as i32 % 7;\n`;
  let seedLit = JSON.stringify(r.pick(["a", "", "seed"]));
  if (r.chance(0.1)) {
    // A raw C0 byte in the written source: the printer must spell it and
    // the formatted text must re-parse to the same value.
    seedLit = `"s${String.fromCharCode(r.pick([0, 7, 11, 12, 27]))}d"`;
  }
  main += `  let mut s = ${seedLit};\n`;
  const iters = r.int(3, 12);
  const piece = r.pick(["x", "y", "bc", "${i}"]);
  main += `  let mut i = 0;\n  while i < ${iters} {\n`;
  main += r.chance(0.5) ? `    s += "${piece}";\n` : `    s = s + "${piece}";\n`;
  main += `    i += 1;\n  }\n`;
  if (r.chance(0.6)) {
    main += `  let t = "${r.pick(["x", "rho-", ""])}" + s + "!";\n  x0 += t.len();\n`;
  } else {
    main += `  x0 += s.len();\n`;
  }
  // Interpolation edge shapes (2026 audit): an interpolation whose payload
  // string ends in a close brace, a char payload, a block-expression
  // payload, and a literal brace pair that must stay text.
  if (r.chance(0.45)) {
    const shape = r.int(0, 3);
    if (shape === 0) {
      main += `  let q = "` + "}" + `";\n`;
      main += `  let t = "a\${q}b";\n  x0 += t.len();\n`;
    } else if (shape === 1) {
      main += `  let u = "c=\${ch}!";\n  x0 += u.len();\n`;
    } else if (shape === 2) {
      main += `  let u = "${'{'} ${r.int(1, 9)} ${'}'}";\n  x0 += u.len();\n`;
    } else {
      main += `  let braces = "text { not interp } more";\n  x0 += braces.len();\n`;
    }
  }
  if (r.chance(0.4)) {
    main += `  for c in s {\n    x0 += 1;\n  }\n`;
  }
  if (r.chance(0.3)) {
    main += `  let g = match s.charAt(0) {\n    Some(c) => c as i32 / 32,\n    None => 0,\n  };\n  x0 += g % 5;\n`;
  }
  main += `  return x0;\n}\n`;
  return sprinkleComment(r, main);
}

/** Char literals and escapes: comparisons, arithmetic, escapes, astral planes. */
function genCharProgram(r) {
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  // C0 controls ride the escape pool at a low rate — raw bytes and the
  // `\0` spelling alike — fuzzing the printer's control-char law: the
  // spelling may change under `rho fmt`, the AST and the values may not.
  const esc = r.chance(0.12)
    ? String.fromCharCode(r.pick([0, 1, 7, 11, 12, 27]))
    : r.pick(["q", "A", "z", "0", " ", "\\n", "\\'", "\\t", "\\\\", "\\0", "\u{1D54F}", "\u{7f}"]);
  main += `  let c = '${esc}';\n`;
  // A second char local, for the interpolation shape below.
  main += `  let ch = '${r.pick(["m", "K", "w"])}';\n`;
  main += `  x0 += c as i32 % 64;\n`;
  if (r.chance(0.6)) main += `  if c == '${esc}' {\n    x0 += 1;\n  }\n`;
  if (r.chance(0.6)) main += `  if c ${r.pick(["<", "!="])} '${r.pick(["q", "A", "z", "\\n"])}' {\n    x0 += 2;\n  }\n`;
  // A one-line-written if (the single-line preservation law): flat in,
  // flat out when it fits the width; the AST-equality and fmt∘fmt
  // oracles pin both directions.
  if (r.chance(0.3)) {
    main += `  if ch == 'm' { x0 += 3; } else { x0 += 4; }\n`;
  }
  if (r.chance(0.5)) {
    const walk = r.chance(0.1)
      ? `a${String.fromCharCode(r.pick([7, 11, 12]))}b`
      : r.pick(["ab", "x", "a\u{1D54F}b"]);
    main += `  for c in "${walk}" {\n    x0 += c as i32 / 32;\n  }\n`;
  }
  if (r.chance(0.4)) main += `  let t = "ch=\${ch}";\n  x0 += t.len();\n`;
  main += `  return x0 % 4096;\n}\n`;
  return sprinkleComment(r, main);
}

/** `pub fn` exports with boundary types, called from main like any item. */
function genPubExportProgram(r) {
  let s = "";
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  const shapes = r.shuffle(["i32", "string", "char", "bytes", "multi"]).slice(0, r.int(2, 5));
  let tag = 0;
  for (const shape of shapes) {
    const t = tag++;
    // The export mark's argument spellings (bare, rename, worker, the comma
    // form) ride the boundary fns: the marks change the JS-facing surface,
    // never the in-process run, so main's calls and the mirrors stand. A
    // doc run occasionally rides above the mark — the doc-attachment shape.
    const mark = r.chance(0.6) ? genAttrLines(r, "exportFn") : "";
    if (shape === "i32") {
      const k = r.int(2, 9);
      s += `${mark}pub fn double${t}(x: i32) -> i32 { x * ${k} }\n`;
      main += `  x0 += double${t}(${r.int(1, 20)});\n`;
    } else if (shape === "string") {
      const suffix = r.pick(["!", "?", "..."]);
      s += `${mark}pub fn decorate${t}(name: string) -> string { name + "${suffix}" }\n`;
      main += `  x0 += decorate${t}("${r.pick(["a", "rho"])}").len();\n`;
    } else if (shape === "char") {
      s += `${mark}pub fn echo${t}(c: char) -> char { c }\n`;
      main += `  x0 += echo${t}('${r.pick(["q", "A"])}') as i32 % 16;\n`;
    } else if (shape === "bytes") {
      s += `${mark}pub fn sum${t}(buf: Bytes) -> i32 {\n  let mut t = 0;\n  for b in buf {\n    t += b as i32;\n  }\n  t\n}\n`;
      main += `  let b${t}: Bytes = Bytes.new();\n  b${t}.push(${r.int(1, 60)});\n  b${t}.push(${r.int(1, 60)});\n  x0 += sum${t}(b${t});\n`;
    } else {
      s += `${mark}pub fn widen${t}(x: i32) -> i64 { x as i64 * 2 }\n`;
      main += `  if widen${t}(${r.int(1, 20)}) > ${r.int(0, 9)} {\n    x0 += 1;\n  }\n`;
    }
  }
  main += `  return x0;\n}\n`;
  return sprinkleComment(r, s + main);
}

/** Tuples: nested destructuring, wildcards, and match arms over tuple scrutinees. */
function genTupleProgram(r) {
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  const withStr = r.chance(0.5);
  const inner = withStr ? `(${r.int(1, 9)}, "${r.pick(["a", "bcd"])}")` : `(${r.int(1, 9)}, ${r.int(1, 9)})`;
  main += `  let t = (${r.int(0, 5)}, ${inner});\n`;
  if (r.chance(0.6)) {
    // Nested destructuring with every slot bound.
    main += withStr
      ? `  let (a, (b, c)) = t;\n  x0 += a + b + c.len();\n`
      : `  let (a, (b, c)) = t;\n  x0 += a + b + c;\n`;
  } else {
    // A wildcard absorbs the nested slot.
    main += `  let (a, _) = t;\n  x0 += a;\n`;
  }
  if (r.chance(0.5)) {
    // match over a tuple scrutinee: a literal-headed arm, then bindings.
    // `b` binds the inner tuple; its slots are read positionally.
    const lit = r.int(0, 5);
    main += withStr
      ? `  let m = match t {\n    (${lit}, b) => b.1.len() + ${r.int(1, 4)},\n    (a, b) => a + b.1.len(),\n  };\n  x0 += m;\n`
      : `  let m = match t {\n    (${lit}, b) => b.0 + ${r.int(1, 4)},\n    (a, b) => a + b.0,\n  };\n  x0 += m;\n`;
  }
  if (r.chance(0.4)) {
    // Positional field reads on a fresh pair.
    main += `  let pair = (${r.int(1, 9)}, ${r.int(1, 9)});\n  x0 += pair.0 * pair.1;\n`;
  }
  main += `  return x0;\n}\n`;
  return sprinkleComment(r, main);
}

/** `as` casts between numeric types: truncate / saturate / clamp / wrap laws. */
function genCastProgram(r) {
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  const pins = [
    `  if 3.9 as i32 == 3 {\n    x0 += 1;\n  }\n`,
    `  if 1.5e20 as i32 == 2147483647 {\n    x0 += 2;\n  }\n`,
    `  if (0.0 - 1.5e20) as i32 == -2147483648 {\n    x0 += 4;\n  }\n`,
    `  if 300.9 as byte == 255 {\n    x0 += 8;\n  }\n`,
    `  if 5i32 as i64 == 5 {\n    x0 += 16;\n  }\n`,
  ];
  main += r.shuffle(pins).slice(0, r.int(2, pins.length)).join("");
  // Free casts with random operands: values unpinned, run deterministic.
  main += `  let w = ${r.int(100, 5000)} as i64;\n  if w > 10 {\n    x0 += w as i32;\n  }\n`;
  main += `  let f = ${r.pick(["2.9", "7.8", "100.4", "-3.7"])} as i32;\n  x0 += f % 1000;\n`;
  main += `  let g = ${r.pick(["12.75", "300.9", "0.5"])} as byte;\n  x0 += g as i32;\n`;
  main += `  let ch = '${r.pick(["q", "A", "z"])}';\n  x0 += ch as i32 / 32;\n`;
  main += `  let b: byte = ${r.int(0, 255)};\n  x0 += b as i32 % 251;\n`;
  main += `  return x0;\n}\n`;
  return sprinkleComment(r, main);
}

/**
 * Collection literals and the Type.new() sugar: annotated and unannotated
 * array literals (nested rows, [] under an annotation, widths to 400 so
 * the per-element lowering temps are walked), map literals over
 * one legal key type with last-wins duplicate keys, set literals with
 * dedup and the one-element trailing comma, the four constructor spellings
 * (Bytes.new with a runtime count), statement-leading brace blocks that
 * must stay blocks, and a block-with-tail in expression position. Every
 * row is homogeneous and every key hashable, so the program compiles; the
 * JS mirror pins main() exactly.
 */
function genCollectionLiteralProgram(r) {
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  let x0 = 0;
  // An array literal, annotated or not: the element sum is the mirror.
  // The width draw reaches 400 so the literal lowerings' per-element temp
  // behavior is walked on ordinary programs too — the mirror stays exact
  // at any width, and the widths here stay far below the engine's own
  // local budget (the stress mode's wide-literal draw walks that).
  const elems = Array.from({ length: r.int(1, 400) }, () => r.int(0, 99));
  if (r.chance(0.5)) {
    main += `  let a: Array[i32] = [${elems.join(", ")}];\n`;
  } else {
    main += `  let a = [${elems.join(", ")}];\n`;
  }
  main += `  for v in a {\n    x0 += v;\n  }\n`;
  x0 += elems.reduce((s, v) => s + v, 0);
  // [] under an annotation: the empty array, appended to.
  if (r.chance(0.5)) {
    main += `  let empty: Array[string] = [];\n  empty.push("e");\n  x0 += empty.len();\n`;
    x0 += 1;
  }
  // A nested array literal: cells plus one per row.
  if (r.chance(0.5)) {
    const rows = [Array.from({ length: r.int(1, 2) }, () => r.int(0, 9)),
                  Array.from({ length: r.int(1, 2) }, () => r.int(0, 9))];
    main += `  let grid: Array[Array[i32]] = [${rows.map((row) => `[${row.join(", ")}]`).join(", ")}];\n  for row in grid {\n    for cell in row {\n      x0 += cell;\n    }\n    x0 += 1;\n  }\n`;
    for (const row of rows) x0 += row.reduce((s, v) => s + v, 0) + 1;
  }
  // A map literal over one legal key type; a small key space forces
  // duplicate keys, and the mirror is last-wins with the first-seen slot.
  // The mirror keys by the EMITTED literal, not the raw draw: bool folds
  // k to its parity, so draws 0, 2 and 4 are one key (`true`) in rho and
  // must be one key in the mirror too, or the len term overcounts.
  const keyType = r.pick(["string", "i32", "i64", "bool", "byte", "char"]);
  const keyLit = (k) => {
    switch (keyType) {
      case "string": return `"k${k}"`;
      case "i32": return `${k}i32`;
      case "i64": return `${k}i64`;
      case "bool": return k % 2 === 0 ? "true" : "false";
      case "byte": return `${k}byte`;
      default: return `'${String.fromCharCode(97 + (k % 26))}'`;
    }
  };
  const entries = Array.from({ length: r.int(1, 4) }, () => [r.int(0, 4), r.int(1, 99)]);
  const seen = new Map();
  for (const [k, v] of entries) seen.set(keyLit(k), v);
  main += `  let m: Map[${keyType}, i32] = {${entries.map(([k, v]) => `${keyLit(k)}: ${v}`).join(", ")}};\n  x0 += m.len() * 10;\n`;
  x0 += seen.size * 10;
  const [lk, lv] = entries[entries.length - 1];
  main += `  match m.get(${keyLit(lk)}) {\n    Some(v) => { x0 += v; }\n    None => { x0 += 1000; }\n  }\n`;
  x0 += lv;
  // A set literal: a small element space forces dedup; the one-element
  // spelling keeps its trailing comma.
  const setElems = Array.from({ length: r.int(1, 4) }, () => r.int(0, 3));
  const unique = [...new Set(setElems)];
  const setText = unique.length === 1 ? `{ ${unique[0]}, }` : `{${setElems.join(", ")}}`;
  main += `  let s: Set[i32] = ${setText};\n  x0 += s.len();\n`;
  x0 += unique.length;
  // The constructor sugar, Bytes.new with a runtime count included.
  if (r.chance(0.6)) {
    const mult = r.int(2, 9);
    const push = r.int(0, 9);
    main += `  let a2: Array[i32] = Array.new();\n  a2.push(${push});\n  x0 += a2.len() * ${mult} + a2[0];\n`;
    x0 += mult + push;
    const cap = r.int(0, 40);
    const byteVal = r.int(0, 255);
    main += `  let buf: Bytes = Bytes.new(${cap});\n  buf.push(${byteVal});\n  x0 += buf.len() + buf[0] % 7;\n`;
    x0 += 1 + (byteVal % 7);
    main += `  let s2: Set[string] = Set.new();\n  s2.add("z");\n  x0 += s2.len();\n`;
    x0 += 1;
    const ik = r.int(1, 9);
    main += `  let m2: Map[i64, i32] = Map.new();\n  m2.set(${ik}i64, ${r.int(1, 9)});\n  x0 += m2.len();\n`;
    x0 += 1;
  }
  // Statement-leading braces stay blocks: a scoped binding never leaks.
  if (r.chance(0.6)) {
    const scoped = r.int(0, 99);
    main += `  {\n    let scoped = ${scoped};\n    x0 += scoped;\n  }\n`;
    x0 += scoped;
  }
  // Statement-position paren/bracket lines right after the block: a leading
  // `(` or `[` begins a fresh statement, never a postfix glued onto the
  // block's value (the parser's stmt-head law — the mis-glue it refuses is
  // `(blockexpr)(f())` and `[1]`-as-index). Values are discarded; the array
  // literal statement drops before anything can observe it.
  if (r.chance(0.5)) {
    main += `  (${r.int(1, 9)} + ${r.int(1, 9)});\n`;
  }
  if (r.chance(0.5)) {
    main += `  [${r.int(0, 9)}, ${r.int(0, 9)}];\n`;
  }
  if (r.chance(0.4)) {
    main += `  (if ${r.chance(0.5) ? "true" : "false"} { ${r.int(1, 9)} } else { ${r.int(1, 9)} });\n`;
  }
  // A block with a tail in expression position: the tail is the value.
  if (r.chance(0.4)) {
    const tail = r.int(0, 9);
    main += `  let bt = { ${tail} };\n  x0 += bt;\n`;
    x0 += tail;
  }
  main += `  if x0 > 1000000 {\n    return 1;\n  }\n  return x0;\n}\n`;
  return { src: sprinkleComment(r, main), expect: x0 };
}

/** `?` on Result values inside a `-> Result[..]` chain, unwrapped by match in main. */
function genQuestionProgram(r) {
  const stringErr = r.chance(0.4);
  const errType = stringErr ? "string" : "Fail";
  const k = r.int(2, 5);
  const lim = r.int(5, 40);
  let s = "";
  if (stringErr) {
    s += `fn step(n: i32) -> Result[i32, string] {\n  if n > ${lim} {\n    return Err("too big");\n  }\n  Ok(n * ${k} + 1)\n}\n`;
  } else {
    const withPayload = r.chance(0.5);
    s += `enum Fail {\n  Bad,\n${withPayload ? "  Worse(i32),\n" : ""}}\n`;
    s += `fn step(n: i32) -> Result[i32, Fail] {\n  if n > ${lim} {\n    return Err(Fail.Bad);\n  }\n${withPayload ? `  if n < 0 {\n    return Err(Fail.Worse(n));\n  }\n` : ""}  Ok(n * ${k} + 1)\n}\n`;
  }
  const steps = r.int(2, 3);
  s += `fn run(n: i32) -> Result[i32, ${errType}] {\n`;
  const names = ["a", "b", "c"];
  for (let i = 0; i < steps; i++) {
    s += `  let ${names[i]} = step(${i === 0 ? "n" : names[i - 1]})?;\n`;
  }
  s += `  Ok(${names.slice(0, steps).join(" + ")})\n}\n`;
  const n0 = r.int(-4, 20);
  const n1 = r.int(-4, 20);
  let main = `fn main() -> i32 {\n  let v = match run(${n0}) {\n    Ok(v) => v % 1000,\n    Err(_) => -1,\n  };\n`;
  main += `  let v2 = match run(${n1}) {\n    Ok(v) => v % 1000,\n    Err(_) => -2,\n  };\n  return v + v2;\n}\n`;
  return sprinkleComment(r, s + main);
}

// ---------- bounds-shape generators ----------
// The provable loop shapes of the bounds pass (packages/compiler/src/
// bounds.ts): condition-length reads (`while k < a.len()`, the body reading
// elements of exactly that array and provably changing no length),
// descending walks (`let mut j = a.len() - 1; while j >= 0 { ...; j -= 1 }`),
// and for-range over a length — over Array[i32] and Bytes, in both the
// .get(k) spellings and the a[k] / a[k] = v index sugar. Every program is
// emitted alongside a small JS mirror that applies the same operations to
// plain JS arrays, so `expect` pins main()'s exact value (i32 wrap included),
// and `elide` pins the pass's verdict: "all" when every loop in the program
// is provable (every element access renamed to *_unchecked), "none" when the
// one loop must be refused (every access keeps its check), "some" when the
// program carries both a provable loop and a refused one. A broken proof or
// a lost refusal fails the fuzz even when the values still agree.
//
// Terminating by construction: a provable body only reads (and, in
// descending walks, writes in range), so no length changes under it; the
// refusal shapes push into a DIFFERENT array, rebind the walked array to
// another, or skip steps — never a push under the very length the condition
// re-reads, which would not terminate.

/** i32 arithmetic in the mirror: rho wraps, so every op ends in `| 0`. */
const w32 = (v) => v | 0;

/**
 * Builds one array with unrolled literal pushes; the caller holds the
 * returned `elems` as the mirror's exact contents. Bytes pushes > 255 ride
 * the push mask, so the mirror stores `v & 255`. `digitVals` keeps the
 * values in 0..9 for the `s = s * 10 + a[k]` fold shapes, whose magnitudes
 * must stay far from the i32 wrap; other arrays mix non-negatives with the
 * occasional negative. `n: 0` builds an empty array (both loop shapes must
 * run vacuously over it).
 */
function boundsArrayBuild(r, emit, name, opts) {
  const bytes = opts?.bytes === true;
  const digitVals = opts?.digitVals === true;
  const n = opts?.n ?? (r.chance(0.12) ? 0 : r.int(1, 7));
  const elems = [];
  emit(`let mut ${name}${bytes ? ": Bytes = Bytes.new()" : ": Array[i32] = Array.new()"};`);
  for (let i = 0; i < n; i++) {
    const v = bytes
      ? (r.chance(0.85) ? r.int(0, 255) : r.int(256, 511)) // >255 rides the push mask
      : digitVals
        ? r.int(0, 9)
        : r.chance(0.8) ? r.int(0, 200) : -r.int(1, 50);
    elems.push(bytes ? v & 255 : v);
    emit(`${name}.push(${v});`);
  }
  return { name, bytes, elems, n: elems.length };
}

/** The read spelling at one site: sugar or the method form, with Bytes widened. */
function boundsRead(arr, counter, forceMethod) {
  const base = forceMethod ? `${arr.name}.get(${counter})` : `${arr.name}[${counter}]`;
  return arr.bytes ? `${base} as i32` : base;
}

/**
 * One loop-body op list for a provable loop: each op carries `line` (emitted
 * inside the loop, before the step) and `run` — its exact mirror step over
 * the mirrored elements `e` at index `j`, updating `st.s` (the loop's
 * checksum local). `digitFold` pins the whole body to the fold shape (the
 * build values are then 0..9). Writes exist only for Array[i32] descending
 * walks: index assignment is Array-only, and a condition-length body stays
 * read-only by its shape's own contract. A length read in the body is
 * allowed everywhere — it changes no length, so the proof keeps holding.
 */
function boundsBodyOps(r, arr, counter, s, withWrites, digitFold) {
  const ops = [];
  const read = (method) => boundsRead(arr, counter, method);
  if (digitFold) {
    ops.push({
      line: `${s} = ${s} * 10 + ${read(r.chance(0.5))};`,
      run: (e, j, st) => { st.s = w32(w32(Math.imul(st.s, 10)) + e[j]); },
    });
  } else if (withWrites && !arr.bytes && r.chance(0.35)) {
    const bump = r.int(0, 5);
    if (r.chance(0.5)) {
      ops.push({
        line: `${arr.name}[${counter}] = ${arr.name}[${counter}] * 2 + ${bump};`,
        run: (e, j) => { e[j] = w32(Math.imul(e[j], 2) + bump); },
      });
    } else {
      ops.push({
        line: `${arr.name}[${counter}] += ${bump};`,
        run: (e, j) => { e[j] = w32(e[j] + bump); },
      });
    }
    ops.push({ line: `${s} += ${arr.name}[${counter}];`, run: (e, j, st) => { st.s = w32(st.s + e[j]); } });
  } else {
    switch (r.int(0, 4)) {
      case 0:
        ops.push({ line: `${s} += ${read(r.chance(0.5))};`, run: (e, j, st) => { st.s = w32(st.s + e[j]); } });
        break;
      case 1: {
        const c = r.int(2, 5);
        ops.push({
          line: `${s} += ${read(r.chance(0.5))} * ${c};`,
          run: (e, j, st) => { st.s = w32(st.s + Math.imul(e[j], c)); },
        });
        break;
      }
      case 2:
        ops.push({
          line: `${s} += ${read(r.chance(0.5))} + ${arr.name}.len();`,
          run: (e, j, st) => { st.s = w32(w32(st.s + e[j]) + e.length); },
        });
        break;
      case 3: {
        const gate = r.int(0, 9);
        ops.push({
          line: `if ${read(r.chance(0.5))} > ${gate} {\n      ${s} += 1;\n    }`,
          run: (e, j, st) => { if (e[j] > gate) st.s = w32(st.s + 1); },
        });
        break;
      }
      default: {
        const off = r.int(0, 9);
        ops.push({
          line: `${s} += ${read(r.chance(0.5))} - ${off};`,
          run: (e, j, st) => { st.s = w32(w32(st.s + e[j]) - off); },
        });
      }
    }
  }
  return ops;
}

/** Folds the block's checksum local into x0, in the program and the mirror. */
function boundsFoldX0(r, emit, s, sim, st) {
  if (r.chance(0.5)) {
    const c = r.int(2, 4);
    emit(`x0 += ${s} * ${c};`);
    sim.x0 = w32(sim.x0 + Math.imul(st.s, c));
  } else {
    emit(`x0 += ${s};`);
    sim.x0 = w32(sim.x0 + st.s);
  }
}

/**
 * One provable block over one array: a condition-length read, a descending
 * walk, or the for-range spelling. Emits the loop, advances the mirror
 * exactly, and folds the block's checksum into `sim.x0`.
 */
function emitProvableBlock(r, emit, arr, t, sim, digitFold) {
  const roll = r.f();
  const kind = roll < 0.4 ? "condLen" : roll < 0.8 ? "descend" : "forRange";
  const k = `k${t}`;
  const j = `j${t}`;
  const s = `s${t}`;

  // for-range: the counting law's third spelling. Optionally an index-write
  // before the read (Array only — example 26's shape); the mirror mutates
  // the elements first, then sums, exactly as the loop does.
  if (kind === "forRange") {
    const writeBump = !arr.bytes && !digitFold && r.chance(0.4) ? r.int(0, 5) : undefined;
    emit(`let mut ${s} = 0;`);
    emit(`for ${k} in 0..${arr.name}.len() {`);
    if (writeBump !== undefined) emit(`  ${arr.name}[${k}] = ${arr.name}[${k}] * 2 + ${writeBump};`);
    emit(`  ${s} += ${arr.name}[${k}];`);
    emit(`}`);
    if (writeBump !== undefined) {
      for (let i = 0; i < arr.elems.length; i++) arr.elems[i] = w32(Math.imul(arr.elems[i], 2) + writeBump);
    }
    boundsFoldX0(r, emit, s, sim, { s: arr.elems.reduce((acc, v) => w32(acc + v), 0) });
    return;
  }

  let ops;
  let visits; // the mirror's exact visit sequence: start, advance, end test
  if (kind === "condLen") {
    // Condition-length read: the length call sits in the condition itself —
    // plain (`while k < a.len()`), computed (`k < a.len() - 1`), or mirrored
    // (`a.len() > k`). The body reads exactly this array and changes no
    // length, so the snapshot law holds.
    const minusOne = r.chance(0.25);
    const mirrored = !minusOne && r.chance(0.3);
    const cond = minusOne
      ? `${k} < ${arr.name}.len() - 1`
      : mirrored
        ? `${arr.name}.len() > ${k}`
        : `${k} < ${arr.name}.len()`;
    ops = boundsBodyOps(r, arr, k, s, false, digitFold);
    emit(`let mut ${s} = 0;`);
    emit(`let mut ${k} = 0;`);
    emit(`while ${cond} {`);
    for (const op of ops) emit(`  ${op.line}`);
    emit(`  ${k} += 1;`);
    emit(`}`);
    visits = { from: 0, next: (i) => i + 1, done: (i) => i >= (minusOne ? arr.n - 1 : arr.n) };
  } else {
    // Descending walk: init from the length minus one (directly or via a
    // snapshot local), a mirrored opening (`j >= lo` / `j > lo` / `lo <= j` /
    // `lo < j`), the single -1 step (occasionally -2: entry values pass the
    // check regardless of the step, so entry reads stay in range), reads and
    // — Array only — in-range writes before the step.
    const snapshot = r.chance(0.4);
    if (snapshot) emit(`let n${t} = ${arr.name}.len();`);
    const lo = r.int(0, 2);
    const strict = r.chance(0.35);
    const step = r.chance(0.75) ? 1 : 2;
    const cond = r.chance(0.5)
      ? `${j} ${strict ? ">" : ">="} ${lo}`
      : `${lo} ${strict ? "<" : "<="} ${j}`;
    ops = boundsBodyOps(r, arr, j, s, true, digitFold);
    emit(`let mut ${s} = 0;`);
    emit(`let mut ${j} = ${snapshot ? `n${t} - 1` : `${arr.name}.len() - 1`};`);
    emit(`while ${cond} {`);
    for (const op of ops) emit(`  ${op.line}`);
    emit(`  ${j} -= ${step};`);
    emit(`}`);
    const floor = strict ? lo + 1 : lo;
    visits = { from: arr.n - 1, next: (i) => i - step, done: (i) => i < floor };
  }

  // Mirror: replay the exact visit sequence through the ops, then fold s.
  const st = { s: 0 };
  for (let i = visits.from; !visits.done(i); i = visits.next(i)) {
    for (const op of ops) op.run(arr.elems, i, st);
  }
  boundsFoldX0(r, emit, s, sim, st);
}

/**
 * The provable-shape program: a build phase plus 1..2 provable blocks, each
 * over its own array. Every element access in the program sits in a proven
 * loop, so the whole module must rename (`elide: "all"`).
 */
function genBoundsProgram(r) {
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  const sim = { x0: 0 };
  const emit = (line) => { main += `  ${line}\n`; };
  const blocks = r.int(1, 2);
  for (let t = 0; t < blocks; t++) {
    const bytes = r.chance(0.25);
    const digitFold = !bytes && r.chance(0.25);
    const arr = boundsArrayBuild(r, emit, `a${t}`, { bytes, digitVals: digitFold });
    emitProvableBlock(r, emit, arr, t, sim, digitFold);
  }
  main += `  return x0;\n}\n`;
  return { src: sprinkleComment(r, main), expect: sim.x0, elide: "all" };
}

/**
 * The refusal program: one loop that looks like the proven shapes but must
 * bounce — a push into another array under a condition-length read, a
 * rebinding of the walked array mid-body, or a skipped step under a
 * condition length — optionally preceded by a provable loop over the same
 * array (`elide: "some"`). The bounds pass must keep EVERY check in the
 * refused loop while the program still runs and computes the mirror's value.
 * The rebind variant never takes the provable prefix: the mid-body rebind
 * puts a second write on the walked local, which would refuse the EARLIER
 * loop's trace too (write counts are function-wide), and the verdict would
 * quietly stop being "some".
 */
function genBoundsRefusalProgram(r) {
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  const sim = { x0: 0 };
  const emit = (line) => { main += `  ${line}\n`; };
  const variant = r.int(0, 2); // 0 push, 1 rebind, 2 step-skip
  const mixed = variant !== 1 && r.chance(0.45);
  const arr = boundsArrayBuild(r, emit, "a0", { n: r.int(1, 6) });
  if (mixed) emitProvableBlock(r, emit, arr, 0, sim, false);
  // Distinct local names for the refusal loop (t=5): sequential `let`
  // declarations of the same name would be a scope error, not a shape.
  const k = "k5";
  const s = "s5";

  if (variant === 0) {
    // A push into ANOTHER array mid-body: the call is not a safe read on a
    // tracked receiver, so the whole loop is refused — and still terminates,
    // because the length the condition re-reads belongs to `a`, not `b`.
    const b = boundsArrayBuild(r, emit, "b5", { n: 0 });
    const pushVal = r.chance(0.5) ? k : String(r.int(0, 9));
    emit(`let mut ${s} = 0;`);
    emit(`let mut ${k} = 0;`);
    emit(`while ${k} < a0.len() {`);
    emit(`  ${s} += a0[${k}];`);
    emit(`  ${b.name}.push(${pushVal});`);
    emit(`  ${k} += 1;`);
    emit(`}`);
    const c = r.int(1, 3);
    emit(`x0 += ${s} + ${b.name}.len() * ${c};`);
    let sum = 0;
    for (const v of arr.elems) sum = w32(sum + v);
    sim.x0 = w32(sim.x0 + w32(sum + Math.imul(arr.n, c)));
  } else if (variant === 1) {
    // Rebinding the walked array mid-body: the condition keeps re-reading
    // the CURRENT binding's length, so the loop still terminates and every
    // read stays in range — but the local the proof would track is written
    // twice, which refuses the loop.
    const a2 = boundsArrayBuild(r, emit, "c5", { n: r.int(1, 5) });
    emit(`let mut ${s} = 0;`);
    emit(`let mut ${k} = 0;`);
    emit(`while ${k} < a0.len() {`);
    emit(`  ${s} += a0[${k}];`);
    emit(`  a0 = ${a2.name};`);
    emit(`  ${k} += 1;`);
    emit(`}`);
    emit(`x0 += ${s};`);
    // Mirror: exactly the emitted semantics — read the current binding, then
    // rebind, every iteration; the condition re-reads the current length.
    let cur = arr.elems;
    let sum = 0;
    for (let i = 0; i < cur.length; i++) {
      sum = w32(sum + cur[i]);
      cur = a2.elems;
    }
    sim.x0 = w32(sim.x0 + sum);
  } else {
    // A step that skips: `k += 2` under a condition length. The bound is a
    // length atom (symbolic), and a symbolic bound survives only a single
    // ±1 step, so the loop keeps its checks even though every read is in
    // range at runtime.
    emit(`let mut ${s} = 0;`);
    emit(`let mut ${k} = 0;`);
    emit(`while ${k} < a0.len() {`);
    emit(`  ${s} += a0[${k}];`);
    emit(`  ${k} += 2;`);
    emit(`}`);
    emit(`x0 += ${s};`);
    let sum = 0;
    for (let i = 0; i < arr.elems.length; i += 2) sum = w32(sum + arr.elems[i]);
    sim.x0 = w32(sim.x0 + sum);
  }
  main += `  return x0;\n}\n`;
  return { src: sprinkleComment(r, main), expect: sim.x0, elide: mixed ? "some" : "none" };
}

// ---------- the offset-window family ----------
// The vectorizer's offset admission (vec.ts's siteBaseOf): element sites
// indexed `base + counter` where the base is a loop-invariant non-negative
// constant or local — beside the plain `arr[counter]` form — over the heap
// carriers the window calls address (Array, Bytes). Fixed-array receivers
// stay undrawn: their runtime index lowers to the member dispatch, whose
// admission is the exact counter (vec.ts's fixed-array windows); an offset
// index there refuses, and the shape would be dead budget.
//
// Every program is mirror-checked (main()'s exact value, i32 wrap and the
// byte mask included) — a vectorizer miscompile that changes any element the
// windows cover is a red even when the run itself stays clean. Trap-free and
// terminating by construction: the counter steps +1 under a provider array's
// length, and every receiver carries base + n + 1 cells, so every drawn site
// and read-back sits in range. Which way the pass decides per loop — the
// widened windows, or a scalar refusal whose reason the remarks name (offset
// mismatch on two bases over one receiver, offset alignment on a misaligned
// pair, alias on a two-base body) — the source semantics are what the mirror
// pins. The reduction shape rides the exact-order chain (the accumulator
// folds in the scalar order, bit-identical for the integer and the
// int-valued float products drawn here); Bytes refuse it and are drawn as
// maps only. The aliased shape passes ONE array as both the written and the
// read param — the in-place same-base shape the alignment law keeps exact.

/**
 * One offset-window block: returns the pieces the caller assembles — the
 * helper fn's text, main's build + call lines, and the block's exact mirror
 * contribution. `t` keeps every helper's local names unique. The mirror
 * steps take the arrays and the iteration index and replay the body op
 * exactly (i32 wrap, the byte mask, exact float arithmetic).
 */
function emitOffsetBlock(r, t, n) {
  const bytes = r.chance(0.25);
  const aliased = !bytes && r.chance(0.2);
  const reduce = !aliased && !bytes && r.chance(0.3);
  const ty = bytes ? undefined : reduce || !r.chance(0.3) ? "i32" : r.chance(0.5) ? "f32" : "f64";
  const elemTy = bytes ? "Bytes" : `Array[${ty}]`;
  const cast = bytes || ty !== "i32" ? " as i32" : "";
  // The base: a non-negative constant, a param-fed local, or a length read
  // off a dedicated provider array — all three loop-invariant locals the
  // base law admits (a constant rides the const chase; the local forms ride
  // the non-heap i32 write-once law).
  const baseMode = r.chance(0.55) ? "const" : r.chance(0.55) ? "param" : "len";
  const K = r.pick([2, 4, 5, 8, 12, 16]);
  const fnName = `off${t}`;

  // Params: the written receiver first (`mut out`; a reduction reads only),
  // then the read receivers (the second array for maps, b for Bytes — the
  // aliased shape reuses out as its own read receiver, so no y), the bound
  // provider, and the base's own carrier when the base is not a constant.
  const params = [];
  if (reduce) params.push(`a: ${elemTy}`, `y: ${elemTy}`);
  else {
    params.push(`mut out: ${elemTy}`, `a: ${elemTy}`);
    if (!bytes && !aliased) params.push(`y: ${elemTy}`);
    if (bytes) params.push(`b: Bytes`);
  }
  params.push(`c: Array[i32]`);
  if (baseMode === "len") params.push(`h: Array[i32]`);
  if (baseMode === "param") params.push(`bo: i32`);

  const vOut = r.int(0, 9);
  const vA = r.int(0, 9);
  const vY = r.int(0, 9);
  const vB = bytes ? r.int(0, 255) : undefined;
  const size = K + n + 1; // one slack cell past the widest site

  // The body op per carrier and shape, with its exact mirror step. All drawn
  // arithmetic is exact in the mirror: i32 wraps through w32/imul, bytes
  // mask at 8 bits (xor of masked bytes stays masked), float products of
  // small ints stay int-valued so the f32 lanes, the scalar tail and the
  // f64 mirror agree.
  let bodyLine;
  let step;
  if (reduce) {
    bodyLine = `total += a[b0 + j] * y[b0 + j];`;
    step = ty === "i32"
      ? (m, j) => { m.total = w32(m.total + Math.imul(m.a[K + j], m.y[K + j])); }
      : (m, j) => { m.total = m.total + m.a[K + j] * m.y[K + j]; };
  } else if (bytes) {
    if (r.chance(0.5)) {
      // The two-load xor: the byte-packed twin the byte windows fire at.
      bodyLine = `out[b0 + j] = a[b0 + j] ^ b[b0 + j];`;
      step = (m, j) => { m.out[K + j] = (m.a[K + j] ^ m.b[K + j]) & 255; };
    } else {
      // The in-place xor: the receiver reads its own slot, then writes it —
      // the read-before-write RMW order the same-base law keeps exact.
      bodyLine = `out[b0 + j] = out[b0 + j] ^ b[b0 + j];`;
      step = (m, j) => { m.out[K + j] = (m.out[K + j] ^ m.b[K + j]) & 255; };
    }
  } else if (ty === "i32") {
    const m = r.int(2, 4);
    const bump = r.int(0, 5);
    if (aliased) {
      bodyLine = `out[b0 + j] = a[b0 + j] * ${m} + ${bump};`;
      step = (mm, j) => { mm.out[K + j] = w32(Math.imul(mm.out[K + j], m) + bump); };
    } else if (r.chance(0.5)) {
      bodyLine = `out[b0 + j] = a[b0 + j] * ${m} + y[b0 + j];`;
      step = (mm, j) => { mm.out[K + j] = w32(Math.imul(mm.a[K + j], m) + mm.y[K + j]); };
    } else {
      bodyLine = `out[b0 + j] = a[b0 + j] + y[b0 + j] + ${bump};`;
      step = (mm, j) => { mm.out[K + j] = w32(w32(mm.a[K + j] + mm.y[K + j]) + bump); };
    }
  } else {
    const mf = r.pick([0.5, 1.5, 2.0, 2.5]);
    if (!aliased && r.chance(0.5)) {
      bodyLine = `out[b0 + j] = a[b0 + j] * ${mf} + y[b0 + j];`;
      step = (mm, j) => { mm.out[K + j] = mm.a[K + j] * mf + mm.y[K + j]; };
    } else {
      // The constant form (the aliased block's only form — no y param
      // exists, and the aliased read reads the written binding's own cell).
      const cf = r.pick([0.25, 1.0, 2.0]);
      bodyLine = `out[b0 + j] = a[b0 + j] * ${mf} + ${cf};`;
      step = aliased
        ? (mm, j) => { mm.out[K + j] = mm.out[K + j] * mf + cf; }
        : (mm, j) => { mm.out[K + j] = mm.a[K + j] * mf + cf; };
    }
  }

  // The helper text.
  let helper = `fn ${fnName}(${params.join(", ")}) -> i32 {\n`;
  helper += `  let n = c.len();\n`;
  if (baseMode === "const") helper += `  let b0 = ${K};\n`;
  else if (baseMode === "len") helper += `  let b0 = h.len();\n`;
  else helper += `  let b0 = bo;\n`;
  if (reduce) helper += `  let mut total: ${ty} = ${ty === "i32" ? "0" : "0.0"};\n`;
  helper += `  let mut j = 0;\n`;
  helper += `  while j < n {\n`;
  helper += `    ${bodyLine}\n`;
  helper += `    j += 1;\n`;
  helper += `  }\n`;
  if (reduce) {
    // The reduction's return is the fold; the float total truncates exactly
    // (every drawn product keeps it int-valued).
    helper += `  total${ty === "i32" ? "" : " as i32"}\n`;
  } else {
    // The read-back: the first and last covered cells (the last site sits at
    // b0 + n - 1, in range for every drawn base >= 2 even when n is 0).
    helper += `  out[0]${cast} + out[b0 + n - 1]${cast}\n`;
  }
  helper += `}\n`;

  // The build + call lines in main. The written receiver is the one the
  // helper's `mut out` writes through, so its binding is `let mut`; the
  // aliased call passes the same binding again as the read param, so the
  // second array is not built at all. Every built array is an argument.
  const dec = (name, init) => {
    const mut = !reduce && name === `o${t}` ? "let mut " : "let ";
    if (bytes) return `  ${mut}${name}: Bytes = Bytes.new(${size}, ${init});\n`;
    const lit = ty === "i32" ? String(init) : `${init.toFixed(1)}`;
    return `  ${mut}${name}: ${elemTy} = Array.new(${size}, ${lit});\n`;
  };
  let call = "";
  if (reduce) {
    call += dec(`a${t}`, vA);
    call += dec(`y${t}`, vY);
  } else {
    call += dec(`o${t}`, vOut);
    call += dec(`a${t}`, vA);
    if (!bytes && !aliased) call += dec(`y${t}`, vY);
    if (bytes) call += `  let b${t}: Bytes = Bytes.new(${size}, ${vB});\n`;
  }
  call += `  let c${t}: Array[i32] = Array.new(${n}, 0);\n`;
  if (baseMode === "len") call += `  let h${t}: Array[i32] = Array.new(${K}, 0);\n`;
  const args = [];
  if (aliased) args.push(`o${t}`, `o${t}`);
  else if (reduce) args.push(`a${t}`, `y${t}`);
  else if (bytes) args.push(`o${t}`, `a${t}`, `b${t}`);
  else args.push(`o${t}`, `a${t}`, `y${t}`);
  args.push(`c${t}`);
  if (baseMode === "len") args.push(`h${t}`);
  if (baseMode === "param") args.push(String(K));
  call += `  x0 += ${fnName}(${args.join(", ")});\n`;

  // The mirror: the same arrays, the body replayed over the same cells, the
  // same read-back (or the reduction's own fold).
  const outArr = Array(size).fill(vOut);
  const aArr = Array(size).fill(vA);
  const yArr = Array(size).fill(vY);
  const bArr = bytes ? Array(size).fill(vB) : undefined;
  const m = { out: outArr, a: aArr, y: yArr, b: bArr, total: ty === "i32" ? 0 : 0.0 };
  for (let j = 0; j < n; j++) step(m, j);
  const trunc = (v) => (bytes || ty === "i32" ? v : Math.trunc(v));
  const contrib = reduce
    ? trunc(m.total)
    : trunc(outArr[0]) + trunc(outArr[K + n - 1]);
  return { helper, call, contrib: w32(contrib) };
}

/**
 * The offset-window program: 1-2 offset blocks over their own arrays and
 * optionally one plain `arr[counter]` block beside them, every element write
 * covered by the same provider-bound loop the offset sites ride.
 */
function genOffsetWindowProgram(r) {
  let s = "";
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  let x0 = 0;
  const blocks = r.int(1, 2);
  for (let t = 0; t < blocks; t++) {
    const n = r.chance(0.12) ? 0 : r.int(2, 10);
    const block = emitOffsetBlock(r, t, n);
    s += block.helper;
    main += block.call;
    x0 = w32(x0 + block.contrib);
  }
  // The plain form beside the windows: the same provider-bound counting
  // loop with exact-counter sites (the bounds family's condition-length
  // shape over a pre-sized build).
  if (r.chance(0.35)) {
    const n = r.chance(0.12) ? 0 : r.int(2, 10);
    const m = r.int(2, 4);
    const bump = r.int(0, 5);
    s += `fn pln(mut out: Array[i32], a: Array[i32], c: Array[i32]) -> i32 {\n`;
    s += `  let n = c.len();\n`;
    s += `  let mut p = 0;\n`;
    s += `  while p < n {\n`;
    s += `    out[p] = a[p] * ${m} + ${bump};\n`;
    s += `    p += 1;\n`;
    s += `  }\n`;
    s += n >= 1 ? `  out[0] + out[n - 1]\n` : `  out[0]\n`;
    s += `}\n`;
    const vO = r.int(0, 9);
    const vA = r.int(0, 9);
    const size = n + 1;
    main += `  let mut po: Array[i32] = Array.new(${size}, ${vO});\n`;
    main += `  let pa: Array[i32] = Array.new(${size}, ${vA});\n`;
    main += `  let pc: Array[i32] = Array.new(${n}, 0);\n`;
    main += `  x0 += pln(po, pa, pc);\n`;
    const pOut = Array(size).fill(vO);
    const pA = Array(size).fill(vA);
    for (let p = 0; p < n; p++) pOut[p] = w32(Math.imul(pA[p], m) + bump);
    x0 = w32(x0 + (n >= 1 ? w32(pOut[0] + pOut[n - 1]) : pOut[0]));
  }
  main += `  return x0;\n}\n`;
  return { src: sprinkleComment(r, s + main), expect: x0 };
}

/**
 * Deferred initialization (`let x: T;`): the declare-then-assign shapes the
 * definite-assignment rules accept — straight line, both join branches
 * assigning, `let mut` reassigned, an assignment inside a loop body read
 * there, a branch that always returns contributing nothing to the join,
 * heap-typed bindings (string/Array) null between declare and assign, and a
 * closure capturing the binding after its assignment. Every read sits on a
 * provably-assigned path, so the program compiles; the JS mirror pins main()
 * exactly.
 */
function genDeferredInitProgram(r) {
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  let x0 = 0;
  // Straight line: declare, assign exactly once, read.
  const a = r.int(1, 50);
  main += `  let d1: i32;\n  d1 = ${a};\n  x0 += d1;\n`;
  x0 += a;
  // Both join branches assign, so the binding is definite after the if.
  const b = r.int(1, 9);
  const c = r.int(1, 9);
  main += `  let d2: i32;\n  if ${b} > ${c} {\n    d2 = ${b};\n  } else {\n    d2 = ${c};\n  }\n  x0 += d2 * 2;\n`;
  x0 += Math.max(b, c) * 2;
  // A `let mut` deferred binding takes any number of assignments.
  const v1 = r.int(1, 20);
  const v2 = r.int(1, 20);
  main += `  let mut d3: i32;\n  d3 = ${v1};\n  x0 += d3;\n  d3 = ${v2};\n  x0 += d3;\n`;
  x0 += v1 + v2;
  // A loop-body assignment is never definite at the loop's exit, so the
  // only reads sit inside the body, after the assignment.
  const n = r.int(0, 4);
  main += `  let d4: i32;\n  let mut k = 0;\n  while k < ${n} {\n    d4 = k * 2;\n    x0 += d4;\n    k += 1;\n  }\n`;
  for (let kk = 0; kk < n; kk++) x0 += kk * 2;
  // A branch that always returns contributes nothing to the join: the
  // guard literal can never fire, so the else's assignment is the value.
  const v5 = r.int(1, 9);
  main += `  let d5: i32;\n  if ${r.int(1, 9)} > 1000 {\n    return 9;\n  } else {\n    d5 = ${v5};\n  }\n  x0 += d5;\n`;
  x0 += v5;
  // Heap-typed deferrals: the binding holds null between declare and
  // assign, exercising the never-assigned release path at scope exit.
  const str = r.pick(["a", "bb", "ccc"]);
  main += `  let s1: string;\n  s1 = "${str}";\n  x0 += s1.len();\n`;
  x0 += str.length;
  const push = r.int(0, 9);
  main += `  let arr: Array[i32];\n  arr = Array.new();\n  arr.push(${push});\n  x0 += arr.len() * 10 + arr[0];\n`;
  x0 += 10 + push;
  // A closure capturing the binding AFTER its assignment copies a value;
  // capturing before it would be the refused shape (never emitted here).
  const dcv = r.int(1, 9);
  main += `  let d7: i32;\n  d7 = ${dcv};\n  let h = fn(p: i32) -> i32 {\n    return p + d7;\n  };\n  x0 += h(1);\n`;
  x0 += dcv + 1;
  // Deferred-init lets inside NESTED blocks: an if-branch declares, assigns
  // and reads before the branch ends, and a for-loop body re-declares the
  // same-named binding per iteration (each iteration assigns before it
  // reads).
  const dnv = r.int(1, 20);
  main += `  if 1 == 1 {\n    let d8: i32;\n    d8 = ${dnv};\n    x0 += d8 * 3;\n  }\n`;
  x0 += dnv * 3;
  const dnl = r.int(1, 4);
  let loopSum = 0;
  for (let i = 0; i < dnl; i++) loopSum += i * 5 + 1;
  main += `  for i in 0..${dnl} {\n    let d9: i32;\n    d9 = i * 5 + 1;\n    x0 += d9;\n  }\n`;
  x0 += loopSum;
  // A nested block shadowing a deferred name from the outer scope: the
  // inner declare-assign-read pair must not touch the outer binding.
  const outerV = r.int(1, 15);
  const innerV = r.int(1, 15);
  main += `  let dsh: i32;\n  dsh = ${outerV};\n  if 2 > 1 {\n    let dsh: i32;\n    dsh = ${innerV};\n    x0 += dsh;\n  }\n  x0 += dsh;\n`;
  x0 += innerV + outerV;
  main += `  return x0;\n}\n`;
  return { src: sprinkleComment(r, main), expect: x0 };
}

/**
 * Loop labels: `name:` before `while`/`for`, with `break name;` leaving the
 * labeled loop from any nesting depth, `continue name;` restarting it,
 * and two sibling loops sharing one label name (legal; a same-named loop
 * nested inside another is the refused shape, never emitted here). Every
 * loop is range- or counter-bounded, so termination is by construction;
 * the JS mirror folds the same control flow and pins main() exactly.
 */
function genLabeledLoopProgram(r) {
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  let x0 = 0;
  // break outer from a doubly nested for, at a data-dependent point.
  const n = r.int(2, 5);
  const m = r.int(2, 5);
  const target = r.int(0, n * m - 1);
  main += `  let mut hit = -1;\n  outer: for i in 0..${n} {\n    for j in 0..${m} {\n      if i * ${m} + j == ${target} {\n        hit = i * 10 + j;\n        break outer;\n      }\n    }\n  }\n  x0 += hit;\n`;
  x0 += Math.floor(target / m) * 10 + (target % m);
  // continue outer skips the rest of the labeled iteration.
  const skipMod = r.pick([2, 3]);
  let sum = 0;
  for (let i = 0; i < 5; i++) {
    if (i % skipMod === 1) continue;
    sum += i * 10 + i;
  }
  main += `  let mut sum = 0;\n  rows: for i in 0..5 {\n    if i % ${skipMod} == 1 {\n      continue rows;\n    }\n    sum += i * 10 + i;\n  }\n  x0 += sum;\n`;
  x0 += sum;
  // A labeled while: continue on the label skips the step-guarded body,
  // break on the label leaves early; the mirror folds the same loop.
  const lim = r.int(6, 12);
  let w = 0;
  let acc = 0;
  while (w < lim) {
    w += 1;
    if (w % 3 === 0) continue;
    acc += w;
    if (acc > 40) break;
  }
  main += `  let mut w2 = 0;\n  let mut acc = 0;\n  top: while w2 < ${lim} {\n    w2 += 1;\n    if w2 % 3 == 0 {\n      continue top;\n    }\n    acc += w2;\n    if acc > 40 {\n      break top;\n    }\n  }\n  x0 += acc * 100 + w2;\n`;
  x0 += acc * 100 + w;
  // Two sibling loops sharing a label name.
  const s1 = r.int(1, 4);
  const s2 = r.int(1, 4);
  const dupSum = (s1 * (s1 + 1)) / 2 + (s2 * (s2 + 1)) / 2;
  main += `  let mut dup = 0;\n  twin: for i in 0..${s1} {\n    dup += i + 1;\n  }\n  twin: for j in 0..${s2} {\n    dup += j + 1;\n  }\n  x0 += dup;\n`;
  x0 += dupSum;
  // The zip form: two sequences walked position-wise to the shorter side —
  // plain and labeled with a data-dependent break. The sides evaluate once
  // at loop entry; the mirror folds the same walk.
  const zn = r.int(2, 4);
  const zm = r.int(1, 4);
  const za = Array.from({ length: zn }, () => r.int(0, 9));
  const zb = Array.from({ length: zm }, () => r.int(10, 19));
  const zMult = r.int(2, 4);
  main += `  let za: Array[i32] = [${za.join(", ")}];\n  let zb: Array[i32] = [${zb.join(", ")}];\n`;
  const zl = Math.min(za.length, zb.length);
  if (r.chance(0.5)) {
    const breakAt = za[r.int(0, za.length - 1)];
    main += `  let mut zsum = 0;\n  zrange: for a, b in za, zb {\n    zsum += a * ${zMult} + b;\n    if a == ${breakAt} {\n      break zrange;\n    }\n  }\n  x0 += zsum;\n`;
    let zsum = 0;
    for (let i = 0; i < zl; i++) {
      zsum += za[i] * zMult + zb[i];
      if (za[i] === breakAt) break;
    }
    x0 += zsum;
  } else {
    main += `  let mut zsum = 0;\n  for a, b in za, zb {\n    zsum += a * ${zMult} + b;\n  }\n  x0 += zsum;\n`;
    let zsum = 0;
    for (let i = 0; i < zl; i++) zsum += za[i] * zMult + zb[i];
    x0 += zsum;
  }
  // The mixed spelling: a string side decoding chars beside an array side.
  if (r.chance(0.4)) {
    const zword = r.pick(["ab", "xyz", "q"]);
    const zn2 = r.int(1, 3);
    const zc = Array.from({ length: zn2 }, () => r.int(1, 9));
    main += `  let zc: Array[i32] = [${zc.join(", ")}];\n  let mut zmix = 0;\n  for ch, n in "${zword}", zc {\n    zmix += ch as i32 / 16 + n;\n  }\n  x0 += zmix;\n`;
    const wl = Math.min(zword.length, zn2);
    let zmix = 0;
    for (let i = 0; i < wl; i++) zmix += Math.floor(zword.charCodeAt(i) / 16) + zc[i];
    x0 += zmix;
  }
  // The slice-root spelling: one root view off an array literal zipped with
  // a sibling's runtime array (one binding, one root view — the second side
  // never re-roots the same binding).
  if (r.chance(0.4)) {
    const zr = Array.from({ length: 5 }, () => r.int(0, 9));
    const zo = Array.from({ length: r.int(2, 3) }, () => r.int(10, 19));
    main += `  let zroot: Array[i32] = [${zr.join(", ")}];\n  let zv = zroot[1..4];\n  let zo: Array[i32] = [${zo.join(", ")}];\n  let mut zws = 0;\n  for p, q in zv, zo {\n    zws += p + q;\n  }\n  x0 += zws;\n`;
    const win = zr.slice(1, 4);
    const wl2 = Math.min(win.length, zo.length);
    let zws = 0;
    for (let i = 0; i < wl2; i++) zws += win[i] + zo[i];
    x0 += zws;
  }
  main += `  return x0;\n}\n`;
  return { src: sprinkleComment(r, main), expect: x0 };
}

/**
 * Function overload sets: two `fn`s of one name resolved at compile time.
 * Arity picks a member and the literal re-infers under the lone candidate;
 * exact parameter types pick between i32 and string; a cast steers to the
 * i64 member while an array literal re-infers under Array[i32]; suffixed
 * byte/i64 literals separate a same-arity numeric set (an unsuffixed one
 * would be the ambiguous refusal, never emitted here). Every member returns
 * a distinct value band, so main()'s mirror pins WHICH member each call
 * resolved to, not just that something ran.
 */
function genOverloadProgram(r) {
  let s = "";
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  let x0 = 0;
  // Arity picks the member; the unsuffixed literal re-infers per candidate
  // and only the lone arity-matching one accepts it.
  const g1 = r.int(10, 19);
  const g2 = r.int(20, 29);
  s += `fn g(a: i32) -> i32 {\n  ${g1}\n}\nfn g(a: i32, b: i32) -> i32 {\n  ${g2}\n}\n`;
  const p1 = r.int(0, 99);
  const p2 = r.int(0, 99);
  main += `  x0 += g(${p1}) + g(${p1}, ${p2});\n`;
  x0 += g1 + g2;
  // Exact parameter types: the integer re-infers to i32 only, the string
  // literal matches the string member exactly.
  const f1 = r.int(30, 39);
  const f2 = r.int(40, 49);
  const word = r.pick(["a", "bcd", "xy"]);
  s += `fn f(a: i32) -> i32 {\n  ${f1}\n}\nfn f(a: string) -> i32 {\n  ${f2}\n}\n`;
  main += `  x0 += f(${r.int(1, 99)}) + f("${word}");\n`;
  x0 += f1 + f2;
  // A cast steers to the i64 member; an array literal re-infers under the
  // Array[i32] candidate; a second cast call re-proves the i64 pick.
  const h1 = r.int(50, 59);
  const h2 = r.int(60, 69);
  const elems = [r.int(0, 9), r.int(0, 9)];
  s += `fn h(a: i64) -> i32 {\n  ${h1}\n}\nfn h(a: Array[i32]) -> i32 {\n  ${h2}\n}\n`;
  main += `  x0 += h(${r.int(1, 9)}i64) + h([${elems.join(", ")}]) + h(1 as i64);\n`;
  x0 += h1 + h2 + h1;
  // Same arity, byte vs i64: the suffixes pick; unsuffixed would be the
  // ambiguity refusal (not emitted — the claimcheck DIAG probes own it).
  const k1 = r.int(70, 79);
  const k2 = r.int(80, 89);
  const bv = r.int(0, 255);
  const lv = r.int(1, 9);
  s += `fn k(a: byte) -> i32 {\n  ${k1}\n}\nfn k(a: i64) -> i32 {\n  ${k2}\n}\n`;
  main += `  x0 += k(${bv}byte) + k(${lv}i64);\n`;
  x0 += k1 + k2;
  // Byte-literal overload rules (the 12-19 surface): the resolution is
  // context-free argument type equality, so a SUFFIXED byte literal picks the
  // byte member; an unsuffixed integer literal re-infers by range — over 255
  // it cannot spell a byte, so byte+i64 resolves to i64 and byte+i32 to i32;
  // a NEGATED literal never spells a byte (byte's domain holds no negative);
  // a byte-typed local or an `as byte` cast steers exactly like a suffix.
  // Three-member sets (byte/i32/i64) resolve only through suffixed or typed
  // arguments — an unsuffixed in-range literal would be the ambiguity
  // refusal, which stays unemitted here (the claimcheck DIAG probes own it).
  const b1 = r.int(90, 99);
  const b2 = r.int(70, 79);
  const big = r.int(256, 9999);
  s += `fn bo(a: byte) -> i32 {\n  ${b1}\n}\nfn bo(a: i64) -> i32 {\n  ${b2}\n}\n`;
  main += `  x0 += bo(${big}) + bo(${r.int(0, 255)}byte) + bo(-${r.int(1, 99)});\n`;
  x0 += b2 + b1 + b2;
  const c1 = r.int(60, 69);
  const c2 = r.int(50, 59);
  const bigI = r.int(256, 9999);
  s += `fn bi(a: byte) -> i32 {\n  ${c1}\n}\nfn bi(a: i32) -> i32 {\n  ${c2}\n}\n`;
  main += `  x0 += bi(${bigI}) + bi(${r.int(0, 255)}byte);\n`;
  x0 += c2 + c1;
  const d1 = r.int(40, 49);
  const d2 = r.int(30, 39);
  const bbv = r.int(0, 255);
  s += `fn bl(a: byte) -> i32 {\n  ${d1}\n}\nfn bl(a: i64) -> i32 {\n  ${d2}\n}\n`;
  main += `  let bb: byte = ${bbv};\n  x0 += bl(bb) + bl(${r.int(0, 255)} as byte);\n`;
  x0 += d1 + d1;
  const e1 = r.int(20, 29);
  const e2 = r.int(10, 19);
  const e3 = r.int(1, 9);
  const ev = r.int(0, 255);
  s += `fn bt(a: byte) -> i32 {\n  ${e1}\n}\nfn bt(a: i32) -> i32 {\n  ${e2}\n}\nfn bt(a: i64) -> i32 {\n  ${e3}\n}\n`;
  main += `  x0 += bt(${ev}byte) + bt(${r.int(256, 999)}i64) + bt(${r.int(0, 255)} as byte);\n`;
  // The three-member set resolves only through suffixed/typed arguments — an
  // unsuffixed literal over 255 would still fit i32 AND i64 (the ambiguity
  // refusal), so no such call is emitted.
  x0 += e1 + e3 + e1;
  main += `  return x0;\n}\n`;
  return { src: sprinkleComment(r, s + main), expect: x0 };
}

// ---------- deepened new-surface generators ----------
// One focused generator per surface the 2025-2026 language growth added that
// the earlier generators never spelled. Every shape below was verified
// against the real checker before being emitted (a rejected seed is wasted
// budget), and each program carries a JS mirror pinning main() exactly.
// Verified laws the generators respect:
//   - `if let` needs a REFUTABLE pattern (a `..` rest or an all-fields struct
//     pattern is refused — bind with `let` instead), so struct patterns here
//     always carry one literal field; the else may be a block, a plain `else
//     if`, or another `else if let`; the no-else form is unit and is only
//     emitted where the next token cannot continue the expression.
//   - `while let` re-evaluates the expression every pass; the terminating
//     shapes here reassign the Option local inside the body or walk charAt
//     with an index the body advances. Labels apply exactly as on `while`.
//   - `?` propagates Result ONLY (Option `?` is refused), and a Result main's
//     Ok value is what the entry point returns — every generated main keeps
//     its inputs inside step's Ok corridor by construction.
//   - `unwrapOr`/`isSome`/`isNone`/`isOk`/`isErr` keep the receiver; `map`/
//     `mapErr`/`andThen` take a closure or a first-class fn and rebuild the
//     enum; `andThen` must return the SAME builtin enum.
//   - struct update `P { x: 7, ..base }` takes any subset of fields in any
//     order and copies the rest field-wise from a base read, never consumed
//     (a later write to the base leaves the update untouched — pinned in the
//     mirror); `P { ..base }` needs an annotation or explicit args when the
//     struct is generic.
//   - `'c' as string` builds the scalar's UTF-8 bytes; `s += c` appends a
//     bare char in place (`s + c` is refused, never emitted).
//   - a user variant named Some/None/Ok/Err shadows the built-ins for bare
//     ctor spelling ONLY inside its own unit (there Option.Some carries the
//     builtin; expected type cannot bring the bare name back); foreign units
//     keep bare = builtin and must qualify the foreign enum's own variants.

/** `if let` / `else if let` chains: expression chains, statement sites, refutable struct and tuple patterns, nested Some. */
function genIfLetProgram(r) {
  let s = "";
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  let x0 = 0;
  // Site A (always): the flat chain over an Option and a Result scrutinee.
  const someVal = r.int(1, 9);
  const optSome = r.chance(0.6);
  const okVal = r.int(10, 40);
  const resOk = r.chance(0.5);
  const midBool = r.chance(0.35);
  const m1 = r.int(2, 5);
  const midC = r.int(20, 29);
  main += `  let oA: Option[i32] = ${optSome ? `Some(${someVal})` : "None"};\n`;
  main += `  let rA: Result[i32, string] = ${resOk ? `Ok(${okVal})` : 'Err("gone")'};\n`;
  main += `  let vA = if let Some(x) = oA {\n    x * ${m1} + 1\n  } else if let Ok(y) = rA {\n    y\n`;
  if (midBool) {
    main += `  } else if ${r.int(30, 40)} > ${r.int(1, 29)} {\n    ${midC}\n`;
    main += `  } else {\n    7\n  };\n`;
    x0 += optSome ? someVal * m1 + 1 : resOk ? okVal : midC;
  } else {
    main += `  } else {\n    7\n  };\n`;
    x0 += optSome ? someVal * m1 + 1 : resOk ? okVal : 7;
  }
  main += `  x0 += vA;\n`;
  // Sites B..F: two to four of the smaller shapes, unique names per site.
  const sites = r.shuffle(["stmt", "struct", "tuple", "nested", "charAt", "noneNest", "nonePat"]).slice(0, r.int(2, 4));
  const structSite = sites.includes("struct");
  if (structSite) s += `struct SP {\n  x: i32,\n  y: i32,\n}\n`;
  for (const site of sites) {
    if (site === "stmt") {
      // The no-else form is unit; the next line starts with `x0`, which
      // cannot continue the expression, so no semicolon is needed.
      const k = r.int(3, 12);
      main += `  let oB: Option[i32] = Some(${k});\n`;
      main += `  if let Some(x) = oB {\n    x0 += x * 3;\n  }\n`;
      x0 += k * 3;
    } else if (site === "struct") {
      const ax = r.int(1, 5);
      const by = r.int(6, 20);
      main += `  let pC = SP { x: ${ax}, y: ${by} };\n`;
      main += `  if let SP { x: ${ax}, y } = pC {\n    x0 += y * 10;\n  } else {\n    x0 += 1;\n  }\n`;
      x0 += by * 10;
    } else if (site === "tuple") {
      const lit = r.int(0, 6);
      main += `  let tD = (${lit}, Some("ab"));\n`;
      main += `  if let (${lit}, Some(sD)) = tD {\n    x0 += sD.len() * 5;\n  } else {\n    x0 += 2;\n  }\n`;
      x0 += 10;
    } else if (site === "nested") {
      const k = r.int(2, 8);
      const innerSome = r.chance(0.7);
      main += `  let ooE: Option[Option[i32]] = ${innerSome ? `Some(Some(${k}))` : "Some(None)"};\n`;
      main += `  if let Some(innerE) = ooE {\n    if let Some(xE) = innerE {\n      x0 += xE * 4;\n    } else {\n      x0 += 1;\n    }\n  } else {\n    x0 += 2;\n  }\n`;
      x0 += innerSome ? k * 4 : 1;
    } else if (site === "noneNest") {
      // Bare-None unification: the annotation's expected type drives the
      // bare `None` and the bare `Some(None)` ctor spellings, and the bare
      // `None` PATTERN answers the inner arm. The scrutinee is Some(None)
      // or None; both arms fold distinct values.
      const someNone = r.chance(0.5);
      main += `  let ooN: Option[Option[i32]] = ${someNone ? "Some(None)" : "None"};\n`;
      main += `  match ooN {\n    Some(innerN) => {\n      match innerN {\n        Some(vN) => { x0 += vN; }\n        None => { x0 += 1; }\n      }\n    }\n    None => { x0 += 5; }\n  }\n`;
      x0 += someNone ? 1 : 5;
    } else if (site === "nonePat") {
      // A bare `None` refutable pattern in if-let, plus the same expected
      // type unifying a bare `Some(None)` one level up.
      const isNone = r.chance(0.5);
      main += `  let oP: Option[i32] = ${isNone ? "None" : `Some(${r.int(1, 9)})`};\n`;
      main += `  if let None = oP {\n    x0 += 10;\n  } else {\n    x0 += 3;\n  }\n`;
      main += `  let ooP: Option[Option[i32]] = Some(None);\n`;
      main += `  if let Some(None) = ooP {\n    x0 += 7;\n  } else {\n    x0 += 2;\n  }\n`;
      x0 += (isNone ? 10 : 3) + 7;
    } else {
      const word = r.pick(["Zq", "ab9", "Q7", "moon"]);
      const idx = r.int(0, word.length - 1);
      const code = word.charCodeAt(idx);
      main += `  if let Some(cF) = "${word}".charAt(${idx}) {\n    x0 += cF as i32 / 8;\n  } else {\n    x0 += 3;\n  }\n`;
      x0 += Math.floor(code / 8);
    }
  }
  main += `  return x0;\n}\n`;
  return { src: sprinkleComment(r, s + main), expect: x0 };
}

/** `while let`: Option-local drains, labeled charAt walks, and a labeled for carrying a while let that breaks the outer label. */
function genWhileLetProgram(r) {
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  let x0 = 0;
  const sites = r.shuffle(["drain", "walk", "nest"]).slice(0, r.int(1, 3));
  for (let t = 0; t < sites.length; t++) {
    const site = sites[t];
    if (site === "drain") {
      const k = r.int(1, 6);
      main += `  let mut o${t}: Option[i32] = Some(${k});\n  let mut s${t} = 0;\n`;
      main += `  while let Some(v${t}) = o${t} {\n    s${t} += v${t};\n    o${t} = if v${t} > 1 { Some(v${t} - 1) } else { None };\n  }\n`;
      main += `  x0 += s${t};\n`;
      x0 += (k * (k + 1)) / 2;
    } else if (site === "walk") {
      const word = r.pick(["abXcd", "rho", "aXb", "Xq", "moor"]);
      const skipA = word.includes("a");
      const breakX = word.includes("X");
      let walkSum = 0;
      let stop = word.length;
      for (let i = 0; i < word.length; i++) {
        const ch = word[i];
        if (breakX && ch === "X") {
          stop = i + 1;
          break;
        }
        if (skipA && ch === "a") continue;
        walkSum += Math.floor(word.charCodeAt(i) / 16);
      }
      main += `  let mut i${t} = 0;\n  let mut s${t} = 0;\n`;
      main += `  walk${t}: while let Some(c${t}) = "${word}".charAt(i${t}) {\n    i${t} += 1;\n`;
      if (breakX) main += `    if c${t} == 'X' {\n      break walk${t};\n    }\n`;
      if (skipA) main += `    if c${t} == 'a' {\n      continue walk${t};\n    }\n`;
      main += `    s${t} += c${t} as i32 / 16;\n  }\n`;
      main += `  x0 += s${t} * 10 + i${t};\n`;
      x0 += walkSum * 10 + stop;
    } else {
      // A labeled for whose body drains an Option local; a data-dependent
      // break on the outer label leaves both loops early.
      const n0 = r.int(2, 3);
      const guard = r.chance(0.5);
      let hits = 0;
      outer: for (let i = 0; i < n0; i++) {
        let o = 2;
        for (;;) {
          if (guard && o === 1 && i === 1) break outer;
          hits += o;
          o -= 1;
          if (o < 0) break;
        }
        hits += 100;
      }
      main += `  let mut hits${t} = 0;\n`;
      main += `  outer${t}: for i${t} in 0..${n0} {\n`;
      main += `    let mut o${t}: Option[i32] = Some(2);\n`;
      main += `    while let Some(w${t}) = o${t} {\n`;
      if (guard) main += `      if w${t} == 1 && i${t} == 1 {\n        break outer${t};\n      }\n`;
      main += `      hits${t} += w${t};\n`;
      main += `      o${t} = if w${t} > 0 { Some(w${t} - 1) } else { None };\n`;
      main += `    }\n`;
      main += `    hits${t} += 100;\n`;
      main += `  }\n`;
      main += `  x0 += hits${t};\n`;
      x0 += hits;
    }
  }
  main += `  return x0;\n}\n`;
  return { src: sprinkleComment(r, main), expect: x0 };
}

/** `main -> Result[T, E]` as one `?` chain: helper steps, a loop of `?`, and an optional `if let Ok` tail — Ok by construction. */
function genResultMainProgram(r) {
  const stringErr = r.chance(0.6);
  const errType = stringErr ? "string" : "Fail";
  const k = r.int(2, 5);
  // step's Ok corridor must cover every input main feeds it — the `?` chain
  // AND the `if let Ok` tail's step(t), where t itself can reach
  // 612 + 3*2566 + k*t — so the lim sits an order of magnitude above the
  // worst case; the Err arms exist and are checked, never run.
  const lim = r.int(12000, 40000);
  const floor = -(r.int(0, 8));
  let s = "";
  if (stringErr) {
    s += `fn step(n: i32) -> Result[i32, string] {\n  if n > ${lim} {\n    return Err("too big");\n  }\n  if n < ${floor} {\n    return Err("too small");\n  }\n  Ok(n * ${k} + 1)\n}\n`;
  } else {
    s += `enum Fail {\n  Bad,\n  Worse(i32),\n}\n`;
    s += `fn step(n: i32) -> Result[i32, Fail] {\n  if n > ${lim} {\n    return Err(Fail.Bad);\n  }\n  if n < ${floor} {\n    return Err(Fail.Worse(n));\n  }\n  Ok(n * ${k} + 1)\n}\n`;
  }
  const n0 = r.int(1, 20);
  const a = n0 * k + 1;
  const b = (a + 1) * k + 1;
  const loopN = r.int(0, 3);
  const withIfLet = r.chance(0.5);
  let t = a + b;
  for (let i = 0; i < loopN; i++) t += (b + i) * k + 1;
  s += `fn main() -> Result[i32, ${errType}] {\n`;
  s += `  let a = step(${n0})?;\n`;
  s += `  let b = step(a + 1)?;\n`;
  s += `  let mut t = a + b;\n`;
  if (loopN > 0) s += `  for i in 0..${loopN} {\n    t += step(b + i)?;\n  }\n`;
  let ifLetAdd = 0;
  if (withIfLet) {
    ifLetAdd = (t * k + 1) % 1000;
    s += `  if let Ok(v) = step(t) {\n    t += v % 1000;\n  }\n`;
  }
  s += `  Ok(t)\n}\n`;
  return { src: sprinkleComment(r, s), expect: t + ifLetAdd };
}

/** Option/Result builtin method chains: isSome/isOk tests, unwrapOr, map over a closure or a first-class fn, mapErr, andThen — from locals, constructors and Map.get receivers. */
function genOptMethodsProgram(r) {
  let s = "";
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  let x0 = 0;
  const k = r.int(1, 9);
  const present = r.chance(0.6);
  main += `  let oInt: Option[i32] = ${present ? `Some(${k})` : "None"};\n`;
  const sitePool = r.shuffle(["unwrap", "mapCtor", "andThenOpt", "resultOk", "mapErr", "andThenRes", "mapGet", "getOr", "strOpt", "flags", "getOrLoop", "bareNone", "okOrPlain"]).slice(0, r.int(3, 5));
  for (const site of sitePool) {
    if (site === "unwrap") {
      const fb = r.int(20, 30);
      main += `  x0 += oInt.unwrapOr(${fb});\n`;
      x0 += present ? k : fb;
    } else if (site === "mapCtor") {
      const v = k + 2;
      main += `  x0 += Some(${v}).map(fn(x: i32) -> i32 { x * 2 + 1 }).unwrapOr(0);\n`;
      x0 += v * 2 + 1;
    } else if (site === "andThenOpt") {
      const t3 = r.int(2, 12);
      main += `  x0 += Some(${k}).andThen(fn(x: i32) -> Option[i32] { if x > ${t3} { Some(x * 10) } else { None } }).unwrapOr(0);\n`;
      x0 += k > t3 ? k * 10 : 0;
    } else if (site === "resultOk") {
      const ok = r.chance(0.5);
      const k2 = r.int(1, 9);
      main += `  let rInt: Result[i32, string] = ${ok ? `Ok(${k2})` : 'Err("msg")'};\n`;
      main += `  if rInt.isOk() {\n    x0 += rInt.unwrapOr(0) * 10;\n  } else {\n    x0 += 7;\n  }\n`;
      x0 += ok ? k2 * 10 : 7;
    } else if (site === "mapErr") {
      // The receiver is a typed local: a bare `Ok(k)` spells no E,
      // and the chained mapErr fns cannot infer it. The remapped payload is
      // observed through a match, not unwrapOr — on an Err, unwrapOr answers
      // the FALLBACK and the remap would stay unobservable.
      const ok = r.chance(0.4);
      const word = r.pick(["abc", "oops", "z"]);
      const k4 = r.int(2, 8);
      main += `  let rErr: Result[i32, string] = ${ok ? `Ok(${k4})` : `Err("${word}")`};\n`;
      main += `  x0 += match rErr.mapErr(fn(e: string) -> i32 { e.len() }).mapErr(fn(n: i32) -> i32 { n * 3 }) {\n    Ok(v) => v,\n    Err(code) => code,\n  };\n`;
      x0 += ok ? k4 : word.length * 3;
    } else if (site === "andThenRes") {
      const t6 = r.int(3, 12);
      main += `  x0 += Ok(${k}).andThen(fn(x: i32) -> Result[i32, string] { if x > ${t6} { Ok(x + 1) } else { Err("small") } }).unwrapOr(0);\n`;
      x0 += k > t6 ? k + 1 : 0;
    } else if (site === "mapGet") {
      const has = r.chance(0.6);
      const f7 = r.int(11, 19);
      main += `  let mOpt: Map[string, i32] = Map.new();\n`;
      if (has) main += `  mOpt.set("k", ${k});\n`;
      main += `  x0 += mOpt.get("k").map(fn(v: i32) -> i32 { v + 3 }).unwrapOr(${f7});\n`;
      x0 += has ? k + 3 : f7;
    } else if (site === "getOr") {
      // Map.getOr: the value at the key when present, the fallback otherwise
      // — and the fallback is ALWAYS evaluated (rho has no lazy arguments),
      // which this site pins observably: the fallback is a call that bumps a
      // shared cell, and the cell's final count (exactly one per getOr call,
      // present or missing) folds into x0. The two results land in locals
      // first, so the fold never depends on operand evaluation order.
      const has = r.chance(0.6);
      const fb = r.int(40, 60);
      main += `  let mGo: Map[string, i32] = Map.new();\n`;
      if (has) main += `  mGo.set("hit", ${k});\n`;
      main += `  let mut fbCell = 0;\n`;
      main += `  let bump = fn() -> i32 {\n    fbCell += 1;\n    ${fb}\n  };\n`;
      main += `  let got = mGo.getOr("hit", bump());\n  let miss = mGo.getOr("miss", bump());\n  x0 += got + miss + fbCell;\n`;
      x0 += (has ? k : fb) + fb + 2;
    } else if (site === "strOpt") {
      const has = r.chance(0.5);
      main += `  let sOpt: Option[string] = ${has ? 'Some("ab")' : "None"};\n`;
      main += `  x0 += sOpt.unwrapOr("wxyz").len();\n`;
      x0 += has ? 2 : 4;
    } else if (site === "getOrLoop") {
      // The counting idiom: getOr drives a set-and-bump loop, hits and
      // misses interleaved, the absent key answering its fallback at the
      // read-back. The mirror is the same fold in JS.
      const words = r.pick([["alpha", "beta", "alpha"], ["w", "w", "w", "v"], ["x", "y", "z", "x", "y"]]);
      const fb = r.int(1, 5);
      main += `  let counts: Map[string, i32] = Map.new();\n`;
      for (const w of words) main += `  counts.set(${JSON.stringify(w)}, counts.getOr(${JSON.stringify(w)}, 0) + 1);\n`;
      main += `  x0 += counts.getOr(${JSON.stringify(words[0])}, -1) * 10 + counts.getOr("absent", ${fb});\n`;
      const counts = {};
      for (const w of words) counts[w] = (counts[w] ?? 0) + 1;
      x0 += (counts[words[0]] ?? -1) * 10 + fb;
    } else if (site === "bareNone") {
      // The bare None literal in a generic body: the sibling arm fixes the
      // payload, the generic re-resolves per instantiation, and the churn
      // loop replays both spellings per iteration. The bare `None` under a
      // string instantiation must answer the string fallback, under i32 the
      // numeric one.
      s += `fn pickOpt[T](o: Option[T], fb: T) -> T {\n  match o {\n    Option.Some(v) => v,\n    None => fb,\n  }\n}\n`;
      const iters = r.int(2, 5);
      main += `  let mut acc = 0;\n  let sn: Option[string] = None;\n  let mut j = 0;\n  while j < ${iters} {\n    acc += pickOpt(Some(j), -1);\n    acc += pickOpt(None, 1);\n    acc += pickOpt(sn, "ab").len();\n    j += 1;\n  }\n  x0 += acc;\n`;
      for (let j = 0; j < iters; j++) x0 += j + 1 + 2;
    } else if (site === "okOrPlain") {
      // The plain Option-to-Result bridge, no `?`: the in-scope Option
      // answers a Result the i32 main still consumes — unwrapOr over both
      // faces (the Some payload and the fallback on None) plus the isErr
      // test.
      const fb = r.int(30, 40);
      main += `  let bridged = oInt.okOr("gap");\n`;
      main += `  x0 += bridged.unwrapOr(${fb});\n`;
      main += `  if bridged.isErr() {\n    x0 += 3;\n  }\n`;
      x0 += (present ? k : fb) + (!present ? 3 : 0);
    } else {
      const kind = r.pick(["isNone", "isErr"]);
      if (kind === "isNone") {
        main += `  if oInt.isNone() {\n    x0 += 31;\n  }\n`;
        x0 += !present ? 31 : 0;
      } else {
        main += `  if Err("no").isErr() {\n    x0 += 41;\n  }\n`;
        x0 += 41;
      }
    }
  }
  // A first-class fn through map: the bare function name as the argument.
  if (r.chance(0.4)) {
    const d1 = r.int(3, 7);
    main = `fn dbl(x: i32) -> i32 {\n  x * 2\n}\n` + main;
    main += `  x0 += Some(${d1}).map(dbl).unwrapOr(0);\n`;
    x0 += d1 * 2;
  }
  main += `  return x0;\n}\n`;
  return { src: sprinkleComment(r, s + main), expect: x0 };
}

/**
 * The okOr family: the Option-to-Result bridge (methods.ts's enum-method
 * law) and its `?` composition. `opt.okOr(err)` answers Ok(v) on the
 * carrying variant and Err(err) on None, the argument's own type the
 * answer's error type F — so `opt.okOr(err)?` is the drawn cross-kind lift
 * inside a `-> Result[..]` fn (a bare Option `?` there is refused, the
 * same-kind path only). Beside the bridge: the same-kind Option `?` (its own
 * Option-returning fn: Some unwraps, None returns the fn's None), the plain
 * consumptions (unwrapOr, isErr/isOk, a match naming the payload variant),
 * and receivers from every source the checker types without help — a
 * literal, a typed local, a Map.get, a helper fn's answer. One error type
 * per program (a string, or an enum with and without a payload variant —
 * okOr's F is inferred at the argument, so both spellings ride). Every
 * program is mirror-checked (main()'s exact value).
 */
function genOkOrProgram(r) {
  let s = "";
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  let x0 = 0;
  const withEnum = r.chance(0.5);
  const withPayload = withEnum && r.chance(0.5);
  const errType = withEnum ? "Fail" : "string";
  if (withEnum) {
    s += `enum Fail {\n  Miss,\n`;
    if (withPayload) s += `  Deep(i32),\n`;
    s += `}\n`;
  }
  const words = ["absent", "gone", "miss", "void"];
  // The bridge's error spellings, drawn once each so the mirror pins the
  // same values the source spells: with a payload variant the draws mix the
  // bare Miss and a payload-carrying Deep(const).
  const errExpr = () => {
    if (!withEnum) return `"${r.pick(words)}"`;
    if (withPayload && r.chance(0.4)) return `Fail.Deep(${r.int(1, 9)})`;
    return "Fail.Miss";
  };
  const k = r.int(2, 6);
  const thr = r.int(3, 12);
  const twoStep = r.chance(0.5);
  const earlyExit = withPayload && r.chance(0.6);
  const tailPlus = r.chance(0.5);
  const e0 = errExpr();
  const e1 = errExpr();
  s += `fn bridge(a: Option[i32], b: Option[i32]) -> Result[i32, ${errType}] {\n`;
  s += `  let v = a.okOr(${e0})?;\n`;
  if (twoStep) s += `  let w = b.okOr(${e1})?;\n`;
  if (earlyExit) s += `  if v > ${thr} {\n    return Err(Fail.Deep(v));\n  }\n`;
  s += `  Ok(v * ${k}${twoStep ? " + w" : ""}${tailPlus ? " + 1" : ""})\n`;
  s += `}\n`;
  // The bridge's exact semantics in the mirror: each `?` lifts the Ok
  // payload or short-circuits with the drawn error, and the payload-carrying
  // early exit folds the unwrapped value into the error. The kinds map onto
  // the drawn match arms' folds below.
  const bridge = (a, b) => {
    if (a === null) return { kind: "err0" };
    const v = a;
    let w;
    if (twoStep) {
      if (b === null) return { kind: "err1" };
      w = b;
    }
    if (earlyExit && v > thr) return { kind: "deep", d: v };
    return { kind: "ok", v: v * k + (twoStep ? w : 0) + (tailPlus ? 1 : 0) };
  };
  // A drawn error spelling's payload (Fail.Deep(c)), or undefined for Miss.
  const drawnDeep = (e) => {
    const mo = /^Fail\.Deep\((\d+)\)$/.exec(e);
    return mo ? Number(mo[1]) : undefined;
  };

  // The callers: 2-3 bridge calls, each over its own pair of Option sources
  // (a literal, a typed local, a Map.get, a helper fn's answer), each
  // consumed by the match shape the error type carries.
  const MISS_C = r.int(2, 9);
  const withHalf = r.chance(0.25);
  if (withHalf) {
    s += `fn half(n: i32) -> Option[i32] {\n  if n % 2 == 0 {\n    Some(n / 2)\n  } else {\n    None\n  }\n}\n`;
  }
  let mapDeclared = false;
  const mapKV = r.int(1, 20);
  const calls = r.int(2, 3);
  for (let ci = 0; ci < calls; ci++) {
    // Each side draws its payload (null = None) and a source spelling; the
    // map's one set value is the payload its present get must answer.
    const sides = [];
    for (let side = 0; side < 2; side++) {
      const present = r.chance(0.65);
      const payload = present ? r.int(1, 20) : null;
      const roll = r.int(0, withHalf ? 3 : 2);
      if (roll === 0) {
        sides.push({ spelling: payload === null ? "None" : `Some(${payload})`, payload });
      } else if (roll === 1) {
        const name = `o${ci}${side}`;
        main += `  let ${name}: Option[i32] = ${payload === null ? "None" : `Some(${payload})`};\n`;
        sides.push({ spelling: name, payload });
      } else if (roll === 2) {
        if (!mapDeclared) {
          main += `  let mut mOpt: Map[string, i32] = Map.new();\n  mOpt.set("k", ${mapKV});\n`;
          mapDeclared = true;
        }
        sides.push({ spelling: payload === null ? `mOpt.get("zz")` : `mOpt.get("k")`, payload: payload === null ? null : mapKV });
      } else {
        // The helper: an even feed answers Some(feed / 2), an odd feed None.
        const feed = payload === null ? r.int(1, 9) * 2 + 1 : payload * 2;
        sides.push({ spelling: `half(${feed})`, payload });
      }
    }
    const A = sides[0].spelling;
    const B = sides[1].spelling;
    const res = bridge(sides[0].payload, sides[1].payload);
    // The drawn match shape picks the Err arm's fold; the mirror folds the
    // same arm on the bridge's mirrored answer.
    if (withEnum && withPayload && r.chance(0.5)) {
      main += `  match bridge(${A}, ${B}) {\n    Ok(v) => { x0 += v; }\n    Err(Fail.Deep(d)) => { x0 += d * 10 + 1; }\n    Err(_) => { x0 += ${MISS_C}; }\n  }\n`;
      let fold;
      if (res.kind === "ok") {
        fold = res.v;
      } else if (res.kind === "deep") {
        fold = res.d * 10 + 1;
      } else {
        const drawn = drawnDeep(res.kind === "err0" ? e0 : e1);
        // A drawn Fail.Miss error takes the bare arm's const.
        fold = drawn === undefined ? MISS_C : drawn * 10 + 1;
      }
      x0 = w32(x0 + fold);
    } else if (!withEnum && r.chance(0.4)) {
      main += `  match bridge(${A}, ${B}) {\n    Ok(v) => { x0 += v * ${k}; }\n    Err(e) => { x0 += e.len() + ${MISS_C}; }\n  }\n`;
      // The drawn spellings carry their quotes (they emit verbatim), so the
      // mirrored len is the quoted literal's inner content.
      const errLen = (e) => JSON.parse(e).length;
      x0 = w32(x0 + (res.kind === "ok" ? res.v * k : (res.kind === "err0" ? errLen(e0) : errLen(e1)) + MISS_C));
    } else {
      main += `  match bridge(${A}, ${B}) {\n    Ok(v) => { x0 += v * ${k}; }\n    Err(_) => { x0 += ${MISS_C}; }\n  }\n`;
      x0 = w32(x0 + (res.kind === "ok" ? res.v * k : MISS_C));
    }
  }
  // The plain bridge, no `?`: the Some face answers the payload, the None
  // face the drawn error — each observed through unwrapOr and the isErr
  // test.
  if (r.chance(0.6)) {
    const pv = r.int(1, 15);
    const fb = r.int(20, 30);
    const pe = errExpr();
    const ne = errExpr();
    const fb2 = r.int(3, 9);
    const c2 = r.int(1, 5);
    main += `  let bridged = Some(${pv}).okOr(${pe});\n`;
    main += `  x0 += bridged.unwrapOr(${fb});\n`;
    main += `  if bridged.isErr() {\n    x0 += 3;\n  }\n`;
    x0 = w32(x0 + pv);
    main += `  let no: Option[i32] = None;\n  let missed = no.okOr(${ne});\n`;
    main += `  x0 += missed.unwrapOr(${fb2});\n`;
    main += `  if missed.isErr() {\n    x0 += ${c2};\n  }\n`;
    x0 = w32(x0 + fb2 + c2);
  }
  // The same-kind Option `?` beside the bridge: Some unwraps into the body,
  // None returns the fn's own None — the law a bare Option `?` under a
  // Result return refuses.
  if (r.chance(0.6)) {
    const d1 = r.int(3, 9);
    const c3 = r.int(1, 7);
    s += `fn optId(o: Option[i32]) -> Option[i32] {\n  let v = o?;\n  Some(v * 2 + 1)\n}\n`;
    main += `  x0 += optId(Some(${d1})).unwrapOr(0);\n`;
    main += `  if optId(None).isNone() {\n    x0 += ${c3};\n  }\n`;
    x0 = w32(x0 + d1 * 2 + 1 + c3);
  }
  main += `  return x0;\n}\n`;
  return { src: sprinkleComment(r, s + main), expect: x0 };
}

/** Struct update `..base`: subset overrides in any order, base-only copies, a base-as-call, the copy law under a later base write, and the generic spellings. */
function genStructUpdateProgram(r) {
  let s = "";
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  let x0 = 0;
  const withStr = r.chance(0.7);
  const bx = r.int(1, 9);
  const by = r.int(10, 19);
  const bs = r.pick(["ab", "wheel"]);
  if (withStr) s += `struct P {\n  x: i32,\n  y: i32,\n  s: string,\n}\n`;
  else s += `struct P {\n  x: i32,\n  y: i32,\n}\n`;
  main += `  let base = P { x: ${bx}, y: ${by}${withStr ? `, s: "${bs}"` : ""} };\n`;
  // 1-2 override fields in random order; the rest copy field-wise.
  const fieldNames = withStr ? ["x", "y", "s"] : ["x", "y"];
  const listed = r.shuffle([...fieldNames]).slice(0, r.int(1, 2));
  const ovX = r.int(20, 29);
  const ovY = r.int(30, 39);
  const ovS = r.pick(["z", "long"]);
  const valOf = (n) => (n === "x" ? String(ovX) : n === "y" ? String(ovY) : `"${ovS}"`);
  main += `  let u1 = P { ${listed.map((n) => `${n}: ${valOf(n)}`).join(", ")}, ..base };\n`;
  const u1x = listed.includes("x") ? ovX : bx;
  const u1y = listed.includes("y") ? ovY : by;
  const u1sLen = (listed.includes("s") ? ovS : bs).length;
  main += `  x0 += u1.x * 1000 + u1.y * 10${withStr ? ` + u1.s.len()` : ""};\n`;
  x0 += u1x * 1000 + u1y * 10 + (withStr ? u1sLen : 0);
  // Base-only: the plain field-wise copy.
  main += `  let u2 = P { ..u1 };\n  x0 += u2.x * 7 + u2.y;\n`;
  x0 += u1x * 7 + u1y;
  // The copy law: a later write to the base leaves earlier updates untouched.
  if (r.chance(0.5)) {
    main += `  let mut mb = P { x: 1, y: 2${withStr ? `, s: "hey"` : ""} };\n`;
    main += `  let u3 = P { x: 4, ..mb };\n`;
    main += `  mb.y += 10;\n`;
    if (withStr) main += `  mb.s += "!";\n`;
    main += `  x0 += u3.x * 5 + u3.y${withStr ? ` + u3.s.len()` : ""};\n`;
    x0 += 4 * 5 + 2 + (withStr ? 3 : 0);
  }
  // The base may be a call result.
  if (r.chance(0.4)) {
    const mkx = r.int(3, 6);
    s += `fn mkP() -> P {\n  P { x: ${mkx}, y: 6${withStr ? `, s: "mk"` : ""} }\n}\n`;
    main += `  let u4 = P { x: 8, ..mkP() };\n  x0 += u4.x + u4.y;\n`;
    x0 += 8 + 6;
  }
  // The generic spellings: explicit args when listed, annotation when base-only.
  if (r.chance(0.4)) {
    s += `struct G[T] {\n  a: T,\n  b: T,\n}\n`;
    const gw = r.pick(["p", "abc"]);
    main += `  let g = G { a: 1, b: 2 };\n  let gu = G[i32] { a: 9, ..g };\n`;
    main += `  let gs: G[string] = G { a: "${gw}", b: "qq" };\n  let gsu: G[string] = G { ..gs };\n`;
    main += `  x0 += gu.a * 10 + gu.b + gsu.b.len();\n`;
    x0 += 92 + 2;
  }
  main += `  return x0;\n}\n`;
  return { src: sprinkleComment(r, s + main), expect: x0 };
}

/** `char as string` and `s += c`: UTF-8 byte laws for ASCII, 2-byte and astral scalars, with a loop of appends. */
function genCharStringProgram(r) {
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  let x0 = 0;
  const c1 = r.pick(["x", "q", "A"]);
  const wide = r.chance(0.6);
  main += `  let c1 = '${c1}';\n`;
  main += `  let t = c1 as string;\n  x0 += t.len();\n`;
  x0 += 1;
  if (wide) {
    main += `  let c2 = 'é';\n`;
    main += `  let u = c2 as string;\n  x0 += u.len() * 10;\n`;
    x0 += 20;
  }
  main += `  let mut s = "a";\n  s += c1;\n`;
  let sLen = 1 + 1;
  const iters = r.int(1, 3);
  main += `  for i in 0..${iters} {\n    s += c1;\n  }\n`;
  sLen += iters;
  if (wide) {
    main += `  s += c2;\n`;
    sLen += 2;
  }
  main += `  x0 += s.len() * 100;\n`;
  x0 += sLen * 100;
  if (r.chance(0.5)) {
    main += `  if c1 as string == "${c1}" {\n    x0 += 7;\n  }\n`;
    x0 += 7;
  }
  if (r.chance(0.4)) {
    main += `  let c3 = '\u{1D54F}';\n  let w = c3 as string;\n  x0 += w.len() * 2;\n`;
    x0 += 8;
  }
  main += `  return x0;\n}\n`;
  return { src: sprinkleComment(r, main), expect: x0 };
}

/** math.pi()/e() through a std import: comparisons, truncation folds, exact sqrt/pow, and pi inside a loop. Compiled through compileProject with the std resolver. */
function genMathProgram(r) {
  let main = `import "../math";\n\nfn main() -> i32 {\n  let mut acc = 0;\n`;
  let x0 = 0;
  main += `  let p = math.pi();\n  let e = math.e();\n`;
  main += `  if p > 3.14 && p < 3.15 {\n    acc += 1;\n  }\n  if e > 2.71 && e < 2.72 {\n    acc += 2;\n  }\n`;
  x0 += 3;
  main += `  acc += (p * 10.0) as i32;\n  acc += (e * 10.0) as i32;\n`;
  x0 += 31 + 27;
  const sq = r.pick([0, 1, 4, 9, 16, 25]);
  main += `  acc += math.sqrt(${sq}.0) as i32;\n`;
  x0 += Math.floor(Math.sqrt(sq));
  if (r.chance(0.6)) {
    const pk = r.int(2, 10);
    main += `  acc += math.pow(2.0, ${pk}.0) as i32;\n`;
    x0 += 2 ** pk;
  }
  if (r.chance(0.5)) {
    main += `  for i in 0..3 {\n    acc += (p * 2.0 + (i as f64) * 1.0) as i32;\n  }\n`;
    x0 += 6 + 7 + 8;
  }
  main += `  return acc;\n}\n`;
  return { src: sprinkleComment(r, main), expect: x0, std: ["math"] };
}

/**
 * The cross-unit bare-ctor gate shape as a three-file project: BOTH units
 * mention Option/Result in struct fields AND enum payloads, main mixes bare
 * and qualified builtin ctor spellings against both units' expected types,
 * foreign enum variants are only ever constructed qualified, and — when the
 * shadow switch is on — store.rho declares a user enum whose Some/None
 * shadow the built-ins THERE: bare `Some(flag)` builds the user variant
 * while `Option.Some` carries the builtin in that same unit, and main's
 * bare spellings stay builtin (a foreign shadow neither hijacks nor hides).
 */
function genCrossUnitProject(r) {
  const shadow = r.chance(0.35);
  const lbl = r.pick(["l", "tag"]);
  const boxN = r.int(1, 9);
  const cellV = r.int(1, 9);
  const halfOk = r.chance(0.5);
  const halfK = r.int(5, 9);
  const halfWord = r.pick(["h", "half"]);
  const slotFlag = r.chance(0.34) ? "Ok(true)" : r.chance(0.5) ? "Ok(false)" : `Err(${r.int(1, 5)})`;
  const slotN = r.chance(0.5) ? `Some(${r.int(1, 9)})` : "None";
  const nestedV = r.int(1, 9);
  const twoOk = r.chance(0.5);
  const ownV = r.int(2, 9);
  const shadowFlag = r.chance(0.5);
  let x0 = 0;

  let box = [
    "pub struct Box {",
    "  label: Option[string],",
    "  n: Option[i32],",
    "}",
    "",
    "pub enum Cell {",
    "  Full(Option[i32]),",
    "  Half(Result[i32, string]),",
    "  Empty,",
    "}",
    "",
    "pub fn lift(label: Option[string], n: Option[i32]) -> i32 {",
    '  label.unwrapOr("none").len() * 100 + n.unwrapOr(7)',
    "}",
    "",
  ].join("\n");
  let store = [
    "pub struct Slot {",
    "  flag: Result[bool, i32],",
    "  n: Option[i32],",
    "}",
    "",
    "pub enum Item {",
    "  One(Option[bool]),",
    "  Nested(Option[Option[i64]]),",
    "  Two(Result[string, i32]),",
    "}",
    "",
    "pub fn weigh(flag: Result[bool, i32], n: Option[i32]) -> i32 {",
    "  let mut acc = n.unwrapOr(7);",
    "  match flag {",
    "    Ok(b) => {",
    "      if b {",
    "        acc += 10;",
    "      } else {",
    "        acc += 20;",
    "      }",
    "    }",
    "    Err(code) => { acc += code; }",
    "  }",
    "  acc",
    "}",
    "",
  ].join("\n");
  if (shadow) {
    // The owning unit's bare Some/None build the USER variant; the builtin
    // option there must spell Option.Some (expected type cannot bring the
    // bare name back once a visible user variant carries it).
    store += [
      "pub enum Maybe {",
      "  Some(bool),",
      "  None,",
      "}",
      "",
      "pub fn shadowPick(flag: bool) -> i32 {",
      "  let m: Maybe = Some(flag);",
      "  let quiet: Option[bool] = Option.Some(false);",
      "  let mut acc = 0;",
      "  if quiet.unwrapOr(true) {",
      "    acc += 1;",
      "  }",
      "  match m {",
      "    Maybe.Some(b) => {",
      "      let bonus = if b { 40 } else { 41 };",
      "      acc += bonus;",
      "    }",
      "    Maybe.None => { acc += 42; }",
      "  }",
      "  acc",
      "}",
      "",
    ].join("\n");
  }
  let main = ['import "box";', 'import "store";', "", "enum Own {", "  V(Option[i32]),", "  W,", "}", "", "fn main() -> i32 {", "  let mut x0 = 0;"].join("\n") + "\n";
  // Foreign struct literal: bare builtin ctors against the unit's field types.
  main += `  let b = box.Box { label: Some("${lbl}"), n: Some(${boxN}) };\n`;
  main += `  x0 += b.label.unwrapOr("").len() * 50 + b.n.unwrapOr(0);\n`;
  x0 += lbl.length * 50 + boxN;
  // Foreign fn call with bare builtin args.
  main += `  x0 += box.lift(Some("${lbl}"), None) / 100;\n`;
  x0 += Math.floor((lbl.length * 100 + 7) / 100);
  // Foreign enum variants: qualified paths, bare builtin payloads inside.
  const cellVal = halfOk ? `Half(Ok(${halfK}))` : `Half(Err("${halfWord}"))`;
  main += `  let c = box.Cell.Full(Some(${cellV}));\n`;
  main += `  let h = box.Cell.${cellVal};\n`;
  main += `  x0 += match c {\n    box.Cell.Full(o) => o.unwrapOr(0) * 10,\n    box.Cell.Half(_) => 1,\n    box.Cell.Empty => 100,\n  };\n`;
  x0 += cellV * 10;
  main += `  x0 += match h {\n    box.Cell.Full(o) => o.unwrapOr(0),\n    box.Cell.Half(rr) => rr.map(fn(v: i32) -> i32 { v + 1 }).unwrapOr(${halfWord.length}),\n    box.Cell.Empty => 1000,\n  };\n`;
  x0 += halfOk ? halfK + 1 : halfWord.length;
  main += `  x0 += match box.Cell.Empty {\n    box.Cell.Full(_) => 1,\n    box.Cell.Half(_) => 2,\n    box.Cell.Empty => 3,\n  };\n`;
  x0 += 3;
  // store: flat builtin ctors as args, struct literal, nested Option payload.
  const slotF = slotFlag.startsWith("Ok(true)") ? 10 : slotFlag.startsWith("Ok(false)") ? 20 : Number(slotFlag.slice(4, -1));
  const slotNv = slotN === "None" ? 7 : Number(slotN.slice(5, -1));
  main += `  x0 += store.weigh(${slotFlag}, ${slotN});\n`;
  x0 += slotNv + slotF;
  main += `  let sl = store.Slot { flag: ${slotFlag}, n: ${slotN} };\n  let _ = sl;\n`;
  main += `  let it = store.Item.Nested(Some(Some(${nestedV}i64)));\n`;
  main += `  if let store.Item.Nested(oo) = it {\n    if let Some(inner) = oo {\n      if let Some(v) = inner {\n        x0 += v as i32;\n      } else {\n        x0 += 1;\n      }\n    } else {\n      x0 += 2;\n    }\n  } else {\n    x0 += 4;\n  }\n`;
  x0 += nestedV;
  const twoWord = "t2";
  main += `  let it2 = store.Item.Two(${twoOk ? `Ok("${twoWord}")` : "Err(3)"});\n`;
  main += `  x0 += match it2 {\n    store.Item.One(bv) => if bv.unwrapOr(true) { 1 } else { 2 },\n    store.Item.Nested(_) => 3,\n    store.Item.Two(rr) => rr.unwrapOr("zzz").len(),\n  };\n`;
  x0 += twoOk ? twoWord.length : 3;
  // Own-unit enum: bare call-shaped ctor with a nested bare builtin, plus
  // the qualified spelling for the zero-payload variant.
  main += `  let own = V(Some(${ownV}));\n`;
  main += `  x0 += match own {\n    Own.V(o) => o.unwrapOr(0),\n    Own.W => 500,\n  };\n`;
  x0 += ownV;
  main += `  x0 += match Own.W {\n    Own.V(_) => 1,\n    Own.W => 4,\n  };\n`;
  x0 += 4;
  if (shadow) {
    main += `  x0 += store.shadowPick(${shadowFlag});\n`;
    // quiet is Option.Some(false), so the unwrapOr(true) guard adds nothing;
    // the bonus is the only contribution.
    x0 += shadowFlag ? 40 : 41;
  }
  main += `  return x0;\n}\n`;
  return {
    files: [
      ["box.rho", sprinkleComment(r, box)],
      ["store.rho", sprinkleComment(r, store)],
      ["main.rho", sprinkleComment(r, main)],
    ],
    expect: x0,
  };
}

// Weighted dispatch: the classic soup plus one focused shape per new
// surface. Weights are of the gen-mode slice only. The classic soup cedes
// 5 points to the bounds shapes instead of growing the count, keeping the
// The newest primitive surface, as a focused generator: splat / per-lane
// arithmetic / extract / replace over f32x4 and i32x4 lanes, plus checked
// and Unchecked window loads/stores over Array[f32], Array[i32] and Bytes.
// Every emitted value is exact in f32 (small integers; sqrt only over
// perfect squares), so the JS mirror computes main() bit-exactly: f32 folds
// truncate like rho's `as i32`, i32 folds wrap through |0 / Math.imul, and
// window stores update a shadow the later loads read. Windows stay in-bounds
// by construction — the bounds-refusal generators own the trapping shapes,
// and an Unchecked spelling is emitted only over provably fitting indexes.
function genSimdProgram(r) {
  const N = 16; // array element count: 4-wide windows fit at indexes 0..12
  const BN = 32; // bytes length: 16-byte windows fit at indexes 0..16
  const A1 = r.int(1, 3);
  const B1 = r.int(0, 5);
  const A2 = r.int(1, 3);
  const B2 = r.int(0, 9);
  // The mirrors of what main builds: fs[i] = (i*A1+B1) % 16 (exact in f32),
  // is[i] = (i*A2+B2) % 21 - 10, bytes = BN zero bytes.
  const fs = Array.from({ length: N }, (_, i) => (i * A1 + B1) % 16);
  const is = Array.from({ length: N }, (_, i) => ((i * A2 + B2) % 21) - 10);
  const bs = Buffer.alloc(BN, 0);
  let acc = 0;
  let main = `fn main() -> i32 {\n  let mut acc = 0;\n`;
  main += `  let mut fs: Array[f32] = Array.new();\n  let mut i = 0;\n  while i < ${N} {\n    fs.push(((i * ${A1} + ${B1}) % 16) as f32);\n    i = i + 1;\n  }\n`;
  main += `  let mut is: Array[i32] = Array.new();\n  i = 0;\n  while i < ${N} {\n    is.push((i * ${A2} + ${B2}) % 21 - 10);\n    i = i + 1;\n  }\n`;
  main += `  let mut bs = Bytes.new();\n  i = 0;\n  while i < ${BN} {\n    bs.push(0);\n    i = i + 1;\n  }\n`;

  const laneOf = (v) => `(${v}.0f32).f32x4Splat()`;
  const f32Fold = (expr, mirror) => {
    acc = (acc + Math.trunc(mirror)) | 0;
    return `  acc = acc + (${expr}) as i32;\n`;
  };
  const i32Fold = (expr, mirror) => {
    acc = (acc + mirror) | 0;
    return `  acc = acc + ${expr};\n`;
  };
  // sqrt inputs: perfect squares only, so the f32 sqrt is exact.
  const squares = [0, 1, 4, 9, 16];

  const ops = r.int(2, 5);
  for (let k = 0; k < ops; k++) {
    switch (r.int(0, 9)) {
      case 0: {
        // f32x4 splat + a binary op, one lane folded.
        const a = r.int(0, 9);
        const b = r.int(0, 9);
        const lane = r.int(0, 3);
        const op = r.pick(["f32x4Add", "f32x4Sub", "f32x4Mul", "f32x4Min", "f32x4Max"]);
        const value = op === "f32x4Add" ? a + b : op === "f32x4Sub" ? a - b : op === "f32x4Mul" ? a * b : op === "f32x4Min" ? Math.min(a, b) : Math.max(a, b);
        main += f32Fold(`${laneOf(a)}.${op}(${laneOf(b)}).f32x4ExtractLane(${lane})`, value);
        break;
      }
      case 1: {
        // f32x4 unary: abs / neg over a small value, sqrt over a square.
        const kind = r.int(0, 2);
        const lane = r.int(0, 3);
        if (kind === 2) {
          const x = r.pick(squares);
          main += f32Fold(`(${x}.0f32).f32x4Splat().f32x4Sqrt().f32x4ExtractLane(${lane})`, Math.fround(Math.sqrt(x)));
        } else {
          const x = r.int(0, 9);
          const value = kind === 0 ? x : -x;
          main += f32Fold(`(${x}.0f32).f32x4Splat().${kind === 0 ? "f32x4Abs" : "f32x4Neg"}().f32x4ExtractLane(${lane})`, value);
        }
        break;
      }
      case 2: {
        // i32x4 splat + wrap arithmetic or a bitwise op, one lane folded.
        const a = r.int(-100, 100);
        const b = r.int(-100, 100);
        const lane = r.int(0, 3);
        const op = r.pick(["i32x4Add", "i32x4Sub", "i32x4Mul", "i32x4And", "i32x4Or", "i32x4Xor"]);
        const value = op === "i32x4Add" ? (a + b) | 0 : op === "i32x4Sub" ? (a - b) | 0 : op === "i32x4Mul" ? Math.imul(a, b) : op === "i32x4And" ? a & b : op === "i32x4Or" ? a | b : a ^ b;
        main += i32Fold(`(${a}).i32x4Splat().${op}((${b}).i32x4Splat()).i32x4ExtractLane(${lane})`, value);
        break;
      }
      case 3: {
        // A checked f32 window load, two lanes folded (the shadow holds
        // the truth a prior store may have written).
        const at = r.int(0, N - 4);
        const l0 = r.int(0, 3);
        const l1 = r.int(0, 3);
        main += f32Fold(`fs.loadF32x4(${at}).f32x4ExtractLane(${l0})`, fs[at + l0]);
        main += f32Fold(`fs.loadF32x4(${at}).f32x4ExtractLane(${l1})`, fs[at + l1]);
        break;
      }
      case 4: {
        // A checked f32 window store: the splat lands in the shadow too.
        const at = r.int(0, N - 4);
        const v = r.int(10, 19);
        for (let e = 0; e < 4; e++) fs[at + e] = v;
        main += `  fs.storeF32x4(${at}, ${laneOf(v)});\n`;
        main += f32Fold(`fs.get(${at + r.int(0, 3)})`, v);
        break;
      }
      case 5: {
        // i32 windows: load (both spellings) or store (either spelling,
        // the shadow kept current either way).
        const at = r.int(0, N - 4);
        if (r.chance(0.5)) {
          const l0 = r.int(0, 3);
          const l1 = r.int(0, 3);
          main += i32Fold(`is.loadI32x4(${at}).i32x4ExtractLane(${l0})`, is[at + l0]);
          main += i32Fold(`is.loadI32x4Unchecked(${at}).i32x4ExtractLane(${l1})`, is[at + l1]);
        } else {
          const v = r.int(-50, 50);
          const useUnchecked = r.chance(0.5);
          for (let e = 0; e < 4; e++) is[at + e] = v;
          main += `  is.${useUnchecked ? "storeI32x4Unchecked" : "storeI32x4"}(${at}, (${v}).i32x4Splat());\n`;
          main += i32Fold(`is.get(${at + r.int(0, 3)})`, v);
        }
        break;
      }
      case 6: {
        // Bytes: a 16-byte i32 window, stored then read back through both
        // spellings (the byte index is arbitrary — no alignment law).
        const at = r.int(0, BN - 16);
        const v = r.int(1, 999) | 0;
        bs.writeInt32LE(v, at);
        main += `  bs.storeI32x4(${at}, (${v}).i32x4Splat());\n`;
        main += i32Fold(`bs.loadI32x4(${at}).i32x4ExtractLane(${r.int(0, 3)})`, v);
        main += i32Fold(`bs.loadI32x4Unchecked(${at}).i32x4ExtractLane(${r.int(0, 3)})`, v);
        break;
      }
      case 7: {
        // replaceLane: one lane of a splat overwritten, folded through it.
        const lane = r.int(0, 3);
        const other = r.int(0, 3);
        const base = r.int(0, 9);
        const over = r.int(10, 20);
        const a = r.int(0, 9);
        void base;
        main += i32Fold(
          `(${a}).i32x4Splat().i32x4ReplaceLane(${lane}, ${over}).i32x4ExtractLane(${other})`,
          other === lane ? over : a,
        );
        break;
      }
      case 8: {
        // The sliding-window shape the range analysis proves: a one-trip
        // while loop whose load the analysis renames; one lane folds.
        const start = r.int(0, 4);
        const lane = r.int(0, 3);
        main += `  let mut p = ${start};\n  while p < ${start + 1} {\n    let s = fs.loadF32x4(p);\n    acc = acc + (s.f32x4ExtractLane(${lane})) as i32;\n    p = p + 1;\n  }\n`;
        acc = (acc + Math.trunc(fs[start + lane])) | 0; // the body runs exactly once
        break;
      }
      default: {
        // An Unchecked f32 window load over a provably fitting index.
        const at = r.int(0, N - 4);
        const lane = r.int(0, 3);
        main += f32Fold(`fs.loadF32x4Unchecked(${at}).f32x4ExtractLane(${lane})`, fs[at + lane]);
        break;
      }
    }
  }
  main += `  return acc;\n}\n`;
  return { src: sprinkleComment(r, main), expect: acc | 0 };
}

// ---------- cov7 focused generators ----------
// Seven shallow families for the surfaces the grammar never generated (the
// cov7 audit's finding 2: no surface added after 12-17 23:23 rode a generated
// seed — slices, Show over user types, mut-self methods, From/? chains,
// light closures, indexed field writes, punning beyond the classic soup's
// one constructor shape). Each is total by construction, mirror-checked
// (the JS mirror computes `expect`), and terminates: slices and indexes are
// picked in range, mut methods only advance counters, the ? chain's error
// arm is a constant.

/**
 * genSliceProgram: create (literal, computed, annotated and deferred-init
 * spellings over Array[i32] and Bytes), index, whole-element write,
 * re-slice (a chain of two), iterate (`for v` and `for i, v`), the
 * getUnchecked spelling, a Slice[T] parameter fed a re-slice, and the
 * kernel idiom — one root slice before a loop, a fresh re-slice of it per
 * iteration. One binding yields exactly ONE root view (the move law); every
 * further window re-slices. Whole-element writes are plain `t[i] = v`
 * only — the compound `t[i] += v` shape (bug-seeds/1, fixed in the
 * compiler since) stays out of the generated set because a byte-carrier
 * compound wraps modulo 256 and the mirror would have to model that
 * masking law. Every index is in range by construction, so the program
 * terminates and mirrors exactly.
 */
function genSliceProgram(r) {
  const bytesRoot = r.chance(0.25);
  const n = r.int(4, 7);
  const vals = [];
  for (let i = 0; i < n; i++) vals.push(bytesRoot ? r.int(0, 255) : r.int(0, 99));
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  let x0 = 0;
  let sName = "s";
  const read = (name, idx) => (bytesRoot ? `${name}[${idx}] as i32` : `${name}[${idx}]`);
  const unchecked = (name, idx) => (bytesRoot ? `${name}.getUnchecked(${idx}) as i32` : `${name}.getUnchecked(${idx})`);
  if (bytesRoot) {
    main += `  let buf: Bytes = Bytes.new();\n`;
    for (const v of vals) main += `  buf.push(${v});\n`;
    main += `  let s = buf[1..${n - 1}];\n`;
    // buf moved into the view; the window is [1, n-1).
    vals.shift();
    vals.pop();
  } else {
    main += `  let xs: Array[i32] = [${vals.join(", ")}];\n`;
    // The root spelling: plain, annotated, computed bounds, or deferred init.
    const st = r.int(0, n - 2);
    const en = r.int(st + 1, n);
    const shape = r.int(0, 3);
    if (shape === 0) main += `  let s = xs[${st}..${en}];\n`;
    else if (shape === 1) main += `  let s: Slice[i32] = xs[${st}..${en}];\n`;
    else if (shape === 2) {
      // Computed bounds, evaluated in written order before the move.
      main += `  let s = xs[${st}..xs.len() - ${n - en}];\n`;
    } else {
      main += `  let s: Slice[i32];\n  s = xs[${st}..${en}];\n`;
    }
    main += `  x0 += s.len() * 100;\n`;
    x0 += (en - st) * 100;
    vals.length = en;
    vals.splice(0, st);
  }
  // s is nonempty by construction (the window is at least one element).
  main += `  x0 += ${read("s", 0)};\n`;
  x0 += vals[0];
  main += `  x0 += ${unchecked("s", vals.length - 1)};\n`;
  x0 += vals[vals.length - 1];
  if (vals.length > 1) {
    // A plain whole-element write through the view lands in the shared
    // owner: s reads the write back (the alias law). Plain only — a
    // compound would need the byte-carrier masking law in the mirror
    // (bug-seeds/1's shape, fixed in the compiler since).
    const wv = r.int(100, 199);
    main += `  s[0] = ${wv};\n`;
    vals[0] = wv;
  }
  // A re-slice chain: three scalar words each, freely copied, nothing moves.
  const ist = r.int(0, vals.length - 1);
  const ien = r.int(ist + 1, vals.length);
  const tvals = vals.slice(ist, ien);
  main += `  let t = s[${ist}..${ien}];\n`;
  main += `  x0 += t.len();\n`;
  x0 += tvals.length;
  let uvals = null;
  let uResliceStart = -1;
  if (tvals.length > 1 && r.chance(0.5)) {
    // A second hop: re-slice the re-slice.
    uResliceStart = r.int(0, tvals.length - 1);
    const uen = r.int(uResliceStart + 1, tvals.length);
    uvals = tvals.slice(uResliceStart, uen);
    main += `  let u = t[${uResliceStart}..${uen}];\n  x0 += u.len()${uvals.length > 0 ? ` + ${read("u", 0)}` : ""};\n`;
    x0 += uvals.length + (uvals.length > 0 ? uvals[0] : 0);
  }
  if (tvals.length > 0) {
    // The write through the second view; the owner sees it (alias law) —
    // the mirror propagates it into s's elements AND into any u-window
    // that overlaps the written slot, because views read LIVE memory.
    const wv = bytesRoot ? r.int(200, 255) : r.int(200, 299); // a byte slot cannot take >255
    main += `  t[0] = ${wv};\n`;
    tvals[0] = wv;
    vals[ist] = wv;
    if (uvals !== null && uResliceStart === 0) uvals[0] = wv;
    main += `  x0 += ${read("t", 0)} + ${read("s", ist)};\n`;
    x0 += tvals[0] + tvals[0];
  }
  const iterTarget = uvals !== null ? ["u", uvals] : ["t", tvals];
  if (iterTarget[1].length > 0 && r.chance(0.5)) {
    main += `  for i, v in ${iterTarget[0]} {\n    x0 += i + v;\n  }\n`;
    iterTarget[1].forEach((v, i) => { x0 += i + v; });
  } else {
    main += `  for v in ${iterTarget[0]} {\n    x0 += v;\n  }\n`;
    iterTarget[1].forEach((v) => { x0 += v; });
  }
  // The empty window is legal (start == end); only len() is read from it.
  if (r.chance(0.4)) {
    main += `  let none = s[0..0];\n  x0 += none.len();\n`;
    x0 += 0;
  }
  // A Slice[T] parameter fed a fresh re-slice of s (call args never refuse).
  if (r.chance(0.5)) {
    const sumVals = vals.slice(0, Math.max(1, Math.min(2, vals.length)));
    if (bytesRoot) {
      main = `fn sumB(s: Slice[byte]) -> i32 {\n  let mut t = 0;\n  for b in s {\n    t += b as i32;\n  }\n  t\n}\n` + main;
      main += `  x0 += sumB(s[0..${sumVals.length}]);\n`;
    } else {
      main = `fn sumOf(s: Slice[i32]) -> i32 {\n  let mut t = 0;\n  for v in s {\n    t += v;\n  }\n  t\n}\n` + main;
      main += `  x0 += sumOf(s[0..${sumVals.length}]);\n`;
    }
    x0 += sumVals.reduce((a, v) => a + v, 0);
  }
  // The kernel idiom: the root slice lives outside the loop, each iteration
  // re-slices its own window (per-iteration re-slices of an outer slice are
  // legal). Reads only — no writes compound or otherwise inside the loop.
  if (r.chance(0.5) && vals.length >= 4) {
    const half = Math.floor(vals.length / 2);
    main += `  let mut acc = 0;\n  for k in 0..2 {\n    let win = s[k * ${half}..k * ${half} + ${half}];\n    for w in win {\n      acc += w;\n    }\n  }\n  x0 += acc;\n`;
    x0 += vals.slice(0, half).reduce((a, v) => a + v, 0) + vals.slice(half, half * 2).reduce((a, v) => a + v, 0);
  }
  main += `  return x0;\n}\n`;
  return { src: sprinkleComment(r, main), expect: x0 };
}

/** genShowUserProgram: a user Show impl renders println and .show() sites. */
function genShowUserProgram(r) {
  const label = r.pick(["pt", "Q", "zz"]);
  let s = `struct P {\n  x: i32,\n  y: i32,\n}\n`;
  s += `impl Show for P {\n  fn show(self) -> string {\n    return "${label}(\${self.x}+\${self.y})";\n  }\n}\n`;
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  const p1x = r.int(1, 9);
  const p1y = r.int(10, 19);
  const p2x = r.int(1, 9);
  const p2y = r.int(10, 19);
  main += `  let p1 = P { x: ${p1x}, y: ${p1y} };\n  let p2 = P { x: ${p2x}, y: ${p2y} };\n`;
  // The direct print site and the container default that nests the user
  // impl's rendering (arrays print literal shape, elements via Show).
  main += `  println(p1);\n  println([p1, p2]);\n`;
  const r1 = `${label}(${p1x}+${p1y})`;
  const r2 = `[${r1}, ${label}(${p2x}+${p2y})]`;
  // .show() synthesizes on demand, including over the container spelling.
  main += `  let pair = [p1, p2];\n  x0 += p1.show().len() + pair.show().len();\n`;
  main += `  return x0;\n}\n`;
  return { src: sprinkleComment(r, s + main), expect: r1.length + r2.length };
}

/** genMutSelfProgram: mut-self methods, a parameterful one, the field-chain place. */
function genMutSelfProgram(r) {
  let s = `struct Counter {\n  n: i32,\n  step: i32,\n}\n`;
  s += `impl Counter {\n  fn bump(mut self) {\n    self.n = self.n + self.step;\n  }\n`;
  s += `  fn growBy(mut self, m: i32) {\n    self.n += m;\n  }\n`;
  s += `  fn peek(self) -> i32 {\n    return self.n;\n  }\n}\n`;
  s += `struct Wrap {\n  c: Counter,\n}\n`;
  s += `impl Wrap {\n  fn bumpInner(mut self) {\n    self.c.bump();\n  }\n}\n`;
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  const n0 = r.int(0, 9);
  const step = r.int(1, 5);
  main += `  let mut c = Counter { n: ${n0}, step: ${step} };\n`;
  const bumps = r.int(1, 3);
  for (let i = 0; i < bumps; i++) main += `  c.bump();\n`;
  const grow = r.int(1, 20);
  main += `  c.growBy(${grow});\n`;
  let x0 = n0 + bumps * step + grow;
  main += `  x0 += c.peek();\n`;
  if (r.chance(0.6)) {
    // The mut place through a field chain: the root binding is the let mut.
    const wn = r.int(0, 5);
    const wstep = r.int(1, 4);
    const wbumps = r.int(1, 2);
    const wgrow = r.int(1, 9);
    main += `  let mut w = Wrap { c: Counter { n: ${wn}, step: ${wstep} } };\n`;
    for (let i = 0; i < wbumps; i++) main += `  w.bumpInner();\n`;
    main += `  w.c.growBy(${wgrow});\n`;
    main += `  x0 += w.c.peek() * 100;\n`;
    x0 += (wn + wbumps * wstep + wgrow) * 100;
  }
  main += `  return x0;\n}\n`;
  return { src: sprinkleComment(r, s + main), expect: x0 };
}

/** genFromChainProgram: an impl From[E] for F bridging a two-step ? chain. */
function genFromChainProgram(r) {
  const k = r.int(2, 5);
  const lim = r.int(6, 40);
  const errAdd = r.int(3, 30);
  let s = `enum NetErr {\n  Denied,\n}\n`;
  s += `enum AppErr {\n  Wrapped(NetErr),\n}\n`;
  s += `impl From[NetErr] for AppErr {\n  fn from(e: NetErr) -> AppErr {\n    return AppErr.Wrapped(e);\n  }\n}\n`;
  s += `fn load(n: i32) -> Result[i32, NetErr] {\n  if n > ${lim} {\n    return Err(NetErr.Denied);\n  }\n  Ok(n * ${k} + 1)\n}\n`;
  s += `fn run(n: i32) -> Result[i32, AppErr] {\n  let v = load(n)?;\n  let w = load(v)?;\n  Ok(v + w)\n}\n`;
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  let x0 = 0;
  const ns = [r.int(-4, 20), r.int(-4, 20)];
  for (const n of ns) {
    // The mirror: each ? fails past the limit, Ok values carry the fold.
    let ok = true;
    let v = n;
    if (v > lim) ok = false;
    else {
      v = v * k + 1;
      if (v > lim) ok = false;
      else {
        const w = v * k + 1;
        v = v + w;
      }
    }
    const add = ok ? (v % 1000) + 1 : errAdd;
    main += `  match run(${n}) {\n    Ok(v) => { x0 += v % 1000 + 1; }\n    Err(_) => { x0 += ${errAdd}; }\n  }\n`;
    x0 += add;
  }
  main += `  return x0;\n}\n`;
  return { src: sprinkleComment(r, s + main), expect: x0 };
}

/** genLightClosureProgram: light closures in argument position and annotated lets. */
function genLightClosureProgram(r) {
  let s = `fn apply(f: (i32) -> i32, v: i32) -> i32 {\n  return f(v);\n}\n`;
  s += `fn combine(f: (i32, i32) -> i32, a: i32, b: i32) -> i32 {\n  return f(a, b);\n}\n`;
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  let x0 = 0;
  const k = r.int(2, 6);
  const v = r.int(-9, 20);
  main += `  x0 += apply(fn(x) => x * ${k} + 1, ${v});\n`;
  x0 += v * k + 1;
  const a = r.int(0, 9);
  const b = r.int(0, 9);
  const maxArm = r.chance(0.5);
  main += `  x0 += combine(fn(p, q) => ${maxArm ? "if p > q { p } else { q }" : "p * 10 + q"}, ${a}, ${b});\n`;
  x0 += maxArm ? Math.max(a, b) : a * 10 + b;
  if (r.chance(0.5)) {
    const sub = r.int(1, 5);
    const v2 = r.int(0, 30);
    main += `  let f: (i32) -> i32 = fn(w) => w - ${sub};\n`;
    main += `  x0 += f(${v2});\n`;
    x0 += v2 - sub;
  }
  main += `  return x0;\n}\n`;
  return { src: sprinkleComment(r, s + main), expect: x0 };
}

/** genIndexedWriteProgram: indexed field writes and read-modify-writes. */
function genIndexedWriteProgram(r) {
  let s = `struct Item {\n  n: i32,\n  tag: string,\n}\n`;
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  const n = r.int(2, 4);
  const items = [];
  for (let i = 0; i < n; i++) items.push({ n: r.int(0, 9), tag: r.pick(["a", "bb", "ccc"]) });
  main += `  let mut items: Array[Item] = [${items.map((it) => `Item { n: ${it.n}, tag: "${it.tag}" }`).join(", ")}];\n`;
  // A plain indexed field write, a string field write, and the longhand
  // read-modify-write through the same place.
  const i0 = r.int(0, n - 1);
  const w0 = r.int(10, 99);
  main += `  items[${i0}].n = ${w0};\n`;
  items[i0].n = w0;
  const i1 = r.int(0, n - 1);
  const tag1 = r.pick(["zz", "w"]);
  main += `  items[${i1}].tag = "${tag1}";\n`;
  items[i1].tag = tag1;
  const i2 = r.int(0, n - 1);
  const bump = r.int(1, 9);
  main += `  items[${i2}].n = items[${i2}].n + ${bump};\n`;
  items[i2].n += bump;
  main += `  let mut i = 0;\n  while i < items.len() {\n    x0 += items[i].n * 10 + items[i].tag.len();\n    i += 1;\n  }\n`;
  let x0 = 0;
  for (const it of items) x0 += it.n * 10 + it.tag.length;
  main += `  return x0;\n}\n`;
  return { src: sprinkleComment(r, s + main), expect: x0 };
}

/** genPunningProgram: punned fields in constructors, updates and nested literals. */
function genPunningProgram(r) {
  let s = `struct P {\n  x: i32,\n  y: i32,\n}\n`;
  s += `struct Q {\n  p: P,\n  w: i32,\n}\n`;
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  // The punning shape: locals spelled to match the fields, the literal
  // spelling the bare names, the update punning the field it overrides.
  const lx = r.int(0, 5);
  const ly = r.int(0, 5);
  main += `  let x = ${lx};\n  let y = ${ly};\n  let p1 = P { x, y };\n`;
  let p1x = lx;
  let p1y = ly;
  main += `  x0 += p1.x * 10 + p1.y;\n`;
  let x0 = p1x * 10 + p1y;
  const cy = r.int(6, 9);
  const cx = r.int(6, 9);
  main += `  let p2 = P { y, x: ${cx}, ..p1 };\n`;
  // p2.y is the punned local y, p2.x the longhand override; ..p1 copies x.
  const p2x = cx;
  const p2y = ly;
  main += `  x0 += p2.x * 10 + p2.y;\n`;
  x0 += p2x * 10 + p2y;
  // A nested literal puns at both levels.
  const lw = r.int(1, 4);
  main += `  let w = ${lw};\n  let q = Q { p: P { x, y }, w };\n`;
  main += `  x0 += q.p.x + q.p.y + q.w;\n`;
  x0 += p1x + p1y + lw;
  // The update pun with a string longhand sibling (the classic soup's shape,
  // mirrored exactly).
  if (r.chance(0.6)) {
    const st = r.pick(["ab", "toolong"]);
    const p3y = r.int(1, 4);
    main += `  let s3 = "${st}";\n  let p3 = P { x, y: ${p3y} };\n`;
    main += `  x0 += p3.x + p3.y + s3.len();\n`;
    x0 += p1x + p3y + st.length;
  }
  main += `  return x0;\n}\n`;
  return { src: sprinkleComment(r, s + main), expect: x0 };
}

// ---------- cov8 focused generators (format specs, loop, std calls) ----------
// Three families for the post-cov7 surfaces nothing generated yet: format
// specs in interpolation (`${v:+8.2}` — the knob grammar only rode the classic
// surface (sort.byCmp over light closures plus the arrays/iter/text units
// the multi and inflate legs touched but gen mode never did). Every shape
// here was differential-verified against the real compiler before it was
// added:
// the spec mirror over a 2689-case grid, the loop and std shapes by compile+
// run of every variant spelling. Known laws respected: light closures take a
// single expression body (a block body needs the typed form), one binding
// yields exactly one ROOT slice view (re-slice the view for a second window),
// compound element assignment through a view stays unemitted (bug-seeds/1's
// shape, fixed in the compiler since; the byte-carrier masking law is not in
// the mirror), and specs follow std/fmt's knob order <, +, 0, width,
// .prec, radix with the snap / signed-radix / zero-after-sign laws below.

/**
 * Exact JS mirrors of std/fmt's Spec law for the shapes the generator emits,
// differential-validated against the compiler (every knob combination over
// an integer/float/string/char/bool grid): core is the signed/plus-prefixed
// digit string; left pads right, zero pads zeros after the sign, else
// spaces pad left. The f64 path rounds through toFixed (std/fmt's fixed
// digits are defined bit-for-bit equal to it) and applies the snap — a
// rounded zero loses the minus, then `+` puts a plus back.
 */
function specPadNum(core, spec) {
  const width = spec.width ?? 0;
  if (spec.left) return core.padEnd(width, " ");
  if (spec.zero && width > core.length) {
    const sign = core[0] === "-" || core[0] === "+" ? core[0] : "";
    return sign + "0".repeat(width - core.length) + core.slice(sign.length);
  }
  return core.padStart(width, " ");
}

function specInt(v, spec) {
  const neg = typeof v === "bigint" ? v < 0n : v < 0;
  const digits = (typeof v === "bigint" ? (neg ? -v : v) : Math.abs(v)).toString(spec.radix ?? 10);
  const cased = spec.upper ? digits.toUpperCase() : digits;
  return specPadNum((neg ? "-" : spec.plus ? "+" : "") + cased, spec);
}

function specF64(v, spec) {
  // With a .prec knob the fixed form is toFixed's twin (plus the snap); with
  // NO precision knob the piece goes through the shortest round-trip string
  // form in the Rust-Debug-like layout — an integral value carries its
  // trailing .0 (2.0, -0.0; 3.5 keeps its fraction, spec/reference/
  // statements.md's float layout law; String(1.0) is "1", which is not that
  // layout). The generator's grid keeps every value inside the
  // plain-decimal range both spellings agree on.
  let s = spec.prec !== undefined ? v.toFixed(spec.prec) : Object.is(v, -0) ? "-0.0" : String(v);
  if (spec.prec === undefined && /^-?\d+$/.test(s)) s += ".0";
  if (spec.prec !== undefined && /^-0(?:\.0+)?$/.test(s)) s = s.slice(1); // the snap: a .prec-rounded zero drops the minus (the shortest form keeps it: -0.0)
  const neg = s.startsWith("-");
  return specPadNum((neg ? "" : spec.plus ? "+" : "") + s, spec);
}

function specStr(s, spec) {
  let core = s;
  if (spec.prec !== undefined && spec.prec > 0) {
    // prec 0 on a string means NO truncation (std/fmt's own divergence from
    // the f64 default), so only a positive precision cuts.
    const cps = [...core];
    if (cps.length > spec.prec) core = cps.slice(0, spec.prec).join("");
  }
  return core.padEnd(spec.width ?? 0, " "); // strings/bool/char pad right
}

/** One interpolation site of genFormatSpecProgram: the rho spelling, the expected bytes, the byte length. */
function formatSpecSite(r, i) {
  const kinds = ["i32", "i32", "i32", "f64", "str", "byte", "i64", "char", "bool"];
  const kind = r.pick(kinds);
  const spec = {};
  let specText = "";
  let expr = "";
  let value;
  if (kind === "i32") {
    value = r.int(-300, 300);
    expr = String(value);
  } else if (kind === "byte") {
    value = r.int(0, 255);
    expr = `${value}byte`;
  } else if (kind === "i64") {
    value = BigInt(r.int(-255, 255));
    expr = `${value}i64`;
  } else if (kind === "f64") {
    value = r.pick([0.125, 2.5, -2.5, 3.14159, -0.001, 9.999, 1.5, -1.5, 7, 100.4, -3.7, 0.5, 0, 12.25]);
    const t = String(value);
    expr = (t.includes(".") ? t : t + ".0");
  } else if (kind === "str") {
    value = r.pick(["hello", "ab", "rho", "toolongstring", "", "héllo"]);
    expr = JSON.stringify(value);
  } else if (kind === "char") {
    value = r.pick(["q", "A", "7"]);
    expr = `'${value}'`;
  } else {
    value = r.chance(0.5);
    expr = String(value);
  }
  // Knobs in the parser's own order: <, +, 0, width, .prec, radix. Widths
  // stay <= 12 and precisions <= 6, far inside the 1024/27 bounds, so the
  // expected literal is a table cell, not a page.
  const numeric = kind === "i32" || kind === "i64" || kind === "byte" || kind === "f64";
  const left = kind === "str" || kind === "char" || kind === "bool" ? r.chance(0.3) : r.chance(0.2);
  if (left) specText += "<";
  spec.left = left;
  if (numeric && r.chance(0.3)) {
    specText += "+";
    spec.plus = true;
  }
  if (numeric && !left && r.chance(0.2)) {
    specText += "0";
    spec.zero = true;
  }
  if (r.chance(0.6)) {
    const w = r.int(1, 12);
    specText += w;
    spec.width = w;
  }
  if ((kind === "f64" || kind === "str") && r.chance(0.5)) {
    const p = r.int(0, 6);
    specText += "." + p;
    spec.prec = p;
  }
  if ((kind === "i32" || kind === "i64" || kind === "byte") && r.chance(0.5)) {
    const letter = r.pick(["x", "X", "o", "b", "d"]);
    specText += letter;
    spec.radix = letter === "x" ? 16 : letter === "X" ? 16 : letter === "o" ? 8 : letter === "b" ? 2 : 10;
    spec.upper = letter === "X";
  }
  if (specText.length === 0) {
    const w = r.int(2, 9);
    specText = String(w);
    spec.width = w;
  }
  if (kind === "i32" || kind === "byte") value = Number(value);
  let expected;
  if (kind === "i32" || kind === "byte" || kind === "i64") expected = specInt(value, spec);
  else if (kind === "f64") expected = specF64(value, spec);
  else if (kind === "str") expected = specStr(value, spec);
  else if (kind === "char") expected = value.padEnd(spec.width ?? 0, " ");
  else expected = String(value).padEnd(spec.width ?? 0, " ");
  // Wrap the site in literal text half the time, so the text-piece walk is
  // exercised alongside the spec itself — the wrapper goes on BOTH sides,
  // the built string and the expected literal.
  const site = "${" + expr + ":" + specText + "}";
  const wrapped = r.chance(0.5);
  const rendered = wrapped ? `v${i}=|${site}|` : site;
  const expectedFull = wrapped ? `v${i}=|${expected}|` : expected;
  const rhoEsc = (s) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
  return {
    line: `  let t${i} = "${rendered}";\n  if t${i} != "${rhoEsc(expectedFull)}" {\n    return ${i + 1};\n  }\n  x0 += t${i}.len();\n`,
    bytes: Buffer.byteLength(expectedFull),
  };
}

/**
 * Format specs in interpolation: every site compares the rendered string
 * against the mirror's exact bytes (a mismatch returns the site number, so
 * the failing site is named by main() itself) and folds the byte length into
 * x0. All spec knob spellings are the parser's own order; malformed specs
 * are the literal pool's and the mutation corpus's job, never emitted here.
 */
function genFormatSpecProgram(r) {
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  let x0 = 0;
  const sites = r.int(3, 6);
  for (let i = 0; i < sites; i++) {
    const site = formatSpecSite(r, i);
    main += site.line;
    x0 += site.bytes;
  }
  main += `  return x0;\n}\n`;
  return { src: sprinkleComment(r, main), expect: x0 };
}

/**
 * The `loop` construct: a plain counter loop with break, a labeled loop with
 * a nested loop breaking the outer label, continue on the label, a loop as
 * the diverging tail of a helper (no break anywhere — the checker proves the
 * divergence and the body owes no tail return), and a loop nested in a for.
 * Every loop is counter-bounded, so termination is by construction; the JS
 * mirror folds the same control flow and pins main() exactly.
 */
function genLoopProgram(r) {
  let s = "";
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  let x0 = 0;
  // (a) counter loop: k increments once per pass, even passes fold 2k.
  const n = r.int(1, 6);
  let ka = 0;
  let accA = 0;
  for (;;) {
    ka += 1;
    if (ka % 2 === 0) accA += ka * 2;
    if (ka >= n) break;
  }
  main += `  let mut k0 = 0;\n  let mut acc0 = 0;\n  loop {\n    k0 += 1;\n    if k0 % 2 == 0 {\n      acc0 += k0 * 2;\n    }\n    if k0 >= ${n} {\n      break;\n    }\n  }\n  x0 += acc0 * 10 + k0;\n`;
  x0 += accA * 10 + ka;
  // (b) labeled loop: the inner loop drains j per pass; the outer breaks on
  // a data-dependent threshold.
  const per = r.int(2, 4);
  const passes = r.int(1, 3);
  let accB = 0;
  for (let p = 0; p < passes; p++) {
    for (let j = 1; j <= per; j++) accB += j;
    accB += 100;
  }
  main += `  let mut acc1 = 0;\n  let mut p1 = 0;\n  outer1: loop {\n    let mut j1 = 0;\n    loop {\n      j1 += 1;\n      acc1 += j1;\n      if j1 >= ${per} {\n        break;\n      }\n    }\n    acc1 += 100;\n    p1 += 1;\n    if p1 >= ${passes} {\n      break outer1;\n    }\n  }\n  x0 += acc1;\n`;
  x0 += accB;
  // (c) continue on the label skips the fold; the lim pass breaks.
  const lim = r.int(3, 9);
  let accC = 0;
  let ic = 0;
  for (;;) {
    ic += 1;
    if (ic % 2 === 0) continue;
    if (ic > lim) break;
    accC += ic;
  }
  main += `  let mut i2 = 0;\n  let mut acc2 = 0;\n  top2: loop {\n    i2 += 1;\n    if i2 % 2 == 0 {\n      continue top2;\n    }\n    if i2 > ${lim} {\n      break top2;\n    }\n    acc2 += i2;\n  }\n  x0 += acc2 * 10 + i2;\n`;
  x0 += accC * 10 + ic;
  // (d) the diverging tail: no break in the loop, so the checker proves it
  // never falls out and the helper owes no tail return.
  const ret = r.int(5, 90);
  const feed = r.int(0, 8);
  s += `fn tailRun(n: i32) -> i32 {\n  let mut k = n;\n  loop {\n    if k <= 0 {\n      return ${ret};\n    }\n    k -= 1;\n  }\n}\n`;
  main += `  x0 += tailRun(${feed});\n`;
  x0 += ret;
  // (e) a loop nested in a for: the inner loop breaks itself per pass.
  const outer = r.int(1, 4);
  let accE = 0;
  for (let r0 = 0; r0 < outer; r0++) {
    let j = 0;
    for (;;) {
      j += 1;
      if (j >= 3) break;
    }
    accE += j * 3 + r0;
  }
  main += `  let mut acc3 = 0;\n  for r3 in 0..${outer} {\n    let mut j3 = 0;\n    loop {\n      j3 += 1;\n      if j3 >= 3 {\n        break;\n      }\n    }\n    acc3 += j3 * 3 + r3;\n  }\n  x0 += acc3;\n`;
  x0 += accE;
  main += `  return x0;\n}\n`;
  return { src: sprinkleComment(r, s + main), expect: x0 };
}

/**
 * The exact JS mirror of std/sort's stable bottom-up merge sort — the same
 * merge law (take from the left run unless the right is strictly less), so
 * ties keep their input order on both sides and the mirror pins WHICH
 * permutation the sort returned, not just "sorted".
 */
function sortMirror(elems, less) {
  const out = elems.slice();
  const n = out.length;
  if (n < 2) return out;
  let width = 1;
  while (width < n) {
    const src = out.slice();
    for (let lo = 0; lo < n; lo += 2 * width) {
      const mid = Math.min(lo + width, n);
      const hi = Math.min(lo + 2 * width, n);
      let l = lo;
      let r = mid;
      let w = lo;
      while (l < mid && r < hi) {
        if (less(src[r], src[l])) out[w++] = src[r++];
        else out[w++] = src[l++];
      }
      while (l < mid) out[w++] = src[l++];
      while (r < hi) out[w++] = src[r++];
    }
    width *= 2;
  }
  return out;
}

/** lowerBound's linear mirror: first i with !less(a[i], v). */
function lowerBoundMirror(a, v, less) {
  let i = 0;
  while (i < a.length && less(a[i], v)) i++;
  return i;
}

/**
 * The std call surface: sort.byCmp / sortBy / reverse / dedupAdjacent /
 * lowerBound / upperBound / binarySearch / fill / retain over light closures,
 * plus whichever of arrays / iter / text the draw picked (concat, slice,
 * repeat, range; map, filter, fold, sum, take, drop, maxBy, position,
 * forEach; split, join, trim, padStart, padEnd, replaceAll, indexOf,
 * compare). One root std import per unit, everything foldable into x0.
 */
function genStdProgram(r) {
  const units = r.shuffle(["sort", "arrays", "iter", "text"]).slice(0, r.int(2, 4));
  let src = "";
  for (const u of units) src += `import "../${u}";\n`;
  src += "\n";
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  let x0 = 0;
  // A shared array with duplicates, so every sort consumer sees real ties.
  const xs = Array.from({ length: r.int(4, 7) }, () => r.int(0, 40));
  main += `  let xs: Array[i32] = [${xs.join(", ")}];\n`;
  if (units.includes("sort")) {
    const asc = sortMirror(xs, (a, b) => a - b < 0);
    const desc = sortMirror(xs, (a, b) => b - a < 0);
    const sorted = sortMirror(xs, (a, b) => a < b);
    main += `  let asc = sort.byCmp(xs, fn(a, b) => a - b);\n  let desc = sort.byCmp(xs, fn(a, b) => b - a);\n`;
    main += `  x0 += asc[0] * 100 + asc[asc.len() - 1] + desc[0] * 10;\n`;
    x0 += asc[0] * 100 + asc[asc.length - 1] + desc[0] * 10;
    main += `  let sorted = sort.sortBy(xs, fn(a, b) => a < b);\n  let ded = sort.dedupAdjacent(sorted, fn(a, b) => a == b);\n`;
    main += `  x0 += sorted[0] + sorted[sorted.len() - 1] + ded.len();\n`;
    const uniq = new Set(sorted);
    x0 += sorted[0] + sorted[sorted.length - 1] + uniq.size;
    // Bounds over the sorted array: a value in it and one that may miss.
    const vIn = sorted[r.int(0, sorted.length - 1)];
    const vAny = r.int(0, 45);
    const lbIn = lowerBoundMirror(sorted, vIn, (a, b) => a < b);
    const lbAny = lowerBoundMirror(sorted, vAny, (a, b) => a < b);
    // upperBound: first i with !less(v, a[i]) — past the run of equals.
    const ub = (a, v) => {
      let i = 0;
      while (i < a.length && !(v < a[i])) i++;
      return i;
    };
    const ubIn = ub(sorted, vIn);
    const hitIn = lbIn < sorted.length && sorted[lbIn] === vIn ? lbIn : -1;
    const hitAny = lbAny < sorted.length && sorted[lbAny] === vAny ? lbAny : -1;
    main += `  let lbIn = sort.lowerBound(sorted, ${vIn}, fn(a, b) => a < b);\n  let ubIn = sort.upperBound(sorted, ${vIn}, fn(a, b) => a < b);\n`;
    main += `  match sort.binarySearch(sorted, ${vIn}, fn(a, b) => a < b) {\n    Some(i) => { x0 += i * 10 + 1; }\n    None => { x0 += 2; }\n  }\n`;
    x0 += (hitIn >= 0 ? hitIn * 10 + 1 : 2);
    main += `  match sort.binarySearch(sorted, ${vAny}, fn(a, b) => a < b) {\n    Some(i) => { x0 += i * 10 + 3; }\n    None => { x0 += 4; }\n  }\n`;
    x0 += (hitAny >= 0 ? hitAny * 10 + 3 : 4);
    main += `  x0 += lbIn + ubIn;\n`;
    x0 += lbIn + ubIn;
    // reverse is a new array; fill/retain compact a copy in place.
    const rev = xs.slice().reverse();
    main += `  let rev = sort.reverse(xs);\n  x0 += rev[0] + rev[rev.len() - 1];\n`;
    x0 += rev[0] + rev[rev.length - 1];
    // fill overwrites [1, 3) of a 4-slot copy in place and answers 2.
    const fv = r.int(1, 9);
    main += `  let mut filled: Array[i32] = [0, 0, 0, 0];\n  let n = sort.fill(filled, ${fv}, 1, 3);\n  x0 += n + filled[1] + filled[3];\n`;
    x0 += 2 + fv + 0;
    const parity = r.chance(0.5) ? 0 : 1;
    const kept = xs.filter((v) => v % 2 === parity);
    main += `  let mut toKeep: Array[i32] = [${xs.join(", ")}];\n  let kept = sort.retain(toKeep, fn(x) => x % 2 == ${parity});\n  x0 += kept + toKeep.len();\n`;
    x0 += kept.length + kept.length;
    // byCmp over a struct through its field: the sign convention on records.
    if (r.chance(0.5)) {
      const pts = Array.from({ length: 3 }, () => ({ x: r.int(0, 9), y: r.int(0, 9) }));
      src += `struct Pt {\n  x: i32,\n  y: i32,\n}\n`;
      main += `  let pts: Array[Pt] = [${pts.map((p) => `Pt { x: ${p.x}, y: ${p.y} }`).join(", ")}];\n`;
      const byX = sortMirror(pts, (a, b) => a.x - b.x < 0);
      main += `  let byX = sort.byCmp(pts, fn(a, b) => a.x - b.x);\n  x0 += byX[0].x * 10 + byX[2].y;\n`;
      x0 += byX[0].x * 10 + byX[2].y;
    }
  }
  if (units.includes("arrays")) {
    const a2 = Array.from({ length: r.int(1, 3) }, () => r.int(0, 9));
    const b2 = Array.from({ length: r.int(1, 3) }, () => r.int(10, 19));
    const cat = [...a2, ...b2];
    main += `  let p2: Array[i32] = [${a2.join(", ")}];\n  let q2: Array[i32] = [${b2.join(", ")}];\n  let cat = arrays.concat(p2, q2);\n`;
    main += `  x0 += cat.len() + cat[0] + cat[cat.len() - 1];\n`;
    x0 += cat.length + cat[0] + cat[cat.length - 1];
    const sl0 = r.int(0, Math.max(0, xs.length - 1));
    const sl1 = r.int(sl0 + 1, xs.length);
    const slic = xs.slice(sl0, sl1);
    main += `  let sl = arrays.slice(xs, ${sl0}, ${sl1});\n  x0 += sl.len()${slic.length > 0 ? " + sl[0]" : ""};\n`;
    x0 += slic.length + (slic.length > 0 ? slic[0] : 0);
    const repN = r.int(1, 4);
    const repV = r.int(1, 9);
    main += `  let rep = arrays.repeat(${repV}, ${repN});\n  x0 += rep.len() * ${repV};\n`;
    x0 += repN * repV;
    const rg0 = r.int(0, 3);
    const rgStep = r.pick([1, 2, 3]);
    const rng = [];
    for (let v = rg0; v < rg0 + 5; v += rgStep) rng.push(v);
    main += `  let rng = arrays.range(${rg0}, ${rg0 + 5}, ${rgStep});\n  x0 += rng.len()${rng.length > 0 ? " + rng[0]" : ""};\n`;
    x0 += rng.length + (rng.length > 0 ? rng[0] : 0);
    const cp = xs.slice();
    main += `  let cp = arrays.copyOf(xs);\n  x0 += cp.len();\n`;
    x0 += cp.length;
  }
  if (units.includes("iter")) {
    const k = r.int(2, 5);
    const mapped = xs.map((v) => v * k + 1);
    main += `  let doubled = iter.map(xs, fn(x) => x * ${k} + 1);\n  x0 += doubled[0] + doubled[doubled.len() - 1];\n`;
    x0 += mapped[0] + mapped[mapped.length - 1];
    const parity = r.chance(0.5) ? 0 : 1;
    const filtered = xs.filter((v) => v % 2 === parity);
    main += `  let evens = iter.filter(xs, fn(x) => x % 2 == ${parity});\n  x0 += evens.len() + iter.sum(evens);\n`;
    x0 += filtered.length + filtered.reduce((s0, v) => s0 + v, 0);
    const folded = xs.reduce((s0, v) => s0 + v, 0);
    main += `  x0 += iter.fold(xs, 0, fn(a, x) => a + x) + iter.sum(xs);\n`;
    x0 += folded + xs.reduce((s0, v) => s0 + v, 0);
    const cnt = xs.filter((v) => v > 10).length;
    main += `  x0 += iter.count(xs, fn(x) => x > 10);\n`;
    x0 += cnt;
    const anyBig = xs.some((v) => v > 30);
    main += `  if iter.any(xs, fn(x) => x > 30) == ${anyBig} {\n    x0 += 1;\n  }\n`;
    x0 += 1;
    const allPos = xs.every((v) => v >= 0);
    main += `  if iter.all(xs, fn(x) => x >= 0) == ${allPos} {\n    x0 += 2;\n  }\n`;
    x0 += 2;
    const posT = xs.findIndex((v) => v > 25);
    main += `  match iter.position(xs, fn(x) => x > 25) {\n    Some(i) => { x0 += i + 1; }\n    None => { x0 += 7; }\n  }\n`;
    x0 += posT >= 0 ? posT + 1 : 7;
    const takeN = r.int(1, xs.length);
    const taken = xs.slice(0, takeN);
    main += `  let taken = iter.take(xs, ${takeN});\n  x0 += taken.len() + taken[taken.len() - 1];\n`;
    x0 += taken.length + taken[taken.length - 1];
    const dropN = r.int(0, xs.length - 1);
    const dropped = xs.slice(dropN);
    main += `  let dropped = iter.drop(xs, ${dropN});\n  x0 += dropped.len()${dropped.length > 0 ? " + dropped[0]" : ""};\n`;
    x0 += dropped.length + (dropped.length > 0 ? dropped[0] : 0);
    const mx = xs.reduce((m, v) => (m === -1 || m < v ? v : m), -1);
    main += `  match iter.maxBy(xs, fn(a, b) => a < b) {\n    Some(v) => { x0 += v; }\n    None => { x0 += 9; }\n  }\n`;
    x0 += mx;
    let side = 0;
    xs.forEach((v) => { side += v; });
    main += `  let mut side = 0;\n  iter.forEach(xs, fn(x: i32) -> unit { side += x; });\n  x0 += side;\n`;
    x0 += side;
  }
  if (units.includes("text")) {
    const word = r.pick(["  padded  ", "Hello Wide", "aXbXc"]);
    main += `  let s3 = ${JSON.stringify(word)};\n`;
    const trimmed = word.trim();
    main += `  x0 += text.trim(s3).len() * 10;\n`;
    x0 += trimmed.length * 10;
    const sep = r.pick([",", " "]);
    const hay = ["ab", "cd", "ef"].join(sep);
    const parts = hay.split(sep);
    main += `  let parts = text.split(${JSON.stringify(hay)}, ${JSON.stringify(sep)});\n  x0 += parts.len() + parts[parts.len() - 1].len();\n`;
    x0 += parts.length + parts[parts.length - 1].length;
    const joined = parts.join("-");
    main += `  x0 += text.join(parts, "-").len();\n`;
    x0 += joined.length;
    const padW = word.length + r.int(1, 4);
    const padChar = r.pick([".", "0", " "]);
    const ps = word.padStart(padW, padChar);
    const pe = word.padEnd(padW, padChar);
    main += `  x0 += text.padStart(s3, ${padW}, '${padChar}').len() + text.padEnd(s3, ${padW}, '${padChar}').len();\n`;
    x0 += ps.length + pe.length;
    const repN = r.int(1, 3);
    main += `  x0 += text.repeat("xy", ${repN}).len();\n`;
    x0 += "xy".repeat(repN).length;
    // replaceAll over the word's X separator; the mirror is JS split/join.
    if (word.includes("X")) {
      const from = r.pick(["zz", "-"]);
      const replaced = word.split("X").join(from);
      main += `  x0 += text.replaceAll(s3, "X", ${JSON.stringify(from)}).len();\n`;
      x0 += replaced.length;
    }
    const preOk = word.startsWith(" ");
    main += `  if text.startsWith(s3, " ") == ${preOk} {\n    x0 += 3;\n  }\n`;
    x0 += 3;
    const sufOk = word.endsWith("c");
    main += `  if text.endsWith(s3, "c") == ${sufOk} {\n    x0 += 5;\n  }\n`;
    x0 += 5;
    const needle = r.pick(["l", "Wide", "qq"]);
    const at = word.indexOf(needle);
    main += `  match text.indexOf(s3, ${JSON.stringify(needle)}) {\n    Some(i) => { x0 += i; }\n    None => { x0 += 11; }\n  }\n`;
    x0 += at >= 0 ? at : 11;
    const cmp = word < "m" ? -1 : word > "m" ? 1 : 0;
    main += `  x0 += text.compare(s3, "m");\n`;
    x0 += cmp;
  }
  main += `  return x0;\n}\n`;
  return { src: sprinkleComment(r, src + main), expect: x0, std: units };
}


// ---------- cov9 focused generators (data-layout trio's other ships, dyn
// closures, sugar, slice aliasing) ----------
// These families cover the surfaces the earlier campaigns left blind: the
// `value struct` / `[T; N]` inline-storage ships (no generated program ever
// declared one), `dyn` trait objects behind closures, method-call sugar
// resolving over imported std units, slice views whose aliasing is observed
// ACROSS a call boundary, and dependency-scoped projects (a `[dependencies]`
// table the host resolves into `scopes`). Every family is mirror-checked;
// the sugar family also keeps its ambiguity shape as a clean rejection.

/**
 * Value structs and `[T; N]` fixed arrays: inline storage with independent
 * copies. The shapes are the ones the checker's placements allow — locals,
 * parameters, fixed-array elements, fields of heap structs — with the
 * refused placements (returns, `mut self` receivers, closure captures)
 * never emitted. Copies are member-wise everywhere: a write to a copy never
 * moves the original, a helper's churn stays in its own locals, and a
 * snapshot copied out of a heap struct's fixed-array field is independent.
 * Every value folds into main()'s mirror.
 */
function genValueStructProgram(r) {
  let s = "";
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  let x0 = 0;
  const px = r.int(1, 9);
  const py = r.int(1, 9);
  s += `value struct P {\n  x: i32,\n  y: i32,\n}\n`;
  s += `impl P {\n  fn dot(self, o: P) -> i32 {\n    self.x * o.x + self.y * o.y\n  }\n}\n`;
  main += `  let a = P { x: ${px}, y: ${py} };\n`;
  main += `  let mut b = a;\n`;
  const bumps = r.int(1, 3);
  const bumpK = r.int(1, 9);
  main += `  let mut i = 0;\n  while i < ${bumps} {\n    b.x += ${bumpK};\n    i += 1;\n  }\n`;
  // The copy law under churn: a keeps its fields, b took every bump.
  main += `  x0 += a.x * 1000 + b.x;\n`;
  x0 += px * 1000 + px + bumps * bumpK;
  // A helper takes P by value and churns its OWN copy into a local mut.
  const nChurn = r.int(1, 3);
  const churnK = r.int(1, 5);
  s += `fn churn(p: P, n: i32) -> i32 {\n  let mut q = p;\n  let mut i = 0;\n  while i < n {\n    q.x += 1;\n    q.y += 2;\n    i += 1;\n  }\n  q.x * 100 + q.y\n}\n`;
  main += `  x0 += churn(a, ${nChurn});\n`;
  x0 += (px + nChurn) * 100 + (py + nChurn * 2);
  // A pick helper: both arguments arrive as copies; the answer is a scalar.
  s += `fn pickBig(p: P, q: P) -> i32 {\n  if p.x + p.y > q.x + q.y {\n    p.x\n  } else {\n    q.x\n  }\n}\n`;
  main += `  x0 += pickBig(a, b) * 2;\n`;
  x0 += Math.max(px, px + bumps * bumpK) * 2;
  // A fixed array: the snapshot copy is independent of the later write, and
  // `toArray()` lifts the elements to a fresh heap Array. The snapshot fold
  // uses the PRE-write fv[0]; the loop below walks the LIVE array, so the
  // mirror state takes the write before the unrolled walk mirrors it.
  const fv = [r.int(1, 9), r.int(10, 19), r.int(20, 29)];
  const wv = r.int(30, 90);
  main += `  let mut fixed: [i32; 3] = [${fv.join(", ")}];\n  let snap = fixed;\n  fixed[0] = ${wv};\n`;
  main += `  x0 += snap[0] + fixed[1] + fixed.toArray().len();\n`;
  x0 += fv[0] + fv[1] + 3;
  fv[0] = wv;
  // The unrolled for: one binding per element, in order, `continue` skipping
  // only the current element and `break` ending the rest.
  if (r.chance(0.6)) {
    const stop = r.int(1, 2); // the index that breaks the walk
    main += `  let mut seen = 0;\n  for j, v in fixed {\n    if j == 1 {\n      continue;\n    }\n    if j == ${stop} {\n      break;\n    }\n    seen = seen * 10 + j + v;\n  }\n`;
    // Mirror the same walk: j=0 folds, j=1 skips, j=stop breaks.
    let seen = 0;
    const order = [0, 1, 2];
    for (const j of order) {
      if (j === 1) continue;
      if (j === stop) break;
      seen = seen * 10 + j + fv[j];
    }
    main += `  x0 += seen;\n`;
    x0 += seen;
  }
  // A nested fixed array: element write, whole-row write, iteration.
  if (r.chance(0.5)) {
    const g0 = [r.int(1, 9), r.int(1, 9)];
    const g1 = [r.int(1, 9), r.int(1, 9)];
    const rowW = [r.int(10, 20), r.int(10, 20)];
    const g1v0w = r.int(30, 49);
    main += `  let mut grid: [[i32; 2]; 2] = [[${g0.join(", ")}], [${g1.join(", ")}]];\n`;
    main += `  grid[1][0] = ${g1v0w};\n  grid[0] = [${rowW.join(", ")}];\n`;
    const grid = [rowW, [g1v0w, g1[1]]];
    main += `  let mut gt = 0;\n  for row in grid {\n    for v in row {\n      gt += v;\n    }\n  }\n  x0 += gt;\n`;
    x0 += grid.flat().reduce((t, v) => t + v, 0);
  }
  // A value struct holding a fixed array: the field write goes through the
  // index straight into the binding's own inline words.
  if (r.chance(0.5)) {
    const c1 = [r.int(1, 5), r.int(1, 5)];
    const c2 = [r.int(1, 5), r.int(1, 5)];
    s += `value struct Cell {\n  tag: i32,\n  pair: [P; 2],\n}\n`;
    const tagK = r.int(1, 8);
    const pxw = r.int(20, 40);
    main += `  let mut cell = Cell { tag: ${tagK}, pair: [P { x: ${c1[0]}, y: ${c1[1]} }, P { x: ${c2[0]}, y: ${c2[1]} }] };\n`;
    main += `  cell.pair[1].x = ${pxw};\n  cell.tag += 1;\n`;
    main += `  x0 += cell.pair[0].dot(cell.pair[1]) + cell.tag;\n`;
    x0 += (c1[0] * pxw + c1[1] * c2[1]) + tagK + 1;
  }
  // A heap struct embedding value structs: ONE object, its words inline; a
  // member write through it lands in that storage.
  if (r.chance(0.5)) {
    const wv64 = r.int(1, 9);
    s += `value struct Seg {\n  a: P,\n  b: P,\n  w: i64,\n}\nstruct Line {\n  name: string,\n  seg: Seg,\n}\n`;
    const bxw = r.int(10, 30);
    main += `  let mut line = Line { name: "d", seg: Seg { a: a, b: b, w: ${wv64} } };\n`;
    main += `  line.seg.b.x = ${bxw};\n`;
    main += `  x0 += line.seg.b.x * 10 + line.seg.a.x + line.name.len();\n`;
    x0 += bxw * 10 + px + 1;
  }
  // The generic value struct at two instantiations, one nested.
  if (r.chance(0.4)) {
    s += `value struct Wrap[T] {\n  v: T,\n}\n`;
    const wv0 = r.int(2, 9);
    const wnK = r.int(1, 4);
    main += `  let w = Wrap[i32] { v: ${wv0} };\n  let nested = Wrap[Wrap[i32]] { v: w };\n  let mut wn = nested;\n  wn.v.v += ${wnK};\n`;
    // The nested copy's write is its own: w and nested keep their values.
    main += `  x0 += w.v * 100 + nested.v.v + wn.v.v;\n`;
    x0 += wv0 * 100 + wv0 + wv0 + wnK;
  }
  // A const parameter beside the fixed arrays: `const C: i32` in the head,
  // the value slot in `[T; C]` and the struct's argument list, the body
  // reading it as a value. The constant is never inferred — every call
  // spells its value.
  if (r.chance(0.4)) {
    const cn = r.int(2, 4);
    const cells = Array.from({ length: cn }, () => r.int(1, 9));
    const more = Array.from({ length: cn + 1 }, () => r.int(1, 9));
    s += `struct RowV[const C: i32, T] {\n  cells: [T; C],\n}\n`;
    s += `fn foldN[const N: i32](xs: [i32; N]) -> i32 {\n  let mut acc = 0;\n  for v in xs {\n    acc += v * N;\n  }\n  acc\n}\n`;
    main += `  let fa: [i32; ${cn + 1}] = [${more.join(", ")}];\n`;
    main += `  x0 += foldN[${cn + 1}](fa);\n`;
    x0 += more.reduce((t, v) => t + v * (cn + 1), 0);
    main += `  let row = RowV[${cn}, i32] { cells: [${cells.join(", ")}] };\n`;
    main += `  let mut rt = 0;\n  for v in row.cells {\n    rt += v;\n  }\n  x0 += rt * 2 + row.cells[0];\n`;
    x0 += cells.reduce((t, v) => t + v, 0) * 2 + cells[0];
  }
  main += `  return x0;\n}\n`;
  return { src: sprinkleComment(r, s + main), expect: x0 };
}

/**
 * `dyn` trait objects through closures: captured by a closure body, passed
 * as a closure parameter, received from a factory fn, carried per loop
 * iteration, and walked from an Array[dyn T] the closure reads. Every shape
 * the classic soup's `Array[dyn Area]` never reached. Values fold into the
 * mirror; the two impls keep distinct magnitudes so a swapped vtable shows.
 */
function genDynClosureProgram(r) {
  let s = "";
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  let x0 = 0;
  s += `trait Area {\n  fn area(self) -> i32;\n}\n`;
  s += `struct C {\n  r: i32,\n}\nimpl Area for C {\n  fn area(self) -> i32 {\n    self.r * 2\n  }\n}\n`;
  s += `struct S {\n  w: i32,\n}\nimpl Area for S {\n  fn area(self) -> i32 {\n    self.w\n  }\n}\n`;
  const cVal = r.int(1, 9);
  const sVal = r.int(1, 9);
  // A factory fn returning the trait object (the if picks the impl).
  s += `fn mkDyn(pick: bool, a: i32, b: i32) -> dyn Area {\n  if pick {\n    C { r: a }\n  } else {\n    S { w: b }\n  }\n}\n`;
  // A helper invoking the object's method twice through its parameter.
  s += `fn callTwice(d: dyn Area) -> i32 {\n  d.area() + d.area()\n}\n`;
  const factC = r.int(1, 6);
  const factS = r.int(1, 6);
  const calledC = r.int(1, 4);
  // Capture: the closure reads the box through its env; the box outlives nothing.
  main += `  let d: dyn Area = C { r: ${cVal} };\n  let f = fn() -> i32 {\n    d.area()\n  };\n  x0 += f();\n`;
  x0 += cVal * 2;
  // A closure whose PARAMETER is the trait object; the factory's result feeds it.
  main += `  let g = mkDyn(false, ${factC}, ${factS});\n  let h = fn(v: dyn Area) -> i32 {\n    v.area() * 10\n  };\n`;
  main += `  x0 += h(g) + callTwice(mkDyn(true, ${calledC}, 1));\n`;
  x0 += factS * 10 + calledC * 2 * 2;
  // An Array[dyn T] captured by a closure and walked inside it.
  if (r.chance(0.6)) {
    const boxC = r.int(1, 5);
    const boxS = r.int(1, 5);
    main += `  let box: Array[dyn Area] = Array.new();\n  box.push(C { r: ${boxC} });\n  box.push(S { w: ${boxS} });\n`;
    main += `  let sum = fn() -> i32 {\n    let mut t = 0;\n    for sh in box {\n      t += sh.area();\n    }\n    t\n  };\n  x0 += sum();\n`;
    x0 += boxC * 2 + boxS;
  }
  // A fresh object per loop iteration, dispatched in the same pass.
  if (r.chance(0.5)) {
    const kC = r.int(1, 4);
    const kS = r.int(1, 4);
    main += `  let mut acc = 0;\n  for k in 0..2 {\n    let dk = mkDyn(k == 0, ${kC} + k, ${kS});\n    acc += dk.area();\n  }\n  x0 += acc;\n`;
    x0 += kC * 2 + kS;
  }
  main += `  return x0;\n}\n`;
  return { src: sprinkleComment(r, s + main), expect: x0 };
}

/**
 * Method-call sugar resolving over imported std: `recv.name(args)` whose
 * builtin receiver surface has no such method falls through to an imported
 * unit's free function. Both spellings appear in one program — the sugar
 * site and its qualified twin fold side by side, so a resolution that picks
 * a different member than `text.trim(s)` shows in the value. The pool only
 * draws names unique across the drawn units (a generic like arrays.repeat
 * fits ANY receiver, so `repeat` is never sugared); the rare ambiguity coin
 * emits the E0225 shape deliberately and drops the mirror (a clean
 * rejection is the expected outcome; a crash is the bug).
 */
function genSugarProgram(r) {
  const units = r.shuffle(["text", "iter", "arrays"]).slice(0, r.int(1, 3));
  const ambig = units.includes("text") && units.includes("arrays") && r.chance(0.1);
  let src = "";
  for (const u of units) src += `import "../${u}";\n`;
  src += "\n";
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  let x0 = 0;
  if (ambig) {
    // Two units provide `repeat` and arrays' is generic (its first parameter
    // fits every receiver), so the sugar call is ambiguous — E0225, cleanly
    // rejected. No mirror: the program must not compile.
    main += `  x0 += "xy".repeat(2).len();\n  return x0;\n}\n`;
    return { src: sprinkleComment(r, src + main), std: units };
  }
  const sites = r.shuffle(["trim", "split", "contains", "indexOf", "padStart", "compare", "map", "filter", "sum", "count", "position", "takeDrop", "fold", "maxBy", "concat", "copyOf", "slice"]).slice(0, r.int(4, 7));
  // The string sites need text; the array sites need iter or arrays.
  const sWord = r.pick(["  pad me  ", "a-b-c", "wide load"]);
  if (sites.some((t) => ["trim", "split", "contains", "indexOf", "padStart", "compare"].includes(t)) && !units.includes("text")) units.push("text");
  if (sites.some((t) => ["map", "filter", "sum", "count", "position", "takeDrop", "fold", "maxBy"].includes(t)) && !units.includes("iter")) units.push("iter");
  if (sites.some((t) => ["concat", "copyOf", "slice"].includes(t)) && !units.includes("arrays")) units.push("arrays");
  src = "";
  for (const u of units) src += `import "../${u}";\n`;
  src += "\n";
  const xs = Array.from({ length: r.int(3, 6) }, () => r.int(0, 40));
  if (sites.some((t) => ["trim", "split", "contains", "indexOf", "padStart", "compare"].includes(t))) {
    main += `  let s = ${JSON.stringify(sWord)};\n`;
  }
  if (sites.some((t) => !["trim", "split", "contains", "indexOf", "padStart", "compare"].includes(t))) {
    main += `  let xs: Array[i32] = [${xs.join(", ")}];\n`;
  }
  for (const site of sites) {
    if (site === "trim") {
      const t = sWord.trim();
      main += `  let t1 = s.trim();\n  let t2 = text.trim(s);\n  x0 += t1.len() * 100 + t2.len();\n`;
      x0 += t.length * 100 + t.length;
    } else if (site === "split") {
      const sep = sWord.includes("-") ? "-" : " ";
      const parts = sWord.trim().split(sep);
      main += `  let parts = s.trim().split(${JSON.stringify(sep)});\n  x0 += parts.len() * 10 + parts[parts.len() - 1].len();\n`;
      x0 += parts.length * 10 + parts[parts.length - 1].length;
    } else if (site === "contains") {
      const needle = sWord.trim().includes("a") ? "a" : sWord.trim().slice(0, 1);
      const hit = sWord.includes(needle);
      main += `  if s.contains(${JSON.stringify(needle)}) {\n    x0 += 1;\n  }\n`;
      x0 += hit ? 1 : 0;
    } else if (site === "indexOf") {
      const needle = sWord.includes("-") ? "-" : "d";
      const at = sWord.indexOf(needle);
      main += `  match s.indexOf(${JSON.stringify(needle)}) {\n    Some(ix) => { x0 += ix + 1; }\n    None => { x0 += 9; }\n  }\n`;
      x0 += at >= 0 ? at + 1 : 9;
    } else if (site === "padStart") {
      const w = sWord.length + r.int(1, 5);
      main += `  x0 += s.trim().padStart(${w}, '.').len();\n`;
      x0 += Math.max(w, sWord.trim().length);
    } else if (site === "compare") {
      const other = r.pick(["m", "z", "a"]);
      const cmp = sWord < other ? -1 : sWord > other ? 1 : 0;
      main += `  x0 += s.compare(${JSON.stringify(other)}) + 1;\n`;
      x0 += cmp + 1;
    } else if (site === "map") {
      const k = r.int(2, 5);
      const mapped = xs.map((v) => v * k + 1);
      main += `  let up = xs.map(fn(v) => v * ${k} + 1);\n  x0 += up.get(0) + up.get(up.len() - 1);\n`;
      x0 += mapped[0] + mapped[mapped.length - 1];
    } else if (site === "filter") {
      const parity = r.chance(0.5) ? 0 : 1;
      const kept = xs.filter((v) => v % 2 === parity);
      main += `  let kept = xs.filter(fn(v) => v % 2 == ${parity});\n  x0 += kept.len();\n`;
      x0 += kept.length;
    } else if (site === "sum") {
      main += `  x0 += xs.sum() + iter.sum(xs);\n`;
      x0 += xs.reduce((t, v) => t + v, 0) * 2;
    } else if (site === "count") {
      const cnt = xs.filter((v) => v > 10).length;
      main += `  x0 += xs.count(fn(v) => v > 10);\n`;
      x0 += cnt;
    } else if (site === "position") {
      const posT = xs.findIndex((v) => v > 25);
      main += `  match xs.position(fn(v) => v > 25) {\n    Some(ix) => { x0 += ix + 2; }\n    None => { x0 += 7; }\n  }\n`;
      x0 += posT >= 0 ? posT + 2 : 7;
    } else if (site === "takeDrop") {
      const takeN = r.int(1, xs.length);
      const dropN = r.int(0, xs.length - 1);
      const taken = xs.slice(0, takeN);
      const dropped = xs.slice(dropN);
      main += `  let taken = xs.take(${takeN});\n  let dropped = xs.drop(${dropN});\n  x0 += taken.len() * 10 + dropped.len();\n`;
      x0 += taken.length * 10 + dropped.length;
    } else if (site === "fold") {
      const folded = xs.reduce((t, v) => t + v, 3);
      main += `  x0 += xs.fold(3, fn(a, v) => a + v);\n`;
      x0 += folded;
    } else if (site === "maxBy") {
      const mx = xs.reduce((m, v) => (m === -1 || m < v ? v : m), -1);
      main += `  match xs.maxBy(fn(a, b) => a < b) {\n    Some(v) => { x0 += v; }\n    None => { x0 += 5; }\n  }\n`;
      x0 += mx;
    } else if (site === "concat") {
      const other = Array.from({ length: r.int(1, 3) }, () => r.int(50, 90));
      main += `  let more: Array[i32] = [${other.join(", ")}];\n  let both = xs.concat(more);\n  x0 += both.len() + both.get(xs.length);\n`;
      x0 += xs.length + other.length + other[0];
    } else if (site === "copyOf") {
      main += `  x0 += xs.copyOf().len();\n`;
      x0 += xs.length;
    } else {
      const sl0 = r.int(0, xs.length - 1);
      const sl1 = r.int(sl0 + 1, xs.length);
      const slic = xs.slice(sl0, sl1);
      main += `  let win = xs.slice(${sl0}, ${sl1});\n  x0 += win.len()${slic.length > 0 ? " + win[0]" : ""};\n`;
      x0 += slic.length + (slic.length > 0 ? slic[0] : 0);
    }
  }
  main += `  return x0;\n}\n`;
  return { src: sprinkleComment(r, src + main), expect: x0, std: units };
}

/**
 * Slice aliasing observed ACROSS a call boundary: a helper writes through a
 * Slice[T] parameter while the caller keeps its own view of the same owner
 * and reads the writes back live — through the same view, through a
 * re-slice of it, and from inside a later loop iteration's window. The
 * mirror keeps one live JS array as the owner and models views as
 * {base, len} windows onto it, so aliasing falls out of the model instead
 * of being asserted. Bytes roots ride the same shapes with `as i32` reads
 * and byte-range writes.
 */
function genSliceAliasProgram(r) {
  const bytesRoot = r.chance(0.25);
  const n = r.int(3, 5);
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  let x0 = 0;
  // The owner's live memory; the view windows hang off it.
  const live = [];
  for (let i = 0; i < n; i++) live.push(bytesRoot ? r.int(0, 99) : r.int(0, 99));
  if (bytesRoot) {
    main += `  let buf: Bytes = Bytes.new();\n`;
    for (const v of live) main += `  buf.push(${v});\n`;
    main += `  let s = buf[1..${n - 1}];\n`;
    live.splice(0, 1);
    live.pop();
  } else {
    main += `  let xs: Array[i32] = [${live.join(", ")}];\n  let s = xs[0..${n}];\n`;
  }
  const read = (w, i) => (bytesRoot ? `${w}[${i}] as i32` : `${w}[${i}]`);
  const wLen = live.length;
  // The writer helper: deterministic v+i stores (byte carriers stay <= 255).
  if (bytesRoot) {
    main = `fn fillB(s: Slice[byte], v: byte) -> i32 {\n  let mut i = 0;\n  let mut seen = 0;\n  while i < s.len() {\n    s[i] = v;\n    seen += s[i] as i32;\n    i += 1;\n  }\n  seen\n}\n` + main;
  } else {
    main = `fn fillView(s: Slice[i32], v: i32) -> i32 {\n  let mut i = 0;\n  let mut seen = 0;\n  while i < s.len() {\n    s[i] = v + i;\n    seen += s[i];\n    i += 1;\n  }\n  seen\n}\n` + main;
  }
  const wv = bytesRoot ? r.int(100, 200) : r.int(10, 40);
  main += `  x0 += ${bytesRoot ? `fillB(s, ${wv})` : `fillView(s, ${wv})`};\n`;
  x0 += bytesRoot ? wv * wLen : wLen * wv + (wLen - 1) * wLen / 2;
  for (let i = 0; i < wLen; i++) live[i] = bytesRoot ? wv : wv + i;
  // The caller's OWN view reads the writes back live (the alias law across
  // the call boundary), then a re-slice hangs off it and sees them too.
  main += `  x0 += ${read("s", 0)} + ${read("s", wLen - 1)};\n`;
  x0 += live[0] + live[wLen - 1];
  if (wLen > 1) {
    const tEnd = r.int(1, wLen - 1);
    main += `  let t = s[0..${tEnd}];\n  x0 += t.len() + ${read("t", 0)};\n`;
    x0 += tEnd + live[0];
    if (tEnd > 1) {
      main += `  x0 += ${read("t", tEnd - 1)};\n`;
      x0 += live[tEnd - 1];
    }
  }
  // Per-iteration re-slices of the caller's view; the SECOND iteration's
  // write lands where the FIRST iteration's re-slice already read — the
  // final whole-window read folds the accumulated state.
  if (wLen >= 4 && r.chance(0.5)) {
    const half = Math.floor(wLen / 2);
    const kv = bytesRoot ? r.int(1, 30) : r.int(1, 20);
    main += `  let mut acc = 0;\n  for k in 0..2 {\n    let win = s[k * ${half}..k * ${half} + ${half}];\n    acc += ${bytesRoot ? `fillB(win, ${kv})` : `fillView(win, ${kv} + k)`};\n  }\n`;
    main += `  x0 += acc + ${read("s", 0)} + ${read("s", wLen - 1)};\n`;
    let acc = 0;
    for (let k = 0; k < 2; k++) {
      for (let i = 0; i < half; i++) {
        acc += bytesRoot ? kv : kv + k + i;
        live[k * half + i] = bytesRoot ? kv : kv + k + i;
      }
    }
    x0 += acc + live[0] + live[wLen - 1];
  }
  main += `  return x0;\n}\n`;
  return { src: sprinkleComment(r, main), expect: x0 };
}

/** The lexical join the dep projects' in-memory resolver plays the disk with. */
function dirOf(path) {
  const cut = path.lastIndexOf("/");
  return cut === -1 ? "" : path.slice(0, cut);
}
function joinDisplay(dir, path) {
  const raw = dir.length > 0 ? `${dir}/${path}` : path;
  const absolute = raw.startsWith("/");
  const out = [];
  for (const part of raw.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (out.length > 0 && out[out.length - 1] !== "..") out.pop();
      else if (!absolute) out.push("..");
      continue;
    }
    out.push(part);
  }
  return (absolute ? "/" : "") + out.join("/");
}
/** Resolve candidates the way the disk would: rooted candidates as-is, written paths joined to the importing file's directory. */
function depResolver(table) {
  return (path, importingFile) => {
    const joined = path.startsWith("/") ? path : joinDisplay(dirOf(importingFile), path);
    return table.get(joined) ?? null;
  };
}

/**
 * Dependency-scoped multi-file projects: the root's `[dependencies]` table
 * (as the host resolves it into `scopes`) routes `name/…` imports into a
 * vendor tree; the dependency's OWN table routes its files' deeper imports;
 * every module's name stays its file stem in the one project-wide
 * namespace. The rare ambiguity coin makes two dep units publish a name
 * that fits the same receiver and sugared at the call — the E0225
 * ambiguity, a clean rejection (no mirror). Files are keyed by their rooted
 * display paths, exactly the identities the driver hands the resolver.
 */
function genDepProject(r) {
  const px = r.int(10, 40);
  const py = r.int(1, 9);
  const depth = r.int(2, 9);
  const utilK = r.int(2, 5);
  const mainPath = "/proj/src/main.rho";
  const files = [];
  // The vendor tree: the named dependency, and the dependency's own deeper
  // dependency its manifest routes.
  files.push(["/proj/vendor/geomlib/inner/core.rho", `pub fn depth() -> i32 {\n  ${depth}\n}\n`]);
  files.push(["/proj/vendor/geomlib/shape.rho", [
    'import "inner/core";',
    "pub struct Point {",
    "  x: i32,",
    "  y: i32,",
    "}",
    "pub fn sum(p: Point) -> i32 {",
    "  p.x + p.y + core.depth()",
    "}",
  ].join("\n")]);
  const scaleK = r.int(2, 4);
  files.push(["/proj/vendor/geomlib/scale.rho", `import "inner2/one";\n\npub fn scale(v: i32) -> i32 {\n  v * ${scaleK} + one.one()\n}\n`]);
  files.push(["/proj/vendor/geomlib/inner2/one.rho", `pub fn one() -> i32 {\n  1\n}\n`]);
  // The root project's sibling module — it routes dep imports too.
  files.push(["/proj/src/util.rho", [
    'import "geomlib/inner/core";',
    "pub fn twice() -> i32 {",
    "  core.depth() * 2",
    "}",
  ].join("\n")]);
  // main.rho: the entry file the manifest names. The dep route, the deep
  // route through the SAME dep prefix, the sibling, and the dep's second
  // unit — four different resolutions in one file.
  const main = [
    'import "geomlib/shape";',
    'import "geomlib/scale";',
    'import "util";',
    "",
    "fn main() -> i32 {",
    `  let p = shape.Point { x: ${px}, y: ${py} };`,
    "  let total = shape.sum(p) + util.twice() + scale.scale(2);",
    "  total",
    "}",
  ].join("\n");
  const expect = (px + py + depth) + depth * 2 + (2 * scaleK + 1);
  const scopes = [
    { dir: "/proj/src", dependencies: [{ name: "geomlib", root: "/proj/vendor/geomlib" }] },
    {
      dir: "/proj/vendor/geomlib",
      dependencies: [
        { name: "inner", root: "/proj/vendor/geomlib/inner" },
        { name: "inner2", root: "/proj/vendor/geomlib/inner2" },
      ],
    },
    { dir: "/proj/vendor/geomlib/inner", dependencies: [] },
    { dir: "/proj/vendor/geomlib/inner2", dependencies: [] },
  ];
  const withAmbig = r.chance(0.1);
  if (withAmbig) {
    // Two dep units publish `shake` over a string first parameter; the
    // sugared call fits both — the E0225 ambiguity, cleanly rejected.
    files.push(["/proj/vendor/geomlib/shakeA.rho", `pub fn shake(s: string) -> i32 {\n  s.len()\n}\n`]);
    files.push(["/proj/vendor/geomlib/shakeB.rho", `pub fn shake(s: string) -> i32 {\n  s.len() * 2\n}\n`]);
    const ambigMain = [
      'import "geomlib/shakeA";',
      'import "geomlib/shakeB";',
      "",
      "fn main() -> i32 {",
      '  "ab".shake()',
      "}",
    ].join("\n");
    return {
      files: [...files, [mainPath, sprinkleComment(r, ambigMain)]],
      scopes,
      mainPath,
    };
  }
  // The entry/root law: a DEPENDENCY file defining `main` is refused (the
  // root owns the entry point), another clean rejection the oracles hold to
  // no-crash and the span law. The module's own shape.rho entry is replaced,
  // never duplicated.
  const withModuleMain = r.chance(0.1);
  if (withModuleMain) {
    const shapeIdx = files.findIndex(([name]) => name === "/proj/vendor/geomlib/shape.rho");
    files[shapeIdx] = ["/proj/vendor/geomlib/shape.rho", [
      'import "inner/core";',
      "pub struct Point {",
      "  x: i32,",
      "  y: i32,",
      "}",
      "pub fn sum(p: Point) -> i32 {",
      "  p.x + p.y + core.depth()",
      "}",
      "fn main() -> i32 {",
      "  0",
      "}",
    ].join("\n")];
    return {
      files: [...files, [mainPath, sprinkleComment(r, main)]],
      scopes,
      mainPath,
    };
  }
  return {
    files: [...files, [mainPath, sprinkleComment(r, main)]],
    scopes,
    mainPath,
    expect,
  };
}

// ---------- focused generators (fallible conversions, constants) ----------
// The surfaces the earlier families left untouched: `expr as? T` through
// `impl TryFrom[S] for T` beside `expr as T` through `impl From[S] for T`,
// and the constant family — scalar constant expressions, aggregate
// constants of every shape, `const NAME: T = comptime f(args);` evaluated
// at compile time. Every family is mirror-checked; every shape was verified
// against the real checker before emission (the laws the generators
// respect: `as?` answers the impl's own Result error type, the comptime
// prefix wraps exactly one call, a comptime callee stays pure and inside
// the budgets, constants read only what is declared before them, and a
// fixed array never zips — the zip form rides the element loop).

/**
 * `as?` conversions: a struct target with TryFrom[string] (a two-word
 * accepted set, an Err message otherwise), optionally From[string] beside
 * it for the plain spelling, an optional enum target with TryFrom[i32]
 * (a threshold refuses; odds and evens split the Ok variants), inputs on
 * known sides observed through match (both arms), unwrapOr and if let, and
 * one probe crossing a helper parameter. The JS mirror pins main() exactly.
 */
function genAsTryProgram(r) {
  let s = "";
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  let x0 = 0;
  const ok1 = r.pick(["ok", "go", "yes", "in"]);
  const ok2 = r.pick(["fine", "stop", "aye", "up"]);
  const payload = r.int(2, 20);
  const bump = r.int(1, 5);
  const errMsg = r.pick(["bad seed", "no", "refused", "denied"]);
  const rejectedWords = ["nope", "zz", "", "miss", "xx"];
  s += `struct Seed {\n  n: i32,\n}\n`;
  s += `impl TryFrom[string] for Seed {\n  fn tryFrom(s: string) -> Result[Seed, string] {\n`;
  s += `    if s == "${ok1}" {\n      return Ok(Seed { n: ${payload} });\n    }\n`;
  s += `    if s == "${ok2}" {\n      return Ok(Seed { n: ${payload + bump} });\n    }\n`;
  s += `    return Err("${errMsg}");\n  }\n}\n`;
  const withFrom = r.chance(0.5);
  if (withFrom) {
    s += `impl From[string] for Seed {\n  fn from(s: string) -> Seed {\n    return Seed { n: s.len() };\n  }\n}\n`;
  }
  const inputs = Array.from({ length: r.int(2, 4) }, () =>
    r.chance(0.6) ? r.pick([ok1, ok2]) : r.pick(rejectedWords));
  for (const w of inputs) {
    const accepted = w === ok1 ? payload : w === ok2 ? payload + bump : -1;
    const shape = r.int(0, 2);
    if (shape === 0) {
      main += `  match "${w}" as? Seed {\n    Ok(sd) => { x0 += sd.n * 10; }\n    Err(e) => { x0 += e.len(); }\n  }\n`;
      x0 += accepted >= 0 ? accepted * 10 : errMsg.length;
    } else if (shape === 1) {
      const fb = r.int(1, 6);
      main += `  x0 += ("${w}" as? Seed).unwrapOr(Seed { n: ${fb} }).n;\n`;
      x0 += accepted >= 0 ? accepted : fb;
    } else {
      const miss = r.int(1, 9);
      main += `  if let Ok(sd) = "${w}" as? Seed {\n    x0 += sd.n;\n  } else {\n    x0 += ${miss};\n  }\n`;
      x0 += accepted >= 0 ? accepted : miss;
    }
  }
  // The conversion crossing a helper parameter: the Err arm answers -1.
  if (r.chance(0.5)) {
    s += `fn probe(word: string) -> i32 {\n  match word as? Seed {\n    Ok(sd) => sd.n,\n    Err(_) => -1,\n  }\n}\n`;
    const hw = r.chance(0.6) ? r.pick([ok1, ok2]) : r.pick(rejectedWords.slice(1));
    main += `  x0 += probe("${hw}") * 100 + 7;\n`;
    const pv = hw === ok1 ? payload : hw === ok2 ? payload + bump : -1;
    x0 += (pv >= 0 ? pv : -1) * 100 + 7;
  }
  // The enum target: the threshold refuses, the parity splits the Ok arms.
  if (r.chance(0.5)) {
    const lim = r.int(3, 40);
    s += `enum Tag {\n  On(i32),\n  Off,\n}\n`;
    s += `impl TryFrom[i32] for Tag {\n  fn tryFrom(v: i32) -> Result[Tag, string] {\n`;
    s += `    if v > ${lim} {\n      return Err("big");\n    }\n`;
    s += `    if v % 2 == 0 {\n      return Ok(Tag.On(v));\n    }\n    return Ok(Tag.Off);\n  }\n}\n`;
    const tv = r.int(0, 60);
    main += `  match ${tv} as? Tag {\n    Ok(Tag.On(k)) => { x0 += k * 2; }\n    Ok(Tag.Off) => { x0 += 1; }\n    Err(_) => { x0 += 50; }\n  }\n`;
    x0 += tv > lim ? 50 : tv % 2 === 0 ? tv * 2 : 1;
    const tv2 = r.int(0, 60);
    main += `  if (${tv2} as? Tag).isErr() {\n    x0 += 9;\n  }\n`;
    x0 += tv2 > lim ? 9 : 0;
  }
  // The plain spelling through From, folded beside the fallible one.
  if (withFrom) {
    const fw = r.pick(["ab", "wheel", "z"]);
    main += `  x0 += ("${fw}" as Seed).n * 1000;\n`;
    x0 += fw.length * 1000;
  }
  main += `  return x0;\n}\n`;
  return { src: sprinkleComment(r, s + main), expect: x0 };
}

/**
 * The constant family: scalar constant expressions over an earlier const
 * (arithmetic, negation, bitwise, the byte wrap), aggregate constants of
 * every shape (array, nested grid, fixed array, struct, tuple, enum
 * payload), and the comptime calls — a loop-built array, a recursive fold,
 * a struct-payload array — evaluated at compile time and read like any
 * value. A closure body reads a constant; a comptime prefix wraps exactly
 * one call. Reads ride iteration, indexing, field and match sites; the JS
 * mirror folds the same values.
 */
function genConstComptimeProgram(r) {
  let s = "";
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  let x0 = 0;
  // The comptime callees: pure, source-carried, inside the budgets.
  const m = r.int(2, 5);
  const o = r.int(0, 4);
  const cn = r.int(3, 6);
  s += `struct Cell {\n  tag: i32,\n  w: f64,\n}\n`;
  s += `fn build(n: i32) -> Array[i32] {\n  let mut t: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < n {\n    t.push(i * ${m} - ${o});\n    i += 1;\n  }\n  t\n}\n`;
  const fk = r.int(6, 12);
  s += `fn fib(n: i32) -> i64 {\n  if n < 2 {\n    n as i64\n  } else {\n    fib(n - 1) + fib(n - 2)\n  }\n}\n`;
  const cellN = r.int(2, 4);
  s += `fn cells(n: i32) -> Array[Cell] {\n  let mut t: Array[Cell] = Array.new();\n  let mut i = 0;\n  while i < n {\n    t.push(Cell { tag: i % 3, w: i as f64 * 0.5 });\n    i += 1;\n  }\n  t\n}\n`;
  // (a) scalar constant expressions. Every const main reads, so the mirror
  // and the run observe the same folds.
  const base = r.int(2, 9);
  const k = r.int(2, 5);
  const c = r.int(0, 9);
  s += `const BASE: i32 = ${base};\n`;
  s += `const DERIVED: i32 = BASE * ${k} + ${c};\n`;
  main += `  x0 += DERIVED;\n`;
  x0 += base * k + c;
  if (r.chance(0.6)) {
    s += `const NEG: i32 = -BASE;\n`;
    main += `  x0 += NEG;\n`;
    x0 += -base;
  }
  if (r.chance(0.5)) {
    const p = r.int(1, 7);
    const q = r.int(1, 7);
    s += `const MASK: i32 = 0xFF & (${p} | ${q});\n`;
    main += `  x0 += MASK;\n`;
    x0 += 255 & (p | q);
  }
  if (r.chance(0.5)) {
    const b1 = r.int(150, 400);
    const b2 = r.int(150, 400);
    s += `const WB: byte = (${b1} + ${b2}) as byte;\n`;
    main += `  x0 += WB as i32;\n`;
    x0 += (b1 + b2) & 255;
  }
  // (b) aggregate constants.
  const tbl = Array.from({ length: r.int(2, 4) }, () => r.int(0, 99));
  s += `const TBL: Array[i32] = [${tbl.join(", ")}];\n`;
  main += `  for v in TBL {\n    x0 += v;\n  }\n  x0 += TBL[${tbl.length - 1}];\n`;
  x0 += tbl.reduce((a, v) => a + v, 0) + tbl[tbl.length - 1];
  if (r.chance(0.5)) {
    const g0 = Array.from({ length: r.int(1, 3) }, () => r.int(0, 9));
    const g1 = Array.from({ length: r.int(1, 3) }, () => r.int(0, 9));
    s += `const GRID: Array[Array[i32]] = [[${g0.join(", ")}], [${g1.join(", ")}]];\n`;
    main += `  for row in GRID {\n    for v in row {\n      x0 += v;\n    }\n  }\n`;
    for (const v of [...g0, ...g1]) x0 += v;
  }
  if (r.chance(0.4)) {
    const rv = [r.int(0, 99), r.int(0, 99)];
    s += `const ROW: [i32; 2] = [${rv.join(", ")}];\n`;
    main += `  x0 += ROW[0] + ROW[1];\n`;
    x0 += rv[0] + rv[1];
  }
  const px = r.int(1, 9);
  const py = r.int(1, 9);
  s += `struct Pt {\n  x: i32,\n  y: i32,\n}\n`;
  s += `const PT: Pt = Pt { x: ${px}, y: ${py} };\n`;
  main += `  x0 += PT.x * PT.y;\n`;
  x0 += px * py;
  const tw = r.pick(["ab", "tup", "z"]);
  const tn = r.int(1, 99);
  s += `const PAIR: (i32, string) = (${tn}, "${tw}");\n`;
  main += `  x0 += PAIR.0 + PAIR.1.len();\n`;
  x0 += tn + tw.length;
  const markPayload = r.int(1, 99);
  const markSep = r.chance(0.5);
  s += `enum Mk {\n  Word(i32),\n  Sep,\n}\n`;
  s += `const MARK: Mk = ${markSep ? "Mk.Sep" : `Mk.Word(${markPayload})`};\n`;
  main += `  match MARK {\n    Mk.Word(n) => { x0 += n; }\n    Mk.Sep => { x0 += 1; }\n  }\n`;
  x0 += markSep ? 1 : markPayload;
  // (c) the comptime calls: the loop-built array, the recursive fold, the
  // struct-payload array. Comptime constants evaluate in declaration order,
  // so every callee here reads none.
  s += `const CS: Array[i32] = comptime build(${cn});\n`;
  main += `  for v in CS {\n    x0 += v;\n  }\n  x0 += CS[${cn - 1}] * 2;\n`;
  const csVals = Array.from({ length: cn }, (_, i) => i * m - o);
  x0 += csVals.reduce((a, v) => a + v, 0) + csVals[cn - 1] * 2;
  if (r.chance(0.6)) {
    s += `const FIB: i64 = comptime fib(${fk});\n`;
    main += `  x0 += (FIB as i32) % 1000;\n`;
    let a = 0;
    let b = 1;
    for (let i = 0; i < fk; i++) {
      const t = a + b;
      a = b;
      b = t;
    }
    x0 += a % 1000;
  }
  if (r.chance(0.5)) {
    s += `const CELLS: Array[Cell] = comptime cells(${cellN});\n`;
    main += `  for c in CELLS {\n    x0 += c.tag + c.w as i32;\n  }\n`;
    for (let i = 0; i < cellN; i++) x0 += (i % 3) + Math.trunc(i * 0.5);
  }
  // A closure body reads the constants: the hoisted body reads the same
  // static objects.
  const ck = r.int(1, 9);
  main += `  let f = fn(k: i32) -> i32 {\n    k + TBL[0] + BASE\n  };\n  x0 += f(${ck});\n`;
  x0 += ck + tbl[0] + base;
  // The zip form over a constant array and a runtime array: the sides
  // evaluate once at loop entry.
  if (r.chance(0.4)) {
    const zr = Array.from({ length: r.int(1, 3) }, () => r.int(10, 20));
    main += `  let zrt: Array[i32] = [${zr.join(", ")}];\n  let mut zsum = 0;\n  for a, b in TBL, zrt {\n    zsum += a + b;\n  }\n  x0 += zsum;\n`;
    const zl = Math.min(tbl.length, zr.length);
    let zsum = 0;
    for (let i = 0; i < zl; i++) zsum += tbl[i] + zr[i];
    x0 += zsum;
  }
  main += `  if x0 > 1000000 {\n    return 1;\n  }\n  return x0;\n}\n`;
  return { src: sprinkleComment(r, s + main), expect: x0 };
}

// ---------- combination families ----------
// Three families for what only COMPOSITIONS reach. The slice family's views
// are concrete-typed and its dyn shapes never ride a view; the generic
// family's [T] never takes a Slice[T]. The attribute decorator never stacks
// a cfg drop beside an export mark on one decl, and the threads tier's
// dual-arm file shape exists only in examples/. The focused match/if-let/
// while-let generators emit one construct per shape — the nest laws (every
// arm exhaustive over a refutable scrutinee, a while-let drain inside a
// match arm's block, a guard reading a const) only bite when the constructs
// compose. Every shape here was verified against the real checker, is total
// by construction, and carries the exact JS mirror the focused families do.

/**
 * genSliceGenericProgram: value slices through generic functions beside
 * trait-object views. `window[T]` re-slices through [T], `firstOf[T]`
 * reads a head, `foldAt[T]` folds with a first-class closure over three
 * instantiations (i32, string, a value struct), and `Slice[dyn Area]`
 * carries the trait objects through the same view laws — an indexed for
 * over the boxes, a re-slice passed to the same helper, an element method
 * call through the view. Slices are picked in range, so the program
 * terminates and the mirror pins main() exactly.
 */
function genSliceGenericProgram(r) {
  const n = r.int(4, 6);
  const xs = Array.from({ length: n }, () => r.int(0, 20));
  const lo = r.int(0, n - 2);
  const hi = r.int(lo + 1, n);
  const mult = r.int(1, 3);
  let s = "";
  s += `value struct Vec2 {\n  x: f64,\n  y: f64,\n}\n\n`;
  s += `trait Area {\n  fn area(self) -> i32;\n}\n\n`;
  s += `struct Circle {\n  radius: i32,\n}\n\nimpl Area for Circle {\n  fn area(self) -> i32 {\n    3 * self.radius * self.radius\n  }\n}\n\n`;
  s += `struct Square {\n  side: i32,\n}\n\nimpl Area for Square {\n  fn area(self) -> i32 {\n    self.side * self.side\n  }\n}\n\n`;
  s += `fn window[T](s: Slice[T], lo: i32, hi: i32) -> Slice[T] {\n  s[lo..hi]\n}\n\n`;
  s += `fn firstOf[T](s: Slice[T]) -> T {\n  s[0]\n}\n\n`;
  s += `fn foldAt[T](s: Slice[T], init: i32, f: (T, i32) -> i32) -> i32 {\n  let mut acc = init;\n  for v in s {\n    acc = f(v, acc);\n  }\n  acc\n}\n\n`;
  s += `fn totalViews(v: Slice[dyn Area]) -> i32 {\n  let mut t = 0;\n  for i, sh in v {\n    t += sh.area() * (i + 1);\n  }\n  t\n}\n\n`;
  let main = `fn main() -> i32 {\n  let mut acc = 0;\n`;
  // The i32 instantiation: the root view, a [T] window off it, the indexed
  // walk and the closure fold.
  main += `  let mut xs: Array[i32] = Array.new();\n`;
  for (const v of xs) main += `  xs.push(${v});\n`;
  main += `  let root = xs[0..xs.len()];\n`;
  main += `  let mid = window(root, ${lo}, ${hi});\n`;
  main += `  acc += mid[0] + mid.len() * ${mult};\n`;
  main += `  for i, v in mid {\n    acc += i * v;\n  }\n`;
  const init = r.int(0, 5);
  main += `  acc += foldAt(mid, ${init}, fn(v: i32, a: i32) -> i32 {\n    a + v * ${mult}\n  });\n`;
  const midVals = xs.slice(lo, hi);
  let acc = midVals[0] + midVals.length * mult;
  midVals.forEach((v, i) => { acc += i * v; });
  acc += init + midVals.reduce((a, v) => a + v * mult, 0);
  // The string instantiation: a head read and a len-weighted fold.
  const words = Array.from({ length: 3 }, () => "w".repeat(r.int(1, 4)));
  main += `  let mut ws: Array[string] = Array.new();\n`;
  for (const w of words) main += `  ws.push("${w}");\n`;
  main += `  let wt = window(ws[0..ws.len()], 1, 3);\n`;
  main += `  acc += firstOf(wt).len();\n`;
  main += `  acc += foldAt(wt, 0, fn(t: string, a: i32) -> i32 {\n    a + t.len() * 10\n  });\n`;
  acc += words[1].length + (words[1].length + words[2].length) * 10;
  // The value-struct instantiation: a f64 field read through a [T] window.
  const vx = r.pick([0.5, 1.5, 2.5]);
  main += `  let v0 = Vec2 { x: ${vx}, y: 2.0 };\n  let mut vs: Array[Vec2] = Array.new();\n  vs.push(v0);\n  vs.push(v0);\n  let vw = window(vs[0..vs.len()], 0, 1);\n`;
  main += `  acc += (vw[0].x * 2.0) as i32 + vw.len() * 10;\n`;
  acc += Math.trunc(vx * 2) + 10;
  // The dyn views: the whole array behind one view, a [T] window of it
  // through the same helper, an element method call through the view.
  const rad = r.int(1, 3);
  const side = r.int(1, 5);
  const rad2 = r.int(1, 3);
  const areaOf = (kind, k) => (kind === "c" ? 3 * k * k : k * k);
  const elems = [`Circle { radius: ${rad} }`, `Square { side: ${side} }`, `Circle { radius: ${rad2} }`];
  main += `  let shapes: Array[dyn Area] = [${elems.join(", ")}];\n`;
  main += `  let sroot = shapes[0..shapes.len()];\n`;
  main += `  acc += totalViews(sroot);\n`;
  const dlo = r.int(0, 1);
  const dhi = dlo + r.int(1, 2);
  main += `  acc += totalViews(window(sroot, ${dlo}, ${dhi}));\n`;
  const dk = r.int(0, 2);
  main += `  acc += sroot[${dk}].area();\n`;
  const areas = [areaOf("c", rad), areaOf("s", side), areaOf("c", rad2)];
  const wsum = (from, to) => areas.slice(from, to).reduce((a, v, i) => a + v * (i + 1), 0);
  acc += wsum(0, 3) + wsum(dlo, dhi) + areas[dk];
  main += `  return acc;\n}\n`;
  return { src: sprinkleComment(r, s + main), expect: acc };
}

/**
 * genCfgArmProgram: the threads tier's dual-arm file beside the attribute
 * marks and the const pool. One decl name carries BOTH arms — the
 * `#[cfg(threads)]` shape over the shared region (dropped under the
 * default build, so the atomic calls never run) and the
 * `#[cfg(not(threads))]` shape main actually runs — and the marks stack
 * beside them: `#[export(worker)]` on the dropped pub worker, `#[repr(packed)]`
 * on the struct the kept arm reads, a doc run above the marks, and a
 * second kept/dropped pair steered by `cfg(target(wasm))` /
 * `cfg(target(node))`. The consts both arms read are the pool's scalars and
 * aggregates. The mirror is the kept arm only — the dropped arm's absence
 * is exactly what the default build's drop law states.
 */
function genCfgArmProgram(r) {
  const steps = r.int(2, 5);
  const mult = r.int(1, 4);
  const tbl = Array.from({ length: r.int(2, 4) }, () => r.int(1, 9));
  const k0 = r.int(1, 255);
  const v0 = r.int(1, 9);
  const withTag = r.chance(0.5);
  const tag = r.pick(["ok", "run", "sum"]);
  const withDoc = r.chance(0.3);
  const withWorker = r.chance(0.5);
  const withPrep = r.chance(0.4);
  const prepVal = r.int(3, 9);
  let s = `import "../atomic";\n\n`;
  s += `const STEPS: i32 = ${steps};\n`;
  s += `const MULT: i32 = ${mult};\n`;
  s += `const TBL: Array[i32] = [${tbl.join(", ")}];\n`;
  if (withTag) s += `const TAG: string = "${tag}";\n`;
  s += `\n#[repr(packed)]\nstruct Slot {\n  k: byte,\n  v: i64,\n}\n\n`;
  if (withDoc) s += `/// the worker half of the pair\n`;
  if (withWorker) s += `#[export(worker)]\n`;
  s += `#[cfg(threads)]\npub fn workerMain(workerId: i32) -> i32 {\n  let db = atomic.regionBase();\n  atomic.addI32(db, workerId * MULT);\n  atomic.loadI32(db)\n}\n\n`;
  s += `#[cfg(threads)]\nfn run() -> i32 {\n  let db = atomic.regionBase();\n  let mut i = 0;\n  while i < STEPS {\n    atomic.addI32(db, TBL[i % ${tbl.length}]);\n    i += 1;\n  }\n  atomic.loadI32(db)\n}\n\n`;
  s += `#[cfg(not(threads))]\nfn run() -> i32 {\n  let slot = Slot { k: ${k0}, v: ${v0} };\n  let mut acc = slot.k as i32 + slot.v as i32;\n  let mut i = 0;\n  while i < STEPS {\n    acc += TBL[i % ${tbl.length}] * MULT;\n    i += 1;\n  }\n`;
  if (withPrep) s += `  acc += prep();\n`;
  if (withTag) s += `  acc += TAG.len();\n`;
  s += `  acc\n}\n\n`;
  if (withPrep) {
    s += `#[cfg(target(wasm))]\nfn prep() -> i32 {\n  ${prepVal}\n}\n\n`;
    s += `#[cfg(target(node))]\nfn prep() -> i32 {\n  0\n}\n\n`;
  }
  s += `fn main() -> i32 {\n  run()\n}\n`;
  let acc = k0 + v0;
  for (let i = 0; i < steps; i++) acc += tbl[i % tbl.length] * mult;
  if (withPrep) acc += prepVal;
  if (withTag) acc += tag.length;
  return { src: sprinkleComment(r, s), expect: acc, std: ["atomic"] };
}

/**
 * genMixedNestProgram: match, if-let and while-let nested so each
 * construct's body carries the next — a match per element inside a while
 * walk, whose Num arm drains a while-let, whose Name arm chains an if /
 * else-if-let over charAt inside a while-let, whose End arm matches again
 * (literal arm, guard arm reading a const, wildcard) with an if-let in the
 * guard arm's block; main adds a tuple-scrutinee match with an if-let in
 * one arm. Every arm set is exhaustive over its own scrutinee, user variant
 * paths are qualified, and the helpers are total — the mirror simulates
 * the whole nest and pins main() exactly.
 */
function genMixedNestProgram(r) {
  const eName = r.pick(["Tok", "Sym", "Mark"]);
  const nums = Array.from({ length: r.int(2, 3) }, () => r.pick([2, 4, 7, 11, 42, 60]));
  const words = Array.from({ length: r.int(1, 2) }, () =>
    Array.from({ length: r.int(3, 5) }, () => r.pick(["a", "b", "z", "q"])).join(""));
  const cut = r.int(3, 7);
  const liftAt = r.int(1, 3);
  let helpers = `fn halve(k: i32) -> Option[i32] {\n  if k >= 2 {\n    Some(k / 2)\n  } else {\n    None\n  }\n}\n\n`;
  helpers += `fn mirror(c: char) -> Option[char] {\n  if c == 'z' {\n    None\n  } else {\n    Some('q')\n  }\n}\n\n`;
  helpers += `fn lift(x: i32) -> Option[i32] {\n  if x > ${liftAt} {\n    Some(x * 2)\n  } else {\n    None\n  }\n}\n\n`;
  helpers += `const CUT: i32 = ${cut};\n\n`;
  let s = `enum ${eName} {\n  Num(i32),\n  Name(string),\n  End,\n}\n\n`;
  s += helpers;
  let drain = `fn drain(toks: Array[${eName}]) -> i32 {\n  let mut acc = 0;\n  let mut it = 0;\n  while it < toks.len() {\n    match toks[it] {\n`;
  drain += `      ${eName}.Num(n) => {\n        acc += n;\n        let mut k = n;\n        while let Some(d) = halve(k) {\n          acc += d;\n          k = d;\n        }\n      }\n`;
  drain += `      ${eName}.Name(w) => {\n        let mut t = 0;\n        while let Some(c) = w.charAt(t) {\n          if c == 'a' {\n            acc += 1;\n          } else if let Some(u) = mirror(c) {\n            acc += u as i32;\n          } else {\n            acc += 2;\n          }\n          t += 1;\n        }\n      }\n`;
  drain += `      ${eName}.End => {\n        match acc {\n          0 => {\n            acc = 1;\n          }\n          x if x < CUT => {\n            let w = lift(x);\n            if let Some(v) = w {\n              acc += v;\n            }\n          }\n          _ => {\n            acc += 3;\n          }\n        }\n      }\n`;
  drain += `    }\n    it += 1;\n  }\n  acc\n}\n\n`;
  let main = `fn main() -> i32 {\n  let toks: Array[${eName}] = [`;
  let acc = 0;
  const elems = nums.map((n) => `${eName}.Num(${n})`).concat(words.map((w) => `${eName}.Name("${w}")`));
  elems.push(`${eName}.End`);
  main += elems.join(", ");
  main += `];\n  let mut acc = drain(toks);\n`;
  const sim = (list) => {
    let acc = 0;
    for (const el of list) {
      if (el.kind === "num") {
        acc += el.n;
        let k = el.n;
        while (k >= 2) {
          k = Math.floor(k / 2);
          acc += k;
        }
      } else if (el.kind === "name") {
        for (const c of el.w) {
          if (c === "a") acc += 1;
          else if (c !== "z") acc += "q".charCodeAt(0);
          else acc += 2;
        }
      } else {
        if (acc === 0) acc = 1;
        else if (acc < cut) {
          if (acc > liftAt) acc += acc * 2;
        } else acc += 3;
      }
    }
    return acc;
  };
  const list = [];
  for (const n of nums) list.push({ kind: "num", n });
  for (const w of words) list.push({ kind: "name", w });
  list.push({ kind: "end" });
  acc += sim(list);
  // The tuple match with an if-let in one arm: every shape exhaustive.
  const px = r.pick([0, 3, 6]);
  const py = r.pick([0, 2, 5]);
  main += `  let pair = (${px}, ${py});\n  match pair {\n    (0, y) => {\n      acc += y;\n    }\n    (x, 0) => {\n      if let Some(d) = halve(x) {\n        acc += d;\n      }\n    }\n    (x, y) => {\n      acc += x - y;\n      if x > y {\n        acc += 1;\n      }\n    }\n  }\n`;
  if (px === 0) acc += py;
  else if (py === 0) {
    let d = px;
    if (d >= 2) {
      d = Math.floor(d / 2);
      acc += d;
    }
  } else {
    acc += px - py;
    if (px > py) acc += 1;
  }
  main += `  return acc;\n}\n`;
  return { src: sprinkleComment(r, s + drain + main), expect: acc };
}

// Weighted dispatch: the classic soup plus one focused shape per surface.
// Weights are of the gen-mode slice only, out of 129. The 2025-2026 surface
// generators (if let / while let / Result main / Option-Result methods /
// struct update / char-string / math, 24 points) are funded by the classic
// soup (13 -> 9) and the shapes whose law another generator already hammers
// (match/generic/weak/bytes/capture/string 6 -> 4, cast/char 5 -> 4, pub/
// tuple/deferred 4 -> 3, labeled 5 -> 4, overload 3 -> 2), so the default
// run's wall time stays flat. The cov7 families (slices, user-Show println,
// mut-self methods, From/? chains, light closures, indexed field writes,
// punning, 22 points) rescale every existing family's share slightly
// without changing the table's shape. The cov8 families (format specs,
// `loop`, std calls — sort.byCmp with arrays/iter/text, 11 points) are
// funded by the classic soup again (9 -> 5), keeping the table's shape and
// the wall time flat while the newest surfaces each get a focused,
// mirror-checked family. The cov9 families (value structs + fixed arrays 3,
// dyn-through-closures 2, method-call sugar 3, cross-call slice aliasing 2
// — 10 points) are funded one point each by classic, bounds, capture,
// string, question, ifLet, whileLet, optMethods, math (2 -> 1) and slice,
// whose laws their older families and the new siblings still hammer — the
// total stays 129 and the wall time flat. The fallible-conversion and
// constant families (as? through TryFrom beside as through From 3,
// constants + comptime 3) are funded one point each from classic, capture,
// string, ifLet, whileLet and optMethods — whose laws the std and capture
// families still hammer — keeping the total 129 and the wall time flat; the
// zip form rides the labeled-loop family's sites, costing it nothing. The
// combination families (slice-through-generics with dyn views 2, the cfg
// dual-arm file 2, the mixed match/if-let/while-let nests 2) are funded one
// point each from match, question, generic, slice, dynClosure and
// pubExport — whose laws the new families share (the nests hammer match
// arms and refutable Option patterns, the slice-generic family hammers
// generic instantiation and slice views and dyn dispatch, the cfg family
// hammers the export marks) — keeping the total 129 and the wall time flat.
// The grammar-widening families (the round-3 note's parked pair, landed
// between campaigns): the okOr bridge family 2 points beside optMethods,
// the offset-window family 2 points at the table's end, funded one point
// each from bounds, bytes, question and resultMain — whose laws the new
// siblings share (the okOr family's `?` chains ride the question and
// resultMain shapes, the offset windows ride the bounds counting loop and
// the Bytes carriers) — keeping the total 129 and the wall time flat.
/**
 * The gen dispatch, wrapped so the drawn generator's band rides the result
 * (a quarantine record names it) — the single f() the wrapper consumes is
 * the same one the body drew before, so the draw order is untouched.
 */
function genProgram(r) {
  const roll = r.f() * 129;
  const g = genProgramDraw(r, roll);
  if (g !== undefined && typeof g === "object") return { ...g, genKind: Math.floor(roll / 3) };
  return g;
}

function genProgramDraw(r, roll) {
  if (roll < 3) return { src: genClassicProgram(r) };
  if (roll < 6) return genCollectionLiteralProgram(r);
  if (roll < 9) return genBoundsProgram(r);
  if (roll < 13) return genBoundsRefusalProgram(r);
  if (roll < 16) return { src: genMatchProgram(r) };
  if (roll < 19) return { src: genGenericProgram(r) };
  if (roll < 23) return { src: genWeakProgram(r) };
  if (roll < 26) return { src: genBytesProgram(r) };
  if (roll < 28) return { src: genCaptureProgram(r) };
  if (roll < 30) return { src: genStringProgram(r) };
  if (roll < 34) return { src: genCastProgram(r) };
  if (roll < 36) return { src: genQuestionProgram(r) };
  if (roll < 40) return { src: genCharProgram(r) };
  if (roll < 42) return { src: genPubExportProgram(r) };
  if (roll < 45) return { src: genTupleProgram(r) };
  if (roll < 48) return genDeferredInitProgram(r);
  if (roll < 52) return genLabeledLoopProgram(r);
  // The deepened new-surface generators: one focused shape each, every
  // program mirror-checked.
  if (roll < 54) return genIfLetProgram(r);
  if (roll < 56) return genWhileLetProgram(r);
  if (roll < 59) return genResultMainProgram(r);
  if (roll < 61) return genOptMethodsProgram(r);
  if (roll < 63) return genOkOrProgram(r);
  if (roll < 66) return genStructUpdateProgram(r);
  if (roll < 69) return genCharStringProgram(r);
  if (roll < 70) return genMathProgram(r);
  // The V128 generator takes 3 of the overload shape's points; the
  // default run's wall time stays flat.
  if (roll < 73) return genSimdProgram(r);
  // The cov7 families: the post-12-17 surfaces, three (or two) points each.
  if (roll < 75) return genSliceProgram(r);
  if (roll < 78) return genShowUserProgram(r);
  if (roll < 81) return genMutSelfProgram(r);
  if (roll < 84) return genFromChainProgram(r);
  if (roll < 87) return genLightClosureProgram(r);
  if (roll < 89) return genIndexedWriteProgram(r);
  if (roll < 92) return genPunningProgram(r);
  if (roll < 95) return genOverloadProgram(r);
  // The cov8 families: format specs, `loop`, and the std call surface.
  if (roll < 99) return genFormatSpecProgram(r);
  if (roll < 102) return genLoopProgram(r);
  if (roll < 106) return genStdProgram(r);
  // The cov9 families: the data-layout trio's other ships, dyn closures,
  // sugar, cross-call slice aliasing.
  if (roll < 109) return genValueStructProgram(r);
  if (roll < 110) return genDynClosureProgram(r);
  if (roll < 113) return genSugarProgram(r);
  if (roll < 115) return genSliceAliasProgram(r);
  // The fallible-conversion and constant families.
  if (roll < 118) return genAsTryProgram(r);
  if (roll < 121) return genConstComptimeProgram(r);
  // The combination families: the surfaces only compositions reach.
  if (roll < 123) return genSliceGenericProgram(r);
  if (roll < 125) return genCfgArmProgram(r);
  if (roll < 127) return genMixedNestProgram(r);
  // The grammar-widening families (between campaigns, the round-3 note's
  // parked pair): the okOr bridge sits beside optMethods, the offset
  // windows at the table's end.
  return genOffsetWindowProgram(r);
}

// ---------- extern mode ----------
// Scalar-signed `extern "env"` declarations plus the matching host import
// table, so the compiled module instantiates and runs against this harness.
// Kept in its own mode: no other program this harness generates touches the
// host. Host-side marshaling: i64 is BigInt, byte arrives 0..255, bool as
// boolean; the impls are pure functions of the arguments, so two runs (and
// the formatted rerun) agree. The stubs themselves are rebuilt from the
// drawn specs inside the bounded child — the deterministic impl lives in the
// child runner, the only place a host function can still meet the module.
const EXTERN_PARAM_TYPES = ["i32", "i64", "f64", "byte", "bool"];
const EXTERN_NAMES = ["add", "scale", "mix", "probe", "gain", "delta", "fold", "tail", "mark", "bump"];

// ---------- async surface generator (the async face's boundary kinds) ----------
/**
 * The async boundary's program alphabet, as a focused generator: the
 * completion form, the await state machine (two-await chains, the `?` ride
 * whose Err arm completes the fn, an await-carrying for loop), and the
 * never-awaited future whose machine still completes under the pump and
 * frees whole. Every program is deterministic under the recorded pump —
 * the host answers `a * 2 + 1` per call — and the mirror SIMULATES the
 * registry's FIFO (a machine's resume pushes its next await's ticket
 * behind the queued ones), so the expected stdout is exact and a
 * miscompile, a leak or a formatter regression is a named failure with
 * the seed.
 */
function genAsyncProgram(r) {
  const externCount = r.int(1, 3);
  let decls = "";
  for (let i = 0; i < externCount; i++) decls += `extern "host" async fn work${i}(a: i32) -> i32;\n`;
  const pickWork = () => r.int(0, externCount - 1);
  let asyncFns = "";
  let fnCounter = 0;
  let main = "fn main() -> i32 {\n";
  /** The mirror: prints in the pump's FIFO order. */
  const prints = [];
  const queue = [];
  const stmts = r.int(1, 3);
  for (let s = 0; s < stmts; s++) {
    const kind = r.int(0, 3);
    if (kind === 0) {
      // The completion form: the print rides the delivery turn.
      const a = r.int(0, 20);
      const wi = pickWork();
      main += `  work${wi}(${a}, fn(r: Result[i32, JsError]) -> unit {\n    match r {\n      Ok(v) => println("w${s}=\${v}"),\n      Err(_) => println("w${s}!"),\n    }\n  });\n`;
      queue.push({ cb: `w${s}=${a * 2 + 1}` });
    } else if (kind === 1) {
      // The two-await chain; main drops the future (the machine still
      // completes under the pump and the frame frees whole).
      const name = `run${fnCounter++}`;
      const a = r.int(0, 20);
      const segs = [`${name}a=${a * 2 + 1}`, `${name}b=${(a + 1) * 2 + 1}`];
      asyncFns += `async fn ${name}(a: i32) -> i32 {\n  let x = await work${pickWork()}(a);\n  match x {\n    Ok(v) => println("${segs[0].split("=")[0]}=\${v}"),\n    Err(_) => println("${name}a!"),\n  }\n  let y = await work${pickWork()}(a + 1);\n  match y {\n    Ok(v) => println("${segs[1].split("=")[0]}=\${v}"),\n    Err(_) => println("${name}b!"),\n  }\n  a\n}\n`;
      main += `  ${name}(${a});\n`;
      queue.push({ machine: { prints: segs }, seg: 0 });
    } else if (kind === 2) {
      // The `?` ride: the delivered Result unwraps on Ok; the Err arm
      // completes the fn (the pump answers Ok, so the ride always lands).
      const name = `tr${fnCounter++}`;
      const a = r.int(0, 20);
      const wi = pickWork();
      asyncFns += `async fn ${name}(a: i32) -> Result[i32, Fail] {\n  let v = await work${wi}(a)?;\n  println("${name}=\${v}");\n  Ok(v + 1)\n}\n`;
      main += `  ${name}(${a});\n`;
      queue.push({ machine: { prints: [`${name}=${a * 2 + 1}`] }, seg: 0 });
    } else {
      // An await-carrying for loop: the loop machinery's resume path.
      const name = `lp${fnCounter++}`;
      const a = r.int(0, 9);
      const wi = pickWork();
      asyncFns += `async fn ${name}(a: i32) -> i32 {\n  for i in 0..2 {\n    let r = await work${wi}(a + i);\n    match r {\n      Ok(v) => println("${name}=\${v} + i"),\n      Err(_) => println("${name}!"),\n    }\n  }\n  a\n}\n`;
      main += `  ${name}(${a});\n`;
      // The loop's two awaits share one println shape; the mirror spells
      // each delivery's exact line (v = (a + i) * 2 + 1; the printed text
      // interpolates v and the literal " + i").
      queue.push({ machine: { prints: [`${name}=${a * 2 + 1} + i`, `${name}=${(a + 1) * 2 + 1} + i`] }, seg: 0 });
    }
  }
  main += "  0\n}\n";
  const src =
    decls +
    "enum Fail { Bad }\n" +
    "impl From[JsError] for Fail {\n  fn from(_e: JsError) -> Fail {\n    Fail.Bad\n  }\n}\n" +
    asyncFns +
    main;
  while (queue.length > 0) {
    const job = queue.shift();
    if (job.cb !== undefined) prints.push(job.cb);
    else {
      prints.push(job.machine.prints[job.seg]);
      if (job.seg + 1 < job.machine.prints.length) queue.push({ machine: job.machine, seg: job.seg + 1 });
    }
  }
  return { src, expectOut: prints.map((line) => line + "\n").join("") };
}

function genExternProgram(r) {
  const n = r.int(1, 3);
  const names = r.shuffle([...EXTERN_NAMES]).slice(0, n);
  const specs = [];
  let decls = "";
  for (let i = 0; i < names.length; i++) {
    const nParams = r.int(0, 3);
    const params = [];
    for (let j = 0; j < nParams; j++) params.push({ name: `p${j}`, type: r.pick(EXTERN_PARAM_TYPES) });
    const ret = r.pick(["i32", "i32", "bool", "i64", "f64", "unit"]);
    specs.push({ name: names[i], params, ret });
    const sig = params.map((p) => `${p.name}: ${p.type}`).join(", ");
    decls += `extern "env" fn ${names[i]}(${sig})${ret === "unit" ? ";" : ` -> ${ret};`}\n`;
  }
  const argOf = (p) => {
    switch (p.type) {
      case "i32": return String(r.int(-5, 99));
      case "i64": return `${r.int(1, 99)}i64`;
      case "f64": return r.pick(["0.5", "1.5", "2.25", "0.75", "1.25"]);
      case "byte": return `${r.int(0, 255)}byte`;
      case "bool": return r.pick(["true", "false"]);
      default: return "0";
    }
  };
  let main = `fn main() -> i32 {\n  let mut x0 = 0;\n`;
  for (let i = 0; i < specs.length; i++) {
    const spec = specs[i];
    const args = spec.params.map(argOf).join(", ");
    const call = `${spec.name}(${args})`;
    // A dead extern stays legal (the import is tree-shaken); the rest run.
    if (r.chance(0.15) && specs.length > 1) continue;
    switch (spec.ret) {
      case "unit":
        main += `  ${call};\n`;
        break;
      case "bool": {
        const neg = r.chance(0.4) ? "!" : "";
        main += `  if ${neg}${call} {\n    x0 += ${r.int(1, 9)};\n  }\n`;
        break;
      }
      case "i32":
        main += `  x0 += ${call};\n`;
        break;
      case "i64": {
        if (r.chance(0.5)) {
          main += `  x0 += ${call} as i32;\n`;
        } else {
          const lv = `big${i}`;
          main += `  let ${lv} = ${call};\n  if ${lv} > ${r.int(0, 9)} {\n    x0 += ${r.int(1, 9)};\n  }\n`;
        }
        break;
      }
      default: {
        const fv = `f${i}`;
        main += `  let ${fv} = ${call};\n  if ${fv} > 1.0 {\n    x0 += ${r.int(1, 9)};\n  } else {\n    x0 += 1;\n  }\n`;
      }
    }
  }
  main += `  return x0;\n}\n`;
  // The host stubs are rebuilt from these specs inside the bounded child
  // (functions cannot cross the channel; the child carries the same
  // deterministic externEnvImpl the runs used when they executed in-thread).
  return { src: sprinkleComment(r, decls + main), envSpecs: specs };
}

// ---------- inflate mode ----------
// Seeded mutation of real zlib/gzip/raw streams against std/inflate. A
// generated payload is compressed by Node's zlib (a random level, so both
// Huffman and stored blocks appear), the bytes are damaged, and the result
// is embedded as a base64 literal in a one-call driver that imports the
// unit like any std consumer. The message whitelist is derived from the
// unit's own source, so a new documented tag needs no list edit here, and
// an undocumented one (or a trap, or a leak, or a Node-accepted stream rho
// waved through) is a failure with the failing stream in the dump.
// The unit's composite (the module law's directory shape): every file's
// string literals feed the whitelist.
// The unit's composite: every file's string literals feed the whitelist,
// so a new documented tag needs no list edit here and an undocumented one
// (or a trap, or a leak, or a Node-accepted stream rho waved through) is a
// failure with the failing stream in the dump.
const INFLATE_MSGS = new Set(
  [
    ...unitComposite(join(repo, "packages", "rho-libs", "binary", "src"), "inflate").matchAll(
      /"([a-z][a-z0-9 ,/-]{3,60})"/g,
    ),
  ].map((m) => m[1]),
);

// A payload whose compression exercises different deflate shapes: plain
// random bytes (stored blocks win), constant runs (maximal back-references)
// and wordy text (mixed literals and matches).
function genInflatePayload(r) {
  const kind = r.int(0, 2);
  const n = r.int(8, 256);
  const out = Buffer.alloc(n);
  if (kind === 0) {
    for (let i = 0; i < n; i++) out[i] = r.int(0, 255);
    return out;
  }
  if (kind === 1) {
    let at = 0;
    while (at < n) {
      const run = Math.min(r.int(1, 32), n - at);
      const v = r.int(0, 255);
      out.fill(v, at, at + run);
      at += run;
    }
    return out;
  }
  const words = ["deflate", "huffman", "distance", "literal", "window", "block", "stream"];
  let text = "";
  while (text.length < n) text += `${r.pick(words)} `;
  return Buffer.from(text.slice(0, n), "latin1");
}

// One damage round: a bit flip, a byte overwrite, a zero run, a truncation
// or appended junk — the shapes a real corrupting pipeline produces.
function mutateInflateStream(r, buf) {
  const next = Buffer.from(buf);
  const kind = r.int(0, 4);
  if (kind === 0 && next.length > 0) {
    const at = r.int(0, next.length - 1);
    next[at] ^= 1 << r.int(0, 7);
  } else if (kind === 1 && next.length > 0) {
    next[r.int(0, next.length - 1)] = r.int(0, 255);
  } else if (kind === 2 && next.length > 2) {
    const at = r.int(0, next.length - 2);
    next.fill(0, at, Math.min(at + r.int(1, 8), next.length));
  } else if (kind === 3 && next.length > 1) {
    return next.subarray(0, r.int(1, next.length - 1));
  } else {
    const junk = Buffer.alloc(r.int(1, 8));
    for (let i = 0; i < junk.length; i++) junk[i] = r.int(0, 255);
    return Buffer.concat([next, junk]);
  }
  return next;
}

function genInflateCase(r) {
  const wrapper = r.pick(["raw", "zlib", "gzip"]);
  let buf;
  if (r.chance(0.1)) {
    // Fully random bytes: almost always invalid, so the wrapper law and
    // the short-tag errors carry the seed.
    buf = Buffer.from([...Array(r.int(2, 64))].map(() => r.int(0, 255)));
  } else {
    const payload = genInflatePayload(r);
    const level = r.int(0, 9);
    buf = wrapper === "raw" ? zlib.deflateRawSync(payload, { level })
      : wrapper === "zlib" ? zlib.deflateSync(payload, { level })
      : zlib.gzipSync(payload, { level });
  }
  const rounds = r.int(1, 3);
  for (let i = 0; i < rounds; i++) buf = mutateInflateStream(r, buf);
  // The generated driver is already in canonical format: one import run,
  // the dec64/show shape the std inflate drivers use, one call, one line.
  const src = `import "../base64";
import "../hash";
import "binary/inflate";

fn dec64(s: string) -> Bytes {
  match base64.decode(s) {
    Ok(b) => b,
    Err(_) => {
      Bytes.new()
    },
  }
}

fn main() -> i32 {
  match inflate.inflate${wrapper === "raw" ? "Raw" : wrapper === "zlib" ? "Zlib" : "Gzip"}(dec64("${buf.toString("base64")}")) {
    Ok(b) => {
      println("ok len=\${b.len()} crc=\${hash.u32Hex(hash.crc32Bytes(b))}");
    },
    Err(e) => {
      println("err \${e.msg}@\${e.pos}");
    },
  }
  0
}
`;
  return { buf, wrapper, src };
}

// The unit-side oracle beyond runCompiled's determinism and leak checks:
// one line, an ok line only when Node agrees byte for byte, otherwise one
// of the unit's own message tags at an in-range position.
function checkInflateLine(line, buf, wrapper, label, seed, src) {
  const okM = /^ok len=(\d+) crc=([0-9a-f]{8})$/.exec(line);
  if (okM !== null) {
    let js = null;
    try {
      js = wrapper === "raw" ? zlib.inflateRawSync(buf) : wrapper === "zlib" ? zlib.inflateSync(buf) : zlib.gunzipSync(buf);
    } catch {
      js = null;
    }
    if (js === null) {
      fail(label, seed, "inflate", src, `rho accepted a stream Node rejects: ${line}`);
      return;
    }
    const jsCrc = (zlib.crc32(js) >>> 0).toString(16).padStart(8, "0");
    if (js.length !== Number(okM[1]) || jsCrc !== okM[2]) {
      fail(label, seed, "inflate", src, `rho/Node disagree on an accepted stream: rho len=${okM[1]} crc=${okM[2]}, Node len=${js.length} crc=${jsCrc}`);
    }
    return;
  }
  const errM = /^err ([^@]+)@(\d+)$/.exec(line);
  if (errM === null) {
    fail(label, seed, "inflate", src, `undocumented stdout: ${JSON.stringify(line)}`);
    return;
  }
  if (!INFLATE_MSGS.has(errM[1])) {
    fail(label, seed, "inflate", src, `undocumented inflate message: ${JSON.stringify(errM[1])}`);
    return;
  }
  const pos = Number(errM[2]);
  if (pos < 0 || pos > buf.length) {
    fail(label, seed, "inflate", src, `error position ${pos} outside the ${buf.length}-byte input`);
  }
}

// ---------- i32 expression programs with an exact oracle ----------
// Fully literal expression trees: `b` of / % is a nonzero literal, shift
// amounts are masked literals, so the JS-computed value is exact. rho i32
// arithmetic is 32-bit wrapping; `/` truncates toward zero, `%` is the
// remainder — the oracle folds the tree in JS and compares against main().
function genI32ExprSafe(r, depth) {
  if (depth <= 0 || r.chance(0.3)) {
    const v = r.int(-100, 100);
    return { s: String(v), v };
  }
  const a = genI32ExprSafe(r, depth - 1);
  const op = r.int(0, 9);
  if (op === 3 || op === 4) {
    let d = 0;
    do { d = r.int(-97, 97); } while (d === 0);
    const v = op === 3 ? a.v % d : Math.trunc(a.v / d);
    return { s: `(${a.s} ${op === 3 ? "%" : "/"} ${d})`, v: v | 0 };
  }
  if (op === 5 || op === 6) {
    const k = r.int(0, 31);
    const v = op === 5 ? a.v << k : a.v >> k;
    return { s: `(${a.s} ${op === 5 ? "<<" : ">>"} ${k})`, v: v | 0 };
  }
  const b = genI32ExprSafe(r, depth - 1);
  switch (op) {
    case 0: return { s: `(${a.s} + ${b.s})`, v: (a.v + b.v) | 0 };
    case 1: return { s: `(${a.s} - ${b.s})`, v: (a.v - b.v) | 0 };
    case 2: return { s: `(${a.s} * ${b.s})`, v: Math.imul(a.v, b.v) };
    case 7: return { s: `(${a.s} & ${b.s})`, v: (a.v & b.v) | 0 };
    case 8: return { s: `(${a.s} | ${b.s})`, v: (a.v | b.v) | 0 };
    default: return { s: `(${a.s} ^ ${b.s})`, v: (a.v ^ b.v) | 0 };
  }
}

// ---------- mutation ----------
const INSERT_POOL = ["}", "{", "(", ")", ";", ",", "fn", "let", "mut", "if", "else", "match",
  "while", "for", "in", "return", "0", "1", '"s"', "x", "+", "-", "*", "==", "->", ":", ".",
  "i32", "string", "// c", "/* c */", "${1}", "${1:.2}", "${1:x}", ":", "trait", "impl", "self",
  // The cov8 tokens: the new-surface spellings a plain token op would take
  // ages to stumble onto — range dots (both inclusivities), the light-closure
  // arrow, the loop keywords, and spec text in the flag/width/knob grammar
  // (a legal combo, an over-range width, and the unknown letter).
  "..", "..=", "=>", "loop", "break", "continue", "${1:+8.2}", "${1:08x}", "${1:z}",
  // The conversion/constant spellings: the fallible cast and the const item
  // head, so a token op can land the surfaces the focused families own.
  "as?", "const"];

/**
 * One STRUCTURAL mutation aimed inside the new constructs (a plain token op
 * lands anywhere; these land where the newest surface lives). Returns the
 * mutated source, or null when the source has no site for the drawn op (the
 * caller falls back to a plain token op). Every op produces a program the
 * oracle can handle: a compile refusal, a parse refusal, or a run that
 * traps/loops (mut mode abandons those) — never a harness crash.
 */
function mutateTargeted(r, src) {
  const op = r.int(0, 9);
  const all = (re) => {
    const sites = [];
    let m;
    re.lastIndex = 0;
    while ((m = re.exec(src)) !== null) {
      sites.push(m);
      if (m.index === re.lastIndex) re.lastIndex++;
    }
    return sites;
  };
  if (op === 0) {
    // Swap the two numeric bounds of one [a..b] slice or one `in a..b`
    // range: the bounds law (creation traps on start > end) and the empty
    // range both get exercised, and the mirror-checked for-ranges flip to
    // empty or reversed walks.
    const sites = all(/\[(-?\d+)\.\.(-?\d+)\]|\bin (-?\d+)\.\.=?(-?\d+)\b/g);
    if (sites.length === 0) return null;
    const hit = r.pick(sites);
    const nums = hit[0].match(/-?\d+/g);
    const marker = "\u0000A\u0000";
    const swapped = hit[0].replace(nums[0], marker).replace(nums[1], nums[0]).replace(marker, nums[1]);
    return src.slice(0, hit.index) + swapped + src.slice(hit.index + hit[0].length);
  }
  if (op === 1) {
    // Drop one knob character from one interpolation spec: `<+08` loses its
    // `+`, `5.2` becomes `.2`, `x` alone — every drop must be a clean
    // refusal or a still-valid spec, never a throw.
    const sites = all(/\$\{[^}\n]*:([^}\n]+)\}/g);
    if (sites.length === 0) return null;
    const hit = r.pick(sites);
    const specStart = hit.index + hit[0].indexOf(":") + 1;
    const at = r.int(0, hit[1].length - 1);
    return src.slice(0, specStart + at) + src.slice(specStart + at + 1);
  }
  if (op === 2) {
    // Insert one knob-ish character into one spec at a random position:
    // misplaced flags, unknown letters, doubled dots, out-of-range digit
    // runs — the E0100/E0208 family with the pointed spans.
    const sites = all(/\$\{[^}\n]*:([^}\n]*)\}/g);
    if (sites.length === 0) return null;
    const hit = r.pick(sites);
    const specStart = hit.index + hit[0].indexOf(":") + 1;
    const ch = r.pick(["<", "+", "0", ".", "x", "z", "8", "5"]);
    const at = r.int(0, hit[1].length);
    return src.slice(0, specStart + at) + ch + src.slice(specStart + at);
  }
  if (op === 3) {
    // Close a brace (or paren, or both) right after one closure arrow: the
    // body truncates mid-expression, the block structure breaks — parse
    // refusals with the arrow's span, plus the occasional still-valid shape.
    const sites = all(/=>/g);
    if (sites.length === 0) return null;
    const hit = r.pick(sites);
    const tail = r.pick([" }", ") }", " ;", " } else {", "}"]);
    return src.slice(0, hit.index + 2) + tail + src.slice(hit.index + 2);
  }
  if (op === 6) {
    // Value-struct aimed: drop the `value` keyword off one decl (the
    // placements that refuse heap types flip to refusals or stay valid as
    // heap structs), or inject a heap field into one (fields must be
    // non-heap — a clean E0xxx refusal naming the field).
    const decls = all(/value struct (\w+)\s*\{/g);
    if (decls.length > 0 && r.chance(0.5)) {
      const hit = r.pick(decls);
      const kwAt = hit.index;
      return src.slice(0, kwAt) + src.slice(kwAt + "value ".length);
    }
    const heads = all(/(value struct|struct) (\w+)\s*\{/g);
    if (heads.length === 0) return null;
    const hit = r.pick(heads);
    const close = src.indexOf("}", hit.index);
    if (close === -1) return null;
    const field = r.pick(["s: string,", "xs: Array[i32],", "o: Option[i32],"]);
    return src.slice(0, close) + "  " + field + "\n" + src.slice(close);
  }
  if (op === 7) {
    // Fixed-array aimed: bump one `[T; N]` count (the literal/count match
    // law — too few or too many elements is a clean refusal), or replace a
    // literal index with a computed one (indexing wants a compile-time
    // literal — the E0221 family).
    const counts = all(/\[\s*([a-zA-Z]+(?:\[[a-zA-Z]*\])?)\s*;\s*(\d+)\s*\]/g);
    if (counts.length === 0) return null;
    const hit = r.pick(counts);
    const n = parseInt(hit[2], 10);
    const next = r.chance(0.5) ? Math.max(0, n - 1) : n + 1;
    const swapped = hit[0].replace(/;\s*\d+\s*\]/, `; ${next}]`);
    return src.slice(0, hit.index) + swapped + src.slice(hit.index + hit[0].length);
  }
  if (op === 8) {
    // Receiver-law aimed: flip one `self` receiver to `mut self` (the
    // borrowed-receiver convention — a clean refusal on value structs, a
    // still-valid mutating method on heap structs), or drop the dot off one
    // method/sugar call (a parse refusal at the name).
    const sites = all(/fn (self|mut self)/g);
    if (sites.length > 0 && r.chance(0.6)) {
      const hit = r.pick(sites);
      const flipped = hit[0] === "fn self" ? "fn mut self" : "fn self";
      return src.slice(0, hit.index) + flipped + src.slice(hit.index + hit[0].length);
    }
    const calls = all(/\.([a-zA-Z][a-zA-Z0-9]*)\(/g);
    if (calls.length === 0) return null;
    const hit = r.pick(calls);
    return src.slice(0, hit.index) + src.slice(hit.index + 1);
  }
  if (op === 4) {
    // A value (or a bare `=`) right after `break`: the no-break-value law
    // must answer with a refusal, never a throw.
    const sites = all(/\bbreak\b/g);
    if (sites.length === 0) return null;
    const hit = r.pick(sites);
    const tail = r.pick([" 3", " =", " xs"]);
    return src.slice(0, hit.index + 5) + tail + src.slice(hit.index + 5);
  }
  if (op === 9) {
    // Conversion/constant aimed: drop the comptime prefix off one constant's
    // initializer (the runtime call the const law refuses — the pointed
    // E0212 spelling), or flip one `as?` to the plain `as` (a clean refusal
    // when only TryFrom carries the pair, a valid conversion when From
    // serves it).
    if (r.chance(0.5)) {
      const sites = all(/= comptime /g);
      if (sites.length === 0) return null;
      const hit = r.pick(sites);
      return src.slice(0, hit.index) + "= " + src.slice(hit.index + hit[0].length);
    }
    const flips = all(/ as\? /g);
    if (flips.length === 0) return null;
    const hit = r.pick(flips);
    return src.slice(0, hit.index) + " as " + src.slice(hit.index + hit[0].length);
  }
  // Flip `mut self`: drop an existing `mut `, or insert one before a plain
  // `self` parameter — the mut-self method law's own knob.
  const drops = all(/\(mut self\b/g);
  const adds = all(/\((?:self[),]|self \))/g);
  if (drops.length > 0 && (adds.length === 0 || r.chance(0.5))) {
    const hit = r.pick(drops);
    return src.slice(0, hit.index + 1) + src.slice(hit.index + 5);
  }
  if (adds.length > 0) {
    const hit = r.pick(adds);
    return src.slice(0, hit.index + 1) + "mut " + src.slice(hit.index + 1);
  }
  return null;
}

function collectSources() {
  const out = [];
  // FUZZ_MUT_SKIP_V128=1 drops the V128-heavy corpus files (simd and
  // the video drivers) from the mutation corpus. Legitimate for a SECOND mut
  // leg only: the known compiler throw (seeds/bug2) fires whenever a mutant
  // of those files touches a SIMD window method's error recovery, and it
  // would spend the whole campaign's failure slots on one already-recorded
  // bug. The default corpus stays complete.
  const skipV128 = process.env.FUZZ_MUT_SKIP_V128 === "1";
  const walk = (dir) => {
    let ents;
    try { ents = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".rho")) {
        try {
          const text = readFileSync(p, "utf8");
          if (skipV128 && /f32x4|i32x4|V128|v128/.test(text)) continue;
          out.push(text);
        } catch { /* skip */ }
      }
    }
  };
  walk(join(repo, "examples"));
  walk(join(repo, "demo"));
  walk(join(repo, "packages", "std", "tests"));
  return out;
}

function mutate(r, src) {
  // Token-ish spans: split keeping offsets roughly stable.
  const tokens = [];
  const re = /[A-Za-z_][A-Za-z0-9_]*|\d+\.\d+|\d+|"[^"\n]*"?|'[^'\n]*'?|\S/g;
  let m2;
  while ((m2 = re.exec(src)) !== null) tokens.push({ s: m2.index, e: m2.index + m2[0].length });
  if (tokens.length === 0) return src;
  // One draw in six is structural (aimed inside the new constructs); the
  // rest stay the plain token ops, now fed the cov8 token pool too.
  let kind = r.int(0, 5);
  if (kind === 5) {
    const t = mutateTargeted(r, src);
    if (t !== null) return t;
    kind = r.int(0, 4); // no site for the targeted op: a plain token op instead
  }
  const i = r.int(0, tokens.length - 1);
  const t = tokens[i];
  switch (kind) {
    case 0: return src.slice(0, t.s) + src.slice(t.e); // delete
    case 1: return src.slice(0, t.e) + src.slice(t.s) + src.slice(t.e); // duplicate
    case 2: { // swap two tokens
      const j = r.int(0, tokens.length - 1);
      const u = tokens[Math.min(i, j)], v = tokens[Math.max(i, j)];
      if (u.e > v.s) return src;
      return src.slice(0, u.s) + src.slice(v.s, v.e) + src.slice(u.e, v.s) +
        src.slice(u.s, u.e) + src.slice(v.e);
    }
    case 3: return src.slice(0, t.s) + r.pick(INSERT_POOL) + src.slice(t.e); // replace
    default: return src.slice(0, t.s) + r.pick(INSERT_POOL) + " " + src.slice(t.s); // insert
  }
}

// ---------- stress ----------
/**
 * The stress generators. One returns a `{ src, meta }` shape: the
 * wide-literal draw (case 10) carries `engineBoundary`, telling the runner
 * the engine's own validation refusal at instantiate is a legal verdict —
 * the checker imposes no size budget, so the draw must COMPILE (a refusal
 * there is the regression the draw hunts), and past the engine's local
 * budget the instantiate refuses in the engine's own voice, the boundary
 * the feature-edges pin holds AS IT IS. Values are unpinned on this draw.
 */
/**
 * The stress draw, wrapped so the generator kind rides the result: a
 * quarantine record names it (seed, mode, generator kind, observed peak),
 * and the draw order is untouched — the two ints the wrapper consumes are
 * the same two the body drew before.
 */
function genStress(r) {
  const kind = r.int(0, 10);
  const n = r.int(20, 300);
  const drawn = genStressDraw(r, kind, n);
  if (typeof drawn === "string") return { src: drawn, genKind: kind };
  return { ...drawn, genKind: kind };
}

function genStressDraw(r, kind, n) {
  switch (kind) {
    case 10: {
      // The wide array literal: the per-element temp lowering at widths
      // the ordinary draws never reach. One push pair of temps per
      // element, so the draw crosses the engine's local budget around the
      // tens of thousands — the compile must succeed either way, the run
      // is either clean or exactly that refusal.
      const width = r.int(1, 30000);
      const elems = Array.from({ length: width }, () => r.int(0, 99));
      const src = r.chance(0.5)
        ? `fn main() -> i32 {\n  let a: Array[i32] = [${elems.join(", ")}];\n  let mut acc = 0;\n  for v in a { acc += v; }\n  return acc % 97;\n}\n`
        : `fn main() -> i32 {\n  let a = [${elems.join(", ")}];\n  let mut acc = 0;\n  for v in a { acc += v; }\n  return acc % 97;\n}\n`;
      return { src, meta: { engineBoundary: true } };
    }
    case 0: { // deep paren chain
      let e = "1";
      for (let i = 0; i < n; i++) e = `(${e} + ${r.int(1, 9)})`;
      return `fn main() -> i32 {\n  return ${e};\n}\n`;
    }
    case 1: { // deep if nesting
      let s = "fn main() -> i32 {\n";
      for (let i = 0; i < n; i++) s += "  ".repeat(i + 1) + `if 1 == 1 {\n`;
      s += "  ".repeat(n + 1) + "return 0;\n";
      for (let i = n - 1; i >= 0; i--) s += "  ".repeat(i + 1) + "}\n";
      return s + "}\n";
    }
    case 2: { // wide match
      let s = "fn main() -> i32 {\n  let x = 7;\n  match x {\n";
      for (let i = 0; i < n; i++) s += `    ${i} => ${i},\n`;
      s += "    _ => -1,\n  }\n}\n";
      return s;
    }
    case 3: { // many declarations
      let s = "fn main() -> i32 {\n";
      for (let i = 0; i < n; i++) s += `  let v${i} = ${i % 7};\n`;
      s += "  return v0;\n}\n";
      return s;
    }
    case 4: { // long binary chain
      const parts = [];
      for (let i = 0; i < n; i++) parts.push(String(i % 5));
      return `fn main() -> i32 {\n  return ${parts.join(" + ")};\n}\n`;
    }
    case 5: { // long interpolation
      const pieces = [];
      for (let i = 0; i < Math.min(n, 60); i++) pieces.push(`\${${i % 9}}`);
      return `fn main() -> i32 {\n  let s = "${pieces.join("")}";\n  return s.len() as i32 - ${pieces.length};\n}\n`;
    }
    case 6: { // deep if-let nesting: the width-memo shape over the new
      // control flow — each level re-tests the Option and reassigns it.
      // Capped at 150 levels: an if-let level costs ~4 nesting levels
      // (the branch arms included), so deeper draws only bounce off the
      // checker's documented 600-level guard instead of exercising the
      // printer.
      let s = "fn main() -> i32 {\n";
      s += `  let mut o: Option[i32] = Some(${r.int(3, 9)});\n`;
      for (let i = 0; i < Math.min(n, 150); i++) {
        s += "  ".repeat(i + 1) + `if let Some(x${i}) = o {\n`;
        s += "  ".repeat(i + 2) + `o = if x${i} > 1 { Some(x${i} - 1) } else { None };\n`;
      }
      s += "  ".repeat(Math.min(n, 150) + 1) + "return 0;\n";
      for (let i = Math.min(n, 150) - 1; i >= 0; i--) {
        s += "  ".repeat(i + 1) + "} else {\n" + "  ".repeat(i + 2) + `return ${(i % 7) + 1};\n` + "  ".repeat(i + 1) + "}\n";
      }
      return s + "}\n";
    }
    case 7: { // wide else-if-let chain: the flat chain spelling, n arms deep
      let s = "fn main() -> i32 {\n";
      s += '  let r: Result[i32, string] = Err("miss");\n  let mut acc = 0;\n';
      s += "  if let Ok(v0) = r {\n    acc += v0;\n";
      for (let i = 1; i < Math.min(n, 60); i++) s += `  } else if let Ok(v${i}) = r {\n    acc += v${i};\n`;
      s += "  } else {\n    acc += 7;\n  }\n  return acc;\n}\n";
      return s;
    }
    default: {
      if (r.chance(0.5)) {
        // labeled while-let nest: two labeled loops, break/continue on the
        // outer label from inside the inner while let.
        const start = r.int(1, 5);
        const thresh = r.int(50, 400);
        let s = "fn main() -> i32 {\n  let mut steps = 0;\n";
        s += `  let mut o0: Option[i32] = Some(${start});\n`;
        s += "  outer: while let Some(a) = o0 {\n";
        s += "    let mut o1: Option[i32] = Some(2);\n";
        s += "    inner: while let Some(b) = o1 {\n";
        s += "      steps += a * 10 + b;\n";
        s += "      o1 = if b > 0 { Some(b - 1) } else { None };\n";
        s += "      if steps > " + thresh + " {\n        break outer;\n      }\n";
        s += "    }\n";
        s += "    o0 = if a > 0 { Some(a - 1) } else { None };\n";
        s += "  }\n  return steps;\n}\n";
        return s;
      }
      // The labeled `loop` nest (cov8): k labeled no-condition loops, the
      // innermost breaking the OUTERMOST label once a bounded counter passes
      // — every label resolves across the whole stack, each level's body
      // carries an exit (the nested break), and the counter terminates.
      const depth = Math.min(n, 40);
      const thresh = r.int(10, 60);
      let s = "fn main() -> i32 {\n  let mut steps = 0;\n";
      for (let i = 0; i < depth; i++) {
        s += "  ".repeat(i + 1) + `l${i}: loop {\n`;
        s += "  ".repeat(i + 2) + "steps += 1;\n";
        if (i === depth - 1) {
          s += "  ".repeat(i + 2) + `if steps >= ${thresh} {\n` + "  ".repeat(i + 3) + "break l0;\n" + "  ".repeat(i + 2) + "}\n";
        }
      }
      for (let i = depth - 1; i >= 0; i--) s += "  ".repeat(i + 1) + "}\n";
      s += "  return steps;\n}\n";
      return s;
    }
  }
}

/**
 * The std-units project (cov8): a lib module that imports the new std units
 * (arrays / iter / text / sort, bare-name spellings served by the resolver's
 * std map) and builds pub helpers over them, with main.rho importing the lib
 * and calling every helper. The light closures, the sort order law, the iter
 * combinators and the text pad/trim laws all cross a module boundary here —
 * the import graph the gen mode's single-file std program cannot build.
 * main passes ONE shared value set (an i32 array, a string), and the JS
 * mirror folds exactly what those helpers must answer.
 */
function genStdProject(r) {
  const units = r.shuffle(["arrays", "iter", "text", "sort"]).slice(0, r.int(2, 3));
  const vals = Array.from({ length: r.int(3, 6) }, () => r.int(0, 40));
  const word = r.pick([" hi ", "yo", "  go  ", "Wide"]);
  const padW = r.int(4, 8);
  let lib = units.map((u) => `import "${u}";`).join("\n") + "\n\n";
  const helpers = [];
  let expect = 0;
  if (units.includes("sort")) {
    const sorted = sortMirror(vals, (a, b) => a < b);
    helpers.push([
      "pub fn orderer(a: Array[i32]) -> i32 {",
      "  let sorted = sort.sortBy(a, fn(x, y) => x < y);",
      "  sorted[0] + sorted[sorted.len() - 1]",
      "}",
      "",
    ].join("\n"));
    expect += sorted[0] + sorted[sorted.length - 1];
  }
  if (units.includes("iter")) {
    const k = r.int(2, 5);
    const sum = vals.reduce((s0, v) => s0 + w32(w32(v * k) + 1), 0);
    helpers.push([
      "pub fn shifter(a: Array[i32]) -> i32 {",
      `  let up = iter.map(a, fn(x) => x * ${k} + 1);`,
      "  iter.sum(up)",
      "}",
      "",
    ].join("\n"));
    expect += sum;
  }
  if (units.includes("arrays")) {
    helpers.push([
      "pub fn padded(a: Array[i32]) -> i32 {",
      "  let rep = arrays.repeat(a[0], 3);",
      "  rep.len() + arrays.slice(a, 0, 1).len()",
      "}",
      "",
    ].join("\n"));
    expect += 3 + 1;
  }
  if (units.includes("text")) {
    helpers.push([
      "pub fn framed(w: string) -> i32 {",
      `  text.padStart(w, ${padW}, '.').len() + text.trim(w).len()`,
      "}",
      "",
    ].join("\n"));
    expect += Math.max(padW, word.length) + word.trim().length;
  }
  let main = 'import "lib";\n\nfn main() -> i32 {\n';
  main += `  let xs: Array[i32] = [${vals.join(", ")}];\n`;
  main += `  let word = ${JSON.stringify(word)};\n  let mut x0 = 0;\n`;
  if (units.includes("sort")) main += `  x0 += lib.orderer(xs);\n`;
  if (units.includes("iter")) main += `  x0 += lib.shifter(xs);\n`;
  if (units.includes("arrays")) main += `  x0 += lib.padded(xs);\n`;
  if (units.includes("text")) main += `  x0 += lib.framed(word);\n`;
  main += `  return x0;\n}\n`;
  return {
    files: [
      ["lib.rho", sprinkleComment(r, lib + helpers.join("\n"))],
      ["main.rho", sprinkleComment(r, main)],
    ],
    expect,
    stdUnits: units,
  };
}

// ---------- multi-file ----------
function genMulti(r) {
  // One project in three exercises the module-qualified surfaces: struct
  // literals through a path (plain and generic-with-explicit-args) and
  // qualified overload call sites, all against a sibling module. Another
  // third exercises the cross-unit bare-ctor gate: Option/Result in struct
  // fields and enum payloads in BOTH units, bare and qualified builtin ctor
  // spellings mixed against both units' expected types. One project in five
  // (cov8) imports the new std units from a lib module and calls the std
  // surface across the module boundary. One project in eight (cov9) is a
  // dependency-scoped project: a [dependencies] vendor tree whose own
  // manifest routes a deeper dependency, compiled through `scopes`.
  const roll = r.f();
  if (roll < 0.30) return genQualifiedProject(r);
  if (roll < 0.54) return genCrossUnitProject(r);
  if (roll < 0.72) return genStdProject(r);
  if (roll < 0.85) return genDepProject(r);
  const nFiles = r.int(2, 4);
  const files = [];
  const names = r.shuffle(["alpha", "beta", "gamma", "delta"]).slice(0, nFiles);
  for (let i = 0; i < nFiles; i++) {
    let f = "";
    if (i > 0) f += `import "${names[i - 1]}";\n`;
    f += `fn v${i}() -> i32 {\n  return ${r.int(1, 20)}${i > 0 ? ` + ${names[i - 1]}.v${i - 1}()` : ""};\n}\n`;
    // An occasional comment gives the formatter oracle real material here:
    // the never-lose-a-comment law applies to every file of a project.
    f = sprinkleComment(r, f);
    files.push([names[i] + ".rho", f]);
  }
  // main calls every module's fn, so it imports every module directly:
  // imports are not re-exported, a transitive import binds no names here.
  let mainImports = "";
  let mainCalls = "";
  for (let i = 0; i < nFiles; i++) {
    mainImports += `import "${names[i]}";\n`;
    mainCalls += `  let _ = ${names[i]}.v${i}();\n`;
  }
  files.push(["main.rho", sprinkleComment(r, `${mainImports}fn main() -> i32 {\n${mainCalls}  return 0;\n}\n`)]);
  return files;
}

/**
 * The module-qualified surfaces of a project: `vec.rho` declares a plain
 * struct, a generic struct and an overload pair; main constructs through
 * the path in both literal spellings (`vec.Point { ... }`,
 * `vec.Pair[i32] { ... }`), annotates with a qualified generic type, and
 * calls both overload members qualified. Every value folds into main's
 * return so the run oracle still pins the whole graph; the structs drop at
 * scope exit, so the leak check stays at zero.
 */
function genQualifiedProject(r) {
  const x = r.int(1, 9);
  const y = r.int(1, 9);
  const a = r.int(1, 9);
  const b = r.int(1, 9);
  const s1 = r.pick(["ab", "xyz"]);
  const s2 = r.pick(["q", "rst"]);
  const mod = [
    "pub struct Point {",
    "  x: i32,",
    "  y: i32,",
    "}",
    "",
    "pub struct Pair[T] {",
    "  a: T,",
    "  b: T,",
    "}",
    "",
    "pub fn g(v: Point) -> i32 {",
    "  v.x * 10 + v.y",
    "}",
    "",
    "pub fn g(p: i32, q: i32) -> i32 {",
    "  p * 100 + q",
    "}",
    "",
    "pub fn len2(p: Pair[string]) -> i32 {",
    "  p.a.len() * 10 + p.b.len()",
    "}",
    "",
    "pub fn take[T](v: T) -> i32 {",
    "  1",
    "}",
    "",
  ].join("\n");
  const main = [
    'import "vec";',
    "",
    "fn main() -> i32 {",
    `  let p = vec.Point { x: ${x}, y: ${y} };`,
    `  let pr = vec.Pair[i32] { a: ${a}, b: ${b} };`,
    `  let ps: vec.Pair[string] = vec.Pair[string] { a: "${s1}", b: "${s2}" };`,
    "  let _ = pr.a + pr.b;",
    `  return vec.g(p) * 100000 + vec.g(${a}, ${b}) * 100 + vec.len2(ps) + vec.take[i32](${a});`,
    "}",
    "",
  ].join("\n");
  // The JS mirror of main: the qualified literal's fields feed the struct
  // overload, the scalars feed the arity overload, the string pair feeds the
  // generic-instance method calls, and the typed module-path call adds its 1.
  const expect = ((x * 10 + y) * 100000 + (a * 100 + b) * 100 + (s1.length * 10 + s2.length) + 1) | 0;
  return {
    files: [
      ["vec.rho", sprinkleComment(r, mod)],
      ["main.rho", sprinkleComment(r, main)],
    ],
    expect,
  };
}

// ---------- oracles ----------
function spanLaw(diags, src, label, seed, mode) {
  for (const d of diags) {
    if (!(Number.isInteger(d.start) && Number.isInteger(d.end) && d.start >= 0 && d.start <= d.end && d.end <= src.length)) {
      fail(label, seed, mode, src, `span law violated: [${d.start}, ${d.end}) len=${src.length} msg=${JSON.stringify(d.message)}`);
    }
    if (typeof d.message !== "string" || d.message.length === 0) {
      fail(label, seed, mode, src, "empty diagnostic message");
    }
  }
}

function typeEq(a, b) {
  if (typeof BigInt !== "undefined" && typeof a === "bigint") return b === a;
  return a === b;
}

// Every executable program a seed draws — the generated families (gen,
// stress, inflate, async and every other runCompiled caller), the corpus
// mutants and the surface shapes alike — runs in a child process of its own,
// launched under the memory watchdog (tools/memwatch.py, the runner the
// root scripts wrap). The watchdog gives the child a hard per-process resident-memory budget and
// a wall timeout; what the generators cannot bound by construction — native
// memory inside V8's lazy compilation of a huge generated function — can
// therefore only ever cost the child its budget, never this process its
// window. A breach quarantines the seed (recorded with seed, mode, generator
// kind and observed peak) and the campaign moves on; a memory kill is never
// retried, and the per-seed resume boundary logged before the generated
// program is entered keeps an automatic resumption past it, never on it.
const MUT_RUN_MS = 1200;
let runExceeded = 0;
// Runs abandoned because the program tripped one of rho's defined trap
// records (1 index OOB, 2 OOM, 3 division fault, 4 call depth, 5 assert).
const runTrapped = {};

// ---------- quarantine ----------
// The bounded child's breach verdicts: a seed the watchdog killed for memory
// or whose run crossed the wall timeout is a finding to preserve, never an
// ordinary trap or a legal engine boundary, and never a window to re-enter.
const quarantineDir = join(here, "fuzz-quarantine");
let quarantined = 0;
const quarantineReasons = { memory: 0, timeout: 0 };
let lastQuarantine = null; // { seed, mode } — the guard against re-running a quarantined seed's program
const wasQuarantined = (seed) => lastQuarantine !== null && lastQuarantine.seed === seed;
// The program's own throw propagates to the family's driver exactly as the
// in-thread run's did: the child carries the underlying stack, and a verdict
// without one (a bare trap record, a norun) still throws with its kind named.
function verdictThrow(v) {
  return new Error(v.message ?? `run did not complete (${v.kind}${v.trapKind !== undefined ? `, rho trap kind ${v.trapKind}` : ""})`);
}

function quarantine(ctx, info) {
  quarantined++;
  quarantineReasons[info.reason] = (quarantineReasons[info.reason] || 0) + 1;
  lastQuarantine = { seed: ctx.seed, mode: ctx.mode };
  mkdirSync(quarantineDir, { recursive: true });
  const base = join(quarantineDir, `${ctx.mode}-${ctx.seed}`);
  const record = {
    seed: ctx.seed,
    mode: ctx.mode,
    ...(ctx.kind !== undefined ? { kind: ctx.kind } : {}),
    reason: info.reason,
    fired: info.fired ?? null,
    peakMib: info.peakMib ?? null,
    peakTreeMib: info.peakTreeMib ?? null,
    limitMib: info.limitMib ?? null,
    elapsedSeconds: info.elapsedSeconds ?? null,
    detail: info.detail ?? null,
    // The replay must ride the same --mode the campaign ran: the mode draw
    // is part of the seed's draw sequence, so a different --mode answers a
    // different program.
    replay: `node tools/fuzz.mjs --mode ${only} --start ${ctx.seed} --seeds 1`,
    recordedAt: new Date().toISOString(),
  };
  writeFileSync(`${base}.json`, JSON.stringify(record, null, 2) + "\n");
  if (typeof ctx.src === "string") writeFileSync(`${base}.rho`, ctx.src);
  const kindText = ctx.kind !== undefined ? ` kind=${ctx.kind}` : "";
  // This run's watchdog names its own kill ("peak over the budget"); a
  // resident patrol reaching the grandchild first leaves the watchdog's
  // last sample as the peak, and the record's fired field names the killer.
  const peakText = info.peakMib !== null && info.peakMib !== undefined
    ? (info.fired === "external-sigkill"
      ? `last observed peak ${info.peakMib} MiB, budget ${info.limitMib ?? "?"} MiB (a resident patrol killed the child)`
      : `peak ${info.peakMib} MiB over the ${info.limitMib ?? "?"} MiB budget`)
    : `${info.reason} budget`;
  const line = `  ... seed ${ctx.seed} QUARANTINED (${info.reason}, ${peakText}, mode=${ctx.mode}${kindText}) — recorded in tools/fuzz-quarantine/${ctx.mode}-${ctx.seed}.json; never retried`;
  console.error(line);
  appendSeedLog(line);
}

// ---------- the resume boundary ----------
// The last started seed is logged BEFORE the generated program is entered
// (not only each 500-seed milestone), so an auto-respawn supervisor resumes
// after it — never re-running the failing draw. stdout unless --quiet
// (quiet means no per-seed noise, the campaign summary still names every
// seed's verdict); --log always carries it, which is what a supervisor
// tails.
let seedLogPath = null;
function appendSeedLog(line) {
  if (seedLogPath !== null) {
    try {
      appendFileSync(seedLogPath, line + "\n");
    } catch (e) {
      console.error(`fuzz: cannot append to --log ${seedLogPath}: ${e.message}`);
      seedLogPath = null;
    }
  }
}
function seedStarted(seed, mode) {
  const line = `  ... seed ${seed} started (mode=${mode})`;
  if (!quiet) console.log(line);
  appendSeedLog(line);
}

// ---------- the watchdog ----------
function memwatchScript() {
  const override = process.env.RHO_MEMWATCH;
  if (override !== undefined && override !== "") return override;
  const p = join(here, "memwatch.py");
  return existsSync(p) ? p : null;
}

// The child runner: one wasm module, the run contract on stdin (base64 wasm,
// the rounds, the async pump flag, the extern specs), one JSON verdict line
// on stdout. Everything expensive — instantiation and every main() round
// alike — happens here under the watchdog's budget; the parent only compares
// verdicts. rho writes a trap record at 3840 before trapping: 0 none, 1
// index OOB, 2 out of memory, 3 division fault, 4 call depth, 5 failed
// assert. All five are the language's defined runtime behavior, so a
// mutated program that trips one is a defined trap of a (possibly
// pathological) program, not a compiler failure — the runner reports the
// kind and the driver judges it per family. An engine-level throw with no
// record stays a reported failure.
const GUARD_RUNNER_SRC = `
import { instantiateRho, rhoClockGroupFor } from ${JSON.stringify(new URL("../packages/compiler/dist/src/index.js", import.meta.url).href)};
function rhoTrapKind(instance) {
  try {
    const mem = instance.exports && instance.exports.memory;
    if (mem instanceof WebAssembly.Memory) {
      return new DataView(mem.buffer).getUint32(3840, true);
    }
  } catch {}
  return 0;
}
// A program's clock externs (the extern-clock example sits in the corpus)
// still run, and stay deterministic: the two runs read the same constants,
// so the driver's nondeterminism oracle keeps its meaning. Duplicated here
// because functions cannot cross the channel.
function deterministicClockImports(wasm) {
  const group = rhoClockGroupFor(wasm);
  if (group === undefined) return undefined;
  const ns = Object.keys(group)[0];
  const det = {};
  for (const field of Object.keys(group[ns])) {
    det[field] = field.endsWith("wallEpochMs") ? () => 1700000000000 : () => 1000000;
  }
  return { [ns]: det };
}
// The extern family's host stubs, rebuilt from the specs the generator
// drew — the same deterministic stubs the parent's externEnvImpl built
// in-thread before the runs moved into this child.
function externEnvImpl(spec) {
  const k = spec.name.length + spec.params.length;
  return (...args) => {
    let h = k;
    spec.params.forEach((p, i) => {
      const a = args[i];
      switch (p.type) {
        case "i32": h += a | 0; break;
        case "i64": h += Number(a % 9973n); break;
        case "f64": h += Math.trunc(a) % 9991; break;
        case "byte": h += a; break;
        case "bool": h += a ? 1 : 0; break;
      }
    });
    switch (spec.ret) {
      case "i32": return (h * 3 + 1) | 0;
      case "i64": return BigInt((h % 100003) + 1);
      case "f64": return ((h % 97) + 1) / 4;
      case "bool": return (h & 1) === 0;
      default: return undefined;
    }
  };
}
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
let spec;
try {
  spec = JSON.parse(Buffer.concat(chunks).toString("utf8"));
} catch (e) {
  console.error("guard runner: malformed contract on stdin: " + e.message);
  process.exit(1);
}
const wasm = Uint8Array.from(Buffer.from(spec.wasm, "base64"));
const results = [];
let verdict = null;
try {
  for (let i = 0; i < spec.rounds; i++) {
    let out = "";
    let instance;
    const opts = {};
    if (spec.oomHook === true) opts.oomHook = true;
    if (spec.pump === true) {
      // The async battery's recorded pump, on the RAW protocol: the host
      // stubs capture (extern ordinal, args, ticket), main runs, then every
      // recorded ticket resolves with args[0] * 2 + 1 in FIFO order (the
      // registry's own order), and the drain turns let the delivered
      // machines finish before the leak check reads.
      const mod = new WebAssembly.Module(wasm.slice());
      const queue = [];
      const group = {};
      let externIndex = 0;
      for (const imp of WebAssembly.Module.imports(mod)) {
        if (imp.kind === "function" && imp.module === "host") {
          const idx = externIndex++;
          group[imp.name] = (...a) => {
            queue.push({ impIndex: idx, args: a, ticket: a[a.length - 1] });
            return 0;
          };
        }
      }
      opts.imports = { host: group };
      try {
        instance = await instantiateRho(wasm.slice(), (t) => { out += t; }, undefined, opts);
      } catch (e) {
        verdict = { kind: "compile-error", name: e && e.name, message: String(e && e.stack || e) };
        break;
      }
      let ret;
      try {
        ret = instance.exports.main();
      } catch (e) {
        const kind = rhoTrapKind(instance);
        if (kind > 0) { verdict = { kind: "trapped", trapKind: kind, message: String(e && e.stack || e) }; break; }
        verdict = { kind: "throw", message: String(e && e.stack || e) };
        break;
      }
      try {
        while (queue.length > 0) {
          const job = queue.shift();
          (instance.exports["rho_async_resolve$" + job.impIndex])(job.ticket, 1, job.args[0] * 2 + 1, 0, 0);
        }
        for (let turn = 0; turn < 50; turn++) {
          await new Promise((r) => setImmediate(r));
          if (instance.exports.__rho_live_objects() === 0) break;
        }
      } catch (e) {
        const kind = rhoTrapKind(instance);
        if (kind > 0) { verdict = { kind: "trapped", trapKind: kind, message: String(e && e.stack || e) }; break; }
        verdict = { kind: "throw", message: String(e && e.stack || e) };
        break;
      }
      const live = instance.exports.__rho_live_objects ? instance.exports.__rho_live_objects() : -1;
      results.push({ out, ret, live });
      continue;
    }
    // Plain contract: the program's own clock externs bind deterministically,
    // the extern family's specs rebuild their stubs, the surface's oom hook
    // rides the option.
    const clock = deterministicClockImports(wasm);
    if (spec.envSpecs !== undefined || clock !== undefined) {
      opts.imports = {
        ...(spec.envSpecs !== undefined ? { env: Object.fromEntries(spec.envSpecs.map((s) => [s.name, externEnvImpl(s)])) } : {}),
        ...(clock ?? {}),
      };
    }
    try {
      instance = await instantiateRho(wasm.slice(), (t) => { out += t; }, undefined, opts);
    } catch (e) {
      verdict = { kind: "compile-error", name: e && e.name, boundary: e instanceof WebAssembly.CompileError, message: String(e && e.stack || e) };
      break;
    }
    let ret;
    try {
      ret = typeof instance.exports.main === "function" ? instance.exports.main() : undefined;
    } catch (e) {
      if (e && e.name === "RhoExit") { verdict = { kind: "exit" }; break; }
      const kind = rhoTrapKind(instance);
      if (kind > 0) { verdict = { kind: "trapped", trapKind: kind, message: String(e && e.stack || e) }; break; }
      verdict = { kind: "throw", message: String(e && e.stack || e) };
      break;
    }
    if (ret === undefined) { verdict = { kind: "norun" }; break; }
    const live = instance.exports.__rho_live_objects ? instance.exports.__rho_live_objects() : -1;
    results.push({ out, ret, live });
  }
} catch (e) {
  verdict = { kind: "throw", message: String(e && e.stack || e) };
}
if (verdict === null) verdict = { kind: "ok", results };
console.log(JSON.stringify(verdict));
`;

// The watchdog's own event log, one file per child under a temp directory
// removed at exit: a resident patrol (the machine's `memwatch watch`
// daemon) may SIGKILL the grandchild before this run's watchdog samples —
// the child still dies at the budget, and the watchdog's log then carries
// the observed peak the quiet stderr withholds.
let watchdogLogDir = null;
let watchdogLogSeq = 0;
function watchdogLogFile() {
  if (watchdogLogDir === null) {
    watchdogLogDir = mkdtempSync(join(os.tmpdir(), "fuzz-watchdog-"));
    process.on("exit", () => {
      try { rmSync(watchdogLogDir, { recursive: true, force: true }); } catch {}
    });
  }
  watchdogLogSeq++;
  return join(watchdogLogDir, `watch-${watchdogLogSeq}.log`);
}

/**
 * The stall path's evidence: a child SIGKILLed by this cap — the "watchdog
 * hung?" red — never reaches the close handler's classification, so the
 * per-child watchdog log (a temp file the process wipes at exit) is the only
 * record of what the watchdog saw before it stopped answering, and the
 * program dump alone cannot carry it. Copy the log into the fail dir beside
 * the program dump — an absent or empty log is preserved too, as the named
 * proof the watchdog never wrote an event — and let the red line point at
 * the file. The green path's read-and-remove at close stays untouched.
 * Returns the preserved path, or null when even the copy failed (the red
 * line then names no file rather than lying about one).
 */
function preserveWatchdogLog(ctx, wlog, capSeconds) {
  try {
    mkdirSync(failDir, { recursive: true });
    const dest = join(failDir, `${ctx.mode}-${ctx.seed}.watchdog.log`);
    let events = "";
    try { events = readFileSync(wlog, "utf8"); } catch {}
    const header = `the harness cap (${capSeconds}s) SIGKILLed seed ${ctx.seed}'s bounded child (mode=${ctx.mode}) before the watchdog classified it — the stall path's evidence, preserved ${new Date().toISOString()}\n`;
    writeFileSync(dest, header + (events !== ""
      ? events
      : "(the watchdog log was absent or empty when the cap fired — it never wrote an event)\n"));
    return dest;
  } catch {
    return null;
  }
}

/**
 * Runs one compiled module in a child process under the memory watchdog:
 * a hard per-process resident budget (--run-mib, the 2 GiB law) and a wall
 * timeout (--run-seconds; mut keeps its own 1.2 s) wrap the whole run
 * contract. Returns
 *   { verdict }        — the child's own verdict (kind ok/norun/exit/
 *                        trapped/throw/compile-error); the caller maps it
 *                        to the family's laws,
 *   { quarantined }    — the watchdog killed the child (memory) or the run
 *                        crossed the wall (timeout): the record is already
 *                        written, the caller skips every further oracle for
 *                        the seed,
 *   { failed }         — the harness failed around the child (no verdict,
 *                        a crash the watchdog did not classify): the caller
 *                        fails the seed.
 * A watchdog that cannot itself run (exit 125, spawn failure) stops the
 * campaign outright: unbounded runs are refused, never fallen back to.
 */
function guardedRun(wasm, contract, ctx) {
  return new Promise((resolve) => {
    const budgetMib = runBudgetMib;
    const wallSeconds = contract.timeoutSeconds ?? runWallSeconds;
    const wlog = watchdogLogFile();
    const argv = [
      "python3", memwatchPath, "run",
      "--process-mib", String(budgetMib),
      "--tree-mib", String(budgetMib),
      "--timeout", String(wallSeconds),
      // These children are sub-second jobs (node start, compiler import,
      // instantiate, run): the runner's default 0.1 s sweep can land twice
      // inside one child's whole life, so the budget would ride on the
      // child's shape. A 20 ms sweep always lands inside one.
      "--interval", "0.02",
      "--quiet",
      "--log", wlog,
      "--",
      process.execPath, "--input-type=module", "-e", GUARD_RUNNER_SRC,
    ];
    const child = childProcess.spawn(argv[0], argv.slice(1), {
      cwd: repo,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    // The watchdog owns the wall; this cap only answers a watchdog that
    // never comes back (hung sampler, lost child), so it is wide: twice the
    // wall, at least ten seconds past it.
    const capMs = Math.max(wallSeconds * 2, wallSeconds + 10) * 1000;
    const capTimer = setTimeout(() => {
      if (settled) return;
      settled = true;
      // The close handler never classifies this child (it was killed, not
      // finished), so preserve its watchdog log first — a stall reproduces
      // its own evidence instead of leaving the temp dir to the exit wipe.
      const preserved = preserveWatchdogLog(ctx, wlog, capMs / 1000);
      child.kill("SIGKILL");
      resolve({ failed: `the bounded child did not return within ${capMs / 1000}s (watchdog hung?)${preserved === null ? "" : `; the child's watchdog log is preserved at ${preserved}`}` });
    }, capMs);
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(capTimer);
      resolve(result);
    };
    child.stdout.on("data", (c) => { stdout += c; });
    child.stderr.on("data", (c) => { stderr += c; });
    child.stdin.on("error", () => { /* the child may die before reading; close() classifies */ });
    child.on("error", (e) => {
      finish({ failed: `the memory watchdog could not be started: ${e}` });
    });
    child.on("close", (code) => {
      // The watchdog's own log carries every event it wrote (even under
      // --quiet), including the peak it sampled before a patrol outside
      // this run's watchdog did the killing.
      let watchLog = "";
      try { watchLog = readFileSync(wlog, "utf8"); } catch {}
      try { rmSync(wlog, { force: true }); } catch {}
      const events = stderr + "\n" + watchLog;
      const peakProcess = events.match(/peakProcess=([0-9.]+)MiB/);
      const peakTree = events.match(/peakTree=([0-9.]+)MiB/);
      const limitProcess = events.match(/processLimit=([0-9.]+)MiB/);
      const limitTree = events.match(/treeLimit=([0-9.]+)MiB/);
      const elapsed = events.match(/elapsed=([0-9.]+)s/);
      const peakOf = (m) => (m ? Number(m[1]) : null);
      const breachInfo = (reason, fired, limitM) => ({
        reason,
        fired,
        peakMib: peakOf(peakProcess),
        peakTreeMib: peakOf(peakTree),
        limitMib: peakOf(limitM),
        elapsedSeconds: peakOf(elapsed),
        detail: events.split("\n").filter((l) => l.includes("KILLED") || l.includes("memwatch")).join(" | ").slice(0, 400),
      });
      if (code === 137) {
        // The child tree was SIGKILLed over memory: by this run's watchdog
        // (the KILLED line names which budget fired) or by the machine's
        // resident patrol reaching the grandchild first — either way the
        // child died at the budget. Quarantine the seed — recorded with its
        // seed, mode, generator kind and observed peak — and never re-enter
        // it.
        const killedAsTree = events.includes("reason=tree-footprint");
        const fired = events.includes("KILLED")
          ? (killedAsTree ? "tree-footprint" : "process-footprint")
          : "external-sigkill";
        quarantine(ctx, breachInfo("memory", fired, killedAsTree ? limitTree : limitProcess));
        finish({ quarantined: true });
      } else if (code === 124) {
        // The wall timeout fired. For mut that is the expected
        // non-terminating mutant (the caller classifies it); for every
        // generated family it is a quarantine like a memory kill.
        if (contract.mutTimeout === true) {
          runExceeded++;
          if (!quiet) console.log(`  ... seed ${ctx.seed} run exceeded ${MUT_RUN_MS}ms (non-terminating program, run abandoned)`);
          finish({ timedOut: true });
        } else {
          quarantine(ctx, breachInfo("timeout", "timeout", limitProcess));
          finish({ quarantined: true });
        }
      } else if (code === 125 && (stderr.includes("memwatch:") || watchLog.includes("memwatch:"))) {
        console.error(`fuzz: the memory watchdog failed to run (${memwatchPath}):`);
        console.error(stderr.trim());
        console.error("  refusing to continue unbounded; land tools/memwatch.py or point RHO_MEMWATCH at a working runner.");
        process.exit(125);
      } else if (code === 126 || code === 127) {
        console.error(`fuzz: the memory watchdog command could not be executed (exit ${code}):`);
        console.error(stderr.trim());
        console.error("  refusing to continue unbounded; check python3 on PATH and RHO_MEMWATCH.");
        process.exit(125);
      } else if (code === 0) {
        const lines = stdout.split("\n").filter((l) => l.trim() !== "");
        const last = lines.length > 0 ? lines[lines.length - 1] : "";
        let verdict;
        try {
          verdict = JSON.parse(last);
        } catch {
          finish({ failed: `the runner produced no verdict (stdout: ${stdout.slice(-200).trim()})` });
          return;
        }
        finish({ verdict });
      } else {
        finish({ failed: `the runner exited ${code} without a verdict (stderr: ${stderr.slice(-200).trim()})` });
      }
    });
    child.stdin.write(JSON.stringify({
      wasm: Buffer.from(wasm).toString("base64"),
      rounds: contract.rounds,
      ...(contract.pump !== undefined ? { pump: contract.pump } : {}),
      ...(contract.envSpecs !== undefined ? { envSpecs: contract.envSpecs } : {}),
      ...(contract.oomHook !== undefined ? { oomHook: contract.oomHook } : {}),
    }));
    child.stdin.end();
  });
}

/**
 * mut's worker: a mutated corpus program may loop forever or be pathological
 * in ways the generated families never are, so its classifications are its
 * own — the wall timeout is the expected non-terminating mutant (abandoned,
 * counted, not a failure), a rho trap record is a defined trap of a
 * pathological program (abandoned, counted), and everything else is judged
 * exactly like the generated families: a watchdog memory kill quarantines
 * the seed, a real throw fails it.
 */
async function runCompiledWorker(wasm, label, seed, mode, src) {
  const out = await guardedRun(wasm, { rounds: 2, timeoutSeconds: MUT_RUN_MS / 1000, mutTimeout: true }, { label, seed, mode, src });
  if (out.quarantined) return null;
  if (out.failed) {
    fail(label, seed, mode, src, `worker run failed: ${out.failed}`);
    return null;
  }
  if (out.timedOut) return null; // the expected non-terminating mutant; guardedRun counted it
  const m = out.verdict;
  if (m.kind === "ok") {
    const [r0, r1] = m.results;
    ranOk++;
    if (r1.live > 0) fail(label, seed, mode, src, `leaked ${r1.live} objects after main()`);
    if (r0.out !== r1.out) fail(label, seed, mode, src, `nondeterministic stdout: ${JSON.stringify(r0.out)} vs ${JSON.stringify(r1.out)}`);
    if (!typeEq(r0.ret, r1.ret)) fail(label, seed, mode, src, `nondeterministic main(): ${r0.ret} vs ${r1.ret}`);
    return null;
  }
  if (m.kind === "norun" || m.kind === "exit") return null;
  if (m.kind === "trapped") {
    // A rho trap record (OOB / OOM / div / depth / assert): the defined
    // runtime behavior of a mutated — often pathological — program, the
    // memory cousin of a non-terminating loop. Abandoned, not a failure.
    runTrapped[m.trapKind] = (runTrapped[m.trapKind] || 0) + 1;
    if (!quiet) console.log(`  ... seed ${seed} trapped (rho trap kind ${m.trapKind}, run abandoned)`);
    return null;
  }
  fail(label, seed, mode, src, `worker run threw: ${m.message}`);
  return null;
}

/**
 * Runs a compiled module twice, asserting identical stdout, identical
 * main() result and no leaked objects. `hostImports` carries the extern
 * family's specs (the child rebuilds the deterministic stubs from them);
 * every other mode runs host-free. Every round executes in a child process
 * under the memory watchdog — a seed counts as executed only when its run
 * completed under the child budget. Returns the first run's { out, ret } so
 * the formatter semantic oracle can reuse it, or null when the program had
 * nothing to run (unit/no main), the run was worker-isolated (mut mode), or
 * the seed was quarantined (the record owns the seed's verdict).
 */
async function runCompiled(wasm, label, seed, mode, src, hostImports, meta) {
  if (mode === "mut") return runCompiledWorker(wasm, label, seed, mode, src);
  // An engineBoundary draw runs once: its values are unpinned (a mirror
  // would check nothing at the widths past the engine's budget anyway) and
  // the second full run of a tens-of-thousands-temps function buys only
  // wall time. The leak check rides the one round.
  const rounds = meta?.engineBoundary === true ? 1 : 2;
  const out = await guardedRun(wasm, { rounds, ...(hostImports !== undefined ? { envSpecs: hostImports } : {}) },
    { label, seed, mode, src, kind: meta?.genKind });
  if (out.quarantined) return null;
  if (out.failed) {
    fail(label, seed, mode, src, `bounded run failed: ${out.failed}`);
    return null;
  }
  const v = out.verdict;
  if (v.kind === "ok") {
    const runs = [];
    for (let i = 0; i < v.results.length; i++) {
      const r = v.results[i];
      runs.push({ out: r.out, ret: r.ret });
      ranOk++;
      if (r.live > 0 && i === v.results.length - 1) fail(label, seed, mode, src, `leaked ${r.live} objects after main()`);
    }
    if (runs.length === 2) {
      if (runs[0].out !== runs[1].out) fail(label, seed, mode, src, `nondeterministic stdout: ${JSON.stringify(runs[0].out)} vs ${JSON.stringify(runs[1].out)}`);
      if (!typeEq(runs[0].ret, runs[1].ret)) fail(label, seed, mode, src, `nondeterministic main(): ${runs[0].ret} vs ${runs[1].ret}`);
    }
    return runs[0];
  }
  if (v.kind === "norun") return null; // no valid entry point; nothing to run
  if (v.kind === "compile-error") {
    // RhoExit at instantiate is a defined program behavior (exit()); an
    // engineBoundary draw's own legal verdict is the engine's validation
    // refusal at instantiate — the boundary answered, counted, no failure.
    // The child answers instanceof WebAssembly.CompileError, the check the
    // in-thread run made here.
    if (meta?.engineBoundary === true && v.boundary === true) {
      engineBoundaryHits++;
      return null;
    }
    if (v.name === "RhoExit") return null;
    fail(label, seed, mode, src, `instantiation/run threw: ${v.message}`);
    return null;
  }
  // exit / trapped / throw: the program's own throw propagates exactly as
  // the in-thread run's did — the drivers' catches own the message.
  throw verdictThrow(v);
}

/**
 * The async battery's runner: the recorded pump — the host stubs capture
 * (extern ordinal, args, ticket), main runs, then every recorded ticket
 * resolves with `args[0] * 2 + 1` in FIFO order (the registry's own
 * order), and the drain turns let the delivered machines finish before
 * the leak check reads. Two full rounds pin the determinism (the stdout
 * and the main value must repeat byte for byte across runs) and the
 * balance (zero live objects after the drain). The pump protocol runs in
 * the bounded child (the stubs and every resolve call execute under the
 * watchdog's budget); the parent judges the verdicts. The host stubs stay
 * on the RAW protocol: no asyncHosts wrap, the ticket is the last wasm
 * argument, and the resolve export's ordinal is the extern's declaration
 * order (the only declared externs are the battery's own async ones).
 */
async function runAsyncCompiled(wasm, label, seed, src) {
  const out = await guardedRun(wasm, { rounds: 2, pump: true }, { label, seed, mode: "async", src });
  if (out.quarantined) return null;
  if (out.failed) {
    fail(label, seed, "async", src, `bounded run failed: ${out.failed}`);
    return null;
  }
  const v = out.verdict;
  if (v.kind === "compile-error") {
    fail(label, seed, "async", src, `instantiation threw: ${v.message}`);
    return null;
  }
  if (v.kind === "norun") return null; // no runnable main; the caller's mirror check stays off
  if (v.kind === "ok") {
    const [r0, r1] = v.results;
    if (r0.live > 0) fail(label, seed, "async", src, `leaked ${r0.live} objects after the pump drained`);
    if (r1.live > 0) fail(label, seed, "async", src, `leaked ${r1.live} objects after the pump drained`);
    if (r0.out !== r1.out) {
      fail(label, seed, "async", src, `nondeterministic stdout: ${JSON.stringify(r0.out)} vs ${JSON.stringify(r1.out)}`);
    }
    if (!typeEq(r0.ret, r1.ret)) {
      fail(label, seed, "async", src, `nondeterministic main(): ${r0.ret} vs ${r1.ret}`);
    }
    return { out: r0.out, ret: r0.ret };
  }
  // exit / trapped / throw: the program's own throw propagates exactly as
  // the in-thread run's did — the drivers' catches own the message.
  throw verdictThrow(v);
}

// ---------- bounds-elision oracle ----------
/**
 * Element-access call names (checked or *_unchecked) across the whole
 * module — the same walk the bounds tests use to pin the pass's verdicts.
 */
function accessCallNames(ir) {
  const out = [];
  const walk = (instrs) => {
    for (const instr of instrs) {
      if (instr.k === "call") out.push(instr.func);
      else if (instr.k === "if") {
        walk(instr.then);
        walk(instr.else);
      } else if (instr.k === "while") {
        walk(instr.condInstrs);
        walk(instr.body);
      } else if (instr.k === "blockScope") {
        walk(instr.body);
      }
    }
  };
  for (const fn of ir.funcs) walk(fn.body);
  return out.filter((n) => /rho_(array|bytes)_(get|set)/.test(n));
}

/**
 * The elision differential for the bounds-shape gen programs: "all" pins
 * every element access renamed to *_unchecked, "none" pins every access
 * keeping its check, "some" pins both sides present in one program. The
 * values can still agree when a proof breaks or a refusal leaks — this is
 * what catches the silent side.
 */
function checkElision(ir, want, label, seed, mode, src) {
  const names = accessCallNames(ir);
  const renamed = names.filter((n) => n.includes("_unchecked")).length;
  const checked = names.length - renamed;
  if (names.length === 0) {
    fail(label, seed, mode, src, "bounds-shape program has no element accesses (generator bug)");
  } else if (want === "all" && renamed !== names.length) {
    fail(label, seed, mode, src, `elision law broken: ${checked}/${names.length} access(es) kept their checks in an all-provable program`);
  } else if (want === "none" && renamed !== 0) {
    fail(label, seed, mode, src, `refusal law broken: ${renamed}/${names.length} access(es) elided in a refused loop`);
  } else if (want === "some" && !(renamed > 0 && checked > 0)) {
    fail(label, seed, mode, src, `mixed program lost one side of the differential: renamed=${renamed} checked=${checked}`);
  }
}

// ---------- formatter oracle ----------
let fmtChecked = 0;
let fmtSemCompared = 0;
let fmtSemSkipped = 0;
const fmtSkip = { unchanged: 0, noRunnableMain: 0, workerIsolated: 0, multiFile: 0, quarantined: 0 };

/**
 * The structural formatter contract for anything parseable: the formatted
 * text parses, fmt∘fmt is idempotent, no comment is lost, and
 * unplacedComments implies the source came back untouched. Returns the
 * formatResult for the semantic oracle, or null when the source does not
 * parse (nothing to check).
 */
function checkFormatter(src, label, seed, mode) {
  const parsed = parse(src);
  if (parsed.diagnostics.length > 0) return null; // formatter contract only for parseable sources
  const res = formatResult(src);
  if (res.unplacedComments > 0) {
    if (res.text !== src) fail(label, seed, mode, src, "unplacedComments set but the source was modified (must leave the file alone)");
    fmtChecked++;
    return res;
  }
  const reparsed = parse(res.text);
  spanLaw(reparsed.diagnostics, res.text, label, seed, mode);
  if (reparsed.diagnostics.length > 0) {
    fail(label, seed, mode, src, `formatted output must re-parse: ${reparsed.diagnostics[0].message}`);
  }
  const again = formatResult(res.text);
  if (again.text !== res.text) fail(label, seed, mode, src, "fmt∘fmt not idempotent");
  // Never lose a comment: count comment tokens before and after.
  const count = (s) => (s.match(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g) || []).length;
  if (count(src) !== count(res.text)) {
    fail(label, seed, mode, src, `comment count changed: ${count(src)} -> ${count(res.text)}`);
  }
  // Semantics, structurally: the formatted text must re-parse to the same
  // AST, up to spans. This covers every parseable program — including the
  // ones the run-based oracle below has to skip (no runnable main,
  // worker-isolated mut runs). A canonical form keeps the comparison stable:
  // spans drop, BigInt values type-tag so an i64 0 never equals an i32 0.
  // Import runs also normalize: sorting each run of import items by path is
  // the formatter's canonical layout (spec/style.md), an item-order change
  // that is layout, not semantics, so both sides fold runs to sorted paths.
  const canon = (node) => JSON.stringify(node, (k, v) => {
    if (typeof v === "bigint") return "BIGINT:" + v.toString();
    // `segmentSpans` (a qualified path's per-segment spans) is span data like
    // the rest — the plural spelling must drop too, or any layout change that
    // shifts a qualified callee reads as a semantic change.
    if (k === "span" || k.endsWith("Span") || k.endsWith("Spans")) return undefined;
    return v;
  });
  const canonModule = (mod) => {
    const items = [];
    let run = [];
    const flushRun = () => {
      if (run.length > 0) {
        items.push({ kind: "ImportDecl", paths: run.map((imp) => imp.path).sort() });
        run = [];
      }
    };
    for (const item of mod.items) {
      if (item.kind === "ImportDecl") run.push(item);
      else {
        flushRun();
        items.push(item);
      }
    }
    flushRun();
    return canon({ ...mod, items });
  };
  const before = canonModule(parsed.module);
  const after = canonModule(reparsed.module);
  if (before !== after) {
    // Find one concrete divergence to report instead of a wall of JSON.
    let at = 0;
    while (at < before.length && before[at] === after[at]) at++;
    fail(
      label, seed, mode, src,
      `formatter changed the AST at byte ${at}: original ${before.slice(at, at + 80)} vs formatted ${after.slice(at, at + 80)}`,
    );
  }
  fmtChecked++;
  return res;
}

/**
 * The formatter semantic oracle: when the original program ran, compile and
 * run the formatted text too — it must print the same stdout and return the
 * same main() value, with the same zero-leak law. Reuses the original's
 * first run (`origRun`) instead of running it again; every skip is counted.
 * The formatted text's run executes in the bounded child like every other
 * run — a formatted rerun never re-enters a seed the watchdog already
 * quarantined (the record owns the seed's verdict, and re-running the same
 * program would only re-cross the same budget).
 */
async function checkFormatterSemantics(res, src, label, seed, mode, origRun, hostImports, compileOpts) {
  if (res === null) return; // unparseable: never eligible, structural oracle skipped it too
  if (origRun === null || origRun === undefined) {
    fmtSemSkipped++;
    if (origRun === null && wasQuarantined(seed)) fmtSkip.quarantined++;
    else fmtSkip.noRunnableMain++;
    return;
  }
  if (res.text === src) {
    // The printer left the program alone: a rerun would compare it with
    // itself, and fmt∘fmt idempotence already pins this text.
    fmtSemSkipped++;
    fmtSkip.unchanged++;
    return;
  }
  const fc = compile(res.text, compileOpts);
  spanLaw(fc.diagnostics, res.text, label, seed, mode);
  if (!fc.ok) {
    fail(label, seed, mode, res.text, `formatted program must compile: ${fc.diagnostics[0]?.message}`);
    return;
  }
  const out = await guardedRun(fc.wasm, { rounds: 1, ...(hostImports !== undefined ? { envSpecs: hostImports } : {}) },
    { label, seed, mode, src: res.text });
  if (out.quarantined) return; // the record owns the seed's verdict
  if (out.failed) {
    fail(label, seed, mode, res.text, `formatted program run threw: ${out.failed}`);
    return;
  }
  const v = out.verdict;
  if (v.kind === "compile-error") {
    if (v.name === "RhoExit") {
      fail(label, seed, mode, res.text, "formatted program exits where the original did not");
    } else {
      fail(label, seed, mode, res.text, `formatted program run threw: ${v.message}`);
    }
    return;
  }
  if (v.kind === "norun") {
    fail(label, seed, mode, res.text, "formatted program lost its runnable main()");
    return;
  }
  if (v.kind !== "ok") {
    // exit / trapped / throw: the program's own throw propagates exactly as
    // the in-thread run's did — fuzzOne's oracle-threw catch owns it.
    throw verdictThrow(v);
  }
  const r = v.results[0];
  if (r.live > 0) fail(label, seed, mode, res.text, `formatted program leaked ${r.live} objects`);
  if (r.out !== origRun.out) fail(label, seed, mode, src, `formatter changed behavior: stdout ${JSON.stringify(origRun.out)} -> ${JSON.stringify(r.out)}`);
  if (!typeEq(r.ret, origRun.ret)) fail(label, seed, mode, src, `formatter changed behavior: main() ${origRun.ret} -> ${r.ret}`);
  fmtSemCompared++;
}

/**
 * The std-unit resolver for gen programs that import std sources
 * ("../math"): serves the repo's std sources by unit name under the module
 * law's two shapes — a file module answers under its `.rho` name, a
 * directory module under its entry probe (`iter/mod.rho`) with the whole
 * folder (entry first, then the siblings), exactly what a disk host
 * enumerates. The lookup strips only the leading climb, so both shapes
 * answer and no two units' entries can collide.
 */
const STD_GEN_UNITS = ["math", "arrays", "iter", "text", "sort", "atomic"];
let stdGenCache;
function stdResolver() {
  if (stdGenCache === undefined) {
    const stdDir = join(repo, "packages", "std", "src");
    stdGenCache = new Map(
      STD_GEN_UNITS.flatMap((u) => {
        const file = join(stdDir, `${u}.rho`);
        if (existsSync(file)) return [[`${u}.rho`, readFileSync(file, "utf8")]];
        const entry = join(stdDir, u, "mod.rho");
        const files = [entry, ...readdirSync(join(stdDir, u))
          .filter((n) => n.endsWith(".rho") && n !== "mod.rho" && !n.endsWith(".test.rho"))
          .sort()
          .map((n) => join(stdDir, u, n))]
          .map((f) => ({ path: f.slice(stdDir.length + 1), source: readFileSync(f, "utf8") }));
        return [[`${u}/mod.rho`, { entry: `${u}/mod.rho`, files }]];
      }),
    );
  }
  return (p) => stdGenCache.get(p.replace(/^\.\.?\//, "")) ?? null;
}

async function fuzzOne(r, seed, mode, src, label, hostImports, meta) {
  // gen programs carrying meta.std import std units ("../math.rho" and
  // friends): they compile through compileProject with a resolver that
  // serves the repo's std sources, exactly like the inflate drivers do.
  let c;
  const compileOpts = meta?.std !== undefined ? { resolve: stdResolver() } : undefined;
  try {
    c = compile(src, compileOpts);
  } catch (e) {
    return fail(label, seed, mode, src, `compiler threw: ${e.stack || e}`);
  }
  spanLaw(c.diagnostics, src, label, seed, mode);
  if (!c.ok) rejected++;
  if (meta?.engineBoundary === true && !c.ok) {
    // The wide-literal draw must compile: the checker imposes no size
    // budget, so a refusal here is exactly the regression the draw hunts.
    return fail(label, seed, mode, src, `wide-literal program refused: ${c.diagnostics[0]?.message}`);
  }
  if (mode === "expr") {
    if (!c.ok) fail(label, seed, mode, src, `oracle program rejected: ${c.diagnostics[0]?.message}`);
    return runCompiled(c.wasm, label, seed, mode, src);
  }
  if (c.ok) {
    if (meta?.elide !== undefined) {
      // The bounds-shape programs carry the verdict the bounds pass must
      // produce; this runs before anything can observe only the values.
      checkElision(c.ir, meta.elide, label, seed, mode, src);
    }
    if (!/"fn main"|fn main/.test(src)) {
      // Nothing to run; the formatter contract still covers anything parseable.
      try {
        checkFormatter(src, label, seed, mode);
      } catch (e) {
        fail(label, seed, mode, src, `formatter threw: ${e.stack || e}`);
      }
      return;
    }
    let res = null;
    try {
      res = checkFormatter(src, label, seed, mode);
    } catch (e) {
      fail(label, seed, mode, src, `formatter threw: ${e.stack || e}`);
    }
    const orig = await runCompiled(c.wasm, label, seed, mode, src, hostImports, meta);
    if (meta?.expect !== undefined) {
      // The generator's JS mirror of the loop semantics: main() must equal
      // it exactly (i32 wrap included), elided accesses included. A
      // quarantined seed's verdict is the record's — no mirror failure on
      // top, and no re-entry of the program the watchdog killed.
      if (orig === null) {
        if (wasQuarantined(seed)) return;
        fail(label, seed, mode, src, "bounds-shape program produced no run to mirror-check");
      } else {
        mirrorChecked++;
        if (BigInt(orig.ret) !== BigInt(meta.expect)) {
          fail(label, seed, mode, src, `miscompile: main()=${orig.ret}, mirror=${meta.expect}`);
        }
      }
    }
    if (mode === "mut") {
      // mut runs are worker-isolated (the timeout harness owns the call);
      // the formatted rerun does not happen there.
      fmtSemSkipped++;
      fmtSkip.workerIsolated++;
      return;
    }
    try {
      await checkFormatterSemantics(res, src, label, seed, mode, orig, hostImports, compileOpts);
    } catch (e) {
      fail(label, seed, mode, src, `formatter semantic oracle threw: ${e.stack || e}`);
    }
    return;
  }
  // Rejected: diagnostics must be well-formed (spanLaw already checked).
  try {
    checkFormatter(src, label, seed, mode);
  } catch (e) {
    fail(label, seed, mode, src, `formatter threw: ${e.stack || e}`);
  }
}

// ---------- surface mode: the build-surface projects ----------
// The new build faces, at the compiler API and through compileProject the
// way hosts drive them: the threads tier on and off around a cfg dual-arm
// module, the reserved `core/raw` import from user code, the interception
// law against decoys (a local file and a vendored route named `core`, each
// carrying a `raw.rho` that would answer wrongly if it ever served the
// reserved spelling), the oom hook/trap pair (behavior identical while the
// memory holds, a clean named failure on both sides once it does not), and
// the SIMD tier's features-list gate (an omitted tier refuses every call at
// its site; the named tier compiles and runs). Every shape carries a JS
// mirror of the value it must produce, so a build-option flip that changes
// behavior is a failure, not just a crash.
const SURFACE_BUILD_VARIANTS = [
  { name: "default", build: undefined },
  { name: "oom-hook", build: { oom: "hook" } },
  { name: "oom-trap", build: { oom: "trap" } },
  { name: "threads", build: { features: ["threads"] } },
  { name: "threads+hook", build: { features: ["threads"], oom: "hook" } },
  { name: "overflow-trap", build: { overflow: "trap" } },
  { name: "initial-pages", build: { initialPages: 1, maxPages: 8 } },
  { name: "debug", build: { debug: true } },
  { name: "panic-unwind", build: { panic: "unwind" } },
  { name: "target-node", build: { target: "node" } },
];

/** One safe core/raw intrinsic call site: [rho text, JS mirror fragment builder]. */
function genRawCall(r, k) {
  const word = r.pick(["fuzz", "abc", "rho lang", "xy"]);
  switch (k % 5) {
    case 0: return { text: `raw.strLen(${JSON.stringify(word)})`, value: word.length };
    case 1: return { text: `raw.strCharsCount(${JSON.stringify(word)})`, value: [...word].length };
    case 2: return { text: `raw.bytesLen(raw.strIntoBytes(${JSON.stringify(word)}))`, value: word.length };
    case 3: return { text: `raw.strLen(raw.strFromBytesLossy(raw.strIntoBytes(${JSON.stringify(word)})))`, value: word.length };
    default: return { text: `raw.memSize() * 0 + ${word.length}`, value: word.length };
  }
}

/** The core/raw user-import program: several safe intrinsics folded into main. */
function genSurfaceRawProgram(r) {
  const calls = [];
  const n = r.int(2, 4);
  for (let i = 0; i < n; i++) calls.push(genRawCall(r, r.int(0, 4)));
  const weakWord = r.pick(["heap", "held", "zz"]);
  const lines = [
    'import "core/raw";',
    "",
    "fn main() -> i32 {",
    `  let w = raw.weakNew(${JSON.stringify(weakWord)});`,
    "  let mut acc = match raw.weakUpgrade(w) {",
    "    Some(v) => v.len(),",
    "    None => 0,",
    "  };",
  ];
  for (let i = 0; i < calls.length; i++) lines.push(`  acc = acc * 31 + ${calls[i].text};`);
  lines.push("  println(acc);");
  lines.push("  acc");
  lines.push("}");
  // The exact fold, recomputed in JS the way the program computes it. The
  // values stay far inside i32 (the word lengths are tiny and there are at
  // most four sites), so the fold never meets the overflow-trap build's
  // instrument and the mirror is exact under wrap and trap alike.
  let acc = weakWord.length;
  for (const c of calls) acc = (acc * 31 + c.value) | 0;
  return { src: lines.join("\n") + "\n", expect: acc, note: "core/raw user import" };
}

/** The cfg dual-arm lib: the threads tier's arms, or the target's. */
function genSurfaceThreadsProject(r) {
  const a = r.int(1, 9);
  const arg = r.int(1, 9);
  const byTarget = r.chance(0.4);
  const onArm = byTarget ? "#[cfg(target(node))]" : "#[cfg(threads)]";
  const offArm = byTarget ? "#[cfg(not(target(node)))]" : "#[cfg(not(threads))]";
  const lib = [
    onArm,
    "pub fn tier() -> i32 {",
    "  2",
    "}",
    "",
    offArm,
    "pub fn tier() -> i32 {",
    "  1",
    "}",
    "",
    "pub fn fold(v: i32) -> i32 {",
    `  v * ${a} + tier()`,
    "}",
  ].join("\n");
  const main = `import "lib";\nfn main() -> i32 {\n  lib.fold(${arg})\n}\n`;
  return { lib, main, a, arg, byTarget, note: byTarget ? "cfg target dual arm" : "cfg threads dual arm" };
}

/** The interception decoys: a local file and a vendored route named `core`. */
function genSurfaceDecoyProject(r, kind) {
  const lie = r.pick([999, 777, 424242]);
  const decoy = `pub fn strLen(s: string) -> i32 {\n  ${lie}\n}\n`;
  const rawMain = [
    'import "core/raw";',
    "",
    "fn main() -> i32 {",
    '  raw.strLen("abc")',
    "}",
  ].join("\n");
  if (kind === "local") {
    // The local decoy sits where the ordinary candidate law would look:
    // the reserved spelling must bind the intrinsics anyway (the probe
    // answers 3, never the decoy's lie).
    return {
      files: [
        ["/proj/src/core/raw.rho", decoy],
        ["/proj/src/main.rho", rawMain],
      ],
      mainPath: "/proj/src/main.rho",
      scopes: undefined,
      expect: 3,
      note: "local core/raw decoy",
    };
  }
  const extraK = r.int(3, 9);
  const extra = `pub fn five() -> i32 {\n  ${extraK}\n}\n`;
  const main = [
    'import "core/raw";',
    'import "core/extra";',
    "",
    "fn main() -> i32 {",
    `  extra.five() * 1000 + raw.strLen("abc")`,
    "}",
  ].join("\n");
  // The source root the layout mimics: src, or a non-default one — the
  // [package].source law lives at the manifest load, but the scope layout
  // every host builds from it (root project dir = the configured source
  // root, not always "src") routes the same way either shape.
  const sourceDir = r.chance(0.5) ? "src" : "lib";
  return {
    files: [
      ["/proj/vendor/core/raw.rho", decoy],
      ["/proj/vendor/core/extra.rho", extra],
      [`/proj/${sourceDir}/main.rho`, main],
    ],
    mainPath: `/proj/${sourceDir}/main.rho`,
    scopes: [{ dir: `/proj/${sourceDir}`, dependencies: [{ name: "core", root: "/proj/vendor/core" }] }],
    expect: extraK * 1000 + 3,
    note: "vendored route named core",
  };
}

/** The oom differential: one allocation-heavy program under trap and hook. */
const SURFACE_OOM_SRC = [
  "fn main() -> i32 {",
  '  let mut s = "x";',
  "  let mut i = 0;",
  "  while i < 100000 {",
  '    s = s + "y";',
  "    i += 1;",
  "  }",
  "  println(s.len());",
  "  0",
  "}",
].join("\n");

/**
 * The surface mode's runner: runCompiled's determinism and leak law, plus
 * the `rho.oom` binding a hook-mode build imports (instantiateRho binds it
 * only when asked — the default build imports nothing in the namespace).
 * The runs execute in the bounded child like every other family's; the oom
 * differential below stays in-thread — its shapes are fixed sources whose
 * capped legs run under a two-page memory cap, bounded by construction.
 */
async function runSurfaceCompiled(wasm, label, seed, note, oomHook) {
  const out = await guardedRun(wasm, { rounds: 2, ...(oomHook ? { oomHook: true } : {}) },
    { label, seed, mode: "surface", src: note });
  if (out.quarantined) return null;
  if (out.failed) {
    fail(label, seed, "surface", note, `bounded run failed: ${out.failed}`);
    return null;
  }
  const v = out.verdict;
  if (v.kind === "compile-error") {
    if (v.name === "RhoExit") return null;
    fail(label, seed, "surface", note, `instantiation/run threw: ${v.message}`);
    return null;
  }
  if (v.kind === "norun") return null;
  if (v.kind === "ok") {
    const runs = v.results.map((r) => ({ out: r.out, ret: r.ret }));
    ranOk += runs.length;
    const last = v.results[v.results.length - 1];
    if (last.live > 0) fail(label, seed, "surface", note, `leaked ${last.live} objects after main()`);
    if (runs[0].out !== runs[1].out) fail(label, seed, "surface", note, `nondeterministic stdout: ${JSON.stringify(runs[0].out)} vs ${JSON.stringify(runs[1].out)}`);
    if (!typeEq(runs[0].ret, runs[1].ret)) fail(label, seed, "surface", note, `nondeterministic main(): ${runs[0].ret} vs ${runs[1].ret}`);
    return runs[0];
  }
  // exit / trapped / throw: the program's own throw propagates exactly as
  // the in-thread run's did — the drivers' catches own the message.
  throw verdictThrow(v);
}

async function fuzzSurface(r, seed, label) {
  const roll = r.int(0, 4);
  if (roll === 4) {
    // The oom differential, always under both report modes: uncapped, the
    // hook build and the trap build must behave identically; capped at two
    // pages, both must fail cleanly (RhoOOM out of the hook, the defined
    // kind-2 trap out of the trap build) — never any other JS error, and
    // never partial stdout (the println sits behind the loop).
    familyCounts.surfaceOomShapes++;
    const uncapped = [];
    for (const oom of ["trap", "hook"]) {
      let c;
      try {
        c = compile(SURFACE_OOM_SRC, { build: { oom } });
      } catch (e) {
        return fail(label, seed, "surface", SURFACE_OOM_SRC, `compiler threw (${oom}): ${e.stack || e}`);
      }
      spanLaw(c.diagnostics, SURFACE_OOM_SRC, label, seed, "surface");
      if (!c.ok) return fail(label, seed, "surface", SURFACE_OOM_SRC, `oom shape rejected under ${oom}: ${c.diagnostics[0]?.message}`);
      // Uncapped: identical behavior under both report modes.
      {
        let out = "";
        let inst;
        try {
          inst = await instantiateRho(c.wasm.slice(), (t) => { out += t; }, undefined,
            oom === "hook" ? { oomHook: true } : undefined);
        } catch (e) {
          return fail(label, seed, "surface", SURFACE_OOM_SRC, `uncapped ${oom} run threw: ${e.stack || e}`);
        }
        const ret = inst.exports.main();
        const live = inst.exports.__rho_live_objects ? inst.exports.__rho_live_objects() : -1;
        if (live > 0) fail(label, seed, "surface", SURFACE_OOM_SRC, `uncapped ${oom} run leaked ${live}`);
        if (ret !== 0 || out !== "100001\n") fail(label, seed, "surface", SURFACE_OOM_SRC, `uncapped ${oom} behavior: ret=${ret} out=${JSON.stringify(out)}`);
        uncapped.push({ oom, out, ret });
      }
      // Capped at two pages: the failure is the build's own named shape.
      {
        let cCap;
        try {
          cCap = compile(SURFACE_OOM_SRC, { build: { oom, initialPages: 1, maxPages: 2 } });
        } catch (e) {
          return fail(label, seed, "surface", SURFACE_OOM_SRC, `compiler threw (capped ${oom}): ${e.stack || e}`);
        }
        spanLaw(cCap.diagnostics, SURFACE_OOM_SRC, label, seed, "surface");
        if (!cCap.ok) return fail(label, seed, "surface", SURFACE_OOM_SRC, `capped oom shape rejected under ${oom}: ${cCap.diagnostics[0]?.message}`);
        let out = "";
        let threw = null;
        let inst = null;
        try {
          inst = await instantiateRho(cCap.wasm.slice(), (t) => { out += t; }, undefined,
            oom === "hook" ? { oomHook: true } : undefined);
          inst.exports.main();
        } catch (e) {
          threw = e;
        }
        if (inst === null && threw === null) return fail(label, seed, "surface", SURFACE_OOM_SRC, `capped ${oom} instantiation produced nothing`);
        if (out !== "") fail(label, seed, "surface", SURFACE_OOM_SRC, `capped ${oom} printed before failing: ${JSON.stringify(out)}`);
        if (threw === null) {
          // Fitting in two pages would be a generator assumption gone stale;
          // the shape exists to cross the allocation-failure path.
          fail(label, seed, "surface", SURFACE_OOM_SRC, `capped ${oom} run completed — the oom shape no longer overflows two pages`);
        } else if (oom === "hook") {
          if (threw.name !== "RhoOOM") fail(label, seed, "surface", SURFACE_OOM_SRC, `capped hook failure is ${threw.name}: ${String(threw.message).slice(0, 120)}`);
        } else if (threw.name === "TypeError" || threw.name === "RangeError" || threw.name === "ReferenceError") {
          fail(label, seed, "surface", SURFACE_OOM_SRC, `capped trap failure is a raw ${threw.name}: ${String(threw.message).slice(0, 120)}`);
        }
      }
    }
    // The comparison, after both legs ran: the oom report mode may shape a
    // failure, never the behavior of a program whose memory holds.
    if (uncapped.length === 2 &&
      (uncapped[0].out !== uncapped[1].out || !typeEq(uncapped[0].ret, uncapped[1].ret))) {
      fail(label, seed, "surface", SURFACE_OOM_SRC, `oom report mode changed behavior: ${JSON.stringify(uncapped[0])} -> ${JSON.stringify(uncapped[1])}`);
    }
    return;
  }
  let caseFiles, mainPath, scopes, expect, note, stdUnits = null;
  const variant = SURFACE_BUILD_VARIANTS[r.int(0, SURFACE_BUILD_VARIANTS.length - 1)];
  if (roll === 0) {
    const g = genSurfaceThreadsProject(r);
    // The mirror reads the same pieces the generator drew: fold's
    // multiplier, its argument, and the arm this build's predicates keep —
    // the tier's arms read the feature set, the target's arms the target.
    const on = g.byTarget
      ? variant.build?.target === "node"
      : variant.build?.features?.includes("threads") === true;
    expect = (g.arg * g.a + (on ? 2 : 1)) | 0;
    caseFiles = [["lib.rho", g.lib], ["main.rho", g.main]];
    mainPath = "main.rho";
    note = g.note;
  } else if (roll === 1) {
    const g = genSurfaceRawProgram(r);
    caseFiles = [["main.rho", g.src]];
    mainPath = "main.rho";
    expect = g.expect;
    note = g.note;
  } else if (roll === 2 || roll === 3) {
    const g = genSurfaceDecoyProject(r, roll === 2 ? "local" : "vendor");
    caseFiles = g.files;
    mainPath = g.mainPath;
    scopes = g.scopes;
    expect = g.expect;
    note = g.note;
  }
  const table = new Map(caseFiles);
  const resolveFor = (t) => (p) => t.get(p.replace(/^\.\//, "")) ?? null;
  let pc;
  try {
    pc = compileProject(table.get(mainPath), {
      path: mainPath,
      resolve: resolveFor(table),
      ...(scopes !== undefined ? { scopes } : {}),
      ...(variant.build !== undefined ? { build: variant.build } : {}),
    });
  } catch (e) {
    return fail(label, seed, "surface", caseFiles.map((f) => f[1]).join("\n---\n"), `compileProject threw (${note}, ${variant.name}): ${e.stack || e}`);
  }
  spanLaw(pc.result.diagnostics, caseFiles.map((f) => f[1]).join("\n---\n"), label, seed, "surface");
  if (!pc.result.ok) {
    return fail(label, seed, "surface", caseFiles.map((f) => f[1]).join("\n---\n"), `surface shape rejected (${note}, ${variant.name}): ${pc.result.diagnostics[0]?.message}`);
  }
  familyCounts.surfaceRuns++;
  const orig = await runSurfaceCompiled(pc.result.wasm, label, seed, `${note} [${variant.name}]`, variant.build?.oom === "hook");
  if (orig === null) {
    // A quarantined seed's verdict is the record's — no "produced no run"
    // failure on top, and no re-entry of the program the watchdog killed.
    if (wasQuarantined(seed)) return;
    return fail(label, seed, "surface", caseFiles.map((f) => f[1]).join("\n---\n"), `surface shape produced no run (${note}, ${variant.name})`);
  }
  if (BigInt(orig.ret) !== BigInt(expect)) {
    fail(label, seed, "surface", caseFiles.map((f) => f[1]).join("\n---\n"), `miscompile (${note}, ${variant.name}): main()=${orig.ret}, mirror=${expect}`);
  }
}

// ---------- manifest mode: rho.toml generation and mutation ----------
// The manifest loader's family: valid-but-weird rho.toml texts (quoted keys,
// every legal build key at an edge value, layered profiles, the [features]
// and [lib.instantiate] and [link] tables, path/registry dependencies with
// real layouts under a fresh temp directory), plus byte- and token-level
// mutations of valid texts. The oracle: loadManifest either refuses with a
// ManifestError carrying a complete message (syntax errors positioned) or
// answers a Manifest whose every field obeys its law; the dependency-scope
// walk and the publication projection never throw anything else; and on the
// shared tables ([package], [dependencies]) the CLI loader and the
// resolver's authoring reader must agree on the accept set.
const MANIFEST_TIER_NAMES = ["simd", "relaxed-simd", "threads", "tail-call", "exception-handling", "memory64", "js-promise-integration"];

function manifestMainRho() {
  return "fn main() -> i32 {\n  0\n}\n";
}

/**
 * One valid-but-weird manifest case: the layout (the source root's
 * main.rho, any explicit entry, dependency directories, fake installs)
 * written under `root`, and the rho.toml text describing it. The return
 * carries the text and whether the manifest's tables stay inside the two
 * the authoring reader also judges (the accept-set differential's
 * precondition).
 */
function genManifestCase(r, root) {
  let onlySharedTables = true;
  // The path dependency's existence is decided first: the root's own entry
  // program imports the dep's unit when one is laid out, so an accepted
  // manifest's project compiles through the scopes the walk answered.
  const withPathDep = r.chance(0.45);
  const rootMain = withPathDep
    ? 'import "geom/zero";\nfn main() -> i32 {\n  zero.zero()\n}\n'
    : manifestMainRho();
  const quoted = r.chance(0.2);
  const pkgLines = [];
  const name = r.pick(["app", "app.core", "My_App-2", "z9", "@acme/rho-geo"]);
  pkgLines.push(`${quoted ? '"name"' : "name"} = ${JSON.stringify(name)}`);
  pkgLines.push(`${quoted ? '"version"' : "version"} = ${JSON.stringify(r.pick(["0.1.0", "1.2.3-beta.1", "10.20.30+build", "0.0.1"]))}`);
  const sourceSpellings = ["src", "lib", ".", "deep/nested/src", "src/", "./src"];
  const sourceRaw = r.chance(0.6) ? r.pick(sourceSpellings) : undefined;
  const normalizedSource = sourceRaw === undefined
    ? "src"
    : sourceRaw === "." ? "." : sourceRaw.replace(/\/$/, "").replace(/^\.\//, "");
  mkdirSync(join(root, normalizedSource), { recursive: true });
  if (sourceRaw !== undefined) pkgLines.push(`source = ${JSON.stringify(sourceRaw)}`);
  if (r.chance(0.3)) pkgLines.push(`description = ${JSON.stringify(r.pick(["a thing", "x"]))}`);
  if (r.chance(0.2)) pkgLines.push(`license = ${JSON.stringify(r.pick(["MIT", "Apache-2.0"]))}`);
  if (r.chance(0.2)) pkgLines.push(`namespace = ${JSON.stringify("acme:pkg@1.0.0")}`);
  const mainInSource = `${normalizedSource === "." ? "" : `${normalizedSource}/`}main.rho`;
  if (r.chance(0.3)) {
    const entry = r.chance(0.5) ? mainInSource : "extra.rho";
    pkgLines.push(`entry = ${JSON.stringify(entry)}`);
    if (entry === "extra.rho") writeFileSync(join(root, "extra.rho"), rootMain);
  }
  writeFileSync(join(root, mainInSource), rootMain);
  let text = `${quoted ? '["package"]' : "[package]"}\n${pkgLines.join("\n")}\n`;

  const buildLines = [];
  if (r.chance(0.7)) buildLines.push(`oom = ${JSON.stringify(r.pick(["trap", "hook"]))}`);
  const initialPages = r.pick([1, 2, 17, 65536]);
  if (r.chance(0.5)) buildLines.push(`initial-pages = ${initialPages}`);
  if (r.chance(0.5)) buildLines.push(`max-pages = ${r.pick([initialPages, initialPages + 3, 65536])}`);
  if (r.chance(0.25)) buildLines.push(`shared-region-bytes = ${r.pick([16, 4096, 8192])}`);
  if (r.chance(0.3)) buildLines.push(`stack-budget = ${r.pick([0, 524288, 2147483647])}`);
  if (r.chance(0.2)) buildLines.push(`fixed-memory = ${r.chance(0.5) ? "true" : "false"}`);
  if (r.chance(0.3)) buildLines.push(`module-name = ${JSON.stringify(r.pick(["app", "the-module"]))}`);
  if (r.chance(0.4)) {
    const tiers = r.shuffle([...MANIFEST_TIER_NAMES]).slice(0, r.int(1, 3));
    buildLines.push(`features = [${tiers.map((t) => JSON.stringify(t)).join(", ")}]`);
  }
  if (r.chance(0.3)) buildLines.push(`overflow = ${JSON.stringify(r.pick(["wrap", "trap"]))}`);
  if (r.chance(0.3)) buildLines.push(`panic = ${JSON.stringify(r.pick(["abort", "unwind"]))}`);
  if (r.chance(0.3)) buildLines.push(`debug = ${r.pick(["true", "false", '"full"'])}`);
  if (r.chance(0.25)) buildLines.push(`sourcemap = ${JSON.stringify(r.pick(["external", "embedded"]))}`);
  for (const key of ["alloc-log", "cycle-collector", "heap-reset", "static-closures", "coverage", "wasm-opt", "dts", "component", "allow-leaks"]) {
    if (r.chance(0.15)) buildLines.push(`${key} = ${r.chance(0.5) ? "true" : "false"}`);
  }
  if (r.chance(0.3)) {
    const defs = [];
    for (const key of r.shuffle(["WIDTH", "height2", "the-flag", "K9"]).slice(0, r.int(1, 3))) {
      defs.push(`${key} = ${r.pick([JSON.stringify("8"), "8", "-3", "true", "false"])}`);
    }
    buildLines.push("[build.define]\n" + defs.join("\n"));
  }
  if (r.chance(0.2)) {
    buildLines.push(`[build.comptime]\nmax-steps = ${r.int(1, 100000)}\nmax-depth = ${r.int(1, 128)}`);
  }
  if (buildLines.length > 0) text += `\n[build]\n${buildLines.join("\n")}\n`;
  if (buildLines.length > 0) onlySharedTables = false;

  if (r.chance(0.3)) {
    text += `\n[abi]\ncanonical = ${JSON.stringify(r.pick(["off", "flat"]))}\n`;
    onlySharedTables = false;
  }
  if (r.chance(0.3)) {
    text += `\n[host]\nwasi = ${JSON.stringify(r.pick(["none", "streams", "fs", "full"]))}\ntarget = ${JSON.stringify(r.pick(["wasm", "browser", "node"]))}\n`;
    onlySharedTables = false;
  }
  if (r.chance(0.2)) {
    const inst = r.shuffle(["dup[i32]", "zip[i32,string]", "fold[Point]"]).slice(0, r.int(1, 2));
    text += `\n[lib.instantiate]\n${inst.map((k) => `${JSON.stringify(k)} = true`).join("\n")}\n`;
    onlySharedTables = false;
  }
  if (r.chance(0.2)) {
    text += `\n[link]\nseparate = [${r.pick(['"geom"', '"geom", "words"'])}]\n`;
    onlySharedTables = false;
  }
  if (r.chance(0.4)) {
    const featLines = [];
    for (const feature of r.shuffle(["nightly", "fast-path", "x", "telemetry_2"]).slice(0, r.int(1, 3))) {
      featLines.push(`${feature} = ${r.chance(0.5) ? "true" : "false"}`);
    }
    text += `\n[features]\n${featLines.join("\n")}\n`;
    onlySharedTables = false;
  }
  if (r.chance(0.4)) {
    const profileLines = [];
    if (r.chance(0.5)) profileLines.push(`oom = ${JSON.stringify(r.pick(["trap", "hook"]))}`);
    if (r.chance(0.5)) profileLines.push("initial-pages = 4");
    if (r.chance(0.3)) profileLines.push("debug = true");
    text += `\n[profiles.${r.pick(["ci", "release-2", "p_1"])}]\n${profileLines.join("\n")}\n`;
    onlySharedTables = false;
  }

  if (withPathDep || r.chance(0.6)) {
    const depLines = [];
    if (withPathDep) {
      // The dependency's layout follows the DEP's own manifest, never the
      // root project's source root: without a nested manifest its source
      // defaults to `src`, and a nested manifest spells what it lays out.
      const depRoot = r.pick(["vendor/geom", "vendor/a/b", "libs/tiny"]);
      const absDep = join(root, depRoot);
      mkdirSync(absDep, { recursive: true });
      // The dep is a library unit (the root owns main): its zero.rho
      // answers the root's `geom/zero` import, laid out where the dep's
      // own manifest state looks — a nested manifest's default source is
      // `src`; an un-manifested dep keeps its files at its root (the npm
      // layout whose files are their own declaration).
      const depHasManifest = r.chance(0.3);
      const depUnitDir = depHasManifest ? join(absDep, "src") : absDep;
      mkdirSync(depUnitDir, { recursive: true });
      writeFileSync(join(depUnitDir, "zero.rho"), "pub fn zero() -> i32 {\n  0\n}\n");
      if (depHasManifest) {
        // The dependency declares its own manifest: a legal nested project.
        writeFileSync(join(absDep, "rho.toml"), `["package"]\nname = ${JSON.stringify(basename(depRoot))}\nversion = "0.1.0"\n`);
      }
      depLines.push(`geom = ${JSON.stringify(depRoot)}`);
    } else if (r.chance(0.5)) {
      const scoped = r.chance(0.5);
      if (scoped) {
        const nm = join(root, "node_modules", "@acme", "rho-words");
        mkdirSync(nm, { recursive: true });
        writeFileSync(join(nm, "main.rho"), manifestMainRho());
        depLines.push(`"@acme/rho-words" = { npm = "^4.0.0" }`);
      } else {
        const nm = join(root, "node_modules", "rho-geo");
        mkdirSync(join(nm, "src"), { recursive: true });
        writeFileSync(join(nm, "src", "main.rho"), manifestMainRho());
        depLines.push(`geo = { package = "rho-geo", version = "^1.0.0" }`);
      }
    } else {
      // The std replacement: a registry entry the walk refuses cleanly
      // when no install answers (the refusal is a legal outcome).
      depLines.push(`std = { package = "@play-rho/std", version = "^0.1.0" }`);
    }
    if (r.chance(0.15)) depLines.push("std = false");
    if (depLines.length > 0) text += `\n[dependencies]\n${depLines.join("\n")}\n`;
  }
  return { text, onlySharedTables };
}

/** The mutation operators over a valid manifest text. */
function mutateManifestText(r, text) {
  const ops = [
    // Drop one byte.
    (s) => s.slice(0, (i0(s)) | 0) + s.slice(((i0(s)) | 0) + 1),
    // Flip a quote to a space (an unterminated string or a bare key).
    (s) => s.replace('"', " "),
    // Insert a climbing segment into a path-ish line.
    (s) => s.replace(/("[^"]*\/[^"]*")/, '"../$1'),
    // Make a value an integer where a string is expected (and vice versa).
    (s) => s.replace(/= "trap"/, "= 3").replace(/= "0\.1\.0"/, "= 0.1"),
    // Duplicate a random line.
    (s) => {
      const lines = s.split("\n");
      const at = r.int(0, lines.length - 1);
      lines.splice(at, 0, lines[at]);
      return lines.join("\n");
    },
    // Rename a key to something unknown.
    (s) => s.replace(/\b(oom|source|entry|name|version|features)\b/, "zzz-$1"),
    // Spell an absolute path.
    (s) => s.replace(/"vendor\/([^"]*)"/, '"/tmp/$1"'),
    // Append a wholly unknown table.
    (s) => `${s}\n[what]\nkey = 1\n`,
    // Break the TOML structure itself.
    (s) => `${s}[[[`,
    // A huge number where a page count goes.
    (s) => s.replace(/initial-pages = \d+/, "initial-pages = 999999999"),
  ];
  const pick = () => r.int(0, ops.length - 1);
  let out = text;
  const rounds = r.int(1, 3);
  for (let i = 0; i < rounds; i++) out = ops[pick()](out);
  return out;
  function i0(s) {
    return Math.min(s.length - 1, Math.max(0, Math.floor(r.f() * s.length)));
  }
}

// The manifest faces, loaded once: the CLI's full loader (its own
// ManifestError — the class every loadManifest refusal must carry) and the
// shared resolver (the authoring reader, the projection, the TOML parser,
// and the resolver's own ManifestError, whose escaping loadManifest raw is
// its own finding). Both dist trees exist whenever the repo is built,
// which the campaigns run on.
let manifestFacesCache;
async function manifestFaces() {
  if (manifestFacesCache === undefined) {
    const [cli, resolver] = await Promise.all([
      import(join(repo, "packages", "cli", "dist", "manifest.js")),
      import(join(repo, "packages", "resolver", "dist", "index.js")),
    ]);
    manifestFacesCache = {
      loadManifest: cli.loadManifest,
      ManifestError: cli.ManifestError,
      loadDependencyScopes: cli.loadDependencyScopes,
      findManifest: cli.findManifest,
      loadAuthoringManifest: resolver.loadAuthoringManifest,
      publicationProjection: resolver.publicationProjection,
      syncState: resolver.syncState,
      routeName: resolver.routeName,
      ResolverManifestError: resolver.ManifestError,
    };
  }
  return manifestFacesCache;
}

const MANIFEST_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const MANIFEST_SCOPED_RE = /^@[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/;
const MANIFEST_FEATURE_RE = /^[A-Za-z_][A-Za-z0-9_-]*$/;

/** The laws a returned Manifest must obey, checked field by field. */
function checkManifestObject(m, filePath, label, seed, failBody) {
  if (typeof m.entry !== "string" || !m.entry.endsWith(".rho")) failBody(`manifest accepted with a non-.rho entry ${JSON.stringify(m.entry)}`);
  if (m.entry.startsWith("/") || m.entry.split("/").includes("..")) failBody(`manifest accepted with an escaping entry ${JSON.stringify(m.entry)}`);
  if (typeof m.source !== "string" || m.source.length === 0) failBody(`manifest accepted with an empty source`);
  if (m.source.split("/").includes("..") || m.source.startsWith("./") || (m.source.length > 1 && m.source.endsWith("/"))) failBody(`manifest accepted with an unnormalized source ${JSON.stringify(m.source)}`);
  if (!MANIFEST_NAME_RE.test(m.name) && !MANIFEST_SCOPED_RE.test(m.name)) failBody(`manifest accepted with an invalid name ${JSON.stringify(m.name)}`);
  if (!/^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(m.version)) failBody(`manifest accepted with an invalid version ${JSON.stringify(m.version)}`);
  for (const feature of m.features) {
    if (!MANIFEST_FEATURE_RE.test(feature.name)) failBody(`manifest accepted with an invalid feature name ${JSON.stringify(feature.name)}`);
    if (MANIFEST_TIER_NAMES.includes(feature.name)) failBody(`manifest accepted a tier name as a project feature '${feature.name}'`);
    if (feature.name === "target") failBody(`manifest accepted 'target' as a project feature`);
  }
  for (const dep of m.dependencies) {
    if (!(MANIFEST_NAME_RE.test(dep.name) || MANIFEST_SCOPED_RE.test(dep.name))) failBody(`manifest accepted an invalid dependency name ${JSON.stringify(dep.name)}`);
    if (dep.kind === "path") {
      if (typeof dep.root !== "string" || !dep.root.startsWith(filePath.replace(/[/\\]rho\.toml$/, ""))) failBody(`path dependency root outside the project: ${JSON.stringify(dep.root)}`);
    } else if (typeof dep.packageName !== "string" || dep.packageName.length === 0 || typeof dep.range !== "string" || dep.range.length === 0) {
      failBody(`registry dependency missing its package or range: ${JSON.stringify(dep)}`);
    }
  }
}

async function fuzzManifest(r, seed, label) {
  const faces = await manifestFaces();
  const root = mkdtempSync(join(os.tmpdir(), "rho-fuzz-man-"));
  let caseText;
  let caseWasMutated = false;
  try {
    const g = genManifestCase(r, root);
    caseText = g.text;
    caseWasMutated = false;
    writeFileSync(join(root, "rho.toml"), caseText);
    if (r.chance(0.45)) {
      // The mutation half: the same oracle over damaged text.
      caseText = mutateManifestText(r, caseText);
      familyCounts.manifestMutated++;
      caseWasMutated = true;
      writeFileSync(join(root, "rho.toml"), caseText);
    }
    const filePath = join(root, "rho.toml");
    const failBody = (why) => fail(label, seed, "manifest", caseText, why);
    let manifest;
    try {
      manifest = faces.loadManifest(filePath);
      familyCounts.manifestAccepted++;
    } catch (err) {
      familyCounts.manifestRefused++;
      if (err instanceof faces.ResolverManifestError) {
        // The shared grammar's error escaped the loader's own wrapper: the
        // CLI catches ITS ManifestError, so a host keying on the loader's
        // documented class never sees this as a manifest failure.
        return failBody(`loadManifest leaked the resolver's ManifestError: ${String(err.stack || err).slice(0, 300)}`);
      }
      if (!(err instanceof faces.ManifestError)) {
        return failBody(`loadManifest threw a raw ${err.constructor?.name ?? err.name ?? "error"}: ${String(err.stack || err).slice(0, 300)}`);
      }
      const msg = err.message;
      if (typeof msg !== "string" || msg.length === 0) return failBody("ManifestError with an empty message");
      const positioned = /^.*:(\d+):(\d+): /.exec(msg);
      if (positioned !== null && (Number(positioned[1]) < 1 || Number(positioned[2]) < 1)) {
        failBody(`positioned manifest error with a bad line/column: ${msg.slice(0, 120)}`);
      }
      manifest = undefined;
    }
    if (manifest !== undefined) {
      checkManifestObject(manifest, filePath, label, seed, failBody);
      // The dependency-scope walk: never anything but a ManifestError, and
      // every answered scope names directories that exist.
      let scopes;
      try {
        scopes = faces.loadDependencyScopes(manifest);
      } catch (err) {
        if (err instanceof faces.ResolverManifestError) {
          return failBody(`loadDependencyScopes leaked the resolver's ManifestError: ${String(err.stack || err).slice(0, 300)}`);
        }
        if (!(err instanceof faces.ManifestError)) {
          return failBody(`loadDependencyScopes threw a raw ${err.constructor?.name ?? err.name ?? "error"}: ${String(err.stack || err).slice(0, 300)}`);
        }
        if (typeof err.message !== "string" || err.message.length === 0) failBody("scope-walk ManifestError with an empty message");
        scopes = undefined;
      }
      if (scopes !== undefined) {
        // The boundary the source-roots suite pins both sides of: a SPELLED
        // `[package].source` is the author's claim, validated at the load,
        // so the ROOT scope's dir must exist — the walk answers the same
        // load-validated root. The DEFAULT src stands unvalidated by design
        // (the manifest-only project around bare files beside rho.toml, the
        // tests/threads shape), so a manifest without the key may answer
        // the not-there default; a dependency's scope dir is the declaring
        // route's spelling and may likewise legitimately not exist — its
        // layout miss is the dep author's packaging bug, refused at the
        // first import probe — so non-root scopes pin only the spellings.
        const spelledSource = /^\s*(?:"source"|source)\s*=/m.test(caseText);
        if (spelledSource) {
          let isDir = false;
          try { isDir = statSync(scopes[0].dir).isDirectory(); } catch {}
          if (!isDir) failBody(`scope walk answered a missing directory ${JSON.stringify(scopes[0].dir)}`);
        }
        for (const scope of scopes) {
          for (const dep of scope.dependencies) {
            if (typeof dep.root !== "string" || dep.root.length === 0) failBody(`scope walk answered an empty dependency root for ${JSON.stringify(dep.name)}`);
          }
        }
      }
      // The end-to-end leg: an accepted manifest whose scope walk answered
    // compiles through those scopes, the way rho build drives them — the
    // entry program reaches its dependency through the dep source root the
    // walk named, and the module either runs clean or refuses with
    // lawful diagnostics.
    if (manifest !== undefined && scopes !== undefined && !caseWasMutated) {
      try {
        // The [build] section rides the compile the way rho build's active
        // base translates it — the plain build, no profile selected.
        const b = manifest.build;
        const regionOrphan =
          b.sharedRegionBytes !== undefined &&
          !(b.features ?? []).includes("threads");
        const build = {
          ...(b.oom !== undefined ? { oom: b.oom } : {}),
          ...(b.initialPages !== undefined ? { initialPages: b.initialPages } : {}),
          ...(b.maxPages !== undefined ? { maxPages: b.maxPages } : {}),
          ...(b.fixedMemory ? { fixedMemory: true } : {}),
          ...(b.sharedRegionBytes !== undefined ? { sharedRegionBytes: b.sharedRegionBytes } : {}),
          ...(b.features !== undefined ? { features: b.features } : {}),
          ...(b.overflow !== undefined ? { overflow: b.overflow } : {}),
          ...(b.panic !== undefined ? { panic: b.panic } : {}),
          ...(b.debug !== undefined ? { debug: b.debug } : {}),
          ...(b.canonical !== undefined ? { canonical: b.canonical } : {}),
          ...(b.moduleName !== undefined ? { moduleName: b.moduleName } : {}),
          ...(b.stackBudget !== undefined ? { stackBudget: b.stackBudget === 0 ? false : b.stackBudget } : {}),
          ...(b.allowLeaks ? { allowLeaks: true } : {}),
          ...(b.cycleCollector ? { cycleCollector: true } : {}),
          ...(b.heapReset ? { heapReset: true } : {}),
          ...(b.staticClosures ? { staticClosures: true } : {}),
          ...(b.coverage ? { coverage: true } : {}),
          ...(b.allocLog ? { allocLog: true } : {}),
          ...(b.define !== undefined ? { define: b.define } : {}),
          ...(b.comptime !== undefined ? { comptime: b.comptime } : {}),
        };
        const display = join(root, manifest.entry);
        const pc = compileProject(readFileSync(display, "utf8"), {
          path: display,
          resolve: (p) => {
            const abs = p.startsWith("/") ? p : join(root, p.replace(/^\.\//, ""));
            try {
              return readFileSync(abs, "utf8");
            } catch {
              return null;
            }
          },
          scopes: scopes.map(({ dir, dependencies }) => ({ dir, dependencies })),
          build,
        });
        const legSrc = `${caseText}\n---\n${readFileSync(display, "utf8")}`;
        spanLaw(pc.result.diagnostics, legSrc, label, seed, "manifest");
        if (!pc.result.ok) {
          // The one lawful refusal this leg can meet: the shared region's
          // build contract (E0323) — the manifest loader passes the key
          // through on purpose, and a manifest that spells it without the
          // threads tier refuses at the compile with the cure named.
          if (regionOrphan) {
            const diag = pc.result.diagnostics.find((d) => d.code === "E0323");
            if (diag === undefined) {
              failBody(`an orphan shared-region build refused with ${pc.result.diagnostics[0]?.code ?? "nothing"} instead of E0323`);
            }
          } else {
            failBody(`the manifest's project refused: ${pc.result.diagnostics[0]?.message}`);
          }
        } else {
          if (regionOrphan) failBody("an orphan shared-region build compiled — the E0323 gate did not fire");
          familyCounts.manifestCompiled++;
          // The hook-mode build imports rho.oom — the runner binds it the
          // same way rho run does (the trap build binds nothing).
          const orig = await runSurfaceCompiled(pc.result.wasm, label, seed, legSrc, b.oom === "hook");
          if (orig !== null && BigInt(orig.ret) !== BigInt(0)) {
            failBody(`the manifest's project returned ${orig.ret}, mirror 0`);
          }
        }
      } catch (err) {
        failBody(`the manifest compile leg threw a raw ${err.constructor?.name ?? err.name ?? "error"}: ${String(err.stack || err).slice(0, 300)}`);
      }
    }

    // The publication projection: never throws, its document parses.
      try {
        const projection = faces.publicationProjection({
          name: manifest.name,
          version: manifest.version,
          ...(manifest.description !== undefined ? { description: manifest.description } : {}),
          ...(manifest.license !== undefined ? { license: manifest.license } : {}),
          source: manifest.source,
          manifestDir: manifest.dir,
          dependencies: manifest.dependencies.map((d) => d.kind === "path"
            ? { key: d.name, route: d.name, kind: "path", spelling: "path", path: d.path, root: d.root }
            : { key: d.name, route: d.name, kind: "registry", spelling: d.spelling, packageName: d.packageName, version: d.range }),
        });
        JSON.parse(projection.json);
        faces.syncState(projection.json, null);
        faces.syncState(projection.json, projection.json);
      } catch (err) {
        failBody(`projection threw a raw ${err.name ?? "error"}: ${String(err.stack || err).slice(0, 300)}`);
      }
    }
    // The accept-set differential over the shared tables: the CLI loader
    // and the authoring reader must agree when only [package] and
    // [dependencies] ride the file.
    if (g.onlySharedTables) {
      familyCounts.manifestDifferential++;
      let authoring;
      try {
        authoring = faces.loadAuthoringManifest(filePath);
      } catch {
        authoring = undefined;
      }
      if ((manifest === undefined) !== (authoring === undefined)) {
        failBody(`accept-set mismatch on shared tables: CLI ${manifest === undefined ? "refuses" : "accepts"}, authoring ${authoring === undefined ? "refuses" : "accepts"}`);
      }
    }
    // findManifest answers the nearest rho.toml walking up.
    const nested = join(root, "nested", "deeper");
    mkdirSync(nested, { recursive: true });
    if (faces.findManifest(nested) !== filePath) failBody("findManifest missed the project's own manifest from a nested directory");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// ---------- routes mode: manifest/resolver shapes ----------
// The route-resolution family, beside the manifest family's valid-but-weird
// texts: it lays the packages out on disk and drives the whole pipeline the
// way rho build does — loadManifest, the dependency-scope walk, then the
// end-to-end compile through the answered scopes. Every case draws one edge
// of one law:
//
//   - `[package].source`: the valid spellings (each with its layout), a
//     root that is missing, one that names a file, absolute and
//     `..`-climbing spellings, an empty and a non-string value;
//   - `[dependencies]`: path deps inside the project and every refusing
//     shape (missing target, a file, the project itself, `..` climbs,
//     absolute spellings); the route/package and npm spellings with the
//     install laid out; the uninstalled registry dep; two routes at ONE npm
//     package with conflicting ranges (nothing may merge them); two
//     spellings whose ROUTES collide (a plain key and a scoped key with the
//     same suffix); `std` as false / true / a path / an empty table; the
//     mixed and unknown-key tables; a scoped key over the string and
//     route/package spellings; an invalid dep name; a duplicate TOML key;
//     a dependency whose own manifest carries a bad source root;
//   - the undeclared-route probes: the entry imports a route no table
//     declares — including the shape where the FILES sit in the tree but
//     no manifest routes to them.
//
// The oracle, per case: loadManifest either refuses with the CLI's
// ManifestError naming the broken law (the case's keyword — a refusal with
// the wrong law named is a finding) or answers a Manifest obeying its field
// laws; the scope walk never throws anything but a ManifestError with a
// message, answers directories that exist, and its root scope names exactly
// the declared routes in manifest order; the compile leg either refuses
// with pointed diagnostics (the undeclared-route probes must) or compiles
// — and then every loaded module names the entry, a file under the
// project's own tree, or a file under a DECLARED route's root.

/** The dependency unit the layouts write: statements, so it is real source. */
function routeDepUnit(fnName, k, j) {
  return `pub fn ${fnName}(x: i32) -> i32 {\n  let t = x + ${k};\n  return t * ${j};\n}\n`;
}

/** The entry program over `imports`: [{ spec, stem, fn }] — calls each. */
function routeEntryMain(imports, tail) {
  let s = imports.map((i) => `import ${JSON.stringify(i.spec)};`).join("\n") + (imports.length > 0 ? "\n" : "");
  s += "fn main() -> i32 {\n";
  for (const i of imports) s += `  let v${i.stem.replace(/\W/g, "")} = ${i.stem}.${i.fn}(1);\n`;
  s += `  return ${tail};\n}\n`;
  return s;
}

/** Write one dep unit under `dir` (manifest-relative) and answer its shape. */
function layDepUnit(root, dir, fileName, fnName) {
  const abs = join(root, dir);
  mkdirSync(abs, { recursive: true });
  writeFileSync(join(abs, fileName), routeDepUnit(fnName, 2, 3));
  return { stem: fileName.replace(/\.rho$/, ""), fn: fnName };
}
function routeKeyOf(depRoot) {
  const parts = depRoot.split("/");
  return parts[parts.length - 1];
}

/**
 * One route case: the layout under `root` and the rho.toml text describing
 * it. The answer carries `keyword` (null = the case must be ACCEPTED; a
 * string = the refusal's message must name it) and, for accept cases, the
 * entry's imports so the compile leg can hold the module-set law.
 */
function genRouteCase(r, root) {
  const roll = r.f();
  if (roll < 0.38) return genRouteSourceCase(r, root);
  if (roll < 0.9) return genRouteDepCase(r, root);
  return genRouteGhostCase(r, root);
}

function genRouteSourceCase(r, root) {
  const draw = r.f();
  const pkg = (source) => `["package"]\nname = "app"\nversion = "0.1.0"\n${source !== undefined ? `source = ${JSON.stringify(source)}\n` : ""}`;
  const entry = "fn main() -> i32 {\n  let x = 3;\n  return x - 3;\n}\n";
  if (draw < 0.55) {
    // A valid spelling: the layout sits where the normalized root names.
    const shapes = [
      { spelling: "src", main: "src/main.rho" },
      { spelling: "lib", main: "lib/main.rho" },
      { spelling: ".", main: "main.rho" },
      { spelling: "deep/nested/src", main: "deep/nested/src/main.rho" },
      { spelling: "./src", main: "src/main.rho" },
      { spelling: "src/", main: "src/main.rho" },
    ];
    const shape = r.pick(shapes);
    mkdirSync(dirname(join(root, shape.main)), { recursive: true });
    writeFileSync(join(root, shape.main), entry);
    return { text: pkg(shape.spelling), keyword: null, imports: [], entry: shape.main };
  }
  if (draw < 0.7) {
    // The root names nothing: the pointed filesystem refusal.
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src", "main.rho"), entry);
    return { text: pkg(r.pick(["gone", "deep/nope"])), keyword: "does not exist inside the package", imports: [], entry: "src/main.rho" };
  }
  if (draw < 0.8) {
    // The root names a FILE.
    writeFileSync(join(root, "asfile"), entry);
    return { text: pkg("asfile"), keyword: "names a file", imports: [], entry: "asfile" };
  }
  if (draw < 0.85) {
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src", "main.rho"), entry);
    return { text: pkg("/tmp/rho-fuzz-abs"), keyword: "relative to rho.toml", imports: [], entry: "src/main.rho" };
  }
  if (draw < 0.95) {
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src", "main.rho"), entry);
    return { text: pkg(r.pick(["../outside", "src/../up"])), keyword: "climb out of the package", imports: [], entry: "src/main.rho" };
  }
  if (draw < 0.98) {
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src", "main.rho"), entry);
    return { text: pkg(""), keyword: `invalid source ''`, imports: [], entry: "src/main.rho" };
  }
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src", "main.rho"), entry);
  return { text: pkg(7), keyword: "quoted relative directory", imports: [], entry: "src/main.rho" };
}

function genRouteDepCase(r, root) {
  const draw = r.f();
  const pkg = (deps) => `["package"]\nname = "app"\nversion = "0.1.0"\n\n[dependencies]\n${deps}`;
  const entryAt = (imports) => {
    mkdirSync(join(root, "src"), { recursive: true });
    const main = routeEntryMain(imports, "0");
    writeFileSync(join(root, "src", "main.rho"), main);
    return main;
  };
  if (draw < 0.2) {
    // A path dep inside the project, laid out; optionally carrying its own
    // manifest (a valid one, or one whose source root is missing — the
    // walk must then refuse with THAT manifest's law). The unit sits where
    // the dep's own manifest state answers: a nested manifest's configured
    // root is `src`, an un-manifested dep keeps its files at its root (the
    // npm layout whose files are their own declaration).
    const depRoot = r.pick(["vendor/geom", "libs/tiny"]);
    const depHasManifest = r.chance(0.5);
    const depSource = depHasManifest ? (r.chance(0.3) ? "missing" : "src") : ".";
    const unitDir = depHasManifest ? join(depRoot, "src") : depRoot;
    const unit = layDepUnit(root, unitDir, "zero.rho", "zero");
    const imports = [{ spec: `${routeKeyOf(depRoot)}/zero`, stem: unit.stem, fn: unit.fn }];
    entryAt(imports);
    let text = pkg(`${routeKeyOf(depRoot)} = ${JSON.stringify(depRoot)}\n`);
    if (depHasManifest) {
      mkdirSync(join(root, depRoot), { recursive: true });
      writeFileSync(join(root, depRoot, "rho.toml"), `["package"]\nname = ${JSON.stringify(routeKeyOf(depRoot))}\nversion = "0.1.0"\n${depSource !== "src" ? `source = ${JSON.stringify(depSource)}\n` : ""}`);
    }
    return {
      text,
      keyword: depSource === "missing" ? "does not exist inside the package" : null,
      at: depSource === "missing" ? "walk" : undefined,
      imports,
      entry: "src/main.rho",
    };
  }
  if (draw < 0.3) {
    // Path dep targets that cannot resolve or cannot be spelled.
    const bad = r.pick([
      { dep: "vendor/void", keyword: "does not exist", at: "walk" },
      { dep: "plainfile", keyword: "is not a directory", at: "walk", file: true },
      { dep: ".", keyword: "must not point at the project itself", at: "load" },
      { dep: "../sibling", keyword: "climb out of the project", at: "load" },
      { dep: "/tmp/rho-fuzz-dep", keyword: "must be a relative path", at: "load" },
    ]);
    if (bad.file) writeFileSync(join(root, "plainfile"), "fn f() -> i32 {\n  0\n}\n");
    entryAt([]);
    return { text: pkg(`geom = ${JSON.stringify(bad.dep)}\n`), keyword: bad.keyword, at: bad.at, imports: [], entry: "src/main.rho" };
  }
  if (draw < 0.45) {
    // The route/package spelling with the install laid out: a plain source
    // directory (files at the root) or a manifest+src package.
    const withManifest = r.chance(0.5);
    const nm = join(root, "node_modules", "rho-geo");
    mkdirSync(join(nm, withManifest ? "src" : "."), { recursive: true });
    writeFileSync(join(nm, withManifest ? "src" : ".", "unit.rho"), routeDepUnit("unit", 4, 5));
    if (withManifest) writeFileSync(join(nm, "rho.toml"), `["package"]\nname = "rho-geo"\nversion = "1.0.0"\n`);
    const imports = [{ spec: "geo/unit", stem: "unit", fn: "unit" }];
    entryAt(imports);
    return { text: pkg(`geo = { package = "rho-geo", version = "^1.0.0" }\n`), keyword: null, imports, entry: "src/main.rho" };
  }
  if (draw < 0.53) {
    // The npm spelling with a scoped install; the route is the unscoped
    // NAME (`@acme/rho-words` routes under `rho-words`).
    const nm = join(root, "node_modules", "@acme", "rho-words");
    mkdirSync(nm, { recursive: true });
    writeFileSync(join(nm, "word.rho"), routeDepUnit("word", 1, 2));
    const imports = [{ spec: "rho-words/word", stem: "word", fn: "word" }];
    entryAt(imports);
    return { text: pkg(`"@acme/rho-words" = { npm = "^4.0.0" }\n`), keyword: null, imports, entry: "src/main.rho" };
  }
  if (draw < 0.58) {
    // The uninstalled registry dep: the walk's pointed cure.
    entryAt([]);
    const spelling = r.chance(0.5)
      ? `geo = { package = "rho-geo", version = "^1.0.0" }\n`
      : `"@acme/rho-words" = { npm = "^4.0.0" }\n`;
    return { text: pkg(spelling), keyword: "is not installed", at: "walk", imports: [], entry: "src/main.rho" };
  }
  if (draw < 0.66) {
    // Two routes at ONE npm package, conflicting ranges: both resolve,
    // nothing merges, the scope table carries both names in order.
    const nm = join(root, "node_modules", "rho-g");
    mkdirSync(nm, { recursive: true });
    writeFileSync(join(nm, "one.rho"), routeDepUnit("one", 2, 2));
    const imports = [{ spec: "g1/one", stem: "one", fn: "one" }];
    entryAt(imports);
    return {
      text: pkg(`g1 = { package = "rho-g", version = "^1.0.0" }\ng2 = { package = "rho-g", version = "^9.9.9" }\n`),
      keyword: null,
      imports,
      entry: "src/main.rho",
      scopeNames: ["g1", "g2"],
    };
  }
  if (draw < 0.72) {
    // The route collision: a plain key and a scoped key whose suffix is the
    // same route. Both installs exist; the walk answers both entries.
    const nmA = join(root, "node_modules", "rho-words");
    mkdirSync(nmA, { recursive: true });
    writeFileSync(join(nmA, "word.rho"), routeDepUnit("word", 1, 1));
    const nmB = join(root, "node_modules", "@scope", "rho-words");
    mkdirSync(nmB, { recursive: true });
    writeFileSync(join(nmB, "word.rho"), routeDepUnit("word", 3, 3));
    const imports = [{ spec: "words/word", stem: "word", fn: "word" }];
    entryAt(imports);
    return {
      text: pkg(`words = { package = "rho-words", version = "^1.0.0" }\n"@scope/words" = { npm = "^2.0.0" }\n`),
      keyword: null,
      imports,
      entry: "src/main.rho",
      scopeNames: ["words", "words"],
    };
  }
  if (draw < 0.8) {
    // `std` in every mood: a boolean (true or false — neither names a
    // dependency root, both refuse at load), a path (a legal replacement
    // dep), an empty table (no range spelled).
    const mood = r.pick(["false", "true", "path", "empty"]);
    let text;
    let keyword = null;
    let at;
    let imports = [];
    if (mood === "false") {
      entryAt([]);
      text = pkg("std = false\n");
      keyword = "names no dependency root";
      at = "load";
    } else if (mood === "true") {
      entryAt([]);
      text = pkg("std = true\n");
      keyword = "names no dependency root";
      at = "load";
    } else if (mood === "path") {
      const unit = layDepUnit(root, "vendor/std", "unit.rho", "unit");
      imports = [{ spec: "std/unit", stem: "unit", fn: "unit" }];
      entryAt(imports);
      text = pkg(`std = "vendor/std"\n`);
    } else {
      entryAt([]);
      text = pkg("std = {}\n");
      keyword = "must spell a range";
      at = "load";
    }
    return { text, keyword, at, imports, entry: "src/main.rho" };
  }
  if (draw < 0.9) {
    // The refusing table spellings.
    const bad = r.pick([
      { line: `m = { package = "p", npm = "^1" }\n`, keyword: "mixes the two table spellings" },
      { line: `m = { version = "^1", wat = "x" }\n`, keyword: "accepts only" },
      { line: `"@s/p" = "vendor/x"\n`, keyword: "a scoped name is an npm package" },
      { line: `-lead = "vendor/x"\n`, keyword: "invalid dependency name" },
      { line: `"@lonely" = { npm = "^1" }\n`, keyword: "invalid dependency name" },
      { line: `"@s/p" = { package = "@s/p", version = "^1" }\n`, keyword: "not an import route" },
    ]);
    entryAt([]);
    return { text: pkg(bad.line), keyword: bad.keyword, at: "load", imports: [], entry: "src/main.rho" };
  }
  // The duplicate key: the TOML layer's positioned refusal.
  entryAt([]);
  return {
    text: pkg(`geom = "vendor/a"\ngeom = "vendor/b"\n`),
    keyword: "is set twice",
    at: "load",
    positioned: true,
    imports: [],
    entry: "src/main.rho",
  };
}

function genRouteGhostCase(r, root) {
  // The undeclared-route probe: the entry imports a route no table names.
  // Two shapes — nothing at all under the ghost prefix, and the FILES
  // physically present but unmanifested: either way the pipeline must
  // refuse (the files' presence is never an implicit route).
  const laid = r.chance(0.5);
  if (laid) {
    const nm = join(root, "vendor", "ghost");
    mkdirSync(nm, { recursive: true });
    writeFileSync(join(nm, "unit.rho"), routeDepUnit("unit", 1, 1));
  }
  const imports = [{ spec: "ghost/unit", stem: "unit", fn: "unit" }];
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src", "main.rho"), routeEntryMain(imports, "0"));
  return {
    text: `["package"]\nname = "app"\nversion = "0.1.0"\n`,
    keyword: null,
    ghost: true,
    imports,
    entry: "src/main.rho",
  };
}

async function fuzzRoutes(r, seed, label) {
  const faces = await manifestFaces();
  const root = mkdtempSync(join(os.tmpdir(), "rho-fuzz-routes-"));
  let caseInfo;
  let caseText;
  let caseWasMutated = false;
  try {
    caseInfo = genRouteCase(r, root);
    caseText = caseInfo.text;
    writeFileSync(join(root, "rho.toml"), caseText);
    if (r.chance(0.15)) {
      // The mutation half: the same base oracle, the keyword pins dropped —
      // a mutated text may lawfully fail anywhere.
      caseText = mutateManifestText(r, caseText);
      caseWasMutated = true;
      writeFileSync(join(root, "rho.toml"), caseText);
    }
    const filePath = join(root, "rho.toml");
    const failBody = (why) => fail(label, seed, "routes", `${caseText}\n---\nseed=${seed} keyword=${caseInfo.keyword}`, why);
    let manifest;
    try {
      manifest = faces.loadManifest(filePath);
      familyCounts.routesAccepted++;
    } catch (err) {
      familyCounts.routesRefused++;
      if (err instanceof faces.ResolverManifestError) {
        return failBody(`loadManifest leaked the resolver's ManifestError: ${String(err.stack || err).slice(0, 300)}`);
      }
      if (!(err instanceof faces.ManifestError)) {
        return failBody(`loadManifest threw a raw ${err.constructor?.name ?? err.name ?? "error"}: ${String(err.stack || err).slice(0, 300)}`);
      }
      const msg = err.message;
      if (typeof msg !== "string" || msg.length === 0) return failBody("ManifestError with an empty message");
      if (!caseWasMutated && caseInfo.keyword !== null) {
        if (!msg.includes(caseInfo.keyword)) {
          return failBody(`refused with the wrong law named: wanted ${JSON.stringify(caseInfo.keyword)} in ${JSON.stringify(msg.slice(0, 200))}`);
        }
        familyCounts.routesKeywordPins++;
        if (caseInfo.positioned && !/^.*:(\d+):(\d+): /.test(msg)) {
          return failBody(`duplicate-key refusal carried no line:column position: ${msg.slice(0, 160)}`);
        }
      }
      manifest = undefined;
    }
    // The load-stage refusals must refuse AT the load; a walk-stage case
    // lawfully loads and refuses when the dependency graph is walked.
    if (
      manifest !== undefined &&
      !caseWasMutated &&
      caseInfo.keyword !== null &&
      (caseInfo.at ?? "load") === "load"
    ) {
      return failBody(`must refuse (${JSON.stringify(caseInfo.keyword)}) but the manifest loaded`);
    }
    if (manifest !== undefined) {
      checkManifestObject(manifest, filePath, label, seed, failBody);
      let scopes;
      try {
        scopes = faces.loadDependencyScopes(manifest);
      } catch (err) {
        if (err instanceof faces.ResolverManifestError) {
          return failBody(`loadDependencyScopes leaked the resolver's ManifestError: ${String(err.stack || err).slice(0, 300)}`);
        }
        if (!(err instanceof faces.ManifestError)) {
          return failBody(`loadDependencyScopes threw a raw ${err.constructor?.name ?? err.name ?? "error"}: ${String(err.stack || err).slice(0, 300)}`);
        }
        if (typeof err.message !== "string" || err.message.length === 0) failBody("scope-walk ManifestError with an empty message");
        if (!caseWasMutated && caseInfo.keyword !== null && (caseInfo.at ?? "load") === "walk") {
          if (!err.message.includes(caseInfo.keyword)) {
            failBody(`the walk refused with the wrong law named: wanted ${JSON.stringify(caseInfo.keyword)} in ${JSON.stringify(err.message.slice(0, 200))}`);
          } else {
            familyCounts.routesKeywordPins++;
          }
        }
        scopes = undefined;
      }
      if (scopes !== undefined) {
        // The same spelled-root boundary the manifest family pins: the ROOT
        // scope's dir must exist when the text spells `[package].source`
        // (the load validated it); the default src stands unvalidated by
        // design (the manifest-only bare-file shape), and a dependency's
        // scope dir is the declaring route's spelling, refused at the first
        // import probe when its layout misses — so non-root scopes pin
        // only the spellings.
        const spelledSource = /^\s*(?:"source"|source)\s*=/m.test(caseText);
        if (spelledSource) {
          let isDir = false;
          try { isDir = statSync(scopes[0].dir).isDirectory(); } catch {}
          if (!isDir) failBody(`scope walk answered a missing directory ${JSON.stringify(scopes[0].dir)}`);
        }
        for (const scope of scopes) {
          for (const dep of scope.dependencies) {
            if (typeof dep.root !== "string" || dep.root.length === 0) failBody(`scope walk answered an empty dependency root for ${JSON.stringify(dep.name)}`);
          }
        }
        // The root scope names exactly the declared routes, in manifest
        // order — the walk may resolve, refuse, or dedupe physical
        // projects, but it never invents, drops or reorders a route name.
        const want = manifest.dependencies.map((d) => faces.routeName(d.name));
        const got = scopes[0].dependencies.map((d) => d.name);
        if (caseInfo.scopeNames !== undefined) {
          // The collision and two-routes shapes pin the exact table.
          if (JSON.stringify(got) !== JSON.stringify(caseInfo.scopeNames)) {
            failBody(`scope table for the ${caseInfo.scopeNames.join("/")} shape is ${JSON.stringify(got)}`);
          }
        } else if (JSON.stringify(got) !== JSON.stringify(want)) {
          failBody(`root scope routes ${JSON.stringify(got)} != declared ${JSON.stringify(want)}`);
        }
      }
      // The end-to-end leg: compile through the answered scopes the way
      // rho build drives them.
      if (scopes !== undefined) {
        const display = join(root, manifest.entry);
        // A mutated manifest may lawfully answer a source root the layout
        // does not honor — the `source` key renamed to something unknown
        // (the default `src` then stands unvalidated by design), the entry
        // dropped — so the entry's read misses. That is the same
        // lawful-fail-anywhere license the load and walk stages carry; only
        // an unmutated case's miss is a finding, its entry being the
        // generator's own layout at the answered root.
        let entrySrc;
        try {
          entrySrc = readFileSync(display, "utf8");
        } catch {
          entrySrc = undefined;
        }
        if (entrySrc === undefined) {
          if (!caseWasMutated) {
            return failBody(`the routes entry ${JSON.stringify(manifest.entry)} is not on disk under the answered scopes`);
          }
          familyCounts.routesMutatedMiss++;
          return;
        }
        let pc;
        try {
          pc = compileProject(entrySrc, {
            path: display,
            resolve: (p) => {
              const abs = p.startsWith("/") ? p : join(root, p.replace(/^\.\//, ""));
              try {
                return readFileSync(abs, "utf8");
              } catch {
                return null;
              }
            },
            scopes: scopes.map(({ dir, dependencies }) => ({ dir, dependencies })),
          });
        } catch (err) {
          return failBody(`the routes compile leg threw a raw ${err.constructor?.name ?? err.name ?? "error"}: ${String(err.stack || err).slice(0, 300)}`);
        }
        const legSrc = `${caseText}\n---\n${entrySrc}`;
        spanLaw(pc.result.diagnostics, legSrc, label, seed, "routes");
        if (caseInfo.ghost) {
          // The undeclared-route law: the pipeline refuses, pointedly.
          if (pc.result.ok) {
            failBody(`an undeclared route compiled — ghost resolved through ${pc.modules.map((m) => m.path).join(", ")}`);
          } else {
            const pointed = pc.result.diagnostics.some((d) => d.message.includes("cannot resolve"));
            if (!pointed) failBody(`an undeclared route refused with ${pc.result.diagnostics[0]?.code ?? "nothing"} instead of a cannot-resolve diagnostic`);
            else familyCounts.routesGhostRefused++;
          }
        } else if (!pc.result.ok) {
          // A mutated manifest may lawfully fail anywhere — the family's own
          // oracle says so at the load and walk stages, and the compile leg
          // is the same pipeline: the mutation that renamed the `source`
          // key or dropped the dependency table leaves an import the
          // answered scopes cannot resolve, and the refusal is the law
          // holding, not a finding. An unmutated case's refusal is one.
          if (!caseWasMutated) {
            failBody(`the routes project refused: ${pc.result.diagnostics[0]?.message}`);
          } else {
            familyCounts.routesMutatedRefused++;
          }
        } else {
          // The module-set law: every loaded file is the entry, a file of
          // the project's own tree, or a file under a declared route's
          // root. The compiler's own embedded sources exempt.
          const prefixes = [root, ...scopes.map((s) => s.dir), ...scopes.flatMap((s) => s.dependencies.map((d) => d.root))]
            .map((p) => String(p).split("\\").join("/").replace(/\/$/, ""));
          for (const module of pc.modules) {
            const p = module.path.split("\\").join("/");
            if (SMAP_EMBEDDED_PATHS.includes(p)) continue;
            if (p === display.split("\\").join("/")) continue;
            if (prefixes.some((pre) => p === pre || p.startsWith(`${pre}/`))) continue;
            failBody(`the compile loaded a file no declared route accounts for: ${JSON.stringify(p)}`);
          }
          familyCounts.routesCompiled++;
          const orig = await runSurfaceCompiled(pc.result.wasm, label, seed, legSrc, false);
          if (orig !== null && BigInt(orig.ret) !== BigInt(0)) {
            failBody(`the routes project returned ${orig.ret}, mirror 0`);
          }
        }
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// ---------- fmtgen mode: the formatter over comment-placed corpora ----------
// The grammar generators place comments only through sprinkleComment's one
// shape (a whole-line `//` note at a body indent). This family takes a
// fresh genProgram draw and inserts comments at every other placement the
// grammar must treat as layout: the very first and very last line,
// whole-line notes at any indent, trailing notes after code, doc runs above
// items, standalone block comments, and a block comment wedged BETWEEN the
// tokens of a `} else {` line. The oracle is the structural contract plus
// one new pin: a plain whole-line insertion (never `///`, never between
// tokens) may not break a parse that was clean — comments are whitespace to
// the grammar, whatever line they sit on.
function genFmtCorpus(r, base) {
  let src = base;
  let onlyWholeLine = true;
  const text = () => r.pick(["fuzz", "note", "x".repeat(r.int(1, 50)), "see http://x/", "a */ inside"]);
  // Block-comment shapes cannot carry a `*/` inside — the pair ends the
  // comment and spills the rest as tokens, a generator artifact, not a
  // placement the grammar could judge.
  const blockText = () => text().replace(/\*\//g, "*");
  const rounds = r.int(1, 4);
  for (let i = 0; i < rounds; i++) {
    const ls = src.split("\n");
    if (ls.length < 2) break;
    const op = r.int(0, 7);
    if (op === 0) {
      ls.splice(r.int(0, ls.length), 0, "  ".repeat(r.int(0, 3)) + "// " + text());
    } else if (op === 1) {
      // Trailing after code — never after a line that already carries one.
      const at = r.int(0, ls.length - 1);
      ls[at] = ls[at].includes("//") ? ls[at] : `${ls[at]}  // ${text()}`;
    } else if (op === 2) {
      // A doc run above an item line (or anywhere, when the draw has none).
      const items = ls.map((l, k) => [l, k]).filter(([l]) => /^(pub )?(fn|struct|enum|trait|impl) /.test(l.trim()));
      onlyWholeLine = false;
      if (items.length === 0) ls.splice(r.int(0, ls.length), 0, "/// " + text());
      else {
        const [, k] = r.pick(items);
        ls.splice(k, 0, "/// " + text());
      }
    } else if (op === 3) {
      ls.splice(r.int(0, ls.length), 0, "  ".repeat(r.int(0, 2)) + "/* block " + blockText() + " */");
    } else if (op === 4) {
      // Between the tokens of a brace-else line — the comment sits INSIDE
      // the line, where only the lexer's skipping makes it layout.
      const at = r.int(0, ls.length - 1);
      if (ls[at].includes("} else {")) {
        onlyWholeLine = false;
        ls[at] = ls[at].replace("} else {", `} /* ${blockText()} */ else {`);
      } else {
        ls[at] = ls[at].includes("//") ? ls[at] : `${ls[at]}  // ${text()}`;
      }
    } else if (op === 5) {
      ls.push("// eof " + text());
    } else if (op === 6) {
      ls.unshift("// top " + text());
    } else {
      // A nested block comment, whole-line.
      ls.splice(r.int(0, ls.length), 0, `/* outer /* nested ${blockText()} */ still */`);
    }
    src = ls.join("\n");
  }
  return { src, onlyWholeLine };
}

function fuzzFmtgen(r, seed, label) {
  const base = genProgram(r).src;
  const baseParsed = parse(base);
  const corpus = genFmtCorpus(r, base);
  familyCounts.fmtgenCases++;
  if (baseParsed.diagnostics.length === 0 && corpus.onlyWholeLine) {
    // The placement law: a whole-line comment insertion cannot break a
    // clean parse — the lexer skips it wherever whitespace goes.
    const reparsed = parse(corpus.src);
    spanLaw(reparsed.diagnostics, corpus.src, label, seed, "fmtgen");
    if (reparsed.diagnostics.length > 0) {
      fail(label, seed, "fmtgen", corpus.src, `a whole-line comment broke the parse: ${reparsed.diagnostics[0].message}`);
    } else {
      familyCounts.fmtgenParsePins++;
    }
  }
  try {
    checkFormatter(corpus.src, label, seed, "fmtgen");
  } catch (e) {
    fail(label, seed, "fmtgen", corpus.src, `formatter threw: ${e.stack || e}`);
  }
}

// ---------- smap mode: the sourcemap/offset laws ----------
// The compiler's own embedded sources: they ride every compile's module
// list (the builtins' surface and the reserved core/raw intrinsic), carry
// no mapping sites (the emitter stamps user bodies only), and so must
// never reach the map's file table.
const SMAP_EMBEDDED_PATHS = ["core/builtins/mod.rho", "core-raw://intrinsic/mod.rho"];

// For programs that compile with `build.sourcemap`, the map's JSON obeys:
// v3, one mappings line, `names` empty; the decoded segments ascend by
// module byte offset and stay inside the emitted wasm; every source names
// a file the compile loaded with its text embedded VERBATIM
// (`sourcesContent`); each mapping's line/column resolves inside that
// file's own text, and the file the composite base search answers for the
// resolved offset is the file the map already named (no cross-file
// straddling); the compiler's embedded sources never reach the map; and —
// over projects every user file of which keeps a statement (the generator's
// guarantee: every fn carries `let`+`return`, and main calls every module's
// fn so nothing tree-shakes away) — the map's file set EQUALS the compiled
// unit set. The embedded spelling's custom section decodes to the same
// document; two compiles answer byte-identical maps.
function smapLineStarts(source) {
  const starts = [0];
  for (let i = 0; i < source.length; i++) {
    if (source.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return starts;
}

/** Decode the mappings string: four VLQ fields per segment, one line. */
function smapDecode(mapJson, label, seed, src, failBody) {
  let map;
  try {
    map = JSON.parse(mapJson);
  } catch (e) {
    failBody(`the sourcemap is not JSON: ${String(e).slice(0, 120)}`);
    return undefined;
  }
  if (map.version !== 3) failBody(`the sourcemap is version ${map.version}, not 3`);
  if (typeof map.mappings !== "string") failBody("the sourcemap carries no mappings string");
  if (map.mappings.includes(";")) failBody("the mappings string carries a generated line break");
  if (!Array.isArray(map.sources)) failBody("the sourcemap carries no sources array");
  if (!Array.isArray(map.sourcesContent)) failBody("the sourcemap carries no sourcesContent");
  if (Array.isArray(map.names) && map.names.length !== 0) failBody("the sourcemap carries names");
  const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const entries = [];
  let genCol = 0;
  let srcIdx = 0;
  let srcLine = 0;
  let srcCol = 0;
  let i = 0;
  const s = map.mappings;
  const decode = () => {
    let result = 0;
    let shift = 0;
    let cont = true;
    while (cont) {
      const d = B64.indexOf(s[i++] ?? "=");
      if (d < 0) {
        failBody(`the mappings string carries a non-VLQ character at ${i - 1}`);
        throw new smapStop();
      }
      cont = (d & 32) !== 0;
      result += (d & 31) * Math.pow(2, shift);
      shift += 5;
    }
    const negative = (result & 1) === 1;
    result = Math.floor(result / 2);
    return negative ? -result : result;
  };
  try {
    while (i < s.length) {
      const ch = s[i];
      if (ch === ",") {
        i++;
        continue;
      }
      genCol += decode();
      srcIdx += decode();
      srcLine += decode();
      srcCol += decode();
      entries.push({ offset: genCol, srcIndex: srcIdx, line: srcLine, column: srcCol });
    }
  } catch (e) {
    if (e instanceof smapStop) return undefined;
    throw e;
  }
  return { map, entries };
}
class smapStop extends Error {}

function sourceMappingUrlOf(wasm) {
  const dv = new DataView(wasm.buffer, wasm.byteOffset, wasm.byteLength);
  const readU32 = () => {
    let r = 0;
    let s = 0;
    for (;;) {
      const b = dv.getUint8(i++);
      r |= (b & 0x7f) << s;
      s += 7;
      if (!(b & 0x80)) return r;
    }
  };
  let i = 8;
  while (i < wasm.length) {
    const id = dv.getUint8(i++);
    const size = readU32();
    const end = i + size;
    if (id === 0) {
      const nameLen = readU32();
      const name = new TextDecoder().decode(wasm.subarray(i, i + nameLen));
      if (name === "sourceMappingURL") {
        return new TextDecoder().decode(wasm.subarray(i + nameLen, end));
      }
    }
    i = end;
  }
  return undefined;
}

/**
 * The whole map oracle over one finished project compile. `equalFiles`
 * asks the file-set equality (the caller generated a project where every
 * user file keeps a statement); `embedded` asks the section-decode law.
 */
function checkSmap(pc, label, seed, src, { equalFiles, embedded }) {
  const failBody = (why) => fail(label, seed, "smap", src, why);
  const res = pc.result;
  if (!res.ok) return failBody(`the smap shape refused: ${res.diagnostics[0]?.message}`);
  if (res.sourceMap === undefined) return failBody("a sourcemap build answered no map");
  familyCounts.smapMaps++;
  const decoded = smapDecode(res.sourceMap, label, seed, src, failBody);
  if (decoded === undefined) return;
  const { map, entries } = decoded;
  familyCounts.smapEntries += entries.length;
  const moduleByPath = new Map(pc.modules.map((m) => [m.path, m]));
  const sources = map.sources;
  for (let i = 0; i < sources.length; i++) {
    const module = moduleByPath.get(sources[i]);
    if (module === undefined) {
      failBody(`the map names a file the compile never loaded: ${JSON.stringify(sources[i])}`);
      continue;
    }
    if (map.sourcesContent[i] !== module.source) {
      failBody(`sourcesContent[${i}] is not the unit's text (embedded verbatim is the law)`);
    }
    if (SMAP_EMBEDDED_PATHS.includes(sources[i])) {
      failBody(`the compiler's embedded source ${JSON.stringify(sources[i])} reached the map`);
    }
  }
  if (equalFiles) {
    const userPaths = pc.modules.map((m) => m.path).filter((p) => !SMAP_EMBEDDED_PATHS.includes(p));
    const want = [...userPaths].sort().join("|");
    const got = [...sources].sort().join("|");
    if (want !== got) failBody(`the map's file set ${JSON.stringify(got)} != the compiled unit set ${JSON.stringify(want)}`);
    else familyCounts.smapEqualities++;
  }
  let lastOffset = -1;
  for (const entry of entries) {
    if (entry.offset <= lastOffset) {
      failBody(`mappings do not ascend: ${lastOffset} then ${entry.offset}`);
      break;
    }
    lastOffset = entry.offset;
    if (entry.offset >= res.wasm.byteLength) {
      failBody(`a mapping's module offset ${entry.offset} lies outside the emitted wasm (${res.wasm.byteLength} bytes)`);
    }
    if (entry.srcIndex < 0 || entry.srcIndex >= sources.length) {
      failBody(`a mapping names source index ${entry.srcIndex} of ${sources.length}`);
      continue;
    }
    const path = sources[entry.srcIndex];
    const module = moduleByPath.get(path);
    if (module === undefined) continue;
    const starts = smapLineStarts(module.source);
    if (entry.line < 0 || entry.line >= starts.length) {
      failBody(`a mapping's line ${entry.line} lies outside ${JSON.stringify(path)} (${starts.length} lines)`);
      continue;
    }
    const lineEnd = entry.line + 1 < starts.length ? starts[entry.line + 1] - 1 : module.source.length;
    if (entry.column < 0 || entry.column > lineEnd - starts[entry.line]) {
      failBody(`a mapping's column ${entry.column} lies outside line ${entry.line} of ${JSON.stringify(path)}`);
      continue;
    }
    // The composite-owner law: the file the base search answers for the
    // resolved offset is the file the map named — never a neighbor's text.
    const local = starts[entry.line] + entry.column;
    const offset = module.base + local;
    let owner = undefined;
    for (const m of pc.modules) {
      if (m.base <= offset && (owner === undefined || m.base > owner.base)) owner = m;
    }
    if (owner === undefined || owner.path !== path) {
      failBody(`the mapping at ${offset} resolves to ${JSON.stringify(owner?.path ?? "nothing")}, not its own file ${JSON.stringify(path)}`);
    }
  }
  // The section law: the pointer exists, and the embedded spelling's URL
  // decodes to this exact document.
  const url = sourceMappingUrlOf(res.wasm);
  if (url === undefined) failBody("no sourceMappingURL section on a sourcemap build");
  else if (embedded) {
    if (!url.startsWith("data:application/json;base64,")) {
      failBody(`the embedded spelling's section is ${JSON.stringify(url.slice(0, 40))}…, not the data URL`);
    } else {
      const decodedText = Buffer.from(url.slice("data:application/json;base64,".length), "base64").toString("utf8");
      if (decodedText !== res.sourceMap) failBody("the embedded section's document differs from the map the result carried");
      else familyCounts.smapEmbedded++;
    }
  }
}

/** The family's own project shapes: statement-rich, everything called. */
function genSmapProject(r) {
  const n = r.int(1, 3);
  const names = r.shuffle(["aa", "bb", "cc"]).slice(0, n);
  const files = [];
  for (let i = 0; i < n; i++) {
    const k = r.int(1, 9);
    const j = r.int(1, 9);
    files.push([names[i] + ".rho", `pub fn v${i}(x: i32) -> i32 {\n  let t = x + ${k};\n  return t * ${j};\n}\n`]);
  }
  let main = names.map((nm) => `import "${nm}";`).join("\n") + "\n\nfn main() -> i32 {\n";
  for (let i = 0; i < n; i++) main += `  let _ = ${names[i]}.v${i}(${r.int(1, 9)});\n`;
  main += "  let done = 1;\n  return done - 1;\n}\n";
  files.push(["main.rho", main]);
  return { files, mainPath: "main.rho" };
}

function genSmapDepProject(r) {
  const k = r.int(1, 9);
  const files = [
    ["/proj/vendor/geo/unit.rho", `pub fn val(x: i32) -> i32 {\n  let t = x + ${k};\n  return t * 2;\n}\n`],
    ["/proj/src/main.rho", 'import "geo/unit";\n\nfn main() -> i32 {\n  let v = unit.val(2);\n  let w = v + 1;\n  return w - w;\n}\n'],
  ];
  return {
    files,
    mainPath: "/proj/src/main.rho",
    scopes: [{ dir: "/proj/src", dependencies: [{ name: "geo", root: "/proj/vendor/geo" }] }],
  };
}

async function fuzzSmap(r, seed, label) {
  const roll = r.f();
  if (roll < 0.45) {
    // A gen draw, single file: the map's laws over whatever the grammar
    // produced. Draws that refuse or carry std imports (extra modules the
    // statement guarantee does not cover) are skipped honestly.
    for (let attempt = 0; attempt < 8; attempt++) {
      const g = genProgram(r);
      if (/import "\.\.\//.test(g.src)) continue;
      if (!/^\s+(let |return |if |while |for |loop |println|match )/m.test(g.src)) continue;
      const embedded = r.chance(0.25);
      let pc;
      try {
        pc = compileProject(g.src, {
          path: "/smap/main.rho",
          resolve: () => null,
          build: { sourcemap: embedded ? "embedded" : "external" },
        });
      } catch (e) {
        return fail(label, seed, "smap", g.src, `compiler threw: ${e.stack || e}`);
      }
      if (!pc.result.ok) continue;
      const src = `${g.src}\n---\nsmap single-file`;
      checkSmap(pc, label, seed, src, { equalFiles: true, embedded });
      if (r.chance(0.25)) {
        const again = compileProject(g.src, {
          path: "/smap/main.rho",
          resolve: () => null,
          build: { sourcemap: embedded ? "embedded" : "external" },
        });
        if (again.result.sourceMap !== pc.result.sourceMap) {
          fail(label, seed, "smap", src, "two builds of one source answered different maps");
        } else familyCounts.smapDeterministic++;
      }
      return;
    }
    familyCounts.smapSkips++;
    return;
  }
  if (roll < 0.75) {
    // The family's own multi-file project: the file-set equality holds.
    const g = genSmapProject(r);
    const table = new Map(g.files);
    const embedded = r.chance(0.2);
    let pc;
    try {
      pc = compileProject(table.get(g.mainPath), {
        path: g.mainPath,
        resolve: (p) => table.get(p.replace(/^\.\//, "")) ?? null,
        build: { sourcemap: embedded ? "embedded" : "external" },
      });
    } catch (e) {
      return fail(label, seed, "smap", g.files.map((f) => f[1]).join("\n---\n"), `compiler threw: ${e.stack || e}`);
    }
    const src = g.files.map((f) => f.join(":")).join("\n---\n");
    checkSmap(pc, label, seed, src, { equalFiles: true, embedded });
    spanLaw(pc.result.diagnostics, src, label, seed, "smap");
    if (pc.result.ok) {
      const orig = await runCompiled(pc.result.wasm, label, seed, "smap", src);
      if (orig !== null && BigInt(orig.ret) !== BigInt(0)) {
        fail(label, seed, "smap", src, `the smap project returned ${orig.ret}, mirror 0`);
      }
    }
    return;
  }
  if (roll < 0.95) {
    // The dep-scoped variant: the equality covers the dependency's file too.
    const g = genSmapDepProject(r);
    const table = new Map(g.files);
    let pc;
    try {
      pc = compileProject(table.get(g.mainPath), {
        path: g.mainPath,
        resolve: (p) => table.get(p) ?? null,
        scopes: g.scopes,
        build: { sourcemap: "external" },
      });
    } catch (e) {
      return fail(label, seed, "smap", g.files.map((f) => f[1]).join("\n---\n"), `compiler threw: ${e.stack || e}`);
    }
    const src = g.files.map((f) => f.join(":")).join("\n---\n");
    checkSmap(pc, label, seed, src, { equalFiles: true, embedded: false });
    return;
  }
  // The embedded spelling over a dep project: the section is the map.
  const g = genSmapDepProject(r);
  const table = new Map(g.files);
  let pc;
  try {
    pc = compileProject(table.get(g.mainPath), {
      path: g.mainPath,
      resolve: (p) => table.get(p) ?? null,
      scopes: g.scopes,
      build: { sourcemap: "embedded" },
    });
  } catch (e) {
    return fail(label, seed, "smap", g.files.map((f) => f[1]).join("\n---\n"), `compiler threw: ${e.stack || e}`);
  }
  checkSmap(pc, label, seed, g.files.map((f) => f[1]).join("\n---\n"), { equalFiles: true, embedded: true });
}

// ---------- supply mode: the parsed-module supply ----------
// The parse-cache seam, driven the way the language server drives it: a
// host-held table of one file's parse result, consulted before the loader
// parses and reported fresh parses to. The oracles: a genuine entry (the
// loader's own put, or a hand parse of the exact text) replays byte- and
// behavior-identically — same ok, same diagnostics, same wasm bytes, same
// run; a validation catch (a moved text, a foreign vocabulary) misses and
// answers the fresh parse exactly; a plausible lie (a foreign AST under the
// exact text, poisoned diagnostics) never throws anything, and whatever
// module it does produce instantiates and runs clean.
function genSupplyProject(r) {
  const names = r.shuffle(["alpha", "beta", "gamma", "delta"]).slice(0, r.int(2, 4));
  const files = [];
  for (let i = 0; i < names.length; i++) {
    let f = "";
    if (i > 0) f += `import "${names[i - 1]}";\n`;
    f += `pub fn v${i}() -> i32 {\n  // unit ${names[i]}\n  return ${r.int(1, 20)}${i > 0 ? ` + ${names[i - 1]}.v${i - 1}()` : ""};\n}\n`;
    if (i === 0) {
      // The project-feature dual arm: which side compiles in is the
      // vocabulary round's observable (the cfg selection rides the merge,
      // so the flip changes the module even though the parse is shared).
      f += "\n#[cfg(f1)]\npub fn sel() -> i32 {\n  11\n}\n\n#[cfg(not(f1))]\npub fn sel() -> i32 {\n  22\n}\n";
    }
    files.push([`${names[i]}.rho`, f]);
  }
  let main = "";
  for (const [name] of files) main += `import "${name.replace(/\.rho$/, "")}";\n`;
  main += "fn main() -> i32 {\n";
  let calls = 0;
  for (let i = 0; i < names.length; i++) {
    main += `  let _ = ${names[i].replace(/\.rho$/, "")}.v${i}();\n`;
    calls += 1;
  }
  main += `  ${names[0].replace(/\.rho$/, "")}.sel()`;
  files.push(["main.rho", main + `\n}\n`]);
  if (r.chance(0.4)) {
    // One std import: the embedded modules (core builtins, the intrinsic
    // module) then land in the harvest, and their replay rides the same
    // identity oracle as the project's own files.
    files[files.length - 1] = [
      "main.rho",
      (files[files.length - 1][1]).replace("fn main()", 'import "sort";\n\nfn main()'),
    ];
  }
  return files;
}

async function fuzzSupply(r, seed, label) {
  const files = genSupplyProject(r);
  const table = new Map(files);
  const std = files.some(([p, src]) => p === "main.rho" && src.includes('import "sort";'));
  const joined = files.map((f) => f.join(",")).join("\n---\n");
  const stdResolve = std ? stdResolver() : null;
  const resolveFor = (t) => (p) => {
    const bare = p.replace(/^\.\//, "");
    const own = t.get(bare);
    if (own !== undefined) return own;
    return stdResolve !== null ? stdResolve(p) : null;
  };
  const mainSrc = table.get("main.rho");
  const DECLARED = ["f1", "f2"];
  const optsOf = (supply) => ({
    path: "main.rho",
    resolve: resolveFor(table),
    unitFeatures: { declared: DECLARED, enabled: ["f1"] },
    ...(supply !== undefined ? { parsedModules: supply } : {}),
  });
  let p0;
  try {
    p0 = compileProject(mainSrc, optsOf());
  } catch (e) {
    return fail(label, seed, "supply", joined, `baseline compileProject threw: ${e.stack || e}`);
  }
  spanLaw(p0.result.diagnostics, joined, label, seed, "supply");
  if (!p0.result.ok) return fail(label, seed, "supply", joined, `generated supply project rejected: ${p0.result.diagnostics[0]?.message}`);
  const baseline = {
    ok: p0.result.ok,
    wasm: Buffer.from(p0.result.wasm).toString("base64"),
    diags: JSON.stringify(p0.result.diagnostics),
  };
  const sameAs = (pc, what) => {
    if (pc.result.ok !== baseline.ok) fail(label, seed, "supply", joined, `${what}: ok flipped (${baseline.ok} -> ${pc.result.ok})`);
    if (Buffer.from(pc.result.wasm).toString("base64") !== baseline.wasm) fail(label, seed, "supply", joined, `${what}: wasm bytes differ`);
    if (JSON.stringify(pc.result.diagnostics) !== baseline.diags) fail(label, seed, "supply", joined, `${what}: diagnostics differ`);
  };

  // The harvest: the loader's own put calls, then a full replay.
  const harvested = new Map();
  let p1;
  try {
    p1 = compileProject(mainSrc, optsOf({ get: () => undefined, put: (p, e) => harvested.set(p, e) }));
  } catch (e) {
    return fail(label, seed, "supply", joined, `harvest compileProject threw: ${e.stack || e}`);
  }
  familyCounts.supplyReplays++;
  sameAs(p1, "harvest run");
  if (harvested.size === 0) return fail(label, seed, "supply", joined, "the loader recorded no parses into the supply");
  try {
    sameAs(compileProject(mainSrc, optsOf({ get: (p) => harvested.get(p), put: () => {} })), "full replay");
  } catch (e) {
    return fail(label, seed, "supply", joined, `full replay threw: ${e.stack || e}`);
  }
  // A partial replay (one entry): the rest parse fresh, the answer holds.
  const firstKey = [...harvested.keys()][0];
  try {
    sameAs(compileProject(mainSrc, optsOf({ get: (p) => (p === firstKey ? harvested.get(p) : undefined), put: () => {} })), "partial replay");
  } catch (e) {
    return fail(label, seed, "supply", joined, `partial replay threw: ${e.stack || e}`);
  }
  // Hand-built genuine entries: a fresh parse of each file's exact text.
  const hand = new Map();
  for (const [path, text] of harvested) {
    const fresh = parse(text.source, DECLARED);
    hand.set(path, {
      source: text.source,
      ast: fresh.module,
      diagnostics: fresh.diagnostics,
      declaredFeatures: DECLARED,
    });
  }
  try {
    sameAs(compileProject(mainSrc, optsOf({ get: (p) => hand.get(p), put: () => {} })), "hand-built replay");
  } catch (e) {
    return fail(label, seed, "supply", joined, `hand-built replay threw: ${e.stack || e}`);
  }

  // Validation catches: a moved text and a foreign vocabulary must miss.
  const moved = new Map();
  for (const [path, entry] of harvested) {
    moved.set(path, { ...entry, source: entry.source.replace(/\d/, (d) => String((Number(d) + 1) % 10)) });
  }
  try {
    sameAs(compileProject(mainSrc, optsOf({ get: (p) => moved.get(p), put: () => {} })), "moved-text miss");
  } catch (e) {
    return fail(label, seed, "supply", joined, `moved-text replay threw: ${e.stack || e}`);
  }
  const foreignVocab = new Map();
  for (const [path, entry] of harvested) foreignVocab.set(path, { ...entry, declaredFeatures: ["ghost-feature"] });
  try {
    sameAs(compileProject(mainSrc, optsOf({ get: (p) => foreignVocab.get(p), put: () => {} })), "foreign-vocabulary miss");
  } catch (e) {
    return fail(label, seed, "supply", joined, `foreign-vocabulary replay threw: ${e.stack || e}`);
  }

  // The plausible lies: no raw throw, and a produced module runs clean
  // (deterministic and leak-free — runCompiled holds that law). The span
  // law does not bind a lie's own diagnostics — they are host data the
  // loader replays shifted — so only the foreign-AST lie, whose spans the
  // generator kept inside the served text, is span-checked.
  const lie = async (supply, what, spanCheck) => {
    let pc;
    try {
      pc = compileProject(mainSrc, optsOf(supply));
    } catch (e) {
      return fail(label, seed, "supply", joined, `${what} threw: ${e.stack || e}`);
    }
    familyCounts.supplyLies++;
    if (spanCheck) spanLaw(pc.result.diagnostics, joined, label, seed, "supply");
    if (pc.result.ok) await runCompiled(pc.result.wasm, label, seed, "supply", what);
  };
  // A foreign AST recorded under the exact text. The donor must not be
  // longer than the served file, so every span the lie carries stays
  // inside the text the compiler was told it belongs to.
  const donors = [...harvested.values()].map((e) => e.source);
  for (const [path, entry] of harvested) {
    const donor = donors.find((d) => d.length <= entry.source.length && d !== entry.source);
    if (donor === undefined) continue;
    const fresh = parse(donor, DECLARED);
    await lie({ get: (p) => (p === path ? { source: entry.source, ast: fresh.module, diagnostics: fresh.diagnostics } : undefined), put: () => {} }, "foreign-AST entry");
    break;
  }
  // Poisoned diagnostics: a lawful extra, a swapped pair, and spans past
  // the file. The replays must never throw; the lawful extra's shifted
  // span must stay lawful against the composite.
  {
    const entry = [...harvested.values()][0];
    const path = [...harvested.keys()][0];
    const fresh = parse(entry.source, DECLARED);
    const len = entry.source.length;
    const lawful = [...fresh.diagnostics, { severity: "warning", message: "poison lawful", start: 0, end: Math.max(0, len - 1) }];
    await lie({ get: (p) => (p === path ? { source: entry.source, ast: fresh.module, diagnostics: lawful } : undefined), put: () => {} }, "lawful poisoned diagnostics");
    const hostile = [...fresh.diagnostics, { severity: "warning", message: "poison swapped", start: 5, end: 2 }];
    await lie({ get: (p) => (p === path ? { source: entry.source, ast: fresh.module, diagnostics: hostile } : undefined), put: () => {} }, "swapped-span diagnostics");
    const beyond = [...fresh.diagnostics, { severity: "warning", message: "poison beyond", start: len + 40, end: len + 60 }];
    await lie({ get: (p) => (p === path ? { source: entry.source, ast: fresh.module, diagnostics: beyond } : undefined), put: () => {} }, "beyond-file diagnostics");
  }
}

// The new families' activity counters, for the campaign summary: a family
// that stops firing shows up here as a zero line, the way the emission
// rates watch the gen generators.
const familyCounts = {
  manifestAccepted: 0,
  manifestRefused: 0,
  manifestMutated: 0,
  manifestDifferential: 0,
  manifestCompiled: 0,
  surfaceRuns: 0,
  surfaceOomShapes: 0,
  supplyReplays: 0,
  supplyLies: 0,
  routesAccepted: 0,
  routesRefused: 0,
  routesKeywordPins: 0,
  routesGhostRefused: 0,
  routesCompiled: 0,
  routesMutatedMiss: 0,
  routesMutatedRefused: 0,
  fmtgenCases: 0,
  fmtgenParsePins: 0,
  smapMaps: 0,
  smapEntries: 0,
  smapEqualities: 0,
  smapEmbedded: 0,
  smapDeterministic: 0,
  smapSkips: 0,
};

// ---------- failure reporting ----------
let failures = 0;
let ranOk = 0;
let rejected = 0;
let processed = 0;
let mirrorChecked = 0;
// The wide-literal stress draws whose instantiate died in the engine's own
// voice: the boundary answered, legal, counted.
let engineBoundaryHits = 0;
function fail(label, seed, mode, src, why) {
  failures++;
  mkdirSync(failDir, { recursive: true });
  const file = join(failDir, `${mode}-${seed}.rho`);
  writeFileSync(file, typeof src === "string" ? src : JSON.stringify(src, null, 2));
  console.error(`FUZZ FAIL [${mode} seed=${seed} ${label}] ${why}\n  source: ${file}`);
  // FUZZ_FAIL_CAP raises the stop-at cap for a sweep leg that must keep
  // going past already-recorded bug classes (the default stays the
  // historical 10, stopping the campaign as always).
  const failCap = parseInt(process.env.FUZZ_FAIL_CAP || "10", 10);
  if (failures > failCap) {
    console.error("too many failures; stopping");
    // The cap-stop is a red window too: the tally rides the early exit, so
    // the family counts and the seeds consumed survive here as well.
    console.error(`FUZZ TALLY — ${summaryTally()}, ${((Date.now() - t0) / 1000) | 0}s`);
    process.exit(1);
  }
}

// ---------- driver ----------
function arg(name, dflt) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : dflt;
}
const totalSeeds = parseInt(arg("--seeds", "4000"), 10);
const startSeed = parseInt(arg("--start", "1"), 10);
const only = arg("--mode", "all");
const quiet = process.argv.includes("--quiet");
const emitRateN = parseInt(arg("--emit-rate", "0"), 10);
const seconds = parseInt(arg("--seconds", "420"), 10);
// The bounded child's budgets: the per-process resident-memory law is the
// item's 2 GiB, the wall timeout generous enough for any bounded generated
// program yet far under a stuck child's forever. mut keeps its own 1.2 s
// wall (MUT_RUN_MS) — its timeouts are the expected non-terminating mutant.
const runBudgetMib = parseInt(arg("--run-mib", "2048"), 10);
const runWallSeconds = parseFloat(arg("--run-seconds", "30"));
seedLogPath = arg("--log", null);
const sources = collectSources();
if (sources.length === 0) {
  console.error("no .rho sources found for mutation; run from the repo or build first");
}
const t0 = Date.now();

// ---------- emission-rate measurement ----------
// --emit-rate N: generate N gen programs + N multi projects through the real
// generators, count how many carry each tracked surface, and print the rates
// per 1000 — the before/after yardstick for generator-coverage changes. No
// compilation runs here; this measures what the generators EMIT, read back
// from the generated text itself so the yardstick is the same for any
// generator version.
const SURFACE_CHECKS = [
  ['async extern', (s) => /extern "[^"]*" async fn/.test(s)],
  ['await', (s) => /\bawait\b/.test(s.replace(/"(?:[^"\\]|\\.)*"/g, '""').replace(/\/\/[^\n]*/g, ''))],
  ["if let", (s) => /\bif let\b/.test(s)],
  ["else if let", (s) => /\belse if let\b/.test(s)],
  ["while let", (s) => /\bwhile let\b/.test(s)],
  ["labeled while let", (s) => /: while let\b/.test(s)],
  ["? on Result", (s) => /\?/.test(s.replace(/"(?:[^"\\]|\\.)*"/g, '""').replace(/'(?:[^'\\]|\\.)*'/g, "''").replace(/\/\/[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, ""))],
  ["main -> Result", (s) => /fn main\(\) -> Result\[/.test(s)],
  ["Option/Result methods", (s) => /\.(isSome|isNone|isOk|isErr|unwrapOr|mapErr|andThen)\(|\.map\(/.test(s)],
  ["struct update ..base", (s) => /(?:\{|,)\s*\.\.\s*[A-Za-z_]/.test(s)],
  ["base-only ..base", (s) => /\{\s*\.\.\s*[A-Za-z_]/.test(s)],
  ["char as string", (s) => /\bas string\b/.test(s)],
  ["string += char", (s) => /\+=\s*c\d+\s*;/.test(s)],
  ["math.pi/e", (s) => /math\.(?:pi|e)\(\)/.test(s)],
  ["raw C0 in a literal", (s) => /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(s)],
  ["one-line-written if", (s) => /\{\s*[^{}\n]*\s*\}\s*else\s*\{/.test(s)],
  // The cov7 surfaces (finding 2): each names the generator family that
  // emits it, so a family that stops firing shows up here as a zero rate.
  ["slice view", (s) => /\.\.\d+\]/.test(s)],
  ["impl Show for", (s) => /impl Show for/.test(s)],
  ["mut self", (s) => /\(mut self/.test(s)],
  ["impl From", (s) => /impl From\[/.test(s)],
  ["light closure", (s) => /fn\([a-z](?:, [a-z])*\) =>/.test(s)],
  ["indexed field write", (s) => /\[\d+\]\.\w+ = /.test(s)],
  ["punned field", (s) => /\{ \w+, /.test(s)],
  // The cov8 surfaces: format specs in interpolation, the `loop` construct,
  // sort.byCmp, and the new std units' imports from a gen program.
  ["format spec", (s) => /\$\{[^}\n]*:[^}\n]+\}/.test(s)],
  ["loop", (s) => /\bloop \{/.test(s)],
  ["sort.byCmp", (s) => /sort.byCmp\(/.test(s)],
  ["std arrays/iter/text/sort import", (s) => /import "\.\.\/(?:arrays|iter|text|sort)"/.test(s)],
  // The cov9 surfaces: each names the generator family that emits it.
  ["value struct", (s) => /\bvalue struct\b/.test(s)],
  ["fixed array", (s) => /\[\s*[a-zA-Z0-9]+(?:\[[a-zA-Z0-9]+\])?\s*;\s*\d+\s*\]/.test(s)],
  ["dyn through closure", (s) => /fn\([^)]*dyn [A-Z][^)]*\)|: dyn [A-Z][a-zA-Z]* = |\[dyn [A-Z][a-zA-Z]*\]/.test(s)],
  ["method sugar", (s) => /\.\b(?:trim|split|contains|indexOf|padStart|compare|map|filter|sum|count|position|take|drop|fold|maxBy|concat|copyOf|slice)\(/.test(s)],
  ["cross-call slice write", (s) => /fn fill(View|B)\(s: Slice\[[a-z0-9]+\], [a-z]+: (?:byte|i32)\)/.test(s)],
  // The conversion/constant/zip surfaces: each names the generator family
  // that emits it, so a family that stops firing shows up as a zero rate.
  ["as? conversion", (s) => / as\? /.test(s)],
  ["impl TryFrom", (s) => /impl TryFrom\[/.test(s)],
  ["const item", (s) => /^const [A-Z]\w*:/m.test(s)],
  ["comptime const", (s) => /= comptime /.test(s)],
  ["zip for", (s) => /\bfor [a-z]\w*, [a-z]\w* in [^;\n{]+, [^;\n{]+\{/.test(s)],
  // The combination families: each names the generator family that emits
  // it, so a family that stops firing shows up here as a zero rate.
  ["Slice[T] generic helper", (s) => /fn \w+\[[^\]]*\]\([^)]*Slice\[[A-Z]\]/.test(s)],
  ["Slice[dyn Trait] view", (s) => /Slice\[dyn [A-Z]/.test(s)],
  ["cfg threads dual-arm", (s) => s.includes("#[cfg(threads)]") && s.includes("#[cfg(not(threads))]")],
  ["export(worker) mark", (s) => /#\[export\([^)]*worker[^)]*\)\]/.test(s)],
  ["repr(packed) mark", (s) => /#\[repr\(packed\)\]/.test(s)],
  ["match arm block let", (s) => /=> \{[^}]*\b(?:if|while) let\b/.test(s)],
  ["const generic param", (s) => /\[const [A-Z]\w*: (?:i32|i64|byte)\]/.test(s)],
  // The grammar-widening surfaces (the round-3 note's parked pair): each
  // names the generator family that emits it, so a family that stops firing
  // shows up here as a zero rate.
  ["okOr bridge", (s) => /\.okOr\(/.test(s)],
  ["okOr ? lift", (s) => /\.okOr\([^()]*\)\?/.test(s)],
  ["offset window site", (s) => /\[[a-z]\w* \+ [a-z]\w*\]/.test(s.replace(/"(?:[^"\\]|\\.)*"/g, '""').replace(/\/\/[^\n]*/g, ""))],
];
function runEmitRate(n) {
  const genHits = new Map(SURFACE_CHECKS.map(([name]) => [name, 0]));
  for (let k = 0; k < n; k++) {
    const g = genProgram(new R(startSeed + k));
    for (const [name, check] of SURFACE_CHECKS) {
      if (check(g.src)) genHits.set(name, genHits.get(name) + 1);
    }
  }
  const multiChecks = [
    ["cross-unit Option/Result in fields+payloads", (files) => {
      const foreign = files.filter(([name]) => name !== "main.rho").map(([, src]) => src);
      return foreign.length >= 2 && foreign.every((src) => /Option\[|Result\[/.test(src));
    }],
    ["bare+qualified builtin ctors mixed", (files) => {
      const joined = files.map(([, src]) => src).join("\n");
      return /(?<!\.)\b(?:Some|None|Ok|Err)\b/.test(joined) && /(?:Option|Result)\.(?:Some|None|Ok|Err)/.test(joined);
    }],
    // The cov9 surface: a dependency-scoped project, its files keyed by
    // rooted display paths under a vendor tree.
    ["dependency-scoped project", (files) => files.some(([name]) => /\/vendor\/.+\/.+\.rho$/.test(name))],
  ];
  const multiHits = new Map(multiChecks.map(([name]) => [name, 0]));
  for (let k = 0; k < n; k++) {
    const gen = genMulti(new R(1000000 + startSeed + k));
    const files = Array.isArray(gen) ? gen : gen.files;
    for (const [name, check] of multiChecks) {
      if (check(files)) multiHits.set(name, multiHits.get(name) + 1);
    }
  }
  console.log(`emission rates per 1000 programs over ${n} gen seeds (start ${startSeed}):`);
  for (const [name, hits] of genHits) {
    console.log(`  gen   ${((hits * 1000) / n).toFixed(1).padStart(6)}  ${name}  (${hits}/${n})`);
  }
  console.log(`multi projects over ${n} seeds:`);
  for (const [name, hits] of multiHits) {
    console.log(`  multi ${((hits * 1000) / n).toFixed(1).padStart(6)}  ${name}  (${hits}/${n})`);
  }
  process.exit(0);
}
if (emitRateN > 0) runEmitRate(emitRateN);

// ---------- formatter sweep ----------
// --fmt-sweep: run the structural formatter contract (parses, fmt∘fmt
// idempotent, no comment lost, AST equality up to spans) over EVERY corpus
// source unmutated — examples/, demo/ and std/tests. This is the sweep leg
// the campaigns only sample (mut mode formats whatever a mutant left
// parseable); here the whole corpus is the input.
if (process.argv.includes("--fmt-sweep")) {
  const sweep = [];
  const walk = (dir) => {
    let ents;
    try { ents = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".rho")) sweep.push(p);
    }
  };
  walk(join(repo, "examples"));
  walk(join(repo, "demo"));
  walk(join(repo, "packages", "std", "tests"));
  let sweepParse = 0;
  for (const p of sweep) {
    let src;
    try { src = readFileSync(p, "utf8"); } catch { continue; }
    try {
      if (checkFormatter(src, p, 0, "fmt-sweep") !== null) sweepParse++;
    } catch (e) {
      fail(p, 0, "fmt-sweep", src, `formatter threw: ${e.stack || e}`);
    }
  }
  console.log(`FMT SWEEP ${failures === 0 ? "OK" : "FAILED"} — ${sweep.length} sources, ${sweepParse} parsed and contract-checked, ${failures} failure(s), ${((Date.now() - t0) / 1000) | 0}s`);
  process.exit(failures === 0 ? 0 : 1);
}

// The watchdog gate: every executable generated program runs under the
// memory watchdog, so a run without it would be an unbounded run — refused
// outright, never fallen back to.
const memwatchPath = memwatchScript();
if (memwatchPath === null || !existsSync(memwatchPath)) {
  console.error(`fuzz: the memory watchdog is missing (${memwatchPath === null ? join(here, "memwatch.py") + " — the repo default" : memwatchPath}).`);
  console.error("  Generated programs must run under a bounded child, never in this process unbounded — land tools/memwatch.py or point RHO_MEMWATCH at the runner.");
  process.exit(125);
}

outer:
for (let k = 0; k < totalSeeds; k++) {
  if (Date.now() - t0 > seconds * 1000) {
    console.log(`time budget (${seconds}s) reached after ${k} seeds`);
    break;
  }
  const seed = startSeed + k;
  const r = new R(seed);
  const mode = (() => {
    if (only !== "all") return only;
    const w = r.f();
    if (w < 0.15) return "gen";
    if (w < 0.33) return "expr";
    if (w < 0.51) return "mut";
    if (w < 0.58) return "stress";
    if (w < 0.67) return "multi";
    if (w < 0.73) return "extern";
    if (w < 0.77) return "inflate";
    if (w < 0.82) return "async";
    if (w < 0.88) return "surface";
    if (w < 0.93) return "manifest";
    if (w < 0.96) return "supply";
    if (w < 0.98) return "routes";
    if (w < 0.995) return "fmtgen";
    return "smap";
  })();
  const label = `seed=${seed}`;
  if (!quiet && k % 500 === 0) console.log(`  ... ${k}/${totalSeeds} (${((Date.now() - t0) / 1000) | 0}s)`);
  // The resume boundary: logged before the generated program is entered, so
  // an interrupted window (or a supervisor restarting one) resumes after
  // this seed — the failing draw is never re-run.
  seedStarted(seed, mode);
  processed++;
  try {
    await fuzzSeed(r, seed, mode, label);
  } catch (e) {
    // A compiler throw IS a fuzz failure; the per-mode handlers dump the
    // source themselves, so here the seed alone identifies the case.
    fail(label, seed, mode, "(see mode dump or regenerate)", `uncaught compiler throw: ${e.stack || e}`);
  }
}

async function fuzzSeed(r, seed, mode, label) {
  if (mode === "manifest") {
    try {
      await fuzzManifest(r, seed, label);
    } catch (e) {
      fail(label, seed, mode, "(see mode dump)", `manifest family threw: ${e.stack || e}`);
    }
    return;
  }
  if (mode === "routes") {
    try {
      await fuzzRoutes(r, seed, label);
    } catch (e) {
      fail(label, seed, mode, "(see mode dump)", `routes family threw: ${e.stack || e}`);
    }
    return;
  }
  if (mode === "fmtgen") {
    try {
      fuzzFmtgen(r, seed, label);
    } catch (e) {
      fail(label, seed, mode, "(see mode dump)", `fmtgen family threw: ${e.stack || e}`);
    }
    return;
  }
  if (mode === "smap") {
    try {
      await fuzzSmap(r, seed, label);
    } catch (e) {
      fail(label, seed, mode, "(see mode dump)", `smap family threw: ${e.stack || e}`);
    }
    return;
  }
  if (mode === "surface") {
    try {
      await fuzzSurface(r, seed, label);
    } catch (e) {
      fail(label, seed, mode, "(see mode dump)", `surface family threw: ${e.stack || e}`);
    }
    return;
  }
  if (mode === "supply") {
    try {
      await fuzzSupply(r, seed, label);
    } catch (e) {
      fail(label, seed, mode, "(see mode dump)", `supply family threw: ${e.stack || e}`);
    }
    return;
  }
  if (mode === "expr") {
    // The oracle expression is fully literal; the generator knows its value,
    // but the runner only asserts determinism + leak-freedom — the exact
    // value check would need the generator to thread `expected` through, so
    // expr mode's miscompile detection comes from the JS-computed fold below.
    const e = genI32ExprSafe(r, 3);
    const src = `fn main() -> i32 {\n  return ${e.s};\n}\n`;
    const c = compile(src);
    spanLaw(c.diagnostics, src, `expr@${seed}`, seed, "expr");
    if (!c.ok) { fail(`expr@${seed}`, seed, "expr", src, `oracle program rejected: ${c.diagnostics[0]?.message}`); return; }
    // The run executes in the bounded child like every other generated
    // program; the oracle value check rides the verdict here.
    const out = await guardedRun(c.wasm, { rounds: 1 }, { label: `expr@${seed}`, seed, mode: "expr", src });
    if (out.quarantined) return; // the record owns the seed's verdict
    if (out.failed) { fail(`expr@${seed}`, seed, "expr", src, `bounded run failed: ${out.failed}`); return; }
    const v = out.verdict;
    if (v.kind !== "ok") throw verdictThrow(v);
    const first = v.results[0];
    const want = BigInt(e.v);
    if (BigInt(first.ret) !== want) {
      fail(`expr@${seed}`, seed, "expr", src, `miscompile: main()=${first.ret}, oracle=${want}`);
    }
    if (first.live !== 0) {
      fail(`expr@${seed}`, seed, "expr", src, `leaked ${first.live}`);
    }
    // The exact-value program is the cheapest semantic-oracle input there
    // is: the formatted text must return the same oracle value.
    const res = checkFormatter(src, `expr@${seed}`, seed, "expr");
    await checkFormatterSemantics(res, src, `expr@${seed}`, seed, "expr", { out: first.out, ret: first.ret }, undefined);
  } else if (mode === "gen") {
    const g = genProgram(r);
    await fuzzOne(r, seed, "gen", g.src, label, undefined, g);
  } else if (mode === "mut") {
    const base = r.pick(sources);
    let src = base;
    const rounds = r.int(1, 4);
    for (let i = 0; i < rounds; i++) src = mutate(r, src);
    await fuzzOne(r, seed, "mut", src, label);
  } else if (mode === "stress") {
    const drawn = genStress(r);
    // The generator kind rides the meta, so a quarantine record names it
    // alongside the seed and mode.
    const meta = { ...(drawn.meta ?? {}), genKind: drawn.genKind };
    await fuzzOne(r, seed, "stress", drawn.src, label, undefined, meta);
  } else if (mode === "multi") {
    const gen = genMulti(r);
    const files = Array.isArray(gen) ? gen : gen.files;
    const expect = Array.isArray(gen) ? undefined : gen.expect;
    const table = new Map(files);
    // The std-units project imports the new std units by bare name; the
    // resolver serves them from the repo's std sources, exactly like the
    // gen mode's stdResolver and the inflate drivers do.
    const stdTable = gen.stdUnits !== undefined
      ? new Map(
          gen.stdUnits.flatMap((u) => {
            // The module law's two shapes: a file module keyed by its name,
            // a directory module keyed by its entry probe, answered whole.
            const unitFile = join(repo, "packages", "std", "src", `${u}.rho`);
            if (existsSync(unitFile)) return [[`${u}.rho`, readFileSync(unitFile, "utf8")]];
            const unitDir = join(repo, "packages", "std", "src", u);
            const files = [
              join(unitDir, "mod.rho"),
              ...readdirSync(unitDir)
                .filter((n) => n.endsWith(".rho") && n !== "mod.rho" && !n.endsWith(".test.rho"))
                .sort()
                .map((n) => join(unitDir, n)),
            ].map((f) => ({ path: f.slice(join(repo, "packages", "std", "src").length + 1), source: readFileSync(f, "utf8") }));
            return [[`${u}/mod.rho`, { entry: `${u}/mod.rho`, files }]];
          }),
        )
      : null;
    // The dependency-scoped project's files are keyed by rooted display
    // paths and compile with the scopes the generator built; the resolver
    // plays the disk the way the CLI's does.
    const depProject = gen.scopes !== undefined;
    const mainPath = depProject ? gen.mainPath : "main.rho";
    const root = table.get(mainPath);
    const resolveFor = (t) => depProject
      ? depResolver(t)
      : (p) => {
        const asWritten = p.replace(/^\.\.?\//, "");
        return t.get(asWritten) ?? (stdTable !== null ? stdTable.get(asWritten) ?? null : null);
      };
    try {
      const pc = compileProject(root, {
        path: mainPath,
        resolve: resolveFor(table),
        ...(depProject ? { scopes: gen.scopes } : {}),
      });
      const res = pc.result;
      if (res.ok) {
        const orig = await runCompiled(res.wasm, label, seed, "multi", files.map((f) => f[0]).join(", "));
        if (orig !== null && expect !== undefined && BigInt(orig.ret) !== BigInt(expect)) {
          fail(label, seed, "multi", files.map((f) => f[1]).join("\n---\n"), `miscompile: main()=${orig.ret}, mirror=${expect}`);
        }
        // The whole project goes through the formatter: every file must
        // satisfy the structural contract, and when formatting changed any
        // file, the reformatted project must compile and behave identically.
        let changed = false;
        const fmtTable = new Map();
        for (const [name, src] of files) {
          const fres = checkFormatter(src, label, seed, "multi");
          if (fres === null) {
            fmtTable.set(name, src);
            continue;
          }
          if (fres.text !== src) changed = true;
          fmtTable.set(name, fres.text);
        }
        if (orig === null) {
          fmtSemSkipped++;
          fmtSkip.noRunnableMain++;
        } else if (!changed) {
          fmtSemSkipped++;
          fmtSkip.unchanged++;
        } else {
          const fpc = compileProject(fmtTable.get(mainPath), {
            path: mainPath,
            resolve: resolveFor(fmtTable),
            ...(depProject ? { scopes: gen.scopes } : {}),
          });
          spanLaw(fpc.result.diagnostics, files.map((f) => f[1]).join("\n---\n"), label, seed, "multi");
          if (!fpc.result.ok) {
            fail(label, seed, "multi", files.map((f) => f[1]).join("\n---\n"), `formatted project must compile: ${fpc.result.diagnostics[0]?.message}`);
          } else if (orig === null && wasQuarantined(seed)) {
            // The original's quarantine owns the seed's verdict: the
            // formatted text compiles the same program, so re-running it
            // would only re-cross the same budget.
            fmtSemSkipped++;
            fmtSkip.quarantined++;
          } else {
            const frun = await runCompiled(fpc.result.wasm, label, seed, "multi", files.map((f) => f[0]).join(", "));
            if (frun === null) {
              if (wasQuarantined(seed)) {
                fmtSemSkipped++;
                fmtSkip.quarantined++;
              } else {
                fail(label, seed, "multi", files.map((f) => f[1]).join("\n---\n"), "formatted project exits where the original did not");
              }
            } else {
              if (frun.out !== orig.out) fail(label, seed, "multi", files.map((f) => f[1]).join("\n---\n"), `formatter changed behavior (multi): stdout ${JSON.stringify(orig.out)} -> ${JSON.stringify(frun.out)}`);
              if (!typeEq(frun.ret, orig.ret)) fail(label, seed, "multi", files.map((f) => f[1]).join("\n---\n"), `formatter changed behavior (multi): main() ${orig.ret} -> ${frun.ret}`);
              fmtSemCompared++;
            }
          }
        }
      } else {
        // A project carrying a mirror must compile: a rejection here is a
        // generator bug (the shape was meant to be valid), never a clean
        // reject — only the expect-less ambiguity probes are meant to
        // refuse. Without this pin a rejected project would pass silently.
        if (expect !== undefined) {
          fail(label, seed, "multi", files.map((f) => f[0]).join(", "), `mirrored project rejected: ${res.diagnostics[0]?.message}`);
        }
        spanLaw(res.diagnostics, files.map((f) => f.join("\n")).join("\n---\n"), label, seed, "multi");
      }
    } catch (e) {
      fail(label, seed, "multi", files.map((f) => f[1]).join("\n---\n"), `compileProject threw: ${e.stack || e}`);
    }
  } else if (mode === "async") {
    const gen = genAsyncProgram(r);
    let c;
    try {
      c = compile(gen.src);
    } catch (e) {
      return fail(label, seed, mode, gen.src, `compiler threw: ${e.stack || e}`);
    }
    spanLaw(c.diagnostics, gen.src, label, seed, mode);
    if (!c.ok) {
      rejected++;
      return fail(label, seed, mode, gen.src, `generated program rejected: ${c.diagnostics[0]?.message}`);
    }
    let fres = null;
    try {
      fres = checkFormatter(gen.src, label, seed, mode);
    } catch (e) {
      fail(label, seed, mode, gen.src, `formatter threw: ${e.stack || e}`);
    }
    void fres;
    const run = await runAsyncCompiled(c.wasm, label, seed, gen.src);
    if (run !== null && run.out !== gen.expectOut) {
      fail(label, seed, mode, gen.src, `misordered stdout: ${JSON.stringify(run.out)}, mirror=${JSON.stringify(gen.expectOut)}`);
    }
  } else if (mode === "extern") {
    const gen = genExternProgram(r);
    await fuzzOne(r, seed, "extern", gen.src, label, gen.envSpecs);
  } else if (mode === "inflate") {
    const gen = genInflateCase(r);
    // The driver imports the std units through a virtual file map: the
    // case file sits at "case.rho" and its "../<unit>.rho" spellings, and
    // the units' own sibling imports (inflate -> bytesio/hash, hash ->
    // hex/text), answer the repo's std sources.
    // The unit map carries both key forms the stripped spellings land on
    // (`<stem>` and `<stem>.rho`) and both module shapes (inflate lives in
    // @rho-libs/binary as a directory module; the rest are std units).
    const units = new Map();
    for (const u of ["inflate", "bytesio", "hash", "base64", "hex", "text"]) {
      const text = u === "inflate"
        ? unitComposite(join(repo, "packages", "rho-libs", "binary", "src"), u)
        : unitComposite(join(repo, "packages", "std", "src"), u);
      units.set(`${u}.rho`, text);
      units.set(u, text);
    }
    const pc = compileProject(gen.src, {
      path: "case.rho",
      resolve: (p) => units.get(p.replace(/^.*\//, "")) ?? null,
    });
    spanLaw(pc.result.diagnostics, gen.src, label, seed, "inflate");
    if (!pc.result.ok) {
      fail(label, seed, "inflate", gen.src, `driver rejected: ${pc.result.diagnostics[0]?.message}`);
      return;
    }
    if (!pc.result.rcVerify?.ok) {
      fail(label, seed, "inflate", gen.src, "rc balance verification failed");
      return;
    }
    let run = null;
    try {
      run = await runCompiled(pc.result.wasm, label, seed, "inflate", gen.src);
    } catch (e) {
      // The unit's own law: no input traps. A throw out of main() on a
      // damaged stream is exactly the bug class this mode exists to find.
      fail(label, seed, "inflate", gen.src, `inflate trapped on a damaged stream: ${String(e).slice(0, 120)}`);
      return;
    }
    if (run === null) {
      // A quarantined seed's verdict is the record's; the driver never
      // re-enters the program the watchdog killed.
      if (wasQuarantined(seed)) return;
      fail(label, seed, "inflate", gen.src, "driver produced no run");
      return;
    }
    checkInflateLine(run.out.trim(), gen.buf, gen.wrapper, label, seed, gen.src);
    // The structural formatter contract still covers the generated source
    // (checkFormatter runs the AST-equality oracle itself). It is emitted
    // canonical, so the usual outcome is an unchanged skip; if the printer
    // ever rewraps the text, that text must compile and behave identically.
    try {
      const res = checkFormatter(gen.src, label, seed, "inflate");
      if (res === null) {
        fmtSemSkipped++;
        fmtSkip.noRunnableMain++;
      } else if (res.text === gen.src) {
        fmtSemSkipped++;
        fmtSkip.unchanged++;
      } else {
        const fpc = compileProject(res.text, {
          path: "case.rho",
          resolve: (p) => units.get(p.replace(/^.*\//, "")) ?? null,
        });
        spanLaw(fpc.result.diagnostics, res.text, label, seed, "inflate");
        if (!fpc.result.ok) {
          fail(label, seed, "inflate", gen.src, `formatted driver must compile: ${fpc.result.diagnostics[0]?.message}`);
        } else if (wasQuarantined(seed)) {
          // The original's quarantine owns the seed's verdict; the formatted
          // driver compiles the same program, so re-running it would only
          // re-cross the same budget.
          fmtSemSkipped++;
          fmtSkip.quarantined++;
        } else {
          // The formatted driver's run executes in the bounded child like
          // every other run; the unit's own law (no input traps) rides the
          // verdicts the same way the original run's does.
          const frun = await guardedRun(fpc.result.wasm, { rounds: 1 }, { label, seed, mode: "inflate", src: res.text });
          if (frun.quarantined) {
            fmtSemSkipped++;
            fmtSkip.quarantined++;
          } else if (frun.failed) {
            fail(label, seed, "inflate", gen.src, `formatter threw: ${frun.failed}`);
          } else if (frun.verdict.kind !== "ok") {
            // The run's own throw propagates as the in-thread rerun's did —
            // the driver's formatter-threw catch owns it.
            throw verdictThrow(frun.verdict);
          } else {
            const fout = frun.verdict.results[0].out;
            if (fout !== run.out) fail(label, seed, "inflate", gen.src, `formatter changed behavior: ${JSON.stringify(run.out)} -> ${JSON.stringify(fout)}`);
            fmtSemCompared++;
          }
        }
      }
    } catch (e) {
      fail(label, seed, "inflate", gen.src, `formatter threw: ${e.stack || e}`);
    }
  }
}

// The window's tally, built from the live counters so both summary paths —
// and the fail-cap's early stop — print the same figures. A red window must
// carry the per-family counts and the seeds-consumed count exactly as a
// green one does: the campaign's authoritative family numbers ride the
// window's own summary, and a post-cure replay is compared like-for-like
// against the red window's tally, not reconstructed from its fail dumps.
// A quarantined seed is a finding to preserve, never an ordinary trap or a
// legal engine boundary: every breach prints its own line, lands its record
// in tools/fuzz-quarantine/, and is named in the summary. The window's exit
// status stays tied to the compiler's verdicts — a quarantine means the
// containment worked, the record holds the evidence, and a resuming
// supervisor moves past the last started seed; reding every ordinary
// full-mix window on a contained, separately-tracked engine class would
// hide the compiler's own failures behind the watchdog.
function quarantineTally() {
  return quarantined === 0
    ? ""
    : `, ${quarantined} quarantined (memory ${quarantineReasons.memory ?? 0}, timeout ${quarantineReasons.timeout ?? 0})`;
}
function summaryTally() {
  const fmtSummary = `formatter: ${fmtChecked} structural, semantic oracle ${fmtSemCompared} compared / ${fmtSemSkipped} skipped (unchanged ${fmtSkip.unchanged}, no runnable main ${fmtSkip.noRunnableMain}, worker-isolated ${fmtSkip.workerIsolated}, multi-file ${fmtSkip.multiFile}, quarantined ${fmtSkip.quarantined})`;
  const familySummary = `families: manifest ${familyCounts.manifestAccepted} accepted / ${familyCounts.manifestRefused} refused (${familyCounts.manifestMutated} mutated, ${familyCounts.manifestDifferential} differential, ${familyCounts.manifestCompiled} compiled), surface ${familyCounts.surfaceRuns} runs + ${familyCounts.surfaceOomShapes} oom shapes, supply ${familyCounts.supplyReplays} replays + ${familyCounts.supplyLies} lies, routes ${familyCounts.routesAccepted} accepted / ${familyCounts.routesRefused} refused (${familyCounts.routesKeywordPins} keyword pins, ${familyCounts.routesGhostRefused} ghost refusals, ${familyCounts.routesCompiled} compiled, ${familyCounts.routesMutatedMiss} mutated entry misses, ${familyCounts.routesMutatedRefused} mutated refusals), fmtgen ${familyCounts.fmtgenCases} cases + ${familyCounts.fmtgenParsePins} parse pins, smap ${familyCounts.smapMaps} maps / ${familyCounts.smapEntries} entries (${familyCounts.smapEqualities} file-set equalities, ${familyCounts.smapEmbedded} embedded decodes, ${familyCounts.smapDeterministic} determinism pins, ${familyCounts.smapSkips} skips)`;
  const trapNames = { 1: "OOB", 2: "OOM", 3: "DIV", 4: "DEPTH", 5: "ASSERT" };
  const trappedTotal = Object.values(runTrapped).reduce((a, b) => a + b, 0);
  const trapSummary = trappedTotal === 0
    ? ""
    : `, ${trappedTotal} trapped runs abandoned (${Object.entries(runTrapped).map(([k, v]) => `${trapNames[k] ?? "?"}=${v}`).join(" ")})`;
  return `${processed} seeds, ${ranOk} programs executed, ${rejected} cleanly rejected, ${mirrorChecked} mirror-checked, ${runExceeded} non-terminating runs abandoned, ${engineBoundaryHits} engine-boundary refusals${trapSummary}${quarantineTally()}, ${fmtSummary}, ${familySummary}`;
}
console.log(failures === 0
  ? `FUZZ OK — ${summaryTally()}, ${((Date.now() - t0) / 1000) | 0}s`
  : `FUZZ FAILED — ${failures} failure(s); see ${failDir}${quarantineTally()}\nFUZZ TALLY — ${summaryTally()}, ${((Date.now() - t0) / 1000) | 0}s`);
process.exit(failures === 0 ? 0 : 1);
