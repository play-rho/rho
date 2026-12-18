# PERF11 lane (perfsurvey): the scalar-append lever — `s += "${scalar}"` loses its intermediate string (2026-12-16)

Branch `lane-perfsurvey`, base master cc93592f. Every wall number below is
**provisional** (same-process interleaved A/B on a CONTENDED box — load
average 18.7 at session start, seven lanes compiling; the quiet re-take per
wall-measurement-recipe.md is OWED). This lane's run:
`lab/scratch/perf11/ab-append-results.json`; the committed
`results/baseline.json` is untouched. No `lab/run.mjs` wall pass was run (the
machine is loud; absolute walls belong to the coordinator on a quiet machine).

## The survey

1. **What is already measured** (lab/results, lab/notes): the fine-band
   allocator (mem2, −29/−33/−34% string footprints), prealloc
   `Array/Map/Set.new(n)` (1.19–1.57x provisional), the length-read collapse
   (perf10, condlen 0.891x V8), bulk copy/fill (perf9, −92.8%/−94.5%),
   sign-fix fold + walker sharing (perf8, fir 2.33→1.28x), coalescing
   (fir tap slope 1.32–1.35x), SIMD std kernels (matmul 15.8x, blocked
   23.8x, conv2d 3.5x), LSP memoization (8.4–113x same-text repeats).
2. **Memory survey residue**: object header is 8 B RC + 4 B tag = 12 B;
   packing it to 8 B saves 4 B/object (~5% of a 100k-string workload) but is
   an ABI break (host.ts/abi.ts own the ABI constant) — REPORTED, not done.
   Growth factors and empty-collection trims were already measured and
   refused by the mem lanes. String concat already reuses the accumulator's
   buffer in place when RC==1 (emitRhoStrConcatBody) — the representation is
   sound; the waste was the intermediate object in front of it (below).
   charAt/charsCount already carry ASCII-flag fast paths.
3. **Complexity survey**: the compiler passes are each a single explicit-stack
   walk with documented pipeline-position dependencies (index.ts) — no
   repeated full-IR scans worth fusing. The remaining O(n) per-iteration
   costs that the audit history named are the per-character appends (below)
   and the char-index walk on non-ASCII strings (a future indexing-structure
   lever; spec/roadmap.md, stage 5). std algorithms: sort is a documented fn-pointer
   comparator (trait bounds need the operator trait — 0.2.x).
4. **Language-feature use**: the dogfood audit's landed state holds — no
   `array_pop`/`map_new` old spellings anywhere, the utf8Push copies are
   deduped onto `text::utf8Push`, overloads/deferred-init are taken where
   0.1.x allows. std carries one trait impl (`Eq for Bitset`); sort's fn
   comparator is the documented right choice, not a gap.

## The lever (the one lab/notes/std-string-append-sites.md left for a future lane)

`out += "${expr}"` with one scalar piece lowered to `rho_fmt_<kind>(expr)`
(a fresh one-value string allocation) + `rho_str_concat(out, temp)` (in-place
append) + drop(temp) — one allocation and one drop per appended character or
digit, across the 19 std sites the append-sites note mapped (text
substring/replaceAll/reverse, latin1Decode, hex/base64/hash encoders, bigint's
decimal builder). No rho-source rewrite could remove it; the fix had to be a
compiler lever.

**What landed** (~330 lines):

- `packages/compiler/src/wasm/emit.ts` — the concatN body's piece-formatting
  closures (`normalizeCp`, `charLenInto`, `charWrite`, `digitCount`,
  `digitWrite`) extracted to module-level functions over an explicit
  `ConcatFormatCtx` (byte-identical emission; the full suite pins it), and
  `emitRhoStrConcatScalarBody(kind)` generating four runtime helpers:
  `rho_str_concat_char` / `_i32` / `_byte` / `_i64` (params `a`, v; result
  string). The buffer laws are `emitRhoStrConcatBody`'s own: in-place when
  `*(a)==1 && cap >= total` (length + ASCII-flag rewritten over the unchanged
  capacity bits), else one fresh block with the doubling rule
  (`2*cap` when this call is the only owner and it exceeds the total). The
  formatting laws are the concat pieces' own.
