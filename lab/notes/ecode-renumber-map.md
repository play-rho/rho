# The diagnostic-code renumber map — the 0.1.0 clean allocation

> **Maintainer documentation.** The owner's directive (2026-12-31): 0.1.0
> is the first public release, no compatibility is owed, and the
> diagnostic codes re-arrange into a clean contiguous phase order before
> publication. This note is the executable design: the current registry's
> verified shape, the new block layout, the complete old-to-new table for
> all 95 allocated codes (law text moves verbatim — only the code string
> and its block label change), the W-code treatment, the E0203 cause
> re-voice, every surface that must move with counts taken today on
> `master` @ `479dd457a`, the mechanical recipe (a two-pass placeholder
> rename — a naive in-place sweep corrupts the shift chains), and the
> verification. It supersedes, for the pre-publication window only, the
> append-only allocation law the tree states today; that law returns as
> the standing rule at the stamp.

## 1. The registry today (verified)

`packages/compiler/src/diagnostics.ts` — 95 allocated `code:` rows
(counted today), pure data, zero imports; the module header's allocation
policy comment spans `:19-86`; the block table `DIAGNOSTIC_BLOCKS` sits at
`:1823`. Blocks and fills:

| prefix | phase | allocated | next pointer |
| --- | --- | --- | --- |
| `E00` | lexer | `E0001`-`E0011` (11, gap-free; `E0008` the phase-wide truncation note) | `E0012` |
| `E01` | parser | `E0100` (1) | `E0101` |
| `E02` | type checker, project driver | `E0200`-`E0206` (57, gap-free) | `E0257` |
| `E03` | capabilities & features | `E0318`-`E0323` (6) | `E0306` |
| `E04` | reserved | none (`reserved: true`) | — |
| `E09` | emit (internal) | `E9000`-`E9001` (2, `internal: true`) | `E0902` |
| `W02` | checker, lint command, language server, driver | `W0001`-`W0009` (18, gap-free) | `W0218` |

77 E + 18 W. The fill order inside `E02` is first-declaration order, and
the block's own law text states the pipeline ranges — but the block
mixes phases (driver resolution, checking, the whole export/extern ABI
boundary, the trap-entry surface), the capabilities sit in their own
block after it, the `E04` reserved block is dead machinery, `E09` is a
numbering scratch, and the `W02` prefix borrows the checker block's
number while its rows span four voices in landing order. That is what the
renumber cleans.

The registry's consumers are all table-driven: the drift census
(`packages/compiler/test/diagnostics-codes.test.ts`) and the law test
(`diagnostics-law.test.ts`) walk the compiled surface against this table;
`rho --explain` and `rho check` read it (`packages/cli/src/commands/explain.ts`,
`reporters.ts`, `commands/lint.ts`); the LSP attaches the generated
page's anchor; the site's errors index generates from `DIAGNOSTIC_CODES`
at build time (`packages/site/prepare.mjs`, pinned by
`packages/site/test/built-output.test.mjs`); `docs/errors.md` renders
from it (`tools/gen-errors-page.mjs`, pinned byte-identity by
`tools/errors-page.test.mjs`). Nothing outside the table decides a code —
so a disciplined renumber cannot change behavior, only labels.

## 2. The new block layout

