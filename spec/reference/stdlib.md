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

**The bulk data's own path: the shared arena.** The copy-in / copy-out
recipe above is the pool's road, and the region also carries the road
with no copies: `@rho-libs/kernels`' `shared` unit lays an arena over a
range of the region and hands out SPANS of it — bulk numeric buffers
resident where workers and the host reach them, read and written in
place through the typed scalar loads and stores and the 16-byte lane
windows over raw addresses (one plain wasm access each, every width
from byte to f64). The arena's lifetime is frame-reset (`reset()` — the
owning thread's call — reclaims every span at once; there is no
per-span free; a full data area answers `KerErr.ArenaFull`), and the
reuse law is generation-counted: a span handed out again under a stale
handle answers the typed refusal, never a dangling access. The ordering
law makes plain access sound: disjoint ranges need no atomic, and every
cross-worker ordering rides a sequentially consistent flag pair —
publish-then-flag, the notify included (a store alone never wakes a
parked waiter). The ndarray's threads arms run over these spans: the
elementwise kernel, the GEMM's row split and the blocked float
reduction each carry a measured size threshold below which the serial
walk runs (the record is lab/results/threads-arms.json; the thresholds'
policy is spec/internals/numeric-surface.md's section 20), and their
answers equal the serial answers bit for bit at every worker count.
The full law — the arena, the spans, the overlap rule over intersecting
ranges, and the host's door (`spanView`) with its access rules — is
spec/reference/atomics.md's "The shared spans" section; the host recipe
is docs/hosts.md. A plain wasmtime refuses a shared memory at
instantiate (docs/engine-matrix.md's threads row), so a host on the
refused side keeps the copying path above.

## the SIMD families — determinism corners and the accelerated library arms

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
  is where it wins, and a call whose first array is the longer one pays
  the padded traffic — the same bits, several times the scalar's wall
  (the reversed shape is the honest no-go).
- audio/audio `resample` — the linear-interpolation resampler: f64x2
  lanes carry each frame's position, truncation, fraction and blend
  through the scalar loop's own multiply-then-divide, cast, subtract /
  multiply / add, demote and clamp; the gather of the two source frames
  and the hold-last tail stay scalar. Bit-identical on every input; the
  f64 divide per frame is the loop's floor, and the lanes halve it.
- graphics/image `yuvFromRgbImage` / `rgbFromYuvImage` — the BT.601
  image converts: byte lanes from `load8x8U` + one byte `shuffle` per
  channel, the dot widening them to i32 lanes exactly (`I32x4.dotI16x8S`
  against [1, 0] pairs — the raw weights (38470, 65536, 116130 ...)
  exceed the dot's signed i16 inputs, so the dot widens and the i32
  lanes multiply), then each fixed-point chain as per-lane `*` and `+`
  over the I32x4 lanes with the weights the per-pixel doc spells.
  Integer ops wrap
  identically in any association, so the arms agree bit for bit on every
  image; the byte-window stages carry the conversion's win.
- The families the library does NOT reach, and why: the i16x8 audio
  curves no hot scalar routine walks (the mixer's gain rides f32, the
  limiter's envelope is a one-pole dependency chain — the biquad is
  another, one sample deep, and audio/dsp's FFT gathers its complex
  operands from two arrays no window load spans). A lane split of a
  dependency chain is a different function, and the extract/replace
  emulation is the scalar loop with overhead — those walks stay scalar.

## std/math and std/mathsimd — the float surface and the lane arm

**The two arms and the law that joins them.** `std/math` carries the
scalar float functions — the msun/fdlibm ports written in rho with no
wasm intrinsics (only `f64 + - * /`, comparisons, and the integer/float
casts), plus the additions the 2026-12 lane work brought:
`log1p(x: f64) -> f64` (the two-part 1+x sum so small rows never
cancel), `cbrt(x: f64) -> f64` (exact 2^(3q) reduction, a fitted cubic
seed, four Newton passes, one Markstein correction over the exact
residual), `hypot(a: f64, b: f64) -> f64` (exact power-of-two scaling so
the final sqrt is single-rounded), `erf(x: f64) -> f64` (three
polynomial branches on |x| — x·(1+PA(x²)) to 0.84375, `1 − (PB0 +
u·PB(u))` with u = x − 1.046875 to 1.25, `1 − exp(−x²)·(PC0 + u·PC(u))`
with u = (x − 3.625)·PC_SCALE to 6, exactly ±1 past 6), and
`sigmoid(x: f64) -> f64` (t/(1+t) below zero so the negative tail keeps
subnormal accuracy, 1/(1+exp(−x)) above). `std/mathsimd` (the numeric
surface design record names the unit) is THE LANE ARM: one function per
scalar float function per float lane family — `expF64x2(F64x2)`,
`expF32x4(F32x4)`, and the same shape for sqrt, exp, ln, log2, log10,
log1p, expm1, pow, sin, cos, tan, asin, acos, atan, atan2, sinh, cosh,
tanh, cbrt, hypot, erf, sigmoid — each THE SCALAR ALGORITHM'S OPERATIONS
IN THE SCALAR'S ORDER, lifted to lanes. No fused relaxed-SIMD
instruction appears anywhere in the unit: every operation is a
baseline-SIMD instruction with the per-lane IEEE answer, so V8 and
wasmtime answer bit for bit the same and the scalar comparison is exact.
The narrow family's seam is fixed: an F32x4 input promotes exactly
(`F64x2.promoteLowF32x4`), the F64x2 transcription runs two lanes at a
time, and the answers demote back (`F32x4.demoteF64x2Zero`) — the narrow
arm's answer IS the scalar arm's answer demoted, bit-identical to
`math.exp(x as f64) as f32` by sweep. `sqrtF64x2`/`sqrtF32x4` are the
wasm sqrt instructions directly (correctly rounding the exact root is
the scalar contract's own law, so the instruction and the scalar
Newton+Markstein walk land on the same bits; the software walk finishes
with an exact-neighbor comparison — twoProduct keeps r·r − x exact and
the smaller residual wins, ties to even — because a Markstein delta can
sit exactly on the rounding step's halfway point, where a single
subtraction cannot carry the sub-ulp tail).

**The committed reference tables.** `tests/fixtures/mathsimd` carries 44
tables (22 functions, f64 and f32) of correctly rounded references
generated ONCE by the arbitrary-precision evaluator in
`lab/mathsimd-refgen.py` — Python stdlib decimal at 220 digits; pi via
Machin's formula; trig and inverses via reduction + Taylor on the same
decimal arithmetic; binary64 and binary32 correctly rounded (binary32
straight from the decimal value, never through binary64) — with every
table's SHA-256 in `manifest.json`. The suite verifies the hashes and
never regenerates the tables; a planted edit breaks the hash census, a
planted wrong scalar coefficient breaks the committed bound, and a
planted wrong lane coefficient breaks the bit identity (each proof lives
in tools/std-tests-mathsimd.test.mjs and has demonstrated teeth). The
committed contracts — the per-function maximum error in ulps against the
correctly rounded reference, on the committed tables — are:

| function | f64 bound | f32 bound |
|---|---|---|
| sqrt, cbrt | 0 | 0 |
| exp, ln, log1p, sin, cos, tan, asin, acos, atan, atan2, cosh, hypot, erf | 1 | 0 |
| log10, expm1, sinh, tanh, sigmoid | 2 | 0 |
| log2 | 3 | 0 |
| pow (the composite path; integer-exponent rows are exact) | 624 | 0 |

(the manifest is the source of truth row by row; every f32 bound is 0 —
the demoted answer was bit-exact against the correctly rounded binary32
reference on the committed grids). The pow row is the composite path's
own law: its error grows with the product |y * ln(x)| — one rounding of
that product perturbs the result relatively by the product — and the
committed grid's worst row sits at a product near 670, where the
amplification reaches ~624 ulps. The integer-exponent rows (the ladder,
one rounding per multiply) and the special-case table are exact, and the
host libm — whose pow reduces through log2 — is not the accuracy
authority here; the committed correctly rounded tables are. The domains are the scalar domains
the in-code docs spell: asin/acos close on [−1, 1] with the NaN past it,
ln/log2/log10/log1p refuse the non-positive side with the IEEE signed
zeroes and the −inf at zero (log1p at −1), pow/atan2 carry the full IEEE
zero-and-infinity tables, erf/sigmoid answer ±1 and the 1/0 rails at the
infinities, and every NaN operand propagates as NaN.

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

## std/regex — the NFA derivation, refusal whys, and the measured record

**The linear-time construction.** Every instruction enters the thread
list at most once per input position (generation stamps), so matching
runs in O(len(text) * len(program)). Leftmost-first semantics come from
the thread list's priority order: the thread that would match first in a
backtracking engine sits earliest in the list, so greedy/lazy behavior
falls out of the simulation order without giving up the bound. The
catastrophic patterns that stall a backtracking engine for hours
(`(a+)+$` against 30 a's) complete in the same linear pass.

**The refusal whys.** Each refusal names the linear-time property it
protects: a backreference would force replay-and-retry, the exact cost
the Thompson construction exists to refuse; a zero-width sub-match that
reports without consuming (lookaround) cannot be simulated in one
ordered pass; a word boundary is a position predicate the subset's two
anchors do not carry; hex escapes, named groups and inline flags are
scope decisions recorded as refusals in 0.1.x. The nesting depth cap
(100) is the same shape the language's own parser uses to keep a
hostile expression a compile error instead of a stack overflow.

**The measured record.** std/tests/regex_perf.rho self-times with
std/bench and prints its figures — on a developer machine (Node/V8)
about 20 microseconds per (a+)+$ compile, about 23 microseconds per
isMatch over the classic killer (thirty a's, then b — the input that
sends a backtracking engine down ~2^30 paths), and about 12 milliseconds
per findAll over a 10000-character key=value haystack (2500 matches,
each an allocated Match); tools/std-tests-text.test.mjs bounds all
three generously (5 ms / 2 ms / 200 ms). The claimcheck probe pins the
leak-free side. The stamp counter is i32: one Regex reused across more
than 2^31 simulated positions would wrap it, which no test, bench or
plausible program reaches.

## std/json — the storage-shape rationale

**Why documents and string values are `Bytes`.** rho strings are opaque
(no char access, no constructor from bytes), so documents and string
values are `Bytes`, not `string`; Bytes cannot be Map keys and strings
cannot be ordered, so objects are a key-sorted `Array[Member]` rather
than a `Map[string, Json]`.

**The string-key spellings' arrival order.** The boundary spellings
accumulated in stages, each answering a call shape callers kept
spelling by hand: the string-key lookups (`get`, `member`) and `asText`
carry the conversion at the boundary while the Bytes-taking forms stay
for callers already holding bytes; `obj` gives a hand-built object the
parsed tree's member order and `serializeText` is the canonical bytes as
a `string` (the display path the drivers kept spelling
serialize-plus-decode for); `getOr` and `atOr` are the builtin Map's
`getOr` law over the tree (one call per lookup, a miss answering the
caller's value — the `Json.Null` stand-in keeps every later shape
question total without a match per site); `bytesEqual`/`bytesCompare`
read beside the language's own `Bytes` `==` and ordering operators,
which carry both laws as builtins — the unit's own member walks read the
operators directly, and the two fns exist for the callers that spell the
check as a call.

**The synthesized impls' arrival.** The `ToJson`/`FromJson` contracts and
the compiler-provided impls (the Show printer's law, no attribute
syntax) are the tree ↔ types law's shape; a user `impl` wins per type.

**Depth.** The explicit-stack walkers exist because a recursive shape
overflowed near 400 levels; the stack walkers parse 10,000-deep
documents. The exact decimal-to-binary conversion behind the number law
is a small bignum on 30-bit limbs.

## std/test — the ulp metric, the assert composition, the skip derivation

**One equality check.** The suite's equality surface is `eq[T]` alone:
one generic check over every type whose `==` the language defines — a
bool, an i64, a string, `Bytes`, a tuple, a struct with a user `impl
Eq` all ride the same method, and the failure line renders both sides
through Show. The per-type spellings an earlier draft carried
(`eqBool`/`eqI32`/`eqStr`/`eqBytes`/`eqF64`/`eqShow`) are gone; what a
generic `==` cannot express stays explicit beside it: `isTrue` for a
bare condition, and the tolerance helpers `approx` (the Suite method)
plus the free `approxF64`/`ulpDiff64` pair. `eq` over f64 is plain IEEE
`==` — NaN equals nothing — so a pin that must answer on a NaN spells
`s.isTrue(label, got != got)` and a pin that needs a tolerance spells
`approx`.

**The ulp distance derivation.** `ulpDiff64` reads each double's IEEE
bits (the language's `toBits()`, one instruction — nothing here
reimplements bit plumbing), strips the sign, and the distance is
|magA - magB| for equal signs and magA + magB across the sign boundary
(+0/-0 are 0 apart, -min-subnormal/+min-subnormal are 2 apart). NaN has
no distance to anything, so NaN in answers `None`. A cross-sign
distance at or past 2^63 - 1 (only pairs near -max/+max) saturates to
the i64 maximum — every sane threshold behaves identically there, and
the wrapping i64 sum is never returned.

**Why a Suite and not assert.** The language builtin stops at the first
false condition; the suite's record-and-continue shape is what a test
run needs to report every failure and end with a meaningful exit
status. The two compose: assert for invariants inside a running
program, a Suite for batches of checks.

**The skip law's shape.** The law exists for the environment-dependent
pin: the suite probes its device once (the same open the pin itself
makes) and a host without the device records the skip where an
unguarded check would record a red — the run stays green, and a host
that DOES carry the device runs the same code past the probe and pins
the same values as always.

**The storage.** The suite's mutation is the one append to its shared
failures array plus the counter bump — exactly what the utf8 feed's
`push` rebuild does for the feed; the collection-aliasing law (one
storage, every view sees it) is what lets a value taken earlier see the
count advance.

## std/random — the output and distribution derivations

**nextF64's exactness.** The value is the top 53 bits of the raw output
scaled by 2^-53 — the construction is exact (a power-of-two scale of an
integer below 2^53), so every value it can produce, it produces exactly.

**nextIntIn's rejection.** Lemire's multiply-shift: one 64x64 multiply,
take the high half; the (exponentially unlikely) biased draws are
rejected and redrawn, so the result is unbiased — no modulo bias
anywhere.

**The all-zero state.** The one state xoshiro256 cannot leave (its
transition maps zero to zero, producing only zeros) is replaced, before
any step, by the fixed non-zero state drawn from the splitmix64 chain of
counter 0. The constructors apply the law defensively and so does
`nextXo`.

**The distributions' constructions.** `nextGaussPair` maps two uniforms
into (-1, 1), rejects while u*u + v*v >= 1 or == 0, then answers
z0 = u * sqrt(-2 ln s / s), z1 = v * sqrt(...) — the classic Box-Muller
without the trig, mean 0 variance 1 by the polar symmetry.
`nextExponential` is -ln(1 - u) with u from `nextF64` (1 - u is in
(0, 1], so the log never sees 0). `nextBernoulli` is the comparison
`nextF64 < p`, correct at the p <= 0 / p >= 1 / NaN corners without
special cases because the uniform is half-open [0, 1). `shuffle` is
Fisher-Yates: for i from n-1 down to 1, swap i with a uniform in 0..i
from `nextIntIn`; every permutation of n items is exactly equally likely
(1/n! exactly, since every step is an unbiased uniform over its range).
