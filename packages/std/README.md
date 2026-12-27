# @play-rho/std

The rho standard library as an ordinary npm package: the `.rho` sources
ship under the package's source root (`src/`, the root the package's own
`rho.toml` declares). Every unit is one extension-less import away in any
rho program that declares this package:

```rho
import "std/json";
```

This package is the library, not the toolchain. Compile with
[`@play-rho/cli`](https://www.npmjs.com/package/@play-rho/cli) (the `rho`
command) or embed [`@play-rho/compiler`](https://www.npmjs.com/package/@play-rho/compiler);
this package is what `import "std/…"` resolves against when your project
declares it.

The units beyond this set — the ordered containers, the byte-level kit,
graphics, audio and the rest — live in their own packages under the
`@rho-libs` scope, installed only when a program needs them. Nothing is
implicit: a program resolves this package's units only after its
`rho.toml` declares the dependency and npm installs it — this package
gets no special treatment from the compiler, and a replacement std is one
manifest entry away.

## Install and use

In a rho project, add the std by package name: `rho add` records the route
the imports spell in the manifest's `[dependencies]` and installs the
package through the project's package manager — installing this package
at a specific version is how a project pins its std.

```sh
rho add @play-rho/std
```

The entry the command writes (the manual fallback is the same entry beside
`npm install @play-rho/std`):

```toml
[dependencies]
std = { package = "@play-rho/std", version = "^0.1.0" }
```

`rho` resolves the declared dependency through your project's
`node_modules`, reads this package's own `rho.toml` for its source root,
and compiles `import "std/<unit>";` against `src/`. A manifest-less
single file resolves no dependency at all: an undeclared `std/…` import
refuses naming both steps (declare the dependency, install it).

Installing is npm's job; the compiler never fetches, and no host injects
anything. Drop the dependency and its imports refuse — there is no
bundled fallback.

## Packaging

The units are plain sources, and `rho.toml` is the authored authority — the
manifest a publication carries beside them. A release tarball's payload is
`rho.toml`, the source tree under `src/`, the README and the license —
nothing else. For any rho library, `rho pack` stages the same publication
from `rho.toml` alone: the manifest, a generated `package.json` (the
publication projection — identity, actual npm dependencies, no `.rho`
exports), the sources, the README and the license.

## Versioning

The package's version is the language version: an `@play-rho/std` release
ships with the toolchain release of the same number, so installing a
specific version is how a project pins the std its imports compile
against.

## License

MIT — see [LICENSE](./LICENSE).
