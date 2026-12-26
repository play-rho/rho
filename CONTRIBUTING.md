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
a release tag is published, maintainers can build the CLI from a checkout:

```sh
pnpm install && pnpm build
cd packages/cli && npm link && cd ../..
```

For a local packaged toolchain, `pnpm pack` rewrites the inter-package
`workspace:^` ranges to the published semver range; package several
tarballs into one npm install so sibling dependencies resolve. The release
workflow (`.github/workflows/release.yml`) is the authority for the full
publish sequence and its verification steps.

## Website and documentation checks

The site's public pages must not claim an npm publication before the release
is actually published. When you update install instructions, update the
pages, the package READMEs and their tests together. See
[spec/style.md](spec/style.md) and the prose audit (`node tools/prose-audit.mjs`)
for register and terminology rules.

## License

By contributing, you agree that your contributions are licensed under the
MIT License in [LICENSE](LICENSE).
