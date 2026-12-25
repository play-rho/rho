# Why is my module slow or large?

The two questions every rho programmer asks eventually, and the tools that
answer them. They ship in the CLI — `rho build --report` measures the
module's bytes, `rho run --report` and `--mem-report` measure what a run
did to the heap, the leak check and the trap line come home with every run,
`rho bench` and the lab's walls ledger measure seconds — and this doc walks
each one against a real program, quoting what the command actually printed.

The law this doc follows is the repository's own, applied to prose: nothing
is claimed that was not run. Every output below is one a command here
produced, against the fixtures committed beside it under
`lab/perf-walkthrough/` (the walkthrough's programs; the commands are
spelled from a repository checkout where `rho` means the built CLI,
`packages/cli/dist/cli.js`). `rho help <command>` is the authoritative and
current manual for everything shown — when this doc and the help disagree,
the help is right.

## Part 1 — Why is my module slow?

First split the question in two: slow to **compile**, or slow to **run**?
The tools differ, and the split is usually obvious from the symptom (a
build that hangs vs. a program that crawls).

### Slow to compile: the step lines, the cache

`rho run --verbose` (and `rho build --verbose`) adds the per-step lines to
stderr, the compile among them, each with its wall time. The project below
is `lab/perf-walkthrough/bigscan` (`rho.toml`, `src/main.rho`,
`src/numeric.rho`); the three runs are a cold build, a warm one and a
`--no-cache` one:

```console
$ rho run lab/perf-walkthrough/bigscan --quiet --verbose
verbose: compiled the project in 70 ms
$ rho run lab/perf-walkthrough/bigscan --quiet --verbose
verbose: served the project's compile from the cache in 0 ms
$ rho run lab/perf-walkthrough/bigscan --quiet --verbose --no-cache
verbose: compiled the project in 85 ms
```

The gap is the shared compile cache, `.rho-cache/` beside the manifest: an
entry stores the compiled module plus every input the compile loaded, each
with its content hash, and a lookup re-hashes all of them — any edit
anywhere in the project's import closure misses, and a hit answers bytes
identical to what the same compile would have produced. So the cache cannot
serve a stale module: the edit you just made moved a hash, the next compile
is real (the 70 ms and the 85 ms lines above are both real compiles —
these rode a loaded machine, load average ~10 on 12 cores; the durable
fact is the order of magnitude between a compile and a cache hit, and the
quiet-machine procedure below is how to take your own numbers). When you
*suspect* the cache anyway — a run behaving like yesterday's source for
any reason — `--no-cache` is the escape hatch: compile fresh, touch no
entry.

For a slower-than-expected compile with no cache excuse, the lab's phase
profiler is the tool: `lab/compspeed-profile.mjs` times the pipeline pass
by pass over its corpus, and its committed readings
(`lab/results/compspeed-*.json`, ledger rows in `lab/walls-ledger.json`)
show the shape to expect — a handful of passes (constant
folding/propagation, emit, the inliner) carrying most of the wall, with
the corpus's per-file walls beside them.

### Slow to run: the run report

`rho run --report` recompiles with the run instrumentation on — three
counter words per function (allocations, dups, drops) — and prints one
line per function whose counters moved, after the run. The fixture is
`lab/perf-walkthrough/churn.rho`: two functions build the same string,
one by repeated concatenation (`s = s + "x"`, which rebuilds the whole
string each time) and one by append (`s += "x"`), 60 calls each of 40
iterations of 22 appends:

```console
$ rho run lab/perf-walkthrough/churn.rho --report
run report for lab/perf-walkthrough/churn.rho
live objects at exit: 0
counters slowJoin 52800 52860 52860
counters fastJoin 52800 60 60
counters main 0 0 120
```

