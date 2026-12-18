# Review: the 2026-12-18 landings and the repository layout

**Scope.** The 58 commits between `4340687e` and `4fd13f76` (179 files, +32,774 −1,283),
plus two more that landed while this review ran (`d5dd673f` std/color, `0b629ec9` the
interpspec follow-ups). **Method.** `pnpm build`, the compiler/cli/lsp suites re-timed
(Apple M4 Pro, Node 26.15, quiet machine, after the build), the first-hour survey's
probe programs re-run through the real `rho check`/`rho run`, and a survey of the
tracked tree (`git ls-files`, reference counts by path). Nothing in the repository was
modified by this review; the working tree was clean when it ended.

Repo law says documentation is English, so this file is too.

---

## 1. The landings

### 1.1 Health

| Check | Result |
| --- | --- |
| `pnpm build` | green, 8.5 s |
| `@play-rho/compiler` | 3452 / 3452 green, 201 s |
| `@play-rho/cli` | green, 18 s |
| `@play-rho/lsp` | 511 / 511 green, 2 s |
| `node --test tools/*.test.mjs` | not re-run in full (see 1.3 c) |

### 1.2 What the survey asked for, and what landed

| Row | Asked | State | Evidence |
| --- | --- | --- | --- |
| first-hour 1 / showcase 2 | `return` inside a match arm | **landed** — both `0 => return 9,` and `0 => { return 9; }` compile in expression position | `sugar2` (`2e8da31c`) |
| showcase 3 | `loop` with divergence | **landed** | `sugar2` |
| showcase 4 | top-level `const` | **landed** | `sugar2` |
| first-hour 2 | closure parameter inference | **half landed** — see 1.3 a | `errgo` (`c27b3cc3`) |
| first-hour 5 | `Array` `map`/`filter` | **landed as `std/iter`** free functions (`iter::map`, `filter`, `fold`, `any`, …) | `stditer` (`ddd1b1dd`) |
| §6 Formatting / §14 | printing user types | **landed as the `Show` trait**, default impls in source shape, user `impl Show` overrides; the output matches the sketch byte for byte: `P { x: 1, y: 2 }`, `[1, 2, 3]`, `B(3, "s")`, `(1, "a")`, `Some(1) None`, `["a", "b"]` (nested strings quoted), `{"k": 1}` | `showtrait` (`896302a4`) |
| production-readiness 7 | `mut self` | **landed** — `fn bump(mut self)` with a borrowed receiver | `mutself2` (`f1504af2`) |
| showcase 5 | single-line `if` | **landed** (preserved within budget) | `fmtprint` (`ffef4cdd`) |
| showcase 7, 8 | `char` predicates, `fmt::fixed` | **landed** (`std/text` 1.5.0, `std/fmt` 1.2.0) | `stdergo` (`5646083e`) |

Beyond the survey: field punning (`P { x, y }`), `?` with `From`, variants as
constructors, mutual tail calls as loops, format specs in interpolation
(`${v:+8.2}`), `std/font`, `std/image` 1.1.0 alpha, `std/arrays`, `std/color`, the
imgkit showcase, the live `/bench` page, doc-comment examples. All of the probes
below compiled and ran on the first try.

### 1.3 Open findings

**a. The light closure refuses at exactly the sites the survey named.** `errgo`
shipped `fn(x) => expr`, but the expected function type does not reach it on the
builtin collection-method path or at a generic call site:

```rho
parse::parseI32("42").mapErr(fn(e) => "bad")        // E0207
iter::map([1, 2, 3], fn(x) => x * 2)                 // E0207
sort::sortBy([3, 1, 2], fn(x, y) => x < y)           // E0207
```

```
error[E0207]: a '=>' closure takes its parameter types from the expected fn type —
annotate the parameter's fn type (no inference for untyped closures yet)
```

The message is honest, and `let f: (i32) -> i32 = fn(x) => x * 2;` is the way out —
but `mapErr` and `iter::map` are where a newcomer writes a first closure. The parser
wall of first-hour row 2 is gone; the inference wall remains. **Suggested row:** thread
the expected fn type through the builtin collection-method path, and at a generic call
site infer the result parameter from the closure body (or from a later use). Size S–M.

