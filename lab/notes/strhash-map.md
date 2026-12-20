# Map[string] probing and the slot hash — design note

Todo 20's Layout row landed two runtime changes in `emit.ts`'s hash-table
section: the slot hash and the probe. This note records the shapes and the
laws the tests pin, plus what the measurement said.

## The hash

`rho_hash(data, len)` mixes eight bytes a step: `h` starts at
`seed ^ (len * P3)` (the length joins the state up front), one xxhash64
round per 8-byte little-endian load (`h = rotl(h + chunk * P1, 31) * P2`),
then the tail in two overlapping in-bounds u32 rounds — one at the cursor
when four bytes remain, one at `data + len - 4` — and a byte round per byte
only for lengths below four. The avalanche is xxhash64's
`h ^= h >>> 33; h *= P2; h ^= h >>> 29; h *= P3; h ^= h >>> 32`, folded to
i32 by xoring the halves. Integer wasm ops are exactly defined, so every
engine answers the same value; the slot ORDER that depends on it stays
deterministic within a toolchain version and unspecified across ones (the
documented law). The result is forced to >= 2 as before, so 0 and 1 stay
the empty/tombstone sentinels.

The tail's overlap is deliberate: for len 4..7 the two u32 rounds (one
possibly reading the same word twice) replace four dependent byte rounds,
and every load lies inside the buffer — no over-read, so no page-boundary
trap.

## The probe

Each slot carries a control BYTE in a compact array beside the slots:
`0x00` empty (the allocation is zero-filled, so fresh tables are free),
`0x01` tombstone, occupied = `0x80 | hash >>> 25` — the hash's top seven
bits, never 0x00 or 0x01, so a byte test alone classifies the slot. The
probe keeps the old per-slot walk's two fast paths and its shape:

- the start slot's cached-hash word matching h is a candidate hit (the key
  check decides); a hit at the run head answers without walking;
- the start slot's empty byte answers a miss (nothing on the probe sequence
  sits past it) and is an insert's write slot (no tombstone can precede the
  sequence's first slot);
- otherwise the walk reads `ctrls[idx]`: 0 stops (the walk's won slot),
  occupied loads the slot's cached-hash word and, on a match, the key
  equality; a 0x01 byte records the first tombstone on the insert paths.

idx is the resolved slot's index on every exit path (found and stop alike)
— the remove paths tombstone the byte at `ctrls + idx`, so a match found
anywhere must leave idx addressing it. Disposal pushes both the slot array
and the control array back at their exact allocation lengths
(`max(cap, 16)`), so the blocks return to the classes they came from.

## What the group-scan experiment said

This lane first built the full Swiss shape — 16-slot groups, four-lane
SWAR matching, a first-lap window law so a wrapped lane could not win the
stop, a tombstone bound against that stop. It measured 1.2-1.3x SLOWER on
the strmap kernel: the benchmark's loads (fill at 0.375-0.75, gets at 0.46)
keep probe runs at one to three slots, where the per-group constant
(loads, three SWAR masks, the window and tomb bounds) far exceeded the
per-slot walk's cost, and long keys — where the eight-byte rounds were
expected to win — only reached parity because the old word-lane FNV was
already word-at-a-time. The machinery also quadrupled the probe's code
size. The lane kept the hash, the control bytes and the fast paths, and
replaced the group scan with the byte walk the record now shows.

Two traps worth remembering from the experiment, both found by the
simulated-law differential test (a 6000-op randomized oracle run, plus the
remove/reinsert scenarios):

- the textbook SWAR zero-byte mask `(x - 0x01010101) & ~x & 0x80808080` is
  only an any-zero test: its subtraction borrows across lanes, so a 0x01
  byte above a zero byte falsely flags — here a tombstone read as the
  scan's empty stop and keys vanished. The borrow-free form
  `((x & 0x7f7f7f7f) + 0x7f7f7f7f) | (x & 0x80808080)` is the exact
  per-lane nonzero answer;
- a match found mid-scan must land idx on the matched slot, not the scan
  cursor — the byte tombstone writes at `ctrls + idx`.

## The record

`results/strhash.json` holds the A/B (base compiler = master f27ab864,
built outside the repo). The session's machine carried parallel lanes
(load_1m 22-30; the quiet bar is 1.5), so walls inflate and the ratio is
the verdict: 0.73-0.97 across four recorded windows, 0.97 committed (the
window whose base side sat at its stable floor). Fill phases ran 0.96,
long keys 0.91, warm gets 1.00. The unit's checksum
(5399970000 = sum of hit values in key order + the miss count) is
order-independent, so the hash change cannot move it.
