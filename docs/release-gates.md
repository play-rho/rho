# Production-ready release gates

This document is the repository's concrete, runnable answer to "what must
pass before we call a release production-ready?". It replaces the proposed
sketch with the real list: every gate names the exact command that verifies
it, and one runner executes them all in order:

```bash
node tools/release-gate.mjs          # every gate, in sequence
node tools/release-gate.mjs --fast   # everything but the slow gates
node tools/release-gate.mjs --list   # the table below, then exit
```

The list is a *tested* doc, not prose: `tools/release-gates.test.mjs` keeps
this file and the runner's gate table in lockstep — a gate added to one and
not the other fails the suite — and pins that every command named here
actually exists in the repository.

## How a gate is judged

Every entry is one of three classes, and the class decides what a red means:

- **Gate** — release mechanics. A red gate means the tree is not shippable:
  the runner exits nonzero and the next human step is a fix, not a judgment
  call.
- **Record** — a readiness *measure* read from committed data. A red record
  is reported loudly but does not fail the run, because the remedy is the
  owner's roadmap call (performance work, adoption, review), not a release
  mechanics fix. The exit criterion — "the gates above are either met or
  listed as not met, with their current numbers" — is satisfied by these
  records and the runner's report.
- **Owner steps** — things only the owner can do (publishing, marketplace,
  external relationships). The runner never executes them; they are listed
  at the bottom so the whole release path lives in one document.

## The gate list