Read the rows as the allocation story by function. An allocation is
attributed to the function whose code causes it — an object construction
or a call to an allocating runtime helper — and a callee's traffic stays
in the callee's row. `slowJoin` and `fastJoin` constructed the same
52,800 objects (60 × 40 × 22 appends); the dups and drops are where they
part ways. `slowJoin`'s 52,860 dups are the old string's bytes being
copied into every new one — the O(n²) shape a rebuild-per-append loop
writes. `fastJoin` dups nothing to speak of (60), and `main`'s row is
quiet except for dropping the 120 strings the two halves returned. The
counters are load-independent — they count sites, not seconds — which is
what makes them the first evidence to reach for on a busy machine.

One caveat the report teaches by silence: a callee the inliner folded
into its caller has no row of its own. `lab/perf-walkthrough/tiny-callee.rho`
is a one-statement allocating helper called from a loop — its traffic
rides `main`'s line:

```console
$ rho run lab/perf-walkthrough/tiny-callee.rho --report
run report for lab/perf-walkthrough/tiny-callee.rho
live objects at exit: 0
counters main 10 0 10
```

That silence is itself an answer — the traffic you are hunting rides the
caller's row — and it is why the churn fixture's functions carry bodies
deliberately past the inliner's budget: so the rows stay separate.

The counters tell you *where*; whether it *matters* in seconds is the
next question, and the honest way to ask it on any machine is to let the
program time its own halves. `lab/perf-walkthrough/churn-timed.rho` is
churn with `std/clock` around each half:

```console
$ rho run lab/perf-walkthrough/churn-timed.rho
slow half: 7.174459000000013 ms, append half: 0.28145799999998644 ms
```

Both halves rode the same loaded box, so the ratio (~26x here, and it
moves with the machine) is the evidence, not either wall. The heap the
two halves churned is `--mem-report`'s to summarize — the allocator's
totals after the run:

```console
$ rho run lab/perf-walkthrough/churn.rho --mem-report
mem report: 53340 allocations, 53340 deallocations, 0 live objects, 0 live bytes (high-water 2560), 1 page
```

Allocations and deallocations balance, nothing is live at exit, the
high-water mark says the whole loop's working set never exceeded 2,560
bytes — the churn was a throughput problem, not a memory problem, and the
report just told you which kind of fix to go looking for.

### Measuring seconds honestly: the quiet gate and the walls ledger

`rho bench` measures `*.bench.rho` files (`lab/perf-walkthrough/scan.bench.rho`
carries the window-scan kernel) through std/bench's protocol — warm-up,
timed rounds, per-kernel best and median. It refuses to report numbers on
a machine it cannot vouch for: a calibration kernel guards the clock, the
one-minute load average guards the machine, and a refusal prints both:

```console
$ rho bench lab/perf-walkthrough/scan.bench.rho
gate: calibration 8.0ms vs reference 8.0ms (1.01x, healthy), load 1m 9.93 (bar < 1.50)
error: machine not quiet (calibration 1.01x, load 9.93) — the guard's band is 2.50x (@play-rho/compiler/calibration, re-exported by wall-pins.ts) and the recipe's quiet bar is load < 1.50 (notes/wall-measurement-recipe.md); no numbers were reported (take the measurement on a quiet machine, or override with --force and say so when quoting)
```

That refusal is the rule this whole doc's numbers obey: a wall quoted
without its load is not evidence. `--force` overrides, loudly; the
committed records never needed it quietly.

When you want a number that outlives your machine's mood, the repository's
own yardstick is the walls ledger, `lab/walls-ledger.json`: every
`lab/results/` record that carries measured timings, one row each naming
the record, its harness, and the exact command that re-takes it
(`retake.command`), plus the headline fields a re-take must reproduce.
The four-kernel record the perf gate judges is `lab/results/baseline.json`
(taken 2026-12-21 on an Apple M4 Pro at a 1-minute load of 74.16 — the
machine block names it beside the numbers); its mandel row is
the shape every row shares:

