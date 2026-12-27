# npm interop — the demo in both directions, and the third leg

Three small projects, run for real, prove the npm story end to end:

- **rho → npm** (`b32/` → `b32-pkg/` → `b32-consumer/`): a rho library —
  base32 encoding and decoding, RFC 4648 and Crockford, a genuine gap in
  the toolchain's std (std ships base64 and hex, not base32) — compiled
  with `rho build --lib` into a publishable artifact set, installed into
  a plain Node project through npm, and called like any JavaScript
  package.
- **npm → rho** (`words/` → `words-consumer/`): a rho program whose host
  functions ARE npm packages. The program declares `extern`s; a Node
  consumer wires `pluralize` and `leven` — two real, tiny, single-purpose
  npm packages, neither covered by std — into the wasm imports, and the
  rho code assembles the answers into its report.
- **rho → npm → rho** (`third-party/`): a rho project consuming a rho
  SOURCE npm package. `rho-demo-cipher` is two `.rho` files, a package.json
  and a rho.toml — npm packs them, npm installs them, and the consumer's
  rho.toml routes `import "rho-demo-cipher/caesar";` into the installed
  sources. The compiler resolves; npm installs; nothing fetches.

The first two directions needed no compiler or CLI change when they
were built: everything there is the packaging and extern machinery that
already existed (the `rho build --lib` artifact set, the module-prefixed
`--web` glue, ABI v1's boundary value table). The third leg rides the
npm dependency law the toolchain has now: a `[dependencies]` entry
spelled `{ npm = "..." }`, resolved under the nearest node_modules. Each
consumer run pins its own output with `node:assert`, so what the README
quotes is what the run enforces; `third-party/test.mjs` is the runnable
form of this section.

## Layout

```
demo/interop/npm-interop/
  b32/              the rho library project (rho.toml + three src/ units + build.mjs)
  b32-pkg/          the artifact set `rho build --lib` wrote there (generated)
  b32-consumer/     a plain Node project; "rho-demo-b32": "file:../b32-pkg" (generated node_modules)
  words/            the rho program project (rho.toml + two src/ units + build.mjs)
  words/build/      build/app.wasm + app.js + app.d.ts (generated)
  words-consumer/   a plain Node project; deps: pluralize 8.0.0, leven 4.0.0
  third-party/      the rho → npm → rho leg (see its own section below)
```

The only prerequisite is the `rho` CLI, built from the repository:
`pnpm build` at the root writes `packages/cli/dist/cli.js` — the
demos' `build.mjs` scripts resolve the CLI through the package graph
and fall back to the workspace's own build, the same substitution
`demo/interop/js-caller/build.mjs` documents.

## rho → npm: `rho-demo-b32`

### 1. Build the artifact set

```sh
cd b32
node build.mjs
```

which runs the exact publish command,

```sh
rho build --lib --out ../b32-pkg
```

and then completes the generated package.json skeleton the one step the
build's own message asks for ("fill in name and version before
publishing"): the npm-facing name `rho-demo-b32`, version `1.0.0`, and
`private: true` for this demo. The artifact set:

| file | what it is |
| --- | --- |
| `b32-pkg/b32.wasm` | the module, compiled with the root module's `pub fn`s as the only reachability roots (7 exports here; a `main` in the sources would be dead code, not a program surface) |
| `b32-pkg/b32.js` | the ES-module glue — one validated method per export on the module object — plus a default export that reads the sibling `.wasm` (Node `fs` or `fetch`) and instantiates it |
| `b32-pkg/b32.d.ts` | the glue's TypeScript declarations, every type name prefixed with the module's name (`B32RhoModule`, `B32RhoError`, `B32Rfc4648DecodeErr`, `loadB32`) |
| `b32-pkg/package.json` | `type: module`, `exports` + `types` + `files` pointing at the three files, and a `rho` field (`{ "abi": 3, "module": "./b32.wasm" }`) that names the module for tooling |

The prefix law is what makes the package safe to install beside other
rho libraries: because the manifest names the module `b32`, every
generated TypeScript name starts with `B32` — two libraries' glues
import into one app without colliding. The manifest's `[package] name`
is the module name; the npm name is whatever package.json says, and the
two stay independent on purpose.

The library itself is three units. `src/main.rho` carries the pub API
(`encode`, `decode`, `encodeStr`, `decodeToStr`, `encodeCrockford`,
`encodeCrockfordStr`, `decodeCrockford` — one-line delegations, the way
std/clock fronts its externs); `src/rfc4648.rho` and `src/crockford.rho`
hold the real work. `decode` and its siblings return
`Result[Bytes, DecodeErr]`, so the boundary's strict-decode rejections
cross as thrown errors, proven in step 3.

### 2. Install it like any package

```sh
cd ../b32-consumer
npm install
```

The consumer's package.json says `"rho-demo-b32": "file:../b32-pkg"`,
so npm links the artifact set from disk. Every URL inside the glue is
relative to its own file (`new URL("./b32.wasm", import.meta.url)`),
which is why the same files work from a `file:` link, a packed tarball,
or a real registry install — nothing knows where it was installed from.

### 3. Run the pinned consumer

```sh
node main.mjs
```

Output (checked line by line by the script's own `node:assert` calls —
a wrong value makes the run fail, not just read strangely):

```
== rho-demo-b32: a rho library called from a plain Node project ==
encode("foobar")            = MZXW6YTBOI======
encodeStr("Hello, rho!")    = JBSWY3DPFQQHE2DPEE======
decode("MZXW6YTBOI======")  = 6 bytes "foobar"
decode("MZ1=====")          -> RhoError: invalid character @2
decode("MZ======")          -> non-canonical trailing bits @1
decodeToStr("MZXW6YTB")     = "fooba"
encodeCrockford("foobar")   = CSQPYRK1E8
decodeCrockford("csqpy-rk1e8") = foobar (case + hyphen folded)
liveObjects()               = 0
```

The lines are the boundary's table in motion: the RFC 4648 test vectors
(`foobar` → `MZXW6YTBOI======`, also byte-checked against Python's
stdlib `base32` during development), a `Bytes` parameter copied in from
a `Uint8Array`, an `Ok` `Result[Bytes, _]` copied out as a fresh
`Uint8Array`, the `Err` arm arriving as a THROWN `B32RhoError` whose
`payload` is the `DecodeErr` struct (`{ msg, pos }`) — the composite
named `B32Rfc4648DecodeErr` in the declarations, because the ABI records
the unit-qualified merged name — and the Crockford variant folding case
and hyphens on the way in. `liveObjects() = 0` is the module's leak
counter: every copy in and out was released by the module's own RC.

## npm → rho: `words`, hosted by npm packages

### 1. The rho side

`words/src/words.rho` declares the boundary the way rho spells it:

```rho
extern "pluralize" fn pluralizeRaw(word: string, count: i32) -> string;
extern "pluralize" fn singularRaw(word: string) -> string;
extern "leven" fn distanceRaw(a: string, b: string) -> i32;
```

and wraps the raw externs in the typed functions `main.rho` reads
(`plural`, `singular`, `distance`, and `nearest`, a rho-side fold that
picks the closest candidate from the host's distances). The namespace is
the wasm import MODULE (`pluralize`, `leven`); the declared name is the
import FIELD. Because the externs live in an imported unit rather than
the program root, each field carries the unit prefix — the compiled
module imports `pluralize.words.pluralizeRaw` — the same
disambiguation std/clock's `clock.monotonicMs` rides.

`words/src/main.rho` puts the report in a `pub fn report()` and keeps
`fn main()` as a one-line caller for `rho run`. The split is load
-bearing: the generated glue exposes the root module's PUB fns as
methods and treats `main` as plumbing (`_start`'s entry), so a
main-only program would expose no methods at all.

### 2. Build the program + glue

```sh
cd words
node build.mjs     # rho build -o build/app.wasm --web --dts
```

Three artifacts: `build/app.wasm`, `build/app.js` (the glue), and
`build/app.d.ts` — whose `AppRhoImports` interface spells the exact
keys and value types the consumer must supply:

```ts
export interface AppRhoImports {
  "pluralize": {
    "words.pluralizeRaw"(word: string, count: number): string | null;
    "words.singularRaw"(word: string): string | null;
  };
  "leven": {
    "words.distanceRaw"(a: string, b: string): number;
  };
}
```

The `| null` on the string results is the allocation-failure report the
glue converts; a `report` method sits on `AppRhoModule` beside
`liveObjects()`.

### 3. Run the pinned consumer

```sh
cd ../words-consumer
npm install        # pluralize 8.0.0, leven 4.0.0 — version-pinned on purpose
node main.mjs
```

The consumer passes the npm functions through `loadApp`'s
`options.imports`, keyed exactly as the import section spells them, and
collects the program's stdout through the glue's `write` callback:

```js
imports: {
  pluralize: {
    "words.pluralizeRaw": (word, count) => pluralize(word, count),
    "words.singularRaw": (word) => pluralize.singular(word),
  },
  leven: { "words.distanceRaw": (a, b) => leven(a, b) },
},
```

Output (checked by the script against the four pinned lines, the exit
code, and the leak counter):

```
== words: a rho program calling real npm packages ==
inventory: 1 box, 2 children, 3 sheep, 4 leaves, 5 people, 6 cacti
back to singular: children=child leaves=leaf people=person
spell-check acheive: receive=3, believe=5, achieve=2
nearest: achieve (distance 2)
report() -> 0
liveObjects() -> 0
pinned rho output: 4/4 lines, exact
missing npm fn refused: load: this module imports "leven.words.distanceRaw" — supply it via options.imports
```

Real data crossed both ways: i32 counts and noun strings went OUT;
plural forms, singular forms and edit distances came BACK (strings and
numbers); rho's own logic chose `achieve` from the host's numbers. The
npm packages are pinned because their behavior is the pinned output's
meaning — `pluralize`'s rule table decides that `cactus` pluralizes to
`cacti`. The last line is the boundary's refusal law: an imports object
missing one npm function fails the LOAD with a TypeError naming the
exact pair, before any call can run half-wired.

## rho → npm → rho: `third-party`, a rho source package through npm

The first two legs moved CODE across the boundary — a compiled artifact
set one way, host functions the other. The third leg moves SOURCES: a
npm package whose payload is `.rho` files, consumed by a rho project the
way any language consumes an npm library.

### 1. The package: sources and a manifest

`pkg/` is the whole story — a rho.toml, a package.json and two modules:

```rho
// pkg/caesar.rho
pub fn encode(s: string, shift: i32) -> string { /* letters shift, rest passes */ }
pub fn decode(s: string, shift: i32) -> string { encode(s, 26 - ...) }
```

The convention is deliberately boring, the way JS imports resolve: **a
rho npm package ships `.rho` files under its package root**, and
`import "name/module";` resolves `node_modules/name/module.rho` —
subdirectories give qualified sub-imports, and nothing else is declared.
No build, no glue. The package root carries its rho.toml — the identity
and the source root the dependency route resolves through, the same
manifest every rho package answers to — and `npm pack` emits exactly the
`files` list (`*.rho` plus the manifest), so that tarball IS the package
(`tarballs/rho-demo-cipher-1.0.0.tgz`, committed beside the consumer).
Compiled wasm packages — the `rho build --lib` artifact sets of the
b32 leg — are the other kind; a `rho` field naming a module is their
marker, sources need none.

### 2. The consumer: declare, install, run

`consumer/rho.toml` declares the dependency the npm way:

```toml
[dependencies]
rho-demo-cipher = { npm = "^1.0.0" }
```

and its package.json installs the tarball the npm way
(`"rho-demo-cipher": "file:../tarballs/rho-demo-cipher-1.0.0.tgz"` — a
registry name works identically once published). Then:

```sh
cd third-party
node test.mjs      # or, by hand: (cd consumer && npm install && rho run)
```

Output (pinned by `test.mjs`, which runs `npm install` into a fresh
node_modules and `rho run` through the real CLI):

```
== rho-demo-cipher: a rho project importing an npm rho source package ==
caesar.encode("attack at dawn", 3) = dwwdfn dw gdzq
caesar.decode(that, 3) = attack at dawn
caesar round trip = rho to the rescue
roman.toRoman(2026) = MMXXVI
roman.fromRoman("XLII") = 42
fromRoman(toRoman(41)) = 41
```

The law in motion: the compiler resolves `rho-demo-cipher/caesar` by the
same first-segment rule as a vendored path — the npm spelling only
changes WHERE the root comes from (the nearest node_modules walking up,
npm deciding where that sits). A missing install is a compile-time
manifest error naming the cure — `rho run` without node_modules says
`dependency 'rho-demo-cipher' ({ npm = "^1.0.0" }) is not installed —
run 'rho add rho-demo-cipher' to install it, or 'npm install
rho-demo-cipher' by hand (rho never fetches; installing is the package
manager's job)` — and the test pins that refusal too. Transitive
dependencies work the same law down: an installed package may carry its
own rho.toml, and its own table (path or npm entries) routes its files'
imports.

Two boundaries worth stating, both the existing dependency law and not
accidents: a dependency's files route against the DEPENDENCY's own
table, so a package that wants std units declares its own std path (the
toolchain's builtin std routes the project's files only); and an npm
package's project-relative archive path is `node_modules/...`, so
`rho package` ships used npm sources inside the archive the same way it
ships vendored ones — the unpacked archive is a project that rebuilds,
node_modules and all.

## The glue contract, as this demo exercises it

- **Values**: i32/byte/f32/f64 as numbers, i64 as `bigint` — a parameter
  also accepts a safe integer `number` (converted with `BigInt(v)`; results
  stay `bigint`), `bool` as
  `boolean`, strings as JS strings over UTF-8, `Bytes`/`Array[byte]` as
  `Uint8Array` (copied both ways by default), structs as plain objects,
  `Option[T]` as `T | null`, and `Result[T, E]` as the Ok value — or a
  thrown `RhoError` carrying the converted `E` as `payload`.
- **Validation before crossing**: every parameter is checked in JS
  first; a wrong call raises `TypeError` naming the function and
  parameter, and can never trap the module.
- **Extern direction**: the host's plain JS function is wrapped by the
  glue — string parameters arrive decoded (borrowed for the call only),
  string/`Bytes` results may be plain JS values the glue allocates into
  the module's heap, and returning `null` reports allocation failure.
  The `.d.ts`'s imports interface is the contract's source of truth. A
  host that instantiates without generated glue rides the compiler's
  `typedImports` (`instantiateRho`/`run`) — the same natural values,
  with `Bytes`/`Array[byte]` parameters arriving as fresh copies the
  host may retain past the call, where this glue borrows a view for the
  call only; a borrow-view host that minds the copy's cost implements
  the raw pointer law directly instead (the raw `imports`/`--extern`
  forms stay the escape hatch).
- **Names**: every generated TypeScript name carries the module's name
  as a prefix, so independently versioned rho libraries cannot collide
  in one app.
- **Leaks**: the module's RC frees every object the boundary creates;
  `liveObjects()` reads the counter and pins 0 in both consumers.

## Publishing for real (vs the demo's `file:` links)

The demo consumes `b32-pkg` through a `file:` link and marks it
`private: true`. The registry path is the same artifact set with three
fields changed:

1. Fill the real identity in `b32-pkg/package.json` — name (a scoped
   name like `@your-scope/rho-b32` works as is), version, description —
   and drop `private`.
2. `cd b32-pkg && npm pack` — the tarball contains exactly the `files`
   list: the `.wasm`, the glue and its declarations. The `rho.module`
   field travels inside, so tooling (the vite plugin, for one) can find
   the module without conventions.
3. `npm publish` the tarball; consumers `npm install` it and write the
   same `import loadB32 from "your-name"` the demo's consumer does. The
   loader's relative-URL read means the installed files resolve the
   sibling `.wasm` wherever npm puts them.

Versioning follows the ABI field: `rho.abi` in package.json (3 in this
generated set) is the boundary version the artifact set was compiled
against, so a consumer can refuse a module its glue cannot read. The
`b32/build.mjs` re-run regenerates the whole set — sources stay the
only hand-written truth — and `rho fmt --check b32/src words/src`
confirms the sources stay in formatted form.

## What was NOT needed (and what was)

The first two directions needed no compiler or CLI change when they
were built: the artifact set, the glue, the extern wrapping and the composite
error payloads are exactly the machinery that already stood. The third
leg is the one that moved the toolchain: the `{ npm = "..." }`
dependency spelling, the node_modules legs (the general package walk and
the installed-`@play-rho/std` leg of the std order), and the inline
tables the vendored TOML subset gained to carry the spelling — each
proven by the suites that pin it (`packages/compiler/test` over a real
npm pack + install, `packages/cli/test` through the real command,
`tools/deps-drift.test.mjs` between the two manifest readers).

Gaps worth noting (demonstration gaps, not bugs): the CLI's glue does
not expose a program's `main` as a method (by design — the demo follows
the `demo/interop/js-caller` shape instead, a `pub fn` as the callable
surface), and the raw wasm pointer law is the escape hatch, not the
price of admission: rich-typed externs are hosted in natural JavaScript
either through the glue's `options.imports` (this demo's way) or the
compiler's `typedImports` on `instantiateRho`/`run`, and only a
`rho run --extern` shim — or a host that binds the raw `imports` form —
implements the borrow/alloc encoding itself — all documented behaviors,
quoted here so the next reader does not mistake them for surprises.
