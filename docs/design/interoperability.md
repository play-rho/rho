# Interoperability — native C ABI, WASI, and Wasm components

**Status**: integration RFC for D2 / W.ffi-native. Native C ABI is a 0.4.0
release blocker; the detailed rules below become normative only when the
corresponding spec and acceptance rows land. Existing extern behavior does
not change by implication.

## Three boundaries, three contracts

| Boundary | Purpose | Compatibility rule |
| --- | --- | --- |
| Native C ABI | Native libraries, operating systems, callbacks, and embedding rho in existing processes | Published C layouts, symbols, signatures, and ownership are stable after 0.4.0 |
| WASI | Standardized system/host capabilities for Wasm | Existing preview1 imports remain supported; newer interfaces are additive |
| Wasm Component Model / WIT | High-level component types, resources, and generated host/guest bindings | Existing WASI and pure-export faces keep working; components add a new target surface |

A high-level component interface must not silently redefine the meaning
of the existing two-segment extern. Native C, WASI, and WIT may share
generated declarations, but each owns an explicit target mapping.

## Native C ABI release floor

### Data and layout

- fixed-width C scalar and pointer-sized types;
- nullable versus non-null pointers;
- `#[repr(C)]` layout, alignment, padding, and target endianness;
- C enums and fixed-size rows;
- explicit C-string and buffer representation, including length;
- function pointers and callback signatures;
- named refusal for every unsupported C shape.

A rho string is not implicitly a NUL-terminated C string. A pointer does
not implicitly carry a length. C ownership and lifetime are unsafe
boundary contracts until a safe wrapper establishes them.

### Calls and symbols

- `extern "C"` imports;
- stable C-symbol exports from rho;
- static and dynamic linking;
- callbacks, including reentrancy rules;
- C variadic calls where required by supported platform APIs;
- calling-convention and symbol-visibility rules per target;
- dlopen/dlsym/dlclose where the platform provides dynamic loading;
- no panic, unwinding, or rho exception crossing the C boundary.

The existing `--export` behavior remains compatible. New export/header
flags are additive and leave flag-free builds unchanged. Any new source
grammar is registered in `spec/syntax.md` §9 before implementation.

### Linking and packages

The package/build model records headers, library search paths, objects,
static/dynamic libraries, linker flags, pkg-config data, and cross-sysroot
inputs. External C toolchains and libraries are declared inputs to the
reproducible-build contract. Lockfiles carry the versions and checksums
needed to reconstruct a hermetic build where the target supports one.

Binding generation is the default path for nontrivial libraries. Handwritten
bindings remain possible, but layout and signature tests compare them with
a C compiler rather than trusting duplicated constants.

### Runtime and ownership

Every public wrapper documents:

- who allocates and who releases;
- which allocator pair must be used;
- whether C may retain a pointer after the call;
- callback lifetime and reentrancy;
- thread transfer and synchronization;
- runtime initialization and shutdown for exported libraries;
- memory/fuel limits imposed by an embedding host.

Safe rho's zero-UB promise stops at arbitrary external C behavior. The
safe wrapper is responsible for validating the boundary; a defect in
external C is never reclassified as a safe-rho guarantee.

## Required vertical proofs

1. Call libsystem's `strlen` and a project-built C helper on mac and linux.
2. Call a real library such as SQLite or zlib, including error and buffer
   ownership paths.
3. Export a rho dynamic library and call it from a C compiler-produced
   executable.
4. Call the same exported ABI from Rust or Go through its ordinary C
   interoperability path.
5. Exercise a C callback into rho, including reentrancy and panic refusal.
6. Cross-check C layout and callbacks with sanitizers where the host
   supports them, on every claimed target tier.
7. Generate a C header/bindings and prove that existing builds remain
   byte-reproducible under the same declared inputs.

## Implementation slices

D2 owns the registration; each slice lands with both compilers' required
language parity and the native targets named by its acceptance:

- **D2a** — C types, `repr(C)` completion, layout witnesses, and refusals;
- **D2b** — imports, symbol resolution, static/dynamic linking, and the
  initial `strlen`/C-helper fixtures. CUT 1 LANDED (mac lane,
  2026-11-14): `extern "C"` declares the import (the scalar seat
  class — spec.md §1.6's C-selector law), the arm64 mac isel
  routes the call through a 12-byte stub, and the Mach-O writer
  pairs each stub with a dyld-bound GOT slot (`__DATA` page,
  LC_LOAD_DYLIB libSystem, the classical LC_DYLD_INFO_ONLY bind
  stream with `_`-prefixed symbols, an undefined-symbol row per
  import, MH_NOUNDEFS cleared — the extern-free image stays
  byte-identical). E2E: getpid/abs through libSystem
  (tests/ir/native115.rho; the smoke's mac leg). CUT 2 LANDED
  (same day): the pointer seats — `intrinsics.native.data_ptr`
  (type-system §19.2's one non-fact entry, the mac road's own
  mint, unsafe-gated) hands the buffer's data pointer to the
  call; strlen over an explicit NUL-terminated buffer runs E2E
  (native115's third row). CUT 3 LANDED (same day): the C-compiled helper dylib —
  `--dylib=<path>` (repeatable, flag order; each path a declared
  build input), the compiler's own export-trie reader
  (backends/native/exports.rho — the first library exporting a
  symbol owns it, libSystem last), one LC_LOAD_DYLIB per row,
  per-symbol ordinals in the bind stream and the undefined
  rows. E2E: rho_helper_add/scale through a clang-compiled
  dylib beside libSystem's getpid (tests/ir/native116.rho +
  native116_helper.c; the smoke's leg compiles the helper); the
  battery pins the trie reader and the ordinal law on a
  synthetic dylib. CUT 4 LANDED (2026-11-16): THE STATIC-LINK
  READER — the compiler reads an ar ARCHIVE the host toolchain
  produces: the BSD container (member headers, `#1/<n>` long
  names, the ragged-tail and GNU-stub refusals), the ranlib
  __.SYMDEF family (entries {name-offset, member-header-offset}
  in both widths, the string table), and the Mach-O OBJECT
  (section table, nlist symbols, per-section relocation rows
  with the arm64 info-word fields; the extern symnum validated,
  the scattered flavor refused). Probe-pinned against this
  host's clang/ar; the battery pins the same laws on synthetic
  bytes and the smoke's live leg walks a freshly compiled
  archive (zz_static_probe.rho + tests/ir/native129_stat1/2.c).
  The reader is pure and additive. CUTS 5–9B LANDED
  (2026-11-17/18, sessions 169): the static WRITER whole — the
  relocation engine (branch26/page21/pageoff12/unsigned + the
  nlist resolver, the range law), selection + placement (the
  pull/no-pull/duplicate/first-row laws, the segment seat), the
  prebound GOT (plan_got's first-reference band, the
  slot-addressed GOT_LOAD patches), the image bands
  (build_bands' patched bands + the band-base law), and the
  merge E2E — `--static=<archive>` beside the dyld binds: the
  two-run law (size at a page-multiple base, place at the
  writer's answered bases), the miss-fallback law (an extern
  the archive lacks falls back to the dyld lane), the __LD drop
  law, and the PIE rebase law (the classic rebase stream in
  LC_DYLD_INFO_ONLY, one pointer cell per prebound slot + the
  band's own GOT slots, ld's own do-opcode). E2E: the smoke's
  static leg (clang+ar archive, native130.rho, ASLR live).
  CUT 10 LANDED (2026-11-18): THE UNSIGNED REBASE ROW — a
  width-8 UNSIGNED row's patched word holds an absolute seat
  and rides dyld's rebase stream exactly as the prebound slots
  (probe-pinned against ld's own bytes; narrower UNSIGNED rows
  are constants); a __TEXT absolute refuses by name (dyld
  cannot slide an r-x page). The row's first exec flight
  found and healed TWO latent defects: the __sdat seat now
  rides the GOT page's TAIL (the old page-past seat left
  __LINKEDIT unaligned — the kernel SIGKILLed the first
  non-empty-band image; a band past the tail refuses by
  name), and resolve_syms' N_VALUE LAW (n_value is the
  object's own address space, the section's addr rides under
  it — text fixtures had passed by coincidence). CUT 11 LANDED
  (same day): MULTIPLE --static CONTAINERS — the container
  concat (bytes concatenated, offsets re-based; the order law
  = ld's first-row answer, the duplicate law refuses a later
  pulled member's collision, an unindexed container refuses by
  name). E2E: two C containers, both orders, ASLR live. CLOSED
  with D2-LNX cut 4 (2026-11-21): the ELF static-link reader +
  the static merge E2E under docker arm64;
- **D2c** — rho exports, runtime initialization, generated headers, and a
  C consumer. CUT 1 LANDED (2026-11-14): the dylib artifact —
  `--target=darwin/arm64-dylib` over `--export` rows (the export trie written
  round-trip against the D2b reader, the partitioned symbol table,
  LC_ID_DYLIB; a C consumer's dlopen E2E — tests/ir/native117.rho). CUT 2
  LANDED (2026-11-15): THE RUNTIME INITIALIZATION SEAT — the module head IS
  the initializer on the dylib road: dyld runs it from
  `__TEXT,__init_offsets` (the host toolchain's modern format — one u32,
  TEXT-relative, section type 0x16; probe-pinned against a clang
  constructor dylib) at load, BEFORE any export can resolve. The
  initializer establishes the heap window (the shared
  `mn_window_establish` emission — the exec stub's own sequence), parks
  the base in a forced `__DATA` page's slot-0 cell (zeros in the file,
  filled at load — inside the signature's hashed band), and runs the
  pool copy + the gcell/walker fills; it restores the consumer's
  x27/x30 pair whole (the AAPCS64 callee-saved law) and returns. Every
  export's C symbol is a 24-byte THUNK (park x27/x30; adrp+ldr the cell
  — a PRE-ZEROED pair the writer patches against the final vm seats,
  the D2b stub law; bl the fn; restore; ret): the consumer's own x27
  survives the call, and any THREAD may call (the base reload is
  per-call, not per-load — the documented single-threaded allocator
  notwithstanding, which stays the law until the native threads row).
  SHUTDOWN is the process-exit law: the library's heap lives to
  process exit; a consumer must not dlclose while any rho value
  outlives the call (the ownership/teardown question is D2d's row).
  Panics in a dylib export terminate the host process (the trap
  seats' defined death); the backtrace handler deliberately does NOT
  install from a library (re-seating the process's signal handlers
  is D2d's panic-boundary row). E2E: exports that USE the runtime —
  the allocator + walker tables (a Vec sum), the fmt builder + pool
  (a formatted length), a pool literal (tests/ir/native118.rho +
  native118_consumer.c; the smoke's mac leg, codesign clean, the
  init_offsets u32 pinned against __text's own offset). The battery
  pins the section, the cell page, and the exact patch words;
  refusals by name for a missing cell seat or a thunk/export count
  mismatch. The exec and extern roads rebuild byte-identical
  (verified at the same output paths). CLOSED as the window
  flew on: the generated header (CUT 3 below, 2026-11-15),
  externs INSIDE the dylib (CUT 4, 2026-11-15), the linux
  rows (D2-LNX cuts 2-3, 2026-11-20 — the .so artifact, the
  load-time binding, the header's ELF twin);
  CUT 3 LANDED (2026-11-15): THE GENERATED HEADER — every dylib
  build writes `<stem>.h` beside the artifact (a declared build
  output; a refused build leaves no orphan): one C prototype per
  export, TYPES ONLY (IrParam carries no names; a no-arg fn is C's
  strict `(void)` form), the include guard derived from the
  install name (non-alnum folds to `_`, deterministic), and the
  runtime contract stated where the consumer reads it — the
  initializer runs at load (no init call exists), the heap lives
  to process exit (no dlclose under live values), a panic
  terminates the process. The type map is the SCALAR SEAT alone
  (the numeric lanes → stdint, bool → stdbool, the two float
  widths); an export whose parameter or return leaves the class
  REFUSES BY NAME whole (a managed handle has no specified C
  shape in this cut — an honest refusal over a silent
  wrong-signature header). E2E: the smoke's consumer compiles
  `-include` the generated header (the compiler type-checks
  every call against the library's own contract), and the
  non-scalar export's refusal is pinned with its name. CUT 4
  LANDED (2026-11-15): EXTERNS INSIDE THE DYLIB — a library that
  both imports and exports: ONE LC_DYLD_INFO_ONLY carries the
  bind stream AND the export trie (bind first, trie after; the
  extern-only road's 1-byte empty trie seat retired when the real
  trie rides), the --dylib rows and libSystem seat as
  LC_LOAD_DYLIBs beside LC_ID_DYLIB, the dysymtab's undefined
  slice is real, and the runtime-base cell moves to __DATA's slot
  n_ext (the externs' D2b slot law untouched; the patched
  adrp+str/ldr PAIRS carry the slot's lo12 in imm12 — the same
  patch shape the stub pairs ride). The --dylib rows resolve once
  above the branch fork (the ffi_stub scan is name-keyed,
  position-independent) and serve the dylib road AND the exec
  road's writer seat alike. E2E: native119 — an export answering
  through BOTH imports (a clang-compiled helper dylib pulled in
  transitively at dlopen + libSystem's getpid guard), the
  generated header seating the consumer, codesign clean; the
  battery pins the merged command, the chain (trie at the bind's
  end), and the cell-slot patch words; the exec and pure-dylib
  roads rebuild byte-identical. CLOSED with D2-LNX cut 3b
  (2026-11-20): the generated header's ELF twin;
- **D2d** — callbacks, variadics, dynamic loading, ownership, and panic
  boundaries. CUT 1 LANDED (2026-11-18): THE PANIC BOUNDARY — a
  panic inside a dylib export is the trap seats' defined death
  (the text + backtrace print from the library's own runtime,
  no handler installs; the smoke's leg 5: native131 + its
  consumer — rc=101 deterministic, the export named in the
  trace, nothing crosses back). CUT 2 LANDED (2026-11-18): THE
  BOUNDED RESOLVER — the backtrace walk's hit rule refused its
  upper bound (any frame above the image borrowed the LAST
  row's name with a phantom offset), and the export thunk's
  band carried no row at all; the symtab now seats a synthetic
  END row (the text extent's own end — a hit there is foreign
  and prints ??) plus the thunk rows (pre-zeroed deltas the
  driver patches at the band's base), ISA-uniform on every
  native road. CUT 5 LANDED (2026-11-21, D2-LNX): THE C
  VARIADIC TAIL, caller side — the extern "C" annotation's
  LAST parameter is `...` (spec.md §1.6's law), the call's
  extras cross as C scalars by the same whitelist, and the
  extras ride the PLATFORM's own variadic classification
  (aarch64-linux the PCS's unified classes — the call path's
  ordinary seating needs nothing new; x86-64 the SysV seats
  with AL = the count of vector registers used, `mov al,imm8`
  immediately before the call). The mac road refuses the tail
  by name in the cut's first flight — LANDED WHOLE 2026-11-21
  (D2d's mac variadic row): Darwin's PCS STACKS the tail, and
  the caller-side seating rides the call window's OWN stack band
  — every extra an 8-byte [sp] slot in ONE CONTIGUOUS band with
  any register-overflow named args (the callee's va_start reads
  the band from the caller's sp in order, the empirical clang
  probe; `ffi_va_named_of` counts the named runes and the walk
  routes the extras to the band). The mac E2E runs on the HOST
  (native148: printf's mixed tails, byte-identical output to the
  ELF roads, rc=0); the band's shape rides battery_macho's
  direct-isel row (sub sp,#16 + str x11,[sp] pinned). Every
  other fn-type seat refuses `...` by name at check in both
  compilers; the wasm road refuses the extern "C" DECL even
  uncalled (the decl-level door — a boot/self divergence the
  cut's coverage sweep healed). The raw-syscall exit never
  runs libc's atexit flush (a law of the road, the C `_exit`
  twin — a gcc-compiled C probe drops the same bytes); the
  fixture's fflush(0) is the deterministic stdout tail.
  CUT 3 LANDED (2026-11-21, session 178): THE CALLBACK SEAT,
  exec roads — `intrinsics.native.fn_sym(f)` (the `data_ptr`
  twin): ONE argument, a bare fn path to a plain top-level fn
  (never a closure or a generic) whose params and result are
  ALL C-lane scalars by the annotation's own whitelist; the
  result is `ptr[u8]` — the fn's CODE ADDRESS, crossed to C as
  any pointer. THE CALLEE-SAVED BASE LAW (why the exec roads
  need no thunk): the arm64 roads pin the runtime window base
  in x27 at startup — x19-x28 are CALLEE-SAVED by the PCS, so
  the C callee chain (qsort into the comparator) preserves
  the rho caller's x27 whole; the amd64 roads keep no base
  register — both roads hand C the fn's OWN entry, through the
  IR's own `SymAddr` op (distinct from the fn-value `FnRef`
  BY LAW: the native tramp pass rewrites every FnRef onto the
  k.fnt$ box-convention trampolines, and a C caller hands C
  args — the first flight's crash taught the distinction); the
  op is its own LIVE EDGE in every reach walk (THE PRUNING
  LAW: the fn is never called from rho, the mint alone keeps
  it on the module's fn surface). THE DYLIB-CALLBACK ROW
  LANDED (2026-11-21, session 180): the dylib road no longer
  refuses the mint — the DRIVER'S IR SCAN collects every
  SymAddr and the BAND BUILDER seats a CALLBACK THUNK per
  minted fn (the export band's own shape: the park + the
  base-cell reload + the bl, appended after the export rows;
  a name an export row already owns rides that row's thunk),
  and THE MINT RE-POINT rewrites the minted far-pair AT THE
  THUNK (the isel emitted it against the fn's label — the
  band's base is known to the builder alone; the scan matches
  the mac ADRP+ADD far pair, the ELF single ADR — its ±1MiB
  law refuses by name — and the amd64 lea r10 rel32, each by
  opcode mask plus the EXACT resolved target). THE EXPORT
  SIGNATURE SEAT widened with it: ptr[T] params now export
  (the driver checks each export against the CHECK graph's
  c_lane_seat_ok — the managed struct still refuses by name;
  the IR lane alone cannot tell a ptr from a struct
  reference), the header spelling "void *" and the Rust twin
  "*mut core::ffi::c_void". The wasm road refuses the whole
  native table (§19.2).
  E2E: native149 — libc qsort sorts through the rho
  comparator, rc=0 on the mac road (codesign'd) and BOTH ELF
  roads under docker; the battery pins the lea/far-pair
  bytes, the pruning law, determinism, and the refusals by
  name. THE DYLIB TWIN: native152 — the exported rho_sort
  hands its comparator to libc qsort through fn_sym INSIDE
  the dylib; the comparator's body touches the window (a Vec
  allocation per comparison) so a mint that skipped the
  thunk dies in C's entry; the C consumer asserts the exact
  sorted bytes (the smoke's leg 7, the mac host). Panic inside the callback rides D2d cut 1's boundary
  unchanged (the trap seats' death, nothing crosses back); C
  RETAINING the code pointer past the call is lawful (code is
  immortal — the address stays valid for the process lifetime;
  W.0.4.0h row 7's own pin); C retaining a DATA pointer past
  the call stays the unsafe window (the buffer may release —
  the documented boundary, row 7's second pin);
- **D2e** — package/link metadata, binding generation, cross
  compilation, and dependency locking. REGISTERED docs-first
  (2026-11-21) as three cuts over the seats that already ride
  the landed lanes (the generated header beside every artifact,
  the --dylib/--static rows, the --target matrix the docker
  smokes already cross-build, rho-pkg's lock verb):
  CUT 1 LANDED (2026-11-21, session 179's fifth arc): LINK
  METADATA — the artifact-side package row: a `<stem>.pc`-shaped
  metadata file rides BESIDE every generated header (one seat,
  dylib_header_beside's own call): the soname (the name the
  consumer's DT_NEEDED/LC_LOAD_DYLIB carries), the export list
  SORTED (byte-wise, the str_lt law — cross-checkable against
  the .h), and the toolchain's own version. The empty-install-
  name road keeps a whole-name stem (the mac default artifact
  names ride their own file name). rho-pkg's manifest
  consumption of the row rides cut 3's locking arc (the --dylib
  derivation), registered there.
  CUT 2 LANDED (2026-11-21, session 179's sixth arc): BINDING
  GENERATION — the generated C header's Rust twin: a
  `<stem>.rs` module rides beside the .h and .pc (one seat,
  dylib_header_beside's own call) — the #[link] extern "C"
  block whose link name is the .pc's own name row, the fn row
  authoritative for signatures (the IR's Rust type map; params
  ride `_` — the IR carries no names, the signature is the
  seat). The consumer proof: the smoke's leg 4b compiles a
  consumer that include!'s the generated module and calls both
  exports against the artifact ("generated binding ok").
  CUT 3 — CROSS COMPILATION + LOCKING: the target matrix rows
  formalized (each host builds every target the roads seat —
  the docker smokes' own law; LANDED 2026-11-21 as gate leg
  2m: the two standalone smokes, capped, docker-less hosts
  riding the SKIP rows), and the lockfile's native rows (the
  dep's path or soname + checksum — the hermetic-reconstruction
  claim's own seat; rho-pkg's manifest consumption of the .pc
  row rides here too — LANDED 2026-11-21, the .pc-locking arc,
  below). THE LOCKING ARC: rho.toml gains a `[native]` section —
  `name = { dylib = "path" }` (the library file itself; system
  libraries) or `name = { pc = "path.pc" }` (rho's generated
  metadata — THE SONAME ROW DERIVES the library beside the .pc,
  the --dylib derivation); native files are referenced in
  place, never vendored or fetched (the no-network law). `rho
  pkg lock` writes `[[native]]` rows (name, source as written,
  soname, sha256 over the content bytes — the `shasum -a 256`
  shape, cross-checkable — and size), sorted by name,
  deterministic. `rho pkg build --target=native-*` resolves the
  manifest's rows (absolute, realpath'd; a CLI --dylib row
  wins the dedup) and threads them through boot's delegation —
  the boot CLI's own `--dylib=` flag (repeatable, order-kept;
  refused by name on the wasm road and on every non-build
  verb), forwarded as DYLIB rows on the selfcli channel. THE
  HERMETIC LAW: every locked [[native]] row re-resolves and
  re-hashes at build — a moved, changed, or lying library
  refuses by name (exit 2, "digest mismatch"); a [native]-row
  manifest on a wasm-target build refuses by name ("rides
  --target=native-*"); the package discipline (vendor/)
  never mistakes a [[native]] row for a package. Witnesses:
  pkgtest's native_manifest/native_lock_rows/native_build_rows
  (round-trip, sorted law, eight refusal rows, the system-
  sha256 cross-check, determinism, the digest moves with
  content, the CLI laws), the dylib smoke's leg 6 (the
  artifact's own .pc consumed by a package through `rho pkg
  build`, the exec answering, the corrupted library refusing
  the next build by name);
- **D2f** — the real-library vertical proof, sanitizers, release
  documentation, and the compatibility matrix. CUT 1 LANDED
  (2026-11-21, session 179): THE REAL-LIBRARY ROW, first proof —
  zlib itself, both ELF roads under docker: alpine's own
  /lib/libz.so.1 (a GNU-HASH-ONLY .so — the dep reader learned
  DT_GNU_HASH, the 5381/33 lookup with the bucket/chain walk;
  the SysV DT_HASH nchain walk stays for the rho-built .so's,
  the reader refuses nothing that exports its wants) rides the
  `--dylib` row by FILE PATH (the build reads the SONAME + the
  export table; the runtime binds DT_NEEDED libz.so.1 from the
  container), and the fixture calls `compress2` + `uncompress`
  through the extern "C" lane — a 300-byte pattern compressed
  and decompressed back, byte-compared, rc=0. The uLongf*
  out-params ride a byte buffer reinterpreted as ptr[u64] (the
  address mint's own law: only buffers have addresses in safe
  rho — the C side writes the length cell, the read comes back
  through intrinsics.core.load). The mac road's system-libz row
  is REGISTERED (zlib is not in libSystem's public symbol
  surface on modern macOS — the mac system-dylib dep row, its
  own later cut). THE ROW'S DESIGN, registered docs-first with
  the landing (2026-11-21, session 180's third arc): modern
  macOS seats its system libraries in the dyld shared cache
  alone — /usr/lib/libz.1.dylib has NO on-disk file (a dangling
  symlink), so the trie-reading --dylib row cannot apply. THE
  LAW: libSystem's own bind is ALREADY a by-name fallback with
  no probe (the implicit last ordinal answers every unowned
  extern "C" symbol — a miss dies at dyld load, the C lane's
  standing contract); the --system-dylib=<load-path> row
  GENERALIZES that fallback to a NAMED library — an
  LC_LOAD_DYLIB row for the path verbatim, every extern no
  earlier --dylib row owns binds at its ordinal, no file read
  (deterministic, cache-friendly). The miss story is dyld's
  own load refusal — identical to a misspelled libSystem
  symbol today. Witnesses: the smoke's dlnx n150 legs (the
  libz extracted from each road's container at smoke time), the
  battery's synthetic GNU-hash fixture rows (the hit, the
  named miss refusal, the SONAME, the consumer image's
  DT_NEEDED string); the mac row's own E2E rides the dylib
  smoke's system-libz leg (compress2 through the by-name row on
  the host).
  CUT 2 LANDED (2026-11-21, session 179's second wind): THE
  RUST CONSUMER — the same rho-compiled dylib the C consumer
  dlopens, linked through Rust's ORDINARY C interoperability
  path (the `#[link]` extern "C" block + rustc's -L/-l,
  LINK-TIME binding against the export trie). THE ROW'S FIND:
  LD is stricter than dyld — the artifact's LC_FUNCTION_STARTS
  blob sat OUTSIDE the __LINKEDIT segment (the module's le_off,
  before the dylib road's data page moved the segment start)
  and dyld's dlopen accepted what LD refused ("LINKEDIT
  overlap of start of LINKEDIT and function starts"); the seat
  now rides at symoff - 8 on every road (the exec roads' bytes
  unchanged — their symoff IS le_off + 8; battery_macho's 31
  byte-pin rows green through the move, the containment law
  pinned in battery_macho_dylib). LD's SECOND stricter law rode
  the same flight: the exports TRIE sits 8-ALIGNED in the
  linkedit (the install name's length shifts the strtab and
  with it the chain — the seats pad, the gap bytes zero).
  Witnesses: the dylib smoke's leg 4b (rustc compiles the
  consumer against the artifact, "rust consumer ok" rc=0), the
  containment row, the full 12-leg smoke green.

  CUT 3 LANDED (2026-11-21, session 181): THE SANITIZER ROW —
  and the ABI defect it was born to catch. The row's law is
  item 6 above: both standing consumers (the plain export lane
  and the callback lane) re-compiled under the host
  toolchain's own instruments — ASan + UBSan, the latter
  unrecoverable so a row fails, not prints — run against the
  SAME artifacts (the smoke's leg 9). THE FIND, a REAL ABI
  defect the row exposed on its first flight: the dylib
  thunk parked x27/x30 alone, but the module's kernel bodies
  treat x19-x28 as the runtime window's own file (the exec
  roads' callee-saved base law, where rho owns the process
  whole) — a callback whose body touches the allocator BURNED
  x19/x20 without saving them (measured live, no sanitizer
  needed: a C harness reading the callee-saved file across one
  comparator call watched x19 become window+0x10548). A plain
  C host that keeps no callee-saved state across the call
  never noticed; an ASan-instrumented host does — its qsort
  and main frames ride x19/x20, the comparator corrupted them
  silently, and the sort read zeros (the bisect ladder:
  window-free comparator clean, plain internal call clean,
  Vec.default alone sufficient — the allocator path is the
  carrier; the pure-C control dylib clean — not an ASan
  artifact but rho's). THE HEAL: the thunk now parks the
  COMPLETE AAPCS64 callee-saved set — x19-x28, x30 beside
  xzr, d8-d15 — ten stp pairs around the bl, the row growing
  44 -> 116 bytes, every export and callback row the same
  shape (the ABI law outranks the bytes; a dylib re-enters
  from foreign C by construction). The row's first fix flight
  carried its own lesson twice: the cbz's cold-lane distance
  and the unpark's mirror order (x30's pair pops BEFORE
  x27's — the park pushed it after) each healed the moment
  the disassembler answered. THE OPEN TWIN, CLOSED (the G6
  release cut's own row — the same no-sanitizer register
  harness, the amd64 .so seat): the answer was NO, and the
  question's verification exposed THREE latent defects on the
  amd64 .so road, every one healed in the same row. THE
  HARNESS (the dlnx smoke's register-harness leg:
  `tests/ir/native153.rho` + `native153_consumer.c`): a C
  consumer compiled by alpine's own gcc pins the SysV
  callee-saved INTEGER file (rbp, rbx, r12-r15 — every xmm is
  volatile on SysV; the Win64 xmm6-15 law is not this
  platform's) in ONE self-contained asm block around a call
  into the rho-built .so, the export's allocator work the
  same carrier the arm64 twin proved, the warm-up call
  outside the window running the lazy-init lane (compile law:
  -mno-red-zone — the block calls inside asm). THE FIRST
  DEFECT, at dlopen itself: the writer's amd64 CELL PATCHES
  wrote the head's disp32 AT the lea's first byte (an illegal
  instruction at the cellstore) and computed both patches'
  displacements without the coff base — the load-time road
  had worked BY ACCIDENT (the mis-pointed cell read the
  dynamic table's nonzero bytes, every thunk skipped the init
  lane). THE SECOND: the dlinit head returned at its own
  cell-store, so the statics and walker fills sat DEAD past
  the ret — the window's walker table stayed zero and the
  first RC-drop dispatch died at call *0. THE THIRD, the
  question's own answer: the thunk was a pure tail-jump and
  the kernel bodies burn rbx/rbp/r12-r15 as scratch (the exec
  roads' base law — rho owns the process whole THERE) — the
  harness measured rbx come back a window pointer and r12 a
  kernel-live 0x80. THE HEALS: the patches seat the disp32
  fields with the coff-based displacements (the seats' own
  law: the head marker seats the insn base, the thunk P
  markers seat the field itself); the dlinit splits into
  head/tail with the FILLS RUNNING INSIDE the initializer
  (the arm64 head's own law, the amd64 twin) and every branch
  in the prologue rides the LABEL-RESOLVED rel32 forms — the
  two winfail branches AND the probe's pair (the old
  hand-pinned rel8s were two more traps of the widening
  class: the absent path landed 2 bytes into the widened jmp,
  the present path 8 bytes short of the cellstore — the
  dlopen road's ctor never noticed because its own absent
  path reached the cellstore by fall-through); the cold lane
  (a zeroed cell, the thunk's mid-call self-init through the
  present probe) is flight-proven by its own repro; the thunk
  parks the integer file around a CALL through to the body
  (the 16-grid pad push, the mirror unpark, ret to the C
  caller's own address — the row grows 23 -> 46 bytes). The
  fixed-window mmap, the probe, and the exec roads are
  untouched (battery_native 36/36 — the exec byte law holds).
  Witnesses: the register harness clean across the file
  (regs ok, the burn sums exact), the FULL dlnx smoke green
  on both ELF roads (the loader lanes, the load-time binding,
  the variadic tail, the callback seat, libz, and the new
  leg), battery_elf_dyn 18/18 (the re-seated thunk-band and
  cellstore-patch pins), battery_macho_dylib 10/10, the seed
  canary byte-identical (the wasm road never reads the band),
  fmt fixpoint.

No slice claims the whole C lane until all six hold. D2 is
release-blocking under `docs/evolution.md`; an unfinished slice delays or
narrows the release claim rather than silently moving native interop to a
later version.

## Wasm component integration

The component lane needs generated bindings for strings, arrays/records,
variants, options/results, resources, and errors. Host imports declare
capabilities; filesystem, network, clock, and randomness are not ambient
merely because a host could provide them.

Component support is additive to the existing WASI and pure-export faces.
A browser or server host should not need to stub unrelated WASI imports
for a pure component. The release example must use generated host/guest
bindings and define instance state, panic translation, memory limits, and
cancellation behavior.