```json
{"name":"mandel", "rho_ms":219.01, "rust_ms":198.18, "ratio_rust":1.11,
 "load_1m":"74.16", "cpu":"Apple M4 Pro", "date":"2026-12-21"}
```

Mandelbrot escape counts, f64, 1600x1000 grid: rho at 219.01 ms against
Rust-on-V8's 198.18 — 1.11x, with the load it rode named in the record.
The CLI reads the same records back as regression baselines:
`rho bench --baseline <record>` accepts a lab record's
`kernels.<name>.rho_ms` beside its own `--json` shape and exits 1 when a
kernel regresses beyond the noise bar (the record's `noise_bar`, else
the recipe's 1.50x) — the record's kernels must match the bench set by
name, which is exactly the discipline that keeps a baseline honest. The
committed records are the machine-checkable answer to "how fast is rho
supposed to be"; your `rho bench` runs are how you check your program
against *your* machine.

### When the run dies on the way: the trap line and the shadow stack

A run that traps ends before any report prints — so the first tool for a
dying run is the trap itself, which every run prints with a file, line
and column:

```console
$ rho run lab/perf-walkthrough/trappy.rho
error: index 8 out of bounds (length 8) at lab/perf-walkthrough/trappy.rho:5:17
```

`--debug` builds the run with the overflow traps and the shadow call
stack on: the failing line then comes home with the chain of calls that
led there, one frame per active call, innermost first, each naming its
caller and call site:

```console
$ rho run lab/perf-walkthrough/trappy.rho --debug
rho: rho run: mode dev (command default); no manifest ([build] defaults); debug = true (explicit option)
error: index 8 out of bounds (length 8) at lab/perf-walkthrough/trappy.rho:5:17
at readEntry (lab/perf-walkthrough/trappy.rho:31:17) ← dispatch (lab/perf-walkthrough/trappy.rho:62:14) ← main (lab/perf-walkthrough/trappy.rho:71:10)
```

The trap line names the failing read inside `mix` (line 5); the stack
names who called it — `readEntry` at its first `mix` call, `dispatch`,
`main`. Note what the chain does not show: small callees the inliner
folded away are not frames, because they were not calls on the machine's
stack — the fixture's bodies are padded past the inliner's budget so the
chain survives for the demo. The debug build's instruments cost real
bytes (see the `rho_debug` section in Part 2) and change the module, so
it is a diagnostic build, not the release shape; `debug = "full"` adds
the step hook at every statement boundary — the surface `rho-dap` (the
debug adapter) drives for stepping and locals — and the report shows its
weight as its own line.

### The leak verdict

Every run's exit is checked: a `main` that returns but leaves heap
objects alive fails the run, exit 1, with the histogram under the line —
the type and the allocation site per object, and the fix note naming the
weak reference that breaks a cycle. `lab/perf-walkthrough/leaky.rho` is
two nodes pointing at each other:

```console
$ rho run lab/perf-walkthrough/leaky.rho
error: 'lab/perf-walkthrough/leaky.rho' leaked — 4 live objects alive at exit (a run that leaks fails by default)
leak report: 4 live objects at exit
  2 × Node (allocated at lab/perf-walkthrough/leaky.rho:8, lab/perf-walkthrough/leaky.rho:9)
  2 × Option[Node] (allocated at lab/perf-walkthrough/leaky.rho:10, lab/perf-walkthrough/leaky.rho:11)
leak fix: break the cycle with a weak reference — store 'Weak.new(x)', read it back with '.upgrade()' — or drop every owner before main returns; '[build] allow-leaks = true' turns this check off
```

The counter the check reads is the module's own `__rho_live_objects()`
export — the same function a host (the web glue, the register, the
playground runner) calls to read the heap after any drive; the law lives
in `spec/abi.md`'s memory chapter. The check also survives a trap — the
alloc log lives in linear memory and outlives the failing run — so
`--leak-report` on a run that both traps and leaks renders the histogram
under the trap line:

```console
$ rho run lab/perf-walkthrough/trapleak.rho --leak-report
error: index 5 out of bounds (length 1) at lab/perf-walkthrough/trapleak.rho:14:10
leak report: 5 live objects at exit
  2 × Node (allocated at lab/perf-walkthrough/trapleak.rho:8, lab/perf-walkthrough/trapleak.rho:9)
  2 × Option[Node] (allocated at lab/perf-walkthrough/trapleak.rho:10, lab/perf-walkthrough/trapleak.rho:11)
  1 × Array (allocated at runtime helpers)
leak fix: break the cycle with a weak reference — store 'Weak.new(x)', read it back with '.upgrade()' — or drop every owner before main returns; '[build] allow-leaks = true' turns this check off
```

(The fifth is the fixture's own array — its allocation site is the
array-new helper main called, and the trap fired before its drop.) A
daemon that leaks by design opts out with `[build] allow-leaks = true`,
and the opt-out rides the module's `rho_abi` record — a prebuilt module
keeps its law.

## Part 2 — Why is my module large?

### The build report: where the bytes sit

`rho build --report` measures the emitted module after the build — the
whole answer to "where did the bytes go" in one text block. The project
is `lab/perf-walkthrough/bigscan` again:

```console
$ rho build lab/perf-walkthrough/bigscan --report
wrote lab/perf-walkthrough/bigscan/target/bigscan/bigscan.wasm (10592 bytes)
build report for lab/perf-walkthrough/bigscan/src/main.rho -> .../bigscan/target/bigscan/bigscan.wasm
module 10592 bytes; code section 9183 bytes in 27 bodies; data section 127 bytes
string pool 3 literals, 96 bytes (pruned 1 literals, 24 bytes)
imports 2: wasi_snapshot_preview1.fd_write, wasi_snapshot_preview1.proc_exit
externs kept 0, dropped 0
tree-shaken 5: builtins.panicHookFire, numeric.rescale, numeric.table, numeric.tableLen, numeric.windowMax

user functions (2 bodies, 3557 bytes)
fn main 410 bytes; kept: main (program entry)
fn numeric.windowSum 3147 bytes; kept: main (program entry) -> numeric.windowSum (called by main)
runtime helpers (24 bodies, 5611 bytes)
rt rho_alloc 343 bytes
rt rho_dup 26 bytes
rt rho_drop 2265 bytes
rt __rho_live_objects 5 bytes
...
start wrapper (1 bodies, 11 bytes)
rt _start 11 bytes

units (user code only) 2
unit lab/perf-walkthrough/bigscan/src/main.rho: 1 bodies, 410 bytes
unit lab/perf-walkthrough/bigscan/src/numeric.rho: 1 bodies, 3147 bytes

data blocks 2
data string pool @4096 96 bytes; roots: main
data source name @3904 16 bytes
```

(Both `...` lines hide nothing you need — the first elides the build's
output path prefix, the second the twenty runtime-helper lines between
`__rho_live_objects` and the start wrapper, each named with its bytes in
the full output — and the weights are the code section's own entry
sizes: the entries plus the one count prefix per group sum to the
section payload, a sum the compiler pins against a plain decode of the
module.)
The read:

- **`fn` lines** are the user functions the build kept, each with the
  chain of reasons tree-shaking kept it. `numeric.windowSum` is 3,147
  bytes because `main` calls it; `main` is 410 because it is the entry.
- **`rt` lines** are the runtime helpers the module actually uses,
  demand-included. `rho_drop` at 2,265 bytes is the drop walk — a
  by-product of having heap types at all, identical across most modules,
  and *not* something your source made big.
- **`tree-shaken`** names what did not make it: `numeric.rescale` (no
  root reaches it), and `numeric.table`, `numeric.tableLen`,
  `numeric.windowMax` — kept-source functions that vanished because the
  inliner folded their small bodies into `main`, after which nothing
  reachable referenced the originals.
- The **string pool** line shows both halves of the pool's law: 3
  literals, 96 bytes carried, and 1 literal (24 bytes) pruned because no
  kept code referenced it.
- The **units** split is the multi-file answer — in this project
  `numeric.rho`'s one kept body IS the module's user code, `main.rho`'s
  the rest. If one import dominates this list, that import is your size.
- The **data blocks** carry their roots, so a pool's bytes trace to the
  functions that keep it alive.

`--report=<file>` writes the same text to a file (`-` and the bare flag
mean stdout); the report is measurement only — a reported build emits
bytes identical to an unreported one, pinned by checksum in Part 2's
closing section.

### `--report=why:<symbol>`: one item's keep chain

The full report answers "where are the bytes"; the `why:` form answers
"why is THIS item here" — one symbol, one chain, nothing else. Four
questions, four answers:

```console
$ rho build lab/perf-walkthrough/bigscan --report=why:numeric.windowSum
why numeric.windowSum
fn numeric.windowSum 3147 bytes
kept: main (program entry) -> numeric.windowSum (called by main)
$ rho build lab/perf-walkthrough/bigscan --report=why:numeric.rescale
why numeric.rescale
numeric.rescale was tree-shaken: no kept root reaches it — the module's roots are the program entry (main), the pub exports, the library doors, and the rooted hook families.
$ rho build lab/perf-walkthrough/bigscan --report=why:rho_drop
why rho_drop
fn runtime 2265 bytes
kept: the demand-included runtime machinery (the code section's inclusion set, no keep chain)
$ rho build lab/perf-walkthrough/bigscan --report=why:no/such.fn
no kept item named 'no/such.fn' in this build's report — the report carries 2 kept functions, 5 tree-shaken, and 2 data blocks; spell a function's IR name (or unit/leaf form) to follow one.
```

The symbol spells a kept function's IR name (the `unit/leaf` form works
too — `std/json.parse` resolves to the IR's `json.parse`), a
tree-shaken name, or a runtime helper. A data block's bytes trace
through the roots its `data` line names in the full report: the pool's
roots are the kept functions whose code mentions its literals, and
`why:` on one of those names prints the chain that keeps — and so keeps
the block alive. The refusal is the map of everything the report holds,
so a wrong guess still moves you forward. (Each answer's build also
prints its own `wrote ...` line first, as every build does; elided
above.)

### Tree-shaking's edges

The module's roots are the program entry, the `#[export]`ed pub
functions, the library doors and the rooted hook families; everything
unreachable from those is dropped before emission. Two edges of that
law explain most "why is my module large" surprises.

**An unused import costs almost nothing — a used one drags its family
in.** The trio under `lab/perf-walkthrough/` is one program in three
versions: `no-import.rho` (no std import), `unused-import.rho` (imports
`std/json` and `std/iter`, uses neither) and `used-import.rho` (one
`json.parse` call):

```console
$ rho build lab/perf-walkthrough/no-import.rho -o /tmp/ni.wasm
wrote /tmp/ni.wasm (5891 bytes)
$ rho build lab/perf-walkthrough/unused-import.rho -o /tmp/ui.wasm --report
wrote /tmp/ui.wasm (7214 bytes)
build report for lab/perf-walkthrough/unused-import.rho -> /tmp/ui.wasm
module 7214 bytes; code section 5919 bytes in 25 bodies; data section 142 bytes
string pool 3 literals, 84 bytes (pruned 35 literals, 1608 bytes)
tree-shaken 227: bigint.add, bigint.addOne, bigint.bitLen, bigint.compare, … (the line names all 227)
$ rho build lab/perf-walkthrough/used-import.rho -o /tmp/wi.wasm
wrote /tmp/wi.wasm (50499 bytes)
```

The unused import's 227 names (json's parser and serializer, the bigint
engine under its number handling, text's family iter pulls) all
tree-shake away, and their string literals prune with them — 35
literals, 1,608 bytes — leaving the module 1.3 KB over the no-import
build. But one *used* call — `json.parse` alone — pulls the decode path
it needs, the helpers that path calls, and the literals they name:
43 KB more. That is the trade to read when an import shows up in your
units split: the import itself is free; the first call into it sets the
price.

**Small helpers are not in the module — they are in their callers.**
`numeric.table` is nine lines of source with no byte in the module: the
inliner folded it into `main`, the emitter's reachability walk found no
remaining reference, and the report lists it under `tree-shaken` with a
note's difference from `numeric.rescale`, which nothing ever called. If
a function you can see in your source has no `fn` line, the `why:` form
on its name tells you which of the two happened.

### `--compare`: what moved between two builds

Sizes are relative: the question is usually "what did my edit cost".
Build one report before the edit, one after, and `--compare` folds them
into per-function deltas — changed, new and gone, totals on the header
line. The walkthrough's edit: three rungs deleted from `windowSum`'s
division ladder (`/79`, `/83`, `/89`):

```console
$ rho build lab/perf-walkthrough/bigscan --report=prev-report.txt
wrote lab/perf-walkthrough/prev-report.txt (1757 bytes)
$ # ... delete the three rungs from src/numeric.rho ...
$ rho build lab/perf-walkthrough/bigscan --report=- --compare lab/perf-walkthrough/prev-report.txt
compare against lab/perf-walkthrough/prev-report.txt: per-function bytes 9179 -> 8840 (-339); code section 8844 bytes
cmp numeric.windowSum 3147 -> 2808 (-339)
```

(The build also printed its full report — `--report=-` means stdout —
before the comparison; the two `compare` lines are the tail of that
output.)

Only movement is listed — an unchanged module says so in one line — and
when both the new report and the comparison name the same file, the
deltas are over the file's old contents (the previous report is read
before the new one lands). The formats are machine-stable (fixed line
prefixes: `fn `, `rt `, `cmp `, `counters `), so this is the seam your
own scripts read.

