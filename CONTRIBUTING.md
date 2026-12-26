# Contributing to rho

rho is developed as a pnpm workspace. Node.js 24 and pnpm 10 are required.

## Build and test

```bash
pnpm install
pnpm build        # compile every package and build the website into packages/site/dist
pnpm test         # fast suite: unit tests, wasm runs, CLI, LSP, site
pnpm typecheck
pnpm test:all     # fast suite + browser legs + Electron smoke + soak
```

Run one suite while iterating, for example:

```bash
pnpm --filter @play-rho/compiler test:fast
node --test tools/readme.test.mjs
node lab/bench-run.mjs
```

`node tools/release-gate.mjs` runs the release checklist in order;
`--fast` skips the slow gates and `--list` prints them. To preview the
website locally, run `pnpm --filter @play-rho/site build`, then
`pnpm --filter @play-rho/site preview` at `http://127.0.0.1:4173/`.

## Repository layout

- `examples/` — showcased rho programs; multi-file examples live in
  `examples/projects/`.
- `demo/` — host integrations; `demo/README.md` indexes them.
- `packages/` — compiler, CLI, standard library (`@play-rho/std`), LSP,
  playground, bundler plugins, editor extension, website and the
  `@rho-libs/*` libraries.
- `lab/` — benchmark programs, measurement harnesses and committed results.
- `tools/` — shared build helpers and repository tests.
- `spec/` — language charter, overview, reference and internal design notes.
- `docs/` — release gates, generated error and status indexes, host and
  engine matrices.
- `todo.md` — the implementation work list. Items leave the file when their
  acceptance is met; they are never recorded as completed prose.

## Contribution rules

- **Examples have one home.** `examples/*.rho` are the only place showcased
  programs are written. Each starts with a `// title:` line; a multi-file
  example is a project under `examples/projects/<name>/`, never a numbered
  directory. `tools/examples.test.mjs` compiles and runs every example and
  checks formatting and leaks.
- **Examples are pinned by real programs.** Computations and printed lines
  are verified by `tests/examples/*.test.rho`, run through `rho test`.
  Expectation annotations in comments are not allowed.
- **README code runs.** Every fenced `rho` block in `README.md` is compiled
  and, when it has `main`, run by `tools/readme.test.mjs`. Documented
  results live in prose and are pinned by that test.
- **Comments are comments.** No machine-readable expectation convention may
  live in a comment. Tests and code are the source of truth.
- **The formatter never loses a comment.** When it cannot place a comment,
  `formatResult` returns the source untouched with `unplacedComments` set,
  and `rho fmt` leaves the file alone.
- **Keep test counts out of prose.** They go stale; the test runner is the
  source of truth. Generated catalogs and status pages are the reference for
  package/library inventories.

The full writing and review rules are in
[spec/style.md](spec/style.md), with repository agent rules in
[AGENTS.md](AGENTS.md).

## Documentation ownership

User-facing documents explain what a caller can do and link to the relevant
guide or reference. Maintainer ledgers, measurement narratives and release
checklists belong in `lab/notes/`, `docs/release-gates.md` or
`docs/RELEASE-READINESS.md`, never in the README or package installation
instructions. The two release documents carry a **Maintainer
documentation** banner: their evidence cells are dated readings entered by
hand from the cited commands' own output, re-entered at the cut — never
numbers a reader should trust as current.

