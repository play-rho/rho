# Phase S — the standard library (0.1.x; after the 0.1.0 freeze; basics first)

> Phase file of the rho roadmap — the binding index is
> [TODO.md](../../TODO.md); row ids keep their meaning.

Addition law (spec §10): std grows additively — no grammar,
type-system, or prelude change, and no addition may capture a call
that already resolves; the conformance suites are the guard. std
designs within 0.1.0 traits: trait type parameters are future work
(syntax §4.2), so collections expose per-collection traversal
methods rather than an `Iterator` trait — Iterator-class
abstraction is 0.2 language work on the self-hosted side.

- [x] **S1.1** `std.io`: read_line, file read/write wrappers over the
      raw syscall tails (fd_read/path_open grow with it); kernel
      grows **only** when a mechanism grows (audit test). Landed
      2026-09-30: prelude anchors (io_read/io_write/io_open/
      io_close, str_ptr/slice_ptr/str_from_bytes) desugar at the
      call site — never emitted as fns; the kernel tails
      k.io_read/k.io_write/k.io_open/k.io_close over the preview1
      imports; `use std…` resolves against the repo's std/ base
      (a user module named std still refuses); the kernel-exact-set
      audit test pins the installed surface. The wasmtime-40
      preview1 linkage was pinned empirically: path_open carries
      NINE lanes (fd, dirflags, path, len, oflags, rights_base:i64,
      rights_inh:i64, fdflags:i32, fd_out:i32) — an 8-lane import
      is refused at instantiation; rights must be a legal bit set
      (0x26 read / 0x66 write) and fdflags plain 0. The in-process
      host maps any dirfd to the host cwd (raw paths); strict
      preview1 hosts resolve against the preopen — the cross-leg
      (tools/io_crossrt.sh, gate 6b) runs the same program under
      `rho run` and `wasmtime run --dir .` with piped stdin and
      demands byte-identical stdout + exit + file content (the
      only read_line coverage — the suite runner never redirects
      stdin). Tests: std/io (write/read round-trip, missing file),
      mod/std_reserved re-lawed (std resolves; local std still
      refused); canary re-stamped in the same commit (the prelude
      anchors are a deliberate emission change). selftest 1514,
      suites 97/97.
- [x] **S1.2** `std.collections`: Vec[T], Map[K: Eq+Hash] — real
      packages; deterministic, documented iteration order. No
      dedicated builder type: incremental assembly is `Vec[u8]`
      (growing accumulator) plus one O(n) `[]u8 → string`
      conversion; the loop idiom is owned by the amortized `+`
      (B7.3). Vec growth **tapers at large sizes** (same
      reclaimed-arena economics as the kernel growth tails).
      Landed 2026-09-30 (part 1): Vec[T] full surface (push with
      4→…→8192 doubling then +50% taper, len/get/set/each/items,
      impl[T: Eq] Eq, impl[T: Show] Show via format — the {} walk
      IS the Show operator); Map[V, K: Eq, Hash] (VALUE-FIRST
      parameter order: the 0.1.0 bounds grammar places unbounded
      parameters before bounded ones, so `Map[i32, string]` is
      V=i32, K=string — the 0.1.0-era order this row landed with;
      C1's key-first reorder superseded it 2026-11-11, see the
      W.0.4 register) — open-addressed linear probing, power-of-two
      capacity, load ≤ 1/2, tombstoned removal, slot-order iteration
      (a documented deterministic function of the operation
      sequence); put/get/has/remove/len/each(f: fn(K, V)).
      Map == and Map Show are listed as 0.2 follow-ups in the
      package header: an impl may carry only one bounded parameter
      under the frozen grammar, which cannot express
      [V: Eq, K: Eq, Hash] at once. Writing std forced NINE
      spec-conformance bug fixes in boot (see the status log);
      corpus/091's golden moved words=9 → words=8 (the 9 was the
      len-lane bug's artifact). selftest 1514, suites 98/98.
- [x] **S1.3** `std.utf8`: code-point iteration and friends (a
      package, never the kernel). Landed 2026-09-30: step (decode
      one scalar at a byte offset into a ?Step { cp, width },
      refusing malformed sequences byte-exactly — surrogates,
      overlongs, >U+10FFFF, lone continuations, truncated tails),
      cp_count, cp_to_str (1..4-byte encode; U+FFFD for
      non-scalars), chars (a Vec[i32] walk substituting U+FFFD per
      malformed byte), valid. Two more conformance fixes rode in:
      monomorphized clones now resolve TYPES through the generic's
      home module as well (the emitter mirrors the checker's
      alt_home — a Vec[i32] clone's self.buf field died as "not a
      struct type" at a site that never imported Vec), and the
      match scrutinee release no longer fires for enum values:
      enums ride borrows in 0.1.0 (payload ownership is the parked
      walker-engine work), and releasing a borrowed struct payload
      corrupted the next allocation — chained .get() over an
      Option[Step] trapped exactly there. selftest 1514, suites
      99/99.
- [x] **S1.4** `std.json`: encoder + decoder over std.collections.
      Part 1 landed 2026-09-30: the recursive `Json` enum (Null,
      Bool, Num, Str, Arr([]Json), Obj(Map[Json, string]) —
      value-first parameter order, the 0.1.0-era spelling this
      row landed with; C1's key-first reorder superseded it
      2026-11-11 — the enum rides Map[string, Json] today), a
      deterministic encoder
      (object members in the map's slot order; strings escape
      " \\ \n \t \r and control bytes as \uXXXX), and a
      recursive-descent parser (literals, strings with \/ \b \f
      escapes and \uXXXX incl. surrogate pairs, numbers with
      sign/fraction/exponent, flat arrays; trailing garbage
      refuses). Part 2 landed 2026-09-30 (fix 14): the two filed
      defects (an Arr-typed value scrambled through a Map value
      slot, jo2; the parse+encode pair trapping under one printf
      argument, jq4) shared one root — the emitter released enum
      payload slots at sites where no +1 was ever taken (param
      exits, scope exits, discards, element-store release-old,
      container/struct walkers, make-fill's mirror retain), while
      0.1.0's law (S1.3, fix 11) makes enum rows borrows. All
      unowned retains/releases are gone: enum rows now never
      participate in the counting law — the ctor-absorbed payload
      +1s leak by design until the 0.2 walker engine owns them;
      enum-element slices register no family walker and free
      directly. Two more conformance fixes rode in (12, 13 — see
      the status log); tests/lang/enum_elements' golden moved
      false→true (the old expected value enshrined the
      reversed-lane reader bug). selftest 1516, suites 100/100.
- [x] **S1.5** `std.wasm`: the wasm binary format package, landed
      2026-09-30: LEB128 (uleb/sleb with exact 64-bit edge handling
      — the tenth byte's sign fill), module encode/decode byte-
      faithful to boot's serializer (all sections boot emits plus
      the name custom section; code bodies stay opaque length-
      delimited streams, re-emitted verbatim), exact float bit
      patterns (f64_bits/f32_bits by normalization arithmetic —
      no intrinsic), and the boot fixture: decode(re-encode) ==
      the boot bytes, byte-compared over a committed -g module.
      Writing it forced three more conformance fixes (15-17 — see
      the status log). selftest 1530, suites 103/103.