**b. `rho fmt --check` still prints the hunk body shifted.** `packages/cli/src/diff.ts:139-141`
seeds `oldSeen`/`newSeen` at 0 instead of at the lines consumed before the hunk's
`start`; no pin with a change below line 3 was added. Repro and fix are in the
first-hour survey, row 3. Size S.

**c. The stated test budget is still wrong, and three pins own the compiler suite.**
`AGENTS.md:16` still says `pnpm build && pnpm test` "should finish well under a minute".
Measured today: the compiler suite 201 s, of which three compile-scaling pins in
`packages/compiler/test/stack-safety.test.ts:153,193,214` are 195 s, 97 s and 95 s
(yesterday 302/176/124 s — faster, still ~390 CPU-s in three tests; the next slowest
is 15 s). The `tools/` suite was not re-run; yesterday it had not finished after
12 minutes (headless-Chrome legs, 188 processes alive). CI gives `pnpm test`
15 minutes, so the Chrome-skips-on-CI path is what keeps it green. **Suggested:** state
the real budget, print a progress line per file, split the Chrome and soak legs behind
`pnpm test:browser` / `pnpm test:soak`.

**d. `std` grew a compat-alias layer before it has a single external user.**
`sort::concat`/`slice`/`copyOf` now delegate to `arrays::*` ("the alias keeps every
`sort::slice` caller compiling unchanged"), `iter::reverse` sits beside
`sort::reverse`, `regex::split`/`replaceAll` beside `text::*`. Same-name functions
across units (`parse` in json/csv/ini, `encode`/`decode` in base64/hex, `errMsg` in
six units) are fine when module-qualified; the *delegating duplicates* are the smell:
they teach two spellings, and after `npm publish` they become API. **Suggested:** pick
one home per function before publication; delete the aliases in the same commit.

---

## 2. The repository layout

> **Executed note (2026-12-18, branch `lane-layout1`).** Steps 1-3 below are done
> on this branch: the 555 scratch files are archived on `backup/lab-scratch-2026-12`
> (branch point `ec75d7b3`, notes carry provenance lines), the hidden probe harnesses
> moved into `tools/` (`tools/claimcheck.mjs`, `tools/fuzz.mjs`, `tools/wasi-app/`,
> ...), the stale visible archive moved to `lab/probes-archive/`, the benchmark
> runner is now `lab/bench-run.mjs`, and the benchmark trio moved to
> `lab/kernels/bench/`. The tables in 2.1-2.2 and the reference counts in 2.5 are
> the pre-move survey, left as measured: path strings below that name the old homes
> are historical citations of that survey, and every live reference was updated
> with the moves. Steps 4-6 (demo/demos, examples project dirs, tools test
> relocation) are still open.

### 2.1 The numbers

| Fact | Value |
| --- | --- |
| tracked files | 1,428 |
| … under `lab/scratch/` | **555 (39%)** — `coalesce/` alone is 450, including two compiled `dist-*/src` trees (`.js` + `.d.ts` + maps); `git check-ignore` confirms `dist-nocoal/` is tracked, the `dist/` rule does not match it |
| places rho programs live | 9: `examples/`, `demo/`, `demos/`, `showcase/`, `packages/site/interop-demo/`, `lab/kernels/`, `probes/rho/` (34), `.probe/wasi-app/`, `std/tests/` (56 drivers) |
| places benchmark code lives | 3: `bench/run.mjs` (a top-level directory with one file), `examples/bench/`, `lab/kernels/` — plus `demo/bench-*.rho` |
| `tools/` entries | 33 = 24 `*.test.mjs` + 8 scripts + 1 `.d.ts` |
| `CHANGELOG.md` | 5,152 lines / 360 KB (zh mirror 3,942 lines) — larger than the spec (2,045) and README (1,361) together; ~700 lines in one day |

Tracked `.rho` files per location: `std` 99, `examples` 80, `probes` 42,
`lab/scratch` 26, `showcase` 19, `demo` 16, `lab/kernels` 5, `demos` 5,
`packages/site` 3, `examples/geometry` 3, `examples/bench` 3, `examples/78-errgo` 3,
`examples/odds` 2, `examples/library` 2, `.probe` 2.

### 2.2 What is wrong, ranked

| # | Problem | Evidence | Suggestion |
| --- | --- | --- | --- |
| 1 | **`lab/scratch/` is tracked** | 555 files; compiled artifacts; `lab/notes/*.md` cite scratch paths as the harness behind a number | Reproducibility is what a tag is for: move the whole directory to a `backup/lab-scratch-2026-12` branch and keep `lab/notes`, `lab/results`, `lab/kernels`, `lab/rust`. −39% of the tracked files; `grep` and `git log` lose the noise |
| 2 | **`.probe/` (live tooling, hidden) vs `probes/` (stale archive, visible) — backwards** | `.probe/claimcheck.mjs` and `fuzz.mjs` are named in AGENTS.md, `tools/release-gate.mjs`, `tools/coverage.mjs` and CI; `probes/` is cited only by compiler source comments as perf attribution | `.probe/` → `tools/` (claimcheck *is* a release gate); `probes/` → `lab/probes-archive/` or the same backup branch |
| 3 | **`demo/` and `demos/` side by side** | `demos/README.md` defines `demos/` as "the tier above `demo/`", but `demo/js-caller` is already "the one entry that is not a stdin→stdout tool" by its own README — a `demos/` citizen by birth; four loose files sit at `demo/`'s root (`bench-build.rho`, `bench-json.rho`, `json.test.rho`, `main.rho`) | One `demo/`, subdirectories by kind: `demo/tools/` (stdin→stdout: csvjson, initool, rholex, json), `demo/interop/` (js-caller, npm-interop). Two directories one letter apart are a trap for every `ls`, path and doc link |
| 4 | **Example programs have nine homes** | the table in 2.1 | A three-tier rule, and names that say it: `examples/` (tutorial, one numbered file each), `showcase/` (large programs: mathpaper, imgkit, plus today's demo tools), `lab/` (kernels and measurement programs — absorb `probes/rho/` and the bench programs). `packages/site/interop-demo` is a site fixture: move it under `packages/site/test/fixtures/` so its name says so |
| 5 | **`examples/` is inconsistent with itself** | 80 flat numbered files; then `78-errgo/` is a numbered *directory* (a `rho.toml` project), `geometry/` and `library/` are unnumbered project directories, plus `bench/` and `odds/` | Rule: a number means one file; multi-file examples go to `examples/projects/<name>/` or `showcase/`; `examples/bench/` folds into `lab/kernels/`. Do **not** renumber — the README, the site and the bench read the numbers and tests pin them |
| 6 | **`bench/` is a one-file top-level directory** | `bench/run.mjs` is the runner; the programs are in `examples/bench/`; the real three-language kernel suite is `lab/kernels/` | The runner is a measurement harness: fold it into `lab/`; delete `examples/bench/` in favour of `lab/kernels/` |
| 7 | **`tools/` is a flat bag** | release gates, coverage, the `std/font` code generators (`mkfont.mjs`, `fontoracle.mjs`), a Safari driver, and tests for `demo/`, `std/`, `examples/`, `README.md`, `lab/` and the site, all in one glob | `tools/` keeps only cross-cutting harnesses (`release-gate`, `coverage`, `claimcheck`, `fuzz`, the browser driver, the examples driver); tests move next to what they test (`demo/*/test`, `showcase/*/test`, `lab/test`); generators go next to their unit (`std/font/tools/`). The Chrome and soak legs move behind `pnpm test:browser` / `pnpm test:soak`, which also makes the budget in 1.3 c true |
| 8 | **The documentation is inverted** (not a directory, still structure) | `CHANGELOG.md` is a 5,152-line implementation diary with a 3,942-line zh twin pinned by `twin-drift`, so every entry costs double and the file dwarfs the spec | The changelog keeps one user-facing paragraph per landing ("what changed for me"); the narratives already live in the commit messages — move the long form to `lab/notes/landings/<date>.md` if it must be kept. The single biggest readability lever in the repository |
| 9 | `std/` is 40 flat units | right shape for a flat library, but the recent units expose seams: `sort`/`arrays`/`iter`, `text`/`regex`, and a five-unit graphics stack (`image`, `color`, `geom`, `svg`, `font`) | Not urgent — settle one home per function before publication (1.3 d); consider a documented grouping on the site before considering directories |
| 10 | small things | `spec/release-gates.md` is process documentation inside the spec; `.zcode/` is an untracked local tool directory | process docs → `docs/`; add `.zcode/` to `.git/info/exclude` |

### 2.3 What is right, and should not move

- `packages/` — seven packages in a plain pnpm workspace; the only noise is the
  site's fixture directory (row 4).
- `std/` as flat units with `std/tests/*_api.rho` drivers.
- The `examples/*.rho` numbering convention: it is load-bearing (README, site, bench,
  `tools/examples.test.mjs`). Change where new examples go, never the numbers.
- `spec/` as the language's own documents; `lab/notes` as the measurement record —
  both are the right idea, only their neighbours are the problem.

### 2.4 Target shape

```
rho/
  packages/     the toolchain (unchanged)
  std/          the library (shape unchanged)
  examples/     tutorial: one numbered file each; projects/ for multi-file ones
  showcase/     large programs: mathpaper, imgkit, today's demo tools
  lab/          measurement: kernels/ notes/ results/ rust/ + the bench runner
  tools/        cross-cutting harnesses only
  spec/         the language: overview, style, versions
  docs/         non-spec documents: release gates, contributing
  CHANGELOG.md  user-facing, short
```

### 2.5 How to do it

Mechanical `git mv` commits, history preserved, each carrying its own path updates.
Reference counts (files mentioning the path, excluding the directories themselves and
`node_modules`): `.probe/` 38, `demo/` 35, `lab/scratch` 10, `bench/run` 8,
`probes/` 8, `examples/bench` 8, `demos/` 2.

Suggested order, cheapest and safest first:

1. `lab/scratch` → backup branch (10 references, all in `lab/notes`).
2. `.probe/` → `tools/`, `probes/` → archive (38 + 8; AGENTS.md, CI, the release
   gate, coverage).
3. `bench/run.mjs` → `lab/`, `examples/bench/` → `lab/kernels/` (8 + 8).
4. `demo/` + `demos/` → one `demo/` with `tools/` and `interop/` (35 + 2; README,
   site links, `tools/*.test.mjs` paths).
5. `examples/` project directories and `packages/site/interop-demo` (README, site).
6. `tools/` test relocation and the `test:browser` / `test:soak` split, together
   with the AGENTS.md budget line (1.3 c).

Steps 1–3 are near-zero risk and remove 40% of the tracked files plus the hidden
directory; steps 4–6 touch README and site links and are best done as one landing.

---

## Appendix: the probes

Run from a scratch directory against `packages/cli/dist/cli.js` after `pnpm build`.

```rho
// 1.3 a — all three refuse with E0207
import "std/parse";
fn main() -> Result[i32, string] {
  let n = parse::parseI32("42").mapErr(fn(e) => "bad")?;
  Ok(n)
}
```

```rho
// 1.2 — the landed shapes: prints "P { x: 1, y: 2 }", exits 40
const LIMIT: i32 = 3;                               // top-level const

struct P {
  x: i32,
  y: i32,
}

fn pick(i: i32) -> i32 {
  let n = match i {
    4 => return 40,                                  // bare return in an expression-position arm
    _ => i,
  };
  n
}

fn main() -> i32 {
  let mut i = 0;
  loop {                                             // loop with divergence
    i += 1;
    if i > LIMIT {
      break;
    }
  }
  let x = 1;
  let y = 2;
  let p = P { x, y };                                // field punning
  println(p);                                        // Show's default impl
  pick(i)
}
```

```sh
# 1.3 b — the diff shift, still reproducible
printf 'fn main() -> i32 {\n  let a = 1;\n  let b = 2;\n  let c = [1, 2, 3, ];\n  a + b + c[0]\n}\n' > d.rho
node packages/cli/dist/cli.js fmt --check d.rho   # prints -/+ on "let b = 2;" — the identical line
```
