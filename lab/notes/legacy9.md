# legacy9 — the legacy census and the feature-use audit, lane notes

The lane's two questions, answered over the whole tree: what did the recent
landings leave behind (dead exports, superseded shapes, stale pins, vendored
snapshots frozen mid-migration), and does the language's own showcase — the
std sources, the examples, the demo, the showcase projects — actually use
what the language now offers. Everything landed is backed by a green build,
the tree's own drivers, and `rho fmt --check` over every touched `.rho`
file; the report-only entries carry their reasons.

## 1. Dead exports (category a) — packages/compiler/src, cli, lsp, playground, site

Method: every exported symbol of the five packages' `src/` trees was counted
over ALL git-tracked consumers (the other packages' src and tests, `tools/`,
docs, specs) — a symbol is dead only when nothing outside its own
declaration line names it. 64 exports answered dead; 4 were purely
mechanical and landed; the rest are registries.

### Landed (commit cc43f8dc)

| symbol | home | why dead |
| --- | --- | --- |
| `primitiveFunctionNamed` | builtins-doc.ts | a by-name lookup over `RHO_PRIMITIVE_FUNCTIONS` no consumer ever made — an earlier doc-tooling shape |
| `GROUP_I64` / `GROUP_F32` / `GROUP_F64` | wasm/emit/groups.ts | the group-family signatures speak i32 alone; speculative symmetry since landing |
| `HT_LOAD_FACTOR_DEN` | wasm/emit/layout.ts | the grow law multiplies; NUM=3 is the only factor code reads, the 4 stays spelled in the law comment |
| `FEATURE_MATRIX` + `FeatureRow` | cli/profiles.ts | the compatibility matrix written "as data the CLI consults" — nothing ever consulted it; the enforcement is the ad-hoc law each site needs (manifest parse, `crossLayerConflict`, E0213 at the call site, run selection, the hosts' browserslist mapping). The header now states those homes |

### Report-only: the encoding registries (49 `FN_RHO_*` ordinals, `OP_NOP`,
`SUB_ATOMIC_WAIT64`, `GC_COLOR_WHITE`)

The unused `FN_*` ordinal constants are the fixed runtime-function
registry's own face — the ordinals ARE the ABI-critical mapping the
`runtimedefs` table and the demand-driven inclusion walk, and most emitters
reach their helpers by name elsewhere; the file documents the whole space.
`OP_NOP` sits in the complete wasm opcode table, `SUB_ATOMIC_WAIT64` in the
complete atomic sub-op table (whose header comment names "the waits at
0x01/0x02"), `GC_COLOR_WHITE` in the collector's color encoding. Each
documents an encoding space; deleting one entry for zero references would
break the table's completeness for every reader of the next.

## 2. Superseded code paths and stale comments (categories b, c)

Clean. The grep sweep over all five packages' src found no TODO/FIXME/XXX
whose work landed elsewhere (the two `/// TODO: describe …` hits are the
doc-skeleton QUICK FIX the missing-doc lint generates — a feature, not a
leftover), no pre-escape/pre-vec workaround branch whose condition can no
longer hold, and no "used to" comment asserting a shape the current passes
rewrote (the `used to` comments in the compiler's tests are the laws'
history, pinned by their own suites). The lint keeps (`std/lint-keeps.toml`
plus the three package keep files) self-verify: `rho lint` refuses a stale
keep, and all 27 honored at every gate run.

## 3. The rho sources (category d): imports, idioms, helpers

- Imports: current everywhere. The std units import their siblings bare
  (`import "hex"` beside `std/hash.rho`), the library modules route by
  package (`import "std/text"`, `import "binary/io"`), nothing spells a
  pre-packages-law form. `rho lint std` exit 0 at every step.
- The helper census: the packages55 lane's tool was never committed (its
  commit message names the census but the tree carries no script), so the
  lane re-ran the same-name sweep with a scratch script over the 30 std
  units and the eleven @rho-libs packages. Most same-name groups are NOT
  duplicates (per-module error methods, the numeric types' own
  add/sub/mul/div/compare, base64 vs hex each owning encode/decode). Three
  groups were byte-equivalent computations and landed (commit df8b3ee1):

| group | homes | landed as |
| --- | --- | --- |
| the UTF-8 string encoder | `hash.stringBytes`, `crypto.stringBytes`, the prologues of `hex.encodeStr` and `base64.encodeStr` | the language's own `s.intoBytes()` at every site; both private helpers and all four loops deleted, the now-unused `text` imports with them |
| i64 floor division | `clock.divFloor`, `time.divFloor` (byte-identical twins) | `math.divFloor`, pub with its law and example; both units import math |
| the f64 binary exponent | `math.ilogbAbs` (private), `fmt.ilogbAbs` (private twin) | `math.ilogbAbs` pub with its law; fmt calls math's |

  Report-only from the same sweep: the fmt-vs-json exact-decimal machinery
  (`exactDecimalToDouble`, `bigPow5`, `bigIsOdd`, `roundRatio`, …) is a
  real parallel algorithm family — formatting (shortest round-trip) versus
  parsing (exact decimal→double) share the substrate but differ in rounding
  direction and call pattern; folding is a design-sized refactor, not a
  mechanical one, and the helpers-consolidation lane already took the
  shared leaf helpers (bitLen, divmodBig, pow2, isFin, digitVal) these two
  live on.

## 4. Feature-use audit (the showcase surface)

`rho lint` over every showcase tree gave the census (warnings, by code):

