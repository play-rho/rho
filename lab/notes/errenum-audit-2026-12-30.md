# Error-code numbering audit — the 0.1.0 release's E-code surface, surveyed whole

Dated 2026-12-30, on the `lane-errenum` worktree at master `9e0f7758e`, as part
of the 0.1.0 release preparation. The question: the first public release owes no
backward compatibility, so if the diagnostic code numbering is non-contiguous,
disordered, or carries dangling or dead codes, this is the last cheap moment to
renumber. The audit answers each of those questions against the registry —
`packages/compiler/src/diagnostics.ts`, the single source the header comment
claims for itself (`diagnostics.ts:1-19`) — and the verdict is that no renumber
is warranted. Every claim below grounds in a file:line; the gates re-run green
the same day (the tail of this note lists them).

## The registry's shape

`DIAGNOSTIC_CODES` (`packages/compiler/src/diagnostics.ts:213`) holds **95
rows** — 77 `E` codes and 18 `W` codes — each with code, kebab-case name,
phase, family, summary, cause, fix, example message and (except the internal
and server-lint rows) a minimal reproducer the census compiles
(`diagnostics.ts:169-210`). `DIAGNOSTIC_BLOCKS` (`diagnostics.ts:1823`) states
the phase-block layout the allocation policy's header
(`diagnostics.ts:19-79`) documents. The allocation as of this tree:

| Block | Phase | Codes | Count | Shape |
|---|---|---|---|---|
| `E00xx` | lexer | E0001–E0011 | 11 | contiguous; E0008 `report-truncated` is the phase-wide truncation note living inside the block (`diagnostics.ts:300-314`), not a family |
| `E01xx` | parser | E0100 | 1 | every syntax error carries the one code |
| `E02xx` | type checker, project driver | E0200–E0256 | 57 | contiguous, one code per family, ranges follow the pipeline (driver E0200–E0205, checker E0206–E0256) |
| `E03xx` | capabilities & features | E0300–E0305 | 6 | contiguous |
| `E04xx` | reserved | — | 0 | `reserved: true` (`diagnostics.ts:1856`); nothing may allocate until a design names the block |
| `E09xx` | emit | E0900–E0901 | 2 | internal compiler-bug tripwires (`internal: true`, no reproducer by design) |
| `W02xx` | warnings & lints | W0200–W0217 | 18 | contiguous, one code per family (checker, `rho lint`, language server, driver voices) |

## The audit's questions, answered

**Count.** 95 rows. My extraction walked every `code: "…"` literal in the
registry source and recovered exactly the 95 above; nothing else in the table
carries a code.

