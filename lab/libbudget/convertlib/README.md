# convertlib

The performance lab's sample rho library: the shape a JS/TS consumer
installs and calls. Built with `rho build --lib` — the dynamic shape's
four-file artifact set (`convertlib.wasm`, the loader glue `convertlib.js`,
`convertlib.d.ts`, `convertlib.abi.json`, plus the `package.json`
skeleton) — it carries the lab's laws for what a library experience
budget is:

- **Scalars, strings, Bytes and typed arrays cross the generated
  boundary**; the pass-through exports (`echoBytes`, `echoF32`) are the
  boundary's own cost with no kernel work inside, and `frameStats` is the
  composite (struct) return.
- **`toGray` is the realistic conversion kernel**: an RGBA8 1920x1080
  frame in across the boundary, a grayscale buffer out across the
  boundary, the lab luma kernel's BT.601 integer weights
  (`luma = (r*299 + g*587 + b*114) / 1000`).
- **The runtime core is provisioned, not vendored here**: this tree's
  `--lib` build is the dynamic shape, whose loader takes a core
  instance's exports (a core provider build's) and instantiates against
  the shared memory — the same law a page hosting several entry modules
  follows. A standalone packaging shape is not in this tree yet; the
  measurement record states that state.

## Rebuilding

```
pnpm build && node lab/libbudget.mjs --smoke    # shape check, no timing
pnpm build && node lab/libbudget.mjs            # the measured run + this README's numbers
```

`build/` is build output, not sources (`rho build --lib` writes the base
package and the `--wasm-opt` variant under it); the lab script builds
both fresh every run.

## Measured consumer experience

<!-- generated:libbudget begin -->
Every number here is generated from the lane's committed record (`lab/results/libbudget.json`, 2026-12-24) — never hand-written; regenerate with `node lab/libbudget.mjs --readme`. LOADED-MACHINE NUMBERS — the quiet gate refused (calibration 0.99x, load 3.69 >= 1.5); the run proceeded under the lab's loaded-era recipe (mins across interleaved rounds under the churn guard) and these walls are provisional floors; the walls-ledger row re-takes this record on a quiet machine

Sizes (measured facts, not targets — the project does not chase byte sizes):

| Artifact | Bytes |
| --- | ---: |
| convertlib.wasm (the library module) | 7,821 |
| convertlib.js (the loader glue) | 29,411 |
| convertlib.d.ts | 4,413 |
| convertlib.abi.json | 10,889 |
| runtime core (provider wasm) | 104,241 |
| runtime core (consumer module) | 139,698 |
| embedded single-file bundle (glue + module) | 39,751 |
| --wasm-opt module (fact only) | 6,559 |

Cold start (phase mins across fresh processes / fresh pages; total = the phases' sum):

| Host | import glue | core compile | core instantiate | lib read | lib compile | lib instantiate | first call | total |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Node | 3.2 | 0.25 | 0.13 | 0.22 | 0.06 | 0.72 | 0.03 | 9.36 |
| Chrome | 7.69 | 0.34 | 0.13 | 0.79 | 0.11 | 0.81 | 0.03 | 14.44 |

Boundary (first call into a fresh instance; steady state = min per-call over 7 rounds of fixed counts, churn-guarded):

| Shape | Node first (ns) | Node steady (ns) | Chrome first (ns) | Chrome steady (ns) |
| --- | ---: | ---: | ---: | ---: |
| plain JS (a,b)=>a+b | 458 | 2 | 5000 | 5 |
| add(i32,i32)->i32 | 2792 | 7 | 65000 | 7 |
| mix(f64,f64)->f64 | 584 | 6 | 45000 | 6 |
| count(string)->i32 | 9708 | 118 | 230000 | 571 |
| shout(string)->string | 7583 | 214 | 195000 | 790 |
| echoBytes(Bytes[256])->Bytes | 5459 | 694 | 190000 | 799 |
| echoF32(f32[256])->f32[] | 6167 | 857 | 170000 | 952 |
| frameStats(Bytes,w,h)->struct | 6125 | 273 | 285000 | 246 |

Conversion kernel `toGray` (RGBA8 1920x1080, 8 MiB in):

| Host | rho library | JS twin | rho/JS | rho MiB/s | checksum (equal everywhere) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Node | 4.45 ms | 2.47 ms | 1.8 | 1778.73 | 263376715 |
| Chrome | 5.1 ms | 2.67 ms | 1.91 | 1551.01 | 263376715 |

Levers (A/B, measured; every byte column above is a fact, not a target):

- bundling shape: the embedded single-file bundle loads at 0.969x the sibling pair's wall in Node, 0.955x in Chrome (cold-start totals 9.07 vs 9.36 ms Node, 13.79 vs 14.44 ms Chrome).
- --wasm-opt: the optimized module answers 1.0109x the base module's Node kernel wall (4.53 vs 4.48 ms) and 14.28 vs 14.44 ms cold start in Chrome — the lever's honest target is the wall, and the wall is what the gate guards; the byte columns in sizes are facts
- shared core: two loads against one core ride 0.9309x the two-core wall in Node, 0.8673x in Chrome (7.01 vs 7.53 ms Node, 8.56 vs 9.87 ms Chrome).

Soft budgets ride the record's `budgets` block (the record's own measured floors x named multipliers — provisional until the walls-ledger re-take supplies quiet numbers; a quiet machine can only answer faster, so a loaded floor with headroom is a valid upper budget, and the gate re-derives nothing: it checks these); `node lab/libbudget.mjs --gate` is the regression gate and asserts them only on a quiet, calibrated machine.
<!-- generated:libbudget end -->

The section above is generated from the lane's committed record — never
hand-written. Regenerate it with `node lab/libbudget.mjs --readme`; the
lane's test pins the committed section to the committed record. The soft
budgets the record derives ride its `budgets` block, and
`node lab/libbudget.mjs --gate` is the regression gate: it asserts the
budgets only on a quiet, calibrated machine (the fixed-kernel calibration
inside its band, the 1-minute load average under the recipe's bar, the
churn probe on every batch, the clock re-validated immediately before
asserting) and skips with the named reason anywhere else.
