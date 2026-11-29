# Phase PERF — the performance line

**Status**: registered 2026-11-24. **The first rows landed
2026-11-27/28** — I5's dispatch fusion (cuts 2–4), P7, I4 cut 1,
P3 cut 1, and P6's hash cut — after the interim baseline re-take
below; P1 and P2 **retired on measurement** (the boundary law's
third clause), each with its census and probe recorded in the row.
The register's ordering law put the syntax batch (`TODO.md` W.R19)
first; the remaining W.R19 cells (B3/B5/B6/B7) ride the surface,
not the perf seats. The platform prerequisites in §5 belong to
W.R20 and may land first.

This phase has **no end target**. It is the standing place for
optimization rows, added as evidence demands and closed with recorded
measurements; the phase itself remains open. "Faster" is not a row: a
row carries the bench that witnesses it and the number it moved.

## 1. The two layers

Every row names its layer, because the two are optimized with different
instruments:

- **Design** — data layout, ownership traffic, algorithm choice, API
  shape. Shows up in bytes emitted and instructions retired, and is
  cheapest to fix before callers depend on it.
- **Implementation** — passes, codegen choices, inlining, table
  placement, drivers. Shows up per site, and multiplies whatever the
  design already costs.

## 2. What is measured

`tools/bench_line.sh` is the evidence line: four benches (n-body,
json, hash walk, text parse) × three columns, median of 7. The
`README.md` table is this phase's front page. An optimization row
that moves no cell there is unfinished; a platform row in §5 instead
carries gate wall-time evidence.

Gate integration follows the cumulative tier definitions in
[`../targets.md`](../targets.md) §2:

| tier | benches | rule |
| --- | --- | --- |
| 0 (default) | n-body, json | a budget regression is a red leg |
| 1 | all four | budgets against the stored baseline |
| 2 | all four, plus the wasm-size column | budgets plus the size ceiling |

Budgets live beside the stored baseline, never inline in a script.

