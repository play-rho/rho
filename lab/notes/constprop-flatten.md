# The constprop chain flatten: a refuted lever, kept as a record

The candidate: lazy chain flattening (path compression) in the constprop
pass's Layer resolution — a resolution whose base-chain walk passes
`FLATTEN_CHAIN_LAYERS` (16) folds the walked chain's effective state into
the querying layer's own tables, so the layer's next reads and every
descendant's walk answer in O(1) instead of re-walking. Implemented whole,
differential-proven byte-identical, then REFUTED by the A/B: the pass
window on the shape it targets runs **5.7-7.0x slower**, and the census
says why — the lever re-enters through the resolver exactly the per-layer
table-copy storm the copy-on-write lever removed. The code is reverted;
the measurement, the harness and this note are the landing.

## Why the candidate looked right (the survey numbers)

The fresh compspeed profile (min-of-2, this tree, master `ded35a484`)
ranks the phases: emit 763 ms (15.8%), check 720 ms (14.9%),
**constprop 602 ms (12.4%)**, rc 332 ms — the pass family every prior
constprop lane worked (the coalesce quadratic, the per-arm COW clone, the
pin bound). The resolve-side census (a depth probe over the dist build,
`ARMS=20000`):

- 239,414 resolutions, average walk 34.4 layers;
- depth histogram: <=2:83,508, <=4:3,120, <=8:6,240, <=16:12,480,
  <=32:24,860, <=64:49,664, <=128:59,542 — **56% walk past 16 layers,
  25% past 64**;
- 33,566 distinct querying layers issue those deep walks (~4 each);
- the `RESOLUTION_PIN_LAYERS` memo hit 19,997/239,414 (~8%): a nested
  match chain gives every arm its own base, so no shared ancestor holds
  the pin and the repeat reads re-walk.

That is the reading the lever attacked: a resolution past the threshold
folds the chain's effective state (binding/fresh/consts, exact size,
`killed` verbatim, caches cleared, `base := null`) into the querying
layer's own tables.

## The exactness work (knowledge for any future attempt)

The differential corpus caught three real divergences before the lever
was byte-clean. They are recorded because ANY chain-compression attempt
in this pass walks into all three:

1. **Prefix-only fold drops the tail.** The resolution's walk stops at
   its hit layer, so the layers it pushed are only the chain's prefix.
   Setting `base := null` after folding just the prefix silently drops
   every binding below the hit (the deep-shell shape's root-held `c`
   vanished; a fold read stale and the lever under-folded). The flatten
   must re-collect the FULL chain from `this.base` to null.
2. **`fresh` is relative to the split parent, not the walk's root.** The
   joins read `fresh` as "the parent never held this key" (the
   pinUnbound branch) versus the parent held it (killed-at-join,
   `killBound`). Rebuilding the set as "keys that entered the fold while
   absent" marks root-held keys fresh — a parent-held key's disagreement
   flips from killBound to the inert pinUnbound, the parent keeps the
   stale value, and the fold goes stale (the deep-shell pin's exact
   shape). The rebuilt set is: keys of the querying layer's OWN delta
   absent from the chain's effective state (the split parent's view) —
   the same classification `set`/`mint` make on the live chain.
3. **`set`'s captured binding map strands the write.** `set()` captures
   `this.binding` at entry and calls `this.get(local)` (the `had` probe)
   before writing — and that get is exactly what fires a deep flatten,
   which REPLACES the container objects. The write then lands in an
   orphaned map while the layer keeps the stale chain answer (the lever
   folded `c * 2` to 0 against the just-written 5). The write must
   re-read the live `this.binding` after the probe.

With all three fixed, the differential corpus (7 shapes incl. two deep
generators, imgkit, heart-svg) went byte-identical and the compiler suite
ran 6054 pass / 0 fail — the lever is answer-exact on everything the
gates compile (claimcheck's corpus ran GREEN=1037 RED=0 through the
intermediate lever build; the final build's byte identity rides the A/B's
own differential corpus). The refutation is purely about cost.

## The refutation (the fold-cost census + the A/B)

**The census.** The pass's own counter (`flattenedEntries`, the honest
copy tally) reads **17,036,766 entries folded on big-match@20000**
(across ~33.5k flattened layers ≈ 508 entries/layer — the COW tables sit
at the `BLOCKING_TABLE_CAP` on exactly the shapes that walk deepest,
because the merge cascades write per-arm disagreement entries at every
level). Full-state compression per queried layer is therefore the
per-arm clone storm the copy-on-write lever removed
(`lab/results/constprop-cow-corpus.json`) re-entering through the
resolver. The committed A/B (3 interleaved rounds per kernel, sides
alternating, the calibration kernel read per round — every round's
calibration stayed inside the 2.5x factor, worst 1.637; the per-round
1-minute load peaked 113.7, under the saturation bar; byte identity
asserted per pair and across the differential corpus before any timing;
the record: `lab/results/constprop-flatten.json`):

| kernel | pass window base → lever (ms) | pass ratio | whole ratio |
|---|---:|---:|---:|
| big-match@20000 | 945.29 → 4162.61 | **4.404** | 1.42 |
| big-match@5000 | 119.01 → 628.17 | **5.278** | 2.187 |
| loop-match@20000 | 377.09 → 520.04 | **1.379** | 0.986 |
| deep-shell@80 | 0.42 → 1.46 | **3.476** | 1.274 |
| many-functions@2000 | 49.85 → 51.45 | 1.032 | 0.96 |
| generic-heavy@2000 | 18.19 → 17.03 | 0.936 | 0.911 |
| wide-struct@4000 | 1.2 → 1.07 | 0.892 | 0.969 |
| imgkit | 31.39 → 32.48 | 1.035 | 1.114 |

The losses concentrate exactly where the flatten fires — the
deep-match/deep-shell shapes — and everything else sits at parity: the
refutation is mechanism-shaped, not noise-shaped.

**The surviving variant, and why it stays untaken.** Bounding the
flatten to CHEAP chains (fold refused when the walked chain's delta mass
exceeds a small cap) keeps the fold cost bounded and leaves big-match at
parity — but then no committed workload moves: the deep-walk shapes are
exactly the cap-sized ones, and the cheap-deep shapes (deep if-chains
with few locals) exist in no benchmark, example or std unit's hot path.
That is the rcvlen survey's stage-B/C verdict verbatim — a lever that
moves no committed benchmark is recorded, not taken.

## What would have to be true

A chain-compression lever in this pass needs a structure that answers
without copying the state and without dropping the layer laws — e.g. a
shared per-chain flat view rebuilt only at merge boundaries (the join
already walks the deltas), or jump pointers to the nearest
delta-carrying ancestor with the pin memos moved onto the jump targets.
Both are pass restructurings, not resolvers-side patches; the pins above
are the soundness map for whoever attempts them.

## Artifacts

- `lab/constprop-flatten-ab.mjs` — the re-runnable A/B (the header
  spells the base-snapshot regeneration).
- `lab/results/constprop-flatten.json` — the committed record.
- The reverted lever: `git log` on this lane carries the exploration;
  `packages/compiler/src/constprop.ts` is byte-identical to master at
  the lane's fork point.
