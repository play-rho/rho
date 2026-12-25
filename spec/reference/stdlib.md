# Standard library behavioral notes

The standard library's `///` doc comments state each unit's contract in
the shape spec/style.md's concise-comment rules define: the summary, the
arguments and returns, the error variants, the ownership notes, and one
doc-tested example. The deep material behind those contracts — the
derivation a law rests on, the full grammar enumerations, the algorithm
internals, the measured records — lives in this page, one section per
unit, and the doc comments link here instead of re-deriving.

## std/text — indices, encoding, and line breaking

**Indices are character indices.** Every index the unit takes or returns
is a position `chars()` yields, not a byte offset; rho strings are UTF-8
and `.len()` counts bytes. The work happens on Unicode scalar values, so
multi-byte content passes through untouched and well-formed input comes
back well-formed. Ill-formed bytes reach the unit already decoded — the
language's one U+FFFD-per-bad-byte decoding — so no function in the unit
sees raw ill-formed input.

**Case mapping mechanics.** ASCII takes the fast path. The Latin-1
supplement's accented letters take the one-delta path: à..þ
(U+00E0..U+00FE, ÷ excepted) lose 32 to become À..Þ, and À..Þ
(U+00C0..U+00DE, × excepted) gain 32 going back. Both moves stay inside
the byte range, which is what lets the byte-cast name them and keeps the
mapping table-free. Every other character passes through untouched; the
rest of Unicode's simple case mappings (Greek, Cyrillic, Latin Extended
A/B, and µ) live in std/case's tables, and locale rules (Turkish ı/İ,
Greek final sigma) are out of scope everywhere.

**Ordering derivation.** `compare` orders by Unicode scalar value,
shorter-prefix first. For well-formed UTF-8 this is exactly byte-wise
lexicographic order: UTF-8's leading-byte structure preserves code-point
order in the encoded byte sequence. It is not always JavaScript's `<`,
which compares UTF-16 code units — an astral character such as U+1F600
sorts below U+FFFD by surrogates but above it by code point.

**The UTF-8 validation grammar.** `isValidUtf8` implements the full RFC
3629 grammar over a `Bytes` buffer: the lead-byte table (00..7F, C2..DF,
E0..EF, F0..F4), the continuation range 80..BF everywhere, and the
second-byte bounds that exclude overlong forms (E0 requires A0.., C0/C1
are invalid leads), surrogates (ED requires ..9F) and out-of-range
scalars (F4 requires ..8F; F5..FF are invalid leads). Truncated
sequences at the end of the buffer are rejected; the empty buffer is
valid. `utf8Push` is the encoder half of the same grammar — one code
point per call, 1..4 bytes by the width table, and the width it answers
is `utf8Width`'s answer for the same code point (the drivers pin the two
side by side).

**The incremental decoder's state machine.** `utf8FeedNew` builds the
feed that `push` and `finish` drive: a byte-at-a-time RFC 3629 state
machine for input arriving in pieces. Bytes are consumed in order; every
complete code point is appended to the push's `cps` output; the first
sequence violating RFC 3629 stops the push with `err = Some(...)`, and
an errored push carries no code points — the offending byte counts as
consumed, the interrupted sequence is abandoned, and bytes of the same
push after the violation are not fed, so a caller resynchronizes by
feeding from the next byte. Reaching end of stream with bytes still
pending is the one error `finish` reports; `finish` on a clean feed
succeeds and never changes state.

**The string limit.** rho strings can only be built from characters a
program already has: `as char` is defined only from `byte` (Latin-1), so
no pure-rho code can synthesize a character above U+00FF, and a decoder
cannot hand multibyte text back as a `string`. The feed therefore emits
decoded scalar values as `Array[i32]`; a caller whose text stays Latin-1
builds the string with `"${cp as byte as char}"`.

**Line breaking — the curated UAX #14 subset.** The rule set is the
small explicit boundary statement the showcase typesetting needs, not
the full algorithm (its thousands of pair classes stay out). A break may
sit immediately before position i (0 < i < charsCount(text)) when the
pair either side admits it:

