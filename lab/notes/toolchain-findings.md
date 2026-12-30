# The 0.1.0 toolchain-friendliness audit — what the new-user walk found, and what it filed

> Row dispositions, 2026-12-30 (perf-survey lane): row 0 (the vectorize-report
> pins) is RESOLVED — the pins pass on the current tree, re-taken without the
> ` guards=1` suffix. Rows 1 and 2 are re-confirmed still open on the current
> tree (the dts note still names no files; the nested-`fn` refusal still
> names no cure). A new small row joined them: `rho dts <dir>` silently
> ignores a bare positional instead of refusing. Details and exact lines in
> `perf-survey-2026-12-30.md`.

The audit walked the toolchain the way a new user's hands would: install
and first run per `docs/hosts.md` and the site's start page on this
machine (`rho init` → `rho run` → `rho test` → `rho fmt` → `rho check`
→ `rho build` / `--lib` / `--component` → `rho add` / `remove` /
`deps` / `pack` / `sync` / `doc` / `lint` / `bench` / `dts` / `abi` /
`api` / `externs` / `watch`), then the error-message face (six
deliberately-wrong programs: a type error, an unresolved import inside
and outside a project, a missing separator, a bad manifest key, an
unknown CLI flag, a missing file), five `--explain` codes end-to-end
(E0207, E0100, E0224, E0300, W0210), the formatter on a
deliberately-odd file (comment placement, tight braces, long lines),
and every command's exit status against its own manual's table.

The headline is that the surface is already heavily polished: the
help↔parser cross-check (`packages/cli/test/help.test.mjs`, directions
a–e) makes flag drift structurally impossible, `exit-codes.test.mjs`
pins the exit law, and every refusal probed named its cure in the
registry's rule→fix shape — including the manifest reader catching a
dependency entry appended under `[package]` and teaching the table
header, and `rho test`'s std-import refusal naming both the `rho add`
step and the hand `npm install` fallback. The cures that moved in this
audit's own commits are the four the CLI layer owned outright (the fmt
exit line, the two `rho api` examples, the component-face refusal's
internal jargon, `rho add`'s path-shaped refusal). What remains is
filed below: two proposals that live behind pins or in files this
audit's lane does not own, plus the small polish row.

## Cured in the CLI layer (this branch)

- `rho fmt`'s exit line now names the parse-failure and unreadable-file
  class: a file that does not parse prints its diagnostics and fails
  the run with exit 1, but the manual's table named only the
  would-change and unplaceable-comment classes, so a reader matching
  behavior to the table saw an unnamed 1 (`rho help fmt`).
- `rho help api`'s examples showed `rho api old.wasm new.wasm` — a
  spelling the CLI refuses (`rho api` spells one subcommand, `diff`).
  A user copying the manual's own example hit a refusal. Both examples
  now carry `diff`; the usage line and the refusal already did.
- `rho build --component`'s import refusal said "the WASI import face
  is the backlog's own item" — repo-internal roadmap language a new
  user cannot act on. It now names the face's law and the plain-module
  fix with the exact flag (`rho build -o <out>.wasm`).
