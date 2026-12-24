# @play-rho/std

The rho standard library as an npm package: the `.rho` sources, shipped
under the package's source root (`src/`, the root the authored `rho.toml`
declares) — the same unit set the repository's `std/` tree holds. Every
unit is one extension-less import away in any rho program:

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
`@rho-libs` scope, installed only when a program needs them. This package
is the default, implicit set every rho program resolves without a manifest
entry.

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
package at a specific version is how a project pins its std. A program
without a manifest resolves `import "std/<unit>";` against the copy the
installed toolchain bundles (the default set).

Installing is npm's job; the compiler never fetches. Drop the dependency
to go back to the bundled std.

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
Pinned recipe, proven by running from a release checkout:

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

The package version is the language version: every workspace package
declares the compiler's `VERSION`, and `tools/versions.test.mjs` fails the
tree the moment one drifts. The package's version is the only version the
units carry — a module's version is its package's `[package]` version
(`spec/versions.md`); this package's version moves with the toolchain
release that carries it.

## License

MIT — see [LICENSE](./LICENSE).
