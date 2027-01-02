# Programs and modules

A program, its modules and their imports: the `main` law, the import and
dependency rules, tests, the build modes (`debug`, `coverage`), the drop
hook, the leak report and the cycle lint, the documentation conventions,
and top-level constants. The headings the syntax index does not cover (the
build modes, the tooling sections) are tooling laws, not language
constructs — their pins live in the compiler and CLI suites. The section's
rules name their diagnostic families inline — E0300 (export boundary),
E0301 (extern boundary), E0207 (modules and paths), E0200 (import paths and
module names), E0201 (unresolved imports), E0202 (ambiguous imports),
E0210 (top-level constants), E0233 (the drop hook's impl law), W0003
(the struct cycle lint), W0009 (module shadowing); the registry — one row
per code, the single source of truth — is `spec/internals/diagnostics.md`.

A program is a root file that exports a `main` function; its return value — an `i32`, an
`i64` or `unit`, or a `Result[T, E]` over one of those — is the result of the program;
`main` takes no parameters. A file without a `main` at all is accepted as a library by
`rho check` and `rho build`, and a module that defines `main` is a diagnostic: the root
owns the entry point. `rho check <file>` keys the rules on the file's own project:
outside a project the file IS the program and the root law applies; inside one, the
entry and a `*.test.rho` check as the programs they are — the same root rules, the
manifest's `[dependencies]` routing their imports — while any other file checks as a
module, exactly the way an import of it compiles: `pub` stays the module's
import-surface notation (the visibility law below), the export rules do not apply,
and `main` there is still E0200.

A `Result` main makes a fallible program's whole body one `?` chain. The two arms
answer the runtime contract:

- `Ok(v)` is the value main returns: exactly what a `v`-typed main would have done —
  a quiet run echoes `v` on stdout and an integer `v` is the exit status truncated to
  the low byte, `unit` exits 0.
- `Err(e)` fails the run. The module itself prints one line to standard error —
  `error: <e> at <file>:<line>:<col>` — where `<e>` renders exactly the way `print`
  renders the same value: the raw text when `E` is a printable scalar (numbers, `bool`,
  `char`, `string`), and when `E` is an enum the Show source shape the printing section
  defines — a payloadless variant bare (`NotFound`), a payload variant parenthesized
  (`NotFound(3)`, `NotFound("gone")` with the quoted-nested string law, `Bad(3, "x")`) —
  through the error type's own `Show` impl when the program writes one, else through the
  compiler-provided default the epilogue materializes for exactly this need; an enum no
  printer can serve (a member `Show` refuses) falls back to the matched variant's name.
  The position is the site in main that exits: the `return` that
  produced the Err, the `?` that propagated it, or main's tail. The run then ends the
  way a checked runtime failure does, so the exit status is nonzero under every engine
  (`rho run` exits 1, wasmtime's trap likewise). The trap
  record carries kind 7 with the site offset and — for a `string` payload — the
  payload's address, which is what `rho test` quotes in its failure report.
- The ok type `T` stays inside the statuses main already admits (`i32`, `i64`,
  `unit`), and `E` must be a type the diagnostic can render: a printable scalar or an
  enum. Anything else is a compile error naming the law.

A program reads one line of standard input at a time with `readLine()` (WASI `fd_read`;
the newline is stripped, and the empty string comes back at end of input). One consequence
to design around: a blank line and end of input are indistinguishable — both come back as
the empty string, and calls at end of input keep returning it. A reader that must tell them
apart (a parser feeding on a stream, for instance) bounds itself by the input's declared
line count or a documented cap.

### Imports and multi-file programs

`import "vector";` at the top level of a file pulls in a MODULE, never a file — the
`.rho` spelling is refused outright (E0203: "an import names a module, not a file:
write 'vector'"). The candidates for `vector` are, at each searched location, the file
module `vector.rho` and the directory module `vector/mod.rho`, and the file's stem —
which must be a usable identifier — becomes the module's name. A directory without a
`mod.rho` entry is no module: it is a plain folder of file modules
(`src/geom/vec.rho` stays `import "geom/vec"`). A directory module's sibling
units include its **sub-modules** — the `s/` directories holding their own
`mod.rho` — and their files join the parent's one namespace, so a module
splits into sub-modules exactly as it splits into files: cut and paste, no
import edits, call sites unchanged (`graphics/linalg` keeps its whole surface
while its source lives across `linalg/vec/`, `linalg/mat/`, `linalg/quat/`
and `linalg/transform/`) — and the merge's rename reaches every pattern a
unit writes, a qualified enum head rewriting to the merged name at any depth:
in a match arm, `if let` or `while let`, inside tuple elements,
or-alternatives, at-binding sub-patterns, slice elements, variant payloads,
and a struct pattern's head and fields alike. A sub-module also imports as
its own module —
`import "graphics/linalg/vec";` — over the enclosing module's namespace minus
the enclosing entries: the cut-and-paste names its files spell resolve the
same way they do through the parent, and the entry's own items stay the
parent's. A path that names a plain file of a directory module
(`import "json/parser";` beside `json/mod.rho`) is still refused — the files
of a module are not modules; the sub-module (a directory with its own entry)
is the one nested shape that imports. The self segment never spells:
`import "./json";` is refused with the fix `import "json";` — the file's own directory
is where unqualified names resolve, so `.` carries no information. `import "std/json"
as j;` names the module in this file: the
alias is an ordinary identifier (a keyword cannot spell one, it must not collide with a
top-level item of the importing file, and the built-in `Option`/`Result` stay
reserved), and it replaces the stem entirely — so a file whose stem is no usable
identifier becomes importable under a name that is.

Module names live **per file**: another file may bind the same path — or a different
file with the same stem — under any name it likes, and two dependencies can both ship a
`vec.rho` (a file wanting both spells two aliases). Two imports of ONE file that land on
the same name are one compile error naming both lines and the `as` fix; the same
resolved file imported twice is one module bound under every name its imports spell.

The law:

- Every imported item is used **qualified**: `vector.Item` for types, enums, traits and
  structs, `vector.fn_name(...)` for functions, `vector.Color.Red` for enum variants.
  Inside its own file an item keeps its plain name; two files can both define `helper`
  without colliding. An alias qualifies the same way (`j.parse`, `j.Color.Red`) and
  the formatter prints it back unchanged.
- **`pub` is the module's import surface** (E0205): the module's own files read
  every name bare — two files of one module share one namespace, and a split is
  cut and paste — while another file reaches the module only through an import,
  so every qualified head the import map resolves (`lib.helper`, a type or
  struct-literal head, a pattern's variant path, an impl header's trait, a bound)
  answers the module's `pub` declarations alone; a fn, constant, type or trait
  without the mark refuses at the use, naming the declaring module and the fix —
  spell `pub` on the declaration (the quick fix inserts it), or keep the use
  inside the declaring module. The method-call sugar resolves over the same
  surface: a unit fn whose declaration is not `pub` is no sugar candidate. Two
  shapes ride the surface beside the `pub` rows: an extern declaration (the host
  import the module boundary itself owns — the wasm import table keys it under
  the module-qualified field name and the host binds one import per
  (namespace, field) pair, so the qualified call reaches it), and an overload
  set's name (the set is one name the module offers; E0300 keeps a `pub fn` name
  unique — an export is one ABI row — so a set carries no mark of its own, and
  the set resolution picks the member per call site). The root file owns no
  import surface: nothing imports it, and its `pub` stays the export law's
  material.
- **Every position of a module's own code resolves its own names bare — the
  merge repairs them all.** The modules flatten into one checked program
  where each module's items carry the `module.` prefix, so the merge rewrites
  every reference position of the module's code to the qualified form before
  the checker runs: statement and expression positions alike — call callees
  and arguments, field and index chains with their slice postfixes, spread
  arguments, the zip form's both iterables, match scrutinees, guards and arm
  bodies, `if let`/`while let` headers, closure bodies, interpolated-string
  holes, tuple, array, set and map literals, struct-literal fields and bases,
  range and slice bounds, casts, `?`, `await` and `comptime` operands,
  `break`/`return` values, `defer`red statements — and the constant forms the
  checker folds: a trailing parameter's default value, a const-argument slot
  in a type-argument list (`eye[SIDE, 2]()`, `Board[SIDE] { ... }`, a `let`'s
  annotation), and a fixed-array length over a constant (`[i32; SIZE]`).
  The scoping exceptions are the checker's own resolution order carried
  through the rewrite: a declaration's type parameter or `const` parameter
  shadows a same-named module type or constant inside that declaration's
  signature and body (the checker resolves the declaration's own parameters
  first, so their spellings stay bare — `fn idt[P](x: P)` beside a module
  `struct P` still instantiates at any type, and `fn twice[const N: i32]() {
  N * 2 }` beside a module `const N` answers the parameter, twice it), and a
  local or arm binding of the same name shadows a module item exactly as it
  does in the root program. The root file never sees the rewrite: its prefix
  is empty, every spelling is already the merged program's answer.
- **Method-call sugar resolves over the imported units**: a call `recv.name(args)` the
  receiver's own surface cannot answer — built-in methods, impl and trait methods, the
  enum vocabulary, an ext block's additions — resolves to an imported unit's free
  function `name` whose first parameter takes the receiver: `import "std/text";` makes
  `s.contains(needle)` call
  `text.contains(s, needle)`. std is an ordinary dependency, so every imported unit
  participates; a root-file fn never does (its bare name is not reachable qualified).
  Resolution rides the ordinary call machinery — a plain function checks like the
  qualified call, an overload set picks its member per call site, and a generic
  infers from the receiver like any argument (`xs.map(fn(x) => x * 2)` over std/iter)
  — and the receiver's own surface always wins over the sugar. When several units'
  functions take the receiver, the call is an ambiguity naming both signatures
  (E0225, the `calls & overloads` family; the qualified spelling is the
  disambiguator). The ambiguity is a property of the import set, not of the call
  site: with `std/text` and `std/arrays` both imported, `"ab".repeat(3)` is one,
  and the diagnostic answers with both spellings (`text.repeat`,
  `arrays.repeat[T]`) and the fix — the qualified call `text.repeat("ab", 3)`,
  or a trimmed import set.
  When the name exists on some imported unit but nothing takes the
  receiver — the receiver's type refuses it, or the receiver is a shape the sugar
  does not handle (a slice view's creation, `?`, a block; a binding, a literal, a
  field or index chain over one, a call result, and collection literals it does) —
  the no-method error (E0231) keeps its wording and names the qualified call:
  `'util.substring' is a free function of an imported unit; call it qualified with
  the receiver first: 'util.substring(s, ...)'`. A name no imported unit offers
  keeps the plain no-method error.
- **Nothing is re-exported**, not transitively: if `vector.rho` imports `math.rho`, the
  root does not get `math.`. Each file imports what it uses, and a qualified reference
  to a module the file does not import is a diagnostic — the pointed kind when the
  name matches a unit a declared dependency ships (the declared std, a project
  dependency): `unknown name 'text' — std/text exists but is not imported; add
  'import "std/text";'` is the whole message, the fix as the primary text. A
  name nothing offers keeps the plain unknown wording, so a typo earns no false
  hint.
- **Cycles are compile errors** naming the chain (`circular import: a -> b -> a`). The
  same file imported twice through different spellings is one module.
- The language server holds the aliases the same way: go-to-definition on an alias —
  the `as` name or any `j.` qualified head — opens the target file, renaming an alias
  is a file-local rename (the `as` token and every use in that one file), and the
  auto-import quick fixes always generate the plain form; `rho doc` titles a module
  with its stem, whatever its importers call it.
- Imported modules are checked as part of the program, and their diagnostics are
  reported under their own file name. Generic functions monomorphize per use site,
  across module boundaries.
- Only the **root file owns `main`**; a library module without one stays valid.
- `rho build`, `rho check` and `rho run` resolve imports from disk, relative to the
  input file; the language server resolves them through the same project law (a strict
  manifest scanner, drift-pinned against the CLI loader), and its go-to-definition
  follows qualified references into the imported files and dependency roots. Rename and
  references (`textDocument/prepareRename`, `textDocument/rename`,
  `textDocument/references`) cross the project: a reverse-import index finds the files
  that import the open one, so renaming an exported item updates its importers through
  one workspace edit, references list the reverse sites, and workspace symbol search
  covers indexed files no editor has open. Whole-document formatting
  (`textDocument/formatting`) stays within the open document. The playground compiles
  multi-file projects too — the example dropdown opens them as multi-tab projects, and
  a source that declares an import compiles as a project.

### Conditional compilation

The build selects between variants of a name. `#[cfg(simd)]` and
`#[cfg(not(simd))]` mark an item as one variant of its name, selected by the
build's `[build].features` list; a use of a dropped name is the ordinary
undefined-name error naming the variant (`the name is declared only under
#[cfg(threads)], which this build does not select`). Stacked attributes
conjunct: an item is selected only when every `cfg` on it selects.

**Project features** widen the cfg vocabulary beside the wasm tiers: the
manifest's `[features]` table declares the project's own names, each with
its default state —

```toml
[features]
png = false   # off by default: `--features png` turns it on
text = true   # on by default: this build's shape
```

— and a unit (a source file of the project) gates its optional surface with
the same attribute grammar: `#[cfg(png)]` compiles an item only when the
build has `png` enabled, `#[cfg(not(png))]` only when it has not. The
enabled set is the table's default-on names plus the build's `--features
a,b` spellings (additive — the flag adds to the defaults; turning a
default-on feature off is the manifest's edit). This is the
size-for-capability trade a library's optional surface rides: a compiled-out
item's code and literals never reach the module (the drop happens before
anything type-checks, so nothing about the dropped surface can leak — the
tree-shaking law holds ahead of the walk). A name's variants split across
the files of one module exactly as they split within one file: the shared
namespace sees exactly the declarations this build selects, so two files
spelling opposite variants of one name are one definition per build, and
two declarations the build keeps still refuse as the cross-file duplicate
naming both files. The two vocabularies stay
distinct: a `[features]` name is never a wasm tier's name, a `#[requires]`
contract still spells a tier alone (a contract states an engine capability
the module's wire records), and no project name records into the module's
`rho_abi` feature list — a project feature is a source-selection switch,
not an engine tier, and no host probes for it. The table is the ROOT
project's; a dependency compiled into the build reads the root's
vocabulary, and a manifest-less build (a single file with no `rho.toml`
above it) keeps the tiers alone as the vocabulary.

**The build's memory flags** are a fixed cfg vocabulary beside the tiers
and project features: `#[cfg(fixed-memory)]` / `#[cfg(not(fixed-memory))]`
selects on the build's memory shape. The selector is true in a
`fixed-memory` build (the `[build] fixed-memory` key or the
`--fixed-memory` flag) and in a shared-memory build (the `threads` tier,
whose growth leaves existing views live at their length); it is false in a
plain growing-memory build. The name is built in: it parses in every cfg
vocabulary (no manifest declaration needed), a `[features]` table may not
declare it (the two vocabularies stay distinct, like a tier's name), and
`#[requires(fixed-memory)]` refuses as a tier contract.

The same law selects by the build's **target**: `#[cfg(target(browser))]`,
`#[cfg(target(node))]` and `#[cfg(target(wasm))]` (with the `not` twin,
`#[cfg(not(target(browser)))]`) select by the target the manifest's
`[host] target = "browser"` row names — `wasm`, the plain engine target, is
the default when the manifest names none; `browser` and `node` are the JS
hosts. One source can carry the whole shape a program offers across hosts —
wasmtime or Node reads the file system, the browser reads the shim:

```rho
#[cfg(target(browser))]
fn readConfig() -> i32 {
  shimConfig()
}

#[cfg(not(target(browser)))]
fn readConfig() -> i32 {
  fsConfig()
}
```

The fallback law: a name armed with target declarations keeps at least one arm
under the build's target — an arm that selects, or an unconditional
declaration of the name as the fallback — or the build refuses by name (E0321,
naming the arms the source spells, the build's own target, and the two fixes).
Feature cfgs keep the drop-to-nothing law (a build without `threads` compiles
a wholly cfg'd-out unit to nothing); the fallback law is the target arms'
alone, because a target group that silently compiled to nothing would leave
every use of the name the dropped-variant error with no answer to which arm
was missing. A build whose manifest names a target records the decision — the
`target-<name>` build policy in the module's `rho_abi` section (the
capability page's build-policy list documents the names) — so every host that
reads the module sees which arm built; the default target records nothing and
the build stays byte-identical to a manifest that names no target.

### Path dependencies

Inside a project — a directory with a `rho.toml` manifest, found by walking up the way
cargo does — a `[dependencies]` table maps a dependency NAME to a directory inside the
project:

```toml
[dependencies]
geom = "vendor/geom"
```

The value is a bare relative path, resolved against the manifest's directory; a `path:`
or `file:` prefix is rejected by name rather than silently read as a directory name
(the npm spelling lives in the next section). Every path dependency must stay strictly
inside its declaring project — no absolute paths, no
`..`, not the project directory itself — which points every dependency edge strictly
down the directory tree and makes the dependency graph acyclic by construction.

A package's rho sources live under one **source root**, `src/` by default; the
manifest may move it with `[package].source` to another relative directory inside the
package (`source = "rho"`), and absolute paths or `..` climbs refuse with the pointed
law. The resolved source root replaces the package root in the import law: the
project's own bare-name imports answer under it, the executable entry defaults to
`<source>/main.rho` (`[package].entry` names another file when the layout wants one,
still manifest-relative), and every route import resolves under the route's
dependency's source root the same way — so the physical prefix never appears in an
import path. A layout that keeps its sources at the package root says so
(`source = "."`). A dependency that carries no `rho.toml` is not a rho
package, and a route into it refuses: only the presence of `rho.toml` opts a
package into rho source consumption, so the diagnostic names the dependency
and the cure — give the target a `rho.toml` (its identity and source root),
or consume the package from JS/TS through its own `exports` instead of a rho
dependency route. The one manifest-less shape a route still carries is the
compiled-only artifact set a path dependency links (`rho build --lib`'s
output: the route's own `.wasm` beside its `abi.json`, no `.rho` source under
the root) — it enters no source graph, because its doors are the link's
subject, never a source import.

The law:

- An import names the dependency explicitly as its **first path segment**:
  `import "geom/vec";` resolves `vec.rho` under the dependency's source root, and the
  file's stem (`vec`) is the module name as always. A bare `import "vec";` never
  reaches into a dependency.
- The candidates are, in law order: the importing file's directory first (then the
  enclosing package's source root, when one is in play), then the source root of the
  package the importing file itself lives in (the dependency whose root prefixes its
  path — a package's own nested files reach their siblings by bare name), then the
  named dependency's source root; at
  each location the file module `x.rho` answers before the directory module
  `x/mod.rho`. An import **more than one** candidate could answer is a compile error
  naming them all — a module binding must resolve to exactly one module.
- Each project's table routes only **its own files**: a file's owner is the deepest
  scope whose directory prefixes its path, so a dependency that carries its own
  `rho.toml` (transitive path dependencies) resolves its own imports against its own
  table. A dependency without a manifest is not a rho package: the route refuses (the
  compiled-only artifact set a path dependency links is the one exception — it ships
  no sources, so there is nothing to route).
- Module names are **per file**: a dependency's `vec.rho` is reached as `vec.` wherever
  its stem is the bound name, two dependencies can both ship a `vec.rho` (imported side
  by side under two aliases), and one file binding the same name to two different
  modules is the collision error of the previous section.
- Import cycles across project bounds stay compile errors (`circular import: …` names
  the chain).
- `rho check` (with no file argument), `rho build`, `rho run`, `rho test` and
  `rho package` honor the table. `rho package` ships the used dependency sources at
  their project-relative paths, each reached dependency's `rho.toml` beside them, so
  the archive unpacks into a project that rebuilds; unused dependency files are left
  out — reachability decides.
- This section is the **path spelling only**: there is no registry resolution, no git
  resolution and no lockfile — and the npm spelling is the next section's subject.

### npm dependencies

A dependency declared with an inline table names the npm package its route imports
resolve through. The route and the npm identity are one under the `{ npm = "..." }`
spelling, and decoupled under the route/package grammar:

```toml
[dependencies]
std = { package = "@play-rho/std", version = "^0.1.0" }
graphics = { package = "@rho-libs/graphics", version = "^0.1.0" }
words = { version = "^4.0.0" }   # the package defaults to the route
geom = "vendor/geom"             # a local path, the previous section
```

`package` decouples the route from the npm identity, so a custom std is
`std = { package = "@alice/rho-std", version = "^1.0.0" }` with no alias tricks; a
route is a plain name, and a scoped key with the route/package grammar refuses with
the `package =` fix. `version` is the npm range the author writes, carried verbatim —
rho never resolves or satisfies semver. Installing is npm's job — `npm install <the
package>` lays the package's sources under `node_modules` — and a project whose
declared npm dependency is not installed fails with a manifest error naming that
command. The resolver locates the installed package by its actual name through the
declaring project's Node tree — the nearest `node_modules/<name>` walking up,
hoisted or nested, a nested install shadowing a hoisted one.

One real package has one canonical identity: when several routes map to one package,
their ranges must agree, or the publication projection refuses naming the routes,
the package and the disagreeing ranges.

The convention a rho npm package follows is the simplest one that mirrors how
JavaScript imports resolve. A package that carries **rho.toml** is a rho package: its
identity, its source root and its own `[dependencies]` live there, and its route
imports answer under the source root the same way the previous section states. A
package that carries no `rho.toml` is a JS-only package: rho source imports refuse it
naming the cure, and it serves JavaScript consumers through its `package.json`
`exports` — the compiled `rho build --lib` artifact set is exactly this shape, its
wasm's `rho_abi` section the canonical ABI record and its glue the JS surface. (A
compiled-only artifact set a project vendors as a PATH dependency is the one
manifest-less shape a rho project still consumes — through the link's doors, never
through a source import.)

**rho.toml is the authoring manifest; `package.json` is its npm publication
projection.** For a pure rho package the projection is generated, never authored:
`rho pack` regenerates `package.json` from `rho.toml` into the staging directory —
identity and version, `dependencies` keyed by the actual npm package names with the
author's ranges (a vendored path target inside the package rides as `file:<path>`,
and a target outside the package refuses), `files` carrying `rho.toml`, the
configured source tree, the vendored targets, README and LICENSE — with no `.rho`
export wildcard and no toolchain marker. npm and pnpm read that generated artifact;
rho's compiler, resolver and commands never read a `package.json` to decide rho
identity, routes or dependencies. When a local package manager or workspace tool
insists on a manifest on disk, `rho sync` materializes the same projection as a
generated cache beside `rho.toml` — overwritten from `rho.toml` on request,
`rho sync --check` reporting drift — and packing ignores any materialized copy and
regenerates from `rho.toml`, so the projection is never a second place to author or
resolve dependencies: bump `rho.toml`, regenerate. The drift check is the law's
two-surface reading: it compares only the fields the projection owns — the
identity (name, version, description, license), `files` and `dependencies` — so a
materialization carrying authored npm-surface fields on top of the projection's
answers (scripts, engines, keywords, repository, any field the projection
does not own) is not drift; those fields are the workspace and npm surface's own.
`exports` sits outside the drift check's reading too, but under a harder file law:
a pure rho package authors no JavaScript surface — its tracked `package.json`
carries no `exports` table at all (the metadata and pack gates hold this, and the
authored-surface merge refuses a `.rho`-reaching entry for any package) — and only
a genuinely mixed package, whose authored `package.json` spells a JS facade pointing
at compiled artifacts, merges its surface.
The owned fields are the whole contract: an identity, a projected file entry or a
dependency range that stops answering `rho.toml` is drift, and the strict mode
(`rho sync --check` in the release gate) refuses it.

The resolution law is the walk Node itself uses: the nearest
`node_modules/<name>` walking up from the declaring project's directory answers, so a
project shadows anything a parent workspace installed, and a nested install shadows a
flat one. An npm dependency may carry its own `rho.toml`; its table — path, npm and
route/package entries alike — routes its own files' imports, transitively, each
package seeing only its own table (a transitive package cannot see the root's
routes). Where a path dependency
must stay strictly inside its declaring project, an npm dependency legitimately
escapes it — npm decides where node_modules sits, inside the project or in a parent —
but npm's tree still points strictly down, so the dependency graph stays acyclic, and
`rho package` ships the used npm sources at their `node_modules/...` project-relative
paths like any other dependency: the archive unpacks into a project that rebuilds.

The standard library is an ordinary package of the same shape. A project that
imports `std/json` — or spells the `.rho` — declares the route in rho.toml
(`std = { package = "@play-rho/std", version = "^0.1.0" }`, the npm spelling
whose install pins the version, or a vendored path entry) and installs it
with npm; no host injects anything, and the compiler has no std-specific
code — routing is the same first-segment law as any dependency. An undeclared
std import refuses naming both steps: the rho.toml entry and the install.
Inside the package the units' own imports stay relative (`std/json` imports
its siblings by bare name) — the units are siblings of one package version,
while a relative import in your own files always means your project.

One import spelling sits above the whole table: `import "core/raw";` names the
compiler's reserved intrinsic module, answered inside the compiler itself — no
manifest entry, no dependency, no file, and never a package route (no
`[dependencies]` entry or directory can answer or shadow the spelling). It resolves
identically in a manifest project and a manifest-less single file, and it is the one
door to the raw implementation vocabulary — the address, allocator, trap and seam
operations (`spec/internals/primitives.md`, the primitives chapter). Nothing else
about a name, a route, a directory or a filename grants compiler behavior: the std
route is an ordinary declared dependency, answered by the manifest's table and the
installed tree alone, and every other capability
(the atomics' threads tier, the memory statistics, the SIMD tiers) gates on the
build's declared features alone.

### Runtime failures

Runtime failures have fixed shapes. A division or modulo by zero traps at run time,
`unwrap()` on `None` traps with the kind-8 record (the fixed "unwrap on
None" message in the static pool, the call site as the reported position), a `for`
over a `Map`/`Set` whose table changed underneath it traps with the kind-11 record
(the fixed "map changed during iteration" message, the loop as the reported
position, both generation words in the record), and
unbounded recursion traps with the kind-4 record once a function's frame would
take the charged stack past the build's budget: `stack budget exceeded (used N of
B bytes) at file:line:col`, naming the recursive function's declaration. The
budget is bytes, not calls — each frame is charged its slots plus its peak
operand-stack depth at emit time (plus a fixed overhead standing in for the
engine's own per-frame cost), so a frame-heavy recursion dies on rho's record
instead of the engine's raw stack overflow. The default budget is 524288 (512
KiB, the smallest native wasm stack across V8, JavaScriptCore and wasmtime minus
a margin); `stack-budget = 0` in `rho.toml` — or `stackBudget: false` on the
compiler API — removes the check entirely, leaving the engine's overflow as the
only backstop. Allocating past the linear
memory limit does not import anything non-standard: the growth refusal compiles to a
trap that carries the kind-2 failure record, so the module stays a plain WASI command
(`rho run` prints the refused size, the allocating expression's `file:line:col`
where the allocation rode a sited call — a heap struct, enum, closure or
trait-object construction — and the pages the run reached against the maximum;
allocations inside shared runtime helpers — raw buffer growth, string building —
name no site; `@play-rho/compiler` throws `RhoOOM` carrying `bytes` and `site`
from `instantiateRho`). A build with
`oom = "hook"` opts into the other shape: the module imports a `rho.oom(bytes, site)` host
function and calls it when `memory.grow` refuses, for hosts that want to own the
abort — that import is the one non-standard import rho has, and it is off by
default (the module boundary, `spec/internals/abi.md`).

The maximum is the program's own declaration, and the default is wasm32's
ceiling: an unset `max-pages` pins nothing, so a leaking program runs until it
exhausts the whole 4 GiB (65,536-page) wasm32 space — set `max-pages`
deliberately on every build that allocates in a loop. The report's
`(pages X/Y)` suffix names the pair, so a capped build's failure reads as the
diagnosis it is: which allocation, where, and how close the run came.

The abort is the whole out-of-memory contract. Every runtime allocation happens
before the state changes it enables: an array's length and buffer pointer move only
after the growth allocation succeeded, a concatenated string is built before its
operands are released. When the abort fires — the trap in a default build, the host
hook in a `oom = "hook"` build — no half-mutated collection exists. The abort ends
the wasm call at that point, and the emitted code traps immediately after the call —
so even a host shim that returns instead of throwing cannot resume the module. An
aborted instance keeps no recoverable program state: a caught `RhoOOM` means
the call is gone, not paused, and its locals' objects stay stranded (the trap
law's leaked count names them). The heap itself stays valid, so what a host may
do next is the trap law's call, not this paragraph's: a stateful kernel is
re-instantiated fresh (with a larger memory limit if one is warranted), and a
stateless one may continue with calls that fit what remains
(spec/internals/memory.md). Out of memory is not catchable from rho code, and
no in-run recovery is offered.

### The panic mode

`panic = "abort" | "unwind"` in `[build]` (or the same compiler option in the
API) chooses what a trap — and a `std/process` exit — does to the frames it
passes through. The default is `abort`: the trap stops the call with no
cleanup, and every resource a local holds leaves with it (the leaked count the
trap record names). Under `unwind` the failure throws and unwinds through the
WebAssembly exception-handling proposal's landing pads: every `defer` and every
reference-counted drop between the failure and the export boundary runs in
reverse order before the host sees the trap or the exit status, so `defer`
keeps its promise on the path that needs it most and the exit check reads zero
live objects after an unwound failure; `std/process`'s exit surfaces to the
host with the same status only after every pad between the call and the
boundary has run, and is not itself a trap — the record stays clean and the
instance usable. There is no user-visible catch: the unwinding's one consumer
is the export boundary's own landing. The mode is opt-in because the pads need
the `exception-handling` proposal on every engine the module runs under — the
build records the tier in its `rho_abi` section, every glue probes before
instantiate and refuses by name, and the default follows the engine floors
(`docs/engine-matrix.md`, `lab/results/exception-handling.json`): until every
target engine measures clean, a build that wants the cleanup states it. Under
`abort` the emitted bytes are today's shape, byte for byte.

### Tests

A file named `*.test.rho` is a test program — an ordinary one: it may import, print and
read its own sources. Its verdict is its run's exit status: it must compile, run without
trapping, and `main()` must return 0; anything else fails the test. A test states its
expectations in code, as checks — the conventional shape is a `std/test` `Suite`, whose
`s.exitCode()` is `main`'s return — never in comment headers, which stay prose. The
optional leading `// title:` comment only names the test.

`rho test` runs those files. With no paths it discovers them under the current directory
(skipping `node_modules`, `build`, `dist` and hidden directories), and each path argument
is one file to run as given or a directory to search the same way. A test reached through
its project — no paths while the working directory sits inside one, or a directory
argument — compiles with that project (the manifest's `[build]` options and
`[dependencies]` graph); a test file named directly stays single-file. Both engines are the
ones `rho run` uses, a compile error or a trap is a failed test rather than a crashed
runner, and the exit status is 0 only when every test passed. A failed test's result line
is followed by the output the run itself printed — the suite's failure report — so a
broken check names itself. The files run in parallel — each on its own worker thread
through a pool as wide as the machine's cores — while the verdict lines keep the
discovery order (sorted paths): a file's verdict prints the moment every earlier file's
verdict has printed, so the output reads exactly like a serial run's. `--timeout S` bounds
each file's whole run, compile included: a file still going when the limit lapses fails
naming it, with whatever it printed under the line — the default is 60 seconds, and
`--timeout 0` disables the limit. `--coverage` compiles every file as the coverage build —
one `i32` counter per statement, bumped by the statement's slot at the top of its range,
the statement map riding the `rho_debug` section's `cov` payload — and each file's summary
prints under its result line: per source file, the statements its run covered over the
file's total, with the covered line ranges. The counters are read out of the run's own
exported memory after `main` — a failed or trapped run reports the coverage its partial
run reached — and the lines resolve through the same offset law the compile diagnostics
use, so a report's numbers are checkable against the source by eye. The suite's merged
total prints after the summary; `--lcov <file>` writes the same numbers as an LCOV
tracefile (`SF` per source, `DA` per line, `LF`/`LH` sums, `end_of_record`; `-` means
stdout). Both need the in-process engine's counter table, so they refuse beside
`--wasmtime`.

### Debug builds

`debug = true` in `rho.toml`'s `[build]` table (or the same compiler option in the
API) turns a build into a debug build. A debug build keeps `debug_assert` checks —
with debug off, the default, a `debug_assert` call compiles to nothing and its
condition is not evaluated, which is why a `debug_assert` condition must be
side-effect-free — and instruments every source-level `+`, `-` and `*` on `i32` and
`i64` with an overflow check. The arithmetic still computes the wrapped two's
complement (the raw operators are the wasm contract), but before the wrapped value
can carry on, the run traps with a located record — `integer overflow at
<file>:<line>:<col>`, the same shape a division fault reports. The record's operand
words carry the right and left operands' low 32 bits and the operator's site, so a
host reads which values wrapped where; `rho run` prints the line above.

The checks are exact at every boundary: `-2147483648 + -1`, `2147483647 - (-1)`,
`2147483647 * 2`, `-2147483648 * -1` and their i64 twins all trap; in-range
arithmetic — `2147483647 + (-1)` included — never does. Release builds carry no
checks at all: the operators wrap silently and the emitted module is byte-identical
to the unchecked shape — the debug module is the only one that grows. Three edges
stay unchecked in every build: arithmetic the language itself introduces (loop
steps, addressing) is not a source operator; `byte` arithmetic keeps wrapping
modulo 256 (the byte mask law); floats overflow to infinities per the wasm float
law. The explicit forms — the `checked_*` methods and `std/checked`, wrapping and
saturating included — are exact in both builds and stay the home of deliberate
overflow handling: a suite that pins wrapped values is a release artifact, because
in a debug build its own wrap-computing checks trap at their operators.

A debug build also keeps a shadow call stack, so a trap prints more than one
line. Every call pushes one entry onto a linear-memory stack — the calling
function's name and the call site's offset — and every return path pops it;
a trap unwinds without running any return path, so the frames that were in
flight are still there when the host reads the memory after the trap. `rho
run` prints them under the trap's own line as `at <fn> (<file>:<line>:<col>)
← <caller> (<file>:<line>:<col>) ← ...`, innermost first; the innermost line
of the whole stack is the trap line itself, which already names the faulting
site. A runaway recursion keeps every frame the stack budget admits, so the
render is depth-capped: the innermost 20 frames, then `... N more`. The
shadow stack is linear memory, so the run is engine-independent by
construction — under every engine the program behaves the same and the bytes
survive the trap; the located rendering is the host's, and an external
`wasmtime run` — which exposes no memory after a trap — shows its own crash
report, the same boundary the trap record itself has. `main` and every `pub
fn` export reset the entry count the way they reset the stack bytes, so
re-entry after a trap starts clean; a chain through an exported function
restarts the trace at that boundary, exactly like the budget restarts its
count. The stack budget charges the shadow words (12 bytes per frame) with
the frame, so a depth the budget admits has exactly the memory its shadow
stack needs. Release builds push nothing — no entries, no reservation, no
helper — and stay byte-identical to the unchecked shape.

### Coverage builds

`coverage = true` in `[build]` (or the same compiler option in the API; `rho test
--coverage` turns it on per run) builds the per-statement counters in: a counter
region in linear memory — one `i32` word per statement boundary, placed just below
the bump heap — and, at the top of every statement's range, one balanced increment
keyed by the statement's slot. The lowering stamps the boundaries (the same
stamped-call shape the step hook uses, so every pass treats it like any other void
extern call), and the emitter expands each stamp into the plain load-add-store —
no import, no host callback, no shadow blocks: the per-statement cost is the
increment itself, and a build without the flag (or without statement boundaries at
all) stays byte-identical to the plain shape. The statement map rides the
`rho_debug` section's `cov` payload — the region's base plus every slot's source
span — so a host that holds only the module bytes can map the counters back to
lines per file; the counts are execution counts, not booleans, and every statement
that runs is counted, including the ones a labeled jump's escape guard lowers (the
path the step hook skips). Loop unrolling may copy a stamped site and inlining may
carry one into a caller: both copies are the same source statement, so both bump
the same word and the count stays exact.

### The drop hook: `impl Drop`

A struct can hook its own release: `impl Drop for S { fn drop(mut self) { ... } }` —
the body runs when a value of `S` dies, the moment its strong count reaches zero,
before the memory returns to the free list. The receiver is the mut-self borrowed
view (the hook is the one `mut self` method a trait impl may spell), so the body
reads its own fields while they still hold their values — it can print them, call
their methods, record them elsewhere. The disposal walk disposes the fields after
the hook returns and only then pushes the block back to its size-class free list,
so nothing the hook allocates can ever be handed the dying memory. The hook rides
the iterative walk, not recursion: a chain of dying `Drop` structs — however deep —
stays at constant Wasm call depth. At a scope's end the hooks fire in reverse
declaration order; an early return (`?` crossing the frame, or a plain `return`)
and a `break` release everything the exiting frames hold on the way out. The
release point is the value's LAST USE, not a fixed line: a value whose final
mention is a consuming call dies there (the release-point move keeps build
loops' reference traffic at nil), so a hook can fire mid-statement — always
exactly once, always at the death the ownership model spells.

The law refuses the carriers without a death to hook. No `Drop` on a `value struct`
— an inline group of scalars is never on the heap, so its strong count never
reaches zero and no hook can run; none on an enum (variants rebuild, they do not
mutate in place); none on a primitive or a slice; none on a generic type's
parameter form — the hook is recorded per concrete struct, so each instantiation
names its own `impl Drop for S[i32]`. `trait Drop` cannot be re-declared (the name
is the compiler's, like `From`), and a second `impl Drop for S` collides at the
method registry — one hook per struct. The impl carries exactly one method spelled
`fn drop(mut self)` with no return value: the plain-`self` spelling is refused
because an owned receiver would release the object the walk still owns.
`dyn Drop` has no trait-object form — the vtable forwards the payload by value,
so there is no borrowed slot for a mutating dispatch; the hook needs no dispatch
anyway, since it runs when the boxed payload's count reaches zero.

An explicit `t.drop()` call is an ordinary mut method call: it runs the body over
a borrowed view and releases nothing, and the hook still fires when the object's
count reaches zero. Cycles never drop: a count that never reaches zero never runs
its hook, and the leak report (below) marks a stranded row's type `[Drop]` when
that type carries a hook. A Drop-free program's release build is byte-identical
to the pre-hook shape — every law above costs nothing where no `impl Drop` exists.

### The leak report, the exit check and the cycle lint

Reference counting frees an object exactly when its strong count reaches zero, so
objects that reference one another in a cycle never die — the exit-time leak check
(`__rho_live_objects`) says how many objects are stranded but nothing about which.
The tooling half of the answer is three-fold.

**Leaks fail by default.** `rho run` and `rho test` read the live counter after a
`main` that returned: a non-zero count fails the run — `rho test` marks the file
failed (its verdict names the report's first allocation site as
`at file:line:col`, the shape the editor's problem matcher turns into a
diagnostic on the allocating line), `rho run` exits 1 — and the report below
prints under the failing line. The check is the detector a silent leak needs: in
an RC language without a collector, a run that exits 0 over stranded objects is
the one failure a production team cannot afford to miss. The builds that leak on
purpose — a daemon that never drops its state, a fixture that exercises a
leaking shape — opt out with `allow-leaks = true` in `[build]`; the setting is
recorded in the module's `rho_abi` section (the `allow-leaks` name in the
capability list), so a prebuilt module keeps its opt-out wherever it runs. The
external wasmtime engine exposes no counter, so its runs skip the check; the
opt-out changes no emitted byte beyond the recorded name. `weak` is the
documented way to break a cycle — store `Weak.new(x)`, read it back with
`.upgrade()` — and the report's fix note names it.

The **leak report** names the stranded objects. Under a build with the allocation
log on — `alloc-log = true` in `[build]`, or `debug = true`, which implies it —
every heap allocation records `(type tag, allocation-site offset)` in a side table
keyed by the block's address, and the disposal walk removes the entry when the
block dies, so the table holds exactly the objects the leak counter counts. The
table costs nothing when off: a build without it is byte-identical to the plain
shape. The exit check and `rho run --leak-report` turn the log on for the runs
they compile themselves, so the failing report names sites without a manifest
key; `--leak-report` on an opted-out build keeps its report-and-pass shape. The
report prints one line per leaked type — `2 × Node (allocated at main.rho:6,
main.rho:7)` — the sites resolved against the composite source the same way a
trap record's location is, and closes with the fix note (the `weak` spelling,
the `[build] allow-leaks = true` opt-out). A run that ends clean prints nothing;
allocations inside shared runtime helpers record no site and report as `runtime
helpers`; a prebuilt module without the log reports the live count and names the
build flags. Types resolve by name for the modules the run compiled;
`--wasmtime` cannot read the table, so the pair refuses.

The **cycle lint** (W0003) catches the shape at the declaration. The checker
builds the struct field-type graph — an edge from struct `S` to struct `T` when
`S` declares a field whose type is the heap struct `T` — and a strongly connected
component of size > 1 whose every edge is a strong field is a possible leak: the
diagnostic names the back edge and the `Weak[T]` spelling that breaks it. The
exempt shapes stay quiet: a `Weak[T]` back edge (the fix itself), enum payload
references (the payload spine is the data shape — the standard `List` enum
self-references), a struct whose field is its own type (a size-1 component can
still build acyclic chains, and the write-site lint W0017 catches the actual
self-store), collections (an `Array[T]` field's element type is not a field
edge), tuples, fixed arrays, and generic instantiations. A lint, never an error:
the shape permits leaks, it does not force them.

### Documentation

A declaration's description is a contiguous run of `///` comment lines whose last line
sits directly above the declaration (a blank line, a plain `//` comment, or any code
ends the run; a run not ending on the line immediately above attaches to nothing).
`rho doc [<file>] [--builtins] [--out <file>]` renders a file's or a project's public
API — the `pub` surface with those descriptions, structs, enums, traits, constants and
impls included, private items excluded — as deterministic markdown; `--builtins` documents
the builtin types' methods from the same table the language server completes from.
The website's standard-library reference is generated from exactly this command's
machinery over `std/`.

The run's text carries three conventions every consumer renders the same way:

Sections. A line beginning `# ` opens a named section; everything to the next
header belongs to it, and un-sectioned leading text is the item's summary.
Sections are free-form (`# Example`, `# Notes`, anything a document needs), with
one closed family: a fn's doc may spell its contract under `# Params`,
`# Returns`, `# Errors` and `# Panics`, one `- name: text` line per entry (the
name may be omitted where there is nothing to name — a `# Returns` sentence;
a wrapped line continues the entry above it). The four render as definition
lists on the reference pages and read as bullets everywhere else; a body that
does not parse as a list falls back to prose.

Examples. A fenced block in the summary or any section — three backticks
naming `rho`, or a bare fence (rho implied) — documents usage, so it must
work: the tested-examples law compiles every fenced rho block of every
shipped std unit and showcased example, runs it, and holds each run
leak-free. What a block must print is stated in the surrounding prose and
pinned character-exactly in code — tests/std-docs/*.test.rho rebuild each
std example's stdout as a std/test check — never in a machine-parsed
comment line inside the fence. A block in `std/<unit>.rho` compiles as a driver that
imports the unit; item-level examples work the same way as module-level ones.

Cross-references. A backtick code span whose text names the standard library —
`std/<unit>`, `<unit>.<item>` (`sort.lowerBound`, `fmt.fixed`), or a bare
name that grounds in the enclosing unit's own pub surface — resolves to a link
on the generated pages. An enum-constructor mention like `Json.Int` is not a
reference shape and stays a plain code span. Link integrity is enforced
repo-wide: a reference that names no real unit or item is a test failure, never
a rendered dead link.

### Top-level constants

`const NAME: T = EXPR;` names one compile-time value at module scope. The annotation
is part of the grammar — a constant has no inference, and the type is the contract
every use site sees — and the initializer must honor it: `const X: i32 = 1.5;` is a
type error.

The initializer is a **literal of the declared type**, or a **constant expression**
over constants of scalar type. Three families, one compile-time-value law (anything
else is E0210):

- A scalar literal — an integer, float, bool, char or string, or a number with a
  leading `-`. Scalars keep the source-inlining law: every use site produces exactly
  what the written literal would have, and a string constant rides the same static
  string pool a written literal uses.
- An aggregate constant — an array, struct, enum or tuple literal, nested to any
  depth: `const NAME: T = [ ... ]`, a struct literal with constant fields, a
  variant constructor with constant payloads, a tuple. The checker evaluates the
  literal once; the lowering emits it as one static data segment below the heap
  start — the string pool's immortal shape (nothing frees it, the allocator never
  hands its bytes out) — and every mention reads from the segment. Heap-typed
  elements live in the string pool; a const array of structs is a flat record. An
  aggregate constant no code mentions emits nothing, the tree-shaking law the
  functions follow.
- A constant expression — the arithmetic and bitwise operators, a leading `-`, and
  a numeric `as` cast over constants of scalar type declared before it (`const M:
  i32 = N * 2`). The checker folds it once; the mention reads the folded value.
  Division or remainder by a folded zero refuses at compile time — there is no
  runtime to trap in.

- A **comptime call** — the opt-in compile-time evaluation: `const NAME: T =
  comptime f(args);`. The prefix wraps exactly one call and is the whole
  initializer; the checker evaluates the call after every function body has
  checked, and the result lands in the aggregate family's value slot — a
  heap aggregate or a Bytes buffer in the static pool, a scalar the folded
  family carries —
  so the mention and lowering paths are the aggregate family's, byte for
  byte. The law it evaluates under (every refusal is E0212, naming the
  offending function or site):

  - **Purity.** The callee is a function whose body this compile holds — a
    plain function or method of the merged source — and everything it
    reaches stays inside that world: no extern (the binary-package law — a
    binary package's functions have no source here to evaluate, and the
    call refuses by name), no I/O, no clocks, no allocation side. The
    evaluator carries the pure data builtins (the Array constructors and
    accessors, the string and Bytes methods with their reads, the strict
    UTF-8 decode, the float math and classification instructions, the bit
    intrinsics, the checked arithmetic, the float bit reinterprets, the
    Option/Result data methods, the assertions) and refuses every other
    builtin by name.
  - **Budget.** One evaluation spends at most `maxSteps` evaluator steps
    and `maxDepth` call frames — the build's `[build.comptime]` table
    (`max-steps`, `max-depth`; defaults 4,000,000 and 128, the measured
    ceiling a default host stack carries with margin). Exceeding a
    budget refuses, naming the ceiling and the raise.
  - **Determinism.** Integer arithmetic wraps at the type's width (the
    constant-expression law), float arithmetic runs in IEEE doubles (f32
    rounds after every op — the wasm semantics), and every failure the
    runtime would trap on — a division by zero, an out-of-range index, a
    failed assert — refuses at compile time: a constant has no runtime to
    trap in. A table built in `comptime` equals the same function's
    runtime-built table bit for bit.
  - **The carried surface.** Locals, the arithmetic and bitwise operators,
    calls by name (plain functions, methods, generic instances, operator
    impls), arrays, structs, tuples, enums, strings and Bytes values with
    their pure surfaces — concatenation, the byte and character reads
    (`len`, `byteLen`, `byteAt`, `charAt`, `charsCount`, `chars`),
    `intoBytes`, the strict `string.fromBytes` (a decode the bytes fail
    answers None, exactly the runtime's Option), iteration, and the
    bytewise `==` — `if`/`match`/`while`/`for`, and deferred declarations.
    Closures, fn values, slices, `?`, maps and sets, string templates,
    string ordering (the language's own law: strings order with
    `text.compare`), the byte-window spellings (`sliceBytes`,
    `charIndexAt`, `fromBytesLossy`) and `loop` expressions are
    not compile-time forms — a callee that reaches one refuses, naming the
    construct. Comptime constants evaluate in declaration order, so a
    callee reads only constants declared before its own; a comptime call's
    arguments are the constant-expression family (literals, constants
    declared before it, the arithmetic over them).

  The callees tree-shake away like any other unreachable function: a
  `comptime` constant's callee that nothing else calls emits no code.

The families share the immutable law: a constant is a value, not a place. An index
write, a field write or a mutator call through a constant's name refuses (bind the
value to a `let mut` first). The bound alias is then an ordinary binding over the
shared static object — heap-shaped constants alias like any heap value, so writes
through the alias land in the one object (a grow through it copies to a fresh heap
block, the static bytes stay), and value-shaped constants copy, so the writes are
the alias's own.

The compiled module carries no export and nothing for `rho build --dts` to declare:
a constant is never an ABI surface.

`pub const` marks the module's import surface the way `pub` on types does: a
constant is never an export (it has no runtime existence to export), but a
qualified read across an import answers the module's `pub` constants alone —
`lib.SCALE` resolves when `lib` declares it `pub`, a non-pub constant refuses at
the read (E0205), an unqualified cross-module reference stays undefined (nothing
is re-exported), and the module's own code uses the bare name. Names follow the value
namespace: a constant collides with a function of the same name (every use must
resolve to one value), and a constant cannot be called — `SCALE()` reports
"'SCALE' is a constant, not a function". A constant is never captured by a closure
(its value rides into the body), and a local `let` shadows a same-named constant
exactly as it shadows a function.
