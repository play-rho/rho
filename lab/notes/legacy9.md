# legacy9 — the legacy census and the feature-use audit

Two questions, answered over the whole tree: what the tree carries that
its recent cures superseded (dead exports, superseded shapes, stale pins, vendored
snapshots frozen mid-migration), and does the language's own showcase — the
std sources, the examples, the demo, the showcase projects — actually use
what the language now offers. Every cure is backed by a green build,
the tree's own drivers, and `rho fmt --check` over every touched `.rho`
file; the report-only entries carry their reasons.

## 1. Dead exports (category a) — packages/compiler/src, cli, lsp, playground, site

Method: every exported symbol of the five packages' `src/` trees was counted
over ALL git-tracked consumers (the other packages' src and tests, `tools/`,
docs, specs) — a symbol is dead only when nothing outside its own
declaration line names it. 64 exports answered dead; 4 were purely
mechanical and cured; the rest are registries.

### Cured

| symbol | home | why dead |
| --- | --- | --- |
| `primitiveFunctionNamed` | builtins-doc.ts | a by-name lookup over `RHO_PRIMITIVE_FUNCTIONS` no consumer ever made — an earlier doc-tooling shape |
| `GROUP_I64` / `GROUP_F32` / `GROUP_F64` | wasm/emit/groups.ts | the group-family signatures speak i32 alone; speculative symmetry, never used |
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

The lint keeps (`std/lint-keeps.toml`
plus the three package keep files) self-verify: `rho lint` refuses a stale
keep, and all 27 honored at every gate run.

## 3. The rho sources (category d): imports, idioms, helpers

- Imports: current everywhere. The std units import their siblings bare
  (`import "hex"` beside `std/hash.rho`), the library modules route by
  package (`import "std/text"`, `import "binary/io"`), nothing spells a
  retired form. `rho lint std` exit 0 at every step.
- The helper census: a same-name sweep over the 30 std
  units and the eleven @rho-libs packages. Most same-name groups are NOT
  duplicates (per-module error methods, the numeric types' own
  add/sub/mul/div/compare, base64 vs hex each owning encode/decode). Three
  groups were byte-equivalent computations and consolidated:

| group | homes | consolidated as |
| --- | --- | --- |
| the UTF-8 string encoder | `hash.stringBytes`, `crypto.stringBytes`, the prologues of `hex.encodeStr` and `base64.encodeStr` | the language's own `s.intoBytes()` at every site; both private helpers and all four loops deleted, the now-unused `text` imports with them |
| i64 floor division | `clock.divFloor`, `time.divFloor` (byte-identical twins) | `math.divFloor`, pub with its law and example; both units import math |
| the f64 binary exponent | `math.ilogbAbs` (private), `fmt.ilogbAbs` (private twin) | `math.ilogbAbs` pub with its law; fmt calls math's |

  Report-only from the same sweep: the fmt-vs-json exact-decimal machinery
  (`exactDecimalToDouble`, `bigPow5`, `bigIsOdd`, `roundRatio`, …) is a
  real parallel algorithm family — formatting (shortest round-trip) versus
  parsing (exact decimal→double) share the substrate but differ in rounding
  direction and call pattern; folding is a design-sized refactor, not a
  mechanical one, and the two families already share the
  leaf helpers (bitLen, divmodBig, pow2, isFin, digitVal).

## 4. Feature-use audit (the showcase surface)

`rho lint` over every showcase tree gave the census (warnings, by code):

| tree | before | cured | after | deliberate keeps |
| --- | --- | --- | --- | --- |
| examples/ | 60 | 58 | 2 | 04-collections' hand-spelled match (the example teaches match on Option); 12-casts-and-bytes' widening cast (the example is about casts) |
| demo/ (own sources) | ~27 | 26 | 1 | demo/electron/std/text.rho's W0210 — a verbatim copy of std/text's keep-shaped loop |
| showcase/ | 48 | 48 | 0 | — |
| tests/ (drivers) | 114 | 0 | 114 | report-only (see below) |
| lab/kernels | 44 | 0 | 44 | report-only: measurement kernels — a for-walk rewrite changes the compiled shape the wall pins ride |

The cures' own laws:

- examples: the FNV checksum examples keep the explicit widen-then-mask
  the bitwise law needs (probed at E0200); 25's counting read matches
  example 85's stated idiom; 63's header copy rides the `stream[0..nl]`
  slice window; the checker judges generic bodies concretely per
  instantiation, so a bare parameter's widening cast comes back on its
  own; the binstore/geometry/library vendor modules document their pub
  surface.
- demo: the b32 package's string encoders ride `s.intoBytes()`
  (the same consolidation base64 got), its ASCII walk rides for-in, the b32
  and js-caller pub surface carries /// paragraphs, probe-method-sugar's
  closure params spell camelCase — all four probes' byte-exact stdout pins
  hold.
- showcase: the eight logsum modules, imgkit's color/scenes and
  mathpaper's layout open with their `///` doc runs (spec/style.md's law)
  and document their pub surface; the argument flow absorbs the
  `Json.Int(i as i64)` casts.

### The two rots the audit uncovered

1. **The electron demo's vendored std layer must follow the package
   routes.** `demo/electron/std/` is a verbatim-copy vendored layer with
   a refresh law ("refreshed from the repository's std/ when a unit moves")
   — a copy that predates a unit's cure breaks the in-app compile, and a
   key table that misses the routes does too (the layer keys were
   `std/<stem>.rho` only when picture-ppm's import spelled
   `graphics/image`); the smoke harness needs Electron and no fast-suite
   leg compiles the demo layer, which is the gap that hides such a break.
   The copies refresh from their current homes, the moved units answer
   their package routes (`graphics/image.rho`, `binary/inflate.rho`), the
   resolver answers LOCATED `{source, display}` where a bare string made
   the compiler derive `graphics/binary/...` for inflate's siblings (the
   same migration the playground carries), and all four
   programs plus all four probes compile through the mimicked layer; tsc
   over the renderer passes; the canvas-demo leg stays green.
2. **showcase/logsum's suite runs in a gate.** imgkit and mathpaper
   have tools legs; logsum's `rho test showcase/logsum` runs in one too —
   a suite off every gate rots (its whole-number rate pins went stale
   against the f64 shortest-form rendering law: "5.0", "1.0", "0.0").
   `tools/logsum.test.mjs` rides the fast suite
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
  types.md) — the audit's impl/Default question answers "not applicable".

## Verification laws

- `rho lint std` exit 0, 27 keeps honored; examples/demo/showcase lint
  carry only the deliberate keeps named above.
- The electron probes: all four byte-exact stdout pins hold through the
  mimicked layer; `tools/logsum.test.mjs` and the demo/showcase/imgkit/
  canvas legs run in the fast suite.
- `node tools/claimcheck.mjs` unfiltered — GREEN, RED=0 (the std/crypto
  consolidation rides the leak probes).
