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

```sh
npm install @play-rho/std        # pins your project's std version
```

A project that wants THIS copy at THIS version declares it in `rho.toml` —
one dependency entry, the route your imports spell mapped to the package:

```toml
[dependencies]
std = { package = "@play-rho/std", version = "^0.1.0" }
```

`rho` resolves the declared dependency through your project's
`node_modules`, reads this package's own `rho.toml` for its source root,
and compiles `import "std/<unit>";` against `src/` — so installing this
package at a specific version is how a project pins its std. A
manifest-less single file resolves no dependency at all: an undeclared
`std/…` import refuses naming both steps (add the dependency to
`rho.toml`, install it).

Installing is npm's job; the compiler never fetches, and no host injects
anything. Drop the dependency and its imports refuse — there is no
bundled fallback.

## Packaging

The units are plain sources, and `rho.toml` is the authored authority — the
manifest a publication carries beside them:

```sh
pnpm pack        # or: npm pack
```

produces a tarball whose payload is `rho.toml`, the source tree under
`src/`, the README and the license — nothing else. `rho pack` stages the
same publication from `rho.toml` alone: the manifest, a generated
`package.json` (the publication projection — identity, actual npm
dependencies, no `.rho` exports), the sources, the README and the license.
A recipe proven by running from a release checkout:

```sh
pnpm pack --pack-destination /tmp/std-pack      # play-rho-std-<version>.tgz
mkdir -p /tmp/std-consumer/src && cd /tmp/std-consumer
npm init -y >/dev/null
npm install /tmp/std-pack/play-rho-std-<version>.tgz
printf '[package]\nname = "hex-hello"\nversion = "0.1.0"\n\n[dependencies]\nstd = { package = "@play-rho/std", version = "^<version>" }\n' > rho.toml
printf 'import "std/hex";\n\nfn main() -> i32 {\n  println(hex.encodeStr("No", false));\n  0\n}\n' > src/main.rho
rho run                                          # 4e6f — the installed std answered
```

(`rho` on your `PATH` via `npm install -g @play-rho/cli`. The run compiles
the manifest project, and the declared dependency resolves only because the
installed package answers from the consumer's `node_modules` — the run's
success is the proof the installed copy served the import.)

## Versioning

The package's version is the language version: an `@play-rho/std` release
ships with the toolchain release of the same number, so installing a
specific version is how a project pins the std its imports compile
against.

## License

MIT — see [LICENSE](./LICENSE).