**Contiguity.** Every block is gap-free across its whole span: E0001–E0011,
E0200–E0256, E0300–E0305, E0900–E0901, W0200–W0217 hold their full integer runs
with no holes and no orphans (verified programmatically over the parsed table;
pinned in law by `packages/compiler/test/diagnostics-codes.test.ts:290` "the
policy's blocks are gap-free through each block's next code" and
`packages/compiler/test/diagnostics-law.test.ts:50` "used numbers are
contiguous inside each block: a block never grows a hole"). The numeric steps
*between* blocks (E0011→E0100, E0100→E0200, E0256→E0300, E0305→E0900) are the
documented block layout itself, not gaps: the policy groups codes by compile
phase into decade blocks, and the empty reserved `E04xx` block
(`diagnostics.ts:1855-1858`) is policy, not an oversight. Contiguity inside the
grouping is the invariant the task's own renumber rule asks to preserve, and it
holds.

**Order.** The registry lists its rows in ascending numeric order across the
whole table (E block first, W block after; verified programmatically — no
adjacent pair descends), and the census pins the within-block sorting
(`diagnostics-codes.test.ts:130-134`).

**docs/errors.md sync.** The page is generated, never hand-edited: it names its
generator in its own header, and `tools/gen-errors-page.mjs` renders it from
`DIAGNOSTIC_CODES`. Re-running `node tools/gen-errors-page.mjs` on this tree
regenerated the page **byte-identically** (172,909 bytes, "95 codes" per the
generator's own report; `git status` clean afterwards), so the page is exactly
the registry's render today. Its page order matches the registry: 95 `###`
sections, ascending E0001→E0901 then W0200→W0217. The freshness pin is
`tools/errors-page.test.mjs:28`; the anchor law the census carries is
`diagnostics-codes.test.ts:281`.

**The site's render.** The site consumes the same table twice: the build
generates the spec page's diagnostics data from the registry, and
`packages/site/test/built-output.test.mjs:600` pins the rendered spec page's
table rows to `compiler.DIAGNOSTIC_CODES` row-for-row (order included) plus
every row's errors-page anchor (`built-output.test.mjs:606-617`). Registry →
generated errors page → rendered site page is pinned end to end.

**Dangling codes.** None. A whole-tree sweep
(`grep -rhoE '\b[EW][0-9]{4}\b'` over the checkout, excluding only
`node_modules`/`dist`/`.git`/gitignored build outputs) recovered 102 distinct
code-shaped strings: the 95 registry codes plus exactly 7 others, each
accounted for —

- **The six block-tail `next` markers** — E0012, E0101, E0257, E0306, E0902,
  W0218 — are `DIAGNOSTIC_BLOCKS`' documented next free codes
  (`diagnostics.ts:1829, 1835, 1842, 1849, 1863, 1870`), the allocation
  policy's append-law anchors, "kept in the table so the census can pin the
  derivation" (`diagnostics.ts:1817-1821`). The census holds each to be
  unallocated and its block's first free slot
  (`diagnostics-codes.test.ts:427`, `diagnostics-law.test.ts:85`). They are
  policy text, not citations of allocated codes, and by construction no row
  carries them.
- **E9999** is the deliberate unallocated probe: the census asserts it resolves
  to nothing (`diagnostics-codes.test.ts:278`), and the CLI/LSP tests exercise
  the unknown-code paths with it
  (`packages/cli/test/diagnostic-links.test.mjs:94-96`,
  `packages/cli/test/exit-codes.test.mjs:53`,
  `packages/lsp/test/diagnostic-links.test.ts:42`).

No test, doc, spec page, lab record, example or comment cites an E-code or
W-code that the registry does not define.

**Dead codes.** None. The census's surface leg — "the compiled diagnostic
surface emits exactly the documented set"
(`diagnostics-codes.test.ts:452`) — walks every compiled module of the compiler
and the language server (`packages/compiler/dist/src`,
`packages/lsp/dist/src`), extracts every code literal outside the registry
module itself, and asserts set equality with `DIAGNOSTIC_CODES` in both
directions: a row no raise site names would red, and a raise site without a row
would red. The reverse direction is the reproducer leg: every non-internal row
compiles a program and pins its code fires exactly
(`diagnostics-codes.test.ts:201`), and the example-message leg pins the fired
text to the row's documented example (`diagnostics-codes.test.ts:233`). The
spec's internal page is held to the same exact set
(`diagnostics-codes.test.ts:482`).

**Grouping.** The registry's semantic grouping is the block table above plus
the E02 block's pipeline-ordered family ranges, and the header comment
(`diagnostics.ts:19-79`) states them as of this tree: driver E0200–E0205,
modules/paths/constants E0206–E0213, statements E0214–E0215, mutability
E0216–E0217, collections & placement E0218–E0223, calls/inference/generics
E0224–E0229, traits & impls E0230–E0235, export/extern boundary E0236–E0252,
then E0253–E0256 the tail families. The law test pins the ranges' order and the
one-family-one-code rule (`diagnostics-law.test.ts:183`, `:381`). The table
matches the header's statement exactly.

## Verdict: no renumber

The numbering is contiguous within every block, the registry's order is the
numeric order, the generated page and the site's render match the registry,
nothing dangles and nothing is dead. The task's renumber condition —
gaps/disorder/danglers against the standing grouping — does not hold. Closing
the *inter*-block steps to make the whole surface read E0001..E0095 would
destroy the documented phase-block grouping that the registry header, the
census, the law test, `spec/internals/diagnostics.md`, the generated errors
page and the site's spec page all pin, and would renumber every code past the
first block for zero reader gain: the codes a 0.1.0 user meets already read as
clean decade blocks (lexer E0001–E0011, parser E0100, checker E0200–E0256,
capabilities E0300–E0305, emit E0900–E0901). The numbering is release-clean as
it stands; this note is the deliverable, and no code moves.

## Gates run with this note (2026-12-30, this tree)

- `packages/compiler` diagnostics suites: `diagnostics-codes`, `diagnostics-law`,
  `diagnostics-examples`, `diagnostics-near-miss`, `diagnostics-negative`,
  `diagnostics-quality`, `export-diagnostics` — all green under the
  memory-bounded runner.
- `tools/errors-page.test.mjs` (the generated-page freshness pin) — green.
- `packages/cli` `diagnostic-links.test.mjs`, `exit-codes.test.mjs`; `packages/lsp`
  `diagnostic-links` — green.
- `packages/site/test/built-output.test.mjs` (the spec page's registry-render
  pin, `:600`) — green.
- `node tools/claimcheck.mjs` (the unfiltered run is the gate; no
  diagnostics-named filter exists — probe names are feature-based) — GREEN with
  RED=0.
