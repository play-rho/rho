# The module boundary: exports, imports and WASI

What a compiled module exports, what it imports, and how hosts run it —
the ABI law a host codes against: the project-to-module flattening, the
`pub fn` export surface and its boundary value set, the `rho_abi` section,
the import table's reachability walk, the build and run reports, the host
clock, and the browser and native recipes. The language-side rules (the
import spellings, the dependency tables, `pub` as the module surface) are
`spec/reference/modules.md`'s subject; this page is the boundary's own.
The versioning law for the `rho_abi` section lives in `spec/versions.md`.

A compiled rho module is one standard WebAssembly module with linear memory. It
interacts with the world through exactly two channels: the WASI preview1 calls
its own shape requires, and the `pub fn` exports (with their typed boundary) a
host calls. Nothing else crosses: no rho-specific import is required to load or
run a default-built module, and a host that understands wasm plus the handful of
WASI calls the import section names understands the whole module.

### From project to module

Inside a project — the manifest, the root file, the imported files and the
dependencies (`spec/reference/modules.md`) — the compiler flattens every reachable file into one module.
The declared std dependency rides the same law: `import "std/json";` routes into
the installed `@play-rho/std` package's source root like any declared dependency's,
and its units flatten
in like any other import — nothing std-specific survives into the module.
`pub` marks an item as its module's surface — visible to importers, listed by
`rho doc` — in every file, on a function, a struct, an enum, a trait or a
constant alike. In the root file of a program or library build, `pub fn`
additionally exports to the host — unless the module opts into explicit mode
with `#[export]`, which replaces that rule for the whole module (below):

- A root `main` becomes two exports: `main` itself, and `_start`, a
  WASI-command wrapper that calls `main` and relays a status-returning `main`'s
  result through `proc_exit`, truncated to the low byte — the exit status a
  POSIX process would carry. A `main -> unit` returns without calling
  `proc_exit`, which an engine reads as success.
- Every **root-file** `pub fn` becomes an export under its own name, its
  signature restricted to the boundary value set:
  - the scalars, plus `string`, `Bytes` and `Array[byte]`, which cross as
    pointer and length through the module's exported
    `rho_abi_alloc`/`rho_abi_free`;
  - the typed scalar arrays `Array[i32]`, `Array[i64]`, `Array[f32]`,
    `Array[f64]`, `Array[bool]` and `Array[char]`, which cross by copy under
    the same contract — the same 24-byte array object the module's own arrays
    use, len/cap in elements, the data buffer at the kind's slot width (4-byte
    word slots for i32/f32/bool/char, 8-byte slots for i64/f64), each element
    kind its own boundary kind code. Under the generated glue's `[web.views]`
    opt-in — the byte kinds' own view configuration, per export and per value
    — a typed-array result crosses as a zero-copy view instead: the exact
    typed class over the payload region (`Int32Array`, `BigInt64Array`,
    `Float32Array`, `Float64Array`, `Uint32Array` for the code points; the
    data buffers are 8-byte aligned, so every slot width views legal), valid
    until a call that may grow memory and host-owned until the glue's
    `release(view)`. `Array[bool]` cannot cross as a view — JS has no boolean
    typed array, and a plain `boolean[]` cannot alias module memory — so it
    stays copy-only and the configuration refuses it by name;

  **The view-life law is the boundary's standing law, and growth is only one
  of the events that end an ordinary view.** A zero-copy view is valid until
  a call that may grow memory and is owned by the host until the glue's
  `release(view)` — read by the host as "until the next call into the
  module". The events that end an ordinary view's validity, every one named:
  linear memory growing (the `ArrayBuffer` detaches, `byteLength` reads 0);
  a buffer's block MOVING when an alias grows it inside the module (a
  `Bytes` the module keeps pushing to reallocates its payload, and the old
  region's bytes belong to someone else); and a freed block being REUSED by
  the next allocation of its class — `release(view)` frees the object, the
  allocator takes the block back, and the released view's memory then reads
  the new occupant, so a host that reads past `release` reads bytes it does
  not own. A module built with `fixed-memory` has removed the first class
  only; no view is durable for its sake. A host that must hold a buffer
  across calls takes the numeric handle's pin door — `pin()` answers the
  long-lived view over a buffer nothing can resize, move or free (the
  buffer law), in a build whose linear memory cannot detach it (`#[cfg(fixed-memory)]`,
  or the shared-memory build whose growth hands out a new buffer object and
  leaves every existing view live); in a plain growing-memory build `pin()`
  answers `NdError.NotPinnable`, naming the build flag (the design record's
  section 8, `spec/internals/numeric-surface.md`).
  - rho_abi v1's composite kinds `struct`, `enum`, `Option[T]` and
    `Result[T, E]`, which cross as the heap objects they already are, shaped
    by the section's own records through `rho_abi_alloc_obj`/`rho_abi_free`
    (the typed arrays cross nested inside them, a struct field included). A
    recursive composite — a struct or enum whose fields cycle back to it,
    directly or through other composites — stays outside too: a boundary
    record spells its shape inline (every field and payload slot with its
    absolute offset), so a cycle has no finite record to write, and the
    boundary walk refuses the type with the standard E0300/E0301 instead of
    recursing. A heap-element array (`Array[string]`), a `Map` or `Set`, a
    fn type, a trait object (`dyn Trait` crosses no host boundary in 0.1 —
    the export refusal names the supported types, so the `.d.ts` of such an
    export is never produced), a nested `Result` and an `Option[Option[T]]`
    stay outside, and anything richer is rejected at the build, naming the
    parameter.

  A `pub fn` in an imported file or a dependency stays internal: import it and
  reach it through the root's own exported API. The export role rides the root
  file alone — the file a host compiled for is the file whose API a host
  sees — while `pub` itself keeps its one surface meaning everywhere.