### The web glue's `--inline-max-bytes`

For `rho build --web`, the size question turns practical: does the
module ride in the glue as base64, or get fetched beside it? The
threshold decides — `--inline-max-bytes <N>` embeds the module when it
fits (`[web] inline-max-bytes` spells the same), default 0, never:

```console
$ rho build lab/perf-walkthrough/bigscan --web -o /tmp/webout/big.wasm --inline-max-bytes 20000
wrote /tmp/webout/big.wasm (10592 bytes)
wrote /tmp/webout/big.js (glue, 0 exports)
wrote /tmp/webout/big.d.ts (glue declarations)
note: the glue embeds the module (10592 bytes, at or below the --inline-max-bytes threshold) — load() needs no sibling fetch
$ rho build lab/perf-walkthrough/bigscan --web -o /tmp/webout/small.wasm --inline-max-bytes 100
wrote /tmp/webout/small.wasm (10592 bytes)
wrote /tmp/webout/small.js (glue, 0 exports)
wrote /tmp/webout/small.d.ts (glue declarations)
```

At or below the threshold: one self-contained `.js`, `load()` needs no
sibling fetch, and the note says so. Above it: the module ships as its
own `.wasm` beside the glue and the glue fetches it — no note, because
nothing was hidden. (The base64 body itself costs ~4/3 the module's
bytes inside the glue; the threshold is where you decide that premium is
worth one fewer request.) The debug build's instruments change this
arithmetic — a `--debug` or `debug = "full"` build carries the overflow
checks and the shadow-stack bookkeeping in every body, and a
`debug = "full"` build carries the `rho_debug` section the report shows
against the code section:

