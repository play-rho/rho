# @play-rho/std

The rho standard library as an npm package: the `.rho` sources, at the same
`std/<unit>.rho` paths the repository keeps them at. Every unit is one
extension-less import away in any rho program:

```rho
import "std/json";
```

This package is the library, not the toolchain. Compile with
[`@play-rho/cli`](https://www.npmjs.com/package/@play-rho/cli) (the `rho`
command) or embed [`@play-rho/compiler`](https://www.npmjs.com/package/@play-rho/compiler);
this package is what `import "std/…"` resolves against when you install it.

## Install and use

```sh
npm install @play-rho/std        # pins your project's std version
```

No rho.toml entry is needed. The `rho` command — and every host — resolves
`import "std/<unit>";` by walking up from your project for
`node_modules/@play-rho/std/std`; the npm-installed copy answers before the
std the toolchain bundles, so installing this package at a specific version
is how a project pins its std. The full resolution order for `std/…`:

1. an explicit `[dependencies] std = …` entry in your rho.toml (a vendored
   directory you declared — wins over everything);
2. the npm-installed `@play-rho/std` (this package, this version);
3. the std the installed toolchain bundles (the default).

Installing is npm's job; the compiler never fetches. Drop the dependency to
go back to the bundled std.

## Packaging

The units are plain sources — `files` is the whole story:

```sh
pnpm pack        # or: npm pack
```

produces a tarball whose only payload is `std/*.rho` (41 units) beside the
manifest, README and license. Pinned recipe, proven by running from a
release checkout:

```sh
pnpm pack --pack-destination /tmp/std-pack      # @play-rho/std-<version>.tgz
mkdir -p /tmp/std-consumer && cd /tmp/std-consumer
npm init -y >/dev/null
npm install /tmp/std-pack/@play-rho/std-<version>.tgz
printf 'import "std/hex";\n\nfn main() -> i32 {\n  println(hex::encodeStr("No", false));\n  0\n}\n' > main.rho
rho run main.rho                                 # 4e6f — the installed std answered
```

(`rho` on your `PATH` via `npm install -g @play-rho/cli`. The run proves the
install compiles; WHICH std answered is decided by the resolution order —
the suites pin the installed copy's precedence over the bundled one, so
pinning a different `@play-rho/std` version changes what the compile sees.)

## Versioning

The package version is the language version: every workspace package
declares the compiler's `VERSION`, and `tools/versions.test.mjs` fails the
tree the moment one drifts. A std unit's own `// version:` line moves under
the per-unit law in `spec/versions.md`; this package's version moves with
the toolchain release that carries it.

## License

MIT — see [LICENSE](./LICENSE).
