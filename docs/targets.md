# Targets — identifiers, roads, and gate tiers

**Status**: registered 2026-11-24. This document owns the target
namespace and each target's required **build / validate / execute**
coverage. It is a platform document, not a phase: new targets add rows
here.

The naming law itself is `spec/spec.md` §7; this file is the operational
view of it. `tools/gate.sh` separately owns the executable leg IDs,
descriptions, and tier registrations. The two sources have distinct
jobs: these tables state the required target coverage, while
`RHO_GATE_LIST=1 ./tools/gate.sh` prints the leg registry that
implements it. Leg IDs are deliberately not mirrored below.

## 1. Identifiers

One spelling each, no aliases. An unknown target refuses by name and
lists this table. Each identifier is an atomic row key, not an
instance of a general `<os>/<arch>` grammar; the OS and architecture
columns are metadata and do not imply a different spelling order.

| identifier | OS | arch | road | artifact |
| --- | --- | --- | --- | --- |
| `wasm32/wasi` | wasi | wasm32 | wasm, the 0.1.0 backend | `.wasm` |
| `wasm32/wasi-threads` | wasi | wasm32 | wasm, threads profile | `.wasm` |
| `darwin/arm64` | darwin | arm64 | native Mach-O | executable |
| `darwin/arm64-dylib` | darwin | arm64 | native Mach-O shared library | `.dylib` |
| `linux/arm64` | linux | arm64 | native static ELF | executable |
| `linux/amd64` | linux | amd64 | native static ELF | executable |
| `linux/arm64-dylib` | linux | arm64 | native ELF shared object (D2-LNX) | `.so` |
| `linux/amd64-dylib` | linux | amd64 | native ELF shared object (D2-LNX) | `.so` |
| `windows/arm64` | windows | arm64 | reserved (W.0.5) | executable |

In artifact and canary names the identifier renders with its slash
as a hyphen (`darwin/arm64` answers `<stem>.darwin-arm64`); the
dylib and `.so` roads keep their file extensions. The retired
`native-*` spellings and the bare `wasm` alias are not accepted
(W.R20's rename, landed 2026-11-27).

Arch tokens in use: `wasm32`, `arm64`, `amd64`. OS tokens: `wasi`,
`darwin`, `linux`, `windows`.

## 2. What a tier means

| tier | meaning |
| --- | --- |
| **0** | the default gate (`RHO_GATE_TIER=0`), runs on every change |
| **1** | the pre-commit / pre-push gate |
| **2** | release and weekly verification |

Tiers are cumulative: tier 1 includes tier 0, and tier 2 includes
tiers 0 and 1. Each table lists the coverage added or specialized at
its tier; a target omitted from a table inherits its lower-tier legs
and adds none there.

Each cell names what runs **for that target**: `build` (compile only),
`validate` (artifact inspected in process — headers, relocations,
seats — or by the explicitly named validator), and `execute` (the
artifact runs), with the harness in parentheses (`host`, `docker`,
`wasmtime`, `interp`). A dash means that target has no leg of that
kind at this tier.

## 3. Tier 0 — the default gate

| target | build | validate | execute |
| --- | --- | --- | --- |
| `wasm32/wasi` | ✓ | ✓ in-process module seats | ✓ (interp) |
| `darwin/arm64` | ✓ | ✓ Mach-O seats | — |
| `linux/arm64` | ✓ | ✓ ELF seats | — |
| `linux/amd64` | ✓ | ✓ ELF seats | — |
| `wasm32/wasi-threads` | ✓ | ✓ in-process module seats | ✓ (interp) |
| `darwin/arm64-dylib` | — | — | — |
| `windows/arm64` | — | — | — |

The empty `darwin/arm64` execute cell is a deliberate W.R20 coverage
trade-off: tier 0 checks the native artifact but does not detect
execution-only native defects. Those run in tier 1. The cell should
move back to tier 0 when the batched native driver fits the everyday
time budget; §8 requires the measurement for that move.

## 4. Tier 1 — pre-commit / pre-push

| target | build | validate | execute | harness |
| --- | --- | --- | --- | --- |
| `darwin/arm64` | ✓ | ✓ Mach-O seats | ✓ | host; the native execution oracles |
| `wasm32/wasi` | ✓ | ✓ wasm-validate | ✓ corpus | wasmtime, stdout+exit vs goldens |
| `wasm32/wasi-threads` | ✓ | ✓ wasm-validate with threads | ✓ | wasmtime |

## 5. Tier 2 — release and weekly

| target | build | validate | execute | harness |
| --- | --- | --- | --- | --- |
| `darwin/arm64` | ✓ | ✓ | ✓ ring | host; the self → native ring |
| `darwin/arm64-dylib` | ✓ | ✓ headers, `.pc`, `.rs` | ✓ host consumer | host; the dylib smoke |
| `linux/arm64` | ✓ | ✓ | ✓ cross-matrix | docker |
| `linux/amd64-dylib` | ✓ | ✓ soname, DT_NEEDED | ✓ host consumer | docker; the dlnx smoke's legs |
| `linux/arm64-dylib` | ✓ | ✓ soname, DT_NEEDED | ✓ host consumer | docker; the dlnx smoke's legs |
| `linux/amd64` | ✓ | ✓ | ✓ cross-matrix | docker |
| `wasm32/wasi` | ✓ | ✓ | ✓ full corpus + size ceiling | wasmtime |
| `windows/arm64` | — | — | — | W.0.5 |

## 6. Unregistered candidates

`windows/arm64` is registered as reserved in §1, so it has no
duplicate row here. Candidates not yet registered are:

| candidate | blocker |
| --- | --- |
| `linux/riscv64`, `darwin/amd64`, `wasm64/*` | each needs an identifier row here and in `spec/spec.md` §7 before any leg names it |

## 7. Adding a target

One checklist, in order. A reserved target may register its identifier
and blocker before implementation; it receives build, validate, or
execute cells only as the corresponding items land:

1. an **identifier row** in `spec/spec.md` §7 and in §1 here;
2. a **toolchain** (assembler, object writer, or backend) that produces
   the artifact;
3. the **ABI seats** (calling convention tables, register classes,
   relocation kinds) as data, not as branches;
4. **build + validate** legs in §3 — in-process validation needs no
   host support;
5. **execute** legs at whichever tier its harness allows (host, docker,
   an emulator);
6. the **artifact writer's** mode and signature (an executable that
   cannot be executed is a defect, not a tier question).

## 8. Moving a row between tiers

A target-coverage assignment is an edit to this document, one cell at a
time, and the commit that moves it carries the measured wall seconds
that justify the move. Exact leg IDs and their tier registrations live
only in `tools/gate.sh`; a change there is reviewed through
`RHO_GATE_LIST=1 ./tools/gate.sh`, not copied into this document.
Phase PERF owns benchmark tiers and budgets, which are not per-target
coverage rows.

A green run means every leg selected for that tier passed; it is not
proof that every registered leg ran. Use `RHO_GATE_LIST=1` to audit the
RUN/SKIP set and cumulative higher-tier runs to exercise the skips.
The aggregate skipped-leg count landed 2026-11-24 (W.R20 cut 2): the
final report and the `RHO_GATE_LIST=1` plan print `legs: R/T green,
S skipped (tier 1: x, tier 2: y, not selected: z)`, counted from the
registry so the line always agrees with the printed SKIP rows.