- `packages/compiler/src/lower.ts` — `scalarAppendTarget(value)`: an
  interpolation with EXACTLY one scalar piece (char/i32/byte/i64) and no
  other text returns the helper name; the four append sites (local, field,
  cell, array element) emit the consuming call instead of
  format-then-concat. Every site's RC shape is the rho_str_concat shape, so
  rc-insert and the balance verifier see hand-written law.
- Refusals stay generic: non-empty text piece, two or more pieces, float/bool
  piece (the evalAsText path), plain string append, binary `+` spellings.

## A/B (provisional, contended; method + date in ab-append-results.json)

Same-process interleaved, alternating rounds, per-side median of 15, Node
26.15.0, V8 in-process; checksums asserted equal before timing. Load
1-min 18.66 at session start.

| driver (shape, scale) | base | lane | ratio |
| --- | ---: | ---: | ---: |
| charLoop (char-per-append, 2.88M appends) | 40.06 ms | 8.60 ms | **0.215x** |
| digitLoop (i32 digit appends, 500k) | 6.56 ms | 1.77 ms | **0.270x** |
| byteLoop (byte appends over a preallocated buffer, 500k) | 7.20 ms | 1.73 ms | **0.240x** |
| bigAccumulator (3x262k mixed appends, 8 MB) | 11.29 ms | 3.09 ms | **0.274x** |
| nibbleLoop (lookup-table encoder, 500k) | 44.29 ms | 36.10 ms | 0.815x |

The nibble shape is dominated by its per-call `chars()` lookup allocation —
the append win is real but diluted; a lookup-table encoder that indexes a
Bytes table instead (no per-call allocation) would ride the lever fully.
Driver: `lab/scratch/perf11/ab-append.mjs` (rerunnable against any two dists).

## Gates

- `node tools/claimcheck.mjs`: **GREEN=421 RED=0** — +3 probes:
  `opt/scalarappend-fires` (value-identical vs the generic `+` twin, firing
  side carries no MORE runtime bodies; code bytes are NOT the pin — the char
  helper's UTF-8 ladder is bigger than the formatter body it replaces, while
  doing strictly less work per append), `opt/scalarappend-irshape` (one
  concat_char call, zero formatter calls), `opt/scalarappend-digit-fires`
  (the i32 twin, twin 68 code bytes larger).
- `node tools/fuzz.mjs --start 3 --seeds 12`: FUZZ OK — 12 seeds, 8 programs
  executed, 6 cleanly rejected, 1 mirror-checked, formatter invariant green
  (seed 2 skipped per the perf8 note: pre-existing compile-scaling stall on
  master).
- New unit suite `packages/compiler/test/scalar-append.test.ts` (13 cases):
  fires for all four kinds + the field/element sites, refusals (text piece,
  two pieces, float piece, plain append keeps rho_str_concat), formatter
  byte-identity across zero/negatives/INT_MAX/INT_MIN/i64-min/byte, the
  ASCII-flag law (multi-byte append clears it; charsCount/charAt walk),
  the fresh path under a shared accumulator, double-main re-entry (same
  value, no leaks, no memory growth).
- compiler.js gzip: base (cc93592f dist via the site recipe) **131.56 KB**,
  lane **132.48 KB** (+0.92 KB: four runtime bodies + the intercept). The
  site pin moved 132 → 133 with the measured history comment
  (packages/site/test/site.test.mjs) — the established per-lane pattern
  (SIMD bumped 128 → 132 at +1.04; perf9 bumped 131 at +1.61).

## Hazards for the merge

