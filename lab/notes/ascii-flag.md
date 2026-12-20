# The string header's ASCII flag: the lever is banked — the audit and the measurement it never committed

A measurement-only lane (no compiler change accompanies it). The candidate:
an ASCII flag in the string header so `charAt`/`chars` skip decoding on
ASCII strings — todo 20's Strings lever. The honest verdict, audited rather
than assumed:

> **The lever is fully banked.** It landed at bfecaa51 (2026-12-13) —
> "the dead array runtime goes, and strings remember their ASCII fact" —
> with every maintainer the lever's design requires and all three fast
> paths already in place. What that landing never committed was the
> lever's performance record: its message ledgered only the compiler
> bundle's gzip size and "lab goldens stay bit-identical". This note
> supplies the audit map (sections 1-2) and the committed A/B
> (section 3, `lab/results/strascii.json`).

## 1. The layout decision

A string object is `rc_strong, rc_weak, type_tag, len, cap, bytes...` —
`STR_LEN = 12`, `STR_CAP = 16`, `STR_DATA = 20` (the emitter's
`wasm/emit/layout.ts`). The flag lives in **bit 31 of the capacity word**
(`STR_ASCII_FLAG = -0x80000000`), NOT in a new header word: a capacity of
2^31 bytes cannot be allocated (the `STR_DATA + cap` allocation request
itself would overflow the i32 size), so the bit is always free. The header
does not grow; the alloc class ladder is untouched. The cost of the
decision is the masking law: **every read of a string's capacity word must
mask the flag off** (`STR_CAP_MASK = 0x7fffffff`) before using it as a
size. The law holds at every reader today — the concat family's capacity
tests, the grow-to-class cap pick, the drop walk's `align8(20 + cap)` size
recovery (`objects.ts`/`gc.ts`), and the concat bodies' flag reads.

`false` is always sound: an unset flag only costs the walk.

## 2. The maintainer list (verified, tip tree)

Every string-constructing runtime path, and what it stores:

| Constructor | Flag law |
| --- | --- |
| string literals (the static pool) | compile-time scan of the pool bytes (`module.ts`); the white-box probe parses the data segment and asserts flag = bytes |
| `rho_alloc_string` (read_line's raw queue) | scans the copied bytes once, ORs the bit into the stored cap |
| `rho_str_concat` | both operands' flag bits ANDed; the in-place growth path rewrites the flag over the unchanged capacity bits, so `ascii += "é"` flips it |
| `rho_str_concat_n` (interpolation) | per piece: str pieces AND the bit in, char pieces carry `cp < 0x80`, digit pieces always (decimal digits and the sign are ASCII by construction) |
| `rho_str_concat_<scalar>` (the `+=` append family) | accumulator's bit AND the piece's law, same as concat |
| `rho_fmt_i32/byte/u32/i64/u64` | always set (digits are ASCII by construction) |
| `rho_fmt_char` | set exactly when the normalized code point is below 0x80 (the one-byte length IS the fact) |
| `rho_str_from_bytes` / `_lossy` | the decoder's max-byte tracking (every byte ≥ 0x80 clears it — replacements included, since U+FFFD is three such bytes) |

Everything else stays **conservatively clear** — the standing
conservative-default law: when in doubt a constructor leaves the flag
clear, which is always correct and only costs the walk. The rho-level
slice/trim/pad/case family (std/text's `substring`/`trim*`/`pad*`,
std/case's mappings) propagates automatically through `charAt`-free
composition: every piece rides `chars()` + `"${c}"` + `+=`, i.e.
`rho_fmt_char`'s and concat's laws, so an ASCII result of an ASCII parent
is flagged and a non-ASCII mapping result clears, with no site of its own.

The readers, on a flagged string:

- `rho_str_char_at` (boxed Option) and its inline flat twin: one unsigned
  bounds compare plus one byte load — the character index is the byte
  index. Same trap law: out-of-range answers None, the negative index is a
  huge unsigned and stays None, exactly what the walk yields.
- `rho_str_chars_count`: answers with the byte count.
- `rho_str_chars` (the snapshot): one byte per step, pushing identity.
- `for c in s` at tip: `rho_str_decode_at` per byte, **flag-blind** — on
  ASCII the decode step is the identity (one compare), so the loop is
  byte-per-iteration without the flag; this is today's shape (the
  no-snapshot loop redesign post-dates the flag landing) and no flag check
  was added to it.
- `len`/equality/compare/hash: byte walks, untouched, as the lever's design
  orders.

The correctness pins live in claimcheck's `string/ascii-law-*` probes
(thirteen construction shapes including the in-place flip, mutation
verified; from_bytes strict/lossy; read_line spill; the white-box pool
segment check) — GREEN in every gate run since bfecaa51.

## 3. The measurement the landing never committed

Method (`lab/strascii-ab.mjs`): two era compilers one commit apart —
base = bfecaa51^ (pre-flag), post = bfecaa51 (the landing; it also deletes
the dead, unreachable array runtime, which no kernel executes) — compile
the SAME kernels, run interleaved (alternating sides inside every round,
two untimed warm-up mains per side first: tier-up, not the flag, was the
biggest V8 wall mover), best-of-9 walls, stdout equality and live-objects
== 0 asserted before timing. wasmtime legs: best-of-5 spawns per side,
null-kernel floor subtraction. Plus the charAt twins: `charAt` did not
exist as a method before the flag's commit, so walk-vs-indexed is measured
WITHIN today's compiler instead — the identical scan over an ASCII-flagged
document (indexed loads) and a UTF-8-heavy document (the decode walk from
byte 0 that an unflagged string still takes), interleaved round by round.
Kernels spell `.get(i)`/`chars_count` — the surface both eras accept (the
camelCase rename was a clean break after bfecaa51).

Document shapes (both docs 93 lines): ASCII 4,092 bytes / 4,092 chars;
mixed 3,255 bytes / 2,604 chars (é ö 2B, ☃ 3B, 😀 4B).

Results (final record, `lab/results/strascii.json` — the record carries the
round count and each kernel's scan repetitions beside every wall; the run's
loadavg 28 falling from 50, ~10 parallel agents on the machine all
session — absolute walls are provisional, only within-record ratios are
claims; four full runs agreed on every direction):

| Leg | base | post | ratio |
| --- | --- | --- | --- |
| charsCount × 50k on ASCII, V8 | 103.1 ms (2.1 µs/call) | 0.2 ms (~4 ns/call) | **0.002** |
| charsCount × 50k on ASCII, wasmtime | 103.8 ms (2.1 µs/call) | 0.8 ms | **0.008** (net: post below spawn floor) |
| chars() snapshot × 4k on ASCII, V8 | 40.2 ms (2.5 ns/char) | 39.9 ms (2.4 ns/char) | 0.994 |
| chars() snapshot × 4k on ASCII, wasmtime | 112.2 ms | 112.5 ms | 1.002 |
| chars() snapshot on UTF-8 (control), V8 | 28.5 ms | 28.9 ms | 1.011 |
| combined workload (snapshot + snapshot for-loops), V8 / wasmtime | 105.2 / 271.6 ms | 107.1 / 271.5 ms | 1.018 / 1.000 |
| charAt scan, ASCII doc (flagged), V8 | — | 5.3 ms (**3 ns/call**) | — |
| charAt scan, UTF-8 doc (walk), V8 | — | 40.1 ms (**961 ns/call**) | 7.5× whole wall |
| charAt scan, ASCII / UTF-8, wasmtime | — | 11 ns vs 1116 ns per call | 2.7× whole wall |
| compile time (both-era corpus, 5 units) | — | — | 0.81-1.05 across runs (parity) |

Module byte cost of the flag: +150 to +232 bytes per module across the
four kernels (the flag maintenance branches and the fast-path bodies).

Reading the table honestly:

- **The lever's value is killing PER-CALL re-walks.** `charsCount` on a
  flagged string is one load instead of a 4,092-byte decode walk — three
  orders of magnitude per call, stable across engines and runs. `charAt`
  on a UTF-8 document decodes forward from byte 0 per call (~1 µs/call
  average over a full scan — quadratic in the document); on a flagged
  document it is a 3 ns indexed load (V8) / 11 ns (wasmtime). The whole
  wall ratios (7.5× V8, 2.7× wasmtime) understate the per-call law because
  the twins' documents differ in char count; the per-call columns are the
  claim.
- **The one-shot walks were already linear** and at steady state their
  decode machinery costs nothing measurable: the chars() snapshot build on
  an ASCII document is parity on V8 (0.994) and wasmtime (1.002) — the
  per-character array push dominates both sides. (An earlier untimed
  warm-up run read this leg as 0.385 — that was base-side tier-up, not the
  flag; the warm-ups exist to pin that down.)
- **No regression anywhere**: the unflagged control and the combined
  workload sit at 0.99-1.02 across engines, and compile time is parity.
- The snapshot/for-loop world at the pair's era differs from tip's (the
  loop materialized a chars() snapshot at entry then; today it walks
  decode_at per byte, flag-blind) — the pair measures the flag against its
  own era's shapes, the twins measure today's. Both are recorded.

## 4. Artifacts

- `lab/strascii-ab.mjs` — the harness (era dists materialized per its
  header: `git worktree add --detach /tmp/strascii-base bfecaa51^`,
  `/tmp/strascii-post bfecaa51`, node_modules symlinked,
  `pnpm --filter @play-rho/compiler build` in each).
- `lab/strascii-kernel.rho` — the combined workload (pair leg).
- `lab/strascii-chars-ascii.rho`, `lab/strascii-charscount.rho`,
  `lab/strascii-chars-mixed.rho` — the isolated pair legs + control.
- `lab/strascii-charat-ascii.rho`, `lab/strascii-charat-mixed.rho` — the
  tip-only charAt twins (walk vs indexed on one compiler).
- `lab/results/strascii.json` — the record (walls, ratios, stdout
  equality, sizes, engine versions, load samples).