- `rho add ../vendored` (any path-shaped input) answered with the
  name-grammar refusal, whose spelled example for that input —
  `'../vendored@^1.0.0'` — cannot work either, and never named the
  actual cure (path dependencies are hand-written rho.toml entries; the
  command's own manual states it in a note the refusal never reached).
  `rho add` now refuses path-shaped inputs up front with the
  hand-written-entry spelling (`<route> = "<path>"` under
  `[dependencies]`), while scoped (`@scope/name`) and plain names
  (`my.pkg`, `two words`) fall through to the grammar refusal exactly
  as before.

## Filed: proposals this lane does not own

0. **The CLI suite's vectorize-report pins are red on master itself —
   stale at the substrate flip.** Two pins in
   `packages/cli/test/build.test.mjs` ("the vectorized loop's exact
   line names width, family, shape and guards", "the [build]
   vectorize-report key drives the report…") expect
   `vec dot @179 vectorized width=4 family="f32x4 f32x4_mul"
   shape=reduce guards=1`, and this commit's build answers the same
   line without ` guards=1` — verified on the pristine tree with a
   clean from-source rebuild and a stash round-trip, so it is not this
   audit's edits. The substrate vectorizer's own header names the
   change: "The legacy build chase and the stretch-guard discharge
   were OPTIMIZATIONS OF THIS LAW …; the substrate pass emits the
   conjunct instead of carrying those proofs — the fired shapes are
   the same, the main condition carries more terms, and the A/B record
   names the difference" (`packages/compiler/src/oir/vec.ts`). The
   remark no longer carries `guardsDischarged`, so
   `packages/cli/src/report.ts` prints no suffix and the two pins,
   recorded under the pre-flip planner, red. Cure: re-take the two
   pins to the substrate line (the fired shape is unchanged; only the
   informational suffix went), or re-carry the discharge count in the
   substrate remark if the number is worth keeping — either way the
   pin move and the planner live in trees this audit's lane does not
   own (`packages/cli/test/**`, `packages/compiler/src/oir/vec.ts`).
1. **`rho dts`'s skipped-file note names no files.** A source that
   compiles only inside its project's imports is counted, not named:
   `note: 1 file compile only inside their project's imports — no
   declarations beside them`. In a project with several `.rho` files
   the reader cannot tell which one got no declarations. Proposed
   wording appends the paths and fixes the singular ("1 file
   compiles… : broken.rho"). Blocked by an exact-equality pin on the
   command's whole stdout at `packages/cli/test/abi-dts-edges.test.mjs`
   (the skipped-file law's leg) — the wording and that pin move
   together, and the test tree was another lane's while this audit ran.
2. **The parser's statement-position `fn` refusal does not name the
   law.** A nested `fn` inside a body (`fn main() { fn inner() … }`)
   ends the body with `expected '}', found 'fn'` and cascades a second
   error at the call. Functions do not nest in rho; the cure is a
   closure binding (`let inner = fn() -> i32 { 1 };`, light form
   `fn() => 1`), and the E0100 text could spell it the way the
   manifest refusals spell theirs. `packages/compiler/src/parser.ts`
   was another lane's while this audit ran (read-only for it); the
   proposal belongs with the parser voice's next owner. Reproducer:
   `fn main() -> i32 { fn inner() -> i32 { 1 } inner() }`.

## Polish row (recorded, no action)

The `rho --help` command-list row for `api` reads "Diff two builds'
public API surfaces…" without the `diff` subcommand shape; the row's
summary and the page's summary are one string by the help surface's own
law (s5), the usage line inside the page spells `api diff <from.wasm>
<to.wasm>`, and the refusal teaches the spelling, so the natural
`rho api old.wasm new.wasm` mistake costs one named refusal. Left as is.

## What probed clean

Every command answers `--help` and `rho help <command>` with the same
page; the version flags (`--version`, `version`, `-v`, `-V`) agree at
0.1.0 across every published package; exit statuses matched each
manual's table on every probe (usage refusals 2, compile/eval failures
1, main's value as the run's status — 3 prints and exits 3; traps exit
1 with the located record; the bench runner's load gate refuses with
the calibration numbers and names `--force`); `rho --explain` answered
all five spot-checked codes with cause/fix/example/reproducer;
`rho --explain` with no argument or an unknown code refuses at 2
naming the allocated list; the formatter kept every comment through a
reformat of a deliberately-odd file, is idempotent, and the reformatted
source compiles to the same program (the only byte differences are the
embedded trap source name and the allocation sites' line constants —
correct attribution of the moved lines, not drift); `rho fmt --check
--diff`, the nonexistent-input and no-`*.rho`-found refusals all exit 2
with named reasons; `rho init` refuses a non-empty directory naming
`--force`; `rho add`/`remove`/`deps --check`/`sync --check`/`api diff`
exit statuses match their tables; the scaffold, the `--lib` scaffold,
the lib build and pack flow ran clean end to end off this tree.