### The host boundary's own marker: `#[export]`

`pub` serves three audiences (importers, the wasm export set, the generated
`.d.ts`), and the host boundary gets its own marker so a module can serve the
first without serving the rest. The attribute grammar's export form rides an
item — a `pub fn`, a `pub` struct or a `pub` enum:

- `#[export]` on a `pub fn` exports it under its rho name.
- `#[export("jsName")]` renames the JS-facing export: the wasm export section,
  the `rho_abi` rows and the generated declarations carry the JS name verbatim,
  while the rho-side name stays the module's own call target (the IR and every
  call site keep it). The rename must spell a legal, unreserved JavaScript
  identifier.
- `#[export]` on a `pub` struct or enum exports the TYPE, so JavaScript can
  construct it: the section's type table carries the shape record (the same
  record a signature's composite value spells) even when no export's signature
  mentions the type, and the emitter roots the type's Drop hook so a
  host-built object releases through `rho_abi_free`.

A module with at least one `#[export]` is in **explicit mode**: only the
annotated items cross, and the unannotated `pub fn`s keep only their module
surface. A module with none keeps the default rule above — the root file's
`pub fn`s — so existing projects change nothing. `#[export]` on a non-pub
item is E0302 (only a pub item may cross), and two exports resolving to one
JavaScript name is E0303 naming both.