| id | class | command | what it proves |
| --- | --- | --- | --- |
| `build` | gate | `pnpm build` | Every package compiles, and the website builds from live repository data. |
| `typecheck` | gate | `pnpm typecheck` | Every package's `tsconfig` accepts its own sources (`tsc --noEmit`), the website's included. |
| `probes` | gate | `node tools/claimcheck.mjs` | One probe per language claim, compiled and run through the real pipeline with the leak check; the tally must read `RED=0` with `GREEN` > 0 (the runner reads the tally, since the probe script itself always exits 0). |
| `metadata` | gate | `node --test tools/versions.test.mjs` | The release-metadata law: every package declares the compiler's `VERSION`, MIT `LICENSE` copies match the root, `files` whitelists are exact, internal ranges use the `workspace:^` protocol, non-publishable packages stay private. |
| `security-policy` | gate | `node --test tools/security-policy.test.mjs` | `SECURITY.md` exists beside the changelog and states the private reporting channel (the repository's own GitHub flow, public reporting refused), the supported-versions law (pre-0.1.0: `master` only), the response windows and the coordinated-disclosure law — and this checklist's row names the file. |
| `bench-programs` | gate | `node lab/bench-run.mjs` | Every program in `lab/kernels/bench/` compiles, runs, computes its pinned result, and leaves zero live objects. |
| `suite` | gate | `pnpm test:all` | The whole test corpus: every repo-level `tools/*.test.mjs` except the Chrome contract leg, every package's fast suite (each `test:fast` is the package's own suite minus the leg a slower script owns — the compiler's soak pins, the site's Chrome page test, the vite plugin's Chrome E2E), std drivers (happy and malformed paths), every `examples/*.rho`, every README `rho` block, the demo tools, the reliability contracts (soaks, reproducible builds, trap records, the ABI-mismatch refusal) and the pack, consumer and metadata gates alongside. `pnpm test:all` composes the fast default suite (`pnpm test`) with the browser legs (`pnpm test:browser`, which skip cleanly without a Chrome), the Electron desktop-demo smoke (`pnpm test:electron`, which skips cleanly without an Electron binary) and the compile-scaling soak pins (`pnpm test:soak`). |
| `pack` | gate | `node --test tools/publish.test.mjs` | Each of the nine public packages (`@play-rho/compiler`, `cli`, `std`, `lsp`, `playground`, `vite-plugin`, `register`, `esbuild-plugin`, `webpack-plugin`) packs with `pnpm pack` into a tarball holding only shipping files, with published semver (no `workspace:` survives), resolvable `exports`/`bin` entries, README and LICENSE aboard — and a tarball install into a bare prefix serves the shipped `std`. |
| `consumer` | gate | `node --test tools/libpack.test.mjs` | The packaged-library proof: two `rho build --lib` artifact sets, packed and installed together, accepted by `tsc --strict`, refused on a mis-typed call, run by Node with values crossing both boundaries — plus the bare-prefix instantiation law. |
| `site` | gate | `pnpm --filter @play-rho/site build` | The website builds from live data only: bench tables from `lab/results/baseline.json` (a stale or malformed record fails the build), the spec/style/changelog renderers, the compiled cards. Nothing ships that was not generated or tested here. |
| `fuzz` | gate | `node tools/fuzz.mjs --quiet` | The seeded compiler fuzz (grammar generation, mutation, stress, multi-file projects) and the formatter invariants: `fmt∘fmt` idempotence and the never-lose-a-comment law. |
| `freeze` | gate | `node tools/freeze-check.mjs` | The freeze criterion of `spec/versions.md`, computed: the changelog's `[Unreleased]` section free of breaking entries (the `### Breaking` subsections) for 14 consecutive days — read from the changelog's own git history, so a shallow checkout cannot pass it — and the syntax index green (`node --test tools/syntax-index.test.mjs`). The criterion's third leg, `node tools/release-gate.mjs` green, is the run this gate rides in. A red freeze blocks the release call, not the day's development: the remedy is time or the removal of the entry, not a mechanics fix. |
| `perf-record` | record | `node tools/release-gate.mjs --only perf-record` | The committed lab record (`lab/results/baseline.json`) judged against the perf law: every kernel within 1.5x of Rust on V8. The runner prints each kernel's current ratio; a red kernel is perf work owed (a roadmap item, tracked in `spec/roadmap.md`), not a release-mechanics failure. |

CI (`.github/workflows/ci.yml`) carries the fast legs on every push to
`master` and every pull request —
build, typecheck, the fast suite (`pnpm test`), the claim probes and
`lab/bench-run.mjs`. The slow
gates (`suite` with long soaks, `pack`, `consumer`, `site`, `fuzz`) are the
pre-release local pass the runner exists for, with the `freeze` gate beside
them (it reads the changelog's local git history, so CI's shallow checkout
does not carry it); `RHO_SOAK_LONG=1 node --test
tools/reliability.test.mjs` is the minutes-scale soak behind `suite` for a
machine that wants it.

## The readiness record

The readiness measures that are records, not gates, with their state at the
time this list was written. Numbers are never frozen here — the runner's
`perf-record` report, `lab/results/baseline.json` and the website's `/bench`
page are the sources of truth.

- **Kernel performance (≤ 1.5x of Rust on V8).** Met by all four
  kernels on the committed record — fir runs at 0.60x of Rust (12.8 ms)
  and fnv at 0.63x on the 2026-12-19 re-take, taken with the house
  min-of-9 churn-guarded method under visible parallel load (the
  record's `load_note` and `churn_guard` say so; `lab/README.md`'s
  baseline section carries the same statement). The quiet-window
  preconditions in `lab/notes/wall-measurement-recipe.md` are the bar for
  the published numbers, and a red line in the runner's perf report
  remains this record's failure signal.
- **The engine matrix.** Published on the website's `/bench` page: the
  engines the committed record actually exercised (Node/V8 and wasmtime,
  versions as recorded), and the WebAssembly feature surface rho's output
  requires, with the SIMD floor the compiler itself documents and builds
  around (`simd: false` for engines below it). The Firefox, Safari and JSC
  legs are not measured yet (open roadmap work, tracked in
  `spec/roadmap.md`); the matrix honestly reports them unmeasured rather
  than borrowing numbers. A "stated bound on the other engines" is still
  an owner decision (the last section below).
- **Interop adoption outside the repository (≥ 3 projects).** Not met: the
  count is zero. Nothing can be done about it inside the repo except
  publish, which is an owner step.
- **Security review of the boundary.** Done (2026-12) as
  `docs/security-review.md`, scoped to the host/CLI/glue boundary: module
  bytes through `instantiateRho`, the WASI shims' iovec handling, the
  generated glue's module pair, and the CLI's run path. Every probed hole
  is fixed with a pin (the ABI version walk's bounds law, the shims'
  iovec law, the glue's `RhoAbiMismatch` pair guard, the trap-record
  read's bounds corner) or listed as an accepted risk with its reason;
  the mechanical contracts the row already named green — the boundary
  fuzz in `tools/boundary-fuzz.test.mjs`, the argument-validation laws in
  `packages/cli/test/web.test.mjs`, the soak and leak oracles — stay
  green with the fixes in. The review's risk 6 (the browser legs were
  reviewed by reading, not probed under Chrome) is closed: the recorded
  adversarial corpus of the boundary fuzz now runs through the production
  glue in headless Chrome (`tools/security-corpus-chrome.mjs`, riding
  `pnpm test:browser`, which skips cleanly without a browser) and asserts
  the same refusals Node answers, call for call.
- **The versioning policy.** Published as `spec/versions.md`: the package
  semver policy, the ABI format-version law, the deprecation rules, and the
  release policy — the dist-tags (`alpha` for prereleases, `latest`
  reserved for 0.1.0), the freeze criterion (the `freeze` gate above
  computes it) and the 0.1.0 stability statement. It is enforced
  mechanically where it can be (`tools/versions.test.mjs`, the pack gate,
  the ABI-mismatch tests, `tools/freeze-check.mjs`); the API-stability
  tooling (a diff of a package's public API between releases, classified
  against semver) remains open work.

## The owner's steps

The runner stops at the border. What follows is the owner's alone, and the
mechanized form already lives in `.github/workflows/release.yml` (whose
header is the per-release checklist):

1. The gate run above, green (`node tools/release-gate.mjs`). For the
   release call itself, the freeze criterion (`spec/versions.md`) holds —
   the `freeze` gate is its computed leg, the run's green is the rest.
2. The changelog move and the version bump across the ten packages and
   the compiler's `VERSION` (the release workflow verifies them against the
   tag and stops on any mismatch).
3. Tag and push; the Release workflow publishes the eight npm packages with
   `pnpm publish` (which substitutes the `workspace:^` ranges — plain
   `npm pack` does not, so release tarballs are always pnpm-built; that is
   the law `tools/publish.test.mjs` pins), packages the VS Code extension
   as a `.vsix`, and attaches the artifacts to the GitHub Release.
4. The VS Code Marketplace publish of the `.vsix`.
5. The decisions only the owner can make: the supported-engine
   minimums once the matrix legs are measured, the support window for old
   versions (`spec/versions.md` proposes), and the word to actually
   publish.

## Maintenance rules

- A gate added or removed changes **both** this document and `GATES` in
  `tools/release-gate.mjs` in the same commit; the parity test fails
  otherwise.
- A gate's command must exist as written: relative paths are
  repository-root relative, and the parity test checks the files named.
- Keep test counts and ratio numbers out of this file; point at the record
  that owns them. Numbers go stale, records do not.
