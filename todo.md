# rho — what remains

Status: pre-0.1.0. Nothing is published, so every item here may break syntax
and semantics until the 0.1.0 freeze (spec/versions.md). Numbers are never
reused.

**This file is an implementation reference, nothing else.** It is the list
of work not yet done, written so an implementer can land each item whole.
It keeps no record of what is done: an item leaves this file in the commit
that meets its acceptance, and nothing here says "landed", "stands" or
"in flight" beyond the lane names in the Order section. The law lives in
the standard documents only — `spec/` for the language, the ABI, the
style and the versions; `docs/` for the gates, the status and the
errors; `lab/results/` for the measurements — and those are the files
this project maintains. A landing writes its law into the spec and its
numbers into a record, then deletes its item; it never summarizes itself
here. Nothing outside this file may cite a todo item: no "item 52" in a
spec chapter, a lab note, a source comment or a test name — a document
that needs the law states the law, and points at the spec section that
holds it.

Revision 2026-12-22 — the production plan. The planning documents
(`spec/roadmap.md` §4's per-stage "Remaining" lists, `spec/1.0-target.md`,
`spec/versions.md`, the `lab/notes/*` verdicts, the package READMEs and the
site plan) were audited against the tree; every gap they name that is in
scope for a production-ready 0.1.0 is a numbered item here (57 onward),
ordered by the Order section at the end. The roadmap's "Remaining" lists
retire into this file (item 123) and the roadmap keeps only what has
landed. The standard every item is judged against: a language a team can
use in production.

Working rules for every item:

- One item per landed whole, `pnpm build && pnpm test` green, `master` merged
  first: an item too large for one commit names its slices in its own text,
  each slice green, reversible and merged in order, and the item leaves when
  the last slice lands.
- Each item lands whole: rule → diagnostics → std/examples migration → tests →
  docs. The syntax index turns red when a change skips the docs.
- Each item is written as **Why** (the observation that makes it a problem),
  **Change** (the rule to implement) and **Acceptance** (the test that proves
  it) — the present tense describes the tree before the item, never after.
- A feature is called working only when a test compiles and runs it; a
  performance lever lands with its A/B record under `lab/results/`; a refusal
  lands with its diagnostic, its fix and its page in `docs/errors.md`.