The **export closure** walks every type an export's signature reaches — a
parameter, a result, a field, an enum payload, an Option/Result inner, the
generic arguments, transitively — and exports it automatically: the closure's
own law, not a second annotation. Two refusals name the path
(`decode → Image.pixels → Slice[byte]`): a reached type that is not `pub`
(E0304 — the private-in-public law holds on the whole path, since the ABI
names and shapes it), and a reached type carrying a member that cannot cross
the host boundary — a closure or fn value, a trait object, a slice view, a
`Map`/`Set`, a weak reference, an array over heap values, a nested `Result`,
an `Option` inside an `Option`, an inline group, or a type reaching itself
(E0305, each with its shape's own workaround). `.d.ts` and `abi.json`
generate only after these pass. The language server shows the same
diagnostics while typing, with the fixes "add `#[export]` to 'T'" and
"make 'T' pub".

- Every module exports `memory` and the leak counter `__rho_live_objects`
  (`() -> i32`): a host's exit-time leak check is one call.
- Custom sections: a standard `name` section (module and function names, for
  engines' crash reports) and rho's `rho_abi` section — the record grammar
  of `spec/abi.md` chapter 2, its pair at `abiMajor.abiMinor` = 1.9 (the
  numbering restarted at 1.0 with the grammar; the additions since ride
  minors — 1.1 the panic-hook and variadic-exports records, 1.2 the VALUE
  alphabet's growth, 1.3 the link and core records, 1.4 the fn kind, 1.5
  the handle face, 1.6 the array-packed kind, 1.7 the docs and
  worker-exports records, 1.8 the async face's records, 1.9 the `dynamic`
  VALUE kind) —
  carrying the compiler version and the build id, every export's boundary
  signature (the composite kinds carry their shape records: name, size,
  type tag, fields and variants with absolute offsets, Option/Result their
  `offset`/`okOffset`/`errOffset` — recorded by the producer, read by a
  consumer, never recomputed; each value carries its source name),
  the `#[export]`-annotated types' table, the wasm feature set and the
  capability list, and the import surface (one entry per
  reachable `extern`); a library build adds the link record (its `$name`
  doors keyed by signature content hash, the callee and segment lists the
  consumer's link prunes from) and the core record (the `rho.core`
  registry names it loads against). The section is what the generated
  declarations and glue are derived from, and what lets a host reject
  a mismatched module (`RhoAbiMismatch`) instead of misreading its memory.
  The versioning law for this section lives in `spec/abi.md` chapter 1
  and `spec/versions.md`.

A library build — no `main` anywhere — exports its `pub fns` and those helpers
and nothing else: no `_start`, and no `proc_exit` (a library is not a program;
nothing runs by itself). What it imports is decided by the same reachability
walk as a program's, with the pub surface as the roots: a pure
library instantiates from the empty import object, and a pub fn that prints,
reads or calls a host extern brings exactly the import it needs (pinned in the
probe's parity leg: a printing pub fn carries `fd_write`, a clock-reading one
carries `rho_clock.*`); the table below states the walk.

Because every import — std included — resolves at compile time, a std-using
program is not a special case downstream: its import section names only the
WASI calls its own shape needs, and the same bytes run in every engine below
with the same output and exit status. `tools/wasi-interop.mjs` builds such a
program with the real CLI and pins it under `rho run --wasmtime`, plain
`wasmtime run`, node:wasi and the browser shim; the CLI suite pins the same
flow through `rho run`/`rho test --wasmtime` on std-importing sources.

### What a module imports

One reachability walk decides every row of the import table. The roots are
`main` for a program build and the root file's `pub fns` for a library build;
each import appears exactly when a reachable function needs it, and nothing
else ever enters the section. All of it is `wasi_snapshot_preview1` unless the
source declares otherwise:

| import | when |
|---|---|
| `proc_exit` | a program's `main` returns a status (`-> i32` or `-> i64`); the `_start` wrapper relays it. Never in a library build |
| `fd_write` | a reachable function prints (`print`/`println`/`eprint`/`eprintln`) — program or library alike |
| `fd_read` | a reachable function reads (`readLine()`) |
| `rho.oom` | **only** built `oom = "hook"` with allocation reachable — a non-standard, opt-in import |
| `rho_clock.*` | **only** a reachable clock extern — std/clock's pair (`monotonicMs`/`wallEpochMs`, spelled `clock.`-qualified when declared in an imported unit); hosts provide the pair or refuse the module naming it, the loud refusal every extern gives |
| `rho_env.*` | **only** a reachable program-environment extern — std/env's eight scalar reads (spelled `env.`-qualified when declared in an imported unit); hosts provide the group or refuse the module naming it, the loud refusal every extern gives |
| `(module, field)` per reachable `extern` | the source declared `extern "env" fn ...;` **and** a call reaches it — a dead extern contributes nothing; never WASI |

The same walk answers the edge cases, and the probe's parity leg pins each
shape by name: a program that imports std/clock but never calls it carries no
clock import at all; stdin and the clock together ride one module whose section
holds `fd_read`, `fd_write`, `proc_exit` and the clock pair; a `--lib` build
with a reachable clock extern keeps the clock import while `proc_exit` stays
gated off with the rest of the program surface.

The default out-of-memory report needs no import: the module fills its trap
record and traps, the way any other runtime failure reports. `oom = "hook"` is
the opt-in that trades that trap for a catchable host throw — and because it is
not a WASI call, a hook-built module runs only in-process: `rho run --wasmtime`
refuses it before any engine is spawned, and plain `wasmtime run` cannot load
it — its loader reports `unknown import: rho.oom has not been defined` (pinned
in the probe). The hook-built module imports `rho.oom` and nothing else in the
`rho` namespace; a default-built module imports nothing there, so no host ever
needs a `rho` import object unless it asked for the hook.

An `extern` declaration is not WASI: it rides the import section under the
(module, field) pair the source wrote (`extern "env" fn scale(...)` imports
`env.scale`), and the host supplies the function. A module with externs is
therefore not a plain WASI command — `wasmtime run module.wasm` refuses it
(`unknown import`) — and the same module still runs everywhere with no special
machinery: any host that merges `{env: {scale: ...}}` into its import object
(node:wasi, a browser shim, a custom embedder) gets the callback round trip.

### The build report (`rho build --report`)

`rho build --report` answers "why is my module this large, and what does it
carry" with one measurement pass over the emitted module — never a model of
it. A summary line carries the module's total bytes, the code section's
total with its body count, and the data section's total; then the string
pool's distinct literals and their bytes, the imports in section order, the
reachable externs beside the dropped ones, and the names the tree-shaking
removed. The body list follows the code section's own order — the
demand-included runtime helpers first (`rt` lines), then the kept user
functions in IR declaration order (`fn` lines), then the `_start` wrapper —
and every `fn` line carries the chain of reasons the tree-shaking kept it:
the root step is `main (program entry)` or `<name> (export)`, and each
further step names the discovering edge — `helper (called by main)`,
`body (closure in helper)`, `impl (vtable in caller)` — the reachability
walk's first-discovery path, root first, ending at the function's own
direct reason. A multi-file build closes with a per-unit split resolved
from the declarations' composite-source offsets: each source file's own
kept bodies and bytes (the root file's paths as given, the imports'
lexically joined); runtime helpers are the runtime's own code and are not
attributed to units.

`--report=<file>` writes the same text to the file (`-` and the bare
`--report` both mean stdout); the text is machine-stable — every fact sits
on a line with a fixed prefix (`fn `, `rt `, `unit `), and the
per-function weights are the code section's own entry sizes (the body's
LEB size prefix plus the encoded body), so the entries plus the one count
prefix sum to the section's payload and the header line's total to its
encoded size — a property the compiler pins against a plain decode of the
module. `rho build --report=<file> --compare <prev>` reads a previous
report and prints the per-function byte deltas over it: changed functions
first (`cmp <name> <old> -> <new> (<±delta>)`), then the added and removed
names, with the totals on the header line; only movement is listed. The
report is measurement only — a reported build emits bytes identical to an
unreported one — and `--lib` refuses the pair: the artifact set is the
shape.

### The run report (`rho run --report`)

`rho run --report` answers "why is my loop slow, and where do allocations
happen" over a real run. The run recompiles the program with the run
instrumentation on: a counter region in linear memory — three i32 words
per kept user function (allocations, dups, drops), reserved between the
static data and the bump heap — and one balanced increment after every
site the function's own code allocates through (an object construction —
struct, enum, closure, trait object, concat result — or a call to an
allocating runtime helper: a constructor, a push growth, a hash-table
insert) or moves a reference through (`rho_dup`/`rho_drop` and their weak
twins, the inlined element-access sites included). Attribution follows the
code: an allocation or RC op counts in the row of the function whose
emitted code executes the site — a callee's internal traffic stays in the
callee's row and a caller's `call` never double-counts it — and
allocations inside the runtime's own helpers (a receiver drop inside
`rho_str_len`, the disposal walk) stay unattributed: they are the
runtime's work, and the counters measure user code.