| tree | before | landed | after | deliberate keeps |
| --- | --- | --- | --- | --- |
| examples/ | 60 | 58 | 2 | 04-collections' hand-spelled match (the example teaches match on Option); 12-casts-and-bytes' widening cast (the example is about casts) |
| demo/ (own sources) | ~27 | 26 | 1 | demo/electron/std/text.rho's W0210 — a verbatim copy of std/text's keep-shaped loop |
| showcase/ | 48 | 48 | 0 | — |
| tests/ (drivers) | 114 | 0 | 114 | report-only (see below) |
| lab/kernels | 44 | 0 | 44 | report-only: measurement kernels — a for-walk rewrite changes the compiled shape the wall pins ride |

What landed where:

- examples (38ba3995): 5 manual index loops → for-in (46, 50, 51, 64, 67 —
  the FNV checksums keep the explicit widen-then-mask the bitwise law
  needs, probed at E0200); 4 hand-spelled defaults → getOr/unwrapOr (25's
  counting read matches example 85's stated idiom); 63's header copy rides
  the `stream[0..nl]` slice window; 34 redundant widening casts out via the
  lint's own fixer (82's generic-body cast verified — the checker judges
  generic bodies concretely per instantiation, so the bare parameter
  returns); the binstore/geometry/library vendor modules document their pub
  surface. 60 → 2.
- demo (1c4f85d4): the b32 package's string encoders ride `s.intoBytes()`
  (the same consolidation base64 got), its ASCII walk rides for-in, the b32
  and js-caller pub surface carries /// paragraphs, probe-method-sugar's
  closure params spell camelCase (all four probes' byte-exact stdout pins
  re-verified). And the census's biggest find, below.
- showcase (1bff2824): the eight logsum modules, imgkit's color/scenes and
  mathpaper's layout open with their `///` doc runs (spec/style.md's law)
  and document their pub surface; 4 unwrapOr rewrites; 2 for-in walks; the
  14 `Json.Int(i as i64)` casts the argument flow absorbs. 48 → 0.

### The two rots the audit uncovered (both fixed)

1. **The electron demo's picture demo was broken in-app since the packages
   migration.** `demo/electron/std/` is a verbatim-copy vendored layer with
   a refresh law ("refreshed from the repository's std/ when a unit moves")
   that nobody ran: hash/hex/math pre-dated the helper consolidation, and
   image/inflate were still copies of the units as they lived in std/. The
   packages migration re-spelled picture-ppm's import to `graphics/image`
   but never taught the layer the route (the layer keys were `std/<stem>.rho`
   only), so the in-app compile refused the import — the packages merge's
   own seam bug, invisible because the smoke harness needs Electron and no
   fast-suite leg compiles the demo layer. Fixed: the copies refresh from
   their current homes, the moved units answer their package routes
   (`graphics/image.rho`, `binary/inflate.rho`), the resolver answers
   LOCATED `{source, display}` where it answered a bare string (the same
   migration the playground got — the string answer made the compiler
   derive `graphics/binary/...` for inflate's siblings), and all four
   programs plus all four probes compile through the mimicked layer; tsc
   over the renderer passes; the canvas-demo leg stays green.
2. **showcase/logsum's own suite had rotted off-gate.** imgkit and mathpaper
   have tools legs; logsum's `rho test showcase/logsum` ran in no gate, and
   its whole-number rate pins ("rate=5", "rate=1", "rate=0") went stale when
   the f64 shortest-form rendering law settled ("5.0", "1.0", "0.0") — two
   checks red at HEAD with nobody watching. Fixed: the wants re-pinned to
   the current rendering and `tools/logsum.test.mjs` joins the fast suite
   (the three suites by exit status, the six fixture runs pinned to the
   README's verdict law).

### Report-only (feature use)

- tests/ drivers (114 findings: 80 W0212, 14 W0210, 11 W0213, 9 W0208):
  they replicate the examples' computations; the same rewrites apply but
  the showcase value is plumbing-level and the diff would be large — the
  examples themselves are the surface users read.
- lab/kernels: measurement kernels whose compiled shape the wall pins and
  the A/B harnesses ride; a for-walk rewrite is behavior-identical at the
  language level but not at the machine level. Untouched by design.
- std: the lint's W0213/W0210 classes are empty there (the keeps are the
  judged remainder), the `?` operator is the dominant error flow (93 uses
  across std+examples), if-let/while-let well used (92 sites), slices used
  in 23 example sites but only 1 std site — the widening path is the
  writers that take windows (text.editDistance-style scans), not a miss
  the drivers would pin differently. `#[cfg]` tiers live where they
  belong (atomic, simd, parallel — the off-build units). `Default` does
  not exist by design ("rho has no `Default` trait", spec/reference/
  types.md) — the audit's impl/Default item answers "not applicable".

## Gates

- pnpm build exit 0; pnpm test exit 0 (the fast suite, now including
  tools/logsum.test.mjs); the compiler's wall pins skipped by their law
  under the shared machine.
- node tools/claimcheck.mjs unfiltered — GREEN, RED=0 (the std/crypto
  edits ride the leak probes).
- rho fmt --check: every touched tree formatted (std 147, examples 101,
  demo+showcase 182 in the final sweep).
- rho lint std exit 0, 27 keeps honored; examples/demo/showcase lint
  carry only the deliberate keeps named above.
- The probe pins: all four electron probes' byte-exact stdout match;
  tests/examples 15/15; tools/demo.test.mjs 13/13; tools/showcase.test.mjs
  6/6; tools/imgkit.test.mjs 8/8; tools/logsum.test.mjs 7/7;
  tools/canvas-demo.test.mjs 6/6; the std crypto/fmt-parse/core/media
  drivers green over the helper consolidation.