- Space-run end: `text[i-1]` is `' '` and `text[i]` is not — exactly one
  opportunity per run of spaces, at its end; a run never splits.
- CJK adjacency: neither side is `' '` and at least one side is
  `isCjkChar` — every pair inside a Han/Hiragana/Katakana stretch, and
  the boundary where such a stretch meets any non-space neighbor. A
  Latin-Latin pair is never an opportunity; a word is never split.

The no-break punctuation guards veto both: no break immediately after an
opening bracket — ( [ { （ ［ ｛ ｟ 「 『 【 《 〈 〔 — and none immediately
before a closing bracket or the comma/period family — ) ] } , . : ; ! ?
） ］ ｝ ， ． ： ； ！ ？ 。 、 」 』 】 》 〉 〕 ｠ — so （漢字） never opens
mid-bracket and no line starts with ） or ，. A line may start with an
opening bracket (the guard is after-only), and breaking resumes directly
after a close. The script set is the three whole blocks `isCjkChar`
names — Han U+4E00..U+9FFF, Hiragana U+3041..U+309F, Katakana
U+30A1..U+30FF; the prolonged mark ー and unassigned slots behave as
their block, while 、 。 and friends are CJK punctuation by code point
outside the three (they carry the guards but are not script members).
Hangul, fullwidth Latin and everything astral take the ordinary non-CJK
side. U+30FB and U+2026 are ordinary characters. These two guard lists
are the complete no-break inventory.

`lineBreaks` is greedy first-fit over `breakPoints` with a
caller-supplied measurer (`(string) -> i32` — a character grid, the
caller's own scale, or graphics/font's advance and kern summed over the
string), trimming each line's trailing ASCII whitespace. A chunk wider
than `maxWidth` gets its own line — the greedy overflow — so the walk
terminates for every input. No hyphenation anywhere in 1.0: a word never
splits, a hyphen never invites a break, soft hyphens are not read, hard
breaks are not a rule here (the caller splits paragraphs first).

**Edit distance internals.** `editDistance` is Levenshtein under the
unit cost law (one insertion, deletion or substitution costs 1; a
transposition is not one operation — "ab" -> "ba" costs 2; Damerau's
extension is out of scope). The implementation is a two-row dynamic
program over the characters, the rows min(na, nb) + 1 wide after the
shorter string rides the columns — two i32 arrays per call whatever the
input lengths, symmetric in its arguments.

## std/parallel — determinism, protocol, and capacity

**Why the region.** Rho heap objects are single-threaded (RC never
crosses a thread), so a worker cannot walk a heap array. What crosses is
raw memory: the program copies a slice of its data into the shared
region as plain words, the workers map their own disjoint part of each
chunk, main copies the chunk back out, and per-worker partials ride
cells main folds in worker-id order.

**The deterministic split.** `sliceStart` / `sliceLen` are the
overflow-free contiguous split, a pure function of (len, workers): worker
id w always owns exactly the same slice of every chunk whatever the
scheduler does, first id first. The fold reads the partial cells in
worker-id order and combines left to right, so a floating-point
reduction has one bit-identical answer per (len, workers, cell
contents). The handshake adds no reorder freedom: each chunk's copy-in
happens before its publish, each worker's kernel before its arrival, and
main's copy-out only after every worker arrived.

**The ring's futex laws.** Each direction keeps both of its laws: the
handoff — every crossing stores its value or counter first and notifies
second, so no wake ever loses the event that caused it — and the
generation counter — a party parks on the counter value its blocking
decision read, never on a fresh load, because parking on a value read
after the decision can wait out the very pop or push that answered it
and deadlock both parties. The counters are the generations: a parked
party waits past exactly the value it saw, and the other party's
store-plus-notify moves it. Neither side ever spins. A party may start
before the program's main runs (the pool spawns first): a party that
reads the still-fresh layout (capacity 0) parks on the capacity cell
until `ringInit` stores it and wakes them. In the multi-producer /
multi-consumer queue every party claims its slot through a cas —
exactly-once by construction.

