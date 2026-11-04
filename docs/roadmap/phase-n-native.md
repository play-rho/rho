# Phase N — native backends (0.3.0; after Phase E; self-hosted side only; the language never changes)

> Phase file of the rho roadmap — the binding index is
> [TODO.md](../../TODO.md); row ids keep their meaning.

Scheduled as the 0.3.0 release on 2026-10-07 (plan §2.4, D35); until
then this phase carried only the "0.2.x+" label and no date, which is
why the pre-split roadmap carried it ABOVE Phase W — the position is
historical (the 2026-10-01 re-order directive is logged in
[`docs/status-log/2026-09-30--10-03.md`](../status-log/2026-09-30--10-03.md)),
the version is 0.3.0. Two surface
moves ride the wave (plan §2.2 step 4, §2.4): the index **tightening**
to `usize`-exactly — the single breaking window of the 0.2.x line —
and `intrinsics.native` (D6).

- [x] **N1.0** Backend internals land per the H1.1 interface: shared
      regalloc/ABI/asm infra, the arm64 + amd64 integer/float
      ISels, the driver legs, the differential native leg, the row
      surface (R1), io syscalls + cross-module calls (R3), the
      walker width law (R4), the row slot counting (R5), the
      aggregate fmt walk (R6), and the close-out review. DONE
      2026-10-13 (session 46), with post-close fixes through
      2026-10-21 — the FULL landed-slice record (sessions 46-74,
      every defect id and pin) lives VERBATIM in
      [`docs/status-log/2026-10-13--10-21-n1.0-record.md`](../status-log/2026-10-13--10-21-n1.0-record.md).

