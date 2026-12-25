# The diagnostics renumbering — locked plan for the apply pass

The prep lane built the machinery (`tools/renumber-map.mjs`, `tools/renumber-map.json`,
`tools/renumber-map-preview.md`, `tools/renumber-apply.mjs`, `tools/renumber.test.mjs`)
for the cleanup audit's Section 1 recluster of `packages/compiler/src/diagnostics.ts`.
Nothing has been applied: the registry, the tree and the artifacts are consistent, and
`node tools/renumber-apply.mjs --dry` prints the plan without touching anything.

## Locked decisions

1. **Cluster order (E02xx)** — resequenced contiguously by phase-of-reporting, then
   family clusters: (1) driver & imports, (2) type core incl. the export/extern
   boundary, (3) statements, patterns & data-shape laws, (4) calls, inference &
   generics, (5) traits & impls, (6) the export surface, (7) capabilities/features/host
   → E03xx, (8) comptime & build, (9) link, extern marks, worker, async & real-time.
   The order is DATA in `familyTable()` / `warningTable()` at the top of
   `tools/renumber-map.mjs`; adjust the table, re-run the generator, commit.
2. **The E03xx move: DECIDED — move.** The policy text already reserves `E03xx` for
   capability gates ("a use under a build without the capability, the cfg/features
   design"), and the cluster's rows are exactly that. Members (all → E03xx):
   `E0213`→`E0300` build feature gates, `E0235`→`E0301` panic-hook registration
   surface, `E0238`→`E0302` host wasi-tier gate, `E0239`→`E0303` target arm coverage,
   `E0253`→`E0304` handle capability law, `E0256`→`E0305` shared-region contract.
   `E0239` and `E0256` join the plan's named trio (`E0213`/`E0238`/`E0253`) because
   they are the same cfg/feature-tier design. After the move: `E03` un-reserves with
   next `E0306`; `E02xx` ends at `E0250` (next `E0251`).
3. **Kept slots** — `E0001`–`E0011` (lexer, incl. the phase-wide `E0008`, whose block
   note gets relabeled), `E0100` (parser), `E0900`–`E0901` (emit internals). Plus the
   codes that land back on their own numbers: `E0214`/`E0215`/`E0216`
   (value-type placements / fixed-array indexing / slice laws), `E0220` (explicit type
   arguments), `W0200`/`W0201` (warning fallback + naming style). 89 codes total:
   69 move, 20 keep their slot.
4. **The E0206 split is a flag, default OFF** (`--narrow-e0206`). With the flag,
   `E0206` narrows to trait/impl conformance (`E0225`) and method resolution takes the
   fresh `E0226`; every later cluster shifts by one (E02 next becomes `E0252`). The
   committed map stays the unsplit map; applying the split means REAL raise-site
   rewiring the apply pass must decide and do by hand — the codemod only carries the
   rename.

## The mapping at a glance (default map)

| cluster | new codes | members (old → new highlights) |
|---|---|---|
| 1 driver & imports | E0200–E0204 | E0209→E0200 modules & paths, E0210→E0201, E0211→E0202, E0212→E0203, E0224→E0204 |
| 2 type core | E0205–E0208 | E0200→E0205 fallback, E0201→E0206 export boundary, E0202→E0207 extern boundary, E0234→E0208 float fit |
| 3 statements, patterns & data-shape laws | E0209–E0217 | E0203→E0209, E0204→E0210, E0217→E0211 const law, E0218→E0212 mut law, E0231→E0213 key law, E0214/15/16 unchanged, E0223→E0217 |
| 4 calls, inference & generics | E0218–E0224 | E0205→E0218 calls, E0207→E0219 inference, E0220 unchanged, E0229→E0221 generics, E0230→E0222 closure inference, E0208→E0223 captures, E0232→E0224 |
| 5 traits & impls | E0225–E0230 | E0206→E0225, E0219→E0226 From/TryFrom, E0221→E0227 drop, E0222→E0228 membership, E0236→E0229 assoc, E0237→E0230 ownership |
| 6 the export surface | E0231–E0234 | E0225→E0231 #[export], E0226→E0232 names, E0227→E0233 privacy, E0228→E0234 closure boundary |
| 7 → E03xx | E0300–E0305 | see decision 2 |
| 8 comptime & build | E0235–E0238 | E0233→E0235 build define, E0240→E0236 comptime, E0244→E0237 const generics, E0251→E0238 layout constants |
| 9 link/extern/worker/async/realtime | E0239–E0250 | E0241→E0239 …, E0245→E0242 real-time, E0246–48→E0243–45 throws trio, E0249→E0246, E0250→E0247, E0252→E0248 worker, E0254→E0249, E0255→E0250 async |
| W: checker warnings | W0200–W0207 | W0200/W0201 unchanged; W0206→W0202, W0211→W0203, W0213→W0204, W0215→W0205, W0216→W0206, W0217→W0207 |
| W: doc/style lints | W0208–W0211 | W0207→W0208, W0208→W0209, W0209→W0210, W0212→W0211 |
| W: server lints | W0212–W0216 | W0202→W0212, W0203→W0213, W0204→W0214, W0205→W0215, W0214→W0216 |
| W: driver | W0217 | W0210→W0217 |

Full table: `tools/renumber-map-preview.md` (regenerate with `node tools/renumber-map.mjs`).

## Blast radius (measured on this tree)

- The applier's rewrite plan (`node tools/renumber-apply.mjs --dry`): **297 files,
  3339 moved-code literals**, plus the registry itself. Largest surfaces:
  `docs/errors.md` 343 (regenerated, not hand-edited),
  `packages/compiler/test/diagnostics-quality.test.ts` 120,
  `checker/builtin-calls.ts` 111, `checker/impls.ts` 99, `checker/mono.ts` 89.
- Whole-tree grep of moved codes (lab/ excluded as history): 3872 literals.
- Hand-pinned prose surfaces — counted, NOT rewritten; the human edits know the
  radius: `packages/site/src/spec/index.html` 147 moved-code literals (192 total incl.
  kept codes), `spec/internals/diagnostics.md` 116 (145 total). The compiler's census
  pins both to the allocated set, so they fail loudly until re-edited.
- Excluded outright: `lab/`, `CHANGELOG.md`, `todo.md`, `.git/`, `node_modules`,
  `dist`, `coverage`, the map/codemod/test files themselves, and the notes file.

## Applying (when the compiler-touching lanes drain)

```sh
node tools/renumber-apply.mjs --dry     # review the plan again on the day
node tools/renumber-map.mjs --check     # drift guard must be green first
node tools/renumber-apply.mjs           # the real rewrite (re-runnable: a second
                                        # run on an applied tree is a verified no-op)
pnpm build && node tools/gen-errors-page.mjs
pnpm --filter @play-rho/compiler build && pnpm --filter @play-rho/compiler test
```

The applier is registry-first: it refuses to run unless the live registry holds
exactly the map's old codes (fresh) — and it re-checks the committed map against a
fresh computation, so a late-landing code stops the apply until the map regenerates.

## Content edits the apply pass owns (the codemod prints this checklist)

1. `DIAGNOSTIC_BLOCKS` in the registry: E02 purpose/next → `E0251`; un-reserve `E03`
   (purpose, next `E0306`); W02 purpose re-voiced; E00's block note relabeled (`E0008`).
2. The registry header's allocation-policy comment and `spec/overview.md`'s
   Diagnostics mirror — mechanically renumbered by the codemod; re-read for wording.
3. `packages/compiler/test/diagnostics-codes.test.ts`: the contiguity loops pin
   `E0200..E0256` / `W0200..W0217` — retarget to `E0200..E0250` + `E0300..E0305`
   (plus its per-code comment block).
4. The two hand-pinned surfaces (counts above) — the census pins them to the exact
   allocated set.
5. Sweep the old next-pointer `E0257` (5 occurrences in prose today).
6. If the split is adopted: rewire the method-resolution raise sites (and their census
   rows) onto the fresh code; `--narrow-e0206` only carries the rename.

## Machine pins

`node --test tools/renumber.test.mjs` — 29 checks: map completeness against the live
registry, block contiguity (E0200–E0250, E0300–E0305, W0200–W0217), the locked
decisions, the drift guard's teeth (`compareArtifacts` names the first differing
line), the narrow split's numbering, token-boundary fixtures (`E0206` vs `E02060`,
`W0217` vs `XW0217`, `docs/errors.md#E0236` anchors, no-cascade single-pass), the
registry re-sort (refuses comments between rows), the fresh/applied/mixed gate, and
the exclusion list against both a fixture tree and the real walk. The fast suite picks
the file up by its `tools/*.test.mjs` glob.