**Capacity and the measured crossover.** The region is 4 KiB by default;
the coordination block below `dataBase()` leaves 4068 bytes — 1017
i32/f32 slots or 508 i64/f64 slots per chunk. A workload wanting more
per chunk spells `[build] shared-region-bytes` (an 8-aligned byte count
of at least 16; the emitter reserves the region as static data, so the
memory auto-fits over it). The lab record
(lab/results/threads2-parallel.json, the probe behind this unit)
measures the chunked lane against the serial loop: at a trivial
per-element kernel the copy protocol dominates (the pooled run is slower
than serial at every pool size); the lane breaks even once the kernel
costs enough per element, and the record's `ratio_vs_serial` fields
state where. `[build].max-pages` raises the shared memory's grow ceiling
(not the region); the region's size is the emitter constant.

## std/simd — determinism corners and the accelerated library arms

**Float determinism boundary.** Reassociating a sum ACROSS lanes or over
a loop rounds differently from the scalar left-to-right order — a
reassociated SIMD sum is not bit-identical to its scalar twin, and code
that needs the exact scalar order keeps the scalar loop. The integer
families are bit-exact: every integer op answers the same lane words its
scalar twin spells, so a windowed loop and its scalar twin are
bit-identical where both wrap (the saturating ops are their own
documented clamp, not a scalar twin).

**The relaxed-SIMD corners.** The relaxed-SIMD proposal's spec change
made a NaN operand and the +0/-0 pair implementation-defined for the
underlying min/max instructions, so those two corners are the engines'
choice by spec, not a spec guarantee. Every engine probed (V8, wasmtime
40) resolves them exactly as the doc states — NaN propagates from either
side, min(+0, -0) is -0 — and the probe (lab/notes/relaxsimd.md)
re-runs the corners to keep the claim honest.

**The library's accelerated arms.** The hot std routines ride these
families through the capability pairs (the `#[cfg(simd)]` /
`#[cfg(not(simd))]` shape nn/nn's kernels and graphics/image's row
copies spell), each bit-identical to its scalar twin exactly where the
operation is exact — every pair's in-code pin holds both arms to the
same naive reference, and tools/capabilities.test.mjs runs each driver
under both builds and requires identical output. The routines:

- audio/dsp `convolve` — the FIR: f64x2 lanes, four output cells per
  step over a zero-padded signal, each lane accumulating its cell's taps
  in the scalar walk's own ascending order; the padded ±0.0 terms move no
  bit of a partial sum that can never be -0.0, so the arms agree bit for
  bit on EVERY input. The speed has a shape law: the arm slides the
  second argument, so the FIR shape (taps first, the long signal second)
  is where it wins — 4.3x in lab/results/simd-library.json — and a call
  whose first array is the longer one pays the padded traffic (the
  record's fir-reversed row is the honest no-go).
- audio/audio `resample` — the linear-interpolation resampler: f64x2
  lanes carry each frame's position, truncation, fraction and blend
  through the scalar loop's own multiply-then-divide, cast, subtract /
  multiply / add, demote and clamp; the gather of the two source frames
  and the hold-last tail stay scalar. Bit-identical on every input; 1.3x
  in the record (the f64 divide per frame is the loop's floor, and the
  lanes halve it).
- graphics/image `yuvFromRgbImage` / `rgbFromYuvImage` — the BT.601
  image converts: i16x8 lanes from `load8x8U` + one `i8x16Shuffle` per
  channel, the dot widening them to i32 lanes exactly (`i32x4DotI16x8S`
  against [1, 0] pairs — the raw weights (38470, 65536, 116130 ...)
  exceed the dot's signed i16 inputs, so the dot widens and the i32
  lanes multiply), then each fixed-point chain as per-lane i32x4Mul /
  i32x4Add with the weights the per-pixel doc spells. Integer ops wrap
  identically in any association, so the arms agree bit for bit on every
  image; 12x in the record.
- The families the library does NOT reach, and why: the i16x8 audio
  curves no hot scalar routine walks (the mixer's gain rides f32, the
  limiter's envelope is a one-pole dependency chain — the biquad is
  another, one sample deep, and audio/dsp's FFT gathers its complex
  operands from two arrays no window load spans). A lane split of a
  dependency chain is a different function, and the extract/replace
  emulation is the scalar loop with overhead — those walks stay scalar.

## std/wasm — the full refused-shapes enumeration

The unit doc carries the reader law's summary; this section carries its
complete enumeration. Each shape reads as NO SECTION and the full reader
answers `None`:

- a module without the section;
- a truncated or otherwise malformed section;
- a record whose payload is not consumed exactly;
- an unknown kind byte in edge position;
- a bad export-kind or bool byte;
- an exported-type row naming an unknown pool node;
- a row whose face byte is neither the value face nor the handle face;
- a handle face naming a method whose export row the section does not
  carry;
- a duplicate, missing, out-of-order or must-understand-unknown record;
- a by-value cycle in the pool;
- trailing bytes after the last record;
- an `abiMajor` other than `RHO_ABI_MAJOR`.

A higher `abiMinor` loads regardless: an unknown record whose
must-understand bit is clear skips through its byte length, and an
unknown pool node kind skips through its frame — the addition never
refuses. The compiler-side reader's own law is spec/abi.md's reading
law; this unit is the rho-side twin of the same grammar.

## std/fmt — the f64 rounding derivations

The unit doc carries the three spellings' contracts; this section
carries the derivations behind them.

**The exact one-rounding method.** Every f64 spelling rounds the exact
binary value ONCE, at the final decimal digit, computed over the true
m * 2^e expansion of the double with exact big-integer arithmetic
(30-bit limbs, in std/bigint). No scaling by floating 10^prec — there is
no double rounding anywhere.

**Ties.** An exact half at the cut (which only dyadic values produce,
e.g. 0.125 at 2 digits) rounds AWAY FROM ZERO, both signs: Node spells
(0.125).toFixed(2) as "0.13" and (-0.125).toFixed(2) as "-0.13", and the
seeded grid includes those exact dyadic ties.

**The fixed sign law.** The fixed path keeps toFixed's sign law — a
negative input keeps its "-" even when the rounded magnitude is zero
((-1e-7).toFixed(2) is "-0.00"), while -0.0 is not negative (IEEE
-0.0 < 0.0 is false) and prints "0.00"; `plus` adds "+" exactly when no
"-" was added. `fixed()`'s snap applies to the rounded result, never to
the rounding itself — the law is bit-for-bit compatibility for f64 and
emitter-legible bytes for fixed.

**The exponential derivation.** The digits are
round(|x| / 10^g * 10^p), where g is the decimal exponent
10^g <= |x| < 10^(g+1) (g in -324..308 for a finite nonzero double),
through the same 30-bit-limb bignum as the fixed form — one rounding, at
the final digit; ties round AWAY FROM ZERO, both signs (1.0625 at prec 3
is "1.063e+0", -1.0625 is "-1.063e+0"). A carry at the top moves the
exponent up and drops the last digit: 9.95 at prec 0 is "1e+1", 9.99 at
prec 1 is "1.0e+1". The exponent spelling is Node's: `e` (or `E` when
`upper` — JS has no upper form; the flag follows fmt's radix-16
convention), ALWAYS a sign, no zero padding of the exponent digits.
Zero (either sign) prints "0.00e+0"-shaped output; NaN and the
infinities print bare (Node's toExponential throws on all three; this
module never traps). Width, alignment, `plus` and `zero` apply through
the same padding law as the fixed form (zeros after the sign).

**The precision domain.** The validated precision domain is 0..=27
digits (5^27 still fits the exact multiply chain comfortably); larger
`prec` is clamped to 27, for every spelling that takes one.

**roundHalfAway's derivation.** The shortest decimal that reads back as
the value is the digits the interpolation spells; the binary 2.675 is
really 2.674999..., which is why `${2.675:.2}` is "2.67" while
roundHalfAway(2.675, 2) — rounding the shortest decimal — is 2.68.