After a main call that returns, the host reads the counter table through
the exported memory and prints the run report to stderr — never to the
program's stdout, which stays byte-exact: the exit-time live-object count
(the same `__rho_live_objects` the leak checks read), then one
`counters <fn> <allocs> <dups> <drops>` line per function whose counters
moved, in table order; functions whose whole row stayed zero fold into one
`quiet N` line, and a run that moved nothing at all prints `counters
none`. A run that traps ends before any report. `--report` shapes
compilation, so it refuses beside a compiled module and beside
`--wasmtime` — the counter table is the in-process engine's to read — and
it is a debugging build: it pairs with the debug checks, it does not
replace them, and a release build never sets it.

### The host clock

rho's one blessed extern namespace is the clock. `std/time` stays pure
arithmetic — every function a conversion of explicit values — and `std/clock`
is the unit its header promised: two externs under `rho_clock`,
`monotonicMs` and `wallEpochMs`, both `-> f64` milliseconds (monotonic from a
process-wide origin of no meaning; wall from the Unix epoch), wrapped as
typed values — an `Instant` for spans, `epochMs`/`epochSeconds` for stamps,
the RFC 3339 stamp of now through std/time's formatter — and `std/bench`
times batches of a closure over that reading. Which hosts provide the pair:

- `rho run` — by default, no flag: the built-in group binds the two
  functions to `performance.now()` and `Date.now()`. `--extern
  rho_clock=<module.mjs>` replaces it wholesale; `rho run --wasmtime`
  refuses a clock-reading module up front with the refused pairs named.