```console
rho_debug section 64 bytes (1 frames, 2 locals, 4 steps) against code section 627 bytes
```

(from a five-line project built with `debug = "full"` in its manifest,
for scale) — so an instrumented module that just fits your threshold may
not fit once you debug it, and that line is how you check before
shipping.

### The byte-identity law

One law underwrites every number in this part: two builds with the same
inputs are byte-identical, and a measurement never moves a byte. The
checksum, taken over the walkthrough's own builds:

```console
$ rho build lab/perf-walkthrough/bigscan -o /tmp/plain.wasm
$ rho build lab/perf-walkthrough/bigscan -o /tmp/rep.wasm --report=/tmp/rep.txt
$ shasum -a 256 /tmp/plain.wasm /tmp/rep.wasm
1f604bd9bb5ee7520077fb07b35b760c82336331504a4e034233f9d506c42f8d  /tmp/plain.wasm
1f604bd9bb5ee7520077fb07b35b760c82336331504a4e034233f9d506c42f8d  /tmp/rep.wasm
```

Reported or not, the module is the same bytes. The law's fine print is
worth one probe: "same inputs" means the same source **bytes** — the
bounds checks bake their failing sites' source byte offsets as
immediates, so even a comment shifts every offset after it and moves the
module. Adding ` // probe comment` to one constant's line and rebuilding
changed the checksum (then changing it back restored it, byte for byte):