- **The site suite is RED on exactly one test until the zh mirror lands**:
  "the markdown sources and their Chinese translations stay in step"
  (85/86 pass standalone) — the stale-zh gate: the EN Unreleased now carries
  44 Changed bullets where the zh file carries 43 ("sync the translation
  before it misaligns the merge"). The changelog browser test passed
  standalone; its failure inside the first full-suite run under four-lane
  load was the known i18n lazy-load flake shape. Per the lane law
  CHANGELOG.zh.md was NOT touched; the paste-ready zh mirror of the new
  entry (append as the LAST bullet of the zh Unreleased `变更` section):
  see the block at the bottom of this note.
- The site pin bump is in `packages/site/test/site.test.mjs` (2 lines + 5
  comment lines) — the site lanes may touch that file; merge order matters.
- The std append sites need NO edits — the lever changes their lowering in
  place. If DOCCELLS rewrites an append site's comment, nothing breaks.
- `rho_fmt_char`'s surrogate normalization window (`(cp-0xd800) <u 0x200`)
  covers only half the surrogate range; unreachable through the checker (the
  i32→char cast refuses invalid scalars), noted here for the next editor of
  that ladder — NOT changed (behavior law, not perf).

## The paste-ready zh mirror (for the merger, not committed per lane law)

```markdown
- 字符串追加标量值不再分配中间的一次性字符串。`s += "${expr}"` 当插值只携带
  一个标量片段（`char`、`i32`、`byte` 或 `i64`）时，现在降低为一次
  `rho_str_concat_char`/`rho_str_concat_i32`/`rho_str_concat_byte`/
  `rho_str_concat_i64` 调用，把该片段直接格式化进累加字符串自己的缓冲区——
  当累加字符串是唯一强引用时就地写入（沿用 `rho_str_concat` 已有的就地
  复用法则与新块的倍增增长法则），否则一次新块拷贝——而旧 lowering 先把
  片段格式化成一个全新的一次性字符串，每追加一个字符或数字都多付一次
  分配和一次释放，然后才轮到 concat 看累加字符串的缓冲区。格式化法则与
  插值片段的完全一致（与 concat 函数体共享模块级实现：同一代理对规范化、
  同一数字阶梯、同一 UTF-8 编码），每个追加位置的消费式 RC 形状不变；
  四类必须保持通用路径的拼写（非空文本片段、两个及以上片段、浮点或
  布尔片段、普通字符串追加）逐一钉住。同进程交替 A/B，输出逐位一致
  （临时机器受载，静默重测欠着）：每字符追加循环 288 万次 0.21x 墙钟、
  i32 数字追加 0.27x、byte 追加 0.24x、3×262k 混合累加 0.27x、查表编码器
  形状（查表成本为主）0.82x。std 中每一条逐字符追加的文本路径——
  `substring`、`replaceAll`、`reverse`、`latin1Decode`、hex/base64/hash
  编码器、`bigint` 的十进制构造——不改一行源码即骑上该杠杆。13 个单元
  测试与 3 个 claim-check 探针钉住 fire/refuse 法则、值一致性、混合内容
  累加器的 ASCII 标记法则，以及 double-main 重入形状。
```

## Artifacts

- `lab/scratch/perf11/ab-append.mjs` — the interleaved A/B driver (default
  sides: a base dist snapshot at `dist-base/src/index.js` vs the workspace
  dist; the snapshot was removed from the tree after the run — rebuild it
  from `git archive cc93592f` + `pnpm --filter @play-rho/compiler build`).
- `lab/scratch/perf11/ab-append-results.json` — the recorded numbers.
- `lab/scratch/perf11/splice-ctx.mjs` — the one-shot extraction edit (kept
  for the record).

Provenance (2026-12-18, layout lane): the scratch tree this note cites — its harnesses, A/B drivers, repro fixtures and per-lane result records — was removed from the tracked tree (555 files, 39% of it compiled artifacts) and is preserved in full on the branch `backup/lab-scratch-2026-12` (branched at `ec75d7b3`); the numbers above stay reproducible from that branch.