- A browser host through the compiler's run paths — the site's run worker
  and export calls bind the same pair for exactly the modules that declare
  it (`rhoClockImports` / `rhoClockGroupFor` in `@play-rho/compiler`; the
  mapping law is the CLI's: exact field first, then the plain name after an
  extern's `file.` qualifier).
- Anything else — plain `wasmtime run`, plain node:wasi, `rho test`'s
  in-process engine, a glue host that did not opt in — fails a
  clock-reading module at instantiation with the missing-import error
  naming `rho_clock.*`: the same loud, named refusal every extern gives.
  Nothing reads a silently zero clock.

The purity holds as for any extern: only a source whose REACHABLE externs
name `rho_clock` carries the import — a program that never reads the clock
instantiates with no clock group on any host. The whole matrix rides one
multi-unit program in the probe's parity leg (std/clock + std/bench + a
std-only unit + a user unit): its import section names the clock pair plus the
two WASI calls its shape needs, and the same bytes answer the identical stdout
under `rho run`'s built-in group, `--extern rho_clock=<table>`, plain node:wasi
with the group merged by hand, and the site's run worker — while the engines
that cannot link host functions (`wasmtime run`, `rho run --wasmtime`) refuse
it naming the pairs, and the exact table values flow identically through the
CLI's mapping and a hand-merged group.

### The browser recipe

A browser host does not polyfill WASI. The one-call form needs none of it:
`run(source, { stdin })` in `@play-rho/compiler` compiles, binds the shims,
calls `main()` and reports `{ exit, stdout, stderr }` — no module bytes
handled anywhere. A host that wants the module itself goes one level down and
supplies the used surface — the shim
in `@play-rho/compiler` (`instantiateRho` / `wasiImports`), about a hundred
lines: `fd_write` decodes the iovec bytes and hands text to a callback,
`fd_read` serves bytes from a read source (an end-of-input source is
`() => null`), `proc_exit` throws `RhoExit` carrying the status, and externs
come through an `imports` option keyed as the section names them — or through
`typedImports`, which marshals both directions so a callback sees natural JS
values (a decoded string, a copied buffer, a JS boolean) and never a
linear-memory address; the raw object stays for a host that wants the
pointers. The whole
preview1 namespace is never constructed; a module that neither reads nor prints
loads with a two-call shim and nothing more.

The site's pages run this shim inside a worker with a time limit — `runner.ts`
for program runs, the interop page's worker for one export call per message —
so visitor code cannot freeze the page, and the playground's export calls ride
the same worker. `rho build --web` generates a typed ES-module glue (`load()`
plus one validated method per export) built on the same shim, with the WASI
shims embedded exactly when the module's import section names them. The browser
consumes glue, shim, or raw `WebAssembly.instantiate` — all three are the same
contract.

A vite app takes the packaged form of the same story: `@play-rho/vite-plugin`
compiles each `.rho` import against the dependencies the project's rho.toml
declares, the same table every host reads — `import "std/json";` resolves
through the declared std dependency (the installed `@play-rho/std`
package), and an import naming an undeclared dependency refuses at compile
time with the declaration-and-install cure. The dev server compiles through
the same code path as the build — pinned in the plugin's suite, declared
and undeclared both, dev included.

### The native recipe

The same artifact runs natively three ways (`tools/wasi-interop.mjs` proves
all three end to end, through the real CLI — a std-importing program included,
each engine pinned to the same stdout line and exit status):

- **Plain wasmtime** — `wasmtime run module.wasm`, no linker flags: a
  default-built module imports only standard WASI, so this is the contract, not
  a special case. The process exit status is `main()`'s return; stdout and
  stderr are the program's own. A runtime failure shows wasmtime's crash report
  (names from the `name` section, no rho source position — the trap record
  lives in memory wasmtime does not expose afterwards); the located `error:`
  lines are the in-process engine's. `rho run --wasmtime` runs the identical
  path whenever wasmtime is on `PATH`.
