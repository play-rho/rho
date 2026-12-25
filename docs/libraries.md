# Writing a rho library

A rho library is a project whose entry module's `pub fn`s are the wasm
exports of an npm package. The whole author story is four commands:

```sh
rho init --lib sample
cd sample
npm test          # rho test: the std/test suite
npm run pack      # rho build --lib, then npm pack: the tarball in dist/
```

A consumer installs the tarball and calls the library — no hand edits
between the scaffold and the call.

## The scaffold

`rho init --lib <dir>` writes a project shaped for publishing:

| file | what it is |
| --- | --- |
| `rho.toml` | the package name and version, and the library entry |
| `src/<name>.rho` | the public module — its `pub fn`s are the exports |
| `src/<name>.test.rho` | the std/test suite |
| `package.json` | the dev harness: `npm test`, `npm run build`, `npm run pack` |
| `README.md`, `.gitignore` | the commands, and what stays out of git |

The manifest names the library entry explicitly — a library has no
`src/main.rho` and no `main`:

```toml
[package]
name = "sample"
version = "0.1.0"
entry = "src/sample.rho"
```

## The library module

`pub` is the export law: `rho build --lib` roots the wasm's exports on the
entry module's `pub fn`s alone, and everything without `pub` stays private
(unused private code is tree-shaken out of the build). The scaffold's
module is the smallest honest surface — one number export, one string
export:

```rho
// sample — the library scaffold's public module. The `pub fn`s below are
// the whole host surface: `rho build --lib` roots the wasm's exports on
// them, and everything without `pub` stays private (unused private code
// is tree-shaken out of the build). There is no `main`: a library
// exports functions, it does not run — `rho test` runs the *.test.rho
// files beside this module.

/// Double an integer — the boundary carries it out as a JS number.
pub fn twice(x: i32) -> i32 {
  x * 2
}

/// Greet one name; the boundary carries the string out as a JS string.
pub fn greet(name: string) -> string {
  "hello, ${name}!"
}
```

The suite beside it holds the surface to its values, the way every rho
program's tests do. The scaffold declares no dependency, so its checks are
plain code; once a project declares the standard library
(`std = { package = "@play-rho/std", version = "^0.1.0" }` in
`[dependencies]`, installed with `npm install @play-rho/std`), the std/test
suite is the shape. As scaffolded, the checks are plain code:

```rho
// title: sample — the scaffold's test suite

import "sample";

// The suite's verdict is its run's exit code — 0 only when every
// check passed, 1 with the failures printed when one did not.
// Expectations live in code, never in comments. This scaffold declares
// no dependency, so the checks are plain code; the std/test suite is
// the shape once the project declares the standard library.
fn main() -> i32 {
  if sample.twice(21) != 42 {
    println("twice: want 42");
    return 1;
  }
  if sample.greet("world") != "hello, world!" {
    println("greet: want the greeting");
    return 1;
  }
  0
}
```

Every parameter and result crosses the boundary by the value table's law —
`i32` as a JS number, `i64` as a `bigint`, `string` as a JS string, a
`pub struct` used by an export as a plain object — and the generated
`dist/<name>.d.ts` spells the whole surface, so `tsc --strict` is the
consumer-side gate. A `pub const` marks the module's rho-side surface for
importers and `rho doc`; it never becomes a wasm export.

## The two shapes

`rho build --lib` writes the artifact set — `<name>.wasm`, the ES-module
glue `<name>.js`, `<name>.d.ts`, `<name>.abi.json` and the generated
`package.json` — into `--out` (default `dist/`). The set comes in two
shapes:

**Standalone (the default).** One wasm carries its own runtime; the glue
reads the sibling wasm and initializes it; the consumer loads with no
options. Each standalone library embeds its own runtime copy — the right
default for a library shipped on its own.

**Shared (`rho build --lib --shared`).** When several rho libraries ship
into one app, each can import the runtime instead of embedding it: the
module imports the `rho.core` surface, and the glue acquires a core
automatically from the `@play-rho/runtime` package — or takes
`options.core` from a host that owns the runtime. One runtime instance
serves every library built this way; a core's major/minor pair must meet
each module's requirement, and the refusal names both sides.

The shape rides the artifact set: `dist/<name>.abi.json` carries the memory
and boundary law a host reads without parsing the wasm, and the generated
`package.json` is the publish manifest — the `exports` map aiming at the
glue and its declarations, no toolchain marker in it (the wasm's own
`rho_abi` section is the one ABI record). Publish both — they are the
machine-readable contract tooling resolves.

## Versioning

The version is the manifest's: `[package] version` in `rho.toml` is the
npm version the artifact set publishes. Move it by semver — patch for a
fix with the same surface, minor for a new export, major for a
boundary-breaking change — and bump before every publish: npm refuses a
version that is already published.

## Publishing

```sh
npm run pack
npm publish dist/sample-<version>.tgz
```

The generated `dist/package.json` is the package npm publishes: name and
version from the manifest, `type: "module"`, the `exports`/`types` pair
aimed at the glue and its declarations, and `files` listing the artifact
set — no toolchain marker (the shape is what the entry is; the wasm's own
`rho_abi` section is the ABI record). npm ships the tarball; the registry
never sees the sources — a consumer needs nothing but the artifact set.

## Using a library from rho

A rho project consumes a library as a vendored dependency: the library's
directory rides `[dependencies]` (paths stay inside the project — copy it
under `vendor/`), and an import spells the dependency's name and the
module's path under it:

```toml
[dependencies]
sample = "vendor/sample"
```

```rho
import "sample/sample";

fn main() -> i32 {
  println(sample.greet("rho"));
  0
}
```

## Calling it from JavaScript or TypeScript

Install the tarball in a fresh directory and import the package. The
standalone default answers the module object itself: the import
initializes the module once, the object rides the default export, and one
direct named export per exported member sits beside it — each binding the
same validated method the module object carries:

```js
import sample, { twice } from "sample";

console.log(sample.twice(21)); // 42 — the import's own instance
console.log(sample.greet("JS")); // hello, JS!
```

The named `load<Name>` stays beside them: a call with no options returns a
fresh validated instance of the module — one validated method per wasm
export — and its options carry the host-managed overrides (`write`,
`read`, `imports`) a caller may need; the declarations name each one. A
package built `rho build --lib --shared` keeps the callable loader
instead — `options.core` optional, a load without one acquiring the
default core through `@play-rho/runtime` — with `load<Name>FromUrl` as
its default export. TypeScript consumes the generated `<name>.d.ts`
directly:

```ts
import sample, { loadSample, type SampleRhoModule } from "sample";

const n: number = sample.twice(21);
const s: string = sample.greet("TS");
const lib: SampleRhoModule = await loadSample(); // a fresh instance
```

A mis-typed call is refused by `tsc` before any wasm runs, and a program
whose calls end with `lib.liveObjects() === 0` leaves the heap empty —
the acceptance every published library keeps green beside its sources.