```console
$ shasum -a 256 /tmp/d.wasm /tmp/c.wasm        # before / with the comment
1f604bd9bb5ee7520077fb07b35b760c82336331504a4e034233f9d506c42f8d  /tmp/d.wasm
8eed4a526b085db57e1c142221aed4f42595b506a5e0de308e84f8b79ca64e81  /tmp/c.wasm
```

Deterministic, not frozen: identical inputs, identical bytes; moved
inputs, moved bytes — and that is what "moving bytes" means here.
`--compare`'s deltas describe code-section movement between builds, the
cache hit returns the same bytes a compile would have written,
`--opt none|size|speed` picks which passes run with identical program
results at every level — and none of the measurement surface
(`--report`, `--compare`, `--mem-report`) participates in the output.
Measure freely; the artifact does not notice.

## Part 3 — When the answer is the compiler

Sometimes the walkthrough ends at a pass, not at your source: the
program is already the shape the tools recommend, and the remaining
question is what the compiler itself does about it. That answer is
committed, measured, and checkable — never a promise.

- **The pass list is the spec.** `spec/internals/pipeline.md` spells the
  pipeline in order — the inliner and its budgets, constant
  folding/propagation with block-local GVN, bounds-check elision, the
  loop passes, escape promotion, RC insertion — and `spec/internals/memory.md`
  holds the escape-promotion law: a struct constructor whose every use
  stays in its function never allocates at all. When the run report
  shows a hot constructor allocating, check whether it escapes; the
  fix is usually a scope, not a rewrite.
- **The levers are measured, in records.** Every optimization the
  compiler landed has an A/B record under `lab/results/` —
  `bounds-elision-{before,after}.json`, `unroll-*.json`,
  `const-use-*.json`, `chain-ride-*.json`, `escape-stack.json`,
  `vec-prize.json`, `bulk-copy-fill-*.json`, `static-closures-ab.json`
  and the rest — each with its harness committed beside the corpus it
  measured, each a row in `lab/walls-ledger.json` whose `retake.command`
  re-runs it. The honest verdicts are part of the same law: rows exist
  for measured NO-OPs too (`registry-intern-scale.json` — the probe
  found the linear intern trivial at every scale it can reach, so the
  code stays), and a refused rewrite is recorded with its numbers, not
  silently dropped.
- **The gate is a ratio with a name.** The release gate's perf-record
  leg judges the committed four-kernel record against the perf law —
  every kernel within 1.5x of Rust on V8 — and the runner prints each
  kernel's current ratio when it does. `docs/release-gates.md` spells
  the full list.

So the walkthrough's last step is the same as its first: run the tool
that measures the thing you are asking about, and read the record that
committed the answer.