- **Plain node:wasi** — `new WASI({ version: "preview1" })`, instantiate with
  `getImportObject()`, call `_start`. No rho code anywhere in the consumer.
  With `returnOnExit: true`, `start()` returns the exit status instead of
  ending the Node process.
- **A minimal-shim host** — the browser shim's pattern, cut down to the calls
  the import section names (about fifty lines for `fd_write` + `proc_exit`):
  instantiate and call individual `pub fn` exports directly. Scalars cross as
  wasm values (`i64` as BigInt, `bool` as 0/1); a `string`/`Bytes`/
  `Array[byte]` parameter is allocated with `rho_abi_alloc(len, kind)`, its
  payload written inline at ptr+24 (strings — the header carries the
  side-index slot at +20) or behind the header's data pointer (buffers); a typed scalar-array parameter allocates the same way
  and fills element i at data + width*i (4 or 8 bytes per slot, by kind); a
  rich result comes back as the object's pointer, its
  length in the header at +12, copied out and released with `rho_abi_free` (a
  typed-array result gathered at the same stride). A
  clean call leaves `__rho_live_objects() === 0`; a trapped call strands its
  objects, so a host wanting a clean slate instantiates fresh — the modules section's abort
law
  is the same law here.

### Library-author guidance

1. **Design the pub API in the root file.** Only root `pub fns` become exports;
   keep every signature inside the boundary table (the checker names the
   offending parameter otherwise). A dependency's `pub fn` is source-level API
   only — expose it through a root wrapper if a host must call it.
2. **`rho build --dts`** (or `dts = true` in `[build]`) writes the TypeScript
   declarations beside the module: one `export declare function` per pub fn —
   `number`/`bigint`/`boolean`/`void`, exactly as the boundary maps, with the
   section's own parameter names (`setPin(pin: i32, high: bool)` declares
   `setPin(pin: number, high: boolean)`; only a parameter the section does
   not name falls back to `argN`). Every non-scalar value — `string`,
   `Bytes`, `Array[byte]`, a typed scalar array, a composite — is one
   `number`: the heap object's pointer. The pointer law holds on both sides
   of the file, because these declarations are what a direct
   `WebAssembly.Instance` host codes against and what the wasm export takes
   is a pointer (a JS string passed bare would silently coerce to pointer 0,
   which is exactly what the `number` row refuses to type-check). The JS
   rows — `string`, `Uint8Array`, the plain-array-or-typed-array union on a
   parameter and the exact typed-array class on a result, the composite
   interfaces — belong to the `--web` glue's declarations, where a generated
   wrapper implements the protocol. Alongside them a module-named imports
   interface (`AppRhoImports` for module `app`) types the externs a host
   must supply. Every generated type name carries the module's name as a
   prefix, so two modules' declaration files import into one TypeScript
   source without colliding — and the module's name is a derivation law: the
   manifest's `module-name` when set, else the output artifact's basename
   without its extension (`-o out.wasm` names the types `OutRhoImports`).
   The declarations are a pure function of the module bytes (no `any`, compiles
   under `strict`); a module with neither exports nor externs writes none.
3. **Ship with `rho package`.** The archive carries the compiled module, the
   manifest, the declarations (when `dts = true`) and exactly the sources that
   produced the module — used dependency sources at their project-relative
   paths, each reached dependency's manifest beside them — so it unpacks into a
   project that rebuilds, byte-identically.
4. **TypeScript consumers get typed glue.** `rho build --web` writes an
   ES-module `load()` whose methods validate every argument before anything
   crosses — called bare it reads its sibling module itself, so the consumer
   names no `.wasm` path; the vite plugin covers the import-a-`.rho`-file
   flow. An `i64` parameter takes a `bigint` or a safe integer `number`
   (|v| ≤ 2<sup>53</sup> − 1 — the glue converts with `BigInt(v)`; anything
   else raises the `TypeError` naming the parameter), and an `i64` result
   answers `bigint`, exact past 2<sup>53</sup> where `number` would round —
   `Number(bigint)` stays the caller's choice. A consumer that prefers no
   generated code reads the same contract from the `.d.ts` and calls the
   exports raw.