- The landing commit deletes the item, writes the law into `spec/` (and the
  site's spec port), the measurement into `lab/results/`, the decision — if
  the item settled one — into `spec/charter.md` or the reference chapter it
  belongs to, and removes every "item NN" pointer the work touched. A
  decision row below leaves with the item that implements it.
- An item in flight names its lane in the Order section; the lane's merge
  deletes the item, it does not annotate it.

## Decisions that govern the items below

Working constraints, not law: each row is restated in the spec by the item
that implements it and the row is deleted with that item. The "Rejected"
column is the memory of the alternative, for the implementer only.

| Question | Decision | Rejected, and why |
| --- | --- | --- |
| Import syntax | aliases only: `import "std/json" as j;`; an import names a module and never carries `.rho` — refused outright, nothing is published (item 51) | selective imports (`import { parse } from …`) — method-call sugar already drops most prefixes, and cross-module name ambiguity is not worth the complexity |
| `pub` semantics | `pub` marks a module's surface everywhere; in a root file it exports to the host too — `#[export]` gives the host boundary its own marker (item 51) | a separate `export` keyword — tree-shaking is reachability from `pub fn` roots and does not depend on the keyword; manifest-declared exports — more ceremony for the same law |
| Derive | compiler-synthesized impls, as `Show` is: structural `Eq`/`Hash`, `ToJson`/`FromJson`; `#[derive]` only ever as a way to pin a synthesized impl (item 60 makes `derive` a reserved word — the lexer does not carry it today) | an expansion system — parser, expansion and LSP interplay for one use case |
| Reference cycles | tooling first: the leak report and the cycle lints stand; a collector only as an opt-in build flag; **a run that leaks fails by default** | a mandatory collector — violates pay-for-what-you-use; a type-graph cycle lint — linked lists, trees and parent links are legitimate type cycles, the lint would be noise |
| Debugging | rho-native first: shadow-stack backtraces, instrumented builds, a DAP adapter that works in every engine including the playground; **source maps as the browser DevTools layer** — breakpoints in `.rho` files and mapped console stacks (item 115) | DWARF — Node and wasmtime only, and DevTools prefers it over source maps when both are present; source maps *instead of* the rho-native debugger — they cannot show a rho value |
| Byte identity | "two builds of one source are byte-identical" means the same inputs: source, manifest, flags — including `--set` overrides (item 86) and `--build-id`. Correctness is judged by tests, never by comparing bytes across versions; cross-version byte differences are a size report (`rho build --compare`), never a gate | a pinned-byte canary — a legitimate optimizer change would turn it red and push a blind re-record; a double-build CI gate — the determinism pin already rides the suite |
| Collection inference | `Array.new()`, `[]`, `Map.new()`, `{}` without any type information are an error naming the fix (`Array.new[C]()`, `Array.new(count, fill)`, an annotation); nothing defaults to `i32` silently (item 72) | the silent `i32` default — the error surfaces at the first `push` as `expected 'i32', found 'C'` with no root cause; flow inference from later uses — a second inference engine for little gain |
| Overflow | release wraps (the wasm law, documented); debug traps; `[build] overflow = "trap"` turns the i32/i64 traps on in release for the builds that want them (item 93) | checked-by-default — every kernel pays for the protocol code's safety |
| Deprecations | none before the freeze: the deprecated bare constructors and W0202 are removed (item 77); the deprecation lint returns with the 0.1.0 freeze | carrying deprecations through a pre-release — nothing is published, so there is nothing to deprecate |
| Variadics | `fn f(a: i32, rest: T...)` — homogeneous, last parameter, `rest: Array[T]`; a spread `f(prefix, xs...)` at the call site; `print`/`println`/`eprint`/`eprintln` are heterogeneous builtins of any arity, each argument through its own `Show`, space-separated, newline at the end (item 73) | `...args: T[]` heterogeneous user variadics — they need the `dynamic` value type (item 132); printf-style format functions — interpolation `"${x:08.2}"` is the format string and is compile-time checked |
| Build-time constants | `const NAME: T = …;` may be overridden at build time: `rho build --set NAME=value`, `[build.define]` in `rho.toml`, `define` on every bundler plugin; the override is checked against the declared type; `--build-id` records a build identifier in `rho_abi` (item 86) | a separate `static`/`comptime` knob — a const is exactly the thing a build knows and a source cannot (git hash, build time, version) |
| IO seams | four layers: the host surface (WASI preview1 `fd_*`/`path_*` declared only in `std/stream` and `std/fs` — 52's `streams`/`fs` tiers), the `std/io` traits (`Reader`, `Writer`, `Closer`, `Seek` — pure rho), the sources and sinks that implement them (`std/stream`, `std/fs`, `std/env`), and later `std/net`; a virtual, in-memory or network file system is a host shim of the same functions, never a language change (item 90) | a trait declared in the compiler — the pull-closure reader `binary/io` carries today is the shape traits replace; WASI preview2 in source — a packaging target (backlog) |
| The JS boundary | `#[export]` on items, the export closure automatic, explicit mode per module (item 51); the generated glue imports its types from `@play-rho/runtime` (item 78) | a manifest `[exports]` table — the name belongs to the thing it names; per-module inline converters — every export re-implements the same wire protocol |
| The ABI | a versioned specification, `spec/abi.md`; artifacts are plain wasm loadable without rho (item 52) | the emitted runtime as an undocumented detail; a rho-specific loading protocol |
| ABI versioning | three numbers, never one: every npm package wears the toolchain's version (`@play-rho/runtime` included); `abiMajor.abiMinor` versions the `rho_abi` section and `coreMajor.coreMinor` the runtime core; the numbering restarts at 1.0 / 1.0 when the section gains its record grammar, an addition bumps a minor and never refuses at run time, a break bumps a major and refuses naming both numbers; the build-time check is the one place a minor refuses (items 125, 78, 114) | one integer for the compiler, the section and the core — every addition refused every reader; a package major per ABI major — a toolchain patch would force a major release of every package |
| One reader | `readRhoAbi` is written once, in `@play-rho/runtime`; the compiler, the glue, the declarations, the LSP, the capability page and a consuming compiler import it; the conformance test's spec-only parser is the one duplicate (items 125, 78) | a walker per consumer — six already disagreed in their words |
| Binary dependencies | a package ships `*.wasm` and its section, never an intermediate form; its surface holds **concrete types only — generics do not cross a binary interface**; a package lists the instantiations it offers (`[lib.instantiate]`), each a `$name` door keyed by structural hash, and an unlisted one is refused naming the two fixes; the consumer's link prunes what it does not reach (the body of every function the program does not reach is replaced with `unreachable`, unreferenced data segments are dropped) from callee lists the section carries; source stays the default — a package whose value is generic ships source (items 125, 52) | shipping compiler IR — a second format to version, verify and keep safe, for a code-size win the pruning gives without it; instantiating generics from a binary — no format does it without shipping the IR; no pruning — a dependency's whole body ships inside every consumer, and item 104's law would stop at the package edge |
| Trap and exit | a trap stops the call, never the instance: memory stays valid, the leak is counted and readable, and the host decides whether to continue; unwinding (defers and drops on the trap and exit paths) is a build mode; `exit` ends the process on a process host and throws `RhoExit` on an embedder or in a browser (items 127, 128, 129) | unwinding only — it needs the exception-handling proposal, so an engine without it would lose cleanup with no fallback; abort only — a trap leaks every resource a local holds, in every host; a process exit inside a library — a library must never end its host's process |
| Packages | `@play-rho/core`, `@play-rho/std` and `@play-rho/runtime` are the toolchain's; everything else is `@rho-libs/<name>` with no prefix — a single-module package takes its module's name, a multi-module package its need's name; versions live only in `rho.toml`, sources carry no version lines (item 55) | `std-data`-style prefixes under the toolchain scope — the package name should say what it is for, and aliases already settle any clash |
| std's boundary | the default set holds what a rho project itself needs or every program reads: `toml` (the manifest's format; the self-hosting set reads `rho.toml`) and the ordered map join std (items 105–106); the other codecs stay where the catalog put them or in the backlog | TOML in `@rho-libs/toml` — a project that reads its own manifest would depend on an extra package |
| core vs std | what the compiler emits calls to is core; what needs no import is core.builtins (rho source); what needs an import is std; environment services are declared externs or WASI (item 52) | Map/Set methods in std — `std = false` would disable the language's builtins |
| Host surface | `[host] wasi = "none" \| "streams" \| "fs" \| "full"`; extern groups stay in source; a host that cannot serve a tier, a group or a capability refuses it **by name** — at instantiate, or at the call — and names the alternative (items 52, 90, 127) | implicit WASI — a module's needs are invisible until instantiation fails; a silent stub — the program would run against a host that answers nothing |
| Export names | specification names fixed; `#[export]` names verbatim; link exports `$a…` (item 52) | one rule for all three — either the spec breaks or the user's API shrinks |
| Mode and debug | one precedence in every host; vite keys on `NODE_ENV`, then `command`; release + debug warns, `strict` errors | manifest-only debug — the web development path never gets traps or a stack |
| std in plugins | `std: true \| false`; std is a dependency and there is no `stdRoot` | a root to point at — contradicts the package model |
| Editions | none: before the freeze every item may break syntax and semantics; the edition mechanism is re-examined at the second breaking change after a release (backlog) | editions now — a mechanism for a problem a pre-release does not have |
| Source maps and DWARF | see Debugging | — |
| The Deno target | not a target; the engines the matrix measures are Chrome, Firefox, Safari, Node, wasmtime (and JSC/SpiderMonkey in the lab) | a sixth host to shim, test and publish before five are measured |

## 51. The site's pages for the libraries' modules

**Why.** The site has no reference pages for `@rho-libs` modules — its
unit pages cover the std tree — so a search for a sub-module name (`vec`,
`png`, `histogram`) cannot land on a sub-module's page there, although
`rho doc` already renders those pages (`rho doc graphics/linalg/vec`,
`rho doc graphics/image/png`).

**Change.** The site renders the libraries' module pages through the same
module tree `rho doc` draws — naturally with item 55's site work, not as
a stand-alone surface — and its search index carries the libraries'
module names.

**Acceptance.** A search for `vec`, `png` or `histogram` lands on that
sub-module's page; the pages' signatures and doc comments are generated
from the package's sources as the std pages' are; the site's test pins
the libraries' pages and their search entries.

## 52. The ABI — phases 4 to 6

**Why.** The ABI is a specification (`spec/abi.md`, rho-abi-1) with its
conformance leg (a), core is a package whose bytes are identical to the
emitted runtime's, core.builtins is rho source and `std = false` is proven.
What the spec marks *in flight* is still open: the dynamic library
artifacts, cross-module linking, the bootstrap set and the declared host
surface.

**Change.** (4) `rho build --lib`'s dynamic shape — `<name>.wasm` importing
`rho.core` and the modules it uses, `<name>.js` (a one-function loader),
`<name>.d.ts`, `<name>.abi.json`; the loader and the glue import their types
from `@play-rho/runtime` (item 78); the lane `abi52p4` carries it. (5)
Cross-module imports — shared memory and table, type IDs through core's
registry resolved at instantiation by the **structural content hash** of
the type (item 125's type pool, never a compiler's mangled name), the
`$a…` link exports keyed by signature content hash, the two doors (`name`
for the host, `$name` for rho) and `[link] separate = ["image"]` — over
the record grammar and the core negotiation of item 125. The binary law is
the decisions table's: a linked surface holds concrete types only; a
package that wants to offer a generic item lists the instantiations under
`[lib.instantiate]` in its `rho.toml`, each compiled into the module with
its own `$name` door; a consumer whose instantiation is not listed gets a
new E-code naming the two fixes (depend on the package's sources, or ask
its owner to list the instantiation); and the consumer's link prunes the
linked module to what the program reaches — every function the program
does not reach has its body replaced with `unreachable` (no index remap,
no instruction decoded), every
unreferenced data segment is dropped whole, from the per-function callee
and segment lists the section carries — and module and section are
rewritten together. (6) The `no_core` bootstrap module
(lane `stdwasm52`). `[host] wasi = "none" | "streams" | "fs" | "full"`
lands with item 90's host surface: `none` makes `print` a compile error
naming the setting, `fs` records preview1's path and fd functions in
`rho_abi`, and the glue refuses it in a browser by name where no
file-system shim was given.

**Acceptance.** The conformance test's legs (b) and (c): a dynamic module
loads against a core instance from plain JavaScript with no rho package on
the page, and a module whose `coreMajor` differs, or whose required
`coreMinor` the running core does not meet, is refused with a
`TypeError` naming both. `[host] wasi = "none"` makes `print` a compile
error naming the setting; `"fs"` records the subset in `rho_abi`. The
release artifact of a dynamic library has no name section and, besides its
`#[export]` names, only `$`-prefixed link exports. A library's `.d.ts`
contains no `rho_*` identifier and constructs every exported type through
`Type.new`. A consumer that reaches two of a binary dependency's forty
exports links a module whose other thirty-eight function bodies are
replaced with `unreachable` and whose unreferenced data segments are
gone, with outputs
bit-identical to the all-source build; an instantiation missing from a
package's `[lib.instantiate]` list is refused by code with both fixes in
the message; a type described by two separately compiled modules
resolves to one id. The spec's *in flight* notes are gone.

## 55. The std's packages — the placement remainder

**Why.** The package catalog is in the tree (`spec/versions.md` states the
law), and the three host bindings have moved: `webgl`, `webcodecs` and
`webgpu` are units of `@rho-libs/web` beside canvas, webaudio and serial,
so a std-only project installs no host binding's source. What the move
left behind is the site: the std index still carries the three as std
units (their taglines are `std.unit.*` keys), the web package has no page
of its own, and the playground's std layer names no web unit.

**Change.** The site follows the move: the three taglines leave the std
index for a web package page, the site's per-package chunks gain the web
package, the playground's std layer offers the web units as a dependency,
and the libraries' module pages render through the same module tree `rho
doc` already draws — the clause item 51 leaves open.

**Acceptance.** A project depending on nothing but std installs no host
binding's sources (the packages test's acceptance project); the web
package's manifest names its units; the site has a web package page
carrying the three units and the std index no longer lists them; the
playground compiles a program importing `web/webgl`; a sub-module of a
library has a page on the site; the capability page's host-group rows are
unchanged.

## Runtime and system services

### 90. IO traits and the host seams

**Why.** std has no Reader/Writer to program against: `binary/io`'s pure
reader is a pull closure, `bytesio`'s cursor is a position the caller
carries, `std/io` is the one `rho_stream` adapter, `readLine()` cannot
tell an empty line from end-of-file, and there is no file, no stream and
no way to write `cat`. Every host — the browser forwarding to `console`, a
virtual or in-memory file system, a network file system, a socket later —
needs the same seam.

**Change.** Four layers, bottom up, landed in three slices: (a) the
traits, `std/stream` and `std/fs` under wasmtime and Node; (b) the
browser's stdio and the playground's in-memory file system; (c) the
Origin-Private File System shim.
1. *The host surface.* WASI preview1's `fd_*` and `path_*` functions,
   declared `extern "wasi_snapshot_preview1"` in exactly two std units:
   `std/stream` (fd 0/1/2 — item 52's `streams` tier, what `print` and
   `readLine` need today) and `std/fs` (the `fs` tier). Hosts bind them:
   wasmtime natively, Node through a shim over `node:fs`, the browser
   through shims — stdio to the console, files to the Origin-Private File
   System, an in-memory file system in the playground — and the glue
   refuses the `fs` tier by name where no shim was given. A virtual,
   in-memory or network file system is a shim
   of these functions and nothing else; the language does not move.
2. *The traits*, in `std/io` (pure rho, no extern):
   `trait Reader { fn read(mut self, mut buf: Bytes) -> Result[i32, IoError]; }`
   (fills `buf`, answers the byte count, `0` at end), `trait Writer { fn
   write(mut self, buf: Bytes) -> Result[i32, IoError]; }` (answers the
   bytes taken), `trait Closer { fn close(mut self) -> Result[unit, IoError]; }`,
   `trait Seek { fn seek(mut self, pos: i64) -> Result[i64, IoError]; }`,
   and the free functions generic over them: `readLine(r)` (the clean end
   is `Ok(None)`, never confused with an empty line), `readLines(r)`,
   `readAll(r, max)`, `copy(dst, src, max)`, `writeAll(w, buf)`, and the
   adapters `bufReader`, `bufWriter`, `bytesReader`, `bytesWriter`,
   `limitReader`, `countingReader`, `multiWriter`, `discard`. `IoError`
   follows the serial binding's positioned shape — `NotFound`,
   `Access`, `Exists(pos)`, `NotDir`, `IsDir(pos)`, `Io(pos)`, `WouldBlock`,
   `BadFd`, `Other(errno)` with `errMsg`/`errPos` — a refused call moves
   nothing and no function on the module traps. The traits need `mut self`
   through a trait bound and a `dyn`, which the tree's borrowed-receiver
   surface carries, and `buf` is `mut` because the callee writes it in
   place (the mut-parameter law of the types reference).
3. *The sources and sinks.* `std/stream`: `stdin() -> Reader` (buffered),
   `stdout() -> Writer` (buffered, flushed at exit and before every
   `stderr` write), `stderr() -> Writer` (unbuffered); `readLine()` stays a
   builtin but answers `Option[string]` — `None` is end-of-file. `std/fs`:
   `File` (a `Reader`, `Writer`, `Closer` and `Seek` over one fd),
   `open(path, OpenOpts) -> Result[File, IoError]`, `readFile(path, max)
   -> Result[Bytes, IoError]`, `readText(path) -> Result[string, IoError]`
   (UTF-8 validated), `writeFile(path, Bytes) -> Result[i32, IoError]`
   (the count the host reports), `appendFile`, `stat`, `exists`,
   `remove`, `mkdir(all)`, `listDir(path) -> Result[Array[DirEntry], IoError]`,
   `rename`, `canonicalPath`; paths are relative to the host's root
   (wasmtime's preopen, the process's working directory, the page's root).
   Every read loop assembles into `Bytes`, never into a string by `+`.
   `std/clock` gains `sleep(ms)` under the `full` tier (it needs
   `poll_oneoff`); a browser, which cannot block its thread, refuses it by
   name and points at item 83's `await`.
4. *Later, the same traits.* `std/net` (sockets) implements `Reader` and
   `Writer` over a `rho_net` group or the preview2 component target
   (backlog); the trait layer is the seam and does not change.

**Acceptance.** rho-written `cat`, `wc` and `grep` compile once and print
byte-identical output under wasmtime (native WASI), Node (the shim) and the
playground (the in-memory shim); a browser page writes and reads a file
through the OPFS shim, and a build whose host binds no `fs` shim refuses
by name at instantiate; `bytesReader` and a `File` both feed
`io.readLines`; `readLine()` answers `None` exactly at end-of-file and
`Some("")` for an empty line; every `IoError` refusal is pinned with its
position; `rho test` runs the file tests in a temporary directory it
removes.

### 93. Overflow traps in release, opt-in

**Why.** `2147483647 + 1` prints `-2147483648` under `rho run` and traps
only under `--debug`. Protocol and money code wants the trap in production
too, and today has no way to ask for it short of a debug build.

**Change.** `[build] overflow = "trap"` turns the debug builds' i32/i64
`+`/`-`/`*` overflow checks on in a release build; the default stays
`"wrap"` (the wasm law, documented); the setting is recorded in
`rho_abi`'s feature list so the capability page and the bench records see
it.

**Acceptance.** The same program wraps under the default and traps with a
located record under `"trap"`; the build bytes differ only inside the
functions that carry the checks; the bench of a kernel under `"trap"` is
recorded once so the cost is a number, not a guess.

### 94. The SPSC ring buffer and memory statistics

**Why.** The single-producer single-consumer queue waited for the threads
tier, which is in the tree; `std/parallel` has the handoff but no documented
bounded queue. And nothing answers "how much heap is my program using" —
the public leak counter is an exit check, not a statistic.

**Change.** `std/parallel` (or `@rho-libs/collections`, where the threads
tier reaches) gains a bounded SPSC ring over the shared region with the
futex handoff (`lab/notes/threads.md`'s phase 2.5 patterns — item 102
carries the rest). Two parts, and the small one lands first: the
statistics — `std/memory.stats()` answers live bytes, live objects,
pages, the high-water mark and the per-class histogram the allocator
already keeps, `rho run --mem-report` prints them at exit, and item 128's
trap-leak count is read through the same surface — then the ring.

**Acceptance.** A producer and a consumer exchange 100k items with nothing
lost or doubled under `--workers 2`; `memory.stats()` answers zero live
bytes after a clean program and a named high-water mark on a recorded
allocation pattern; both leak-free.

### 95. The string `+=` growth law

**Why.** A string `+=` chain to 32 KB allocates 6 pages for 0.5 of data —
x12 — because the cap doubles to 65,536 and then the size class rounds
`align8(20 + 65536)` up to 131,072: two independent growth laws multiply
(`lab/notes/mem-survey.md:55`). Nothing in the tree owns the fix.

**Change.** One growth law for strings and bytes: the cap doubles to
65,536, then grows by the size class's own step rather than doubling into
the next class's round-up. Measured before it ships, on the survey's
kernel and on `std/text`'s join sites; the `+=` chain and the preallocated
twin are the A/B pair.

**Acceptance.** `lab/results/strgrow.json` records the chain's pages
dropping from x12 to the class's own overshoot with no regression on
`strjoin`, `fmt` and the JSON encode kernels; the escape and rcborrow
records are unchanged.

### 127. `std/process`: exit, interruption, cancellation

**Why.** A rho program cannot end itself with a code, cannot learn that
its host wants it to stop, and has no module for either: item 65's panic
hook names `std/process.exit`, which does not exist. What `exit` means
belongs to the host — a process host owns its exit status, and a library
must never end its embedder's process — and in a browser no host can
interrupt a running kernel, so a long loop runs to its end after the page
has moved on.

**Change.** `std/process`, each function stating its behaviour per host.
`exit(code: i32)` ends the current rho call at once and hands `code` to
the host: `rho run` and wasmtime exit the process with it; a Node embedder
(the register hook, a library) and the browser throw `RhoExit(code)` — the
shape the generated glue's `proc_exit` already throws — for the caller to
catch. It is not a trap: no trap record is written, the instance stays
usable, and whether defers and drops run follows item 129's panic mode.
`onInterrupt(fn)` exists on process hosts only: the host shim listens for
SIGINT and SIGTERM and calls the handler when the module is blocked in a
host call or between two export calls (under item 80's re-entrancy law,
the frame budget saved and restored); the browser refuses it by name.
`cancelled() -> bool` is the browser's interruption: the host sets the
flag through a specification export and a long loop polls it at a stated
cadence. `std/env` keeps the arguments and the environment.

**Acceptance.** Under `rho run` the process exits with `code`; in the
browser and under a Node embedder the caller catches `RhoExit` with
`.code`, the trap record is empty and the next export call runs;
`onInterrupt` is refused by name in a browser build; a host-cancelled
long loop stops at its next poll with zero live objects; the capability
page carries the rows; the reference states the per-host table.

### 128. The trap law: a trapped instance stays safe, and its leak is counted

**Why.** A trap writes its record and stops — no `Drop`, no `defer`, no
unwinding — and the objects the stack's locals owned stay counted;
nothing states whether a host may call the instance again, although the
browser kernel that traps once and is called again on the next frame is
the production case. The user's data may be half-changed (a sort
interrupted mid-way); the heap must not be.

**Change.** (1) *Memory safety, stated and pinned:* every runtime
operation traps before it mutates a memory structure — an allocation, a
`push`, a `set`, a rehash, a sort's swap — so after any trap the
allocator's free lists and every RC header are valid. (2) *The leak is an
upper bound the host can read:* every export entry records the
live-object count; after a trap the runtime reports the difference — the
trapped call's surviving allocations — through the specification export
`__rho_trap_leaked()` and item 94's `memory.stats()`; the runtime package
answers `trapState() -> { kind, leaked }`. (3) *The guidance, written:*
logical invariants may be broken, so a stateful kernel is re-instantiated
after a trap and a stateless one may continue; resources held only by
locals (files, handles) leak until item 129. The laws land in
`spec/internals/memory.md` and the site's debugging page.

**Acceptance.** A trap inside `push`, `set`, a rehash and a sort's swap,
each followed by continued use of the same instance: outputs are correct
and the exit check is clean; `trapState()` reports the kind and a leaked
count equal to the live difference; the debugging page states the
re-instantiate rule; with item 129's `unwind` on, the same traps report
zero leaked.

### 129. Unwinding traps: `defer` and `Drop` run on the trap and exit paths

**Why.** With `abort` as the only panic mode a trap leaks every resource a
local holds — an open file, a lock, a host handle — in every host, and
`defer` (item 74) cannot keep its promise on the one path that needs it
most.

**Change.** `[build] panic = "unwind" | "abort"`. The default follows the
build's browser floors: `unwind` where every target engine carries the
exception-handling proposal, `abort` otherwise — the floors are item
118's to measure, and until they are measured the default is `abort`.
Under `unwind` a trap unwinds through the proposal's `try_table`: there
is no user-visible catch, the only landing pad is the export boundary,
and every `defer` and `Drop` between the trap and it runs in reverse
order; `exit` (item 127) unwinds the same way. The trap record, the
shadow stack and the trap-parity and RC-balance verifiers keep their
laws; only the functions with cleanup carry a landing pad, and the size
cost is recorded once under `lab/results/`. Under `abort` today's
behaviour stands. The law lands in `spec/internals/memory.md`.

**Acceptance.** Under `unwind`: a trap below three nested scopes runs
their defers and drops in reverse order and the exit check reads zero
live objects; `exit` inside a `defer`-guarded block runs the defers; a
trap in a callback re-entered from a host call unwinds to the correct
boundary and restores the frame budget; under `abort` the bytes and the
behaviour are today's; the size record states the landing pads' cost;
item 118's matrix names the engines whose default is `unwind`.

## Language

### 58. Generic methods' own type parameters, partial impls, generic functions as values

**Why.** `impl Lazy[T, U] { pub fn map[V](…) }` is refused — "methods of a
generic impl cannot declare their own type parameters" — so `map`,
`andThen` and every combinator that changes a type parameter is a free
function and the chain breaks (`lab/notes/std-iter-lazy.md`'s "compiler
roadmap feed"); `impl Lazy[T, i32]` is refused, so a specialization is a
different type; and `fn id[T]` is not a value, so a generic function
cannot be passed where a fn type is expected.

**Change.** (1) A method may declare type parameters of its own,
instantiated per call site under the monomorphizer's existing budget (the
method's key becomes `Impl[T…].method[V…]`). (2) *Impl ownership*, four
laws — what lets a reader resolve a call by looking at one module, and a
package author extend a type without owning it: an inherent `impl` is
written only in the type's own module; an inherent impl may fix some of
the type's parameters (`impl List[T] { … }` and `impl List[i32] { … }`)
and a call resolves to the most specific inherent impl whose parameters
all match — two equally specific ones are E0200 naming both; two trait
impls of one trait for one type never overlap (coherence, the same
E0200); and a trait impl is written only in the trait's module or the
type's, never in a third one (the orphan law). (3) *Extension methods* are
the openness the orphan law would otherwise cost: `ext[T] List[T] { pub fn
sum() -> T; }` in any module adds methods to a type it does not own —
static dispatch, found by the ordinary method lookup, listed by `rho doc`
under the type; an `ext` of a parameterized instance (`ext List[i32]`) is
refused — specialization belongs to inherent impls. (4) A reference to a
generic function without type arguments is a type error naming the
instantiation to write (`id[i32]` as a value), with the inference from the
expected fn type where one is given. Nothing is inferred from an impl's
existence: a type argument comes from the call site or the expected type.
These laws land in `spec/reference/generics.md`; across a binary package
the boundary is the decisions table's (a generic item is a source-package
item).

**Acceptance.** `std/iter`'s lazy view gains `map`/`andThen` as methods and
its driver's pins hold byte-for-byte on output; a `List[i32]`-only method
compiles beside the generic impl and the ambiguity is pinned; `id[i32]`
passes as `fn(i32) -> i32`; the LSP's hover shows the method's own
parameters; the `.d.ts` of an exported generic function names the
instantiation; an inherent `impl` in a third module is refused by name
and the same method written as an `ext` compiles; two overlapping trait
impls are E0200 naming both; `ext` methods appear in completion and in
`rho doc`.

### 60. Synthesized `Eq` and `Cmp`, and `derive` as a reserved word

**Why.** `P { x: 1 } == P { x: 1 }` is E0206 ("write `impl Eq for P`") while
the same struct is a valid map key through the compiler's synthesized
walk — a user can hash a value and not compare it. `Show`, `ToJson` and
`FromJson` are synthesized; `Eq`, `Cmp` and `Hash` are not. And the
decisions table says `derive` stays reserved, but the lexer carries no
such keyword (`let derive = 1` compiles).

**Change.** The compiler synthesizes structural `Eq` and `Cmp` (and `Hash`
where a map key needs it) for structs, enums, tuples and value structs
whose fields are themselves comparable, exactly as `Show` is synthesized;
a user `impl` overrides the synthesized one; a field of a type with no
`Eq` makes the owner's `==` an error naming the field. `Ord`/`Clone`
join the synthesized set under the same law (ordering by declaration
order, lexicographic; enums by tag then payload). `Clone` is the **deep
copy**: `x.clone()` answers a value that shares no heap object with `x`
(assignment is the retain — `let y = x` binds the same object and raises
its count); it is synthesized for every type whose fields are all `Clone`,
recursively — `string` is retained rather than copied (immutable, so
sharing *is* a deep copy), `Array`, `Map`, `Set` and `Bytes` clone their
elements; a `dyn` is `Clone` only when its trait has `Clone` as a
supertrait; closures, handles (item 80), `Weak` and slices are never
`Clone`; a field whose type is not makes the owner's `clone` an error
naming the field and the two ways out (a user `impl Clone`, or another
field type). A struct with a `f32`/`f64` field is refused as a map key —
`NaN != NaN` breaks the equality a map relies on — naming the field.
`derive` becomes a reserved keyword now, with the message "reserved for a
future `#[derive]` pin"; the attribute `#[derive]` itself stays unwired
until a synthesized impl needs pinning. The `Clone` and key laws land in
`spec/reference/types.md`.

**Acceptance.** `==`, `!=`, `<` and the map/set laws agree on a struct, an
enum with payloads and a tuple, pinned in the checker suite and the
example suite; a user `impl Eq` overrides and the synthesized walk is
not emitted; `P.clone()` shares no heap object with `P` (the alloc log
counts the copies, and a write to one leaves the other unchanged); a
struct with a closure field is refused as `Clone` naming the field, and a
user `impl Clone` makes it pass; `P { x: 1.5 }` is refused as a map key
naming `x`; `let derive = 1` is a reserved-word error; the versions audit
records the keyword.

### 61. The trait system: object upcasts and downcasts, `Self` in trait objects, default method bodies, supertraits

**Why.** A `dyn Shape` cannot be downcast to its concrete type or upcast to
a `dyn` of a supertrait; a trait whose signature uses `Self` or an
operator has no object form; a trait method cannot carry a default body
(and writing one yields three parser cascades of E0100 with no
explanation); a trait cannot require another. Every generic library in a
production codebase leans on these.

**Change.** (1) `expr as dyn Super` and `dyn Sub` ↔ `dyn Super` upcasts
(the object's type id is already in its vtable); downcast by `match` on a
`dyn` value's concrete type (`match s { c: Circle => … }`), refusing at
compile time when the concrete type is not a subtype. (2) A trait using
`Self` only in the receiver position or as the result of a `Self`-free
method gains an object form (the result boxes); operator traits keep
their static-only form, stated. (3) Default method bodies: a trait
method may carry a body; an impl that omits the method inherits it, and
the body sees the trait's other methods through `self`; the parser gives
one diagnostic for a malformed one. (4) Supertraits: `trait Shape: Show`
— an impl of `Shape` requires an impl of `Show`, and a `dyn Shape` upcasts
to `dyn Show`.

**Acceptance.** Each of the four lands with its `tests/syntax` fixtures,
its refusals (a downcast to a non-subtype, an operator trait as `dyn`) and
its LSP hover; `std/fmt`'s `Show` gains a default `toStr` in the test tree;
the `.d.ts` of an exported `dyn` parameter states the law.

### 62. Indexing overloads and cast-invoked conversion traits

**Why.** `arr[i]` is a language builtin for `Array`, `Bytes`, fixed arrays
and strings' byte access; a user's matrix, ring buffer or bitset writes
`get(i)`/`set(i, v)` and cannot be indexed. `as` converts between scalars
by the cast table and nothing else; `From` serves `?` only, so
`"12" as i32` or `bytes as string` cannot exist.

**Change.** (1) `trait Index { type Item; fn get(self, i: i32) -> Item;
fn set(mut self, i: i32, v: Item); }` — the associated type is item 75's,
so this item follows it: `impl Index for T` makes `t[i]` and `t[i] = v`
legal (the place law the tree's borrowed-receiver surface carries routes
writes), and `t[i]` **always traps** on an out-of-range index with a
located record: indexing never answers `Option` and never unwraps one,
exactly as the built-ins read (`Array` and `Bytes` `get` trap,
`getUnchecked` is the explicit unchecked read, `Map.get` is a lookup and
answers `Option`). A non-trapping read is an ordinary method the type's
author writes — `tryGet(i) -> Option[Item]`, `getOr(i, fallback)` — never
an index form. (2) `impl From[S] for T`
(`fn from(s: S) -> T`) makes `s as T` legal for non-scalar conversions —
fallible ones through `impl TryFrom` with `s as? T` answering `Result[T,
E]` — with the rule that the scalar cast table wins where both apply.

**Acceptance.** `@rho-libs/collections/bitset` and `graphics/linalg/mat`
gain index impls and their drivers hold byte-for-byte; `std/text`'s
`string.fromBytes` and `parse`'s integer parsers are reachable as `as`
and `as?` in an example; the refusals (an `as` with no `From`, an `Index`
on a type with a builtin index) are pinned; a user index out of range
traps with its record while the same type's `tryGet` answers `None`.

### 63. Inline collections: inline enums and value structs as elements, captures and exports

**Why.** `Option[i32]` is inline in a local (16 bytes, no allocation) but
`Array[Option[i32]]` boxes every element — a `Vec<Option<u32>>`-shaped
table costs a heap object per entry (Rust: 4–8 bytes); the same value
struct or inline enum cannot be a closure capture (E0223) or cross a `pub
fn` or extern boundary (E0214) — "the inline array layout has not landed
yet" (`spec/internals/diagnostics.md:107`).

**Change.** The inline group layout (an inline enum's tag packed into its
type word, a value struct's fields in place) becomes a first-class
*element* layout: `Array[T]`, fixed arrays, struct fields and tuple
elements may hold an inline enum or value struct with no header per
element; the element read answers a copy (the group's existing value
semantics); a closure may capture one; and the boundary carries it
(item 79's wire kinds). The escape pass's boxed-enum widening (item 99)
and this item share the layout record.

**Acceptance.** `Array[Option[i32]]` of 100k entries allocates one object
(the alloc-log pin), reads and writes correct through `for`, `push` and
`set`, and is leak-free; a value struct field inside an inline enum
inside an array round-trips; a closure capturing an inline enum compiles
and the E0223/E0214 refusals turn into acceptance fixtures; the ABI
layout record names the element layout.

### 64. Constant-time character access, and `string.byteAt`

**Why.** `charAt(i)` decodes from the start — O(1) only on ASCII strings
through the ASCII flag (3 ns/call); a non-ASCII string indexed in a loop
is quadratic. And there is no byte-level read on a string at all: `s[0]`
is E0200 with a hint, and byte-wise work must go through `intoBytes()`.

**Change.** (1) A string carries an optional side index (scalar index →
byte offset) that `charAt`, `charsCount`-relative access and the new
`charIndexAt(byteOffset)` consult. Its owner is the string object: the
header reserves one slot for it in every form, the slot is part of the
layouts record, and a null slot means "not built". A *static* string — a
literal or a constant-pool string — that holds a non-ASCII scalar gets
its index at build time as a data segment, so nothing is built at run
time. A *heap* string builds it lazily on its first non-ASCII indexed
read; an ASCII string never builds one. The index moves with the string
and can never go stale, because a string is immutable (the types
reference): a retain shares it, and a concatenation or any other
operation that produces a new string answers an unbuilt slot.
(2) `s.byteAt(i) -> byte` (traps with a
located record out of range), `s.byteLen()` (today's `len()`), and
`s.sliceBytes(a, b) -> string` validated at creation. The encoding
library stays `std/text`'s (`codePointAt`, `utf8Width`, `Utf8Feed`,
UTF-16, Latin-1) — the string type gains indexing, not a second encoder.

**Acceptance.** A 10k-scalar CJK string indexed 10k times reads in linear
time (the lab record states the ns/call against the ASCII number); the
side index is built at most once per heap string, at run time never for a
literal, and never for ASCII; `byteAt`
pins the UTF-8 bytes of a mixed string; the memory cost is recorded (the
index is 4 bytes per scalar, built once).

### 65. The panic hook and error context

**Why.** A trap ends the module: the trap record names kind and source,
the debug build adds a stack, and nothing else runs — no log line, no
cleanup, no message to the host beyond the exit. And an error propagated by
`?` arrives with its payload and no context about where it passed through.

**Change.** A panic hook is a core slot: `setPanicHook(fn(trap: TrapInfo))`
records a function the runtime calls on every trap before the exit, with
`TrapInfo` carrying kind, message, source location and (debug) the
frames; the hook may log, flush, or call `std/process.exit` (item 127) with
its own code; a trap inside the hook exits immediately. An `abiMinor` bump;
the hook slot lives in core (item 52's placement law: the compiler emits
the call, so it is core). Error context: `Context[E]` is an ordinary
library type (`std/error`: `struct Context[E] { msg: string, inner: E }`)
and `err.context("reading config")` goes through the `From` surface `?`
already consults for its error conversion — no compiler special case:
`Show` prints `msg: inner`, and `?` converts the inner error into the
`Context` the function's error type names.

**Acceptance.** A program with a hook logs its trap's kind and location
before exiting non-zero; without a hook the bytes are identical to today;
`context` prints the chain through three `?` hops; the ABI conformance
test reads the new field; the site's debugging page shows the hook.

### 66. Slice follow-ups: bulk fill and copy, SIMD windows, scope-end un-move

**Why.** A slice window over an `Array` or `Bytes` is a move-based view
with stated laws; three named follow-ups are open (`spec/reference/types.md`:
821–830): a fill or copy over a slice window is not recognized as a bulk
operation (the loop stays element-wise), the pre-sizing pass ignores
slices, no SIMD window reads a slice, and a sliced binding stays moved
until it dies even when the view is already gone.

**Change.** (1) `bulkfill.ts`/`bulkcopy.ts` recognize `fill`/`copy` over
slice windows (`memory.fill`/`memory.copy` under the same thresholds);
presize treats a slice's length as a bound. (2) `slice.loadF32x4(i)` /
`storeF32x4` and the `i32x4` twin (the same window machinery the array
and `Bytes` surfaces have). (3) Scope-end un-move: a slice's move of its
root ends at the scope where the last view dies (the lifetime analysis
the move rules already carry), so the root is usable after the view's
scope.

**Acceptance.** The fill/copy over a 4 KB slice emits one `memory.fill`
(pinned in the emit tests) and runs faster than the element loop in the
lab record; the slice SIMD window's pins match the array twin's bytes;
a root used after the view's scope compiles and a use inside it is still
E0219 with its fix.

### 67. Fixed arrays: runtime indexing and a `Show` printer

**Why.** `a[i]` with a runtime `i` is a type error on a fixed array (only
literal indices compile), loops over one unroll completely (`[f64; 4096]`
expands 4,096 copies of the body), and a fixed array has no printer —
`checker/show.ts:152` says "a fixed array's printer is not a named shape;
not wired" — so a struct holding one cannot be printed either.

**Change.** A fixed array indexes by a runtime expression with a bounds
check (the length is static, so the check is one compare and a trap);
`for` over a fixed array by index does not unroll unless the unroll pass's
budget says so; `Show` is synthesized for fixed arrays (the `[a, b, c]`
form) and therefore for structs holding them. Heap elements stay refused
for the 0.1.x line (documented).

**Acceptance.** A lookup by runtime index compiles and traps in range;
`[f64; 4096]` sums in one loop body; `println([1, 2, 3])` and a struct
with a fixed-array field print; the types reference's "literal index"
sentence changes.

### 68. Raw triple-quoted strings

**Why.** There is no raw or multiline string: embedding WAT, JSON, WGSL,
regex or SQL in a rho program means escaping every backslash and
quote, and the site's own examples hand-stitch them.

**Change.** `"""…"""` — verbatim: no escapes decoded, a line terminator
inside is kept, a common leading indentation is stripped (the C#/Kotlin
law — a product choice stated in the reference), and `"""` inside is
written `\"""` — the single exception to verbatim (so a raw string can end
next to a quote). The lexer gains the token; the string pool, the formatter
and the syntax highlighter treat it as one token.

**Acceptance.** The lexer/formatter pins (idempotence, a `"""` inside,
blank lines, indentation stripping); a `tests/syntax` fixture embeds a
JSON document and a regex and reads them back byte-exact; the VS Code
grammar and the site's highlighter color it as a string.

### 69. Path aliases and `#[cfg(target(…))]`

**Why.** A long qualified path (`graphics.linalg.transform.compose(…)`)
is spelled in full at every use, and conditional compilation knows
features (`#[cfg(simd)]`, `#[cfg(threads)]`) but not targets — a program
cannot say "wasmtime or Node: files; browser: the shim" in one source.

**Change.** `use graphics.linalg.transform as xf;` binds a module path to
an alias at file scope (aliases only, as imports are); `#[cfg(target(wasm))]`,
`#[cfg(target(browser))]`, `#[cfg(target(node))]` and `#[cfg(not(…))]`
select by the build's target as the manifest's `[host]` names it, with the
law that every `cfg` arm has a fallback or the build refuses by name.

**Acceptance.** An example aliases a three-deep path and the formatter and
LSP rename respect it; a file with browser/node/wasmtime arms compiles
under each target and the capability page shows which arm built.

### 70. Closure parameter inference without an expected type

**Why.** `let f = fn(x) => x * 2;` is E0207 ("no inference for untyped
closures yet") followed by a second, cascading E0205 (`'<error>' is not
callable`) — the first is a language gap (Rust and TypeScript both infer
from the body), the second is noise.

**Change.** An untyped closure's parameters are inferred from the body
when every use of the parameter agrees: a binary operator with a typed
operand, a method call on a typed receiver, a return of a typed value, a
comparison; a disagreement is E0207 naming the two uses. Where inference
has nothing to go on the parameter stays an error — with one diagnostic,
never a cascade. The expected-type path (a closure passed to a typed
parameter) is unchanged.

**Acceptance.** `let f = fn(x) => x * 2;` infers `fn(i32) -> i32` and
`fn(s) => s.len()` infers `string`; a conflicting use is one error naming
both; the cascade is gone (pinned as "exactly one diagnostic"); the LSP
hover shows the inferred type.

### 71. Diagnostics quality

**Why.** E0207 is one code for four different problems (inference, explicit
type arguments, generic methods, closure inference — `generics.md:9-11`);
E0200 is the catch-all that says `Array.push value: expected 'i32', found
'C'` and not why; a trait default body, a `ref mut` pattern and other
syntax the language lacks produce three parser cascades of E0100 with no
"the language has no X"; `did you mean` lives inside the message text and
the language server recovers it with a regular expression; and a
`Diagnostic` carries one message and one span — no secondary label
("expected `i32` because of this binding"), no `help` section, no
`relatedInformation`, no `data` for the code action to match on (it
matches on line/column/message today and the comments say that nearly
broke E0206).

**Change.** (1) Split E0207 into named codes per family; (2) E0200 gains a
root-cause note where the checker knows it (item 72's collection rule
removes the worst case); (3) the parser recognizes the shapes of
not-yet-language and answers one diagnostic each ("a trait method cannot
carry a default body yet", "there is no `ref` pattern"); (4) `Diagnostic`
gains `notes: {span, message}[]`, `help?: string`, `suggestion?: string`
(structured `did you mean`) and `data?`; the LSP maps notes to
`relatedInformation`, help to a footer, and matches code actions on `data`;
the CLI prints notes and help in the rustc shape. (5) `rho --explain` and
the errors page carry the notes' examples.

**Acceptance.** Every split code has its reproducible census row and its
errors page; the three cascade cases answer exactly one diagnostic; the
LSP tests pin `relatedInformation` and a quick fix matched through `data`;
the language server's regular expression is deleted; the README's
diagnostics section shows a note.

### 72. The ergonomics batch

**Why.** Six small walls a user hits in the first week: `Array.new()`,
`[]`, `Map.new()` and `{}` without type information default silently to
`i32` (the decisions table); a tuple's elements cannot be written even
under `let mut` ("tuple destructuring binds immutable names; drop `mut`"
— the kept-list decision this item revisits); `byte` and `u16` values do
not widen into `Array[i32]` or an `i32` generic argument, so building
numbers from `Bytes` is a chain of `as i32`; `getOr(k, expensive())`
always evaluates the fallback (verified: it prints "evaluated!" on a
hit); `Map.set` of an existing key during iteration traps (kind 11); and
a `let mut` on an immutable read is E0218 with the fix at the call, not
the declaration.

**Change.** (1) Collections without any type information are an error
naming the fix (`Array.new[C]()`, `Array.new(count, fill)`, an
annotation, `Map.new[K, V]()`) with an LSP quick fix; nothing defaults to
`i32`. (2) A tuple bound with `let mut` has writable elements (the tuple
is still a value; the binding is the mutability). (3) `byte`, `u16`, `i8`
and `i16` widen implicitly to `i32` (and `u32`/`i32` to `i64`) in generic
argument positions, collection element positions and `push` — the
widening the language already applies at call boundaries. (4) `getOrInit`
(or a lazy `getOr` through the new `fn` form) takes a closure evaluated
only on a miss. (5) `Map.set` of an existing key during iteration is
allowed (it replaces in place; the iteration order law is unchanged);
insertion during iteration stays a trap. (6) The E0218 fix points at the
declaration.

**Acceptance.** Each of the six has its fixture and its refusal; the
`Array.new()` error carries the fix and the quick fix applies and
compiles; a `Bytes` → `Array[i32]` build reads without `as`; `getOrInit`
prints nothing on a hit; the existing E0218 pins move.

### 73. Variadics

**Why.** `println("a", 1, 2.5)` is E0205: "println takes at most 1
argument". Interpolation is the format string (`"n=${n} x=${x:08.3}"`,
compile-time checked), so printf is not the need — printing several
values, `sum(1, 2, 3)`, `maxOf(xs...)` and forwarding a tail are, and
none can be written.

**Change.** (1) `fn f(a: i32, rest: T...)` — the last parameter only,
homogeneous `T`; the callee sees `rest: Array[T]` (owned, storable);
`T` is inferred from the arguments and must agree. (2) At the call site,
`f(prefix, xs...)` spreads an `Array[T]` or `Slice[T]` as the last
argument, copying prefix and spread into one array. (3) Overload
resolution: a fixed-arity candidate wins over a variadic one at the same
arity; a variadic candidate matches every arity at or above its required
count. (4) `print`, `println`, `eprint`, `eprintln` are heterogeneous
builtins of any arity — each argument formatted through its own `Show`
into the output buffer, operands separated by one space, `println`
ending with a newline (the Go/Python law) — with no packing and no
allocation. (5) Zero-alloc refinement: when the callee never stores
`rest`, the escape pass lowers it to a `Slice[T]` over a caller frame
temp. (6) `#[export]` of a variadic `pub fn` becomes a JS rest parameter
(`(...rest: T[])`); the `.d.ts` says so; LSP signature help shows `...`;
the formatter and the syntax index carry the forms.

**Acceptance.** `sum(1, 2, 3)`, `maxOf(xs...)`, `f(prefix, xs...)` and
`println("a", 1, 2.5, P { x: 1 })` are pinned with exact output
(`a 1 2.5 P { x: 1 }`); the overload law and the heterogeneity refusal
(`fn f(a: i32...)` called with a string) are pinned; the alloc-free
variant's alloc-log reads zero; the exported form's `.d.ts` and glue
round-trip through the Chrome leg.

### 74. `defer`

**Why.** `impl Drop` ties cleanup to a type; a stack-scoped resource — a
counter rolled back on early return, a lock released on every exit path,
a temporary file removed whether the body returns, breaks or propagates
with `?` — has no expression, and the pattern is `let result = body();
cleanup(); return result;` three times over.

**Change.** `defer <statement>;` and `defer <expr>;` register a
deferred action for the enclosing block; the arguments are evaluated at
the `defer` (Go's law); the actions run in reverse order on every exit of
the block — natural end, `break`, `continue`, `return`, a `?` that leaves
the function — through the same exit walks `Drop` uses; a loop body's
`defer` runs per iteration; a trap runs no defers under the default
panic mode (as it runs no `Drop` today — the reference states it), and
under item 129's `unwind` mode, as on item 127's `exit` path, they run in
reverse order up to the export boundary. The keyword is reserved now
(item 77 reserves it).

**Acceptance.** `tests/syntax` pins reverse order, the three exit kinds
and the `?` exit, per-iteration semantics and evaluation-at-defer; the RC
balance checker holds every fixture; the example suite gains a file
cleanup written with `defer`.

### 75. Associated types and constants

**Why.** `std/iter`'s `Lazy[T, U]` carries two parameters because a trait
cannot name its element type; a trait cannot offer a constant its impls
set (`trait Buf { const CAP: i32; }`). Second wave, after items 58, 60
and 61; item 62's `Index` names its element through it.

**Change.** `trait Iter { type Item; fn next(mut self) -> Option[Item]; }`
— an associated type, bound in the impl (`type Item = i32;`), usable as
`T.Item` where `T: Iter`, and an associated `const` with the same binding
law; generic bounds may constrain the associated type (`T: Iter<Item =
i32>`).

**Acceptance.** `std/iter`'s lazy view is rewritten over an associated
`Item` with its driver's output unchanged; an associated const feeds an
array length; the LSP renames through the projection; the errors page
pins the unbound-type refusal.

### 76. Compile-time evaluation, opt-in

**Why.** Lookup tables that are not literals (a sine table, a CRC table, a
normalized weight vector) are built at startup; a `comptime` block would
fold them into data segments and let a const reference a function's
result. Third wave: a large feature (an evaluator in the compiler, a
compile-speed cost), staged after item 75, once the constant aggregates
the tree already carries have shown what still needs it.

**Change.** `const T = comptime buildTable(256);` evaluates a pure
function at compile time under a stated budget (steps and depth), with
the law that a `comptime` call is pure (no externs, no I/O, no clocks) and
refuses otherwise; the result is a data segment (an aggregate constant in
the pool). `comptime` evaluates source the compiler holds: a function that
lives in a binary package is never evaluated (the decisions table's
binary law) and the call is refused by name. Std's range tables are the
first users.

**Acceptance.** A sine table built in `comptime` equals the runtime-built
one bit for bit; an impure `comptime` call and a call into a binary
package's function are each refused by name; the compile-time budget is
recorded on the std build and the compile-speed pin holds.

### 77. Housekeeping before anything else lands on it

**Why.** Three inconsistencies: four bare constructors (`array_new`,
`map_new`, `set_new`, `bytes_new`) are deprecated with a lint (W0202) and
seventeen `Deprecated` doc marks in std — in a pre-release with nothing
published there is nothing to deprecate; the decisions table reserves
`derive` but the lexer does not (item 60 fixes it); and float literals
have no fit law — `1e999` prints `inf` and `1e-400` prints `0.0`
silently, where an integer literal out of range is a compile error.

**Change.** Remove the four constructors, W0202 and the `Deprecated`
marks (the codemod rewrites the tree; item 124's third sweep takes
whatever remains); reserve `defer`, `derive`, `use`, `ext`, `async` and
`await` in the lexer (items 74, 60, 69, 58, 83 — the inflate codec's two
`ext` locals are renamed); the float literal fit law: a literal that rounds
to infinity, or a non-zero literal that rounds to zero, is a compile
error naming the nearest representable neighbors — `inf` and `0.0` are
spelled explicitly.

**Acceptance.** The constructors are gone from the builtins reference and
the examples; `rho lint --list` no longer carries W0202; `1e999` and
`1e-400` are pinned errors while `1e308` and `1e-308` compile; the
reserved-word pins name all six keywords.

### 130. Packed layout, zero-copy views, and the 16-bit float storage types

**Why.** A struct's layout is the compiler's: a vertex, a wire header or a
GPU uniform gets its bytes today by writing field after field into a
`Bytes`, and data read from a host is decoded field by field — the
per-field copy is what every upload and download path pays; and a 16-bit
float exists only as conversion functions.

**Change.** (1) `#[repr(packed)] struct Vertex { x: f32, y: f32, u: u16,
v: u16 }` — a value type with `size = 12` and `align = 1`: fields in
declaration order, no padding, little-endian (the wasm law; `std/bits`
has the byte-order tools); a field is a scalar, a fixed array or a nested
packed struct, never a heap type. (2) `Array[Vertex]` stores its elements
inline and tightly (item 63's element layout, the stride equal to the
packed size), so the backing buffer crosses to the host as a typed-array
view with no serialization — the GPU upload path. (3) `Vertex.view(bytes,
byteOffset)` — a zero-copy view reading and writing fields at
compile-time offsets, bounds-checked at creation: the protocol header,
the video frame block. (4) `sizeOf(T)`, `alignOf(T)` and `offsetOf(T,
"field")` as constants; the constant pool carries packed tables. (5)
`f16` and `bf16` as storage-only scalar types (IEEE binary16 and
bfloat16: no arithmetic; `toF32` is exact; `fromF32` rounds to nearest
with ties to even, answers an infinity of the argument's sign on
overflow and reaches zero through the subnormals on underflow; a NaN
input answers the canonical quiet NaN of the target width and carries no
payload — one law for both widths and for the vector path)
— item 96's `i16x8` load, store and shuffle act on `Array[f16]` directly,
because the standard SIMD proposal has no `f16x8`; the conversion is
software, scalar or four lanes at a time through `i16x8`/`i32x4`, and
both items share one layouts-record entry. Bit fields are not in this
item. A packed struct crosses to JavaScript field by field like any
struct; the views are rho's own. The layout laws land in
`spec/reference/types.md`.

**Acceptance.** `sizeOf(Vertex) == 12`, `alignOf(Vertex) == 1` and
`offsetOf(Vertex, "u") == 8`; an `Array[Vertex]` of 1,000 entries hands
the host one `Uint8Array` view of 12,000 bytes whose contents equal the
field-by-field encoding; a view over a recorded header round-trips
byte-exact; every one of the 65,536 `f16` bit patterns round-trips
through `toF32` and `fromF32` to itself, the NaNs excepted (they answer
the canonical quiet NaN), and the vector conversion agrees with the
scalar one bit for bit on all of them; the escape and RC records are
unchanged;
the layouts record names the packed form.

### 131. Const generics

**Why.** A fixed array's length and a matrix's dimensions are values the
type system cannot name: `impl[R, C] Mat[R, C]` cannot be written, so a
program with a 5×7 matrix has no type to use; the reference's generics
chapter has no value parameter at all.

**Change.** A type parameter may be a `const` of scalar type: `fn eye[R,
C]() -> Mat[R, C]`, `impl[R, C] Mat[R, C] { pub fn transpose() -> Mat[C,
R]; }`, `[T; N]` with `N` a parameter; the arguments are constant
expressions, each distinct argument tuple instantiates under the
monomorphizer's budget, and a generic function cannot fix a value
parameter by arithmetic — `Mat[R, C] × Mat[C, K]` type-checks and
`Mat[3, 3] × Mat[2, 3]` is refused naming the dimensions. Across a binary
package the law is the decisions table's: an instantiation reaches it
only through its list (item 52). The laws land in
`spec/reference/generics.md`.

**Acceptance.** `Mat[3, 3]` times `Mat[3, 1]` compiles and `Mat[3, 3]`
times `Mat[2, 3]` is refused naming `3` and `2`; a `[f64; N]` summing
function instantiates at 4,096 without unrolling; the compile-scaling
pins hold; the reference states the law.

## The JavaScript boundary

### 78. `@play-rho/runtime`, and the glue's own hardening

**Why.** Every generated glue module re-implements the wire protocol —
the `rho_abi` reader, the converters, the view law, the composite
descriptor walk, the WASI shims — as inline code; the error classes
(`RhoOOM`, `RhoExit`, `RhoAbiMismatch`, `RhoFeatureUnsupported`,
`RhoRuntimeError`) are defined inside `load()` so a consumer cannot
`instanceof` them and the `.d.ts` cannot name them; a library using
`std/clock`, `rho_securerandom` or `rho_log` makes every browser consumer
hand-write the `performance.now()` binding, because the glue binds only
`fd_write`/`fd_read`/`proc_exit`/`rho.oom`; every `load()` re-instantiates
from bytes (no `compile()` entry to share a `WebAssembly.Module` across
instances); and the sibling-wasm path reads `arrayBuffer()` before
instantiate.

**Change.** `@play-rho/runtime` (the toolchain's package, version =
the toolchain's) holds the wire protocol once: `readRhoAbi`, the
converters, the view/release machinery, the descriptor walk, the WASI
streams shims, the error classes (exported at module level, in the
`.d.ts`), and default bindings for std's system-service groups
(`rho_clock` → `performance.now`/`hrtime`, `rho_securerandom` →
`crypto.getRandomValues`, `rho_log` → `console`), read from
`rho_abi`'s capability list and overridable through `options.imports`.
The generated glue becomes `import { … } from "@play-rho/runtime"` plus
one wrapper per export; a sibling wasm path uses
`WebAssembly.instantiateStreaming` with a fallback; `load()` accepts a
`WebAssembly.Module` (compiled once, instantiated many times) and a new
`compile()` entry answers one. The vite plugin requires `externs` only
for groups that are not built in. The section is read by item 125's one
reader and nothing else in the package walks a module; the playground's
internal-export list names every specification export (it lacks
`rho_abi_alloc_obj` today). Versions: the package wears the toolchain's
version; the ABI version is the section's own `abiMajor.abiMinor` (item
125) and moves independently of it.

**Acceptance.** The lib-build and boundary suites are green over the
runtime package with the two-library strict-tsc pin holding; a browser
consumer of a `std/clock` library needs no shim; the error classes are
`instanceof`-testable and typed; ten instances from one compiled module
pass the isolation probe; the glue's byte budget shrinks and the
compiler.js budget is re-measured; the Chrome legs pass.

### 79. Tuples and heap-element collections across the boundary

**Why.** A tuple crosses an export today only because the ABI reads it as
a struct with fields `0`, `1`, … — TypeScript sees `{ 0: number, 1: string
}` where rho wrote `(count, name)`, and there is no tuple kind to build
on — and `Array[string]`, `Map` and `Set` of heap elements have no
element-by-element mapping (E0228 names them): a function answering a
list of strings cannot be exported at all.

**Change.** The ABI gains a tuple kind (a fixed-length array mapping,
position-based) and the element-walking kinds: `Array[string]` ↔
`string[]`, `Array[T]` of an exported struct ↔ the class's array, `Map[K,
V]` ↔ a `Map` (insertion order documented), `Set[T]` ↔ a `Set`, with the
copy law (a deep copy on the way out, converted element by element; views
do not apply) and the validation law on the way in (every element checked
before anything crosses, errors naming the index). The `.d.ts` carries
the TS types; the wire layout is the ABI's existing array and table
layouts walked by the runtime package; the kinds take numbers from the
record grammar's reserved range (item 125).

**Acceptance.** The boundary value table's round-trip tests cover each
new kind (out and in), the boundary fuzz covers them, and the validation
errors name the element; `spec/abi.md`'s chapter 4 states the cells; the
`.d.ts` of an export answering a tuple and a `Map[string, i32]` is
strict-tsc clean.

### 80. Closures out, opaque JS references, and `extern "ns" class`

**Why.** A rho closure cannot be handed to JavaScript (the boundary has no
fn-value kind; an event listener is impossible); a JS object — an
`AudioNode`, an event target, a canvas — cannot be named in rho at all;
and a declared extern is a free function, so every host method is a
free function with the receiver as a parameter.

**Change.** Three pieces, in dependency order. (1) *Closures out*: an
fn-value kind in the ABI (table index + environment pointer); JavaScript
receives a callable that enters a `rho_invoke` export; a module-side
registration table keeps the environment alive until the JS side releases
the function (`release` / `FinalizationRegistry`); the re-entrancy law
for calls that go out to JS and back in is stated and pinned, and the
frame budget is saved and restored per entry depth — today every export
entry zeroes it, so a nested entry (an extern's callback calling back in)
clears the outer frame's budget. (2) *Opaque
JS references*: `extern "ns" type Name;` declares an opaque handle — a
reference-counted heap object, `[RC header][namespace][id]`, holding an
id into the host's object table — storable in any rho structure,
comparable with `==` (the same host object), usable only through its
declared members, and never `Clone`: a handle is a capability, `clone`
is refused, and a copy of the binding is an assignment (item 60's law);
the last reference's drop calls `rho_js_release(id)` so the host table
stays bounded; and a handle that would escape across an export is
promoted by the escape pass rather than boxed at every use. (3)
*`extern "ns" class`*: members declared in rho source —
`new(self, …)` a constructor, `static fn` a static, a method with `self`
a method, `get`/`set` accessors — lowered to `rho_extern_<ns>_<member>`
calls with the host binding the object behind the handle; overloads
resolve by arity (the language's law). TypeScript → rho declarations
(item 85) generate these from `.d.ts` files.

**Acceptance.** A rho closure passed to `addEventListener` fires on a
recorded event and the environment stays alive across the call; an opaque
handle stored in an `Array` survives a GC on the host side and releases
its id when dropped (leak-free, host table count pinned); the `extern
class` round-trip test drives a recorded DOM-like object through methods,
accessors, a static and a constructor; the capability page rows name the
groups; the security review (item 88) covers the new kinds.

### 81. Handles: rho objects living in JavaScript

**Why.** An exported struct crosses by value (a plain object), so a large
image, a decoder or a connection cannot be *held* by JavaScript — every
call copies it back and forth; and impl methods are not exported, so the
object's behavior is not callable from the host.

**Change.** A `#[export]` struct may be *handle-exported* (`#[export(handle)]`
or the explicit-mode default for types with methods): its instances cross
as a pointer held by a JS class instance (the `Type.new(…)` of the
dynamic shape, item 52(4), gains a live instance), the type's `pub` impl
methods are exported through the `abi.json` method table (item 52(4)) and
become methods
of the class, `dispose()` and `Symbol.dispose` release the pointer,
`FinalizationRegistry` is the fallback, the instance's live-handle table
refuses use-after-dispose by name, and the value views of the same type
still exist (`Type.fromValue(obj)`). A handle crossing back as a
parameter is checked against the instance and the type.

**Acceptance.** A JS caller constructs a `Decoder`, calls methods,
disposes it and the live-object count returns to zero; a use after
`dispose` is refused by name; a `using` block in TS (explicit resource
management) releases it; the boundary fuzz covers the handle kind; the
`.d.ts` shows `class Decoder { … dispose(): void; [Symbol.dispose](): void }`.

### 82. JS exceptions as `Result`, `Result` as a value

**Why.** A host function that throws ends the rho call with a bare JS
exception the rho side cannot see; on the other side a `Result`'s `Err`
always throws a `RhoError`, so an expected failure in a hot loop (a parse
miss) pays an exception and a `try/catch` that cannot tell a `TypeError`
(argument wrong) from a business error. (The `dynamic` value type this
item once carried is item 132.)

**Change.** (1) A declared extern's group may be `throws`-marked
(`extern "dom" throws fn …`): a host exception is caught at the boundary
and surfaces as the extern's `Result[T, JsError]`, with `JsError {
name, message }` and a trap mode for groups that should not catch.
(2) `[web.results] name = "value"` per export: `Err` answers
`{ ok: true, value } | { ok: false, error }` instead of throwing; the
default stays `"throw"`. The `dynamic` value type this item once carried
is item 132, split out so this item lands whole.

**Acceptance.** A throwing extern is caught into `Result` with the name
and message; a `"value"`-mode export answers both arms and its `.d.ts`
carries the union; a host `TypeError` and a business `Err` are
distinguishable on the JS side without parsing a message.

### 83. Asynchronous calls

**Why.** No host call can be asynchronous: a Promise-returning extern has
no form, so `fetch`, a decoder's `configure`, a worklet's load are out of
reach, and the roadmap's standing decision (callback first, Promise
Integration where the engine has it) has no implementation. Callbacks
alone answer the host; they do not answer the program — a sequence of
dependent host calls written in callbacks inverts every loop and every
`?`.

**Change.** The largest item of its wave, in five slices, each green and
reversible on its own:
1. *Callback-form async externs.* An `async` extern returns at once and
   delivers its `Result[T, E]` to a rho closure when the host resolves —
   through the closure-out machinery of item 80 and the re-entrancy law
   (callbacks run on the host's turn, never re-entrantly inside a rho
   frame); the host-side glue drives the Promise.
2. *`async fn` and `await`, checked.* `async fn f(x: i32) -> T` declares
   an asynchronous function whose future `await f(x)` resolves; `await`
   is legal only inside an `async fn` — elsewhere it is one error naming
   the enclosing function; a future is an ordinary value (storable,
   passable) under a stated law: a second `await` of a consumed future is
   a compile error and a future never awaited is reported by the leak
   check; `?` works across an `await` of a `Result`-answering future.
3. *The lowering.* Each `async fn` becomes a state machine: locals live
   in a heap frame, each `await` is a resume point, the frame is kept
   alive by the pending callback's closure (item 80) and released at the
   last step — an ordinary RC object, under the balance checker and the
   leak check like any other; the frame budget is saved and restored
   across the suspend.
4. *Across to JavaScript and back.* An `async fn` exported to the host
   answers a `Promise`; a host `Promise` awaited from rho enters through
   slice 1; a pending future is cancellable through `cancelled()` (item
   127), and a dropped future's cleanup follows item 129's panic mode.
5. *The rest.* Ordering (callbacks and resumptions run in the order the
   host resolves them, one per turn), timeouts as library functions over
   the clock, the playground's `fetch` against a recorded response, and
   the reference chapter.
The `js-promise-integration` tier stays where it is — item 101's optional
fast path for slice 4 where the engine has it; nothing here waits for it.

**Acceptance.** A recorded-host test resolves an async extern through the
callback form (slice 1); a program that `await`s three dependent host
calls in a loop reads as straight-line code and its output equals the
hand-written callback version's (slices 2–3), with the leak check at zero
and the balance checker green; an exported `async fn` answers a `Promise`
a browser `await`s (slice 4, the Chrome leg); a cancelled loop stops at
its next `await`; a future awaited twice is refused by name; the engine
matrix row records Promise Integration's floors (item 118).

### 84. Declaration polish

**Why.** `///` documentation stops at the `.d.ts`'s door (the declarations
carry the law comments, not the author's); a long-running export blocks
the calling thread with no worker variant; a rho function cannot be an
event listener without item 80; the error a host receives is a
`RhoRuntimeError` in debug and a bare `WebAssembly.RuntimeError` in
release (item 115 carries the release stack); array parameters are typed
`number[] | Int32Array` but a `readonly` array is refused, and
`ArrayBuffer`/`DataView`/`Uint8ClampedArray` are refused where only the
per-type typed array is taken.

**Change.** (1) `///` docs ride the ABI's identity and reach the `.d.ts`
as JSDoc. (2) `#[export(worker)]` on a long export: the runtime package
answers a `Promise` from a worker instance of the same module, the result
crossing by value. (3) A rho function (item 80) is attachable as an
event listener with a typed `Event` from the `extern class`. (4) One
typed error per host: the runtime package's `RhoError` family carries the
rho source location in every build (release through item 115's offset
table) and is the only error a consumer catches. (5) The `.d.ts` types
array parameters as `readonly number[] | Int32Array` (and the per-type
equivalents) and the glue accepts every `ArrayBufferView` over the right
element type — `Uint8ClampedArray`, `DataView`, a view over a larger
buffer.

**Acceptance.** A documented export's `.d.ts` carries the doc; a worker
export answers a `Promise` in the Chrome leg; an event listener fires;
every error a consumer can catch is a named `RhoError` with a location;
`readonly` arrays, `Int32Array`, `Uint8ClampedArray` and `DataView`
arguments pass the boundary tests.

### 85. TypeScript → rho extern declarations

**Why.** Every host binding is written by hand today; a project that
uses ten members of a typed host API declares ten externs and spells
their types twice.

**Change.** `rho externs from <pkg> [-- members …]` reads a package's
`.d.ts` and emits `extern "ns" class …` declarations (item 80) for the
members the project uses — functions, methods, accessors, constructors —
mapping TS types to rho's (item 79's kinds; unsupported members are
skipped and named). The output is an ordinary `.rho` file the project
edits and commits.

**Acceptance.** Generating from a recorded `.d.ts` produces declarations
that compile against item 80's test host and round-trip its members;
an unsupported member is listed; the generated file is formatted.

### 86. Build-time constants and build identity

**Why.** A program cannot know its build: the git hash, the build time,
the version — values the build knows and the source cannot — have no way
into a `const`, so every project carries a generated `.rho` or reads them
at run time. And two builds of one source are indistinguishable in the
module's metadata next to the ABI and compiler versions.

**Change.** (1) `const NAME: T = …;` may be overridden at build time:
`rho build --set NAME=value`, `[build.define] NAME = "value"` in
`rho.toml`, and `define: { NAME: "value" }` on the vite, esbuild and
webpack plugins and the register hook; the value is a literal (int,
float, bool, string) checked against the declared type at compile time
(a mismatch is a compile error naming both); an override of a `const`
the source does not declare is a warning naming the name; the manifest
records the overrides so a rebuild with the same inputs is the same
bytes. (2) `--build-id=none|content|hash|<string>` (default `none`, the
byte-identity law): a `rho_abi` identity field the glue can report and
the capability page can show; `rho run --build-info` prints it.

**Acceptance.** A program prints a `--set` git hash and build time and
`rho test` sees the manifest's values; the vite plugin's `define` reaches
the module with `NODE_ENV`-keyed values; a type mismatch is a compile
error; two builds with the same inputs (including `--set`) are
byte-identical and the existing determinism pin holds; `--build-id=hash`
changes the section and nothing else.

### 87. Optional externs with a fallback; extern-side composite and typed-array parameters

**Why.** A declared extern the host does not bind fails at instantiate —
a module cannot run with a reduced host (a clock-less embedder, a
browser without a device). And an extern's parameters may be scalars,
strings and `Bytes` only: a composite or a typed array cannot be passed
to a host function (`checker/signatures.ts`: "valid future mappings, not
yet wired through the glue's import wrappers").

**Change.** (1) `extern "ns" optional fn …;` declares an extern the host
may omit; the module checks the import object at start and a call to an
unbound optional extern is a compile-time-known trap with a located
record, or the program tests `externBound("ns", "name")` and takes a
rho fallback — the capability page marks optional externs. (2) The
extern side gains the export side's kinds: structs, enums, `Option` and
the typed arrays (`Array[i32]` as a view or copy), through the runtime
package's converters in the import wrapper.

**Acceptance.** A module with an optional extern instantiates and runs
on a host that binds none of its group, taking the fallback; the
unbound-call trap names the extern; a host function receives a struct
and an `Int32Array` view and reads them correctly in the extern tests;
`spec/abi.md` chapter 7 gains the cells.

### 88. The boundary security review rides every new kind

**Why.** `docs/security-review.md` states what reopens it — "a new
boundary surface (a new shim, a glue flavor, a value kind), an ABI
version bump" — and items 78–87 add all three, but no acceptance clause
anywhere says the review re-runs.

**Change.** Every item that adds a boundary kind, a shim or a glue flavor
— the thunks of item 125 with their tag and span checks, the adapters of
item 126 included — lands with: the boundary fuzz extended to the kind, the validation laws
pinned (nothing crosses before every argument is checked; the refusal
names the path), the soak and leak oracles green over it, the review
document's findings section extended and closed, and — for the shims —
the CSP (`'wasm-unsafe-eval'`) and Subresource Integrity story of the
new path written into `spec/abi.md` and the site's deployment page.

**Acceptance.** Each of items 78–87, 125 and 126 names its review extension
in its own acceptance; the review's "what would reopen it" list and the items
agree; the Chrome leg re-probes the browser paths the review read only
(item 119).

### 132. `dynamic`: JavaScript values without a declaration

**Why.** Split from item 82. Code with no declaration to write against — a
JSON-shaped host object, an untyped event payload — has no rho type:
`extern "ns" class` (item 80) and item 85's generated declarations cover
the typed host, not the untyped one.

**Change.** First the cheaper answer: a JSON-shaped host value converted
at the boundary into `std/json`'s `JsonValue` — an element-walking kind
for a host `object` (item 79) — is tried and recorded; it answers most of
the need with no new type. The `dynamic` value type is built only for
what remains: a JS value held opaque, with `dyn.get("x")`,
`dyn.set("x", v)`, `dyn.call("m", args)`, `dyn.index(i)`,
`dyn.as(T) -> Result[T, …]`, `dyn.has("x")`, iteration over a JS iterable
under `for`, and rho values exposed as JS iterables through the runtime
package; `Show` for `dynamic` prints the JSON form. The kind takes its
number from the record grammar's reserved range (item 125) and the
security review (item 88) covers it.

**Acceptance.** A record states what the `JsonValue` boundary did not
answer; a `dynamic` reads a nested host object, calls a method and
iterates an array in a recorded-host test; the fuzz covers the kind's
type tests; the security review names the kind.

## Performance

### 96. Instruction coverage

**Why.** The emitter emits a subset of what the engines offer, and some
of it sub-optimally (`lab/notes/opcode-coverage.md`, to be written with
the item): i8/i16 narrowing emits `shl 24; shr_s 24` where
`i32.extend8_s` is one instruction; an enum `match` lowers to nested
`if/else` with a chain-flag temp (a six-arm match: 16 `if`, 34
`local.set`) where `br_table` is one; the IR is all-temp (`local.set X;
local.get X` adjacent 73 times in one probe module against ten
`local.tee`); identity conversion pairs (`(a as i64) as i32` emits
`extend; wrap`) are not folded; `std/simd` wraps 24 of the
fixed-width proposal's 236 instructions — no `f64x2`, no `i16x8`/`i8x16`
(saturating ops, narrow/extend, shuffles, shifts), no vector compares, no
`bitselect`, no conversions or rounding, no extended loads, no
`i32x4.dot_i16x8_s`; `std/atomic` has no `fetch_sub/and/or/xchg` and no
`wait64`.

**Change.** In order of certainty: (1) `extend8_s`/`extend16_s` for
narrowing; identity-pair folds; `v128.const` for constant splats. (2) An
IR `switch` node for enum matches with contiguous tags → `br_table`;
direct `br_if` for conditions; more `local.tee` in the const and if
shapes (a temp-IR diet, each shape measured against the compile-time
budget). (3) The SIMD families through `std/simd`:
`f64x2`, `i16x8`, `i8x16`, `i64x2`, vector compares and `bitselect`, the
convert/trunc_sat/rounding families, the extended loads, the dot product
— each as a `std/simd` surface over the existing window machinery, the
auto-vectorizer widened to use them where the loop's types say so.
(4) The atomic rmw family and `wait64` in `std/atomic` (item 102 carries
the futex side). (5) Wide arithmetic (`i64.mul_wide_s`) behind the tier
item 101 creates, after measuring it against the native `i64.div_s` the
constant-division strength reduction replaces. Relaxed SIMD stays out (the
settled question at the end of this file). Every sub-item lands with a
lab A/B, bit-identical results where the law says so, and the off-tier
build byte-identical.

**Acceptance.** `lab/results/opcodes.json` records each family's delta on
its kernel (the fir tap loop for narrowing, a dispatch kernel for
`br_table`, the f64 kernel for `f64x2`, an audio kernel for `i16x8`, a
Bytes codec for `i8x16`, the nn dot for `dot_i16x8_s`); the emit tests pin
the single instructions; `std/simd`'s reference lists the new families with
their determinism notes; the engine matrix's SIMD row states the floors.

### 97. Instruction scheduling

**Why.** The fir tap loop's remaining gap is scheduling quality — the
instruction mix and its dependent chain, not the operation count
(`lab/notes/fir-tap-loop-gap.md:131-134`); V8's baseline tier and
wasmtime's Liftoff schedule what the emitter writes.

**Change.** A scheduling pass over the emitted instruction list of hot
functions (those over the inliner's size budget): reordering independent
loads ahead of their consumers within a basic block, under the trap-parity
law (a trapping instruction never moves across another trapping one) and
the memory law (a store never moves across a load of unknown alias). A
probe first (hand-scheduled fir in `lab/`) decides whether the pass is
worth its complexity.

**Acceptance.** The probe record; if go, the pass's A/B on fir and the
compute kernels with bit-identical results and the compile-speed pin
holding; if no-go, the verdict is recorded and this item closes.

### 98. Interprocedural devirtualization

**Why.** The devirt pass in the tree sees the construction of a `dyn` or fn value
only in the same function that calls it; when the concrete type flows in
from a caller, the `call_indirect` stays and the callee cannot inline —
`std/iter`'s lazy chain runs 1.5–2x behind the eager loop where the
callee cannot see the construction (`lab/notes/std-iter-lazy.md:107-114`).

**Change.** A call-graph pass: for a function taking a `dyn`/fn
parameter, the pass finds the call sites whose argument's concrete type it
can prove and specializes the function per concrete type (bounded by the
same budget the inliner uses), leaving the indirect form for the rest;
the monomorphizer's instance budget applies. Escape analysis supplies the
proof for constructions that do not escape.

**Acceptance.** `std/iter`'s lazy driver measures within noise of the
eager loop through two call layers (the record); the instance-heavy
compile-scaling pin holds; the off-build (pass disabled) is byte-identical
and every output bit-identical.

### 99. The pass widenings

**Why.** Each pass refuses shapes it could take, and the lab notes record
the counts: hoist stage B (the header-neutral `allocStruct`/`allocEnum`/
`allocClosure`/`concatN`/`storeField` calls, 1,256 pairs qualify) and
stage C (per-receiver scans, 1,629 pairs — sound, "recorded, not landed");
the counting-loop unrolls do not take unswitch's loops (the counter init
sits outside the guard `if` and the init scan is same-list); the
vectorizer refuses push-built buffers, two-receiver alias pairs and
horizontal reductions; escape promotion refuses boxed enums, a borrowed
field read as a mut receiver, whole-value moves between promoted locals,
branch-select merges and the dying-container move.

**Change.** Five widenings, each with its own proof, pins and A/B:
hoist B then C; the unroll init scan across the unswitch guard; vec's
push-built length tracking (through `rho_array_new_cap` + push), the
alias-aware receiver pair and the horizontal add; escape's boxed-enum
shape (a tag slot plus per-variant payload slots, with item 63's layout
record), the field-read receiver, the whole-value move, the branch-select
merge and the dying-container move.

**Acceptance.** `lab/results/widenings.json` with one block per widening
on its kernel (the receiver-length kernels, the unswitch/unroll loop, the
push-built kernel, the enum-churn kernel); every refusal that stays
refused keeps its byte-identical pin; the compile-scaling pins hold.

### 100. The numeric and optimization-level levers

**Why.** No fused multiply-add (DSP's FIR/IIR and `nn` multiply-add per
tap), no rounding-mode family outside `decimal`'s, no `--opt` levels with
defined semantics, no time-to-first-result column in `rho bench` (the
start-up record under `lab/results/` measured it once, by hand), vtables
duplicated across same-layout instantiations, and the i64 constant
division lowering has not been measured against the native `i64.div_s`.

**Change.** `std/math.fma(a, b, c)` — software, correctly rounded
(Veltkamp/Dekker split), portable; the rounding-mode family lifted from
`decimal` into `std/math` (`div`, `sqrt` and the conversions under a
`RoundMode`); `--opt none|size|speed` with results bit-identical across
levels (`none` for debugging the compiler, `size` favoring the unroll and
inline budgets down, `speed` today's release), orthogonal to the
debug/release profile; `rho bench` records instantiate and first-call
time per engine (time-to-first-result); vtables shared between
instantiations with identical layout, through the type-id registry's
deduplication (item 52(5)); the i64 strength reduction measured against
the native division and kept only where it wins.

**Acceptance.** `fma` is bit-exact against the reference on the recorded
corners (the kernel suite's triple-implementation law); the rounding
family's pins; the three levels' outputs are bit-identical on the corpus
and the size report states the bytes; the bench record carries the new
columns; the shared-vtable A/B on the instance-heavy fixture; the i64
division record with its verdict.

### 101. The reserved tiers: `memory64`, `js-promise-integration`, wide arithmetic

**Why.** Two tiers are reserved in `features.ts` with a probe and no
codegen, and the engine matrix states their floors (memory64: Chrome 133,
Firefox 134, Safari 27.3, Node 24, wasmtime 30, Wasmer none; Promise
Integration: Chrome 137, Firefox 153, Safari 27, Node 26, Deno 2.3.2,
wasmtime never); wide arithmetic has no tier at all, although the
runtimes have it and no browser does. wasm32's 4 GiB ceiling is the first
limit a program will meet.

**Change.** Each tier lands its codegen when a scenario needs it and its
floors are met, behind `[build].features`: `memory64` (the memory import
and the pointer width — a compiler-wide change, staged first as an
evaluation record on a >4 GiB working set); `js-promise-integration`
(item 83's optional fast path for its JS-Promise slice — the callback
form is the portable road and waits for nothing); wide arithmetic (item
96's `mul_wide`). The
browserslist floors are pinned when a tier turns on; the capability page
names the tier; the plain-wasmtime contract pins the default build.

**Acceptance.** One evaluation record per tier under `lab/results/`
(go/no-go with numbers); a landed tier's features are byte-recorded on
the off build and exercised on every engine the matrix names in the
GitHub Actions leg (item 118).

### 102. Threads, phases 2.5–4

**Why.** `std/parallel` carries phase 2; the lab note names what follows:
the futex patterns (handoff, generation counter, barrier) exist only
inside `std/parallel`'s implementation and `wait64` has no surface; the
browser and playground have no worker pool for a threads build (the
COOP/COEP headers the local preview sends for the debugger are the
playground's only threads-adjacent plumbing); the shared region is the
`layout.ts` constant 4096 with no manifest knob; and a worker's trap has
no per-worker record.

**Change.** Phase 2.5: the futex patterns as documented library shapes in
`std/atomic` (`handoff`, `generation`, `barrier`) and `pollI64`/`wait64`.
Phase 3: the browser embedding — `@play-rho/runtime` spawns the worker
pool over the same module bytes and one shared `WebAssembly.Memory`, the
playground's threads mode behind the COOP/COEP headers it can set in
preview and states it cannot on GitHub Pages, the `--workers` law
mirrored in the vite plugin's `workers` option. Phase 4 (if the numbers
ask): per-worker heap regions. Plus `[build].shared-region-bytes` for the
region, and a per-worker trap record when the diagnosis story needs it.

**Acceptance.** The pattern library's two-worker proofs (handoff,
generation, barrier) are deterministic across rounds; a browser page runs
`workers-add` under the runtime package's pool and reads exactly 2N; the
region knob's pin; the engine matrix's threads row is updated with the
browser floors.

### 103. The real-time, atomics, queue and SIMD-lane rows

**Why.** Roadmap Stage 7's remaining rows after threads: no static check
that a real-time callback cannot allocate or grow; atomics at two widths
with no orderings documented; no lock-free queue beyond item 94's SPSC;
no cooperative cancellation or time-slicing for worker bodies; and the
SIMD surface beyond the two lane families (item 96 carries the
instructions, this item the library).

**Change.** `#[real_time]` on a function: the checker proves the function
and everything it calls allocates nothing and grows nothing (the escape
and alloc-log analyses answer), with a located refusal at the first
allocating call — the AudioWorklet scenario's check; `std/atomic` at
8/16/32/64 bits with the orderings stated in the reference (seq_cst
today; acquire/release where the proposal offers them); a lock-free MPMC
queue over the shared region for the worker pools; cooperative
cancellation (a flag a worker checks between chunks) and time-slicing in
`std/parallel`'s chunk loop; `std/simd`'s library over item 96's families
with the SIMD versions of the hot std routines (the FIR, the resample,
the color converts), each agreeing with its scalar version exactly where
the operation is exact.

**Acceptance.** The real-time check pins an allocating callee refused by
name and a clean one passed; the atomics' ordering pins on two workers;
the queue's two-producer two-consumer proof; a cancelled chunked map
stops at a chunk boundary with a clean state; each SIMD routine's
bit-exactness pin against its scalar twin; the scenario's budget
(zero overruns in a minute of callbacks) is measured once and recorded.

### 104. Tree-shaking's Stage 3 remainder

**Why.** A dropped function's string literals are still emitted and an
unused import drags its unit's; there is no per-unit feature switch that
trades size for capability; generic instantiations with identical layouts
duplicate code; the size report has a code/data split and a per-unit view
but no chain of reasons; the generated glue is not
shaken end to end (every `.rho` entry instantiates its whole module on
import; type-only exports ship runtime code); several entry points share
no runtime module; and a small module is never inlined into the glue
below a configurable size.

**Change.** Eight sub-items, each landing whole and independently where
it can: string-pool reachability (a data-segment walk from the live
functions); `[unit.features]`-style switches (a unit's optional surface
compiled in or out by feature); shared code for same-layout
instantiations (with item 100's shared vtables); string-pool dedup; the
size analyzer — per
function, per unit, per data block, with the chain of reasons an item
was kept (`rho build --report=why:<symbol>`); the bundler-shakeable
glue (one wrapper per export, the wasm fetched by the first wrapper
used, type-only and constant-only exports shipping no runtime code) and
several entry points over one runtime module (both ride item 52's dynamic
shape); and the base64-inline threshold (`--inline-max-bytes`) for the
small-module case. The reachability walk here is the one that prunes a
binary dependency at link time — item 52(5) lands that side, this item
keeps the source side it shares.

**Acceptance.** The size budgets in CI drop by the measured amounts
(recorded once per sub-item); an unused import's literals are gone
(pinned on a fixture); `--report=why:std/json.parse` prints the chain;
an app importing only a type from a `.rho` module ships no wasm fetch
(the Chrome leg); two entries share one core instance; the analyzer's
output feeds the "why is my module large" walkthrough (item 123).

## The standard library and the platform libraries

### 105. `std/toml`

**Why.** The project's own manifest is TOML and rho cannot read one: a rho
tool that reads a `rho.toml` — a package's own build step, a config
reader — cannot be written, and a program falls back to a hand-rolled
parser.

**Change.** `std/toml` in the std package beside `json`: `parse(text)
-> Result[TomlValue, ParseErr]` (the document model: tables, arrays,
inline tables, the four scalar types with their literal forms, dotted
keys, multi-line strings), `TomlValue.get(path)`, `format(value)` and
`format(table)` in the canonical style `rho fmt` writes manifests in,
`encode[T]`/`decode[T]` through the synthesized `ToJson`/`FromJson`
shapes where the types fit. It parses the repository's own `rho.toml`
files as its conformance corpus.

**Acceptance.** The TOML corpus (the official `toml-test` cases pinned as
fixtures) passes; every `rho.toml` in this repository parses and
re-formats to the formatter's output; the `.d.ts` and the site's unit
page exist; a claimcheck probe reads a manifest's `[dependencies]`.

### 106. The ordered map joins std; `ini`'s section index

**Why.** `Map` and `Set` iterate in an order unspecified across toolchain
versions, and every report, every export and every deterministic test
wants sorted or insertion order — the ordered map lives in
`@rho-libs/collections`, a dependency a std-only project must add for
the one collection every program eventually needs. And `ini` finds
sections and keys by linear walks — O(S²) on a config file
(`@rho-libs/ini/ini.rho:166,178`; `lab/notes/stdalg-census.md:86-96`).

**Change.** `omap` moves from `@rho-libs/collections` to std (the package
catalog's std row grows it; the collections package keeps the rest), and
`Map.entries()`/`keys()` gain sorted twins (`sortedEntries()`) for the
unordered map. `ini` indexes sections in a `Map[string, …]` built at
parse time.

**Acceptance.** A std-only project imports `omap` without a dependency
(the packages test's acceptance project gains the import); `ini`'s
`getSection` reads in O(1) after parse (the census's timing row
re-measured); the packages catalog test and the site's std pages move.

### 107. The platform libraries' remainder

**Why.** The host bindings carry the bytes across; the libraries that
work on them are the remainder, and its size is the problem: listed
whole — Canvas 2D beyond bilinear, the CPU side of WebGL/WebGPU, the
Web Audio DSP rack, the WebCodecs pipeline — it reads as one item and
lands as none. What follows is the list, cut once: what the first
release ships, and what is deferred and says so.

**Change.** Each library feature lands in its package (`graphics`, `audio`,
`web`) with a kernel, a reference implementation it agrees with (bit-exact
where the operation is exact) and a recorded-host test where a host is
involved; the generated worklet glue (the author writes only signal code;
a module that loads in a worklet scope with no WASI imports) rides item
83 and item 52's `wasi = "none"` tier. *The first release ships:*
- `graphics` — the host decode/encode bridge (`createImageBitmap`, the
  offscreen canvas); a separable Gaussian blur (a box blur and a 3×3
  convolution exist); levels and curves; premultiplied alpha with the
  Porter-Duff operators (only `over` exists); the sRGB, linear and OKLab
  conversions (only HSL exists); Lanczos-3 and area downsampling
  (bilinear and bicubic exist);
- `audio` — band-limited oscillators; the RBJ biquad family in full (a
  low-pass and a high-pass exist); a streaming block interface; an
  envelope generator; the delay-based effects (echo, chorus); one
  convolution reverb (a block convolution and an FFT exist); a
  compressor/limiter; and the STFT;
- `web` (WebCodecs) — the 64-bit microsecond timestamps with a stated
  wrap rule, YUV frame views, and a sequential decode → process →
  encode pipeline;
- the CPU side of WebGL/WebGPU — bounding volumes and frustum culling,
  content generation, the half-float storage types (item 130), and the
  division of labour against compute shaders written down.
*Deferred, and recorded here as deferred:* separable and arbitrary-radius
morphology (the 3×3 forms exist), dithering, anti-aliased shape
rasterization, wide gamut and HDR, parallel tiles (after item 102's
phase 3), skinning, voice management, glitch detection, worker pipelines
with backpressure, camera and screen capture (the async form of item
83), and audio alongside video — each returns as its own item when a
program asks for it.

**Acceptance.** One driver per shipped feature with its reference
agreement; the three scenarios measured once and their budgets recorded
(zero overruns in a minute of callbacks; the target frame rate at 1080p;
a stable frame rate at a stated particle count); the deferred list is on
the site's library pages with its reason.

### 108. The protocol toolkit's first cut, Web MIDI, and the other host APIs

**Why.** The codec package answers a device protocol's byte level —
varints, tagged fields, COBS stuffing and CRC framing are in the tree —
but nothing above it ties a protocol together: request matching and
stream reassembly with resynchronisation have no unit. MIDI, Bluetooth
and HID are named hosts with no binding; and a production page eventually
asks for binary WebSocket/WebTransport frames, streaming files from the
File System Access API, the browser's compression streams, Web Crypto
where the host is faster, and structured clone for IndexedDB. Named
together they read as one item; the first release takes what every
device protocol needs, and the rest is recorded as deferred.

**Change.** *The first release ships:* the protocol toolkit as
`@rho-libs/binary/protocol` — request matching (a pending-request table
with timeouts and sequence numbers) and stream reassembly with
resynchronisation (a stream joined mid-frame finds its next boundary)
over the codec's framing; and Web MIDI as an `@rho-libs/web` module on
the recorded-transcript pattern (message encoding and decoding, SysEx,
the Standard MIDI File reader and writer). *Deferred, recorded here as
deferred:* schema-first codecs (a schema producing the rho
encoder/decoder and the TypeScript types), Web Bluetooth and WebHID (the
Bluetooth attribute layouts, the HID report descriptors), and the other
host APIs — binary WebSocket/WebTransport frames, the File System Access
API, the compression streams, Web Crypto, structured clone — each over
its own extern group with the replay discipline where a recording
exists, each returning as its own item when a program asks for it.

**Acceptance.** The toolkit's units round-trip a recorded stream, a
request matches its reply out of order and times out by name, and the
reassembly recovers from a break injected at every byte position; the
MIDI module round-trips a recorded transcript and a Standard MIDI File
byte-exact, with its lifetime-law tests and capability row; the deferred
list is on the site's library pages with its reason.

## Toolchain, site and documentation

### 111. The LSP's production floor

**Why.** Every keystroke runs a full-project synchronous check on the
server's thread with no `$/cancelRequest` (explicitly ignored) and no
worker — a large project's hover waits behind a re-typecheck; the
importer's check reads the disk, so an unsaved edit in another open file
is invisible to the file that imports it (the code's own comment says
so); and the VS Code extension registers no `implementation` or
`callHierarchy` provider (the server answers both) and marks every code
action `QuickFix`, so refactors and `organizeImports` never appear in the
Refactor and Source menus and `source.fixAll` cannot work.

**Change.** (1) Cancellation and asynchrony: `$/cancelRequest` honoured
at the analysis checkpoints; the analysis runs in a worker thread with
the main thread doing I/O only; a per-file parse/check cache invalidated
by text diff so a change re-checks the changed file and its dependents,
not the project. (2) The open-documents overlay: the project check sees
every open buffer's current text before it reads the disk. (3) The
extension registers `ImplementationProvider` and `CallHierarchyProvider`,
maps LSP `CodeActionKind` to `vscode.CodeActionKind` (refactor and source
actions in their menus), passes `context.only`, and declares the editor
context menus and keybindings.

**Acceptance.** A 200-file project's hover answers under the debounce
window during typing (the LSP suite's timing pin, wall-clock-free: an
instrumented count of re-checked files per keystroke equals the changed
file plus its importers); a cancelled request produces no diagnostics for
the stale text; an unsaved edit in an imported file shows its diagnostic
in the importer; the VS Code integration tests show Refactor → Inline,
Source → Organize Imports, Go to Implementation and Call Hierarchy.

### 112. The LSP's expected surface

**Why.** The server has hover, completion, signature help, definition,
references, rename, symbols, semantic tokens, inlay hints of one kind,
quick fixes, folding, selection, highlight, call hierarchy and links —
and no parameter-name inlay hints, no configuration of any kind, auto
import as a quick fix rather than part of completion, diagnostics without
`relatedInformation` or `data` (item 71), no type hierarchy, declaration or
type definition, semantic tokens without range/delta, no Testing panel
(the `rho test` runner is invisible to the editor), a debugger without
`setVariable` or conditional breakpoints, and a hand-written JSON-RPC
client in the extension instead of `vscode-languageclient`.

**Change.** Parameter-name inlay hints at call sites (quiet on
single-argument calls and where overload resolution is uncertain, the
roadmap's rule); `workspace/configuration` and `initializationOptions`
(`rho.inlay.*`, `rho.lint.*`, `rho.format.*`); auto-import through
completion's `additionalTextEdits`; diagnostics carrying item 71's notes
and `data`; `typeHierarchy`, `declaration`, `typeDefinition`; semantic
tokens `range` and `delta`; the Testing panel (`TestController` over
`rho test --list`, run and debug through `rho-dap`); `setVariable` and
conditional breakpoints in the debugger; `vscode-languageclient` for
cancel, progress and dynamic registration.

**Acceptance.** The LSP suite pins each (inlay kinds, configuration
change re-publishing, completion with an import edit, a `relatedInformation`
note, the Testing panel's run and debug in the VS Code integration test,
a conditional breakpoint in the DAP test); the feature-parity test lists
the new capabilities.

### 113. The prettier plugin

**Why.** The formatter is canonical and good, and the one editor
integration most teams already run — prettier — has no plugin; the
repository has no prettier file at all.

**Change.** `prettier-plugin-rho`: `languages.rho`, a parser that runs
`formatResult` and returns the canonical text, a printer that emits it —
"a thin client, never a second formatter"; the `unplacedComments` law
kept (the plugin returns the source untouched, as `rho fmt` does). The
old repository's two contracts move over: fixpoint (`fmt∘fmt` is `fmt`)
and parity (the plugin's output is `rho fmt`'s, byte for byte).

**Acceptance.** Both contracts as tests over the examples and the std;
a `.prettierrc` in the repository runs it on `examples/` in CI; the VS
Code extension's formatter and the plugin agree.

### 114. The bundler plugins: locations, HMR, a compile cache, declarations before type-checking

**Why.** esbuild carries a `.rho` error's `file:line:column` only inside
its text — `errors[].location` is missing — so the editor never points at
the `.rho` line;
the vite plugin has no `handleHotUpdate` — a `.rho` edit reloads the
page and loses the wasm state — and no error overlay; every plugin
recompiles on every cold start, and the vite plugin compiles each
imported unit once more standalone just to write its `.d.ts`, so an
n-file project compiles n+1 times per load; `.d.ts` files are written
only when vite touches a `.rho` file, so `tsc --noEmit` on a fresh
checkout fails before the first `vite build`; a glue/ABI mismatch is
found only at runtime in the page although `package.json#rho.abi` names
it; dev mode inlines the wasm as base64 with a per-byte decode loop;
and the plugin's injected `main()` bypasses the glue wrapper, so a
debug build's trap in `main` has no rho location.

**Change.** Error locations (esbuild `errors[].location`, webpack
`loc`); `handleHotUpdate` with a decline-and-reload or a state-preserving
re-instantiate plus an overlay event; a shared compile cache keyed on
(source hash, manifest, mode, features, `define`) under `.rho-cache/`,
used by the CLI and all four plugins, with `.d.ts` derived from the
project compile's ABI instead of a second compile; declarations written
at `buildStart` for every `.rho` under the root (and `rho dts --project`
for CI); the build-time ABI check — a module whose `abiMajor` differs from
the runtime package's, or whose `abiMinor` exceeds it, fails the build
naming both numbers and the fix (the package's `rho.abi` field carries
them; the toolchain version is no part of it; the check is stricter than
the reader's law on purpose — a build controls both sides, and a reader
never refuses a minor); dev mode serving the wasm as a URL asset;
`main` routed through the wrapper.

**Acceptance.** The esbuild/vite tests show the `.rho` line in the
reported location; an HMR test edits a `.rho` file and asserts the
overlay or the reload law; the cache test counts compiles per load (one
for the project) and proves the hit path byte-identical; `tsc --noEmit`
passes on a fresh clone before `vite build`; a runtime package of another
`abiMajor`, and one whose `abiMinor` is lower than the module's, each
fail the build naming both numbers; the dev bundle carries no base64.

### 115. Source maps — the DevTools layer

**Why.** In a browser, a release build's trap is a bare
`WebAssembly.RuntimeError: unreachable` and the stack shows
`wasm-function[42]:0x1a3` — no rho line anywhere, no `.rho` file in the
Sources panel, no breakpoint in rho source; the debug build's location
lives only in `RhoRuntimeError.message`, not clickable. V8 reads a
`sourceMappingURL` custom section and maps wasm frames to the original
files (its dialect: one map per module, a single-line `mappings`,
generated column = module byte offset, line only); Firefox 69+ shows
mapped sources and breakpoints (console mapping has open bugs). Source
maps cannot show a rho value — the rho-native debugger stays primary
(decisions table).

**Change.** `rho build --sourcemap[=embedded|external]` emits
`<name>.wasm.map` (Source Map v3 in V8's wasm dialect) and the
`sourceMappingURL` section, independent of `debug` (code generation
unchanged; the off build byte-identical): mappings at every instruction
that carries a span (the trap sites already do), every statement boundary
(the debug step sites' spans, collected without the spill machinery) and
each function's entry; `sourcesContent` embedded by default. The same
offset→line table rides the release glue (item 78's runtime package):
`Error.stack`'s `wasm-function[N]:0x…` frames are translated to
`fn (src/main.rho:12:3)` in `RhoError`, and the playground's error panel
marks the line in release builds. Two probes precede the emitter work:
the CDP `Location` encoding for wasm and the `Error.stack` offset base.
The vite plugin serves the `.map` beside the wasm in dev and emits it in
build; esbuild and webpack emit it likewise.

**Acceptance.** The Chrome leg: a trapping program's console stack names
the `.rho:line`, and a breakpoint set on a `.rho` URL (`Debugger.
setBreakpointByUrl`) hits; the unit pin: the map maps the `rho_trap`
call site's module offset to the trapping line, and the off build is
byte-identical; the release glue's `RhoError.stack` carries rho frames
in the Chrome leg; `spec/abi.md` gains "Source maps (optional)" and the
Debugging page shows both layers.

### 116. The CLI's machine-readable surface

**Why.** `test` has no JUnit or JSON reporter, `lint` no SARIF or JSON,
`fmt` only a diff; a usage error and a compile failure exit with the
same code; and there is no global `--quiet`/`--verbose`.

**Change.** `rho test --reporter junit|json`, `rho lint --format
sarif|json`, `rho fmt --format json`; exit 2 for usage errors against 1
for compile failures (bench's gate keeps its own code); `--quiet` and
`--verbose` as global flags with the per-command logs keyed to them.

**Acceptance.** Each reporter's schema is pinned on a fixture and a CI
workflow consumes the JUnit and SARIF outputs; the exit-code law is in
the CLI suite and every manual's *Exit* row.

### 117. Packaging: incremental builds, API stability, publishing

**Why.** Builds are whole-project (a watch mode landed, no invalidation by
file or function, no cache, no scaling test on a large code base); no
tool diffs a package's public API between releases against semver; and
the publish shape is built and tested but the flow — npm, the VS Code
Marketplace — is unwritten (the word to publish is the owner's, section
"Owner decisions"). Installing dependencies is npm's job and stays
there: `rho.toml` carries no registry resolution, no git resolution and
no lockfile (`manifest.ts` says so), and a binary package is a `*.wasm`
and its section (the decisions table) — no intermediate form is shipped.

**Change.** Incremental and parallel builds over the compile cache (item
114) with invalidation by file and function and a scaling test on a
synthetic 2,000-file project; `rho api diff <from> <to>` classifying each
public-API change against `spec/versions.md`; the publishing runbooks
(`rho package`'s tarball, the npm dist-tag law of `spec/versions.md`, the
Marketplace package) in `docs/release-gates.md`.

**Acceptance.** The scaling test's compile time is recorded and the
regression gate watches it; an incremental rebuild after a one-function
edit re-emits that function and its callers only; `rho api diff`
classifies a sample of breaking, additive and patch changes correctly;
the runbooks' steps are the ones the release workflow runs.

### 118. CI: the engine matrix as GitHub Actions legs

**Why.** The engine matrix is measured by hand (`tools/enginematrix.mjs`
runs Chrome; Safari's contract leg is opt-in on one machine; Firefox
has no driver — "Firefox remains unpinned"); the lab measures JSC and
bun on one laptop. No workflow runs them, so a browser regression in
Firefox or Safari is found by a user.

**Change.** GitHub Actions legs (never the local gate, which stays
`pnpm build && pnpm test`): the browser contract suite under Firefox
(geckodriver) and Safari (the macOS runner's `safaridriver`) beside
Chrome; the engine-startup bench leg for JSC (the macOS runner's JavaScriptCore)
recorded per commit as the regression flags read them, and for
SpiderMonkey only where Mozilla ships an official prebuilt `jsshell` for
the runner — a nightly bench, never a build of the engine; the interop
round-trip legs of item 79–88 under the three browsers. Slow legs stay
separate scripts and separate workflow jobs; the fast suite stays
wall-clock-free.

**Acceptance.** The workflow files run the three browsers and the JSC bench
leg green on the composite (the SpiderMonkey leg when its prebuilt
exists); the bench legs upload their records;
`docs/engine-matrix.md` is regenerated from the legs' output and says
which cells are CI-measured.

### 119. The security report policy and the Chrome re-probe

**Why.** There is no `SECURITY.md` and no stated way to report a
boundary bug; and the security review's risk 6 was "reviewed by reading,
not probed under Chrome" — the browser legs were never re-probed where
users run them.

**Change.** `SECURITY.md` beside the changelog discipline: supported
versions, the private reporting address, the response window, the
disclosure law; a CI leg that runs the boundary fuzz's recorded
adversarial corpus through the production glue in headless Chrome and
asserts the same refusals Node answers; the review document's risk 6
closed by the leg.

**Acceptance.** `SECURITY.md` exists and the release checklist names it;
the Chrome corpus leg is green and the review's findings section records
its closure.

### 120. The LSP's degrade laws

**Why.** The server's correctness under failure is not stated: a hung
compiler, a crashing analysis and a document too large to analyze in
time each have one behaviour today — the request fails or waits — and
nothing promises that a failure never publishes stale diagnostics.

**Change.** Five laws with tests: a per-request timeout and an analysis
timeout; a failed analysis publishes nothing for that text (never stale
diagnostics for new text); repeated failures latch a degraded mode that
says so in the status bar and recovers on the next success; a startup
self-check of the compiler's identity against the artifact's recorded
hash, inert on mismatch; and a document above a size threshold is
skipped with a single "too large to analyze" diagnostic rather than
served half-way.

**Acceptance.** Each law has a test in the LSP suite (a mocked hanging
analysis, a throwing one, an oversized document); the extension shows
the degraded state.

### 121. The site: typed lesson blocks, interactive stdin, the three time caps

**Why.** The site's guide cards compile only where a card documents a
result; the playground's stdin is pre-filled text or a file, so
`readLine()`'s interactive form cannot be taught; and the runner has one
time limit for run, no named cap for the compiler or for the engine
download.

**Change.** (1) A typed block model for the guide pages (`h`, `p`,
`list`, `code`, `table`, `note`, `rho`, `quiz`) with every `rho` block
compiled and run by a corpus test against its stated output — in the
`tests/examples/*.test.rho` manner (expectations in code, never in
comments) — and every number the prose quotes recomputed by the same
test; quizzes carry one keyed answer. (2) JSPI interactive stdin: the
`fd_read` shim suspends through `WebAssembly.promising` and the page
offers a terminal line, with the pre-filled form as the fallback where
JSPI is absent. (3) Three named caps with their own copy — the engine
download, the compile, the run — the runner's limit covering only the
run.

**Acceptance.** The corpus test fails on a drifting block or number;
the interactive lesson runs in the Chrome leg under JSPI and falls back
without it; each cap's message is pinned and the compile hang has its
own.

### 122. Examples for the threads tier

**Why.** The threads tier and `std/parallel` are in the tree and no example under
`examples/` uses `std/atomic`, `std/parallel` or `--workers`
(`lab/notes/testaudit6.md:107-135`).

**Change.** Two examples on the showcase's law (general capabilities
only): a parallel image filter over `std/parallel`'s map with the
deterministic reduction, and a producer/consumer pipeline over the
shared region; both run single-threaded by default and under
`rho run --workers N`, with the example tests pinning identical output.

**Acceptance.** `tools/examples.test.mjs` runs both clean and leak-free
at workers 1 and 4 with byte-identical output; the site's example pages
carry them.

### 123. The documentation sync

**Why.** The planning documents contradict the tree and each other:
roadmap Stage 7 says "Not landed" of threads and "none of the host
bindings exist yet" of five bindings, and lists source maps and DWARF as
remaining after the Debugging decision; `spec/1.0-target.md` says "a file
is a module" and excludes attributes that landed; `spec/versions.md`
says "todo.md, items 1–16"; `types.md` calls slice phase 2 out of scope
and shows it landed; `style.md`'s diagnostic table stops at E0213; the
std README and `spec/internals/abi.md` describe the pre-package and
pre-`stdRoot`-removal shapes. Four spec preambles are missing: what is
defined behavior (which wraps, what traps, what is UB inside the sandbox),
the determinism law (two layers: same compiler, same bytes; any compiler,
same behavior),
the float literal fit law (item 77), and the string-building warning
(hot concatenation uses `Bytes` or `join`).

**Change.** One pass, one commit per document, the four spec preambles
first — they state laws the reference assumes, and nothing else waits on
them: the roadmap's §3–§11
describe what has landed and point here for what remains (its
"Remaining" lists retire into this file); `1.0-target.md` takes the module
law of `spec/reference/modules.md` and the attribute grammar;
`versions.md` names this file's current items; the reference's stale sentences, `style.md`'s
table, the std README and `internals/abi.md` regenerate or update; the
four preambles land in `spec/charter.md` and `spec/reference/types.md`;
`spec/style.md` gains the string-building rule; an ecosystem document
(`docs/ecosystem.md`) states each package's Goal, Depends on, Shape and
Acceptance law; `AGENTS.md` keeps the map and moves the measurement and
wall-pin detail to `docs/development.md`; the migration guide and the
"why is my module slow or large" walkthrough follow item 104's analyzer.
A freshness pin (the kind the errors page already has) ties each
document's "landed/not landed" sentences to the tree where a test can.
The pointer law of this file's header is enforced here for the documents
this item touches (item 124 sweeps the rest of the tree): an "item NN"
citation is replaced by the spec section that states the law, the
decisions table above moves into `spec/charter.md` and the reference
chapters, and the census test of item 124 keeps every document, comment
and tool free of todo citations.

**Acceptance.** `git grep` for the stale sentences is empty; the
four preambles are in place and the errors-page-style freshness pin
covers the roadmap's landed statements; the ecosystem document names
every package; the site's spec pages regenerate.

### 124. The cleanup pass — no work records, no dead comments, no compatibility code

**Why.** The tree carries its own history. Work records sit in comments and
documents — lines matching the census's own patterns over the census's
scope, counted 2026-12-22: 106 citing a todo item, 29 naming a lane, 35
saying "phase N" and 3 "wave" in the planning sense, and 10 TODO/FIXME
notes that are notes to self — and paragraphs narrating what a change
did rather than what the code does. Compatibility code survives a
compatibility problem the project does not have: nothing is published,
yet the glue keeps "the legacy bare
spellings" for an unnamed module (`packages/cli/src/glue.ts:128,746,802,
830,936,1258`), the four deprecated bare constructors and W0202 answer the
retired spellings, the three `../std/<stem>.rho` key layers the module law
was to remove still hold 24 sites under `packages/` and `demo/`, and
the ABI reader tolerates older record shapes. Each of these is a path a
reader must understand, a test must keep green and a new item must work
around.

**Change.** One pass over the whole tree, in three sweeps, each its own
commit, after the in-flight lanes have merged so no file is shared:
1. *Work records.* Every citation of a todo item, a lane, a phase or a
   wave leaves `spec/`, `docs/`, `lab/notes/`, every source comment and
   every test name; the law a citation pointed at is stated where the
   citation stood. TODO/FIXME notes are triaged: a note that describes work
   becomes an item here or is deleted; a note that states a law becomes a
   plain sentence. Narration — "previously", "used to", "no longer",
   "the old shape", dated notes, who-changed-what — is deleted, not
   reworded.
2. *Dead comments.* A comment states a law, a why or a contract — never
   the obvious, never a commit. Comments that restate the code, repeat a
   neighbouring comment, or explain a change rather than the thing are
   removed; the compiler's long narrative headers are rewritten to the law
   they carry (the law stays, the story goes). The std's unit headers keep
   their module doc (`///`) and lose their history. The AGENTS.md law
   "comments are only comments" gains its second half: a comment is also
   never a record.
3. *Compatibility code.* The tree accepts exactly the current spelling and
   the current ABI version, nothing else: the deprecated bare constructors
   and W0202 go (item 77 if it has not landed first), the glue's unnamed-
   module legacy branch goes (a module is named or the build refuses), the
   `.rho`-in-an-import tolerance and every "accepts both spellings" path go,
   the `../std/<stem>.rho` key layers and their tests go, the ABI readers
   stop carrying a version history (item 125 gives the section its grammar;
   this sweep removes the narrative), and every
   `compat`/`legacy`/`fallback` identifier is either the law under its
   right name or deleted.
A census test holds the result: the banned vocabulary is narrow and
mechanical — `item \d+`, `lane-`, `TODO`, `FIXME` — and may not appear in
a comment or a document outside this file and the changelog (the law's
own words — `legacy`, `backward`, `deprecat` — name what the code
refuses and stay; the narration words — `previously`, `used to`, `no
longer` — are swept by reading in sweep 2, not by the census), and
`git grep` for the
retired spellings and keys is empty.

**Acceptance.** The census counts read zero for each category over
`packages/*/src`, `tools/`, `spec/`, `docs/`, `lab/notes/` and every
package's sources; `git grep '\.\./std/'` over `packages demo` is empty;
the glue has no unnamed-module branch; an import with `.rho` and a bare
constructor are refused outright with their fixes; the ABI reader refuses
every version but the current one by name; `pnpm build && pnpm test`,
claimcheck, `rho fmt --check` and `rho lint` are green; the site's spec
pages and the errors page regenerate; no comment that states a law was
lost (the pass is reviewed diff by diff, and the reviewers' law is the
header of this file).

### 125. The ABI, scoped: the JS path's rules, a self-describing section, and the core link

**Why.** The `rho_abi` section is positional with one integer version
(`RHO_ABI_VERSION = 8`): every addition so far — parameter names, slot
offsets, parameter defaults, the feature list, the capability list, the
exported-type table — was inserted at a fixed offset and bumped the
number, so every reader of every other version refuses, and the spec's
promise that "additive changes may ride a minor" has no mechanism behind
it. Six hand-written walkers parse it (`readRhoAbi`, `readRhoAbiFeatures`,
`readRhoAbiVersion`, the glue's inline walker, the hand parsers of two
tool tests) and already disagree in their words (`abi.ts`'s header says
"ABI v6"). The glue reads and writes rho's **heap objects** from the
section's recorded offsets, allocating with `rho_abi_alloc_obj(size, tag)`
and writing variant tags the module never checks — every RC, allocator or
heap-layout change is an ABI change, and a hostile host's tag is a
control-flow hazard. Nothing states what happens when modules from
different compiler versions meet, when a dependency ships as a `*.wasm`
with no source, or when a foreign module has no section at all.

**Scope.** This ABI serves two consumers only: the JavaScript host and
rho↔rho linking — the one thing a shared heap gives that no standard does.
Everything outside them — non-JS hosts, foreign languages, composition,
binary-only distribution to the world — is the component model's job
(item 126), and nothing here is built for it.

**Change.**
1. *Layer 0 — the core calling convention, as rules and not a type list.*
   Scalars pass as their wasm types (`bool` 0/1 and `char` a scalar
   value, validated in wasm). `string`, `Bytes` and scalar arrays cross
   as **owned transfers**: parameters are allocated by the host through
   `rho_abi_alloc` and owned by the module; a rich result is one i32 freed
   by `rho_abi_free`, the module walking the disposal itself. A **flat
   scalar struct and the scalar slots of a boxed enum** cross as
   multi-value (at most 16 slots; beyond, a pointer): the compiler emits a
   thunk per such export as an ordinary IR function injected before the
   escape pass, so the whole pass chain and the RC balance check see it;
   the thunk validates variant tags, ranges and spans in wasm, and an
   invalid value is a deterministic trap (a new trap kind, "invalid
   boundary span"). Every other composite stays in heap form, described by
   the section. Three ownership classes are stated once: owned blob, owned
   heap reference (the handle of item 81, released through
   `rho_release`), and borrow — **only** on the extern import side and
   between rho modules. The trap is read through a new specification
   export `rho_trap(ptr, cap) -> len`; every export entry clears the trap
   record, and `reset` requires an outstanding count of zero. The
   specification export names are **frozen now**: `memory` (imported as
   `rho.memory` under threads), `rho_abi_alloc`, `rho_abi_alloc_obj`,
   `rho_abi_free`, `rho_trap`, `__rho_live_objects`.
2. *Layer 1 — the section as the module's complete self-description.* An
   8-byte fixed-width prologue with no LEB — `[u16 abiMajor][u16 abiMinor]
   [u16 coreMajor][u16 coreMinor]` — so a host that only reads a trap or
   memory compares two u16s and parses nothing. Then records: `[u8 kind |
   bit7 must-understand][u32 byte length][payload]`; a reader skips an
   unknown record whose bit is clear, refuses one whose bit is set naming
   the record number, refuses a duplicate or a missing required record,
   and every record's payload must be consumed exactly. The records:
   identity (compiler version; the build id of item 86 as a content hash),
   features and capabilities (name lists, an unknown name refuses by
   name), **types** (a pool of the module's *concrete* types — no type
   parameter crosses a binary interface: node id = index, a by-value edge
   may reference only smaller ids, a cycle goes through a `type-ref` leaf
   and a by-value cycle refuses in O(1); one node per instantiated type,
   keyed by its **structural content hash** — the bytes of the node's
   canonical encoding — never by a compiler's mangled name, so two
   separately compiled modules that name the same struct share one id),
   **layouts** (the heap form's
   header size, field offsets and widths, variant packing, string form,
   and a `layoutFamily` name — object internals only, never the RC
   semantics), exports and imports (signatures by type id; attributes
   `default`, `doc`, `by: value|handle`, `results: throw|value`; each
   import's origin: rho core, a rho module, a host group, WASI),
   exported-types (the `#[export]` types' constructors and methods, for
   handles), and under `--lib` the `link` record (`$a…` exports keyed by
   **signature content hash**, the type keys for the registry) and the
   `core` record. VALUE kinds: 0..15 assigned, 16..127 reserved, 128..255
   refused; every kind carries a feature name so a refusal says "needs
   `handle`", and an unknown kind makes **that one export uncallable**,
   never the module. Byte identity: fixed-width lengths, canonical LEB
   elsewhere (overlong refused), fixed record order.
3. *Versioning.* `abiMinor` rises once per allocated number and never
   refuses. `abiMajor` rises only when the prologue, the record header, the
   meaning of a known kind or a Layer 0 rule changes — and it refuses,
   naming both numbers and the fix. `coreMajor`/`coreMinor` version the
   core (Layer 2) and rise only for the core, with `coreMajor↑ ⇒
   abiMajor↑`. After a release: a reader of major N+1 also reads N for one
   compiler-major window, then refuses with "rebuild with rho ≥ x.y"; no
   migration shim is ever written. The rule is written into the spec now;
   no code implements it until a release exists.
4. *Layer 2/3 — the core and the four link cases.* The core (allocator, RC
   header, container layouts, trap record, shadow stack, type-id registry)
   is frozen within a `coreMajor` as the compiler's code-generation
   contract. (a) *rho↔rho from source*: the same compiler, the same core.
   (b) *rho against a precompiled rho `*.wasm` with no source*: the package
   ships the module and, optionally, `abi.json` (the section as JSON for
   tools — the section is the truth); the consuming compiler reads it with
   the one reader and type-checks against the types, signatures, defaults
   and docs it carries; linking is dynamic — a core instance, the
   `$name` door of every export, type ids resolved at instantiation by
   `rho.core.register_type(key)` with equal structural keys deduplicated.
   The surface is concrete (the decisions table): a generic `pub` item of
   a binary package is callable only in an instantiation the package
   lists under `[lib.instantiate]` in its `rho.toml` — each listed one is
   compiled into the module and owns a `$name` door — and an unlisted
   instantiation is refused by a new E-code naming the two fixes (depend
   on the package's sources; ask its owner to list it). The consuming
   compiler prunes the linked module to the doors the program reaches
   (bodies → `unreachable`, unreferenced data segments dropped, module
   and section rewritten together). A new command `rho abi <file.wasm>`
   emits the `.d.ts`, the `abi.json` and the capability list of any rho
   module. (c) *rho against a foreign
   module with no section*: a C-shaped signature under
   `extern "m" "f"`, the foreign module importing rho's `memory` — shared
   memory is the whole contract, composites are item 126's business. (d)
   *modules from different compiler versions*: `abiMinor` never matters;
   they link when `coreMajor` is equal and each side's required
   `coreMinor` is met by the running core, refused with both named.
   During the toolchain's 0.x a core change rebuilds every dynamic library
   with the toolchain — the rebuild is the fix — and the law is written
   into the user docs; a host may run several core generations side by
   side in separate memories, with the same reader.
5. *One reader.* `readRhoAbi` is written once, in `@play-rho/runtime`;
   every consumer that walks a section today — the compiler's own
   feature and host readers, the glue's inline walker, the declarations,
   the LSP, the capability page, a consuming compiler and the hand
   parsers of the tool tests — imports it, and its own walker is deleted.
   The one duplicate the law allows is the conformance test's parser,
   written from the spec alone. The numbering starts at abi 1.0 / core
   1.0 in slice 1 and the numbers 1..8 leave the tree.
6. *What this item does not build*, because item 126 or the standards
   replace it: a static merger of precompiled modules, `.raw` shim exports,
   composite values for foreign modules, and the interprocedural
   parameter-escape summary that would let a flat parameter skip its
   object entirely (the flat thunk lands without it; the summary is a
   later performance item).
7. *Slices*, four, each green and reversible and merged in order. *Slice
   1 — the grammar:* the prologue, the record grammar, the type pool with
   its structural keys and the one reader (the old fields ride the new
   grammar unchanged); the numbering starts at abi 1.0 / core 1.0 here and
   the old integer leaves the tree. **Until slice 1 lands, no item adds a
   section reader or a field to the positional layout.** *Slice 2 — Layer
   0 and the glue:* the glue's no-ABI-change cleanups (the
   `Object.keys`/`Set` walk of the composite check replaced by a per-field
   check, the view refreshed once per allocation); the frozen
   specification export names; the `rho_trap(ptr, cap) -> len` export,
   every export entry clearing the trap record and `reset` requiring an
   outstanding count of zero; the three ownership classes and the
   "invalid boundary span" trap kind written into the spec; then the
   `canonical` attribute with the heap form still emitted, the flat thunks
   under `[abi] canonical = "flat" | "off"`, and the enum slots.
   *Slice 3 — the link only:* the `$name` doors, the instantiation lists,
   the link-time pruning, the link keys and `rho abi` (item 52(5) carries
   the same work from the linking side). *Slice 4 — the spec:*
   `spec/abi.md` rewritten as the four layers, the numbering frozen at
   1.0.

**Acceptance.** The conformance test's grammar leg parses the section by
hand from the spec alone; a forward-compatibility leg reads a section
carrying an unknown clear-bit record and skips it, a set-bit record
refuses naming its number, another `abiMajor` refuses naming both numbers,
a higher `abiMinor` loads, reserved record and VALUE kinds refuse by
number, a missing or duplicate required record refuses; an unknown VALUE
kind leaves its export uncallable and the others callable; the pure-load
leg instantiates with the three WASI shims after the section is corrupted
and still runs leak-free (a custom section never invalidates a module);
the bytes of a module's section are recorded once under
`lab/results/abi-section.json` and two builds match; the link legs load
two modules of different `abiMinor` against one core, refuse a differing
`coreMajor` and an unmet `coreMinor` naming both, load a precompiled
`*.wasm` dependency from its section alone, and load a foreign module
under the shared `memory`; a recursive type (a linked list's node) is
described through a `type-ref` leaf and a by-value cycle refuses; a type
described by two separately compiled modules resolves to one id; a
consumer that reaches two of a dependency's forty exports links only
those two bodies; an instantiation absent from a package's list is
refused with both fixes; a module built by a newer toolchain loads on an
older runtime package whenever `abiMajor` is equal — a higher `abiMinor`
never refuses, its unknown clear-bit records are skipped, and only an
unknown must-understand record refuses, by number; `rho abi` on a library
reproduces the `.d.ts` its source build emits; a grep test finds no second
section walker outside the conformance test; the flat-struct calls are
recorded A/B under `lab/results/` with the thunks on and off; the boundary fuzz covers the
thunk's tag and span checks; `pnpm build && pnpm test`, claimcheck, `rho
fmt --check` and `rho lint` are green; the site's spec pages and the
errors page regenerate.

### 126. `rho build --component` — the stable face for everything that is not JavaScript

**Why.** The ABI of item 125 is deliberately scoped to the JavaScript host
and rho↔rho linking; the rest of the world — wasmtime, Spin, wasmCloud,
plugin systems, libraries written in any other component-model language —
has a standard for exactly this: the WebAssembly component model, whose
canonical ABI (record, variant, list, option, result, string; `cabi_realloc`)
is maintained outside this project and consumed by toolchains in C, C#,
Dart, Go, JavaScript, Python, Rust and MoonBit, with WASI 0.3 (stable) on
top of it. A rho library cannot be loaded by any of them today; the
backlog's answer ("a WIT layer over `rho_abi`") names the goal and no
mechanism.

**Change.** An output target, not a second ABI: `rho build --component`
(or `[build] component = true`) builds the same core module and (1) emits a
WIT world from the `#[export]` surface — every export an interface
function, every exported type a WIT `record`/`variant`/`list`/`option`/
`result`/`tuple`, `map` and `set` as a list of pairs, defaults as
optional parameters, docs as WIT doc comments; (2) emits the canonical
lift/lower adapters **for this target only**, from the type pool and by
the same alignment, flatten and discriminant rules Layer 0's flat subset
borrows from the canonical ABI (so the two never disagree), with
`cabi_realloc` on this path and `rho_abi_*` on the JavaScript path;
(3) embeds the component in an offline step the way `--wasm-opt` runs
(`wasm-tools component embed`, located like `wasm-opt`, refused with the
install hint when absent). The 0.1.0 face is **exports and synchronous
calls**: scalars, `char`, `string`, `Bytes`, lists, flat and heap-form
records, variants, `option`, `result`, tuples; an export whose signature
carries a handle, a closure or a dynamic value is refused from the
component face with a message naming the kind, and the core module still
builds. Imports from WASI 0.2/0.3, `future`/`stream`, sockets and HTTP are
**not** in this item (the backlog's WASI 0.3 import face). The generated
WIT is versioned with the package — `rho:<pkg>@<major>.<minor>` for the
toolchain's own packages, and a manifest key (`[package] namespace =
"acme"`) for everyone else, because a WIT namespace is a producer
convention and not a registry — so a consumer's WIT semver is the
compatibility contract, uncoupled from rho's core.

**Acceptance.** The emitted WIT parses with `wit-parser` and `wasm-tools
component wit` of the built component prints the same signatures the
`.d.ts` declares; a `wasi:cli/command` component built from a rho program
with a `main` runs under wasmtime with the documented exit status, and a
custom-world library component is called from a wasmtime host and from a
Rust or Python component with strings, records and `result` round-tripping
bit-exactly; the run is leak-free (`__rho_live_objects()` stays 0 across
calls); two builds of the component are byte-identical; an export with a
handle is refused from the component face with the kind named; the
capability page and the packaging docs describe the target; the security
review (item 88) covers the adapters; the browsers' path is untouched
(the glue, the site and the playground build and pass as before).

## Backlog — after 0.1.0

- A migration tool (`rho codemod`) for the breaking changes that come
  after a release; until then a release may simply break.
- Language editions: the mechanism for the second breaking change after a
  release (source and manifest declare an edition; the compiler accepts
  the previous one for a window) — not before a release exists.
- A standalone executable (`node --experimental-sea-config`).
- Hybrid packages: a binary package ships the source of its
  generic `pub` items beside its `*.wasm` and section; the consumer
  instantiates them from source and the concrete surface links through
  `$name` doors — no type parameter crosses, the package format only
  gains, and a closed-source package keeps its instantiation lists.
- Versioned docs and embeddable playground cards; the site plan's small
  open items (search-index language tags and per-section split, an
  editor font-size setting, a `?` shortcut sheet, a share-URL length
  warning, redirect anchors).
- The WASI 0.3 import face for components (item 126 ships the export
  face): `future`/`stream`, sockets, HTTP and clocks as a component's
  imports on the async tier of item 83 — and with them the preview2
  sockets that preview1 does not carry.
- Multiple hosts, backends and architectures: `[host]` grows named targets
  (`[host.browser]`, `[host.node]`, `[host.wasmtime]`), then backends beyond
  wasm and CPU architectures (`[target] arch = …`), each selecting its
  extern set and its glue; the ABI specification stays the contract every
  backend implements.
- The optional codecs, each placed where its install reason puts it when
  a scenario asks: GIF → `@rho-libs/graphics`; AIFF and MIDI files →
  `@rho-libs/audio`; CBOR and MessagePack → `@rho-libs/binary`.
- The Deno target (not a target — the decisions table); DWARF sections
  for the Node and wasmtime debuggers; source maps *instead of* the
  rho-native debugger.
- `static mut` (module-level mutable globals — collides with the
  threads law until a sync story exists); `?T` as spelling sugar for
  `Option[T]`; white-box `test` blocks with `// out:` goldens (against
  the comments-are-only-comments law); version freezing (the pre-0.1.0
  law is the opposite).

## Owner decisions — not items

These are the project owner's calls; the engineering is done or tracked
above. Publishing the packages to npm and the VS Code extension to the
Marketplace (the shape is built and gated; the word is the owner's); the
supported-engine minimum versions (after the matrix legs of item 118
measure); the support window for old versions (`spec/versions.md`
proposes one); and the interop-adoption record the release gate keeps
(three projects outside the repository using the interop path — today
zero; the only lever is publishing).

## Settled questions — the spec holds the law, not this file

Do not reopen these without new evidence; each is stated in the spec, and
the pointer is here only until item 123 has verified every one of them is
(the ones that are not are that item's first task):

- `char` is a Unicode scalar compared and printed by code point;
  `string.len()` counts bytes, `charsCount()` counts scalars; `charAt(i)`
  decodes from the start (the non-ASCII constant-time form is item 64);
  `as` from float to int saturates and from int to float rounds;
  a tuple is a value whose elements a `let mut` binding may write (item 72);
  Map and Set iteration order is unspecified across toolchain versions and
  deterministic within one — `spec/reference/types.md`.
- The relaxed-SIMD tier is a no-go on the determinism pillar; per-engine
  function-size budgets have no lever; the arena scope is report-only —
  `lab/notes/relaxsimd.md`, `lab/notes/tierbudget.md`, `lab/notes/arena.md`,
  and the feature reference's reserved-tier rows.
- Compile speed is not a problem: a program importing image, geom, svg and
  font type-checks in 100–170 ms including Node start-up — `spec/overview.md`.

## Order — what is left

```
Now — before anything else touches `rho_abi`
  125 slice 1: the record grammar, the 1.0 prologue, the type pool and
  the one reader. Until it lands no item adds a section reader or a field
  to the positional layout.

In flight (lanes)
  72 ergonomics (ergo72) · 111 the LSP floor (lspfloor111) ·
  78 the runtime package (runtime78) · 86 --set and --build-id
  (setbuild86) · 52 (4) the dynamic shape (abi52p4) and (6) the bootstrap
  module (stdwasm52) · 60 Eq/Cmp (eqcmp60) · 71 diagnostics (diag71) ·
  90 IO traits (io90) · 113 prettier (prettier113)

Wave 0 — the cleanup pass and the laws (after the in-flight lanes merge)
  124 no records, no dead comments, no compatibility code · 77 housekeeping ·
  125 slices 2–4 · 123's four preambles · 60 Eq, Cmp and Clone (its lane
  carries the item)

Wave 1 — the production floor
  90 slice 1 · 93 overflow · 94 memory statistics · 127 std/process ·
  128 the trap law · 71 diagnostics · 111 LSP floor · 113 prettier ·
  114 bundler plugins with the ABI check · 86 --set and --build-id ·
  78 runtime pkg

Wave 2 — the boundary
  52 (5–6) with link-time pruning · 79 tuples and collections ·
  80 closures, handles, extern class · 81 handles in JavaScript ·
  82 exceptions and results as values · 84 declaration polish ·
  83 async/await · 85 TS → rho · 87 optional externs · 88 the review ·
  115 source maps · 126 the component face (after 79 and 81 settle the
  kinds)

Wave 3 — the language
  58 generic methods, impl ownership, extension methods · 75 associated
  types · 62 Index and conversion · 61 the trait system · 63 inline
  collections · 64 char access · 65 panic hook · 66 slices · 67 fixed
  arrays · 68 raw strings · 69 aliases and cfg(target) · 70 closure
  inference · 73 variadics · 74 defer · 129 unwinding traps (after 74) ·
  76 comptime · 130 packed layout (after 63 and 67) · 131 const generics
  (after 67 and 75) · 132 dynamic (after 80 and 85)

Wave 4 — performance
  96 instruction coverage · 97 scheduling · 98 devirt · 99 widenings ·
  100 numeric levers · 101 reserved tiers · 102 threads 2.5–4 ·
  103 real-time/atomics/queues/SIMD · 104 tree-shaking · 94's SPSC ring ·
  95 string growth

Wave 5 — libraries, toolchain and documentation
  107 and 108 the first-release library list · 90 slices 2–3 ·
  55 the site follows the placement · 105 toml · 106 omap and ini ·
  112 LSP surface · 116 CLI reporters · 117 packaging · 118 CI matrix ·
  119 security policy · 120 LSP degrade · 121 site · 122 examples ·
  123's document pass · 51 the libraries' module pages
```