The baseline was re-taken once, post-W.R19 (2026-11-28, §6 item 2's
single re-take, the same resident-load convention as the 2026-11-11
table): median-of-7 on the dev host — rho/rust 1.2x–2.7x across the
four rows (n-body meets its bar at 1.2x, the hash walk is the worst
cell at 2.7x), hello 14,976 B raw / 3,283 B gz and the kernel floor
3,071 B under `-O` (the 3 KB bar now missed by 71 B) — and the
`README.md` table is re-pointed at that run. Two rows landed the
same day, after the re-take: **P7** drops the kernel floor to
**852 B under `-O`** (the 3 KB bar held with 3.6x margin; hello
14,747 B raw / 3,156 B gz — the seed canary re-pinned beside it,
17,549 → 17,370 B), and **I4**'s first post-landing reading of the
tier-0 budget pair answers json **46.2 ms** against the re-take's
56.8 (the cell moved ~19% under the pair elision; n-body flat at
29.6 — the row's own discipline: one reading is indicative, the
table's next full re-take owns the number).

## 3. Design rows

| id | row | evidence |
| --- | --- | --- |
| P1 | **Escape analysis and frame slots** — a non-escaping literal that provably dies inside the function should not allocate, subject to `spec/spec.md` §8's weak/capture escape law | **RETIRED ON MEASUREMENT 2026-11-28 (the boundary law's third clause — measured before any code)**. The alloc census (`RHO_CALL_PROFILE`, the full interpreted runs) puts the evidence line's steady-state allocation at textparse **600,052** and json **359,832** `k.alloc` calls, and hashwalk **56** / nbody **3** — the last two already ~zero because the W.R3 frame-slot law parks let-bound all-scalar literals (the row's own named mechanism, landed since the registration; the census also shows `k.buf_alloc` at 0–55 per bench — the buffer half of defect L11 has no steady-state traffic either). The site classification: **100% of the two allocating benches' steady-state allocs are escaping by construction** — textparse's are the build loop's string accumulation (~400k, P5's row) plus the per-line result Vecs (~200k, consumed by the walk); json's are the document trees (the record Vecs, the `(string, Json)` pairs, the parsed round-trip twin). None is a literal that dies in its function, so the row's removable share is zero before any probe runs. The allocator-overhead CEILING probe bounds even the whole alloc machinery: the optimized artifacts' free-list head consult patched to `i32.const 0` (one instruction — every alloc rides the bump lane: no pop, no tombstone verify, no payload-zero loop; both benches' checksums byte-identical; the patched text rides `wasm-as`/`wasm-opt` with the pinned multivalue flags), interleaved median-of-15: textparse 66.2 → 65.1 ms (**−1.7%**, inside the run-to-run band), json 46.1 → 46.4 ms (**+0.6%**, noise) — the pop+verify+zero path is wall-noise, and the row's removable subset sits strictly below it. The row stays retired: a new elision proof must first show a bench cell moving. (Probe mechanics for re-use: boot's own `--emit-wat` dump misnumbers `block`/`loop` label depths and will not `wasm-as` back — patch the OPTIMIZED artifact through binaryen's own `-S` text with `--enable-multivalue --enable-nontrapping-float-to-int` on both the dump and the assemble) |
| P2 | **Bounds-check elision** — the index and slice checks are unconditional | **THE REGISTERED EVIDENCE WAS WRONG — corrected 2026-11-28 (session 202)**: `bounds_check` (lowidx.rho:244) emits Cmp+BrIf, but the elision path has existed on BOTH compilers since the W.R5 carve — the callers consult `no_bcheck` (boot's emit_str.c emit_idx_slot; the self's lowixe.rho low_idx_slot takes `!e.no_bcheck` and skips the whole guard+compare), and the marks ride three proof families on each side: the guard pairs (`while/for i < len(base)`, identity-keyed since C1's shadow-binder heal), the if-guard form (cut 5), and the const-width windows (cut 6: make-literal/slice-literal/string-literal widths prove constant indices). The 2026-11-25 "re-verification" read the unmarked-access emitter and missed the callers. **THE REMAINING SHAPES RETIRED ON MEASUREMENT (same day, the boundary law's third clause — WAT-patched A/B before any compiler code)**: the un-covered hot shapes are the probe loops' masked indices (`state[i]` where `i = E & (cap - 1)` — needs a value-flow mask law), the const-bound guard pairs (`while i < 20000` against a known-width receiver — json's build loop), and the same-(recv,idx) repeat CSE (put's `state[i]` twice per iteration). Removing ALL thirteen bounds checks from Map's put/get/rehash bodies in the optimized hashwalk artifact answers 44.3 → 44.7 ms median-of-15 — noise, slightly negative (wasmtime predicts the branches; the loop is hash+memory-bound); textparse's six pattern-matching sites (incl. the `parse_signed_at` char scan) answer 66.9 → 65.5 ms (−2.1%, inside the run-to-run band, and the proof it simulates — an entry-guard range fact propagating through a binding chain into a while loop — is the family's most complex member); json's const-bound check is ~4 ops per 20000 iterations ≈ 0.1% by op count. The row stays closed for the W.R5 family; a new elision proof must first show a bench cell moving |
| P3 | **Ownership traffic** — rc/wrc pairs ride every copy; the walker table is the only type channel. **Cut 1 landed 2026-11-28 — the let-bound borrow-pair elision (boot)**: `let x = self.f;` where every use of x is a borrow seat and the fn never reassigns the field skips the read's +1 and the scope-death -1 — the I4 pair law seated across statements (std's hoisted probe handles were the shape: Map.put/get/remove paid thirteen rc calls per operation for handles that never escape; put's static call count drops 26 → 17). Conservative by construction: the walk descends a whitelist of statement/expression shapes (any match arm, closure, spawn, slice op or unknown construct refuses the mark for the whole fn), the use allowlist is the emitter's own borrow set (the index receiver, len's operand), and a field assignment anywhere refuses — the pair is load-bearing in a fn that swaps the field (rehash itself keeps its pairs). The white-box oracle: symtest's p3 row builds both shapes and counts the sretain calls in the WAT (elided 0, reassigned ≥1) | the bench line's worst cell moved: hashwalk rho/rust **2.7x → 2.0x** (the same-host ratio across the day's flights; the put/get walks' hoisted handles are the shape). The self compiler's twin LANDED the same day (994c490: check/p3scan.rho marks Node.borrow_init, low_let pairs the I4 ask — the p3 fixture answers byte-identical under the SELF runner; the row's remaining cell is the self road's own numeric delta, which rides the ring's next flight) |
| P4 | **Iteration and container access** — `while` outnumbers `for`, and `Map.entries()/keys()/values()` return a fresh `Vec` | std census 2026-11-23 (3,619/1,372 whole-file); line-start re-count 2026-11-25: 3,411 vs 708 — the ratio story holds. **The fresh-Vec half's evidence-line disposition, read 2026-11-29 (session 205)**: none of the four evidence benches calls `entries`/`keys`/`values` (grep over bench/rho — zero sites), so the fresh-Vec mechanism has no bench cell it could move; the row's honest ceiling on this line is unmeasurable-to-zero, and the census's while/for ratio is the standing input for the iteration-syntax backlog, not a measured cut. Re-open condition: an evidence bench (or a profiled real workload) whose hot loop iterates the Map views — then the entries-cursor shape (a borrow view, not a fresh Vec) gets its probe |
| P5 | **String building** — the `x = x + …` accumulation family; `std.text` returns spans, not substrings | std census 2026-11-23 (3,767); re-count 2026-11-25: 3,761 — unmoved. **The first buffer-accumulator seat landed 2026-11-29 (session 204)**: std/collections' six Show/Debug renderers (Vec/Map/HashSet × to_str/debug — the 12 sites the string-`+=` advisory names, reachable from every std/collections importer's check) leave the quadratic class for the ByteBuf fold (`with_capacity(64)` + push_str + one to_string); the E cut-2 migration had moved the sites INTO the advisory's spelling, and the advisory's truth spilled into the CLI golden's run row (12 lines) — the renderers' outputs are byte-identical (the suite judges the fmt of collections whole), the advisories answer 0, cli_golden 37 rows byte-identical again |
| P6 | **std data structures** — grow policy, hash function, tombstone policy | defect L9; the 2026-11-25 audit names grow_to's two concrete seats: the make-fill writes all `want` cells before the copy overwrites the `n` live ones (up to 2× write amplification per growth — language-shaped, `make` has no uninit form), and the one-copy-step loop is the registered emitter-peephole target. **Measured 2026-11-27 (session 198, the interpreted lane)**: a 1,048,576-push loop riding the doubling law answers 1324ms median while the SAME loop with `reserve_exact` seated up front answers 1088ms — **the growth tax is ~236ms (~22%) of a push-heavy wall**, and the fill rewrites are the peephole's own half of it (each growth pays want fill writes + n copy writes; eliding the fill on the copied prefix removes the larger term on every crossing). The fix's shapes stay registered: the emitter peephole (recognize make+copy, skip the fill on the copied prefix — compiler-internal, no surface) or a `make` uninit form (language-shaped, both compilers + spec). **THE FILL-ELISION CUT RETIRED 2026-11-28 (session 200, the boundary law's third clause — measured before any code)**: the four-probe decomposition (std doubling vs a zero-safe uninit make + copy vs fill-only vs pre-seated reserve_exact; 1,048,576 i32 pushes) puts the whole growth tax at ~3ms of ~29ms on the COMPILED lane — the evidence line — with the dead-fill term at ~1ms, and at ~211ms of ~1274ms interpreted (fill ≈96ms, copy ≈53ms); the bench_gate cells are op-body-dominated. A probe-only win does not transfer. The second shape stays closed by the zero-safe law: `make([]T, n)` exists and is zeroed, but refuses non-zero-safe T — a generic uninit form would trade zero-UB for a null-lane read. **THE HASH-FUNCTION CUT LANDED 2026-11-28 (session 202, the row's first landing — measured before any code)**: the session's first census pass on the interpreted hashwalk misread the opcode map (the LOCAL_GET rows were read as CALL rows — the enum-index reconstruction grabbed the wrong typedef base), and the CORRECTED census names the interpreted lane's real driver: the park/load traffic (LOCAL_GET 30.1% + LOCAL_SET 10.3% of hashwalk's 2.78G retired ops, calls ~1%) — the emitter parks every intermediate and reloads it, which the compiled lane's pinned wasm-opt stage mostly folds. The probe loop's per-op hash was the FNV byte fold — `k.fnv_i64` decomposing the 8 pattern bytes into eight xor-multiply rounds (~24 ops where rust's integer mix is one multiply-shift chain); the hash cut's compiled-lane evidence stands on its own A/Bs, not the census. A WAT-patched A/B (the optimized artifact's hash fn replaced by the splitmix finalizer) answered −5.8% on hashwalk with the bench's own answers byte-identical; the real cut lands the mix as the kernel's i64 fold body on ALL THREE seats — boot's kernel_eq.c (the wasm + interp + boot-delegated roads), the self's kernel_eq.rho (the self wasm road), and the self native backends' hand-asm twins (fnv.rho, amd64 + arm64 — the byte-fold loops retire for the three-round mix; the (acc, v) fold signature, the byte lanes' own shapes and the string fold stay — json's string keys are untouched). Hash VALUES move: Map/HashSet iteration order is not spec'd, and no suite fixture pins an integer-key table's order — the suite answers 726/726 unchanged. Evidence: the interleaved A/B on the boot-built artifacts answers hashwalk 49.1 → 44.6 ms (**−9.2%**, median-of-9 interleaved, re-confirmed −9.1% on the final tree), json parity (−1.3%, noise — string keys), the FOUR-lane differential byte-identical (boot interp = boot wasm = self interp = the self-built darwin/arm64 native artifact, re-keyed hash sums included), the seed canaries re-pinned both roads (boot 17,412 → 17,298 B; self 26,060 → 25,946 B), selftest 2614/0, c_shadow_lint clean, the self re-host floor green through the batched wave (60/60), the tier-0 bench pair under budgets. The native landing's two finds are the byte-ladder class the file's own comments warn about — a movk halfword of the A constant hand-converted one digit off (0x4765 for 0x476d) and the B constant's top halfword likewise (0x9490 for 0x94d0); the first answered a WRONG hash sum on the four-lane differential, the second survived the first fix — both rooted by lldb (the fn disassembled clean, the constant ladders read word by word), fixed, and the battery's rt byte pins re-derived AND ARTIFACT-VERIFIED (amd64 66 → 68 B — 0F AF is a two-byte opcode, and the author's imul field map seats the DEST in REG so mn_imul_r64(8,10) encodes C2 — the 68-byte pin byte-matches the cross-compiled linux/amd64 artifact; the arm64 88-byte pin byte-matches the darwin/arm64 artifact at k.fnv_i64's symbol address; the whole battery rides the tier-1 gate as ever). **THE CELL-REPRESENTATION SHAPE PROBED AND WALLED 2026-11-29 (measured before any code)**: the largest remaining per-op traffic in put/get is the per-cell `Option[K]`/`Option[V]` wrapper (tag+payload lanes; a raw `[]K`/`[]V` cell gated by the state byte halves every lane's word count — the probe's raw twin compiles to 3,795 B vs std's 4,273 B for the same program). The hand-rolled twin (same growth law, same linear probe and first-fit hole reuse, same state byte, same kernel hash, same walk — only the wrapper dropped, `get` still building its `Option` at the boundary) answered **−16.8%** on the 1.6M-put/get walk (150.0 → 124.7 ms, median-of-9 interleaved, checksums byte-identical; re-confirmed −16.6% with the measurement order reversed). The shape does not land as std: a raw generic cell needs an UNINIT array form (`make([]K, newcap, …)` demands a fill `K`, and no zero exists for a generic `K` — `Map[string, T]` is lawful today), and the zero-safe law's refusal stands — a generic uninit form trades zero-UB for a null-lane read, the exact shape spec declines. The Vec trick (the pushed element doubles as the growth fill) cannot power rehash: rehash writes each key at its PROBED position, not sequentially, so the fresh cells need the fill before the first store. The tombstone-reuse seat (a put that lands on a tombstone slot overwrites the stale cells, releasing them) does not change the picture: hashwalk removes nothing, and the wrapper's write traffic is the per-op cost, not the death tail. The wall is the language's own deliberate guardrail, so the probe retires as the shape's ceiling: a future decision that revisits the uninit form (spec-level, both compilers, the null-lane law re-litigated in the open) owns this −16.8% as its measured prize. The row stays open for grow policy and tombstone policy; the numbers above remain the ceiling. **REGISTERED FIND 2026-11-29 (session 205, the tier-1 flight's catch) — RESOLVED THE SAME DAY (session 206), the find's own theory refuted**: battery_native_v5's N1.1f-6 row (the FNV byte pins) answers RED under the harness's wasm lane. THE DIAGNOSIS ARC (the registered "assert/compare divergence on the wasm lane" theory does not survive it): the isolated two-row probe (only the fnv rows) flew GREEN — but the greenness was the blind spot, not the health: the probe rows pin b[8]/b[9]/b[12..15] and never b[0..2], and the failure lives exactly at b[0..2]. The bisect ladder (row-set halves; fnv + one heavyweight; fnv + a TRIVIAL one-assert row — every shape red; the full import header vs the bare two-use header — both red) collapsed the trigger to the row body alone, and the hard instrumentation (capture len(b) into a local, print it and seven pinned bytes, then assert — the values printed all-correct while the assert still fired) pushed the chase into the emitted wasm — where boot's own per-case dump (RHO_TEST_DUMP_WASM, now writing boot's NAMED text form beside the binary — the anonymous wasm2wat view cannot name the slots the leg exists to read) showed the first assert's operands reading exactly right (local.get 7; i32.const 68; i32.eq; call assert) with the trace (RHO_TRACE_WASM) showing the local still holding 68 and assert receiving TRUE — then the REAL failing assert one row later: the b[0..2] chain, its && answering FALSE. THE ROOT: the row's first-instruction pins were mis-derived at the hash cut's own landing — 4C 8B F0 is the 8B-form encoding of mov r8,rsi while the emitter answers the 89-form (49 89 F0, REX.WB with rsi in the reg lane and r8 in the rm lane — both encodings of the same move), and the cut's "byte-matches the artifact" verification missed bytes 0-2 (the worktree flight at the cut's own commit answers 73/137 — the drift predates every later landing; the arm64 pins and every other amd64 position held). THE FIX: the row's pins re-derived from the twin's own full 68-byte dump — b[0] 76→73, b[1] 139→137, every other pinned position unchanged across all four fns (amd64/str/arm64/str, 68/53/88/44 B) — and artifact-verified the strong way: the cross-compiled linux/amd64 artifact's k.fnv_i64 (symtab-parsed, 0x402cec) byte-matches the twin 68/68, so pins == twin == artifact. THE LESSON (the row's own comment now carries it): a hand-written encoding form is a pin that never flew; a byte pin's derivation should read the emitter's output, not the author's assembler memory. battery_native_v5 answers 20/20 whole on the re-derived set |
| P7 | **The artifact's kernel-floor trim** — the emitted artifact's export surface follows usage: `kernel_prune_exports` keeps `k.panic` (the trap contract), every kernel a non-kernel fn actually calls, the memory export and the program's own exports; dead kernels' bodies leave with their exports (wasm-opt's DCE unblocked — an export is a live root). Only the export section moves: the install set, the interpreter's seats and the native roads untouched | **Landed 2026-11-28**: kernel floor 3,071 → **852 B** under `-O` (the 3 KB bar held, 3.6x margin), hello 14,976 → 14,747 B raw / 3,283 → 3,156 gz, the seed canary −179 B (re-pinned same commit); the frame-slot white-box's alloc detector re-seated on the fn-definition line + an end-anchored call count — the export prune would have starved the old export-line grep |

## 4. Implementation rows

| id | row |
| --- | --- |
| I1 | index and loop codegen: the arithmetic wrapped around a checked index. **RETIRED ON MEASUREMENT 2026-11-28 (read in the emitter — no probe needed)**: the named wrap does not exist on the dominant lane — `emit_idx_slot` (emit_str.c) emits NO conversion for a usize-typed index (the usize self-lane rides plain i32 ops; the C1 guard arms fire only for signed32 lanes and the i64/f64 lanes that genuinely need the conversion), the bounds pair is one load+cmp+br_if (proven wall-noise by P2's thirteen-site removal), the loop arithmetic (`i = i + 1` on usize) is a plain `i32.add`, and nbody — the bench that is nothing but loop arithmetic — answers **1.2x rust**, the line's best cell. The interpreted lane's driver is the park/load traffic (the corrected census), not index math |
| I2 | inlining for one-line accessors (`Vec.get`, `Map.has`). **RETIRED ON MEASUREMENT 2026-11-28**: the pinned wasm-opt stage ALREADY inlines them — the addone microbench's optimized artifact carries the accessor fn (index 62) with **zero call sites** (the hot loop is straight-line code), so the row's named mechanism exists in the toolchain stage the evidence line pins by convention; and the call round-trip itself is free-to-negative on the compiled lane: 50M `addone(i)` calls vs the hand-inlined twin answers the CALL variant **27.9 ms** vs the INLINE twin **38.7 ms** (median-of-11 interleaved, checksums identical) — the engine owns the accessor shape and the hand-inlined form is WORSE. The interpreted lane's call traffic is ~1% of retired ops (the corrected census) — also noise. A compiler-side inliner would duplicate the pinned stage's work for no measurable wall |
| I3 | walker-table placement and locality — **RETIRED ON CENSUS ARITHMETIC 2026-11-29 (session 205, measured before any code — the boundary law's first clause)**: the drop-walker machinery's whole class sits under the noise floor by the landed censuses' own numbers. The interpreted json run (`RHO_CALL_PROFILE`, the full bench) retires **28,867,218 calls total against 1.2–2.15G retired ops** — every call in the program (parse, encode, std, the RC pair, the walker dispatch) is **1.3–2.4% of retired ops**, and the walker class is a sub-band of that: json's steady-state allocation is 359,832 objects (P1's census), so ~360k deaths each pay one release + one walker walk — the walks' memory traffic (a few cell touches per tree node) is the 1–3 ms band of the 46 ms compiled wall, and PLACEMENT tunes a locality fraction OF that band. The compiled lane's inlining (I2's own evidence: the pinned wasm-opt stage already erased every accessor call site) shrinks the dispatch half further. The row's arithmetic ceiling cannot move a bench cell: placement would recover a sub-millisecond fraction of a 1–3 ms class. THE RE-OPEN CONDITION is registered: a future bench whose profile shows the walker class at >10% of a wall (alloc-heavy workloads the evidence line does not carry today) re-opens the row with a placement probe — the probe's mechanics would be the WAT-patched A/B on the optimized artifact's walker bodies (the P1 patch machinery), identified through the vtable record's references in the name section, never through boot's own `--emit-wat` dump |
| I4 | rc elision at call boundaries (the A-class elision seat is the template). **Cut 1 landed 2026-11-28 — the field-read/temp-death pair, BOTH compilers**: boot's emit.c factors the field read into `emit_field_read` (FR_NOT_FIELD/FR_NO_KEEP/FR_KEPT) and the two consuming seats ask — `len()`'s operand (the read's copy +1 and len's unconditional release net zero, both skip) and the bare statement discard; the receiver-borrow pair (a plain local's keep+drop around its own load) elides in the same seat. The predicate stays LOCAL to the one expression — weak/fn/managed-enum/aggregate walks refuse the ask and keep their ordinary pairs (a missed escape is a premature free; the class boundary is hard). The self's lower gains the ask/consume twin (`no_keep_ask`/`no_keep_done`; lowcall's len seat and lowstmt's discard lower their field operand directly through `low_field`, which consumes the ask at entry) | the tier-0 budget pair's first post-landing reading: json 56.8 → 46.2 ms (~19%, indicative — the table's next full re-take owns the number), n-body flat; the boundary law holds by construction (the ask never escapes the one seat) |
| I5 | the interpreter's dispatch — **the candidate LANDED before the phase was registered**: boot's `step` runs computed-goto direct threading over the 132-op table (fe676f3, 2026-10-23, the dt-experiment's shape); the row's remaining substance is what comes AFTER threading (superinstructions, hot-op inlining). The 2026-11-25 audit's readings: the interpreted json run retires 1.2–2.15G wasm instructions, nbody 2–4.3G (fuel binary-search), and a `sample` profile puts ~92% of the wall at top-of-stack in `step` smeared across the op bodies — no single dominant op, so the superinstruction row's named prerequisite is an op-frequency instrument (an env-gated counter array in `step`; a boot-side edit awaiting a free machine). **Cut 2 LANDED 2026-11-27 (session 198)**: the pair census (`RHO_OP_PAIRS=1` — consecutive-pair counts at the fetch, the single histogram smears the wall but the ADJACENT pair is the fusion candidate; the END-terminated flat list makes the peek always in-bounds, the pair's right side after END never counts) picked the first five fused arms on two agreeing workloads (json 1.37B ops, nbody 2.4B ops): `local_get→local_get` (nbody's #1 pair, 13.5%), `local_get→i32_const` (json's #1, 10.0%), `local_set→local_get`, `i32_const→i32_add|sub`, `i32_add→local_set` — ~39% of nbody's and ~30% of json's adjacent pairs. Each partner runs its own body VERBATIM on one dispatch cycle: its own fuel burn (the fuel parity law — two ops, two burns, so every fuel-pinned behavior holds), its own profile row (the post-fusion json histogram is row-for-row identical, 80 rows, 1,372,432,171 total), its own trace lines in the unfused order. Measured, median of 3 on the dev host, same machine state A/B: nbody 6968→6279ms (−9.9%), json 4043→3684ms (−8.9%), the interpreted selfcli build 2166→2092ms (−3.4%). opfreq_test grew the census rows (5 shape, 6 determinism, 7 the per-left-op algebra) and answers 7/7; the suite 688/688, selftest 2566/0. **Cut 3 LANDED 2026-11-27 (same session)**: the census's biggest remaining family — the cmp→if pair (5.8% of json's and 5.1% of nbody's adjacent pairs, one macro across all twenty two-operand comparison labels: the boolean never materializes, the IF's label machinery runs on the computed condition, the height reads the post-pop top both ways, the trace's top field reads the unfused moment) plus the fifth cut-2 pair the commit message promised but the code had not landed (`i32_add→local_set`, nbody 3.4% — the sum never rides the stack). Measured, same A/B discipline against the cut-2 build: nbody 6279→6210ms (−1.1%), json 3684→3601ms (−2.3%). **Cut 4 landed the same night and taught the boundary**: the f64 lane's `f64_load→local_get` arm lands (its peek rides the f64 loads — the lane that benefits; nbody −1.4%, json parity) while two census-named arms RETIRED on their own measurements — `if→local_get` (json 4.2% of pairs, yet +2% json: the peek branch lands on every taken if and json's then-arms mostly start with something else) and `local_get→f64_mul` (its peek sat on EVERY local_get, json's #1 op at 29% of dispatches, while the fusion only pays on the f64 lane). THE BOUNDARY LAW: the pair share names where the win lives, but the peek's cost sits on every non-firing site — an arm must own its peek on the lane that benefits. The first cut-4 shape also carried a real operand-law defect (the arm read the MUL's imm as the second operand; a binop carries none — the get's own value IS the operand) that the suite caught at 686/688 before any commit flew. **Cut 5 flew and retired the same night (session 199, the boundary law's third clause)**: the 2026-11-27 re-census's top remaining pairs — `local_tee→local_set` (json 5.7% / nbody 10.7%), `local_set→local_set` (6.7% / 8.9%), `local_set→const` (11.4% / 3.4%), `i64_const→i32-binop` (6.2% / 14.6%, the narrow lane's wide constants) — flew all four arms (verbatim partner bodies, the fuel/ profile/trace laws held: selftest 2566/0, opfreq 11/11, suite 688/688, the fused-vs-`RHO_NO_FUSE` json histograms row-identical) and RETIRED on measurement: five interleaved A/B rounds answer json median 3568 vs the unfused 3545 (**+0.6%**), the const-family alone +0.6%, the local-family alone +0.2% — every variant leaning the wrong way; nbody unresolved under the evening's WindowServer load. The arms DO eliminate dispatch work — a probe fixture whose loop is 26% target pairs answers fused 262ms vs `RHO_NO_FUSE` 281ms (−7.1%) — but that win is pure scaffolding on bodies too cheap to matter. THE THIRD CLAUSE: a probe fixture's win is necessary, never sufficient — the arm must move the evidence benches; a synthetic scaffolding-density win does not transfer. The census's remaining top rows are control-flow-shaped (`div_u→else`, `br_if→br`, `call→br`); the fusion road's clean wins are taken. **The I5 totals, whole (session 198, unchanged by cut 5's retirement)**: nbody 6968→6124ms (**−12.1%**), json 4043→3607ms (**−10.8%**), the interpreted selfcli build 2166→2079ms (−4.0%). opfreq 7/7, suite 688/688, selftest 2566/0, the histogram law row-for-row identical through every cut |
| I6 | batch drivers: one process for N files — this is what makes the gate fast **and** what makes the compiler usable on trees |
| I7 | **the in-process build accumulation — REFUTED 2026-11-27 (session 198, measured)**: the registration's premise does not reproduce. Two probes over one interpreted process: the SAME small fixture built 12× answers a FLAT ~31.5ms per build (drift 31.1→32.3ms, noise), and the SAME monster fixture (native55, a 74KB artifact) built 12× answers a FLAT ~3.0s per build (drift 2947–3110ms, ±2%) — per-build cost is independent of build history; the probes walked the phase markers (checked/lower/rewrites/isel) flat too. Twelve DIFFERENT fixtures in one process likewise track fixture weight, not order. battery_native_v4's honest 2m20s–2m56s is the honest SUM of its own rows' fixture weight (17 rows, several monster builds at ~3s each — re-flown 2026-11-27: 2:33.91 whole, and the I5 fusion's ~9% interpreter win is visible in the same re-flight), not an accumulation curve; the registration's fresh-process comparison (the ~2.3s-per-process figure) measured a different, smaller fixture set — the two sides of that comparison were never the same twelve builds. The `// cap: 240` declaration (5a65fb5) stays the honest mechanism for the row's weight; no reset seat is owed. The REAL tail this row leaves: the check cache (§5.5) is keyed per source hash but the in-process sequential build pays full parse+check per build anyway — a warm in-process reuse of unchanged modules is a DIFFERENT row (caching, not accumulation) and stays open for the bench-delta order |

I6 is a prerequisite of the gate's tier-0 time budget (§5), not merely
a performance idea: today the self printer pays a 1.56 s process floor
per file, and leg 2e formats ~400 files per run.

## 5. Platform work that this phase owns

The gate's own runtime is part of the line:

1. **Build once** — nine legs rebuild `libs/compiler/zz_selfcli.rho`
   independently (2i–2q). One artifact, reused.
   *Landed 2026-11-24 (cut 1): one shared build into /tmp, every
   sandbox copies it; measured, the build is 1.8s boot-native — the
   hoist's honesty is structural (one proven module), not wall time.*
2. **Batch per leg** — one driver process per leg instead of one per
   file (I6).
   *Landed 2026-11-24 for the printer's leg (2e): one interpreter
   process per 45-file chunk, four lanes, `driver.fmt_file` holding
   the whole fixpoint law in-process — the old leg paid a measured
   2.1s parse-and-link floor twice per file (~12.5 min over the
   178-file tree); the batch lands the same 178/178 green in 44s.
   Landed 2026-11-25 too (cut 3, session 192): 2d's re-host rows
   ride `runner.test_paths` in-process (tools/selfcli_batch.sh,
   the measured wall 6:32.69 → 3:40.28 under the resident ring
   flight), and leg 4's ~1000-file boot walk lanes four ways with
   the walk counted back whole. **Landed 2026-11-29 (session 204,
   I6's last owed cell)**: leg 4's boot-side batch verb —
   `rho --fmtbatch [--check] <list-file>`, one process for N
   files, the per-file verdict unchanged (fmt_core, one body for
   the single-file verb and the batch; the registry-only
   diag_forget_files keeps the capture alive across files), the
   walk counted and printed whole for the false-green law.
   Measured: 210 ms → 16 ms on the same 100-file walk (13.3x);
   the battery tools/fmtbatch_test.sh (12 rows) rides leg 4, the
   clitest fmtbatch_verb rows pin the CLI laws.
3. **Tiered execution** — `RHO_GATE_TIER` ∈ {0,1,2}, default 0; a leg
   declares its tier and a skipped leg prints `SKIP (tier N)` with the
   reason. Tier 0 is the everyday gate and must stay under ten minutes.
  *Landed 2026-11-24 (cut 1): the leg registry, per-leg tiers,
  honest SKIP reasons (the tier, or not-selected under
  RHO_GATE_ONLY), RHO_GATE_LIST as the plan mirror, and the ring
  guard on leg 1. **The complete free-machine run landed
  2026-11-27 (session 198): GATE GREEN (tier 0), 985s, 27/49
  green + 22 SKIPped, host darwin/arm64 with no rho-side
  concurrent workload, leg 1's rebuild and leg 2b whole (the
  night's fourth flight — the first three each caught one latent
  red), confirmed by the sixth flight on the final tree (I5 cut 4
  aboard) at 1018s — the band is 985-1018s, and the session-close
  correction says the host was not FULLY idle: two 12-day
  CPU-spinning smoke leftovers (~2 cores since Nov 15, killed at
  the session's end) rode through both flights**. The ledger: 2b 728-758s (74%), 2j 91-93s, 2e 70s,
  2i 41-42s, leg 1 42-44s. The under-ten-minutes contract is
  missed 1.64x with one leg owning the gap — **the cell closed
  the same night (session 199): 2b moved to tier 1** (the wave's
  728–758s exceeds the 720s budget alone; the batteries fly whole
  at the pre-commit tier, the everyday gate answers ~260s by the
  same ledger; the move is registry-only, no target-coverage cell
  moved).*
4. **Leg concurrency** — independent legs run concurrently under their
   own caps; the report keeps one line per leg.
   *Landed 2026-11-24 (cut 1): the nine sandbox legs in waves of
   four (the 2b wave law's measured-safe width), one log per leg,
   the report sequential; 97s under a resident ring flight — the
   two monster fixtures are the whole cost, the seven small
   fixtures answer in ~1s each.*
5. **Incremental reuse** — the check cache keyed per source hash, so an
   edit re-checks what changed (the ring's "cold consult" log is the
   measurement of what this costs today).
   *Verified already true 2026-11-24: `make clean` preserves
   build/ck (the store law) and the interpreted legs ride it warm —
   the residual 2.1s per-process floor is parse+link, not check;
   the ring's cold consult was sources genuinely moving, the cache
   working, not failing.*

Gate tiers are recorded per target in
[`../targets.md`](../targets.md); this phase owns the **bench budgets**
and the numbers, not the tier assignment. The tier-0 bench pair
landed 2026-11-24 as `tools/bench_gate.sh` + the baseline file
beside it (nbody 29.2ms → budget 45, json 58.5ms → budget 90;
recorded under a resident ring flight — conservative ceilings, the
release cut re-measures with the full line).

## 6. Order

1. The tier mechanism and the build-once hoist land first: they are
   platform, not optimization, and they shorten every later loop.
2. W.R19 lands and stabilizes. The benches are re-taken once, as the
   phase's baseline. **The interim baseline recorded 2026-11-28
   (session 200, the host under a live native ring flight — the
   numbers carry that load)**: n-body 29.3ms rho / 25.2ms rust /
   42.3ms v8 (1.2x), json 60.6 / 29.2 / 27.9 (2.1x), hashwalk
   60.3 / 21.0 / 47.1 (2.9x), textparse 75.8 / 49.3 / 89.0 (1.5x);
   hello 3090 B with -O; the tier-0 pair under its budgets (29.9 /
   61.2 against 45/90). W.R19's A/C batches + B4 + C2 landed before
   this line; the remaining B items ride the surface, not the perf
   seats.
3. P1 and P2 are the first two rows: they are design decisions that
   later code would otherwise grow around. **Both retired on
   measurement 2026-11-28** (the census + probe records live in the
   rows) — the order's substance lands as the refutation: the
   design seats they named are either already covered (the W.R3
   frame-slot law, the W.R5 guard proofs) or have no live cell on
   the evidence line.
4. I6 rides the tier work (same change).
5. Rows then enter by bench delta: the worst cell first.