- [ ] **N1.x** arm64-mac (Mach-O + ad-hoc codesign), amd64-linux +
      arm64-linux (static ELF, raw syscalls), own assemblers —
      std-library components (`std.native…`), consumed through rho-pkg
      (registered as **N1.0 slice 9**, whose 9c carries this row's
      wording; the cross-module Call it needs is not registered yet).
      Ring: self build → native hello → ring child rebuilds corpus,
      as a time-capped CI step. `std.regex`/`std.net`/`std.term` wait
      for this wave and are then the 0.4.0 register's last row.
      THE LANDED RECORD — one pointer per slice; the full text,
      verbatim, lives in the N1.1 slices archive
      ([2026-10-13--10-15-n1.1-slices.md](../status-log/2026-10-13--10-15-n1.1-slices.md)):
      [LANDED 2026-10-31 session 104 — THE LC_LOAD_DYLINKER
      ALIGNMENT LAW (registered the same session, found
      symbolizing a `sample` profile against the native child):
      the macho writer emitted LC_LOAD_DYLINKER with cmdsize 28,
      NOT a multiple of 8 — dyld and codesign tolerated it (every
      child ran and validated), but `nm` refused the binary whole
      ("load command 5 cmdsize not a multiple of 8"), and the
      toolchain that reads rather than loads is exactly N1.d2's
      debugger seat (lldb reads load commands before symbols).
      THE FIX: the string area pads to 20 (13 chars + NUL + 6),
      cmdsize 32 — the ABI's own 8-byte grid; every native
      artifact moves 4 header bytes (text_off's page fixpoint
      unmoved). battery_macho re-pins the walk (sizes table,
      sizeofcmds 556→560, LC_MAIN 516→520) and GROWS the
      alignment-law row (every command positive, 8-aligned, the
      walk landing exactly at 32 + sizeofcmds — the general law,
      not the one command's value). PROOF: the re-minted child
      symbolizes through `nm` clean (codesign valid), battery
      set whole green. Pre-existing in every standing child,
      never lawful, invisible until a tool read the bytes.]
      [CUT N1.1a LANDED 2026-10-14 session 47: THE MACH-O64 WRITER — full record in the slices archive
      [CUT N1.1a LANDED 2026-10-14 session 47: THE MACH-O64 WRITER — full record in the slices archive
      [CUT N1.1b LANDED 2026-10-14 session 47 (cut 1): THE DARWIN TAILS — full record in the slices archive
      [CUT N1.1c LANDED 2026-10-14 session 47: THE PRINTER LANE — full record in the slices archive
      [CUT N1.1d REGISTERED 2026-10-14 session 47 (docs-only): THE MAC ALLOCATOR TAIL — full record in the slices archive
      [CUT N1.1d LANDED 2026-10-14 session 48: THE COUNTED-BLOCK KERNEL — full record in the slices archive
      [CUT N1.1e LANDED 2026-10-14 session 48 (third slice): THE CONCAT FAMILY + THE POOL-IN-WINDOW LAW — full record in the slices archive
      [CUT N1.1f-1 LANDED 2026-10-14 session 49: K.STREQUAL — full record in the slices archive
      [CUT N1.1f-2 LANDED 2026-10-14 session 49: THE PAD/DIRECTIVE FAMILY — full record in the slices archive
      [CUT N1.1f-3 LANDED 2026-10-14 session 49: THE FORMAT VERB — full record in the slices archive
      [CUT N1.1f-4 LANDED 2026-10-14 session 49: THE FLOAT FAMILY — full record in the slices archive
      [CUT N1.1f-5 LANDED 2026-10-14 session 49: THE IO FAMILY (the row closes) — full record in the slices archive
      [CUT N1.1f-6 LANDED 2026-10-14 session 50: THE FNV HASH FAMILY + FIVE LATENT MISCOMPILES — full record in the slices archive
      [SEAM LANDED 2026-10-15 session 51: the fnv.rho pure-move split — full record in the slices archive
      [THE REF-WIDTH LAW LANDED 2026-10-15 session 51 — full record in the slices archive
      [THE CALLEE-SAVED EXCLUSION LAW LANDED 2026-10-15 session 51 — full record in the slices archive
      [CUT N1.1g-1 LANDED 2026-10-15 session 52: THE EQ ENGINE'S AMD64 SEAT — full record in the slices archive
      [THE UNALIGNED-WIDE LAW + THE F32 MEMORY SEAT + THE STAMP SEAT LAW LANDED 2026-10-15 session 52 — full record in the slices archive
      [CUT N1.1g-2 LANDED 2026-10-15 session 52: THE EQ ENGINE'S ARM64 SEAT — full record in the slices archive
      [THE AMD64 BOUNDARY AUDIT LANDED 2026-10-15 session 53 (the strict bound + the inclusive count + the rebase store; native64 the boundary suite) — full record in the slices archive
      [CUT N1.1h REGISTERED 2026-10-15 session 53 (docs-only): THE … — full record in the slices archive 2 ([2026-10-15--10-16-n1.1-slices-2.md](../status-log/2026-10-15--10-16-n1.1-slices-2.md))
      [CUT N1.1h-1 LANDED 2026-10-15 session 53: THE HASH … — full record in the slices archive 2 ([2026-10-15--10-16-n1.1-slices-2.md](../status-log/2026-10-15--10-16-n1.1-slices-2.md))
      [CUT N1.1h-2 LANDED 2026-10-16 session 54: THE HASH … — full record in the slices archive 2 ([2026-10-15--10-16-n1.1-slices-2.md](../status-log/2026-10-15--10-16-n1.1-slices-2.md))
      [CUT N1.1i-1 LANDED 2026-10-16 session 54: THE STATIC … — full record in the slices archive 2 ([2026-10-15--10-16-n1.1-slices-2.md](../status-log/2026-10-15--10-16-n1.1-slices-2.md))
      [N1.1f TAIL CLOSED + N1.1j LANDED 2026-10-16 session 54: … — full record in the slices archive 2 ([2026-10-15--10-16-n1.1-slices-2.md](../status-log/2026-10-15--10-16-n1.1-slices-2.md))
      [N1.1i CUT 2 ATTEMPTED + REVERTED 2026-10-16 session 54 … — full record in the slices archive 2 ([2026-10-15--10-16-n1.1-slices-2.md](../status-log/2026-10-15--10-16-n1.1-slices-2.md))
      [N1.1i COVERAGE EXTENSION LANDED 2026-10-16 session 54: … — full record in the slices archive 2 ([2026-10-15--10-16-n1.1-slices-2.md](../status-log/2026-10-15--10-16-n1.1-slices-2.md))
      [N1.1j COVERAGE EXTENSION LANDED 2026-10-16 session 55: … — full record in the slices archive 2 ([2026-10-15--10-16-n1.1-slices-2.md](../status-log/2026-10-15--10-16-n1.1-slices-2.md))
      [THE WEAK FAMILY LANDED 2026-10-16 session 55 (third … — full record in the slices archive 2 ([2026-10-15--10-16-n1.1-slices-2.md](../status-log/2026-10-15--10-16-n1.1-slices-2.md))
      [THE RING'S CHECK BLOCKERS CLOSED 2026-10-16 session 56: … — full record in the slices archive 2 ([2026-10-15--10-16-n1.1-slices-2.md](../status-log/2026-10-15--10-16-n1.1-slices-2.md))
      [THE FROZEN-LITERAL WIDTH BRIDGE LANDED 2026-10-16 session 56 … — full record in the slices archive 2 ([2026-10-15--10-16-n1.1-slices-2.md](../status-log/2026-10-15--10-16-n1.1-slices-2.md))
      [N1.1i CUT 2 LANDED 2026-10-16 session 55: THE PAIR CELL'S … — full record in the slices archive 2 ([2026-10-15--10-16-n1.1-slices-2.md](../status-log/2026-10-15--10-16-n1.1-slices-2.md))
      [SESSION 57 (2026-10-16), THE UNSIGNED HEAP LAW + THE RING'S … — full record in the slices archive 2 ([2026-10-15--10-16-n1.1-slices-2.md](../status-log/2026-10-15--10-16-n1.1-slices-2.md))
      [THE MANAGED SLICE-ELEMENT WALKERS LANDED 2026-10-17
      session 59 — full record in the live log: the walker ids
      continue the struct band (the wasm 7b law), the WalkStamp
      rewrite (data-24 onto the block-base WalkStampId), the
      synthesized per-kind cell loop, the empty-stamp guard;
      native74 execs byte-identical on all four seats. THE
      CHILD'S NEXT BLOCKERS, both probed to root and REGISTERED:
      (1) THE PAIR-CELL ELEMENT SURFACE — the lowering's two
      single-typed Buf2 Retain dsts (the retain-row defect) and
      the Str-only parking paths gate the []string/[][]T element
      class behind the named row-surface refusal, and behind
      THEM sits an ARM64-ONLY park/reload defect (two full
      pair-element reads in one fn silently feed garbage to the
      first read's pair; amd64 and the wasm lane byte-correct on
      the same IR — repro + byte trace in the log; the fix's own
      cut precedes the surface); (2) THE FLOAT→U32 CAST — the
      compiler's own source casts a float to u32 and the whole
      float→int truncation family has no native seat (the N1.0
      close-out's named refusal; cvttsd2si/cvttss2si amd64 +
      FCVTZS arm64, pinned against the system assembler — the
      pin-first law).]
      [THE PAIR-CELL ELEMENT SURFACE LANDED 2026-10-17 session 60
      — blocker (1) above retired; full record in the live log:
      the ARM64 park defect was the stamp's DEAD DST (dst 0
      dragged vreg 0's interval start through the interval walk's
      generic arm — a fresh dead vreg owns the slot), the fill's
      per-cell retain seats on a fresh 2-lane row (the third
      retain-row site), and THE RETAINED-POINTER LAW (the mac
      chained-read fault-loop's root: a cell lane holds the
      window OFFSET and only the rt's dual test rebuilds it — the
      pair read now parks the k.sretain RESULT in lane 0, the
      field read's own shape). []string and [][]i32 — literals,
      reads, fills, clones, stores, packs — exec byte-identical
      on all six roads (native75); the row-surface refusals are
      gone. THE CHILD'S REMAINING NAMED BLOCKER: the float-to-u32
      cast family, unchanged.]
      [THE FLOAT<->INT CAST FAMILY LANDED 2026-10-17 session 60's
      second cut — the child's LAST named blocker retired; full
      record in the live log: float->int is the SIGNED saturating
      truncation regardless of the target's sign (boot's own
      law), arm64 rides FCVTZS alone (ARM's saturation IS
      trunc_sat, empirically pinned), amd64 rides cvtt + the
      ucomis fixup (NaN->0, +overflow->MAX); int->float keys on
      the source's sign (SCVTF/UCVTF; amd64's u64 carries the
      halving fixup); THE SIGN-EXTENSION LAW — an i32 lane rides
      its 64-bit home sign-extended (movsxd/SXTW after the 32-bit
      cvtt). RIDE-ALONG: a latent mac-lane defect — pure
      float-print programs never seeded the formatter's k.append
      rt chain (dangling label; the wants_nflt seeding now rides
      it, deduped). native76 execs byte-identical on all six
      roads; battery_native 117/117 with the byte-pin rows. THE
      CHILD'S NEXT BLOCKERS ARE NOW UNREGISTERED TERRITORY — the
      native_ring leg 2 (the interpreted native child, cap 3h)
      re-flights on this stack.]
      [THE FLOAT-EQ HYBRID LAW + THE R-BIT CLASS LANDED 2026-10-18
      session 62's second slice — full record in the live log:
      amd64's arithmetic eq law was INFINITY-UNSAFE (inf−inf is
      NaN, so bits(a−b)<<1==0 read inf==inf FALSE); the hybrid
      keeps term 1 whole and adds TERM 2, the infinity pair
      (same raw bits AND sign-dropped magnitude == INF_PATTERN —
      0x7FF0000000000000 / f32 0x7F800000, never the all-ones
      mask). The finish's own find: BOTH movq mnemonics built
      REX without the R bit — every xmm8-15 operand encoded as
      its low twin; the eq literal bridge parked into xmm7 (not
      xmm15), the subsd read the stale seat, and native3 execed
      rc 7 (caught by the smoke's rhoflt leg, NOT by the battery
      — the 7a pins never touched y-as-literal; the coverage
      law: the pin matrix must cover reg/literal/spill on each
      side). conv_mov_amd64's two f64 slot bridges also called
      the wrong-direction helper (latent since R1). native78
      (the float-slot eq E2E, +0.0==-0.0 / NaN / ±inf / the
      denormal / the enum payload / the literal seats) green on
      all six roads; the "arm64 eq twin's residual refusals"
      phrase below was STALE — session 62's probe found the
      seats already agree, nothing refuses for this class.]
      [THE TAGOF LEAK CLOSED 2026-10-18 session 63 — full
      record in the live log: the ring's 10-17 leg-2 flight died
      at 'tag_of is the boot lane's op' — the shared lower's
      enum-as-i32 seat still emitted IrOp.TagOf (the refusal's
      own comment names the row law) and fmt's `kind as i32`
      walk is the mass consumer. The one emit now rides the
      match lowering's law (SlotGet(0,row,0)); wasm bytes
      identical (the native79 module + the seed canary prove
      it); corpus 100 + native79 (all five seats) + the battery
      build rows close the coverage gap. The ring re-flights on
      this stack.]
      [THE SUB-32 TRUNCATION FAMILY LANDED 2026-10-19 session 69
      — the ring's 10-19 leg-2 blocker retired; full record in
      the live log: `x as u8/i8/u16/i16` seats as ONE
      instruction per isel (movzx/movsx r32, r/m8|16 amd64;
      uxtb/uxth/sxtb/sxth arm64 — the wasm lane's emit_wrap law
      natively, every encoding pinned against the system
      assembler), the SIGN-EXTENSION LAW rides the family (a
      signed target widens through movsxd/SXTW; the i8/i16->i32
      widening pair keeps the sign-extended home — the old
      fall-through zero-extended signed widens, `(-1 as i8) as
      i32` read 255), and THE BYTE-FORM REX LAW is the review's
      own find (without a REX the byte file's rm 4..7 reads
      ah/ch/dh/bh — sil/dil are allocatable and demanded a bare
      0x40; pinned row-by-row against clang's own bytes). The
      float source under a sub-32 int target keeps its named
      refusal; native80 E2Es byte-identical on all five seats
      (boot-wasm, self-wasm, mac, docker amd64/arm64); the smoke
      owns the row (probe list + the mac lane).]
      [THE SLOT-REUSE COLORING LANDED 2026-10-20 session 71 —
      the ring's 10-19 leg-2 ROOT blocker retired (the frame
      ceiling itself, not another missing seat); full record in
      the live log: every slot-granting walk (the slot-only
      rows, the spilled assigns, the call parks, the row-seat
      lanes) funnels into ONE need-set and seats by LINEAR
      INTERVAL — owner's end < next start frees, first-fit
      lowest (linear_scan's own expiry law; the min_end lower
      bound keeps the all-live fn off the O(slots) scan) — so
      the frame is the MAX SIMULTANEOUS parked set, not the
      total distinct vregs ever parked (the child build wanted
      79,008 bytes / 9,876 seats under the old total-count law,
      ~99% dead at any point). THE EDGE-HANDOFF LAW rides it: a
      slot-homed block param's seat is written by EVERY incoming
      edge's pm, so the param's effective interval spans all its
      block's edge positions both directions (the backedge's
      write is linearly AFTER the param's own last use). The
      honest ceilings still fire and now name the fn + the
      wanted size; the row-surface refusals name the base vreg,
      its type (compound variants self-named now), and its
      defining op. RIDE-ALONG: THE CALL-PARK ARGS HOIST — the
      args loop out of the per-candidate vreg sweep (args park
      unconditionally; their lanes take the need-set directly,
      once per call); the rescan was the isel's own quad on the
      format chains (native81's 600-row build died on the
      interpreter budget inside it; ~361s after, byte-identical
      battery pins both sides of the hoist). native81 — 600
      sequential format rows, each parked at its compare and
      reused by the next, value-checked — execs 42 on the mac
      host AND docker amd64; the smoke carries it on DEDICATED
      legs (cap 500; the build outruns the shared probe loop's
      120s). NAMED DEBT (the N1.x ledger): the live-across park
      sweep is still O(calls × vregs) — the linear fix is an
      active-set sweep (interval bucketing + amortized
      compaction), its own cut; measured shape in the live log.]
      [THE SCALAR-TOP MATCH LAW LANDED 2026-10-20 session 71's
      second cut — the ring's 10-20 leg-2 blocker retired at the
      LOWER; full record in the live log: the pattern-lit read
      emitted SlotGet(0, scrutinee, 0) unconditionally — the lane
      read for an enum row, but a top-level literal pattern's
      scrutinee is a SCALAR by the checker's law, and the child
      build's own `match g.m.elems.len() > 0` (a Cmp-defined
      bool) was the first native consumer; the wasm lane's
      local.get had satisfied the read silently all along (the
      divergence was hidden by the lenient lane). low_pat_lit's
      direct arm compares the scrutinee's own register for the
      top-level scalar contexts (low_pattern's PatLit arm,
      low_pat_or's scalar alternatives); row contexts keep the
      slot read; the IR carries no slot op over a non-row
      anywhere the surface can build one, and the honest gates
      stay whole (a hand-built scalar slot_get still refuses —
      H1a's pin). native82 — the full scalar family (bool both
      arms, int hit + wildcard, or-alternatives, float FEq,
      u32) — execs 42 value-checked on docker amd64 AND the mac
      host; battery seam 71 (124/124); corpus 372/372 unchanged
      on the wasm road.]
      [THE RING's 10-21 second flight (ring76, 05:59->08:09):
      leg 1 green; leg 2 flew ON the markers stack itself and
      died WITH its session ~50 min short of the cap (no FAIL,
      no cap message — the orphan kill, the lock healed by the
      stale-owner law). The markers placed the child for the
      first time: the whole lowering walk (56 modules, 1597
      fns) AND the rewrites (2017 fns) completed in ~2h10m,
      the last marker is 'isel mac-arm64 (2154 fns)' — the
      final heavy phase ENTERED, unfinished at the kill. So
      ring75's cap death is half-answered: no phase wedges,
      and lowering+rewrites fit; the open question is only
      the tail — whether isel (+ emit/write) fit what remains
      of the 3h. The re-flight answers it.]
      NEXT (the live view): the 0.3.0 release cut — the close-out
      arc and its review are LANDED (the records below); the
      release flight's saga: ring82 died without a verdict
      (session teardown, stale lock), ring82b (16:52 → 22:55,
      RHO_RING2_CAP=6h) died AT CAP in leg 2's emit/write tail
      (lowering ~2h + isel + a tail that outran every prior
      measure; no wedge — patience was the only thing short).
      Session 86 landed the fully-proven prep ladder FIRST (the
      interpreter's two perf cuts, -26.2% measured — every
      interpreted lane including the child build rides them; the
      native lib.rho split complete, 19,588 → 942, pure moves
      with the collision-law find on the way) and re-flies as
      ring82c on that stack with RHO_RING2_CAP=32400; when it
      parks the native child, tools/release.sh 0.3.0 cuts the
      artifacts (the ring's CI form over the parked child is a
      release leg) and the tag lands. The interpreted child's
      runtime on the fast stack (~4.5-5h at the old pace, the
      DT cut should pull it under 4h) and the smoke's fuel
      accommodation (2^38 since session 83) are the row's
      standing measurements; session 85's wasmtime-lane
      experiment (the FULL native self-build in ~11 minutes
      under wasmtime vs 4.5h+ interpreted) is the standing
      policy question for the dev lane.
      [THE CLOSE-OUT REGISTERED 2026-10-21 session 77
      (docs-only; ring77 in the air while the review's probe
      work was read-only): the std.native arc expands into
      three cuts + the review, each its own commit.
      **9c-1 — THE SELF VENDOR BASE**: the self modsys's
      resolve_use carries bases [m.dir, root.dir] ONLY — boot's
      mods.c has had vendor/ as a first-segment base after the
      root since Phase P, so a rho-pkg package (a vendored
      second module) consumed by a NATIVE build does not
      RESOLVE on the self lane today; the port walks the
      ancestors of the root's dir, each d/vendor as a base
      AFTER the two (the nearest ancestor whose vendor resolves
      the use), plus boot's vendor/std collision arm of the
      reserved-name refusal. Acceptance: a temp fixture tree
      (rho.toml + vendor/<dep>/lib.rho) whose program consumes
      the dep, built on BOTH roads — boot wasm (green today)
      and rho-self native (the new seat) — same program, both
      lanes resolve; the smoke grows the leg; refusal pins:
      the vendored-std collision, the unresolved-missing-dep
      (vendor never masks a bad use).
      **9c-2 — intrinsics.native (D6, plan §2.4's second
      surface move)**: spec §19's table grows its third target
      split, naming NATIVE facts the wasm twin's way —
      native.isa() -> i32 (0=amd64, 1=arm64),
      native.os() -> i32 (0=linux, 1=darwin),
      native.page_size() -> i32 (4096 linux both ISAs, 16384
      darwin-arm64): compile-time constants of the TARGET (a
      cross compiler knows them; each native backend folds
      them, they are never runtime calls); the wasm road
      REFUSES all three by name (the split's own law, the
      memory_grow twin's mirror). Both compilers' checkers
      grow the ids; the wasm refusal pins on the unsafe
      window's test; the native folds pin in the battery's
      byte rows + a native88 E2E asserting the values per
      seat. **9c-3 — std.native + THE PKG E2E**: a
      std/native/lib.rho facade wrapping the intrinsics (the
      unsafe window is lexical; std code may open it) —
      pub fn isa()/os()/page_size() — consumed by a fixture
      package built natively through the vendor discipline
      (riding 9c-1) on the mac + docker seats; the std reach
      map (which std components run on each native seat
      today, each refusal named) lands with it. THE REVIEW
      then closes the row the N1.0 way: the named-refusal
      inventory re-verified, gates whole, the ring's cap
      question answered, the map + the record in this file
      and the live log.]
      [9c-2 LANDED 2026-10-21 (session 78) — intrinsics.native
      whole: the self checker's road flag (Ck.road, the native
      driver marks its seat before check_all), ids 56..58
      appended (boot's enum reserves the block), the mutual
      refusal BY NAME at check on each wrong road, the per-seat
      fold at lowering (isa/os/page_size; never runtime calls).
      Pins: native88 E2E on all three seats (value-checked per
      seat — the smoke's docker arch legs + the mac lane),
      native89 + the battery's mirror rows (wasm.* refuses on
      both native arches; its wasm lane builds + runs), the diag
      pair under both runners (the wasm side's refusal + the
      closed-set name law), the smoke's arity probe. The canary
      stayed byte-identical. 9c-1 (the self vendor base) is
      next, then 9c-3 (std.native + the pkg E2E).]
      [9c-1 LANDED 2026-10-21 (session 78) — THE SELF VENDOR BASE
      whole: the self modsys's resolve_use grows the ancestor
      vendor walk (each ancestor's vendor/ a first-segment base
      AFTER [m.dir, root.dir] — the nearest ancestor whose vendor
      RESOLVES the use wins; no is_dir primitive on these roads,
      so the resolution itself is the existence test) plus
      boot's vendored-std collision arm (a vendor/std anywhere
      above the root names the reserved law's refusal). Seats:
      the suite's wasm fixture (tests/modsys/vendor_base_test +
      the vendor/geomx tree — module AND item imports), the
      battery's both-arch build rows, the smoke's mac exec leg
      (twice=42 six=6) with the two refusal pins on a dynamic
      tree (the bad use vendor never masks; the vendored-std
      collision) — boot's own Phase P refusals re-probed green.
      modsys 6/6, std 30/30, the canary byte-identical. 9c-3
      (std.native + the pkg E2E) remains.]
      [9c-3 LANDED 2026-10-21 (session 78) — std.native + THE PKG
      E2E whole: std/native/lib.rho (isa/os/page_size as plain
      library fns over the unsafe window — the module seat, not
      indirection), consumed by tests/ir/native90 (all three
      seats value-checked: the smoke's docker arch legs + mac
      lane) and THE PKG E2E (a fixture package under the VERB
      discipline — rho pkg init/add/lock — whose program consumes
      BOTH the vendored geom dep and std.native, built natively
      by the self compiler: twice=42 seat=11 page=16384, plus the
      transitive wasm refusal + the vendored-std collision on
      the verb tree). The gate's wasm-validate leg passes
      std/native/lib.rho by (a wasm build refuses it BY LAW,
      transitively — the battery's transitive row pins the
      refusal). THE STD REACH MAP (probed on the mac-arm64 +
      amd64-linux seats, 2026-10-21; arm64-linux shares both
      proven classes): GREEN whole — collections (ByteBuf,
      exec-proven native87), encoding, hash, io (print/eprintf
      exec-proven every E2E; read_file exec-proven R5), json,
      utf8, wasm (the binary-format lib), native (this cut);
      GREEN pure-path with the wasi path refused by name — rand
      (new/next_u64 green; seed_from_os → wasi random_get), time
      (from_unix* green; now() → clock_time_get); REFUSED — fs
      (path_filestat_get), process (args_sizes_get), wasi
      (fd_fdstat_get): the shared named refusal "ext:wasi_
      snapshot_preview1:* is outside the module (the wasm kernel
      fns are not native fns)" — native seats for these ride
      later 0.3.x cuts. THE REVIEW closes the row next.]
      [THE REVIEW 2026-10-21/22 (session 78) — the close-out arc
      CLOSED. The refusal inventory, re-verified with every cell
      pinned: (check) the §19.2 target split both directions +
      the closed-set name law + the facts' arity + the transitive
      refusal through std.native (diag ×3, both runners); (the
      module system) the vendored-std collision, the bad use
      vendor never masks, and the [m.dir, root.dir]-before-vendor
      precedence (the smoke's probes, both roads); (isel/runtime)
      the reach map's named wasi refusals (fs/process/wasi; rand
      + time's os paths) — plus two WORDING debts recorded: a
      v128 value on a native road refuses by the stack-args lane
      law's name ("the slice is i64/f64-only"), not a v128 law's
      own name, and the darwin kernel gaps keep their N1.1f cut
      names. THE GATES WHOLE: native_smoke PASS (all three seats,
      the pkg E2E included), the gate GREEN, superdiff 375:0.
      THE REVIEW'S OWN FIND, settled in it: session 73 (24ec927,
      W.0.2.5's emit work) changed the self compiler's emission
      of the canary WITHOUT refreshing tests/canary/seed.self.wasm
      — the gate's 2f caught it at the review's first full run
      (sessions 74-76 had not run 2f); bisected to the commit,
      verified LAWFUL (the new artifact validates, runs
      byte-identical stdout + exit, rebuild-deterministic), the
      pin + digest refreshed here. THE RING CAP QUESTION:
      ring78's leg-2 flight on the session-76+78 stack —
      ANSWERED WITH NUMBERS: CAP DEATH at the 3h limit, the
      phases timed whole for the first time (lowering 1h57m —
      56 modules, 1597 fns, 23:18→01:15; rewrites ~1.5m — 2017
      fns; isel 24m — 2154 fns, 01:16→01:39; emit/write ≥39m
      UNFINISHED at the 02:18 alarm, no FAIL — patience, not a
      defect: ring76's death was the same tail, now measured).
      The interpreted child needs >3h on this host class, so the
      CI step lands as the --skip-child form (legs 1+3+4 over a
      parked child, minutes) and the full child rebuild rides the
      release cut with the cap raised and its own flight record;
      the cap-killed interpreter flew on as an orphan probe —
      the artifact's arrival time measures the emit/write tail
      whole (the ring-fast leg reuses it).] STANDING DEBTS the review names for the
      0.3.0 release cut: the file-size law's breach class
      (lower.rho 13,120; check/lib 8,869; battery_native 8,367;
      driver 5,536; boot check_stmt.c 5,047 — the compiler
      rewrite's first splits, registered post-0.3.0); the
      status-log's live file nearing its 1,000-line cut; the
      reach map's refused components (native fs/process/wasi/
      rand-os/time-now seats). WHAT REMAINS FOR 0.3.0: the ring
      as a time-capped CI step (tonight's flight is the
      evidence), then the release cut itself.]
      [11a-r2 LANDED 2026-10-22 (session 80) — the 0.3.0
      breaking window's RANGE TAIL whole, plus the W.0.2.4a
      nested-demand reach it needed: when BOTH range bounds are
      bare literals the range defaults to USIZE (the escape
      stays `1..10i32`; a negated bound refuses by name —
      syntax §2.2 law 3's arm; §20's stale wrap sentence
      removed). The review's draft assumed the open accumulator
      (`let mut s = 0; for i in 1..10 { s += i }`) rides the
      W.0.2.4a freeze — it did NOT: the freeze was same-block
      only. THREE finds fixed with twins: (1) THE FRAME CHAIN —
      the checker carries the block frames (boot: OinFrame
      depth-stack, high-water slots — a pointer-restore pop
      leaves stale frames on in-place APUSH growth, found by
      two consecutive accumulator loops; self: Vec[OinFrame]
      popped by length — rho Vecs alias), a nested demand
      freezes an outer open let with the prior-mention scan
      covering every frame between plus each containing
      statement's pre-parts (the demand's own subtree excluded:
      boot by pointer, self by parser span — unique per node,
      never 0 for a parsed block; desugared off-0 blocks take
      the by-kind path), CUT at capture boundaries (a closure
      body never freezes an outer binding); (2) BOOT'S STALE-LT
      assignment compare (the self re-reads its locals, free by
      construction); (3) the prior-mention walker's BLIND SPOTS
      (closure bodies, value-position blocks/match/loop — a
      mention under them left the binding emittable at two
      widths, latent since W.0.2.4a). Seats: for_range_default +
      let_infer_nested (lang) and the negated/suffixed/i32acc +
      four blocking rows (diag) on BOTH compilers — the blocked
      pins ride the operator form (the assignment-lane refusal
      text diverges across the compilers, a pre-standing debt
      named in the log); lang 105/105 + diag 173/173, gate
      GREEN whole (canary byte-identical — the seed has no
      both-bare site), superdiff 383:0. The tree's 12 both-bare
      sites all ride the freeze or the escape; libs/std/prelude
      carry none (the self-build is untouched). Also with the
      cut: native_ring's leg-2 cap parameterized
      (RHO_RING2_CAP, default 10800) for the release-cut
      re-flight.]
      [11a-r2 REVIEW LANDED 2026-10-22 (session 81) — the held
      set's pre-gate review closed the EMPTY-TAIL family whole:
      the guard fix's new seat (a demand in a zero-statement
      block's TAIL) had never been driven through the self
      compiler, and the tail-position frame pair through
      neither. Three twin fixes: (1) THE TAIL-FRAME PAIR walks
      off the stmts array (BOTH compilers, latent since 11a-r2)
      — boot SEGFAULTED on `{ { s + u } }` (stmts[0] of an empty
      array; the non-empty shape passed on arena luck); a frame
      at the tail position now hangs its child from the TAIL
      EXPRESSION and the scan's seat is the tail expr minus the
      demand's child subtree — a coverage BIRTH (the tail's
      pre-parts, e.g. `pick(s, { s + u })`'s first argument,
      were scanned by no one); (2) SELF'S block_ty rode TWO
      frames for one block (the statement frame stayed through
      the tail check; boot's ck_block and self's own
      check_block_scope pop BEFORE the tail re-entry — the
      single-frame law restored); (3) SELF NEVER CHECKED DEFER
      BODIES (stmt_check had no Defer arm; the body typed only
      at the lowering's re-walk, no frame chain — `defer d =
      d + u` could not freeze; boot's arm is the law: an
      assign-form body rides the assign check). The scan's own
      law written into spec §2.2: the one-statement/tail scan
      is conservative and ORDER-INSENSITIVE (both compilers
      have always shipped it for statements — a mention
      anywhere outside the demand's child blocks, even after
      it). Seats: let_infer_nested_test2's block-in-tail rows
      (t3/t4) + four diag rows (tail_prior / tail_after /
      stmt_after / defer_check) on BOTH runners; boot 399/399
      on the isolated lane (the ring80 flight held build/ the
      whole session), the self lane green on the oin family
      whole, canary byte-identical, self-build whole. The full
      gate rides the flight's landing.]
      [SESSION 82 (2026-10-22) — RING80'S FINDING CLOSED: the
      wide-row seat law. Ring80's leg 2 died at the isel
      (ret-seats refusal, reg 434): the self compiler's own
      subst_op RETURNED IrOp by value, and lay.rho's payload
      law (nested enums widen by their full row; string
      payloads seat two lanes) makes IrOp.Store a 10-lane gpr
      row — past arm64's 8 ret seats (args were never the
      failure: the 12-slot window spills what the register
      seats refuse). The law: IrOp and Term never cross a call
      by value — both ride heap boxes (OpRef/TermRef) rewritten
      IN PLACE (one box per walk, hoisted above the inst loop —
      the staged two-box form allocated twice per inst). The
      audit's own find: subst_term -> Term was the ONE other
      >5-lane survivor (BrIf = 8 lanes; arm64 takes it exactly,
      amd64's 5-gpr ret law does NOT — the future amd64 ring
      would have refused it 2h in, ring80's own shape); boxed
      with the same law, the read-only Term args stay by-value
      (8 lanes ride the arg window on both ISAs). With it the
      isel refusals NAME THE FN (every arg-window/ret-seat/
      not-in-slice text on both isels). Gates: corpus 425/425
      (after the fifth stale-binary instance — build/rho was
      ring80-era while boot/src carried session 81's cuts; the
      same 7 rows green on the rebuild), battery_ir 9/9,
      battery_native 132/132, canary byte-identical twice, fmt
      fixpoint, the store family through rho-self, the self-
      build whole; the native proof rides the re-flight. With
      the cut the gate gains leg 9c (tools/seatlaw.sh, red/green
      proved): no production fn returns IrOp/Term by value —
      bare or Result[/Option[/tuple-wrapped; the seat class is
      invisible to every wasm-road test, so the leg is the only
      witness that fires before a flight does.]
      [SESSION 83 (2026-10-23) — RING81'S FINDING CLOSED: THE
      UNREACHABLE TERM'S NATIVE SEAT. Ring81 (the release cut's
      raised-cap flight, 19:52→01:00) died past the ret-seats
      era whole — lowering + rewrites completed (2025 fns), the
      isel refused a TERM VARIANT: "term not in the slice; fn
      …vfs_file_ancestor", the compiler's own first no-break
      `loop` (the body only returns/continues). lower.rho's law
      (defect 72's settlement) KEEPS such a loop's exit block on
      block_new()'s default Term.Unreachable — lawful IR since
      the model's birth, printed, pass-tolerated, never given an
      isel seat; the wasm backends walk the AST (their own
      OP_UNREACHABLE behind the loop close), so the class was
      invisible to every wasm-road test, a native flight's own
      find. THE FIX's own review found the second half: both
      EMISSION term fallbacks were SILENT `_ => {}` — the arm
      alone would have emitted no bytes and fallen through into
      the next block's code (surviving only because the dead
      tail is always the fn's last block today); the fallbacks
      are named refusals now (the fn rides, session 82's law).
      THE SEAT: ud2 (0f 0b) amd64, brk #1 (0xd4200020, clang's
      own __builtin_trap encoding) arm64, both pinned against
      the system assembler; red/green proved on the real path
      (stash → the ring's own refusal, fn named). SEATS:
      native92 (the no-break family, values checked) execs 42 on
      all FIVE roads; the battery's white-box byte pin (amd64
      `55 48 89 e5 0f 0b`, arm64 the bare `20 00 20 d4`) + the
      build row; the smoke's both-arch probe leg + the mac lane.
      corpus 425/425 + the new diag row 426/426 whole,
      battery_native 134/134, battery_selfrun_floor 20/20
      again — THE GATE'S OWN SECOND FIND, pre-existing at HEAD
      (the stash proof): the self checker's CLOSURE arm never
      swapped ck.cur_ret to the closure's ret, so session 81's
      return-lane compare made every closure body with a return
      refuse against the OUTER fn's ret (and the distinguishing
      shape — outer -> string, closure -> i32, `return "str"`
      inside — COMPILED on the self road where boot refused);
      the twin of boot's ck_fn_body frame law landed with the
      diag pin (closure_ret_frame_test, both runners, identical
      text); fmt fixpoint; the native proof rides the re-flight
      (ring82).]
      [SESSION 81'S AUDIT (2026-10-22, cuts 1-7) settled the
      assignment-lane TEXT debt the 11a-r2 record above names:
      the refusal is named by the binding on both compilers
      ("the assignment to 's' wants 'i32', got 'usize'"; the
      store lane names its root), the blocked pins no longer
      ride the operator form, and under the debt sat SELF'S
      UNCHECKED STORE LANE (a typed rhs at another width
      emitted a raw narrowing store — 3e9 read back
      -1294967296) plus the same want-without-compare hole in
      the return/condition/fn-value/extern lanes (BOTH twins
      on the call family) and boot's silent const-assign — all
      closed with twins, the whole sweep in the live log's
      session-81 entry.]
      [NAMED DEFECT (2026-10-20 session 73, native83's find):
      THE SUB-32/INT NEGATIVE-PAYLOAD SLOT LAW — a negative
      payload value parked in a lane-0 slot loses its sign in
      the upper word on BOTH isels (the park's 32-bit move; the
      read and the 64-bit compare then read 0x00000000FFFFFFFF
      ≠ -1). Positive values always passed, so no prior E2E had
      ever matched or bound a negative payload on the native
      roads. Repro staged with native83 (tests/ir/native83.rho,
      held out of the smoke until the fix lands;
      /tmp/negmin.rho is the minimal shape: boot 42, self-wasm
      42, native 16). The wasm-road value landed as
      tests/lang/pat_row_lit_test.rho. The fix settles the
      lane-0 slot law (sign-extend at the park, or width-correct
      read+compare) — its own cut, before the native83 smoke
      legs.]
      [LANDED 2026-10-20 (session 74) — THE LANE-0 FORM LAW, the
      defect's settlement and the SWEEP BEYOND IT. The cut's own
      ground-truth probe (runtime-opaque negatives through fn
      boundaries — the const folder had masked the arithmetic
      class in every earlier repro) found the registered defect
      was ONE INSTANCE of a whole missing discipline, four
      divergences deep on arm64, two on amd64: (1) THE MADD
      SF-BIT — arm64's register mul emitted sf=0 MADD
      unconditionally: EVERY i64 product past 2^32 truncated
      (2^40*4 read 0; no prior E2E had ever multiplied big i64s
      natively); (2) THE LANE-0 ARITHMETIC FORMS — a lane-0 op
      computed in mixed widths (arm64's mul was W-form zeroing
      the top while add/sub ran X-form; amd64 all X-form), so
      wasm's mod-2^32 semantics diverged on wrap (INT32_MAX +
      INT32_MAX read 4294967294 ≠ -2) and on negative canonical
      forms; (3) THE I64->I32 CAST zero-extended its truncation
      ((0-1i64) as i32 compared ≠ -1, both isels); (4) THE
      REGISTERED SLOT PARK (the payload bind class). THE SETTLED
      LAW: a lane-0 int value's CANONICAL GPR form is the
      extended 64-bit form of its 32-bit bits — sign-extended
      for the signed class (I32/I8/I16 — the loads' own movsxd
      law, generalized to every producer), zero-extended for the
      unsigned kinds and the row lanes; lane-0 ARITHMETIC
      computes in the W forms (exactly wasm's mod-2^32 domain,
      the shift-count mask to 31 included) then canonicalizes
      (sxtw/movsxd for signed dsts; the W write itself
      zero-extends the unsigned); the I32 cast target is
      wrap-then-sign-extend for EVERY source; a parked slot's
      upper dword is don't-care bytes — every lane-0 READ
      normalizes to the reader's own canonical form (slot_park's
      sgn0 seat); int compares stay 64-bit over canonical forms.
      Seated: arm64_bin (lane+sign aware, the MADD sf fix),
      amd64's Bin op forms (32-bit + movsxd), Neg (W-form + extend),
      both cast emitters' I32 tail, both slot_park twins.
      Battery pins updated to the law (the ct cast row, the
      u8-widen row — one law now, not a per-source exception).
      E2Es: native86 (the form-law family, all roads 42),
      native83 UNSTAGED into the smoke (its negative rows were
      the probe's exact purpose); the wasm-road value landed as
      tests/lang/int_form_test.rho (both roads byte-identical).
      [NAMED DEBT (session 74): the canonicalize instruction is
      UNCONDITIONAL per lane-0 op — a smarter isel could elide
      the sxtw/movsxd when the dst feeds only low-dword
      consumers (32-bit stores, w-form reads); measured and
      seated only if a real workload shows the cost.]
      [THIRD FIND of the same cut — THE ADDRESS-TYPE LAW (mac51's
      segfault, the form law's own correction): elem_addr and the
      fill loops type the element-address chain IrTy.I32 (the
      wasm32-compat fiction), but the native roads carry FULL
      64-bit pointers in those lane-0 vregs — the W-form law
      truncated one at the dword and strb'd through the wild
      address (rc 139, the counted-block kernel's store loop).
      The lower now types the address chain IrTy.Ref end to end
      (twelve sites; wasm bytes unchanged — Ref's lane is 0) and
      both isel Bin dispatches carry the REF-WIDTH GUARD (a
      ref-touching Bin parks in the 64-bit domain). native51
      green again on all roads.]
      [SECOND FIND of the same cut — THE INT SCRATCH LAW (the
      smoke's own catch, PRE-EXISTING at 24ec927): the arm64 int
      Cmp seated both literal operands on the one literal
      scratch x17 (cmp x17,x17 — always equal); the amd64 twin's
      r10/r11 law never had its arm64 port, and W.0.2.5b's
      const struct scrutinee put a literal-vs-literal compare in
      an E2E (native85's `Pt { x: 0 }` arm matched everything,
      rc 10). Fixed with the collision law (y seats through the
      other park — x10 for literals, x17 for spilled reloads —
      BEFORE any colliding write; the both-spilled class rode
      the same gap); battery-pinned (the int-scratch row's exact
      bytes) and E2E-pinned (native85 all roads 42). Session
      73's "legs 3+4 green for native84/85" claim could not be
      reproduced at HEAD — its final re-flight must have been
      partial; the lesson is recorded in the live log.]
      [SESSION 75 LANDED 2026-10-20 — THE WIDEN PROPAGATION, the
      form law's mac correction (session 74's own smoke claim
      was partial AGAIN: the from-scratch re-flight caught mac74
      — the walker family — segfaulting rc 139 before any
      output, past every leg session 74 had recorded). The class
      whole: the mac road's LANE-0 WIDENING flipped the pointer
      PRODUCERS (buf_alloc/sretain/builder dsts) to lane 1, but
      every lane-0 CARRIER of those pointers stayed lane 0 — and
      the W-form law then truncated the full >4GiB pointer at
      the dword. Three seats of the same defect: (1) the stamp
      rewrite's data-24 adjust (a driver-appended Bin whose vreg
      sits PAST the type file's end — measured in mini's main:
      reg_tys.len() 124 < next_reg 132 — so no dst-keyed isel
      rule can even see it); (2) the slice fill loop's DATA
      PARAM (loop-carried across br edges — the producer lists
      never see phis) and its data+off add; (3) k.slice_copy's
      dst (absent from the producer list entirely) feeding the
      clone's stamp and cell walk. THE FIX, two layers: THE
      WIDENED-FEED SEAT — both isels' ref-width guards now park
      a lane-0 dst FED by a lane-1 int operand in the 64-bit
      domain (the type-hole tail's only possible cover, since
      the pass cannot reach untyped vregs); and THE WIDEN
      PROPAGATION — widen_buf_lane0_mac sweeps to a FIXPOINT:
      the producer lists (grown by the pointer-producer
      predicate: slice_copy, strcat2, realloc, sb_cat, alloc,
      retain join buf_alloc/sretain/append/nb_*), a lane-1-fed
      Bin dst, and a block param fed by a lane-1 edge arg all
      flip monotonically 0->1 until stable (pointer chains ride
      2-3 sweeps); honest i32 lanes (counters, byte-count muls)
      stay lane 0, Ref-typed dsts keep their own guard. Pinned:
      the battery's white-box propagation row (the loop shape's
      flips AND stays, plus the Buf2 lane-only law), mini/mini3/
      mini5 + native74 + native55 green on the mac host, corpus
      378/378, battery 126/126, the full smoke PASS (the third
      flight: 1 caught mac74, 2 caught the propagation's own
      row-surface bug at mac55 — a Buf2 param must flip its LANE
      ONLY, never its type — 3 green end to end).
      NAMED DEBT (session 75): the driver rewrite's appended
      vregs land OUTSIDE reg_tys/reg_lanes (the type file stops
      at the lower's last recorded vreg while next_reg grows) —
      every dst-keyed isel rule silently defaults on that tail
      (lane typing, the ref guard's dst arm, lane0_signed); the
      honest fix records the tail's types at the rewrite — its
      own small cut. Full record in the live log. SETTLED
      2026-10-21 (session 76's second cut — see the landed
      entry below): every materialization records both files,
      and the fixup guards the invariant by name.]
      [SESSION 75's SECOND CUT LANDED 2026-10-20 — THE ACTIVE-SET
      SWEEP, the O(calls × vregs) live-across named debt RETIRED
      (session 71 registered it after the args hoist; session 73's
      full-cap ring flight named it the prime suspect for the
      child build's patience death). The reg-homed candidates now
      ride START order (a counting sort over the position space —
      the block/inst walk's own domain, no comparison sort), and
      the per-call scan holds only UNFLAGGED live vregs: every
      survivor of a call's fused scan flags and leaves (slot_needs
      is sticky), so each vreg rides a scan O(1) times and the
      whole sweep is linear — the flagged set provably the old
      nr-scan's set (start <= cpos < end over reg-homed, the
      birth call's own dst + row tails excluded, keeping their
      chance at the later calls they survive). Both isels' twins
      seated. PROOF: the differential driver (the boundary shape
      — a param live across a call, a const live between two
      calls, a call dst surviving its birth call) byte-identical
      pre/post on BOTH isels; the battery pins the shape's exact
      bytes (127/127 — the frame size is the slot set's
      observable); corpus 378/378; native81's 600-row build 361s
      -> 343s (the shape's fn is small; the payoff scales with
      calls × vregs — the ring child's big fns were O(10^8)
      checks under the old law); the full smoke re-flown whole.]
      [SESSION 76 LANDED 2026-10-21 — THE SUB-32 NARROW
      DISCIPLINE + THE LITERAL LANE BRIDGE, landed whole. THE
      TRIGGER: session 75's staged edge seats (the coverage
      sweep's native86 rows + the int_form_edge_test wasm value)
      met their first native verification — add8(127i8, 1i8)
      read 128 (wasm -128), and the probe ladder widened the
      find to FOUR defect classes: (A) both native isels lacked
      the wasm irgen's emit_wrap twin (every int Bin's
      sub-32-typed dst must fold back to its OWN width — the
      i32-domain computation truncates through the sub-32 CAST
      family's own encodings: movsx/movzx r32,r/m8|16 amd64,
      sxtb/sxth/uxtb/uxth arm64, the signed kinds then widening
      to the 64-bit home); (B) the SELF compiler's Neg had no
      narrow wrap (boot's UN_NEG is mul-(-1) WITH the wrap; the
      self's 0-x read 128 for -(-128i8) on every self road);
      (D) the SELF unsigned Not left the lane's -6 where boot
      zeroes the top back (~5u8 = 250); (E) NO self road masked
      the shift count by the OPERAND'S width (spec §4: 1i8 << 8
      shifts by 0, << 9 by 1 — the shared lower now seats
      narrow_shift_count, a same-typed And on the count, both
      backends carrying it). The review's own: amd64's Neg had
      an UNCONDITIONAL lane-0 movsxd (an unsigned 32-typed neg
      mis-canonicalized for 64-bit consumers). THE SEATS:
      arm64_bin's sgn param became the dst TYPE (the wrap
      displaces the bare sxtw/movsxd tails; the divrem paths
      and the Neg arms wrap too; the unsigned Not arms gate the
      wrap); ty_at reads the dst type with the U32
      out-of-table default (no wrap — exactly the old bytes for
      the driver-appended tail). THE SECOND FIND, superdiff's
      own on the re-flight: pat_row_lit_test's BOOT artifact
      had been INVALID WASM since 24ec927 — the row-context
      literal compare under a MIXED unified lane pushed the
      literal unbridged (i32.const 1 under f64.eq; the
      f64-under-i64 mirror too); boot's lenient interpreter
      compared the bits and passed (rho test green), and
      session 73's superdiff claim never covered the file's
      final landing — the partial-re-flight lesson's FOURTH
      instance. THE LITERAL LANE BRIDGE (emit_enum.c): the
      literal emits in its OWN lane (the pattern's static
      type), then the existing emit_lane_conv bridges
      bit-exactly to the slot's unified lane; the self compiler
      already bridged (native83's landing). E2Es: native86 grew
      the wrap/mask/park family's mirror seats (returns 20-37)
      — green on boot-wasm, self-wasm, mac, docker amd64 AND
      arm64; the wasm value landed as
      tests/lang/int_form_edge_test.rho (20 stdout rows,
      boot==self byte-identical). Gates: corpus 379/379, diag
      164/164, selftest 2267/2267, battery_native 127/127 (the
      byte pins held), superdiff 370/0/9, the full smoke
      re-flown whole. THE RING's 10-21 FLIGHT (ring75,
      00:44->03:44): leg 1 green; leg 2 ran its FULL 3h cap at
      ~100% CPU with no diagnostic — the active-set sweep did
      NOT bring the interpreted child under 3h (patience, not
      defects); the orphan killed, the lock healed. The cap
      question stays open for the row. Full record in the live
      log.]
      [SESSION 76's SECOND CUT LANDED 2026-10-21 — THE
      LITERAL-FIELD STORE LAW + THE TYPE-FILE INVARIANT. THE
      FIND: the reg_tys byte-delta check segfaulted on
      linux-amd64 — a PRE-EXISTING defect (9ae47c0 green,
      21395d5 red, no single commit pinnable through the era's
      mid-edit trees): `Box { buf: make([]u8, N, 0), n: 0 }`
      INLINE crashed before any output (the staged local ran
      clean; 1-field structs clean; mac + arm64 clean). THE
      DEFECT: the amd64 Store arm's spilled base and the
      literal value's movabs bridge BOTH seat in r10 — the
      value clobbered the base and `n: usize = 0` wrote
      through NULL+0x18 (ByteBuf.with_capacity IS this shape).
      THE FIX: the spilled-base-with-literal-value shapes seat
      the value first (an int literal's r10 survives to the
      store, the base rides the def-free r11; a float
      literal's r10 dies into xmm14, the base's reload follows
      it back into r10). PINNED: native87 (the family E2E,
      smoke legs 3+4) + tests/lang/struct_lit_store_test.rho
      (the wasm value, boot==self identical). THE REG_TYS
      DEBT SETTLED with it: all eleven native_fixup_calls
      materializations record reg_tys beside reg_lanes — the
      stamp rewrite's vreg() types land at their TRUE indices
      (they used to land on the consts' indices, silently
      mistyping the hole) — and the fixup refuses BY NAME if
      the walk breaks next_reg == reg_tys.len() ==
      reg_lanes.len() (proved red/green by removing one push).
      Byte-neutral on both ISAs (cmp'd; the stamp-adj class
      rides the widened-feed/Ref-operand arms). Gates: corpus
      380/380, diag 164/164, selftest 2267/2267,
      battery_native 127/127, superdiff 371/0/9, the full
      smoke PASS with native87. Full record in the live log.]
      [SESSION 61 LANDED 2026-10-17, three slices — full records
      in the live log: (1) test 61's negative side completed
      (both named refusals pinned on BOTH isels, each by isel
      prefix); (2) THE INT->F32 CAST FAMILY — a spec-§3
      miscompile on every road closed (boot had NO i64->f32 emit
      arm: invalid modules + silent low-bits garbage; the self
      compiler refused the pair; the opcodes 0xB4/0xB5 pinned
      against wat2wasm; corpus 099 + battery_wasm execution row;
      THE PHANTOM LESSON: hand-decimalized bit constants chased a
      nonexistent miscompile — constants are computed with a
      tool); (3) THE INT->F32 NATIVE SEAT — cvtsi2ss/SCVTF-S both
      isels (the fall-through guard defect; the F15 constant law
      re-hit), native77 E2E on all seats incl. the float->int
      edge tail.]
      [THE SIGNATURE THREAD CLOSED 2026-10-18 session 62 — full
      record in the live log: `codesign --verify` passes on every
      rho-built mac image. Session 61's registered root cause was
      a MISREAD — the code-page hash slots were always written
      (page 0's stored hash verifies against the image bytes);
      the true defect is a CONVENTION TWIN: (1) THE LAST-PAGE
      RAW LAW — codesign hashes the final partial page at its raw
      length, NO zero padding (the padded form is exactly what
      --verify refused: 'code or signature have been modified');
      (2) THE 12-BYTE REQUIREMENTS SET — the empty set is magic +
      length 12 + COUNT 0, not an 8-byte blob declaring length
      12 (that form --verify refuses: 'invalid or unsupported
      format for signature'), and special slot -2 hashes the
      12-byte shape. Both laws pinned against codesign's own
      ad-hoc output on this host (the ground-truth binary parsed
      field by field); the kernel's exec gate accepted BOTH the
      old and new forms, so execution was never the witness —
      codesign --verify is. battery_macho 24/24 (two new rows:
      the requirements shape + slot -2, the last-page raw law);
      the smoke's mac leg grows the codesign --verify row.]

## The post-0.3.0 native line — the debuggability register (2026-10-28, session 95, user directive: everything here lands before/with 0.4.0; windows rides 0.5.0)

- [x] **N1.d1 (0.3.x) — PANIC BACKTRACE** — LANDED 2026-10-28
  (session 96, the banked delivery integrated over I-2; the
  checkbox marked 2026-10-30, session 101): the runtime symtab
  (module tail, the macho LC_SYMTAB twin inside the ad-hoc
  signature's hash band + the ELF section-header twin), the panic
  runtime (k.sigaction, rt.panic, rt.sig, rt.btw — every image
  carries them), the unified trap seqs, and THE FP-CHAIN LAW
  (arm64: every isel'd fn's frame grows the x29 pair). The mac
  E2E flew whole (panicbt: exit 101, the fp-chain walk resolving
  l11..main through the runtime symtab, deterministic text,
  byte-deterministic builds); the linkedit undersize find closed
  at integration (large images died at the signature check —
  le_len never counted the symtab). THE OPEN TAIL: the two ELF
  roads' LIVE E2E rides the pending linux box (the seats are
  structurally pinned against the uapi headers). Every defined panic
  prints the frame chain with function names before it exits. The
  trap seats exist (ud2/brk #1, the Unreachable law, session 83);
  what is missing is the walk and the names. Three seats: (a) the
  SYMBOL SEAT — macho linkedit symtab + the ELF twin (fn start +
  name, deterministic order), hashed into the self-sign's pages;
  (b) the PANIC RUNTIME — the trap handler walks the frame-pointer
  chain (the prologues already pin fp: x29 on arm64, `55 48 89 e5`
  on amd64 — battery_native's own byte pins), resolving each
  return address through the symbol seat to name+offset; (c) the
  PANIC ENTRY LAWS — every refusal/trap lane routes through one
  print form (the divergence law: no cleanup on panic, but the
  backtrace rides BEFORE the exit). Acceptance: a panicking
  fixture prints ≥8 resolved frames on mac-arm64 and both ELF
  roads, byte-pinned panic text; the wasm road keeps its trap
  form (the VM's own law); the smoke grows a panic leg.
- [ ] **N1.d2 (0.3.x→0.4.0) — DWARF v1, THE DEBUGGER SEAT**:
  .debug_line line tables generated from the lower's per-fn spans
  through the isels' address maps — the determinism law extends
  to debug sections whole (the byte-law pair carries them; the
  self-sign hashes them; dump determinism covers them). With d1's
  symbol seat this is DEBUGGER INTEGRATION v1: lldb breakpoints
  by fn name AND by source line on a self-built child, backtraces
  showing rho source lines. Acceptance: an lldb session script
  (a battery row of its own kind — the script pins the
  breakpoint hit and the line shown), section-presence byte rows,
  and the pair discipline re-flown (a fixture's artifact with
  debug sections on vs off differs ONLY in the debug payload —
  the code bytes identical).
      [THE CUT LADDER REGISTERED docs-first 2026-11-04, session
      124 — the seats mapped against the standing tree. THE
      PREMISE: the IR carries NO spans BY DESIGN (an Inst is
      (dst, op) "and nothing else" — model.rho's own words), so
      the lines ride a SIDECAR, never a model change: CUT 1 —
      THE LOWER'S LINE SIDECAR: per fn, one Vec[u32] (the source
      line per emitted inst index), recorded at the lower's emit
      sites from the AST nodes' own spans — the ser/irser/fork
      streams untouched (no IrFunc field moves; the sidecar
      rides the build's in-process channel to the isels, the
      same road the address maps ride). CUT 2 — THE ISEL LINE
      MAP: the Asm builder already tracks labels/offsets whole
      (emit.rho) and NativeSym already carries fn starts — each
      isel joins its emitted offsets to the sidecar at inst
      boundaries, producing per-fn (addr, line) pairs. CUT 3 —
      THE EMITTER, ONE FORM TWO WRITERS: a minimal DWARF 2-form
      .debug_line state machine (file table naming the .rho
      source, one row sequence per fn — lldb's own reading
      form), seated as a new backends/native/dwarf.rho with the
      __DWARF segment on macho and a section-header twin on ELF;
      byte-deterministic by construction, the self-sign's hash
      band covering it whole. CUT 4 — THE LLDB SEAT: the
      acceptance script (breakpoint by fn name and by line, the
      pinned frame), a battery row of its own kind — the mac
      lane first, the ELF roads behind the linux box. THE KNOB:
      the driver's request vocabulary grows DEBUG:1 (the pair
      discipline's own law — on/off differs ONLY in the debug
      payload).]
      [CUT 1 LANDED session 124 (2026-11-04): THE LINE SIDECAR.
      The Lower carries src_nl (the module source's newline
      offsets) beside dbgl (the DEBUG knob — false on every
      production wrapper, so the emitted bytes CANNOT move: the
      canary seed held byte-identical at the landing) and marks
      (the caller's own vec, the wlog law verbatim — the shared
      ref appends land in the caller's binding directly; the
      first cut's two-level wrapper broke exactly there and the
      tail-write file probe named it). One mark per low_stmt
      entry: (inst_count_of the whole-blocks ordinal at the
      statement's start, line_at the 1-based line of the span)
      — a mark owns every inst up to the next mark's, the DWARF
      row semantics. Closure bodies ride the sub-lower with the
      fields empty (their lines a later rung). battery_ir's
      twelfth row pins the law (four statements → lines 2-5,
      ordinals strictly ascending, the off-form recording
      nothing).]
      [CUT 2 LANDED session 124 (2026-11-04, the small hours):
      THE ISEL LINE MAPS. The Asm carries the join's own seats
      (lmarks/lcur/lnotes beside dbgl — set_lines arms it,
      Asm.note_inst the per-inst hook) and BOTH isels' emission
      walks call the hook at each inst with the walk's ordinal
      (blocks in id order, insts in order — the marks' own law):
      a mark's ordinal opening its line region at the current
      emission position, same-line marks compressed away. The
      byte law rides the knob whole — battery_native's
      thirty-seventh row pins the notes (lines 5 and 9 at
      ascending offsets on BOTH ISAs) AND the knob-off form
      byte-identical (finish() compared whole); the canary seed
      held byte-identical at the landing. BESIDE IT, the tier
      sweep's own find: battery_native_v2/v6 were STANDALONE-RED
      (the enumstr2 fuel class — four heavy rows in v6, twin
      native75 builds in v2, crossing the 2^31 default the gate's
      ambient hides); both bands now self-declare // fuel:
      274877906944 and stand green alone. battery_native_v3's
      "runtime-zero divisor" row is RED STANDALONE AT HEAD (under
      ambient too — an assertion failure, not the fuel class;
      pre-existing, exposed by the sweep, REGISTERED here for its
      own forensic flight).]
      [CUT 3's FIRST HALF LANDED session 124 (2026-11-05, the
      small hours): THE .debug_line EMITTER — backends/native/
      dwarf.rho, the DWARF 2-form state machine (version 2, one
      file entry naming the .rho source, standard opcodes only —
      special opcodes never fire at line_range 1), one row
      sequence per fn: DW_LNE_set_address at the fn start, each
      line note as advance_line + advance_pc + copy,
      DW_LNE_end_sequence closing; ULEB128 operands; a pure
      function of (path, the fn sequences) — byte-deterministic
      by construction. battery_native's thirty-eighth row pins
      the whole 76-byte two-fn fixture (the header, the file
      entry, both sequences' opcodes). THE FLIGHT'S OWN FIND: the
      emitter's header_length patch first wrote at the wrong
      offset (the dump probe named it — the dump row itself a
      diagnostic rider, removed at the landing). REMAINING in
      CUT 3: the writers' seating (the __DWARF segment on macho,
      the section-header twin on ELF — under the knob, the
      default artifacts byte-identical) and the driver threading
      (DEBUG:1 → the lower's marks → the isels' Asm.set_lines →
      the fn starts beside the notes; the fork road registered
      behind — its ships carry no marks).]
      [THE CHAIN COMPOSED session 124 (2026-11-05): battery_
      debug.rho — its own band by the ceiling law (the row
      needs check/parse/ir WHOLE beside the native trio, and
      those imports overgrew battery_native past the
      interpreter's window — the first flight's signal 11) —
      pins the whole pipeline in one row: a real source lowered
      with the DEBUG twin (four statement marks), the Asm armed,
      the amd64 isel walked (THREE line notes — the return
      statement emits no insts, its mark owns zero extent, the
      join drops it: the zero-width statement law), the DWARF
      body built with unit_length + 4 == the body's own length.
      THE FLIGHT'S SECOND FIND: the emitter's unit_length had
      subtracted 4 twice (the first fixture pin had encoded the
      bug — both re-pinned whole).]
      [THE MACHO SEAT LANDED session 124 (2026-11-05, late):
      macho_static_syms_w — the writers' half's first arm. The
      impl form (macho_static_syms delegates with an empty vec —
      ONE body, no copy): an empty payload is the historical
      road BYTE-FOR-BYTE (battery_macho's twenty-sixth row proves
      it — the empty-vec twin length-and-byte-compared against
      the plain road); a payload seats LC_SEGMENT_64 __DWARF
      after __LINKEDIT at the page-rounded file end — read-only,
      outside the ad-hoc signature's hashed band (the superblob
      hashes to the signature's own pages; debug bytes past them
      are legally unhashed), one 80-byte __debug_line section,
      ncmds counted (the header's hardcoded twelve was the
      flight's find — sizeofcmds was already dynamic). THE ELF
      TWIN + the driver threading (DEBUG:1 through the request
      vocabulary, the marks to the isels, the fn starts beside
      the notes) stay the registered remainder.]
      [THE ELF TWIN LANDED session 124 (2026-11-05, late):
      elf_static_syms_w — the same impl form (the public fn
      delegating with an empty vec; the empty road proven
      byte-identical, the existing elf rows green untouched).
      A payload appends ".debug_line" to shstrtab ONLY when one
      rides (the historical bytes otherwise), the bytes after
      shstrtab 8-aligned, the sixth PROGBITS header (non-alloc —
      the kernel maps only PT_LOADs, the program image untouched
      below the table), e_shnum counted five-to-six. battery_
      macho's twenty-seventh row holds the law (the empty twin
      byte-compared, the payload found, e_shnum pinned both
      roads). THE DRIVER THREADING (DEBUG:1 through the request
      vocabulary, the marks to the isels on the sequential road,
      the fn starts beside the notes) is CUT 3's registered
      remainder, then CUT 4 — the lldb session script.]

### N1.isl-lane (registered 2026-10-31, session 105): the lane-0 form law fires on an i64 shift at tree scale — every native child is born corrupt in the immediate cascade

THE FIND (the C-4 probe's own catch, chased to the instruction):
a freshly minted child miscompiles every u64 constant whose low
32 bits carry the sign — `1152921504606846975` loads as `-1` —
and the corruption SELF-REPRODUCES (a clean wasmtime-lane mint of
the current tree yields a child with the same defect; the ring's
byte laws cannot see it — the corruption is deterministic, so
child-rebuild == child holds). THE SEAT, CORRECTED TWICE (session
105 blamed the fold's spill lanes; session 106's matrix pinned
the flow): the corruption is the child reading a u64 vreg's
LANE/TYPE at lane 0 on THE CONST->BINOP DIRECT FLOW, and it
fires on NINE-LINE fixtures — the "tree-scale pressure" law of
the first registration was wrong (see the matrix). THE TRIGGER
MATRIX (tools/islprobe.sh, every row through the parked child):
`let mut p: u64 = 1152921504606846975;` + `printf(p)` alone —
CORRECT; + any binop on ANOTHER var — CORRECT; + one READ of p
between init and `p = p + 1` — CORRECT (the read HEALS it); but
`p = p >> 32` straight-line — prints sign_extend_32(low32(v)) =
-1 (the fold collapses with dst_ty read as i32: count 32 & 31 =
0, operand masked to low32, wrapped signed — the artifact's main
is a bare `mov x0,#-1`, the whole computation VANISHED);
`p = p * i` with runtime i — -1 (a mul, NOT a shift: the op kind
is irrelevant); the same const feeding a binop inside a loop —
the INITIALIZER materializes as `mov x0,#-1` while the loop's
runtime `lsr x` seat is X-FORM CORRECT (the two shapes name two
seats of one root: the fold's dst_ty read, and the initializer's
materialization lane, both keyed on the same vreg's narrowed
record). THE DISCRIMINATION: the WASMTIME lane (the road that
minted the child) builds the SAME nine-line fixture CORRECTLY
(268435455), and the interpreted road agrees — so the tree's
backend SOURCE decides correctly; the child's OWN MACHINE CODE
(minted at tree scale) misexecutes the decision — the defect is
a deterministic miscompile INSIDE the child, seat among the
const-inline ("the real lowering inlines consts — 8c"), the
lane/type table write (lower's reg_tys push, model.rho's widen
fixpoint), or the lane read feeding load_imm's wrap — the
folds' own arithmetics were each eliminated by disassembly
(try_fold's shifts X-form, wrap_bits' mask `lsl x`, mask_shift,
imm_i64's Val.I64 arm full-width, ty_at a plain table read).
THE CUT-1 INSTRUMENT, LANDED AND SHARPENED (sessions 105-106):
tools/childcanary.sh — the parked child vs the interpreted self
compiler over the TWO-FIXTURE FAMILY (the loop trigger and the
collapse trigger), artifacts byte-compared (the ring cannot see
this class; the interpreted road is the correctness reference);
tools/islprobe.sh carries the trigger matrix (one fixture, one
expected value, the child road alone — seconds per row). RED
TODAY by design — the red-pin law keeps it out of the gate until
it turns green; it wires into the gate in the same commit that
lands CUT 2. THE SEAT, FOUND AT THE INSTRUCTION LEVEL (session
106 cont., the lldb catch — the warm-cache recipe unlocked it:
build the fixture once normally to MINT build/inc, then the
debugged child rides warm-from-cache and NEVER forks its warm
worker — the fork was what killed every earlier lldb flight):
the corruption enters at the ENUM INLINE-ROW COPY — the parked
child's fold_func stages the operand Val's slot words through a
MIXED-WIDTH copy (fold_func+0x1c54..: words B and E full-width
`str x`, words A/C/D/F through `mov w` — the 32-bit truncating
move — with SXTW canonicalization at the read seats), and
IrFunc.emit's own payload packing carries the same class (three
words through `sxtw`+`str w`, the rest full-width). A union
slot shared by an i32 field of one variant and the i64 payload
of another copies at the NARROW lane, truncating the wide
payload — `Val.I64(0x0FFFFFFFFFFFFFFF)` arrives at the fold as
-1, the fold collapses per the (now-consistent) i32 reading,
and the initializer shape materializes the same corrupted value
through load_imm. THE LAW THE SOURCE ALREADY WRITES:
lay.rho elayout_of's per-slot unify takes the MAX lane rank —
the copy emission DISOBEYS it (the per-slot move bakes a
narrower lane than the unified row's). THE CROSS-ROAD SPLIT,
EXPLAINED AT LAST: the wasm road's enums ride memory cells
(copies are whole) — the native road's INLINE LANE ROW copies
per-slot — so the wasmtime lane (wasm backend) builds the
fixture CORRECTLY while the child (native backend) corrupts it,
and the defect is DETERMINISTIC at any scale, not a
register-pressure miscompile (the first registration's
"tree-scale context" law was the phantom; the nine-line matrix
killed it). THE REGISTERED CUT LADDER, RE-RANKED: CUT 1 DONE in
the canary family (the nine-line repro killed the "battery-scale
pressure" requirement — the row IS the canary); CUT 2 THE COPY-
LANE FIX: **LANDED (this session) — THE SEAT, FOUND AND HEALED**:
NOT a native-backend emission seat at all — the corruption's root
is `payload_lane`'s outright refusal of GENERIC-INSTANCE payloads
(lay.rho: "generic … rides H1.20"), while `payload_slots` (the
width consult) always consulted `elayout_of_inst` — so the SLOT
COUNT was right but the per-slot LANE consult errored and
`elayout_of`'s unify dropped the Err silently (`Result.Err(_) =>
{}`): every enum whose payload is an instance — `Option[Option[T]]`,
EVERY `Vec[T].get` ret, the fold's own `Vec[Option[Val]]`
substitution array — unified its payload slots at LANE 0 and the
native slot parks (conv_mov's 32-bit `mov w` at the park, `sxtw`
at the lane-1 read) moved the wide payload words through the
narrow lane: `1152921504606846975` read back `-1`
(sign_extend_32(low32)). The repro ladder that named it: the
child's WASM artifact ALSO printed -1 (the IR itself held the
truncated constant — the fold's sub-array round trip), fmt
printed the literal whole (parse clean), a const-decl and a
let-local arg were whole (only the fold-inlined immediate
corrupted), an instrumented mint (sentinel prints through
lower→fold→subst→isel) caught the flip between the fold's park
and its read-back, `Vec.set$Option[Val]`'s disassembly showed
the 20-byte stride (the width consult working) beside the
truncating park, and `elayout_of_inst`'s own dump printed the
botched row: `Option$Option[V] -> [0 0 0 0]` where the law says
`[0 0 0 1]`. THE FIX: `payload_lane`'s App arm now consults
`elayout_of_inst` for instances (mirroring `payload_slots`' own
law, the closure fallback included). A TREE-LEVEL repro existed
all along (no child needed): `Vec[Option[V]].set/get` with a
u64 payload — boot printed whole, the self-native road printed
-1; the whole trigger matrix (ctor-arg literal, boundary consts,
struct-field seat, join seat, pressure shape) is green on both
roads and pinned by `tests/lang/enum_instance_payload_lane_test.rho`;
the canary family grows CUT 2's own enum-row fixture and the
canary WIRES INTO THE GATE (leg 15b) in the same commit, GREEN
over the re-minted child; INC_VTAG re-keyed
(14557055887599573143); CUT 3 the tree-scale
differential RAN at the landing (session 107) and DID ITS JOB —
IT OPENED A NEW FIND: the child-built grandchild (the child
building the whole tree natively, its first full flight since
c61f27f) DIVERGES from the wasmtime-lane child — 10,221 bytes,
the whole divergence inside the `k.cmp.N` eq-step walker family
(walkers 1–9 reorder wholesale, 11–16 shift; every OTHER symbol
sits at the identical address) — i.e. the walker table's
registration ORDER differs between the two roads. The bounds,
pinned: each road is SELF-DETERMINISTIC (grandchild #1 ==
grandchild #2 across cold/warm/cache states — the divergence is
not store state, and neither mint rode warm rows); the
divergence is TREE-SCALE ONLY (the fixture family builds
byte-identical, correct artifacts on both roads); the child is
functionally whole (the repro family + the ring legs green over
the re-minted child); and the shape names the seat candidates —
the wasm road lowers SEQUENTIALLY (a fork-stub falls back to the
warm-sequential lane) while the CHILD forks real posix_spawn
workers, so the walker-table growth (or the delta merge that
replays it) is order-sensitive across the sequential/forked
boundary somewhere CUT 2C's completion law does not cover (the
struct-walker pre-pass or the forked waves' delta merge). THE
SELF-REPRODUCTION LOOP STAYS OPEN on this row: the root hunt
(the walker registration order under forked lowers) is the next
flight; the differential recipe — child builds the tree
natively (~11 min), `cmp` vs the wasmtime-lane child, `nm`-diff
to localize — is the standing instrument. NOTE the two fixes
that already landed beside it (session 105): the tree's own
bare-literal masks (passes.rho wrap_bits/ShrU, lex's f64 round-up
constants) now ride the annotated `1 as i64 <<` form — unambiguous
under both typers — and `tests/lang/shift_mask_law_test.rho` pins
the language-side law.

**CUT 3 LANDED (session 108, 2026-10-31): the walker-registration
find closed at the layout law — and the differential, re-flown at
the landing, peeled the next layer.** THE ROOT (the registered
find): `cmp_register` seated eq-step layout keys LAZILY at first
use during the lowering, so the table's id order followed the
walk order — and the fork-parallel child (its workers'
registrations replaying in wave order) grew a DIFFERENT table
than the sequential wasm road at tree scale: the 10,221-byte
grandchild divergence, the whole divergence inside the `k.cmp.N`
family. THE FIX (two seats, one law): `assign_layouts`
pre-registers EVERY layout entry into the cmp registry, in the
pre-pass's own deterministic entry order (prelude-then-BFS decls,
source order, then the instance registry) — the walker-id law of
the struct table, applied to the cmp table; and BOTH fork
replays (`par_warm_replay`, the W1 merge) resolve their deltas
against the LIVE TABLE instead of replay-local dedupe vecs — a
delta for a pre-seated key maps to THAT seat and fills its plan
(`cmp_set_plan`), never pushes a second row. The second seat was
the landing flight's own catch: the replays' local dedupe
assumed an empty table at fork (true for walkers — `layout_of`
early-returns on a pre-seated key, so no delta ships — and for
the enum rows; the cmp registry alone re-fires on pre-seated
keys because its `planned` check reads the PLAN, empty at a
pre-seat), so the first flight double-seated every
pre-registered key and the walker synth's block-count refusal
named it (`eq step N block count drift`) — reproduced in SECONDS
on the two-struct probe built `PARK:4` through the child (the
sequential probe stayed green: THE FORK ROAD IS ITS OWN PROBE
SURFACE — inc-pair's PARK:4 columns and leg 16 carry the
standing watch over that seat). The probe that shows the order
law moved: `struct A` (declared first, never compared) beside a
compared `struct B` built `k.cmp.0` pre-fix (first-use table
`[B]`) and `k.cmp.1` post-fix (the entries image `[A, B]`).
PINNED: battery_ir's white-box row (the registry is the entries
image — same length, per-index key agreement, all plans empty
before any fn lowers, decl-order seating, idempotence by key,
the lazy fill surviving) — red pre-fix (10/11), green post-fix
(11/11). THE VERDICT AT TREE SCALE: the fork-built grandchild's
symbol table is now ORDER-IDENTICAL to the wasmtime-lane
child's (every `k.cmp.N` at the same relative order — the
registered find is dead), and the SEQUENTIAL roads are
byte-identical across engines (the wasmtime-lane child == a
park-0 native grandchild, byte-for-byte). THE NEXT LAYER, named
by the same flight and REGISTERED as CUT 4: the park-4
grandchild still differs from the sequential child by +16,384
bytes (4 pages of `__TEXT`) with EVERY function size identical,
every symbol identical in name and order — the whole growth in
UNSYMBOLIZED inter-function regions (gap-diff: +1,380 after
comptime's `parse_set_value`, +1,000 after irgen's
`ext_import_of`, +708 after ckcache's `gi_off_num`, ... sum
+11,884 rounded to pages) — i.e. the fork merge emits/pads more
unnamed code (trampolines, closure bodies, pool padding) at
tree scale; `nm`-diffing cannot see this class (the pre-fix
differential's "every other symbol identical" was blind to it
too — the 10,221-byte attribution lived half in this layer).
The discriminator: park-0 vs park-4 through the child —
byte-identical at fixture and 128KB std scale, divergent only
at tree scale. The wasm road's cmp table now seats every struct
(the native synth emits referenced indices only, the wasm gen
emits the whole table): a never-compared struct costs one
trivial empty-body step fn — measured +57 bytes on the
seed.self canary (25,132 → 25,189, output byte-identical);
boot's own minimal-set law (`emit_cmp_prescan`'s demand seeds +
closure) is the registered follow-up if the size debt ever
wants it. THE DISCIPLINE: INC_VTAG re-keyed (8650258454988812003);
the child re-minted from the fixed tree through the wasmtime
lane (codesign valid), parked at build/ring; tests/canary/
seed.self refreshed (+57B, digest re-pinned); the five tracked .mac-arm64 artifacts re-checked over the new
child — byte-stable under this landing (the fixtures carry no
eq-step seats on the native road, which emits referenced
indices only; the harness-managed bytes stand); childcanary
GREEN whole; inc-pair GREEN whole over the parked child. The differential stays the standing instrument.

**CUT 4 CLOSED-NOT-REPRODUCED (2026-11-01, session 109)** — the
fork merge's unnamed-region growth (+16,384 bytes, every symbol
identical, the growth in unsymbolized inter-function regions)
was re-registered above as the next flight, and the flight has
now flown it three ways at tree scale under CUT 2's staging law
(both roads, one staged path): the PROBE TREE (pool digest and
code len printed at the two build seats — both roads IDENTICAL,
artifacts byte-identical, the fork real by worker-pid evidence),
the PRISTINE HEAD pair (park-0 == the parked child byte-for-byte;
park-4 through it byte-identical), and the IN-REPO arm over the
real stores (park-4 through the parked child: the only drift is
the working tree's own probe block, +1,260 inside
`build_native_os_par` — the differential's positive control).
The store-key fences leave no mixed-road seat (the asm-fragment
key folds the vtag beside the fdig). The growth is NOT a
standing property of the fork road on the standing tree; the
original observation's condition is unidentified (the honest
limit — nothing in three arms reproduces it). The discriminator
is now **tools/parkdiff.sh** (the staging law, the cold columns,
the byte-pair verdict, gap-drift attribution on RED) — the
standing watch over every landing that touches the merge; the
row's next flight is the perf queue's (session 106's re-rank:
the edit cycle's parent-side IR decode), not this hunt.
[Session 110 flew that queue's top two items to landings — I-6
(the warm identity, f6bdb35: the peak −146MiB, the wall honestly
flat) and I-7 (the wave seats, ac5b38c: the edit cycle 92s → 23s
at tree scale, byte-law-proven twice) — with parkdiff GREEN over
each commit; the queue's live head is now the 23s split's two
levers (incremental.md §10: the ck replay's dry+apply
undo-journal, the isel reads' serialization).]

### N1.elf-exec (registered 2026-11-04, session 121; reds 1–3 CLOSED session 122): the ELF roads exec again — and the silent rot the same proof keeps finding

**THE OPEN TAIL — CLOSED same session**: the smoke's 212 green
legs ended at mac65 — the mac-road hash-engine probe (native65,
the x27 BSS seat) segfaulting at rc 139 at clean HEAD. lldb
forensics: k.hash_memo_grow faulted reading [x12] with x12 = a
small int; a git bisect over the 140-revision window (ffd1a97,
the probe's last green, to HEAD) named c61f27f first bad — but
the free-list theory was the bisect's CONFOUND (c61f27f is also
where the run stamp stopped being pointer-shaped): THE ROOT,
found against the wasm twin's keep law (`keep = stamp != 0 &&
(stamp == run || color == grey)` — the entry's word0 is the RUN
STAMP, an integer), is that the arm64 grow parked `x12 = [x6]`
— THE STAMP VALUE — as the old entry's address, then copied
[x12+0..24]; the amd64 twin parks r11 = rsi (the entry ADDRESS,
a mov) and never had the bug. One word cures it (mov x12, x6):
native65 prints `hash ok` rc 42 on the mac host and BOTH linux
roads; native66's cycle panic intact. The wrong-park was LIVE
from the seat's birth (ffd1a97) — the stamp just happened to be
pointer-shaped until c61f27f's era made it a small int, and the
smoke's leg had never been reached in between.

The ret-seats trio's docker exec-proof found EVERY isel-built ELF
image segfaulting at start — pre-existing at HEAD, invisible
because the smoke (not a gate leg) rotted silently red at its own
leg 1 before any image could run. THREE cures landed with the
batch: **(1) the SIB twin** — `mn_mov_mr_r` with base=rsp(r12)
emitted no SIB byte (ModRM rm=100 means SIB follows), so the
entry stub's [rsp] stores ate the next instruction's bytes as the
SIB and wrote through (rax,rcx,2) — every amd64 image died at the
sigaction zero-fill; **(2) the sigaction number** — arm64's
k.sigaction rode syscall 139 (pwrite64 in the asm-generic table);
rt_sigaction is 134, so the trap handler never installed and the
first SIGILL died uncaught (strace: the first syscall after
execve was rt_sigreturn); **(3) the smoke's own rot** —
zz_native_demo's four bare-int vec_of literals inferred i32
against u32 lane fields (the u32 widening of b9e7701), and the
mac image size pin moved 32768 → 49152 (W.weak's rt rows +
N1.d1's symtab tail; the exec still proves 42). After the cures:
exit-only, ret_row_box_test, and weak_none_aggregate_test run
CORRECT under linux/arm64; exit-only and ret_row_box under
linux/amd64; the mac road never regressed. THE THREE STANDING
REDS the same proof registered:

- [x] **the amd64 weak-elem defect — CLOSED same session** (the
  IR dump was the in-repo instrument the forensics needed):
  Vec.push stores `k.wretain(elem)`'s RETURN into the elem slot
  (the retain's result is a moved value), and amd64's wretain
  ZERO ARM was a BARE RET — stale RAX (the previous call's
  return, a heap pointer) rode into the slot and every null elem
  read Some. The fix mirrors k.retain's own zero law (mov eax,0;
  ret — pinned in v5's weak-family row); the arm64 twin returns
  x0 = the arg, correct by its own form. After the cure the full
  weak_none_aggregate fixture runs its six golden rows CORRECT
  on linux/amd64 (mac/arm64/wasm unchanged).
- [x] **the smoke's isel-image legs red past wtprobe — CLOSED
  same session**: the demo images already carried the RW bss
  segment; the fault was the SIB cure's own tail — once the
  entry stub's [rsp] stores were legal, all 51 isel-image exec
  legs went green, and the newly-reached probe-build legs found
  ONE more silent rot: tests/ir/native87.rho read ByteBuf's
  package-private `n` (predates W.0.3.0a; the smoke was its only
  runner and had been red long before) — migrated to the
  published len().
- [x] **rt.btw's walk crash — CLOSED same session, and refined
  to the amd64 half** (arm64's walk was green once the trap
  handler installed): TWO cures — (a) the stub zeroes rbp/x29
  before the entry fall (the PROCESS BASE FRAME — a
  deterministic chain end; arm64 had reached a null terminator
  by entry-register luck; the zero sits OUTSIDE the walkers
  guard — the walkerless fall-through path needs it as much as
  the jmp form); (b) THE ROOT, found by nop-bisect (a
  loop-bypassed binary exiting 101 proved the crash lived in the
  loop body): `mn_mov_r_mr` base=rbp/r13 emitted mod=00+rm=101 —
  RIP-RELATIVE — so the walk's `[r13]` fp read loaded
  `[rip+<the next instruction's bytes>]` and the fp cursor
  chased an image word off the stack (the SIB cure's sibling in
  the mod=00 escape family; mod=01 disp8=0 is the plain form).
  A code-span guard flew between the two and was WITHDRAWN:
  redundant once the disp0 cure landed, and its first-symbol
  bound rode the mac symtab layout wrong — the mac panicbt E2E
  resolved 0 frames under it. After the cures: panic fixtures
  exit 101 with the frame chain on BOTH ELF roads, and the mac
  panicbt resolves its full l11..main chain again; the smoke's
  cli9 legs green.
