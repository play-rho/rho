# rho

[![CI](https://github.com/play-rho/rho/actions/workflows/ci.yml/badge.svg)](https://github.com/play-rho/rho/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-0a7f73.svg)](LICENSE)
[![Website](https://img.shields.io/badge/website-play--rho.github.io%2Frho-0a7f73.svg)](https://play-rho.github.io/rho/)

A small, statically typed language that compiles to plain WebAssembly, with
reference-counted memory: no garbage collector, no pauses, and modules from a
few hundred bytes up — the emitted runtime is only what the program uses.

**[Try it in your browser](https://play-rho.github.io/rho/playground/)** ·
**[Website](https://play-rho.github.io/rho/)** ·
[Language overview](spec/overview.md) · [Charter](spec/charter.md) · [Changelog](CHANGELOG.md)

> rho is early work: the language and the tools still change often.
> [Status](#status) lists exactly what works today and what does not.

## Why rho

- **Deterministic memory.** Objects are reference-counted and freed the moment their last
  owner goes away. There is no collector pass and no pause, and `weak[T]` observes a value
  without keeping it alive.
- **No null, no exceptions.** Absence is `Option[T]`, failure is `Result[T, E]`, and `?`
  hands an error straight back to the caller.
- **Data types, matched exhaustively.** `struct` and `enum` — with one or several payloads
  per variant, generic if you like — taken apart by a `match` that must cover every value,
  with or-patterns, guards, struct patterns, range patterns and float arms.
- **Strict numbers.** `i32`, `i64`, `f32`, `f64`, `byte`, `bool`, `char` and `string`.
  Nothing converts on its own; `as` converts what you ask for.
- **Code is a value.** Closures capture by value — a captured `let mut` variable becomes
  a shared cell — function types sit in parameters, fields and collection elements, and
  your own generic types and functions are checked once per instantiation.
- **One compiler, every tool.** The command line, the language server, the formatter and
  the playground call the same package, written in TypeScript with no runtime dependencies.

## A taste of the language

```rho
// `if` is an expression: the branch taken
// is the value of the whole `if`.
fn fib(n: i32) -> i32 {
  if n <= 1 {
    n
  } else {
    fib(n - 1) + fib(n - 2)
  }
}

fn main() -> i32 {
  fib(10)
}
```

`fib(10)` answers `55`.

Errors are values. `?` leaves the enclosing function early with the `Err`, so the happy
path stays flat:

```rho
fn divide(a: i32, b: i32) -> Result[i32, string] {
  if b == 0 {
    return Result::Err("division by zero");
  }
  Result::Ok(a / b)
}

fn main() -> i32 {
  match divide(84, 2) {
    Result::Ok(value) => value,
    Result::Err(_) => -1,
  }
}
```

`divide(84, 2)` answers `42`.

Control flow reads the same way. `for` walks exclusive and inclusive ranges and arrays,
loop variables are immutable, and `match` takes variants apart or compares literals,
with or-patterns, guards, struct patterns, range patterns and float arms available
wherever they make sense:

```rho
enum Tree {
  Tip,
  Fork(Tree, i32, Tree),
}

fn sum(t: Tree) -> i32 {
  match t {
    Tree::Tip => 0,
    Tree::Fork(left, value, right) => sum(left) + value + sum(right),
  }
}

fn main() -> i32 {
  let mut total = 0;
  for n in 1..5 {
    total += n;
  }
  total + sum(Tree::Fork(Tree::Tip, 20, Tree::Tip))
}
```

The loop sums 1 through 4 and the tree folds to `20`, so `main` answers `30`.

Closures and function types work anywhere a type does, and generic types and functions
infer their type arguments from use — or a call site can pin them explicitly
(`id[i32](5)`, `Map.new[K, V]()`, `Result::Err[T, E](e)` — the spelling that makes
zero-sample constructors like a `fn newStack[T]() -> Stack[T]` callable):

```rho
struct Op[T] {
  name: string,
  apply: (T) -> T,
}

fn twice[T](v: T, f: (T) -> T) -> T {
  f(f(v))
}

fn main() -> i32 {
  let inc = Op { name: "inc", apply: fn(x: i32) -> i32 { x + 1 } };
  twice(19, inc.apply)
}
```

`twice(19, …)` increments twice and answers `21`.

A trait bound states what a generic function needs from its type parameter:
`T: Shape` promises that every instantiation passes a type with an
`impl Shape`, and the call `s.area()` dispatches statically to that impl.
When you want erased dispatch instead, `dyn Shape` boxes a concrete value
behind a vtable — one array can mix impls and dispatch per element:

```rho
trait Shape {
  fn area(self) -> i32;
}

struct Circle {
  r: i32,
}

struct Square {
  w: i32,
}

impl Shape for Circle {
  fn area(self) -> i32 {
    3 * self.r * self.r
  }
}

impl Shape for Square {
  fn area(self) -> i32 {
    self.w * self.w
  }
}

fn draw[T: Shape](s: T) -> i32 {
  s.area()
}

fn main() -> i32 {
  draw(Circle { r: 2 }) + draw(Square { w: 5 })
}
```

The circle and the square answer `12` and `25`, so `draw` totals `37`.

A trait's name alone is not a type: `fn area(s: Shape)` is an error whose message points to
these two spellings.

The static path stays devirtualized; `dyn` is opt-in and per value. A `dyn Shape` is a
heap box carrying a vtable pointer and the value, reference-counted like every heap
object, and dropping it releases the value inside:

```rho
trait Shape {
  fn area(self) -> i32;
}

struct Circle {
  r: i32,
}

impl Shape for Circle {
  fn area(self) -> i32 {
    3 * self.r * self.r
  }
}

struct Square {
  w: i32,
}

impl Shape for Square {
  fn area(self) -> i32 {
    self.w * self.w
  }
}

fn main() -> i32 {
  let shapes: Array[dyn Shape] = array_new();
  // Explicit upcast; the implicit one also works (next line).
  array_push(shapes, Circle { r: 2 } as dyn Shape);
  array_push(shapes, Square { w: 5 });
  let mut total = 0;
  for s in shapes {
    total += s.area();
  }
  total
}
```

The same two impls, boxed behind `dyn Shape`: the loop totals `37` again.

Tuples are fixed-size products with positional elements, and the predefined operator
traits let `+` and `==` work on your own types — dispatched at compile time like any
trait method. `for` over a `Map` hands you `(key, value)` pairs from one snapshot taken
at loop entry:

```rho
struct Vec2 {
  x: i32,
  y: i32,
}

impl Add for Vec2 {
  fn add(self, other: Vec2) -> Vec2 {
    Vec2 {
      x: self.x + other.x,
      y: self.y + other.y,
    }
  }
}

fn main() -> i32 {
  let point = (3, "wasm");
  let (units, label) = point;

  let prices: Map[string, i32] = map_new();
  prices.set("rho", 4);
  prices.set("wasm", 9);
  let mut total = 0;
  for (name, price) in prices {
    total += price * name.len();
  }

  let moved = Vec2 { x: 1, y: 2 } + Vec2 { x: 10, y: 20 };
  units * 100 + label.len() + total + moved.x + moved.y
}
```

`main` answers `385`: `300` from the tuple, `4` from the label, `4 * 3 + 9 * 4 = 48`
from the map, and `11 + 22` from the operator.

A program can also write while it runs. `println` and its siblings go out over WASI
`fd_write`, in `rho run` as well as in the playground:

```rho
fn main() -> i32 {
  for n in 1..5 {
    println("${n} x ${n} = ${n * n}");
  }
  25
}
```

The loop prints `1 x 1 = 1` through `4 x 4 = 16`, and `main` answers `25`.

Every fenced `rho` program in this file is compiled — and run, when it has a `main` —
by the test suite, straight from this file; the results live in the prose, never in
machine-read comments.

A program can also span several files. An `import` resolves against the importing
file's directory — `import "vector.rho";` and the extension-less `import "vector";`
name the same file — and the file's stem becomes the module's name:

```text
// main.rho
import "vector.rho";

fn main() -> i32 {
  let p = vector::Point { x: 20, y: 22 };
  vector::sum(p)
}

// vector.rho — sits next to main.rho
struct Point {
  x: i32,
  y: i32,
}

fn sum(p: Point) -> i32 {
  p.x + p.y
}
```

The law:

- Every imported item is used **qualified** — `vector::Item` for types, enums, traits
  and structs, `vector::fn_name(...)` for functions, `vector::Color::Red` for enum
  variants. Inside its own file an item keeps its plain name; from outside it is only
  ever reached through the module's name. Two files can both define `helper` without
  colliding.
- There is **no flat re-export**: if `vector.rho` imports `math.rho`, the root does not
  get `math::`. Each file imports what it uses; writing `math::add` without importing
  `math.rho` is a diagnostic.
- **Cycles are errors**: `circular import: a -> b -> a` names the chain. The same file
  imported twice through different spellings (`"vector.rho"`, `"./vector.rho"`) is one
  module.
- Imported modules are checked too, and their diagnostics are reported under their own
  file name. Generic functions declared in a module monomorphize per use site, across
  module boundaries like local ones.
- The **root file owns `main`**: a module that defines `main` is a diagnostic, and a
  library file without one stays valid.
- `rho build`, `rho check` and `rho run` resolve imports from disk, relative to the
  input file. The browser hosts run the same law over memory, not disk: the
  playground resolves an import across its open tabs, with the toolchain's std
  units answering `import "std/…";` without being tabs, and the site's cards
  name their std units through the build's `data-needs` — an import nothing in
  that in-memory map answers is a diagnostic.

Inside a project, imports can also reach into **dependencies** declared in the
manifest. A `[dependencies]` table maps a name to a directory inside the project —
or, spelled `{ npm = "..." }`, to the npm package installed under node_modules —
and an import names that dependency explicitly as its first path segment:

```toml
# rho.toml
[dependencies]
geom = "vendor/geom"
```

```text
// src/main.rho — "geom/vec.rho" resolves to vendor/geom/vec.rho
import "geom/vec.rho";

fn main() -> i32 {
  let p = vec::Point { x: 20, y: 22 };
  vec::sum(p)
}
```

The law:

- A string value is a **bare relative path**, resolved against the manifest's
  directory. A table value — `words = { npm = "^4.0.0" }` — is an **npm
  dependency**: the name's imports resolve under the package npm installed
  (the nearest `node_modules/<name>` walking up from the project, `.rho` files
  at the package root, subdirectories as qualified sub-imports), and a missing
  install is a manifest error naming the `npm install` command — installing is
  npm's job, the compiler never fetches. There is no registry resolution, no
  git resolution and no lockfile here: the manifest routes imports onto what
  the install laid down.
- A dependency may carry its own `rho.toml` with its own `[dependencies]` —
  transitive dependencies, npm packages included — and each project's table
  routes only its own files' imports.
- The importing file's directory answers **first**; the named dependency's root
  answers second; at each location the exact path answers first, then the path with
  `.rho` appended, so `import "geom/vec";` and `import "geom/vec.rho";` name the same
  file. An import **more than one** candidate could answer is a compile error naming
  them all: an import must resolve to exactly one file. A bare `import "vec.rho";`
  never reaches into a dependency.
- A path dependency stays **strictly inside its declaring project** (no absolute
  paths, no `..`, not the project itself), so the path-dependency graph cannot
  cycle; an npm dependency legitimately escapes it — npm decides where
  node_modules sits — and npm's tree cannot point back up at the consumer. The
  remaining cycles are import cycles, and `circular import: …` names the chain.
- Module names stay file stems in the one project-wide namespace, so a dependency's
  `vec.rho` is reached as `vec::` — and two dependencies cannot both ship a `vec.rho`
  under that name.
- `rho check` (with no file argument, a project directory named, or a file named inside the project), `rho build`, `rho run`, `rho test` and
  `rho package` honor the table, and `rho package` ships the used dependency sources at
  their project-relative paths, so the archive mirrors `vendor/…` (and
  `node_modules/…` for npm dependencies) and unpacks into a project that
  rebuilds; unused dependency files are left out.

### The standard library is a builtin dependency

The toolchain's std library rides with it. Every host — the CLI, the language server,
the website — registers the std directory it ships under the dependency name `std`, so
a std unit is one extension-less import away and its items are used qualified like any
module's:

```rho
import "std/json";

fn main() -> i32 {
  let parsed = json::parse("[2, 40, 800]".intoBytes());
  let v = match parsed {
    Ok(v) => v,
    Err(_) => json::Json::Null,
  };
  let mut total = 0;
  let mut i = 0;
  while i < json::arrLen(v) {
    let item = match json::at(v, i) {
      Some(item) => item,
      None => json::Json::Null,
    };
    let n = match json::asInt(item) {
      Some(n) => n,
      None => 0i64,
    };
    total += n as i32;
    i += 1;
  }
  total
}
```

The parsed array holds `2`, `40` and `800`, so the total is `842`.

The law:

- `std/json` names the `json` unit of whichever std the resolution order selects;
  the `.rho` spelling (`import "std/json.rho";`) names the same file, and the file's
  stem (`json`) is the module name as always.
- The resolution order, top to bottom: an explicit `[dependencies] std = ...`
  entry (a vendored directory you declared) wins over everything; then the
  npm-installed `@play-rho/std` — `npm install @play-rho/std@<version>` pins the
  project's std (the leg a published std package serves; nothing is on the
  registry yet), the nearest `node_modules/@play-rho/std/std` walking up from the
  project answers; and last, the std the installed toolchain bundles, the default
  leg. The CLI, the language server and the vite plugin all follow it.
- Relative imports stay yours: they resolve against the importing file's directory,
  which is your project's code. The std units' own imports are relative too
  (`std/json.rho` imports its siblings by bare name) — the units are siblings of one
  toolchain version, never a cross-version mix.
- Nothing about `std` is special inside the compiler: the routing is the same
  first-segment law as any dependency, and a host that registers nothing sees no std
  route.

A module can also reach past the language and import what its host provides. An
`extern` declaration names a host function with a typed signature; the declaration has
no body, and every call of it compiles to a wasm import:

```rho
extern "env" fn now_ms() -> f64;
extern "wasi_snapshot_preview1" fn random_get(buf: i32, len: i32) -> i32;
```

The declarations alone compile — and, as the block above shows, the import section only
carries what a call reaches, so this module instantiates with an empty import object.
The law:

- The signature takes exactly the same boundary value set the exports take — `i32`,
  `i64`, `f32`, `f64`, `byte`, `bool`, `char` plus the rich `string`, `Bytes` and
  `Array[byte]`, with `unit` allowed as a result — because a rich value crosses as ONE
  wasm i32: the heap object's pointer, its payload length in the object header at +12
  (the same encoding the exports use; see the ownership contract above). A rich
  parameter is a BORROW: the module owns the object, the host reads the bytes for the
  duration of the call only, and the module's own reference counting releases the
  object afterwards. A rich result is a pointer the host allocated first by calling
  the module's exported `rho_abi_alloc(len, kind)` and filled (inline at ptr+20 for a
  string, byte-packed behind the data pointer at +20 for the buffer kinds); the module
  takes ownership at strong RC 1 and releases it like anything else — which is why a
  module whose reachable externs carry rich values exports the same alloc/free pair a
  rich-exporting module does (scalar-only modules still carry neither).

  The module
  trusts the length field and does not UTF-8-validate a host-produced string on this
  path; a host that hands garbage bytes gets garbage text (U+FFFD per invalid sequence
  when it comes back out through a validating glue). Zero is the failure report: no
  heap object can live at address 0, so a host that could not allocate returns 0 and
  the call site traps with a kind-6 trap record naming the call (a scalar result of 0
  is an ordinary value and never checked). Both surfaces reject anything richer (a
  struct, a tuple, `Result`, a wider array), naming the offending parameter. Type
  parameters are rejected too: calls monomorphize per call site, and a host import has
  no per-instantiation function.
- The host supplies each function at instantiation under the declared names — the
  compiler's `instantiateRho` takes them through its `imports` option (`env.now_ms` and
  `env.random_get` for the block above), and the one-call `run(source, { imports })` runs the
  whole program with them bound — compile to exit status in a single call, no wasm bytes
  handled anywhere. Both calls also take `typedImports`, the marshaled form an application
  wants: a rich `string`/`Bytes`/`Array[byte]` parameter arrives decoded or copied (never a
  linear-memory address), `bool` crosses as a JS boolean both ways, and a rich result may be
  a plain `string` or `Uint8Array` — the wrapper allocates through the module's own
  `rho_abi_alloc` — or `null`, the allocation-failure report the call traps on, named in the
  run's `error` with its line:col. The signatures come from the module's `rho_abi` section,
  so the raw form below stays an escape hatch rather than the price of admission; where both
  options name a function, the raw form wins. `rho run --extern env=./shim.mjs` provides them
  from an ES module: its default export, when an object, is the namespace's function
  table, otherwise its named exports are, and the functions are RAW wasm imports (i32/
  f32/f64 as JS numbers, i64 as `BigInt`; a rich `string`/`Bytes` extern crosses as the
  heap pointer, so the shim implements the borrow/alloc law below itself). The namespace
  spelled alone is `env`; `wasi_snapshot_preview1` and `rho` are `rho run`'s own and
  refuse the flag; a wanted function no shim exports is a clean error naming every pair
  the module wanted. `--extern` runs on the in-process engine only — `--wasmtime` cannot
  link host functions. The `rho_clock` namespace is neither reserved nor refused: `rho
  run` carries it by default (below), and naming it replaces that default wholesale.
- Inside an imported file an extern is used qualified like any
  function, and its import field carries the module prefix (`math::scale`), so two files
  can declare the same extern without colliding; `--extern` binds such an extern by its
  plain name (the qualification is rho-internal), with an export spelled as the exact
  field winning.
- An extern is an import, never an export: `pub extern` is a parse error. One import
  entry is emitted per extern the code can actually reach, in declaration order; an
  extern nothing calls contributes none — no import, and no alloc/free helpers — which
  keeps the import section to what the module's behavior justifies.

rho's std stays off the host with one deliberate exception: `std/clock` — the unit
`std/time`'s header pointed to — declares two externs in the `rho_clock` namespace,
`monotonicMs` (f64 milliseconds on a monotonic clock of arbitrary origin) and
`wallEpochMs` (f64 milliseconds since the Unix epoch), and wraps them as typed values:
an `Instant` for measuring spans, `epochMs`/`epochSeconds` for stamping moments, and
the RFC 3339 stamp of now through std/time's formatter. `std/bench` builds on that
reading: batches, min/median/total spans and ns-per-op figures for a closure, measures
only and asserts nothing. The hosts provide the pair: `rho run` carries the built-in
`rho_clock` group by default (`performance.now()` and `Date.now()`) — a clock-reading
program runs with no flag — `--extern rho_clock=<module.mjs>` replaces it, and the
site's run paths bind the same pair (`rhoClockImports`/`rhoClockGroupFor` in
`@play-rho/compiler`). A host without the pair — plain `wasmtime run`, plain node:wasi,
`rho test`'s engine — fails a clock-reading module at instantiation with the
missing-import error naming `rho_clock.*`, and `rho run --wasmtime` refuses one up
front naming the pairs: the same loud, named refusal every extern gives, never a
silently zero clock. A module that imports the clock but never reads it carries no
clock import at all.

The module's export surface travels in the binary too: every module carries a `rho_abi`
custom section with the ABI version, the compiler version, and each export's boundary
signature — one kind byte per value, so a host reads the true surface even without the
sources. `rho build --dts` (or `dts = true` in the manifest's `[build]`) turns that
section into TypeScript declarations beside the module — the output path with its
extension replaced by `.d.ts` — one `export declare function` per exported `pub fn`,
each exactly typed by the boundary mapping and spelled with the section's own
parameter names (`pub fn setPin(pin: i32, high: bool)` declares
`setPin(pin: number, high: boolean)`; only a parameter the section does not name
falls back to the positional `argN`): `i32`, `f32`, `f64`, `byte` and `char`
are `number` (a `char` is its code point), `i64` is `bigint`, `bool` is `boolean`, a
unit result is `void` — and every non-scalar value (`string`, `Bytes`,
`Array[byte]`, the typed scalar arrays, and the composites below) is one
`number`: the heap object's POINTER, the same law on both sides of the file.
These declarations are for a direct `WebAssembly.Instance` host, and what the
wasm export takes IS a pointer: a rich parameter is allocated by the host
through the module's exported `rho_abi_alloc` and filled (a JS string passed
bare would silently coerce to pointer 0 — exactly what the `number` row
refuses to type-check), and a rich result comes back host-owned: copy what
you need, release with `rho_abi_free`. The `--web` glue's declarations are
the flavor that spells the JS rows (`string`, `Uint8Array`,
`number[] | Int32Array`, the composite interfaces) — there a generated
wrapper implements the protocol for the caller. That flavor's `i64` row
carries the parameter law: an `i64` parameter is `bigint | number` — a safe
integer (|v| ≤ 2^53 − 1) crosses, converted with `BigInt(v)`, and anything
else raises the `TypeError` naming the parameter — while an `i64` result
stays `bigint`, exact past 2^53 where `number` would round. Plus, when the module declares
externs, an imports interface naming the host functions the import section
carries, keyed by module (its name carries the module's own name as a prefix —
`AppRhoImports` for module `app` — so two modules' files never collide): a rich
value spells `number` there (parameters borrowed for the call only, results
allocated through the module's own `rho_abi_alloc`, 0 reporting allocation failure).
Every generated type name carries the module's name as its prefix, and that
name is a derivation law, not a guess: the manifest's `module-name` when set,
else the output artifact's basename without its extension (`rho build
demo.rho -o out.wasm --dts` names the types `OutRhoImports`) — the artifact's
own header states both the law and the name it derived. The
output compiles under `strict` and contains no `any`. Nothing else is declared
yet, deliberately: `memory`, the leak counter, the boundary's alloc/free helpers,
`main` and the `_start` wrapper are the module's own plumbing, not its library API,
and signatures beyond these — collections of non-bytes, fn-typed parameters —
are rejected at the boundary. `rho package` ships the declarations in the archive
when `dts = true`.

The composite values cross the same one-pointer way (rho_abi v1, whose section
records each shape — name, size, type tag, fields and variants with absolute
offsets). The raw declarations spell a composite `number`, the pointer law a
direct host implements itself; the `--web` glue maps them to their natural JS
shapes: a `struct` becomes a plain object, field by field, nested included; an
`enum` becomes its variant name string when the variant carries no payload and a
tagged `{ tag, f0, ... }` object when it does; `Option[T]` is `T | null`; a
`Result[T, E]` result resolves the `Ok` arm and throws a `RhoError` carrying the
converted `Err` payload (a parameter's Err arm hands the class back). The glue's
declarations name the shapes — the struct an interface, the enum a discriminated
union, the Err arm a `@throws` doc — and every composite argument is validated
field by field before anything crosses. A module with composite exports also
carries `rho_abi_alloc_obj(size, tag)`, the shell allocator the parameter objects
are built through.

The glue wraps the import side too: a rich extern parameter arrives decoded — a JS
`string`, or a live `Uint8Array` view over module memory the host borrows for the
call only (the module owns the object; never retain the view past the call, and a
growth detaches it) — and a rich extern result may be a plain JS `string` or
`Uint8Array`, which the wrapper allocates through the module's own `rho_abi_alloc`,
or `null`, which crosses as 0 and traps the call with the kind-6 record. Anything
else raises a `TypeError` naming the import — validation on the JAVASCRIPT side of
the boundary, the layer every export argument is validated on; a `bool` crossing
converts between the JS boolean and its wasm i32, and the generated `.d.ts` types
the imports through a module-named interface (a rich result spelling `| null`, the
failure law).

Exported functions take `char` and the rich kinds exactly as externs do: a
`char` rides the wasm i32 its code point occupies and maps to that number by default,
with a per-export configuration mapping it to a one-character string instead (a
parameter must hold exactly one code point, astral included; a result outside the
Unicode scalar range reads as U+FFFD, the same non-fatal law the string decode has).
A `string`, `Bytes` or `Array[byte]` parameter enters the call module-owned (the host
allocates it through the module's exported `rho_abi_alloc`, writes the bytes —
byte-packed for an `Array[byte]`, one byte per element behind the data pointer —
and the module's own reference counting frees it), and as a result it leaves host-owned (the export returns
the object's pointer; the host copies what it needs and releases it through the
exported `rho_abi_free` — never freeing is a leak the leak counter shows). A module
carries the two helpers only when an export needs them.

`rho build --web` generates the rest of the interop path beside the module: an
ES-module glue whose module-named entry (`loadApp` for module `app`; every
generated name carries the module's own name — `AppRhoModule`, `AppRhoError`,
`AppLoadOptions` — so two modules' glues import into one TypeScript source
without colliding) reads its sibling `.wasm` itself when called bare —
`await loadApp()` is the whole load, and the bytes stay a first argument for a
host that keeps the module elsewhere — and returns one typed method per export, validating every
argument before anything crosses — a wrong call raises a `TypeError` naming the
parameter, never a module trap, and that includes the boundary's stated rules for
each kind (integer ranges, the `char` scalar-value law, buffer lengths, and a
`Uint8Array` over a detached buffer, which reads as empty and is refused by name) —
with strings decoded per the stated non-fatal law and buffers copied out before
release. Buffers and the typed scalar arrays can also cross in a zero-copy view
mode, per export and per value, configured in the manifest's `[web.views]` table:
a view-mode result is not copied out and not freed — it comes back as a real
typed array over the result object's payload region in module memory (a
`Uint8Array` for a `Bytes` payload and for an `Array[byte]` payload alike — both
are byte-packed, one byte per element — and, for the typed scalar arrays, the
exact class at the kind's slot width: `Int32Array`, `BigInt64Array`,
`Float32Array`, `Float64Array`, `Uint32Array` for the code points; the module's
data buffers are 8-byte aligned, so every slot width views legal), and the host
releases the object with the glue's `release(view)` — never
calling it leaks, and the leak shows in `liveObjects()`. `Array[bool]` cannot
cross as a view — JS has no boolean typed array, and a plain `boolean[]` cannot
alias module memory — so it keeps its copy row and the configuration refuses it
by name. A view is valid until a call
that may grow memory: growing linear memory detaches every `ArrayBuffer` the old
memory backed (its `byteLength` then reads 0), so any typed array over module memory
dies with it; the glue detects a grow by checking `memory.buffer`'s byte length
before re-wrapping its own views, and every view it hands out is created over the
memory current at that call's end, never over a detached buffer. `[web.chars]`
carries the per-export `char` mapping. Both tables are project settings: a
single-file build keeps the defaults (copy, code point numbers).

### A library ships as an npm package: `rho build --lib`

A rho library is publishable the way any TypeScript library is: one command writes
the artifact set, `npm pack` turns it into a tarball, `npm install` consumes it.

```sh
node <repo>/packages/cli/dist/cli.js   # the toolchain (the packages are not on a registry yet)
cd my-geomlib                        # the project whose pub fns are the API
rho build --lib --out dist
npm pack ./dist                      # geomlib-0.1.0.tgz
```

`--out` holds four files, and nothing else is needed to publish:

- `geomlib.wasm` — the module compiled as a library: the reachability roots are the
  `pub fn` exports alone, so a `main` in the sources is dead code here (a library is
  not a program — nothing runs by itself), and everything the exports never reach is
  tree-shaken away with it. No `_start`, no `proc_exit`; a library that neither
  prints, reads input, nor declares externs instantiates from the empty import
  object.
- `geomlib.js` — the `--web` glue (one validated method per export, the
  module-prefixed names: `loadGeomlib`, `GeomlibRhoModule`) plus a default export,
  `loadGeomlibFromUrl(options?)`, that reads the sibling `.wasm` (Node fs or fetch)
  and instantiates it — a fresh instance per call.
- `geomlib.d.ts` — the glue's declarations plus the default export's signature. The
  types compile under `strict` and carry no `any`.
- `package.json` — a skeleton with `name`, `version`, `"type": "module"`,
  `exports`, `types` and `files` already wired to those three files; fill in the
  real name and version, `npm publish`. The declared `"type": "module"` travels
  with the package, so the installed glue imports as ESM from any consumer — a
  CommonJS app included.

The consumer side is an ordinary npm install, and two rho libraries install side by
side without colliding, because every generated TypeScript name carries its module's
own name as a prefix — `GeomlibVec2` never meets `StrlibPad`, and the two loads are
`loadGeomlib` and `loadStrlib`:

```sh
node <repo>/packages/cli/dist/cli.js   # the toolchain, built from this repo (not on a registry yet)
cd my-geomlib && rho build --lib --out dist && npm pack ./dist && cd ..
cd my-strlib  && rho build --lib --out dist && npm pack ./dist && cd ..
npm install ./my-geomlib/dist ./my-strlib/dist   # or the published names
```

```ts
import loadGeomlib, { type GeomlibRhoModule, type GeomlibVec2 } from "geomlib";
import loadStrlib, { type StrlibRhoModule } from "strlib";

const geom: GeomlibRhoModule = await loadGeomlib();
const strlib: StrlibRhoModule = await loadStrlib();
const v: GeomlibVec2 = { x: 3, y: 4 };
const report = strlib.pad(`dot=${geom.dot(geom.scale(v, 2), v)}`, 16);
```

A bundled app consumes the same packages through `@play-rho/vite-plugin`, which
recognizes an installed rho package by the `rho` field its package.json carries and
serves the prebuilt wasm through the same glue — the import keeps its
package-flavored shape (`import loadGeomlib from "geomlib"`), and `vite build`
carries each `.wasm` as an asset. `examples/projects/library` is the whole story in
miniature: a vendored library with no `main`, a consumer that compiles as a
program, and the one `rho build --lib` command in the library's manifest comment.

## Status

Works today:

- Functions with typed parameters, recursion and early `return`; monomorphic
  self-recursive generic functions compile, and a runaway call overflows at run time —
  rho's own call-depth check traps as `call depth overflow (limit 5000, depth 5001)`
  naming the function whose entry overflowed (the default limit and its `depth-limit`
  override are described with the other located failures below)
- `let`, `let mut`, assignment and every compound assignment: `+=`, `-=`, `*=`, `/=`, `%=`,
  `&=`, `|=`, `^=`, `<<=`, `>>=`
- `if`, `else if`, `else` and block expressions
- `while`, `break` and `continue`; `for x in a..b` over exclusive ranges, `a..=b` over
  inclusive ones (exact at `i64`'s bounds), `for x in array` over `Array[T]`, `for x in
  set` over `Set[T]` (snapshotted at loop entry, unspecified hash-table order), `for b in
  bytes` over `Bytes`, and `for (k, v) in map` (or `for kv in map`, reading `kv.0`/`kv.1`)
  over `Map[K, V]` — snapshotted at loop entry, the same order `keys()` and
  `values()` have. `for i, v in items` binds the
  element's 0-based position as a fresh immutable `i32` alongside the element (collection
  iterables only; on a range the counter already is the loop variable), composing with
  pair destructuring (`for i, (k, v) in m`)
- Loop labels: a name and a colon before a loop (`outer: while ...`, `outer: for ...`),
  and `break outer;` / `continue outer;` target that loop from any depth inside — labels
  must be unique among the loops enclosing them and never cross a closure boundary
- `i32`, `i64`, `f32`, `f64`, `bool`, `char`, `string` and `unit`. Integer literals are
  range-checked with a wrap window: an `i32` literal may spell anything in
  `-2^31 .. 2^32-1` and the top half wraps (`2147483648` is `-2147483648`, `4294967295`
  is `-1`); `i64` admits only its signed range, so its minimum is written
  `-9223372036854775807i64 - 1`
- `byte`, unsigned 8-bit: every arithmetic result is masked to the low 8 bits, `>>` shifts
  in zeros, and `byte` literals carry a `byte` suffix (`200byte`)
- Bitwise `&`, `|`, `^`, `<<` and `>>`, with a documented precedence order
- Float methods, one WebAssembly instruction each, on `f64` and `f32` values: `sqrt()`
  (correctly rounded; a negative input gives NaN), `abs()`, `floor()`, `ceil()`, `trunc()`,
  `nearest()` (rounds ties to even — not `Math.round`), and the two-argument `min(y)`,
  `max(y)` and `copysign(y)`. `min` and `max` follow the wasm law: if either side is NaN
  the result is NaN (the left side's payload wins), and zeros order by sign
  (`0.0.min(-0.0)` is `-0.0`, `0.0.max(-0.0)` is `0.0`). Bit reinterps move values between
  the float and integer worlds without touching a bit: `x.toBits()` returns `i64` (from
  `f64`) or `i32` (from `f32`), and `f64_from_bits(b)` / `f32_from_bits(b)` build a float
  from those bits — `i64`'s minimum and every NaN payload round-trip exactly
- Integer `/` and `%` by a constant lower to a multiply-high-and-shift sequence at compile
  time (the divisor-0 and `i32` MIN / -1 traps are preserved), and division by a power of
  two becomes a sign-correcting shift — a hot loop pays no hardware divide
- `expr as Type` casts between the numeric types and `char`/`byte`: widening, wrapping
  narrowing, float-to-int that truncates toward zero and saturates (never wraps), and
  float-to-byte that clamps to 0..255
- `struct`, including generic `struct Pair[T]`; `enum` with one or several payloads per
  variant, including generic and recursive `enum Tree[T]`; exhaustive `match` on enum
  values, struct patterns (`Point { x, y: py }`, with a `..` rest naming a subset of
  fields: `Point { x, .. }`), range patterns (`1..=5`, `'a'..='z'`
  over `i32`/`i64`/`byte`/`char`), or-patterns (`A(x) | B(x)`), arm guards
  (`pat if cond => body`), and `match` on `i32`, `i64`, `byte`, `char`, `string`,
  `bool` and float literals (floats and ranges always need a catch-all arm)
- `trait`, `impl Trait for Type` for concrete types and for generic types
  (`impl Draw for Wrap[T]`), inherent `impl` including generic `impl Pair[T] { ... }`, and
  method calls resolved at compile time
- Method-call sugar over imported units: a call the receiver's type has no method for
  resolves to an imported unit's free function whose first parameter takes the
  receiver — with `import "std/text";` in scope, `s.contains("ell")` calls
  `text::contains(s, "ell")`, and generics infer from the receiver like any call
  (`xs.map(fn(x) => x * 2)` over std/iter). The receiver's own surfaces (built-in
  methods, impl and trait methods, the enum vocabulary) always win, and two units
  offering the same name are an ambiguity naming both candidates — the ambiguity
  rides the import set, not the call: with `std/text` and `std/arrays` both
  imported, `"ab".repeat(3)` is one, and the diagnostic names both spellings
  (`text::repeat`, `arrays::repeat[T]`) plus the fix, the qualified call
  `text::repeat("ab", 3)` (dropping one of the imports works too). A receiver the
  sugar handles directly (a binding, a literal, a field or index chain, a call
  result, a collection literal) resolves; any other receiver shape, and any receiver
  nothing takes, keeps the no-method error — now hinting the qualified call when an
  imported unit ships the name
- Operator overloading through the predefined traits `Add`, `Sub`, `Mul`, `Div`, `Rem`,
  `Neg`, `BitAnd`, `BitOr`, `BitXor`, `Shl`, `Shr`, `Eq` and `Cmp`:
  `impl Add for Vec2 { fn add(self, other: Vec2) -> Vec2 { ... } }` makes `+` (and each
  of the others, and unary `-` via `Neg`, and `==`/`!=` via `Eq`) work on your own
  structs and enums, dispatched monomorphically at compile time exactly like a trait
  method. `impl Cmp for V { fn cmp(self, other: V) -> i32 { ... } }` provides `<`, `<=`,
  `>`, `>=` — the method returns negative/zero/positive and the operators compare its
  sign
- Compound assignment rides the same traits (`x += y` lowers to the `Add` call
  with the result stored back, on locals, struct fields and captured `let mut`);
  primitives keep their built-in operators and strings keep the in-place `+=` fold, and
  neither can be overloaded
- Tuples `(a, b)` with `(T1, T2)` types in every type position — parameters, returns,
  `let` annotations, struct fields, enum payloads, generic arguments — with positional
  access `t.0`/`t.1` (nested chains included: `t.1.0`), destructuring `let (a, b) = t`
  and `for (k, v) in ...` (nested patterns and `_` wildcards included), tuple patterns
  in `match` (`(a, b) => ...`), and element-wise `==`/`!=` when every element type
  supports it. Tuples are immutable and there are no single-element tuples: `(x)` is
  just `x`
- Trait bounds on generic functions and on generic struct/enum type parameters:
  `fn draw[T: Shape](x: T)` and `struct Box[T: Draw]` — every instantiation must pass a
  type with an `impl` of each bounded trait, and a method call on the parameter dispatches
  statically to that impl
- Dynamic dispatch through `dyn Trait` trait objects: `expr as dyn Trait` (and the same
  upcast implicit at annotated bindings, assignments, arguments, returns, fields and
  collection elements) boxes a heap value behind a per-(concrete type, trait) vtable;
  `Array[dyn Shape]` mixes impls and `s.area()` dispatches per element; a `dyn Shape`
  also satisfies a `T: Shape` bound; `Option[dyn Shape]` and `weak[dyn Shape]` work like
  any heap value. No downcasting, no sub-trait upcasts (`dyn Sub` to `dyn Super`), no
  boxes over scalars, and no `dyn` over a trait whose method signatures name `Self` —
  including every operator trait; the compiler points at the `dyn` and suggests the
  generic bound that does work
- Your own generics: `struct Pair[T]`, `enum Tree[T]`, `fn id[T](x: T) -> T` — type
  arguments are always inferred from arguments and annotations, never written at call sites
- Closures `fn(x: i32) -> i32 { ... }` and function types `(A, B) -> R` in parameter and
  return positions, struct fields, enum payloads and collection elements; a bare function
  name is a value; captures are by value and immutable, except that a captured `let mut`
  variable becomes a shared cell the closure and the enclosing function both read and
  write; method values (`h.op` with the receiver captured by value) turn any impl or
  trait method into a function value
- Built-in `Option[T]`, `Result[T, E]` and the `?` operator
- `Array[T]`; `Map[K, V]` and `Set[T]` as hash tables with `remove`, whose keys and Set
  elements are restricted to `string`, `i32`, `i64`, `byte`, `char`, `bool` and `Bytes` — Array
  elements and Map values hold any type, including `i64` and `f64`; `Map.keys()` and
  `Map.values()` return snapshot arrays; `Bytes` (`push`, `get`, `set`, `len` — a set
  on an existing key updates that entry in place, keeping the table's iteration order)
- Bounds-checked element access: every `a.get(i)` / `a.set(i, v)` / `a[i]` / `a[i] = v` /
  `b.get(i)` / `b.set(i, v)` and `pop` compares the index against the collection's length, and an index past the end — or a
  negative one — fills a fixed trap record (kind, operands, and the failing site's source
  offset; the layout lives at `TRAP_RECORD_ADDR` in `packages/compiler/src/ir.ts`) before
  trapping
- `rho run` and `rho test` read the trap record after a wasm trap and print
  `error: index 12 out of bounds (length 3) at demo.rho:6:10`; the playground and any other
  host read the same record from the exported memory (fixed address, the kind word doubles
  as the pending flag, `main`'s entry clears it) and resolve the offset against the source
  it compiled. `pop` on an empty array is out of bounds the same way
- Every runtime failure carries a rho location through the same record: integer `/` and `%`
  with divisor zero — or `i32`'s MIN / -1 overflow — trap as `integer division fault
  (divisor N)` naming the division site (constant divisors never reach the check: they
  compile to multiply-and-shift); runaway recursion traps as `call depth overflow (limit
  5000, depth 5001)` at the function whose entry overflowed — the depth check counts calls,
  not stack bytes, and `depth-limit = 0` in rho.toml (or `depthLimit: false`) turns it off;
  and the assertion builtins `assert(cond, msg)`, `debug_assert(cond, msg)` (emitted only
  in debug builds) and `unreachable(msg)` trap as `assertion failed: <msg>` — the message
  must be a string literal, because the host reads it from the module's string pool after
  the trap
- Bounds checks the compiler proves away: where a loop provably reads in range — the
  canonical `for i in 0..a.len() {
  ... a.get(i) ... a.set(i, v) ... }` shape, a `while` over a snapshotted length, a
  length read in the condition itself (`while k < a.len()`: the check re-reads the
  current length every iteration and the body provably cannot change it), a reversed
  walk (`j = a.len() - 1; while j >= 0 { ... a.get(j); j -= 1 }`), and
  `for x in a` bodies that cannot reach the sequence — the compiler drops the checks itself
- Loops the counting proof rejects get a second chance: an interval analysis over the
  loop's integer state elides affine indexes — `xs.get(idx - k2)` over nested inductions,
  `buf.get(base + 1)` over an offset local, plain-local bounds, and array lengths known
  from the build loop that filled them (`while k < taps { cs.push(...); k += 1 }` pins
  `cs.len()` to the bound exactly) — renaming a site only when its index interval folds
  to `[numeric ≥ 0, length − numeric ≥ 1]` in exact algebra with wrap-headroom gates, and
  refusing the whole loop on any capture, allocation, field store or user call
- `getUnchecked`/`setUnchecked` on `Array[T]` and on `Bytes` are the explicit
  escape hatch for hot loops the analysis cannot prove: same shapes as `get`/`set`, no
  check emitted, and out-of-range is undefined within the sandbox — it may read garbage,
  corrupt the heap, or trap, so the record carries nothing reliable for such a trap
- `weak[T]` with `weak_new` and `weak_upgrade`
- String concatenation with `+`, interpolation `"${expr}"` for the primitive types,
  string equality and `.len()`. In literals `\xNN` spells the Latin-1 scalar re-encoded
  as UTF-8, so `"\xFF"` has length 2, not 1
- Printing: `print`, `println`, `eprint` and `eprintln` over WASI `fd_write`, in `rho run`
  (Node.js and `--wasmtime`) and in the playground
- Input: `readLine()` returns one line of stdin without the newline; `rho run` reads
  piped stdin (Ctrl-D ends interactive input) and the playground has an input box
- Shortest round-trip float formatting with no exponent: `1.0` prints as `1`, `3.5` as
  `3.5`, and huge floats spell out every digit
- A command line, a formatter, a language server and a browser playground
- Multi-file programs: `import "vector.rho";` (or the extension-less `import "vector";`)
  with qualified access (`vector::Item`, `vector::fn(...)`), resolved relative to the
  importing file by the CLI and the language server. The std library is a builtin
  dependency: `import "std/json";` resolves the unit the installed toolchain ships
- Dependencies in a project: a `[dependencies]` table in `rho.toml` maps a name to a
  directory inside the project (or, `{ npm = "..." }`, to an npm-installed package
  under node_modules), `import "geom/vec.rho";` routes on that first segment
  (the importing file's directory answers first, the dependency second, and an import
  more than one candidate could answer is an error naming them all), a dependency may
  carry its own `rho.toml` with its own table (transitive, acyclic by construction), and
  `rho package` ships the used dependency sources so the archive rebuilds
- Host functions declared in rho: `extern "env" fn now_ms() -> f64;` imports a function
  the host supplies at instantiation, and its calls compile like any call — through
  generics, as function values, inside `pub fn` exports and around `?`. Signatures take
  the same boundary set the exports take (scalars plus `string`, `Bytes` and
  `Array[byte]` under the borrow/alloc law of the boundary contract above; a rich
  result coming back 0 traps with the kind-6 record), the emitted module
  carries one import per reachable extern (declaration order; an uncalled one emits
  none), and the language server's hover, completions and outline list externs like the
  functions they are
- A library surface a host can call: `pub fn` exports take the boundary scalars
  (`char` included, as its code point) plus `string`, `Bytes` and `Array[byte]` (owned
  across the call via the module's exported
  `rho_abi_alloc`/`rho_abi_free`; scalar-only modules carry neither helper), each
  module carries the `rho_abi` custom section describing its surface, and
  `rho build --web` generates an ES-module glue beside the module — one validated,
  exactly-typed method per export (a wrong argument raises a `TypeError` naming the
  parameter, never a trap), TypeScript declarations included. Round-trip tests pin
  every mapping cell; two instances of one module keep independent heaps.
- The instance contract, for calls that trap: the trap escapes as a
  `WebAssembly.RuntimeError` with the trap record filled (kind, operands, source
  offset), and the record stays pending — only `main`'s prologue clears the kind
  flag, and the objects the trapped call built stay stranded, because traps unwind
  without the reference-counting cleanups. The instance is reusable for clean
  calls — they compute bit-identically, and every export's prologue resets the
  call-depth counter, so re-entry after a depth trap is never poisoned — but it is
  never pristine: a host that needs a clean slate instantiates fresh, as the
  playground's exports panel does. All four trap classes (out-of-bounds access,
  integer division fault, call-depth overflow, out-of-memory abort) are pinned in
  `tools/reliability.test.mjs`.

Does not exist yet:

- The extension on the VS Code Marketplace

### Safety, stated precisely

What is guaranteed — each claim pinned by tests that fail if it stops holding:

- **Bounds checks at every access site.** Every `array.get`/`array.set`/`array.pop`
  and `bytes.get`/`bytes.set` compares the index against the length before touching memory. A
  site the compiler provably renames to unchecked (the counting and interval
  proofs, or an explicit `getUnchecked`) stays inside the wasm sandbox: an
  out-of-range access there reads garbage or corrupts the module's own heap, but
  never memory outside the module. Pinned by the trap-record and boundary tests in
  `tools/reliability.test.mjs`, the located-error tests in
  `packages/cli/test/cli.test.mjs`, and the browser leg in
  `tools/browser-contract.test.mjs`.
- **The WebAssembly sandbox.** A compiled module is standard wasm: linear memory
  only, and no imports beyond the WASI shims its shape needs and the externs it
  declares — a module that neither prints nor reads instantiates with an empty
  import object. The engine, not rho, enforces the line between the module and
  its host. Pinned by the "modules load with no host" tests in
  `tools/reliability.test.mjs`.
- **Reference counting is verified, not trusted.** A dedicated IR pass inserts
  every increment and decrement, and a balance checker proves the counts re-zero
  on every path before a module is emitted; `compile` reports the check in its
  result, and the tests refuse a build where it did not pass. Pinned by
  `packages/compiler/test/rc-verify.test.ts` and by the zero-live-object
  assertions every runner and soak applies (`__rho_live_objects`).
- **The boundary validates before it crosses.** The `rho build --web` glue checks
  every argument in JavaScript — type, range, length — and a wrong call raises a
  `TypeError` naming the parameter, never a trap; a rejected call leaves the
  module untouched. Pinned by `packages/cli/test/web.test.mjs` and run over a
  full seeded range by `tools/boundary-fuzz.test.mjs`.
- **Failures carry locations; clean runs reclaim everything.** Every checked
  runtime failure fills a trap record in the module's own memory — kind,
  operands, source offset — that an in-process host reads after the trap, and a
  program that ends normally owns zero live objects, short run or long churn.
  Pinned by the trap-record tests, the soak tests in `tools/reliability.test.mjs`,
  and the fuzzer's leak oracle in `tools/fuzz.mjs`.
- **Builds are reproducible.** The same sources compile to byte-identical wasm,
  metadata included. Pinned by the reproducible-builds tests in
  `tools/reliability.test.mjs` and the byte-identity tests in the compiler's own
  suite.

What is not guaranteed — the honest edges:

- **Reference cycles leak.** Reference counting cannot free a cycle, and there is
  no cycle collector; a cycle is counted live by `__rho_live_objects` forever.
  The leak check is the detector: end interactive scenarios at zero live objects.
- **Use after release is undefined.** The move rules turn most use-after-move
  into a compile error, but a host that keeps a view into module memory past a
  call that may grow it — or reads through a pointer after the object was
  released — is outside every guarantee here.
- **An unchecked access out of range is undefined within the sandbox.**
  `getUnchecked` may read garbage and `setUnchecked` may corrupt the heap; the
  trap record carries nothing reliable for such a trap.
- **A trapped exported call leaves the instance reusable but never pristine.**
  See the instance contract above: the record stays pending and the trapped
  call's objects stay stranded for the life of the instance.
- **Integers wrap silently on overflow.** The raw operators wrap; the opt-in forms
  exist — the `checked_add`/`checked_sub`/`checked_mul`/`checked_div`/`checked_rem`
  methods on `i32`/`i64` answering `Option[T]`, and `std/checked`'s wrapping and
  saturating families — but nothing turns the silent wrap off by default.

## Get started

The packages are not on a registry yet — build the `rho` command from this
repository (Node.js 24 or later is the only requirement):

```sh
pnpm install && pnpm build
alias rho='node /path/to/this/repo/packages/cli/dist/cli.js'
```

`rho init` scaffolds a project — `rho.toml`, `src/main.rho`, a
`src/main.test.rho`, a README and a `.gitignore` for `/target` — and `rho run`
inside it compiles the project and runs the built module:

```sh
rho init hello
cd hello
rho run
# hello, world
```

`rho run` executes the compiled module with the WebAssembly engine built into Node.js and
exits with the status `main()` returned, truncated to 0..255 like any POSIX process. With
[wasmtime](https://wasmtime.dev/) on your `PATH`, `rho run <file> --wasmtime` runs the same
module there as a WASI command instead: the module carries a generated `_start` wrapper
that calls `main()` and hands its result to `proc_exit`, so both paths exit alike. Wasmtime
itself refuses to relay statuses of 126..255, treating them as shell-reserved; such runs end
in its error rather than a status. A runtime failure under wasmtime shows the engine's own
crash report — wasm function names, no `file:line:column` — because the failure record sits
in the module's memory, which wasmtime does not expose after a trap; the located `error:`
messages are the Node.js engine's.

`rho run` also takes a module `rho build` wrote, so a program compiled once runs again
without recompiling — `rho run app.wasm`, including the file the playground's Download
button hands you. The bytes run through the same engine with the same host law (the WASI
shims, the built-in clock, `--extern` shims, and the `rho.oom` hook bound when the
module's own imports declare it), and the module's `rho_abi` section is checked first: a
module another compiler generation built is refused with the mismatch message, and bytes
that carry no such section are refused as not a rho module. Build flags shape
compilation, so they refuse beside a `.wasm` — build with them, then pass the module.

A program whose extern declarations reach the host runs too: `rho run <file> --extern
env=./shim.mjs` loads the ES module at the path and provides its functions under the
named namespace — the default when none is spelled, `wasi_snapshot_preview1` and `rho`
being `rho run`'s own namespaces and refusing the flag. Exports bind by name as raw wasm
imports under the boundary contract above, and a function the module wants but
no shim exports ends the run with one `error:` line listing every missing pair. The flag
repeats per namespace and composes with the build flags; `--wasmtime` refuses it —
the external engine cannot link host
functions. One namespace needs no flag at all: `rho run` provides the built-in
`rho_clock` clock — the pair `std/clock` wraps — so a clock-reading program just runs.

The rest of the tool serves the same loop: `rho build` writes the module, `rho check`
type-checks without emitting one, `rho fmt` formats in place (`--check` verifies and
writes nothing; the formatter never drops a comment — a comment it cannot place leaves
the file untouched), `rho test` compiles and runs every `*.test.rho` under the project or
the paths you name, judging each by its run's exit status — a suite carries its checks in
code, through `std/test`, and `main` returns `test::exitCode(s)`, `0` when every check
passed — and
`rho package` zips a project for distribution. `rho doc` prints a module's or a
project's public API as markdown — `///` comment lines directly above a declaration
become its description, `--builtins` documents the builtin types' methods — which is
where the standard-library reference on the website comes from. All of them are
project-aware when a
`rho.toml` is present (see [Projects](#projects)), and the showcased programs in this
repository run the same way: `rho run examples/01-fibonacci.rho` prints `55`.

Or skip the terminal: the [playground](https://play-rho.github.io/rho/playground/) runs the
same compiler in your browser. Its editor has the language server's analysis behind it:
<kbd>Ctrl</kbd>+<kbd>Space</kbd> lists the keywords, builtin functions and the identifiers in
scope at the caret — after a dot it lists what the receiver actually has, from user-declared
impl methods to the built-in `string`/`Array`/`Map`/`Set` methods with the concrete type
arguments spelled out — resting the mouse on a name shows its type or signature, every use
of the symbol under the caret lights up in the editor, and diagnostics
are underlined at their ranges. <kbd>F2</kbd> renames the symbol at the caret across all its
uses, shadowing respected, and <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd> — or the Format
button — reformats the program, refusing and leaving the text untouched when a comment would
have to move. An outline panel beside the editor lists the program's
functions, structs, enums, traits and impl blocks with their members: clicking an entry
places the caret at the declaration, and the entry holding the caret stays highlighted as
it moves.

### Run it on your desktop

The same compiler runs as a native desktop program: [demo/electron](demo/electron/README.md)
is a minimal Electron app whose window holds an editor, live-streaming stdout/stderr
panes, a picture pane for PPM output and four built-in programs with their pins intact —
programs compile in the renderer and execute in a Worker with the site's stop limit,
over a local `rho-demo://` protocol with no HTTP server and no Node APIs in the renderer.
From a built checkout:

```sh
cd demo/electron
pnpm install && pnpm build
npx electron .          # the window
npx electron . --smoke  # the pinned headless proof: runs every built-in, exits 0
```

The other ways to see rho run — the web playground, the live `/bench` comparison and the
examples gallery — have their sections above; the runnable program demos are indexed by
kind, with one-line proofs and exact commands, in [demo/README.md](demo/README.md).

### From a checkout

The packages are built from this repository. To run the CLI from the sources — or to
work on rho itself — you need Node.js 24 and pnpm 10:

```bash
git clone https://github.com/play-rho/rho.git
cd rho
pnpm install
pnpm build

node packages/cli/dist/cli.js run examples/01-fibonacci.rho
# 55
node packages/cli/dist/cli.js check examples/03-result.rho
# examples/03-result.rho: ok
```

## Tools

| Command | Does |
| --- | --- |
| `rho build [<file.rho>|<dir>] [-o <out.wasm>] [--dts] [--web]` | Compile to a WebAssembly binary; `--dts` also writes TypeScript declarations beside it; `--web` writes those plus an ES-module glue that validates every call |
| `rho build --lib [--out <dir>]` | Build the library package: the wasm (pub exports as the only roots), the glue + loader `.js`, the `.d.ts`, and a `package.json` skeleton, into one directory |
| `rho check [<file.rho>|<dir>]` | Type-check without emitting a module; a file named inside a project is checked the way its project uses it |
| `rho run [<file.rho>|<dir>|<module.wasm>] [--wasmtime] [--extern ns=shim.mjs]` | Run `main()` — compile a source, run a project directory, or run a compiled module as it stands — with host functions for its externs |
| `rho watch [<file.rho>|<dir>] [--run]` | The dev loop: recompile on every save, one line per build (the first diagnostic on a broken one); `--run` re-executes the program after every good build, killing the previous run first |
| `rho test [paths...] [--list] [--filter S] [-q] [--wasmtime]` | Run `*.test.rho` files and check their headers |
| `rho fmt [paths...] [--check] [--diff]` | Format `*.rho` files in place, check that they are formatted, or preview the change as a diff |
| `rho doc [<file.rho>|<dir>] [--builtins] [--out <file>]` | Print the API reference as markdown; `--builtins` documents the builtin surface instead |
| `rho init [<dir>] [--force]` | Scaffold a hello-world project (`rho new` is an alias) |
| `rho package [<dir>]` | Zip the project's module, sources and manifest for distribution |

The formatter never drops a comment. When it cannot place one without moving it, for example
a comment inside an expression, it leaves the file untouched and says so.

### Projects

`rho build`, `rho run` and `rho test` also work on a whole project (`rho check`,
`rho doc` and `rho watch` too when no file argument names one, and `rho package` always):
when the working
directory (or any directory above it) holds a `rho.toml` manifest, they act on the project
the manifest describes. The project can be named from anywhere instead of cd-ed into:
a directory argument (or a `rho.toml` path) — `rho run examples/hello`, `rho build
examples/hello`, `rho test examples/hello`, `rho package examples/hello` — acts on the
project the manifest at or above that directory describes, and a directory with no
manifest at or above it is refused, naming the directory. With an explicit file argument
they stay single-file commands — `rho check` excepted: its file argument is checked
the way the file's own project uses it (below).
The manifest is TOML with one `[package]` table; `name`, `version` and `entry` all have
defaults (the project directory's name, `0.1.0`, `src/main.rho`), while a misspelled key or
a wrong-typed value is an error naming the line:

```toml
[package]
name = "hello"
version = "0.1.0"
# entry = "src/main.rho"  # the default
```

`rho init <dir>` (or `rho init .` for the current directory, `rho new` as an alias)
scaffolds the same hello-world project — the manifest, the sources, the README and the
`.gitignore` — refusing a non-empty directory without `--force`, and even `--force`
only ever adds the missing scaffold files. An optional `[dependencies]` table declares dependencies
(the law is in "Imports" above: a string value is a bare relative path inside the
project, a `{ npm = "..." }` table is an npm-installed package, an explicit
`name/…` first segment in the import, transitive through a dependency's own
manifest — and no registry resolution, git resolution, or lockfile; installing is
npm's job). Inside a project:

- `rho check` (with no file argument) checks the manifest's entry; a file argument is
  checked the way its project uses it — the entry and a `*.test.rho` as the programs they
  are, any other file as a module of the project (`pub` stays its public-surface notation,
  the export rules don't apply), so a library module checks cleanly before anything imports
  it; a file outside any project checks as the program it is. `rho build` writes the
  module to `target/<name>/<name>.wasm` (`-o` overrides the path), and with `--dts` (or
  `dts = true` in `[build]`) a `<name>.d.ts` beside it.
- `rho run` builds the entry and runs the built module; the manifest is found by walking up,
  so any subdirectory of the project works.
- `rho test` searches the whole project for `*.test.rho` files, rooted at the manifest, and
  resolves their dependency imports against the project's `[dependencies]`.
- `rho package` writes `target/package/<name>-<version>.zip` holding the compiled module,
  the manifest, and exactly the sources that produced it — the used dependency sources
  included, at their project-relative paths, each reached dependency's `rho.toml` beside
  them, so the archive unpacks into a project that rebuilds; unused dependency files are
  left out. Plus the declarations when `dts = true`. Running the unpacked archive is a
  source-level command again — `rho run` inside it — and the shipped module runs as it
  stands: `rho run <name>.wasm`. The archive is deterministic: entries
  are sorted, stored uncompressed with a fixed timestamp, so two runs of the same sources
  produce byte-identical zips.

Beyond the showcased examples, `demo/tools/` carries verified command-line tools written in
rho — the JSON tool, a rho tokenizer, a CSV-to-JSON converter and an INI parser — covered in
"Written in rho" below.

`rho fmt` takes any number of paths: each file argument is formatted as given, each directory
is searched for `*.rho` files the way `rho test` searches for `*.test.rho` files (recursive,
skipping `node_modules`, `build`, `dist`, `target` and hidden directories), and with no paths the current
directory is searched. Every rewritten file is reported with a `formatted <path>` line and the
run ends with a summary. `--check` writes nothing: each file that is not formatted — or holds a
comment the formatter cannot place — is named with a one-line reason, and the exit status is 1
when any file fails the check.

`rho test` is the test runner for real test programs: a `*.test.rho` file carries its
checks in code, through `std/test`, and never in comment conventions. With no paths it
walks the current directory for `*.test.rho` files — skipping `node_modules`,
`build`, `dist`, `target` and hidden directories — and each path argument is one file to run as given or
a directory to search the same way (`--list` only names what was found). Inside a project the
search is rooted at the `rho.toml` manifest instead of the current directory. The verdict is
the run's exit status: every file must compile and run without trapping, and `main()` must
return `0`. The conventional shape is a `std/test` `Suite` — check, print, and return
`test::exitCode(s)`:

```rho
// title: Arithmetic holds
import "std/test";

fn main() -> i32 {
  let s = test::suiteNew();
  let s = test::eqI32(s, "2 + 3", 5, 2 + 3);
  println("2 + 3 = ${2 + 3}");
  test::exitCode(s)
}
```

The suite prints `2 + 3 = 5` and `main` returns `0` — every check passed.

Each file reports one line — `✔ name` when it passes, `✘ name — reason` when it does not —
followed by an `N passed, M failed` summary; the exit status is 0 only when everything
passed, and 1 when nothing was found at all. `name` is the file's `// title:`, or its path
relative to the current directory. A failing test's own output — its suite's failure
report — prints indented under the `✘` line, so a broken check names itself. `--wasmtime`
applies the same law through an external wasmtime, where the only relayed value of `main()`
is the exit status it handed to `proc_exit`, truncated to the low byte.

`@play-rho/lsp` is a language server (`rho-lsp`) with diagnostics, hover, go to definition,
completion that answers for the position (after a dot: impl methods, built-in collection
methods with concrete type arguments; where a type is written: only types, a trait among
them as the `dyn Trait` item; after `dyn`, in a bound and after `impl`: the trait names),
document symbols, document highlights (every use of the caret symbol,
read/write classified where provable), references, rename (with `prepareRename`) and
whole-document
formatting. Go to definition crosses imports: a qualified reference
(`vector::Item`, the module segment, or the import line itself) opens the imported file at
the declaration. Rename and references cross the project: a reverse-import index finds
the files that import the open one, so renaming an exported item updates its importers
through one workspace edit, references list the reverse sites, and workspace symbol
search covers indexed files no editor has open. Formatting follows the same
contract as `rho fmt`: a comment the formatter cannot place leaves the text untouched.
It speaks JSON-RPC over stdio and has no runtime dependencies. The pure
analysis behind hover, completion, document symbols, references, rename and diagnostics
lives in the package's
`analysis` entry, which is free of Node APIs and takes the compiler as a parameter — the
playground imports the same module, so the browser editor and the server cannot drift apart.

### Build profiles

A project can name a whole build configuration once and select it per command. `rho.toml`
takes a `[build]` section — `oom`, `initial-pages`, `max-pages`, `fixed-memory`,
`depth-limit`, `module-name`, `dts`, `simd`, `debug` — and any number of
`[profiles.<name>]` tables with the same keys; a command picks one with `--profile <name>`:

```toml
[build]
initial-pages = 1

[profiles.release]
oom = "hook"        # a failed memory grow calls the imported rho.oom instead of trapping
initial-pages = 4
fixed-memory = true # the memory maximum is pinned at the initial size
dts = true          # write TypeScript declarations beside the module

[profiles.compat]
simd = false        # reject every SIMD builtin call with E0213 — for engines without wasm SIMD
```

The precedence law is one chain, each layer overriding the previous: compiler defaults <
`[build]` < the selected profile (only the keys it spells; the rest keep `[build]`'s
values) < the command's flags. Without `--profile`, `[build]` applies as is, so a manifest
with no `[profiles]` table builds exactly as it always did. Not every combination is safe
together, and each unsafe one is rejected where it can be seen:

| feature | conflicts with | rejected |
| --- | --- | --- |
| `fixed-memory` | an explicit `max-pages` | at manifest parse (one table), or at profile activation (`[build]` and a profile disagree); a `--fixed-memory` flag stays an override |
| `oom = "hook"` | `--wasmtime` | at run selection — the hook is a host import, and wasmtime links no host functions |
| `simd = false` | a SIMD builtin call | at compile — `E0213` at each call site, in the program's files and the std units it imports |

The last row has a deployment face: a module carrying v128 instructions does not even
load in an engine older than Chrome/Edge 91, Opera 77, Firefox 89, Safari/iOS 16.4,
Samsung Internet 16, Node 16.4 or Deno 1.9, so code destined for such engines builds with
`simd = false` and fails at its call sites instead of at instantiation. In a vite app,
`@play-rho/vite-plugin` maps the project's browserslist (a `.browserslistrc` file or the
package.json `browserslist` field, found by walking up from the vite root) onto that gate
automatically: any selected target that can predate wasm SIMD compiles with `simd = false`,
an INFO log names the deciding query, a query the plugin cannot parse fails the build
rather than guessing, and `rhoPlugin({ simd: ... })` always wins. The site
[guide's Build profiles stop](https://play-rho.github.io/rho/docs/guide/) shows the same
system with its runnable cards; `rho build --help` spells the whole law on the command
line.

## Written in rho

### The standard library

`std/` is 45 units of verified rho — ~38,400 lines, every public
function tested through the real compiler by a driver in `std/tests/`
whose exact stdout `tools/std.test.mjs` asserts, against values
recomputed independently in JavaScript (BigInt for i64, bit views for
floats, the WHATWG decoder for UTF-8, BigInt reimplementations for the
hash and random laws, Node's zlib for the inflate fixtures). Each unit
opens with a `// version:` line, and its header states the unit's law —
the exactness and determinism claims the drivers pin.

| Unit | Lines | What it is |
| --- | --- | --- |
| `inflate` | ~1,860 | the complete DEFLATE codec: decompression (RFC 1951: stored, fixed and dynamic Huffman, LZ77) with zlib (RFC 1950, Adler-32) and gzip (RFC 1952, CRC-32 + ISIZE) wrappers and strict positioned errors, plus compression — a greedy LZ77 hash-chain matcher feeding stored, fixed- and dynamic-Huffman encodings, best-of size law, wired into the PNG encoder |
| `image` | ~1,730 | PNG and PPM images in pure rho: `decodePng` (bit depth 8 — gray, gray+alpha, RGB, RGBA, palette — all five de-filter steps, CRC-32 verified, IDATs inflated through `std/inflate`) and `encodePng` (the unit's own LZ77/Huffman DEFLATE), the alpha-preserving twins `decodeRgba` (palette tRNS honored) and `encodePngRgba`, `readPpm`/`writePpm`, the pixel ops `toGray`/`resizeBilinear`/`crop`/`flipH`/`flipV`/`convolve3x3`, and the compositing surface: the exact integer alpha laws (`alphaOf`/`combineAlpha`/`blendChannel`), the `Mask` coverage type (`maskClear`/`maskGet`/`maskSet`/`maskOver`/`maskFromAlpha`, filled by std/geom's `fillRingsCov`), and `Rgba` with `over`/`plus`/`erase`/`maskOnto`/`rgbaFromImage`/`imageFromRgba` — RGB8 stays the canonical opaque exchange format, and color management and float premultiplied alpha are honestly out |
| `geom` | ~1,920 | 2D vector geometry over f64: affine `Mat2d` transforms (compose, exact inverse refusing the exactly-singular determinant), quadratic/cubic Bezier evaluators and adaptive flattening, bounding boxes, line clipping against a frame, polyline stroking (`strokeOutline`/`strokePath`, caps and joins, the SVG miter-limit law), the scanline polygon fill (nonzero and even-odd winding) onto a std/image Image, and its coverage twin `fillRingsCov` — the same ring walk painting exact per-pixel coverage bytes (4x vertical supersampling, exact horizontal integral) into a std/image Mask — every failure a `Result[_, GeomErr]`, nothing traps |
| `svg` | ~1,380 | the fill and stroke halves of SVG path data: the `d`-attribute subset (M L H V C S Q T A Z and their relative twins, the elliptical arc included) parsed with SVG's exact number syntax, walked into std/geom rings and outlines under the S/T reflection and implicit-close laws, then scanline-filled or stroked (caps, joins, the miter limit) onto a std/image Image — any other command refused as a positioned `Unsupported`, never guessed |
| `json` | ~2,390 | The JSON tree, exact number law, canonical serializer, structural equality, positioned errors, and the string-key spellings since 1.1 (`get`/`member` carry the `.intoBytes()` at the boundary, `asText` folds asStr plus the UTF-8 decode into one Option) |
| `math` | ~1,770 | the integer-scalar family (abs/absI64/min/max/minI64/maxI64/clamp/clampI64/clampF64 — the clamp laws and the abs(MIN) wrap corner stated), exp/ln/log/pow/sin/cos/tan/asin/acos/atan/atan2/sqrt, pi and e, the hyperbolic family (expm1/sinh/cosh/tanh), and an exact-significand fmod in pure rho (fdlibm-family algorithms), validated against the host libm with stated ulp bounds |
| `simd` | ~230 | total one-line wrappers over the language's `V128` vector ops: the f32x4 arithmetic family, i32x4 add/sub/mul, the lane-blind and/or/xor, and the window load/store pairs (checked and `+Unchecked`) over `Array[f32]`, `Array[i32]` and `Bytes` |
| `parse` | ~1,020 | `parseI32`/`parseI64` (radix-aware) and `parseF64` — bit-exact decimal-to-double |
| `ini` | ~990 | INI parser and writers, last-value-wins, round-trip fixed point |
| `iter` | ~1,060 | the eager combinators over `Array[T]`: `map`/`filter`/`fold`, the three concrete sums (i32/i64/f64 — no numeric trait exists for a generic one, the header says so) and the same-shaped concrete extremes `max`/`min` per numeric type (None on empty, the NaN comparison law pinned both ways), `maxBy`/`minBy` over a caller's strict-weak ordering with the first-of-equal law, `count`/`any`/`all`/`position`, the short-circuiting `find` (find/position agreement pinned), `flatMap` (one walk, f called exactly len(xs) times), clamping `take`/`drop`, and `forEach` — each allocating its answer, the RC releasing it, pinned leak-free through a chained pipeline. Since 1.4 the lazy view rides beside them for the one-consumer big-input pipeline: `iter::lazy(xs)` + `.filter`/`.map`/`.take` compose by wrapping (one small struct per wrap, never an array of elements) and the terminals (`.count`/`.sum`/`.collect`/`.forEach`/`.first`/`.join`, the wide sums) run one fused loop with zero per-element heap traffic; the header teaches when each spelling wins; `reverse` lives in std/sort, one home per function across the array units |
| `csv` | ~740 | RFC 4180-shaped parser and JSON/CSV writers over byte ranges, strict positioned errors |
| `text` | ~1,710 | substring/split/join/trim/replace/search (indexOf, indexOfFrom and lastIndexOf — the right-to-left twin; occurrence counting; the literal-string spellings — the pattern-taking `split`/`replaceAll` live in std/regex, one home per operation), the parsing conveniences (`stripPrefix`/`stripSuffix` answer the affix test and the rest in one Option, `splitWhitespace` tokenizes on whitespace runs with no empty pieces, `lines` cuts at \n folding \r\n, `eqIgnoreCase` compares under the case rule without building two strings), padding and repeat, the ASCII char predicates (isAsciiUpper/isAsciiLower/isAsciiAlnum), ASCII and Latin-1 case mapping, code-point compare and reverse, full RFC 3629 UTF-8 validation, an incremental UTF-8 feed for stream-shaped inputs, UTF-16/Latin-1 conversion (lone surrogates and out-of-range code points are errors at their index, never corruption), and the CJK-aware line-breaking helpers (`breakPoints`/`lineBreaks`) |
| `bigint` | ~490 | exact 30-bit-limb decimal arithmetic (what json and fmt share) |
| `hash` | ~620 | FNV-1a 32/64, CRC-32, CRC-64 (ECMA-182), Adler-32, XXH64, SipHash-2-4 — canonical digests on published vectors |
| `fmt` | ~750 | width/precision/alignment/sign/radix formatting; fixed-point f64 bit-identical to `toFixed` |
| `bits` | ~490 | MSB/LSB bit-level readers and writers over `Bytes`, plus the unsigned decimal spellings (`u32Decimal`/`u64Decimal` print a bit pattern as its 2^32/2^64 complement value) — the unsigned ordering itself is the language's builtins (`ult`/`ule`/`ugt`/`uge` answer bool, `ucmp` the three-way `Cmp` sign convention), one home per operation |
| `bytesio` | ~540 | endian-aware readers and writers for every width |
| `case` | ~990 | Unicode's simple one-to-one case mappings over the Latin-1, Latin Extended-A/B, Greek and Cyrillic blocks (394 upper and 405 lower pairs from UnicodeData), binary-searched over spec-pinned tables; the opt-in half of the byte-range case rule std/text states |
| `bitset` | ~670 | word-packed sets with range and set operations |
| `base64` | ~300 | RFC 4648 encode/decode with strict errors |
| `deque` | ~440 | ring-buffer double-ended queue |
| `design` | ~1,320 | the image-design toolkit: layers with blend modes over std/image's alpha laws, affine transforms, gradients, coverage strokes, and outline text through std/font |
| `random` | ~710 | xoshiro256** seeded by splitmix64, exact 53-bit floats, unbiased bounded integers, and the distributions on top: Marsaglia polar gaussians (pair and single), exponential inverse-CDF draws, Bernoulli trials and Fisher-Yates shuffles — with the `Rng` object beside the pure functions (`random::new(seed)`, the mut-self methods advancing the state in place, `save`/`restore` for the snapshot), stream-identical to the pure path from the same seed |
| `sort` | ~380 | stable bottom-up merge sort, binary search (an index or None) and its bounds, dedup, reverse/fill/retain; concat/slice/copyOf live in std/arrays, one home per function across the array units |
| `pqueue` | ~310 | binary heap over a caller ordering |
| `omap` | ~590 | ordered map: key-sorted arrays over a caller ordering, O(log n) lookups |
| `hex` | ~310 | hex encode/decode |
| `checked` | ~360 | Option-returning checked arithmetic plus the wrapping and saturating forms for i32/i64, laws pinned at every documented boundary |
| `time` | ~670 | `Duration` with checked and saturating arithmetic, civil date/time conversion exact across leap years, strict RFC 3339 formatting and parsing |
| `props` | ~410 | seeded property-based testing: generators with shrinking (integers toward 0, arrays shorter), a `check` runner reporting the shrunk minimal case |
| `bench` | ~160 | a batching benchmark harness on the host clock: a closure run in batches, min/lower-median/total spans and ns-per-op figures, measurement only |
| `clock` | ~170 | the host clock through the `rho_clock` externs: monotonic `Instant` spans, wall epoch ms/seconds, the RFC 3339 stamp of now through std/time |
| `wav` | ~380 | strict PCM WAVE read and canonical write, 8/16/24/32-bit, 1..8 channels, exact both ways |
| `arrays` | ~360 | the array construction-and-combination half of the everyday surface: `concat`/`slice`/`copyOf` (their only home — std/sort re-exports none of them), `repeat`, `range` with its pinned step law (step 0 answers empty, direction mismatches answer empty, end exclusive), `zip` pairing position-wise to the shorter side (no fill value exists for a generic T) and `flatten` removing one level of nesting, and `joinChars` for the char arrays `str.chars()` hands over |
| `color` | ~990 | RGB8 colors: the named constructor and the CSS named set (24 constants), hex parse and format both alpha-keeping and alpha-dropping (decodePng's drop law) with character-indexed refusals that never trap on hostile bytes, the integer HSL pair (round-half-up, tie order r→g→b, total `fromHsl`), fixed-point `mix` at t 0..255, the WCAG contrast ratio ×100 over a 256-entry sRGB linearization table (within half a point of the f64 spec), and the terminal `ansi256`/`ansi16` nearest-match law whose base 16 read FROM the named constants — the alpha arithmetic lives in std/image, one home per law |
| `font` | ~1,330 | TrueType (sfnt) outline fonts: the table walk (`head`/`hhea`/`maxp`/`hmtx`), `cmap` formats 4 and 12, both `loca` forms, quadratic `glyf` outlines (composite glyphs under xy offsets and F2Dot14 transforms), `kern` format 0 pair kerning — every read bounds-checked against its span so truncated or corrupted tables answer a named `FontErr`, never a trap; outlines flatten through std/geom straight to `fillRings` |
| `tex` | ~1,660 | the typesetting kernel: TeX's node model, kerning-aware horizontal assembly, the Knuth-Plass line breaker (the real 1981 dynamic program), and SVG ink that draws real glyph outlines through std/font — hyphenation rides std/hyphen |
| `pdf` | ~700 | PDF 1.4 document writing: pages, vector-path content streams, base-14 quick text, embedded-glyph honest text and the xref'd object table, over std/font, std/geom and std/fmt |
| `hyphen` | ~420 | Liang's English hyphenation patterns — TeX's own en-US pattern set with the exact tex.web matcher, the discretionary breaks std/tex builds on |
| `regex` | ~1,770 | linear-time regular expressions: Thompson NFA construction + Pike VM simulation in pure rho — the honest answer for a language whose whole program is one linear-memory module; `split`/`replaceAll` take a compiled `Regex` (pieces between matches, `$n`-expanded replacements) — the literal-separator spellings live in std/text, one home per operation |
| `audio` | ~820 | f32 clips over the wav/dsp layer: mix/mixInto with the clip law, stereo helpers, gain/normalize, linear and exponential fades with exact endpoints, rms/peak/dBFS metering, linear-interpolation resample, concat, sine/square/saw/triangle generators and a linear ADSR, feedback echo and tanh soft clip, and the wav and dsp bridges |
| `dsp` | ~360 | audio analysis over Array[f64]: iterative radix-2 FFT/iFFT over parallel re/im arrays, Hann window, magnitude spectra, direct convolution, RBJ low/high-pass biquads in the documented coefficient form |
| `video` | ~610 | strict y4m demuxing for analysis (C420/C420mpeg2/Cmono, one frame rate, positioned errors), per-frame Y/U/V plane copies, mean luma, the global frame-difference motion score, and the canonical writer — the header line in ffmpeg's own parameter order (verified byte for byte against ffmpeg-generated files), bare FRAME lines, exact planar bytes over bytesio's accumulator; the reader parses the writer's output back |
| `nn` | ~1,570 | neural-network operators over row-major f32 matrices: i-k-j matmul (plus a bit-identical blocked twin), transpose, the elementwise family, sigmoid/tanh/row-stable softmax, argmax/sum/mean/mse, the dense layer, k x k conv2d (valid and same) and the 2x2 max pool, and the seeded xavier/he init pair over std/random's state-passing streams |
| `test` | ~330 | a suite runner with per-type equality assertions, ULP-based float approximation, and an exit code for CI |

An unused unit contributes nothing: dead-code elimination runs per
function from the program's roots, and the std suite pins it (a
fmt-only program pays zero bytes for bigint's unreached functions).

### The demo tools

`demo/tools/` holds the verified command-line tools: thin roots that
import the std units, wire them to stdin/stdout and carry the fixtures
run by `rho test`. They are the units' oldest tests — the JSON, CSV and
INI engines were promoted from the demo roots into `std/` with their
laws unchanged, and the tools were rebuilt on top. See
[demo/README.md](demo/README.md) for the kind layout, the table of
tools and run commands.

| Tool | What it proves | How it is tested |
| --- | --- | --- |
| [rholex](demo/tools/rholex/README.md) | ~1,400 lines: a tokenizer for rho itself — the compiler's keyword table, numeric literal rules and maximal-munch operators, string interpolation with nested strings and comments, compiler-style recovery to a complete token stream | Every `.rho` file in the repo tokenizes cleanly; lexemes checked against the file's own bytes; a whitespace-normalized reconstruction re-lexes identically; malformed inputs of every diagnostic shape (`tools/rholex.test.mjs`) |
| [csvjson](demo/tools/csvjson/README.md) | CSV→JSON over std/csv + std/json | 120 generated documents against an independent parser, byte-exact round trips, every error shape (`tools/csvjson.test.mjs`) |
| [initool](demo/tools/initool/README.md) | INI↔JSON over std/ini + std/json | 120 generated documents against an independent parser, byte-exact round-trip fixed point, every error shape (`tools/initool.test.mjs`) |
| [json](demo/tools/json/README.md) | the JSON showcase over std/json | Fixture suite plus a 235-case number fuzz bit-exact against Node's JSON (`tools/demo.test.mjs`) |

### Showcase programs

`showcase/` holds the sized programs — real tools written in rho as
`rho.toml` projects, the kind of code base the language is meant for:

| Program | What it is | How it is tested |
| --- | --- | --- |
| [logsum](showcase/logsum/README.md) | a service-log summarizer: JSONL or CSV in (detected at the first line), a human report plus one compact JSON line out; exit 0 healthy / 1 input refused / 2 unhealthy, so a pipeline can gate on it — eight modules over ten std units (json, csv, regex, fmt, time, hash, text, parse, sort, test) | its own `rho test` suites pin the readers' refusals byte-for-byte, the percentile ranks, the verdict boundary and the rendered goldens; `tests/examples/logsum.test.rho` runs in the fast suite on every `pnpm test` |
| [mathpaper](showcase/mathpaper/README.md) | a math paper typesetter exercised by the site's showcase page | its project suites plus the site leg |
| [imgkit](showcase/imgkit/README.md) | image toolkit over std/image and std/geom | its project suites plus the site leg |

## Packages

The npm story splits the project in two, on purpose: **`@play-rho/compiler`
is the toolchain** (browser-safe, zero Node-only APIs in its main entry, no
sources attached — everything a program needs to COMPILE), and
**`@play-rho/std` is the library** (the `.rho` units as npm-packageable
sources at their `std/<unit>.rho` paths — everything a program needs to
IMPORT). A monolithic `@play-rho/core` would conflate the two: it would drag
the std sources into every browser bundle that only wants the compiler, and
couple a std unit's doc-comment edit to a toolchain release. Kept separate,
each consumer type depends on exactly what it uses:

| npm consumer | depends on | how std resolves |
| --- | --- | --- |
| a TypeScript/JS app embedding the compiler (a custom build tool, a host) | `@play-rho/compiler` alone | none — the host hands the compiler its own dependency tables (`options.scopes`); the std units are whatever the host provides |
| the website / playground | `@play-rho/compiler` (esbuild-bundled), `@play-rho/lsp`'s Node-free analysis | std sources are read from the checkout at site build time — no npm std in the browser |
| a rho project compiled by the `rho` CLI or served by the language server | `@play-rho/cli` (or the LSP), plus `@play-rho/std` installed to PIN a std version | the resolution order: an explicit `[dependencies] std = …` override, then the npm-installed `@play-rho/std`, then the toolchain's bundled std |
| a rho library for JS consumers | its own `rho build --lib` artifact set — no runtime dependency on this repo's packages | n/a — the wasm and glue travel inside the package |

`packages/std` is what `npm pack` turns into `@play-rho/std`; its README
carries the pinned pack-and-install recipe.

The packages are not on a registry yet. A checkout consumes them as tarballs:
pack the public packages with pnpm — `pnpm pack` rewrites the inter-package
`workspace:^` ranges to plain `^0.1.0`, where `npm pack` leaves the protocol
in place and a consumer's npm refuses the tarball with `EUNSUPPORTEDPROTOCOL`
— then install **all the tarballs in one npm command**: npm resolves the
inter-package `^0.1.0` ranges against the sibling tarballs named together in
that command, while a lone tarball install sends npm to the registry for its
`@play-rho/*` dependencies, which are not there yet. From the checkout root:

```sh
pnpm --filter @play-rho/compiler --filter @play-rho/cli --filter @play-rho/vite-plugin \
    --filter @play-rho/lsp --filter @play-rho/playground --filter @play-rho/std \
    pack --pack-destination /tmp/rho-packs
mkdir -p /tmp/rho-consumer && cd /tmp/rho-consumer && npm init -y >/dev/null
npm install /tmp/rho-packs/play-rho-compiler-<version>.tgz \
            /tmp/rho-packs/play-rho-cli-<version>.tgz \
            /tmp/rho-packs/play-rho-vite-plugin-<version>.tgz \
            /tmp/rho-packs/play-rho-lsp-<version>.tgz \
            /tmp/rho-packs/play-rho-playground-<version>.tgz \
            /tmp/rho-packs/play-rho-std-<version>.tgz
```

Every workspace package declares the compiler's `VERSION`, so the six
tarballs share one `<version>` (`rho version` prints it). The third-party
dependencies — vite for the plugin, the CodeMirror packages for the
playground — come from the registry as usual; the `@play-rho/*` ranges are
what resolve against the tarballs. Two module-type facts travel with the
tarballs: `@play-rho/compiler` is ESM-only (its `exports` map carries
`import` conditions only, so `require()` answers
`ERR_PACKAGE_PATH_NOT_EXPORTED`), and the `rho build --web` glue is an ES
module, so the package that builds one into its own tree sets
`"type": "module"` or renames the glue `.mjs` — `rho build --lib` already
writes the publish-shaped `"type": "module"` package.json for its consumer.

| Package | Path | What it is | Status |
| --- | --- | --- | --- |
| `@play-rho/compiler` | `packages/compiler` | Lexer, error-recovering parser, type checker, IR, reference-counting pass, WebAssembly emitter | Tested |
| `@play-rho/cli` | `packages/cli` | The `rho` command | Tested, each test starting the real command |
| `@play-rho/std` | `packages/std` | The standard library as npm-packageable `.rho` sources; installing it pins a project's std version | Tested (copy freshness + the `npm pack` payload) |
| `@play-rho/lsp` | `packages/lsp` | The language server, plus the Node-free analysis the playground shares | Tested |
| `@play-rho/playground` | `packages/playground` | Runner, highlighter, editor, share links and the language services (completions, hover, outline) for the playground | Tested |
| `@play-rho/vite-plugin` | `packages/vite-plugin` | Import `.rho` files directly in a vite app: compiled at build time, emitted as a wasm asset, typed by a generated `.d.ts` | Tested |
| `rho` | `packages/vscode` | VS Code extension: syntax highlighting and a language-server client | Headless tests against the real language server plus a real-host smoke test (`pnpm --filter rho smoke`); not on the Marketplace |
| `@play-rho/site` | `packages/site` | The website: landing, playground, guide, spec, style, interop, examples, std reference, api and changelog pages, plus `/bench` | Tested in headless Chrome |

## Benchmarks

```bash
pnpm build
node lab/bench-run.mjs
```

The programs live in `lab/kernels/bench/`. For each one the runner reports the compile time,
the module size, the time to instantiate and run it in Node.js, the value `main()` returned
and the number of heap objects still alive afterwards, which is always 0. With `wasmtime` on
your `PATH` it also times each module there.

The performance lab behind the website's benchmark page is separate: `pnpm bench` runs
`lab/run.mjs` over the kernel suite (mandel, fir, luma, fnv — each written three times,
in rho, in Rust and in JavaScript, with agreeing checksums) and rewrites
`lab/results/baseline.json`, the committed record the site build renders with its
measured-at date and method.

## Repository layout

```
examples/          Showcased rho programs; multi-file ones live in examples/projects/ (examples/projects/geometry/ is a whole project: manifest, modules, path dependency)
demo/              The runnable demos, by kind: demo/tools/ the verified command-line tools written in rho (see "Written in rho"), demo/std/ the std-exercise drivers, demo/interop/ JS+npm interop, demo/electron/ the desktop demo (demo/README.md)
std/               The standard library: importable units the toolchain ships as the builtin `std` dependency
packages/compiler  The compiler
packages/cli       The rho command
packages/std       The standard library as npm-packageable .rho sources (@play-rho/std)
packages/lsp       The language server
packages/playground  Playground building blocks
packages/vite-plugin  vite plugin: compile `.rho` imports at build time
packages/vscode    VS Code extension
packages/site      Website, published to GitHub Pages
lab/               The performance lab: the kernel suite in rho/Rust/JavaScript, the benchmark runner (`lab/bench-run.mjs` over lab/kernels/bench/), `pnpm bench`, results in lab/results/
lab/probes-archive/  The earlier one-off measurement harnesses (wasm size, time, peak memory per program) and the perf-attribution sources the compiler comments cite
tools/             Shared build helpers and the tests for examples/, demo/ and this file
spec/              Language overview
```

## Development

```bash
pnpm build        # compile every package and build the website into packages/site/dist
pnpm test         # unit tests, end-to-end WebAssembly runs, CLI, LSP, website
pnpm typecheck
```

The release gates — the runnable checklist a release must clear before the
publish button, each gate naming its verifying command — live in
`docs/release-gates.md`, and one runner executes them in order:

```bash
node tools/release-gate.mjs   # every gate; --fast skips the slow ones, --list prints them
```

The reliability contracts in `tools/reliability.test.mjs` end with a host-driven
soak — a loop of exported calls with allocation and release churn that must end
at zero live objects and no net memory growth. The CI leg runs 30,000 calls
(seconds); `RHO_SOAK_LONG=1` scales it to 2,000,000 calls and 40 full program
runs, a minutes-scale loop for a local machine:

```bash
RHO_SOAK_LONG=1 node --test tools/reliability.test.mjs
```

A few rules the repository keeps:

- **`examples/*.rho` are the only place showcased programs are written.** The README's first
  program, the playground, the website and the benchmarks all read them. A showcased
  program's comments are only comments: it carries a `// title:` line and prose, never
  machine-read expectations. `tools/examples.test.mjs` compiles and runs every one and
  checks that it is already in formatted form; what a program computes is pinned by the
  real test suites under `tests/examples/*.test.rho`, and an example project pins its own
  behavior with `src/*.test.rho` suites — both run by `rho test`.
- **Every fenced `rho` block in this README is compiled**, and run when it has a `main`.
  A block's stated results live in the surrounding prose, not in machine-read comments.
- **The website only uses relative URLs**, so it works from GitHub Pages' `/rho/` sub-path
  as well as from a local preview. Page scripts load the compiler lazily from
  `assets/compiler.js`.

To look at the website locally:

```bash
pnpm --filter @play-rho/site build
pnpm --filter @play-rho/site preview        # http://127.0.0.1:4173/
node packages/site/test/browser.mjs --out /tmp/rho-site   # screenshots for review
```

## Roadmap

1. **0.1: close the gaps.** Output, strings, generic types, closures, `for` loops,
   trait bounds, multi-file programs and the missing operators and patterns are in,
   each with its tests — the 0.1 pattern work is complete: `match` has or-patterns,
   guards, struct patterns with `..` rest, range patterns and float arms.
2. **Self-hosting is a long-term option, not the 0.2 goal.** The "compile rho with rho" plan
   is retired: a self-hosted compiler is a wasm program with its own start-up, size and
   iteration costs, traded against the property the toolchain is built on — the whole
   toolchain runs anywhere JavaScript runs. It is re-evaluated against the browser-compiler
   property once the WebAssembly story meets the release gates ([the charter](spec/charter.md)).

## History

rho is a from-scratch restart. The two earlier lines of the project, which aimed at
self-hosting and native backends first, are kept on the branches
`backup/first-pass` and `backup/second-pass`.

## License

[MIT](LICENSE)