Phase order: lexical → parse → check → ABI boundary → internal. The
check block keeps the pipeline law the registry header already states
(the project driver's resolution families first — resolution answers
before bodies check — then the checker's families in their existing
first-declaration order, then the checker's tail families). The ABI block
collects every family that states the compiled module's contract with the
host: the export/extern/link/instantiate boundary, the trap entry's
compile-time surface, and the capability gates (a build without the
capability cannot ship the contract). There is **no lowering block and no
runtime block**: no family raises in lowering today (the capability and
target refusals fire in the driver/checker phases; verified against the
registry's own phase fields), and runtime failures are the trap
vocabulary (`spec/abi.md`'s trap record table), not diagnostic codes —
the errors page says so in its own intro. A future phase that earns a
block gets one added then; the reserved block is deleted, not kept
speculative.

| prefix | phase | allocation | next |
| --- | --- | --- | --- |
| `E00` | lexer | `E0001`-`E0011` — unchanged | `E0012` |
| `E01` | parser | `E0100` — unchanged | `E0101` |
| `E02` | type checker, project driver | `E0200`-`E0302` (39) | `E0303` |
| `E03` | the module boundary (ABI) and capabilities | `E0318`-`E0323` (24) | `E0324` |
| `E90` | emit (internal) | `E9000`-`E9001` (2, `internal: true`) | `E9002` |
| `W00` | warnings: checker and driver, lint command, language server | `W0001`-`W0018` (18) | `W0019` |

The `E04` reserved row is deleted; the `E09` prefix becomes `E90` (same
"internal band" reading, digits aligned with the scheme). Inside `E03`
the boundary families come first (they are checked during checking),
the capability gates follow (they gate the build). Inside `W00` the rows
group by voice in pipeline order: the checker's and driver's warning
families, then the lint command's, then the language server's.

The law amendment, in the same commit: `spec/versions.md:135-136`
("Diagnostics codes, once allocated, are never reused or re-numbered …")
gains its pre-publication clause — the 0.1.0 numbering is the release's
own allocation, re-arranged once before anything published depended on
it, and the never-reused, never-skipped law stands from the stamp
forward. `spec/internals/diagnostics.md`'s allocation-policy section and
the registry header comment (`diagnostics.ts:19-86`, which names the old
ranges and the special codes `E0008`/`E0208`/`E0226`/`E0228`/`E0229`/
`E0219`) re-voice to the new ranges in the same commit; the site's spec
page carries the same policy voice (`packages/site/src/spec/index.html:115-116`)
and keeps its wording (the map preserves every clause it states).

## 3. The complete mapping

95 rows. Columns: old code, new code, family, stable name. The row's
`summary`, `cause`, `fix`, `example`, `exampleNotes` and `repro` fields
move **verbatim** — the census compiles each repro and pins that it
raises exactly the row's code, and the repro's behavior does not depend
on the label. `phase` field text changes only where the block moves
(the ABI rows read the block's phase; the checker and driver rows keep
theirs).

The machine-readable form (the mechanical recipe consumes exactly this
block; one `old new` pair per line) — also the map's own integrity
check: 95 pairs, no duplicate old, no duplicate new:

```text
E0001 E0001
E0002 E0002
E0003 E0003
E0004 E0004
E0005 E0005
E0006 E0006
E0007 E0007
E0008 E0008
E0009 E0009
E0010 E0010
E0011 E0011
E0100 E0100
E0200 E0200
E0201 E0201
E0202 E0202
E0203 E0203
E0204 E0204
E0205 E0205
E0206 E0207
E0207 E0208
E0208 E0209
E0209 E0210
E0210 E0211
E0211 E0212
E0212 E0213
E0213 E0214
E0214 E0215
E0215 E0216
E0216 E0217
E0217 E0218
E0218 E0219
E0219 E0220
E0220 E0221
E0221 E0222
E0222 E0223
E0223 E0224
E0224 E0225
E0225 E0226
E0226 E0227
E0227 E0228
E0228 E0229
E0229 E0230
E0230 E0231
E0231 E0232
E0232 E0233
E0233 E0234
E0234 E0235
E0235 E0236
E0236 E0300
E0237 E0301
E0238 E0302
E0300 E0318
E0301 E0319
E0302 E0320
E0303 E0321
E0304 E0322
E0305 E0323
E0306 E0306
E0307 E0307
E0308 E0308
E0309 E0309
E0310 E0310
E0311 E0311
E0312 E0312
E0313 E0313
E0314 E0314
E0315 E0315
E0316 E0316
E0317 E0317
E0318 E0318
E0319 E0319
E0320 E0320
E0321 E0321
E0322 E0322
E0323 E0323
E9000 E9000
E9001 E9001
W0001 W0001
W0002 W0002
W0003 W0003
W0004 W0004
W0005 W0005
W0006 W0006
W0007 W0007
W0008 W0008
W0009 W0009
W0010 W0010
W0011 W0011
W0012 W0012
W0013 W0013
W0014 W0014
W0015 W0015
W0016 W0016
W0017 W0017
W0018 W0018
```

Reading notes, so the executor can audit the design against the registry
without re-deriving:

- `E0001`-`E0011`, `E0100`, `E0200`-`E0205` are already clean and
  unchanged (18 codes, zero churn).
- `E0206` (ambiguous imported trait) is a **project driver** family the
  append law stranded at the block tail; it moves up to `E0207` to join
  the driver's range, and every checker family after `E0205` shifts by
  one.
- `E0237` (impl block bounds) and `E0238` (the index overload surface)
  are the checker's tail families; they close up behind the shifted
  checker range at `E0301`/`E0302`.
- `E0300`-`E0317` — the export/extern boundary, the instantiation and
  link doors, the real-time allocation law, the throws wrappers, the
  fn-value/invoke families, the worker and extern-class laws, the async
  marks, the trap entry's surface — are the ABI boundary block's first
  range, `E0318`-`E0317`, internal order preserved.
- `E0318`-`E0323` — the capability gates (build features, panic hook,
  host surface tiers, target arm coverage, handle capability, shared
  region) — follow as `E0318`-`E0323`.
- `E9000`/`E9001` (internal, no user input can raise them) become the
  internal band's `E9000`/`E9001`.
- The special-voice sentence in the registry header re-voices with the
  map: the checker's fallback voice is `E0209` (was `E0208`); the
  narrowed inference family is `E0227`; the generic-declaration,
  closure-inference and Map/Set key-type families are `E0229`, `E0230`,
  `E0220`; the phase-wide truncation note stays `E0008`.

### The W-code treatment

Warnings exist (18 rows), so the directive applies to them. Today the
`W02xx` band borrows the checker block's number and its rows sit in
landing order across four voices. The map gives warnings their own
contiguous block `W00` (prefix `W00`, `next W0019`) and orders it by
voice in pipeline order: `W0001`-`W0009` the checker's and driver's
warning families (the fallback voice, the naming style, the two cycle
and cast lints the checker proves, the unknown override warning, the
worker export's discarded output, the unawaited future, the qualified
constructor hint, the module shadowing lint the driver owns),
`W0010`-`W0013` the lint command's documentation-coverage and style
families, `W0014`-`W0018` the language server's lints and its
too-large-document skip. The same append law returns with the block:
the next lint family takes `W0019`.

The conservative alternative (if the owner wants the blast radius
smaller): keep the `W02xx` numbers untouched and only re-voice the block
table's purpose text — warnings would stay the one block whose numbering
is landing order. The map's default is the full treatment; a clean first
release has one shape everywhere.

### The E0203 cause re-voice

The publication-moment re-voice of the "nothing is published" clause
(cut plan step 5) touches the same row the renumber moves. The text
proposal, applied at the stamp (never early):

- Registry summary (`diagnostics.ts`, the `E0203` row): drop the
  parenthetical — the summary reads "an import path spelled with the
  `.rho` extension — an import names a module, never a file, so the file
  spelling is refused outright". The compatibility-window remark is a
  pre-publication rationale; the law stands without it.
- `packages/compiler/src/project.ts:5-7` (the file header's law
  sentence) and `:1504-1505` (the fix comment): the same parenthetical
  leaves both.
- `spec/internals/diagnostics.md`'s `E0203` law-table row: the same
  drop.
- `node tools/gen-errors-page.mjs` in the same commit — the generated
  page's `E0203` section is the fourth face of the same sentence.

Gates for the revoice: the errors-page byte-identity pin, the registry
census, the faces suite — all in one commit with the SECURITY.md and
`spec/versions.md` flips (the cut plan's publication block).

## 4. Every surface that must move (counts taken today)

The mechanical recipe sweeps these; the counts are the sweep's own
completeness check (the sweep must report exactly these hits before and
zero old-code hits after):

| surface | hits | form |
| --- | --- | --- |
| `packages/compiler/src` (registry rows, raise sites, lexer/parser/checker/lower/emit, `project.ts`) plus `packages/{cli,lsp,vscode,…}/src` | 1031 string literals in 55 files | `"E0208"` quoted |
| tests: `packages/*/test`, `tools/*.test.mjs`, `tests/` | 1757 string literals in 158 files | quoted and bare |
| prose: `docs/`, `spec/`, `README.md`, `CONTRIBUTING.md`, `SECURITY.md`, the package READMEs | 913 occurrences | bare word |
| `CHANGELOG.md` | 21 occurrences | bare word (the bullets describe standing surfaces — they re-point to the new codes; the changelog is scan-exempt but must not name dead labels) |
| site: `packages/site/src` (errors/faq/interop/cookbook fragments, the copy layers) | 38 occurrences in 10 files | quoted and bare |
| site tests: `packages/site/test/{site,import-spellings}.test.mjs` | 8 occurrences | bare |
| `tools/` incl. `tools/claims/*.mjs` (comments only — the probe names are already clean since the audit's probe-name re-voice) and the generators' templates (`tools/gen-errors-page.mjs` names `E0208` in its intro at `:17,:122`) | 30 occurrences in `tools/claims`, plus the generator template | bare |
| example/demo/test `.rho` sources (comments only) | 8 files (`examples/*.rho` four, the binstore pair, the electron probe, `tests/syntax/generic-methods.rho`) | bare |
| lab harness sources directly under `lab/` and its method docs (`lab/cliboot-ab.mjs`, `lab/jsonvalue-boundary-probe.mjs`, `lab/perfcure2-ab.mjs`, `lab/perfhot-ab.mjs`, `lab/selfhost-lex.rho`, `lab/mem/run.mjs`) | sparse | bare |
| hand-written law: `spec/internals/diagnostics.md` (the per-code table carries 91 table rows + the four-code prose passage naming `E0302`-`E0305`; both sweep) | the whole chapter | bare |
| registry data itself: `diagnostics.ts` (95 rows + `DIAGNOSTIC_BLOCKS` + the header policy comment) | 95 + 7 block rows | quoted |

Registry-driven surfaces that follow free (verify, do not edit): the
CLI's `--explain` and `rho check` notes, the LSP's anchors, the site's
errors index and `docs/errors.md` (regenerated), the drift census and
law test (they walk the table).

Explicitly **not** swept: `lab/results/**` (committed measurement
records are evidence; their recorded refusal codes are historical fact),
`lab/walls-ledger.json` (names records, not codes), `node_modules`,
`dist`, and this note (the map is the one place the old codes survive —
the grep proof's exemption).

## 5. The mechanical recipe

A plain ordered sweep corrupts itself: the map contains shift chains
(`E0207 → E0208` while `E0208 → E0209`) and range overlaps
(`E0300 → E0318` while `E0318 → E0318`). Two passes over the whole file
set, placeholder first:

```bash
# 1. Extract the map from this note into a plain file.
sed -n '/^```text$/,/^```$/p' lab/notes/ecode-renumber-map.md \
  | grep -E '^[EW][0-9]{4} [EW][0-9]{4}$' > /tmp/ecode-map.txt

# 2. Two-pass rename (pass 1: old -> placeholder; pass 2: placeholder -> new).
node - <<'EOF'
const { execSync } = require("child_process");
const fs = require("fs");
const pairs = fs.readFileSync("/tmp/ecode-map.txt", "utf8").trim().split("\n")
  .map((l) => l.split(" "));
const oldCodes = pairs.map(([a]) => a);
const targets = new Set(pairs.map(([, b]) => b));
if (pairs.length !== 95 || new Set(oldCodes).size !== 95 || targets.size !== 95)
  throw new Error("map integrity failed");
const files = execSync(
  "git ls-files -- 'packages/*/src' 'packages/*/test' 'packages/site' " +
  "'tools' 'tests' 'examples' 'demo' 'showcase' 'docs' 'spec' " +
  "'*.md' 'lab/*.mjs' 'lab/*.rho' 'lab/mem' 'lab/numerics'",
  { encoding: "utf8" }).trim().split("\n")
  .filter((f) => f && !f.startsWith("lab/notes/ecode-renumber-map.md"));
const extOk = /\.(ts|tsx|mts|cts|mjs|cjs|js|jsx|rho|md|html|toml|json|yaml|yml|txt)$/;
let hits = 0;
for (const f of files) {
  if (!extOk.test(f)) continue;
  const before = fs.readFileSync(f, "utf8");
  // Pass 1: fence every old code with sentinels no source can carry, so no
  // intermediate state collides with a still-unprocessed old code.
  let t = before;
  for (const [a] of pairs)
    t = t.replace(new RegExp(`(?<![A-Z0-9])${a}(?![0-9])`, "g"), `\u0001${a}\u0001`);
  // Pass 2a: re-key each fenced code to a pair-index sentinel.
  for (let i = 0; i < pairs.length; i++)
    t = t.replaceAll(`\u0001${pairs[i][0]}\u0001`, `\u0002EC${i}\u0002`);
  // Pass 2b: sentinels to the new codes.
  for (let i = 0; i < pairs.length; i++)
    t = t.replaceAll(`\u0002EC${i}\u0002`, pairs[i][1]);
  if (t !== before) { fs.writeFileSync(f, t); hits++; }
}
console.log("files changed:", hits);
EOF
```

The recipe's shape (any correct implementation is fine; the properties
are the law): mark every old code with a sentinel that cannot appear in
source, then rewrite sentinels to the new codes through a second
sentinel keyed to the pair index — so no intermediate state can collide
with a still-unprocessed old code. The boundary lookaround (`(?<![A-Z0-9])`,
`(?![0-9])`) keeps `E0208` from matching inside `WE02071`-shaped
identifiers while still rewriting bare prose words and quoted literals
alike. Run it from the repo root on a clean tree; commit when the
verification below is green.

After the sweep, the four hand edits the sweep cannot do:

1. `DIAGNOSTIC_BLOCKS` (`diagnostics.ts:1823`): rewrite the table to the
   new layout — the `E04` reserved row deleted, `E09` becomes prefix
   `E90` with `next: "E9002"`, `W02` becomes prefix `W00` with
   `next: "W0019"`, `E02`'s and `E03`'s purpose texts re-spelled to the
   new ranges (the ranges-state-the-present-allocation voice the header
   comment already uses).
2. The header policy comment (`diagnostics.ts:19-86`): re-voice the
   block list, the ranges, the special-code sentences, and the
   never-reused law (it stays, with the pre-publication clause).
3. `spec/versions.md:135-136`: the amendment sentence.
4. `spec/internals/diagnostics.md`: the allocation-policy section's
   ranges re-spelled (the per-code table needs no hand edit — the sweep
   rewrote every row and the prose passage).

Then `node tools/gen-errors-page.mjs`.

## 6. Verification

1. **Map integrity** (inside the recipe; re-runnable standalone): 95
   pairs, injective both ways.
2. **The census and the law test**: `pnpm build`, then the compiler
   suite's diagnostics legs — `diagnostics-codes.test.ts` (the compiled
   surface matches the table exactly, every field filled, every repro
   compiles and raises exactly its row's code),
   `diagnostics-law.test.ts` (block prefixes match every code's three
   first chars; the `next` pointers; the gap law),
   `diagnostics-{examples,faces,near-miss,negative,quality}.test.ts`,
   `export-diagnostics.test.ts`.
3. **The generated page**: `node tools/gen-errors-page.mjs`, then
   `node --test tools/errors-page.test.mjs` (byte identity), plus
   `node --test tools/census.test.mjs` and
   `node --test tools/prose-audit.test.mjs`.
4. **The site**: build, then `packages/site/test/built-output.test.mjs`
   (the rendered code set equals `DIAGNOSTIC_CODES` exactly) and the
   site suite's fragment pins.
5. **The grep proof** — no old code remains anywhere live except this
   map:

```bash
node - <<'EOF'
const { execSync } = require("child_process");
const pairs = require("fs").readFileSync("/tmp/ecode-map.txt", "utf8")
  .trim().split("\n").map((l) => l.split(" "));
const moved = pairs.filter(([a, b]) => a !== b).map(([a]) => a);
let bad = 0;
for (const c of moved) {
  const hits = execSync(
    `git grep -n -w -E '${c}' -- 'packages/*/src' 'packages/*/test' ` +
    `'packages/site' 'tools' 'tests' 'examples' 'demo' 'showcase' ` +
    `'docs' 'spec' '*.md' 'lab/*.mjs' 'lab/*.rho' 'lab/mem' 'lab/numerics' ` +
    '":!lab/notes/ecode-renumber-map.md"',
    { encoding: "utf8" }).trim();
  if (hits) { console.log(`STALE ${c}:\n${hits}`); bad++; }
}
console.log(bad === 0 ? "grep proof: CLEAN" : `grep proof: ${bad} stale codes`);
EOF
```

   The map's identity rows (18 unchanged codes) are expected to hit and
   are excluded by the `moved` filter; every moved code must read zero
   hits outside the map. (This reads `/tmp/ecode-map.txt` from the
   recipe's extraction step; re-extract if it is gone.)
6. **The fast suite** through its named runner budgets (the sweep rides
   the package suites' own names — the compiler package's suite is the
   one this touches; the CLI suite's explain/help pins too).

## 7. Sequencing

The renumber is one pre-publication commit, landing before the
publication block: `CHANGELOG.md`'s bullets re-point in the sweep, so
the later fold moves already-correct text; the E0203 text re-voice stays
stamp-bound and edits the (already renumbered) row. If the renumber
lands after the fold for any reason, the sweep still covers
`CHANGELOG.md` — no extra step. The planning note class (this note, the
cut plan, the target set) dies in the cut-day wave with the rest.

## 8. Appendix — the post-base additions (the ecorenum merge, 2027-01-01)

Master grew past the renumber's base (`ffec3228a`) while the lane ran;
its merge re-applies this map's phase order to everything master added.
Two diagnostics arrived:

- **E0400 `function-frame-budget`** (the hugearr landing, master
  `75477bfd8`) — master allocated it at `E0400` in the `E04` block, which
  master revived for the purpose the renumber had deleted the reserved
  block for refusing to ship speculative: a real post-check lowering
  family now exists, so the block returns between `E03` (boundary and
  capabilities, checked during checking) and `E90` (emit internal) with
  `next: "E0401"` — the phase order lexical → parse → check → boundary →
  post-check lowering → internal holds, and `E0400` keeps its number.
  The registry header's block list, `DIAGNOSTIC_BLOCKS`, the census's
  block loops, the law tables and `docs/errors.md` (regenerated, 96
  codes) carry the block.
- **The comptime MIN/−1 division refusal** (the covwave2 landing, master
  `41d1ec860`) — no new code: it joins the comptime evaluation family,
  `E0212` under the map (old `E0211`). Master's raise sites, pins and
  prose were written against the old numbering, so the merge re-keyed
  them by a line-level two-pass sweep over exactly the lines master
  introduced (95 lines in 22 files): the comptime sites' `E0211` →
  `E0212`, the width-law sites' `E0219` → `E0220`, the key-law and
  trait-family references in the new design notes (`E0218` → `E0219`,
  `E0230` → `E0231`, `E0207` → `E0208`, `E0235` → `E0236`, `E0225` →
  `E0226`, `E0236` → `E0300`), and the value-type-placement row's
  fixed-array clause folded into `E0220` with the `E0400` backstop
  cross-reference intact. A full-tree re-run of this note's sweep would
  corrupt the shift chains (every old string in `E0206`-`E0238`,
  `E0300`-`E0302`, `E0318`-`E0323` is also a live new code) — only
  master-introduced lines are re-keyed.

One caveat for future readers of this note: the machine block in §3 was
re-voiced by the landing commit into a post-state record (the W rows
read their new codes as identities; the pre-state `E0239`-`E0256` rows
are gone), so it no longer runs as a recipe over a pre-renumber tree —
the authoritative pairs are the 77 moved pairs the landing commit
applied (E0206-E0235 shift +1; E0236-E0253 → E0300-E0317 in order;
E0254 → `E0237`, E0255 → `E0238`, E0256 → `E0206`; E0300-E0305 →
`E0318`-`E0323`; E0900/E0901 → `E9000`/`E9001`; W0200-W0207 →
`W0001`-`W0008`, W0217 → `W0009`, W0208-W0216 → `W0010`-`W0018`).