Changing facts have one authority each, and user prose points at it instead
of spelling the value: the public package inventory is
`tools/public-packages.mjs` (the workflow, the pack gate and the docs read
it), the library set is `tools/package-catalog.mjs`, the probe tally lives
in the generated [status page](https://play-rho.github.io/rho/docs/status/)
(regenerated from the claimcheck registry by `node tools/status-page.mjs`),
and benchmark numbers live in the committed `lab/results/*.json` records —
a lab note citing a record names it in a `source:` line, which
`tools/doc-drift.test.mjs` holds against the committed file. The drift test
also scans the user-facing prose (README, public docs, package READMEs,
site copy) for hand-written totals, bare commit hashes and dated
measurements; `docs/release-gates.md`, `docs/RELEASE-READINESS.md` (by
their maintainer banners) and the generated pages are exempt by marker, and
`AGENTS.md`'s measured counts are allowed with their stated counting basis.

The published install is `npm install -g @play-rho/cli`; library consumers
install packages such as `@play-rho/std` or `@rho-libs/ndarray` with npm. Until
a release tag is published, maintainers build the CLI from a checkout:

```sh
pnpm install && pnpm build
cd packages/cli && npm link && cd ../..
```

For a packaged toolchain, `pnpm pack` rewrites the inter-package
`workspace:^` ranges to plain `^0.1.0`, where `npm pack` leaves the protocol
in place and a consumer's npm refuses the tarball with
`EUNSUPPORTEDPROTOCOL` — then install **all the tarballs in one npm
command**: npm resolves the inter-package `^0.1.0` ranges against the sibling
tarballs named together in that command, while a lone tarball install sends
npm to the registry for its `@play-rho/*` dependencies. Every workspace
package declares the compiler's version, so the ten tarballs share one
`<version>` (`node packages/cli/dist/cli.js version` prints it from a built
checkout); the third-party dependencies — vite and esbuild for the bundler
plugins, the CodeMirror packages for the playground — come from the registry
as usual. From the checkout root:

```sh
pnpm --filter @play-rho/compiler --filter @play-rho/runtime --filter @play-rho/resolver \
    --filter @play-rho/cli --filter @play-rho/vite-plugin \
    --filter @play-rho/register --filter @play-rho/esbuild-plugin \
    --filter @play-rho/lsp --filter @play-rho/playground --filter @play-rho/std \
    pack --pack-destination /tmp/rho-packs
mkdir -p /tmp/rho-consumer && cd /tmp/rho-consumer && npm init -y >/dev/null
npm install /tmp/rho-packs/play-rho-compiler-<version>.tgz \
            /tmp/rho-packs/play-rho-runtime-<version>.tgz \
            /tmp/rho-packs/play-rho-resolver-<version>.tgz \
            /tmp/rho-packs/play-rho-cli-<version>.tgz \
            /tmp/rho-packs/play-rho-vite-plugin-<version>.tgz \
            /tmp/rho-packs/play-rho-register-<version>.tgz \
            /tmp/rho-packs/play-rho-esbuild-plugin-<version>.tgz \
            /tmp/rho-packs/play-rho-lsp-<version>.tgz \
            /tmp/rho-packs/play-rho-playground-<version>.tgz \
            /tmp/rho-packs/play-rho-std-<version>.tgz
```

The library artifact set gets the same kind of local verification: build a
`--lib` project, pack it, and install the tarball into a sibling scratch
consumer — the parent-relative spellings are fine here, because this is
maintainer workflow over a checkout, not user documentation:

```sh
rho init --lib sample && cd sample
npm run pack                        # dist/sample-0.1.0.tgz
mkdir ../consumer && cd ../consumer
npm init -y >/dev/null
npm install ../sample/dist/sample-0.1.0.tgz
node -e 'import("sample").then((m) => console.log(m.default.twice(21)))'   # 42
```

`tools/libpack.test.mjs` (the release gate's `consumer` row) runs this flow
end to end — two packed artifact sets installed together, `tsc --strict`
accepting and refusing across the boundary, Node running values through both.

The std package's own release check packs the sources and proves the
installed copy serves the imports — run it from `packages/std` with the
`rho` the `npm link` above put on your `PATH`:

```sh
pnpm pack --pack-destination /tmp/std-pack      # play-rho-std-<version>.tgz
mkdir -p /tmp/std-consumer/src && cd /tmp/std-consumer
npm init -y >/dev/null
npm install /tmp/std-pack/play-rho-std-<version>.tgz
printf '[package]\nname = "hex-hello"\nversion = "0.1.0"\n\n[dependencies]\nstd = { package = "@play-rho/std", version = "^<version>" }\n' > rho.toml
printf 'import "std/hex";\n\nfn main() -> i32 {\n  println(hex.encodeStr("No", false));\n  0\n}\n' > src/main.rho
rho run                                          # 4e6f — the installed std answered
```

The release workflow (`.github/workflows/release.yml`) is the authority for
the full publish sequence and its verification steps.

## Website and documentation checks

The site's public pages must not claim an npm publication before the release
is actually published. When you update install instructions, update the
pages, the package READMEs and their tests together. See
[spec/style.md](spec/style.md) and the prose audit (`node tools/prose-audit.mjs`)
for register and terminology rules.

## License

By contributing, you agree that your contributions are licensed under the
MIT License in [LICENSE](LICENSE).
