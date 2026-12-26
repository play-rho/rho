# The dead-file sweep — every file nothing references, reads, builds, tests or documents (2026-12)

The full-tree sweep for 0.1.0: orphaned files, broken references, stale
tracked artifacts, scratch droppings, and the public surface no program
reaches. Method first, then the ranked findings, each with the one
re-proof command that re-proves its deadness at apply time, then the
apply plan.

## Method

The scan ran over all 3,345 tracked files (`.git`, `node_modules`, `dist`,
generated `.rho.d.ts` excluded; `/tmp` and `node_modules` out of scope):

1. **Basename token index.** Every tracked file's content was tokenized;
   a file whose basename appears in no *other* tracked file is a
   candidate. 1,255 candidates.
2. **Query-form refinement.** Each candidate re-checked under four
   forms — basename, extension-less stem, `.ts`→`.js` (the TS import law
   writes `./foo.js` for `foo.ts`), and full path. 871 stayed at zero.
3. **Entry-point rules.** A zero-reference file is still alive when a
   mechanism names it without spelling it: package.json script globs
   (`node --test test/*.test.mjs`, `dist/test/*.test.js`, the root
   `ls tools/*.test.mjs`), `readdirSync` walkers (std fixtures, examples,
   tests/{examples,language,kernels,ndarray,std-docs,syntax,threads},
   `lab/mem/probes`, `tools/fuzz-seeds`, showcase corpora), generated
   route tables (`prepare.mjs` writes `app/data/generated/libs-routes.ts`,
   which names the generated pages), and template-derived paths
   (`demo/electron`'s `fetch('../probes/${probe.file}.stdout')`).
   Applying the rules cleared 849 of the 871 — every package's `src/`
   TS file is imported somewhere, every `test/*.test.*` is a glob entry,
   every vendored fixture corpus is walked.
4. **Path-reference scan.** All path-like tokens in every tracked text
   file were resolved against the tree (root-relative, then relative to
   each ancestor of the mentioning file). Raw output 9,225; after
   filtering build-output paths (`dist/` — they exist after a build),
   site routes (`docs/guide` — a URL, not a file), gitignored write
   targets (`lab/scratch`, `tools/fuzz-fail`, `lab/.cachestat-old-dist`,
   `lab/results/walls-retake/` — created on first re-take), bare
   module-import strings, and sentence-boundary regex artifacts
   (trailing `.`/`-`), **two live breakages and three documented-stale
   clusters** remain (below).
5. **Public-surface scan.** Every `pub` declaration in
   `packages/rho-libs/*/src/**.rho` and `packages/std/src/**.rho`
   (1,024 symbols) word-searched across every other tracked file.
   102 symbols have no `.rho` call site anywhere; 46 of them have zero
   mentions of any kind.

## Findings

### SAFE-DELETE — mechanically dead (2 files, one retired subsystem)

| File | Why it is dead | Re-proof |
|---|---|---|
| `tools/esbuild-examples.mjs` | The esbuild virtual-module plugin (`import examples from "examples:playground"`). The React Router re-platform (1b1e8ba36) moved example embedding into `prepare.mjs`'s generated data; nothing imports the plugin — no site build wiring, no vite/esbuild config, no test. Its only reference is the type-declaration companion below. | `rg -l "esbuild-examples" --glob '!node_modules' .` → itself only |
| `tools/examples-modules.d.ts` | Declares the plugin's virtual modules (`examples:playground`, `examples:bench`) for type-check time. No tracked file contains those module specifiers outside the dead pair. | `rg -n "examples:(playground|bench)" --glob '!node_modules' .` → the two dead files only |

`tools/examples.mjs` stays: `listExamples` is consumed by
`tools/examples.test.mjs` and the site's generators.

### BROKEN REFERENCES — live code pointing at missing files (2)

| Site | Missing target | Effect | Re-proof |
|---|---|---|---|
| `lab/mem/run.mjs:106` (`WORKLOADS`) | `examples/big-integer.rho` | An unfiltered `node lab/mem/run.mjs` throws at `readFileSync` — the mem driver cannot run its real-workload leg since the example was retired. The same missing name rides `lab/notes/examples-audit-2026-12.md` and three `lab/results/*.json` provenance records (historical, fine). | `ls examples/big-integer.rho 2>&1; rg -n "big-integer" lab/mem/run.mjs` |
| `lab/cliboot-ab.mjs:211` | `examples/hello.rho` | existsSync-guarded, so no crash — but the driver's `rho fmt` A/B leg has silently never run since `hello.rho` left the tree; the guard turned a broken pointer into a dead leg. | `ls examples/hello.rho 2>&1; rg -n "examples/hello" lab/cliboot-ab.mjs` |

Fix both by retargeting at an existing example (e.g. `examples/greet.rho`)
or dropping the leg — the fix is one line each.

### BROKEN REFERENCES — documented-stale clusters (report only, no action)

1. **The retired renumber machinery.** `docs/RELEASE-READINESS.md` (gate
   rows C1/C2) and `lab/notes/renumber-plan.md` name
   `tools/renumber-map.mjs`, `tools/renumber-map.json`,
   `tools/renumber-apply.mjs`, `tools/renumber.test.mjs`,
   `tools/renumber-map-preview.md` — deleted by the plan's own
   disposition ("the machinery retired with the apply; the plan note
   keeps the memory"). The pointers are the history the gates record.
   Re-proof: `rg -l "renumber-map" docs/ lab/notes/` and
   `ls tools/renumber-map.mjs 2>&1`.
2. **Historical before-state inventories.** `lab/notes/docs-redesign-2026-12.md`
   names `docs/libraries.md`, `docs/perf-walkthrough.md`, `docs/glossary.md`,
   `demo/showcase`, `lab/scratch/*`; `lab/notes/examples-audit-2026-12.md`
   names `examples/load-report.rho`, `examples/58-ini.rho`,
   `examples/clone.rho`. Both notes are themselves alive (cited from
   `docs/RELEASE-READINESS.md` and `tools/census.test.mjs`), and the
   pointers document the tree they audited.
3. **Machine-local archives.** `AGENTS.md` cites `backup/first-pass`,
   `backup/second-pass`, `backup/lab-scratch-2026-12` — `backup/` is
   gitignored by convention, so a fresh clone reads a line about a tree
   it does not have. Deliberate (the convention is stated in the same
   line), listed so a future reader does not mistake it for rot.

### OWNER-DECISION — zero-reference but alive-by-intent (14 files)

Zero references found; each plausibly earns its keep by history,
parity intent, or being a write target of an active tool. None should
be deleted without the owner's word.

| File(s) | What it is | Re-proof |
|---|---|---|
| `lab/notes/fuzz-round-2026-12-26.md`, `lab/notes/fuzz-round-2026-12-26-fuzz3.md` | This week's fuzz-campaign notes. The exact class the 62656d76d purge removed — except these are one day old and the campaign's findings are cited in commit messages, not files. | `rg -l "fuzz-round-2026-12-26" --glob '!node_modules' .` → self only |
| `lab/notes/walls-retake-2026-12-26-partial.md` | `walls-retake.mjs`'s honest-stop record; the ledger keeps the pending-quiet recipes but never names the partial note. Next deep-quiet window supersedes it. | `rg -l "walls-retake-2026-12-26-partial" --glob '!node_modules' .` → self only |
| `lab/results/perfcompile2.json` | The lane-perfcompile2 A/B record (2026-12-26). Zero references; classifies as non-timing under the ledger's law, so the coverage test does not demand a row. | `rg -l "perfcompile" --glob '!node_modules' -g '!lab/results/**' .` → nothing |
| `lab/results/tree-shaking-strpool-reach.json` | String-pool reach census. Zero references; the ledger carries no row (it is a census, and only timing coverage is enforced). | `rg -l "tree-shaking-strpool" --glob '!node_modules' -g '!lab/results/**' .` → nothing |
| `lab/scaling-phase-report.mjs` | Manual `.cpuprofile` summarizer for `lab/scaling-phase.mjs`; usage is its own header. | `rg -l "scaling-phase-report" --glob '!node_modules' .` → self only |
| `lab/component-lift-recycle.mjs` | The one-off probe whose *result* (`lab/results/component-lift-recycle.json`) is pinned by `tools/walls-retake.test.mjs`. The script is that pinned number's only re-take recipe. | `rg -l "component-lift-recycle" --glob '!node_modules' .` → the result JSON's name only |
| `lab/probes-archive/ab-wasmtime.mjs` | The archived probe family's wasmtime A/B twin (`ab.mjs` rides beside it). The archive is cited as a unit (`packages/compiler/src/lcgunroll.ts`, the ledger, `perf-attribution.json`); pruning inside an archive breaks its coherence. | `rg -l "ab-wasmtime" --glob '!node_modules' .` → self only |
| `docs/website-decision.md` | The website decision note (3faa31017). No other doc links to it; decision notes are browsed, not navigated. | `rg -l "website-decision" --glob '!node_modules' .` → self only |
| `tests/nnmig159/` (`rho.toml`, `drivers.mjs`, `probes/bitlaw.test.rho`) | The landed nn-migration lane's acceptance fixture. Nothing runs it; `lab/nnmig159-ab.mjs`'s record prose cites `probes/bitlaw.test.rho` as the bit-law evidence. Provenance of a landed decision. | `rg -l "tests/nnmig159" --glob '!node_modules' -g '!tests/nnmig159/**' .` → lab record prose only |
| `demo/electron/pnpm-lock.yaml` | The demo is a standalone package by design (its own `pnpm-workspace.yaml`); the lockfile is its install pin. | covered by the smoke leg's documented standalone-package law |
| `demo/interop/npm-interop/{b32-consumer,third-party/consumer,words-consumer}/package-lock.json` | Regenerated by every `npm install` the legs run; tracked as the offline legs' integrity pins (the third-party one carries the vendored tarball's sha). Deleting costs reproducibility, not liveness. | `git log --oneline -1 -- demo/interop/npm-interop/words-consumer/package-lock.json` |

### Stale generated artifacts tracked in git — none found

The inverse of the site's untracked dist: every tracked file that a
build regenerates carries its pin.

- `packages/site/app/pages/{libs-packages,libs-units,std-units}/*` —
  written by `prepare.mjs` every build, tracked, each headed
  "Generated by prepare.mjs … do not edit". Wired into the generated
  route tables; `ARCHITECTURE.md`'s generated-modules line names
  `app/data/generated/`, while these page modules live under
  `app/pages/` — a one-line doc drift, not a dead file.
- `demo/interop/npm-interop/third-party/tarballs/rho-demo-cipher-1.0.0.tgz`
  — npm-pack output, tracked, content-pinned by `tools/demo.test.mjs`.
- `packages/rho-libs/*/package.json` — carries the "generated from
  rho.toml at pack time" law in `rho.toml`'s header comment, and the
  manifest agreement is pinned by `tools/packages.test.mjs`.
- `demo/electron/screenshot.png` — the smoke leg's refreshed evidence,
  embedded by the demo README, pinned by the leg's output check.
- The seven tracked `.rho.d.ts` fixtures are the generator-content
  contracts the vite/esbuild suites pin; the rest of the pattern is
  root-gitignored with the negations spelled out.

### Scratch, temp, zero-byte, empty directories — clean

No tracked `tmp-*`, `*.orig`, `*.rej`, `*.bak`, editor swp/backup or
`.DS_Store` files. No empty directories. Two zero-byte files, both real
fixtures: `packages/std/tests/fixtures/toml/valid/…/empty-file.toml`
(the upstream corpus's empty-document case) and
`showcase/logsum/fixtures/empty.jsonl` (the empty run
`tools/logsum.test.mjs` pins). One observation: `node lab/mem/run.mjs`
writes `lab/mem/results/run.json`, which is neither tracked nor
gitignored — a lab run dirties `git status` (the lab runs are not the
139 law's build, but the pattern the law guards against).

### Dead public surface — REPORT ONLY (rho-libs + std)

Public surface is the owner's call; this is the census, not a deletion
list. 1,024 `pub` symbols scanned; **102 have no call site in any rho
program in the tree**. Three grades:

**Grade 1 — alive, detector rescues (do nothing).** Used by the
claimcheck probes and std test drivers, whose rho programs live inside
`.mjs` files: `std/io`'s `bytesCursor`, `bufReader`, `limitReader`,
`multiWriter` (`tools/claims/std-io.mjs`); `std/atomic`'s `subI32`,
`andI32`, `orI32`, `xorI32`, `xchgI32`, `xchgI64`, `casI64`
(`tools/claims/std-drivers.mjs`); `std/time`'s `dayAndWall`
(`tools/claims/std-units.mjs`); `std/memory`'s `liveBytes`, `highWater`,
`classCount`, `deallocations` (`tools/std-tests-mem.test.mjs`); and the
lab drivers' rho programs (`lab/platform-scenarios.mjs` uses
`mesh.Mesh`, `ctx.bufferDataF32`, `webgl.DEPTH_BUFFER_BIT`).

**Grade 2 — zero mentions anywhere outside the defining module (46
names; the strongest dead surface).**

- Cleanest dead (free constants/functions with no factory path):
  `webgl.CULL_FACE`, `SCISSOR_TEST`, `STENCIL_BUFFER_BIT`,
  `bufferDataI32`; `webgpu.MAX_WORKGROUPS_PER_DIMENSION`, `f32At`;
  `binary.codec`'s `WIRE_FIXED64`, `WIRE_FIXED32`; `midi/smf`'s
  `metaTimeSignature`; `webcodecs.pixelFormat`.
- Types reached only as return values of live factories (live-by-flow —
  deleting the name breaks the API, not the program):
  `fs.FileStat`, `io.BytesCursor`, `io.ByteSink`, `io.CountingReader`,
  `io.MultiWriter`, `random.Gauss2`, `random.Shuffled`, `dsp.Stft`,
  `binary.io.IoSrc`, `webgpu`'s `ShaderModule`, `ComputePipeline`,
  `CommandEncoder`, `CommandBuffer`, `webcodecs.EncodeOpts`, `YuvView`,
  `audio.blocks`' `BlockStream`, `GainBlock`, `BiquadBlock`,
  `Envelope`, `webaudio.AudioNode`, `design.Pen`, `design.TextLayout`,
  `font.Metrics`, `tex.TexErr`, `xml.Attr`, `midi/smf.Track`, `Smf`.
- `std/wasm.rho`'s whole `Abi*` type family (`AbiValue`, `AbiField`,
  `AbiVariant`, `AbiSlot`, `AbiDefault`, `AbiParam`, `AbiExport`,
  `AbiImport`, `AbiHandle`) — no rho program names any of them; they
  ride inside `readAbi`'s result shape. The largest single cluster.

Re-proof per name: `rg -w "<name>" --glob '!node_modules' -g '!*.rho.d.ts' .`
→ the defining module only.

**Grade 3 — no rho call site, but named outside (56 names).** Split by
what the outside mention is:

- Spec/README prose only (documented surface, unused): `std/atomic`'s
  `subI64`, `andI64`, `orI64` and `AtomicI64`
  (`spec/reference/atomics.md`, notes); `std/parallel.Queue`,
  `std/simd/typed`'s `i16x8Extend{Low,High}I8x16{S,U}` — the
  reserved-tier SIMD intrinsics (`spec`, the checker's surface table
  knows them, no program calls them); `std/wasm`'s `RHO_ABI_MAJOR`,
  `RHO_ABI_MINOR` (the TS side keeps its own copies in
  `packages/compiler/src/abi.ts`; the rho consts are unread),
  `readAbi`'s `Abi` (comment mentions).
- Name collisions, not uses (TS words of the same spelling):
  `binary.codec.Decoder`, `midi/mod.Output`, `serial.Parity`,
  `webcodecs.Pipeline`, `webgl.UNSIGNED_BYTE`,
  `webgl.LINE_LOOP/LINE_STRIP/TRIANGLE_STRIP/TRIANGLE_FAN`,
  `webgpu.MAP_WRITE/VERTEX/UNIFORM/INDIRECT/QUERY_RESOLVE/
  TEXTURE_BINDING/STORAGE_BINDING/RENDER_ATTACHMENT` — the TS-side
  `packages/compiler/src/{webgl,serial,midi}.ts` and
  `packages/realhw/src/*.ts` constants are the host replay's own tables.
- The unicode data tables (`DECOMP`, `PAIRS`, `CCC`, `GCB`, `PICT`,
  `INCB`, `WIDE`): their names match `tools/unicode-data.mjs` /
  `unicode-tables.mjs` (the generators that produce the same data) and
  the stdalg notes; no external rho reader — the normalization fns
  consume them inside the module. Pub-ness is the only dead part.

## Apply plan

One commit, after the current lane wave lands. Waiting on:

- **`oirgvn` (lab+compiler)** — owns `lab/mem/run.mjs`'s neighborhood
  and other lab scripts; the two broken-reference fixes
  (`lab/mem/run.mjs`, `lab/cliboot-ab.mjs`) are lab files.
- **`npm161` (READMEs+tools)** — owns `tools/`; the two-file
  esbuild-examples deletion is a tools change.

No overlap with `lint160`, `codeextract`, `sitesync`, `showcase`,
`wasmopt134`, `clisplit`, `unboxarr`, `ci118b` — none of them touches
`tools/esbuild-examples.mjs`, `tools/examples-modules.d.ts`,
`lab/mem/run.mjs`, `lab/cliboot-ab.mjs`, or this note.

The commit:

1. Delete `tools/esbuild-examples.mjs` and `tools/examples-modules.d.ts`.
2. Fix `lab/mem/run.mjs`'s `WORKLOADS` (`examples/big-integer.rho` → an
   existing workload, or drop the row).
3. Fix or drop `lab/cliboot-ab.mjs`'s guarded fmt leg.
4. Land this note (`lab/notes/dead-file-sweep-2026-12.md`).
5. Nothing else: every public-surface and owner-decision item stays
   until the owner rules on it; every documented-stale reference stays
   (it is the history the gates record).

Post-apply checks: `pnpm build && pnpm test` (the fast suite covers the
tools glob — the deleted pair was never in it), plus
`node lab/mem/run.mjs --only word-frequency` and
`node lab/cliboot-ab.mjs --help` as the two touched drivers' smoke.

### Applied (2026-12-27)

The plan executed on the dead-file apply branch, as three independently
revertible commits plus one cure the apply-time smoke surfaced:

1. The two-file deletion landed (ff5fec38c); the note's re-proof greps
   now read this decision record alone.
2. The two broken references cured (c70153f61): the mem audit's
   real-workload list rides `bigint-counting.rho` — the byte-identical
   rename the examples reorganization gave `big-integer.rho` — and the
   cliboot A/B's fmt leg points at `greet.rho` with the guard inverted to
   a loud throw (the leg can never silently drop out of the identity
   battery again).
3. The hygiene observation cured (d214570b8): `lab/mem/results/run.json`
   is gitignored; the committed record JSONs beside it stay tracked.
4. The smoke found a third breakage this file's scan class could not see
   (a program's std symbol resolution, not a file path): the mem driver's
   hand-rolled resolver answered a directory-module entry probe
   (`std/text`'s `mod.rho`) with the single file's string, hiding the
   sibling units and stranding their pub functions — the unfiltered run
   died at probe 25 on E0218 `text.padStart`, a break that postdates the
   round-3 record (the std units' directory-module split). The driver now
   rides `tools/import-resolver.mjs`'s shared disk resolver, the spelling
   every other repo driver uses (964b4084d).

Post-apply, as run: `pnpm build` and the fast suite green; the mem
audit's unfiltered run exits 0 — all 31 probes judged clean (ret 0, live
0, no CHECK flag), all four workloads measured, the 30/31 pair law held;
the cliboot driver boots to its guard (exit 2, the usage message) and the
fmt leg's fixture formats byte-identically through the built CLI. The
full cliboot A/B — the before-root snapshot plus its timed rounds —
remains the wall leg it was, not part of this apply.
