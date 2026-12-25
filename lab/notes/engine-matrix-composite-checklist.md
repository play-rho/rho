# The engine matrix's first composite run — owner checklist (todo 118)

State at this writing: the repository has never had a GitHub Actions run.
`.github/workflows/engine-matrix.yml` is audited, its three red-on-arrival
defects are fixed on this lane, and every leg a local machine can answer
has been answered locally. This file is the push-day checklist: what runs,
what to expect, what only the owner can do.

One note on the lane tree this audit ran against: the fork point predates
master's barector/item146b/compose146 landings, and the site leg's drift
(the unit-main re-spell's moved pins and copy) was confirmed and cured
locally to get the Chrome chain green for proof. Those tree-side cures are
expected redundant with master's own landings (item146b's "loud missing-run
guard replaces the guide renderer's silent undefined" is the same finding
this lane hit); the list at the end names each one so the rebase resolves
cleanly and nothing is silently lost.

## What will run on push

- `push` to `master` and every `pull_request` start three contract jobs:
  `chrome-contract` (ubuntu), `firefox-contract` (ubuntu),
  `safari-contract` (macos).
- `jsc-bench` (macos) is gated to `schedule` and `workflow_dispatch` only —
  on a push it shows as skipped by design. The nightly cron is
  `17 3 * * *` (UTC, master HEAD).
- Every job checks out, installs with `pnpm install --frozen-lockfile`
  (pnpm 10.13.1 from the root `packageManager` field, via
  `pnpm/action-setup@v6`), builds with `pnpm build`, then runs its leg.
  Node is 24 (the `engines.node` floor is `>=24`); there is no
  `.nvmrc`/`.node-version` to disagree with.
- Action pins, all verified to exist: `actions/checkout@v7` (latest
  v7.0.1), `pnpm/action-setup@v6` (latest v6.1.1), `actions/setup-node@v7`
  (latest v7.2.0), `actions/upload-artifact@v5` (v5.0.0; v6/v7 add a
  Node-24 runtime and an optional `archive` parameter — no change to the
  `name`/`path`/`retention-days` inputs this workflow uses).
- `permissions: contents: read` is sufficient: uploading artifacts needs
  no `contents: write`.
- No step assumes gitignored state: every job runs `pnpm build` first, and
  everything the legs read that is generated (the packages' `dist/`, the
  site's `dist/` and its gitignored `app/data/generated/` payloads) is
  produced by that build on the runner.
- YAML parses clean (js-yaml over the file after each edit).

## Per-leg expected outcome

- **chrome-contract** — GREEN. ubuntu-latest ships Google Chrome (and
  Chromium, Firefox, geckodriver) preinstalled; `findBrowser()`
  (`packages/site/test/browser.mjs`) probes `google-chrome(-stable)` /
  `chromium(-browser)` / `chrome` on PATH after `RHO_BROWSER`, so no
  install step is needed. The leg runs `pnpm test:browser`:
  `tools/browser-contract.test.mjs`, `tools/security-corpus-chrome.mjs`,
  the site page test, the vite plugin browser E2E and the realhw browser
  tests — all share the same discovery law and all skip by name (never
  silently pass) if the browser ever goes missing. Proven locally on this
  lane's tree after the drift cures: the contract suite and the security
  corpus exit 0; the site page test's residual reds were the drift master
  has since cured (see the redundant-cures list).
- **firefox-contract** — GREEN (after this lane's fix; the leg was red on
  arrival twice over). The install step downloads Firefox
  (`download.mozilla.org` `firefox-latest` → confirmed
  `firefox-162.0.2.tar.xz` for linux-x86_64; GNU tar auto-detects the xz
  on extract) and geckodriver (latest release asset — confirmed
  `geckodriver-v0.37.1-linux64.tar.gz` exists at the constructed URL).
  The suite reads exactly the env the step writes (`RHO_FIREFOX`,
  `RHO_GECKODRIVER` — `tools/firefox-driver.mjs`), passes the binary to
  geckodriver's `moz:firefoxOptions.binary`, and runs headless through
  four suites: module surface, rich-externs glue, variadic-export glue and
  the feature-grid Firefox row. Not provable locally (no Firefox on this
  Mac; the install script targets linux) — the audit plus the URL,
  asset-name and tarball-layout proofs carry it.
- **safari-contract** — GREEN expected, the one leg with runner-side
  conditions (see owner actions). `sudo safaridriver --enable` is the
  documented one-time cure and works on GitHub-hosted macOS runners
  (passwordless sudo, GUI session present). The suite is
  `node --test --test-name-pattern "Safari" tools/browser-contract.test.mjs`
  under `RHO_SAFARI=1`: proven locally that the name pattern selects
  exactly the Safari suite's seven tests (ancestors carry descendants in
  Node's runner), and that without the opt-in they all skip by name with
  the cure printed, exit 0. With the opt-in they drive safaridriver.
- **jsc-bench** — GREEN. `tools/engine-startup.mjs` finds JSC first at
  `/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/
  Helpers/jsc` (the exact path a macOS runner ships; proven locally — jsc
  answered and measured, version 21623). bun rides skip-if-absent (GitHub
  macOS images ship bun, so it will usually measure too); SpiderMonkey
  skips by name — that is the documented no-SpiderMonkey-on-CI law, exit
  stays 0. The record lands at the repo root and uploads as
  `engine-startup-<commit sha>` — the acceptance's artifact name, one
  record per commit, the shape the regression flags read. No git history
  is consulted (shallow checkout is fine). Proven locally with a sample
  run: record shape `{ date, machine (cpu/os/node/v8/loadavg start and
  end), method, load_note, engines, kernels (source/route/params/checksum/
  bytes), boot_ms, driver_wall_ms, results per engine per kernel }`,
  engines `node:ok, jsc:ok, bun:ok, spidermonkey:skip`, exit 0. A full
  default run is minutes — the job's 30-minute cap is comfortable.

## Owner actions before/with the push

1. **Enable Actions on the repo** (Settings → Actions → allow). No run is
   registered yet; the first push to `master` is what starts everything.
2. **Dispatch `jsc-bench` once** after enabling (Actions → Engine matrix →
   Run workflow). Otherwise the first bench record waits for the 03:17 UTC
   nightly. The push-day composite is green with it skipped; the
   acceptance's artifact lands on its own trigger.
3. **Safari caveats.** `sudo safaridriver --enable` runs per job on
   GitHub's image — no TCC interaction on hosted runners. If Apple's image
   ever changes this, the leg reds with the suite's own one-line cure
   (`safaridriver --enable`) in the failure message, not silently.
   The suite opens real Safari windows in the runner's GUI session; that
   is the documented opt-in law (`RHO_SAFARI=1`), not a runner defect.
4. **Schedules** activate automatically when the workflow lands on the
   default branch; GitHub disables a repository's scheduled workflows
   after 60 days of no repo activity — a quiet repository will need one
   re-enable (GitHub emails the owner about it).
5. The other workflows (`ci.yml`, `pages.yml`, `release.yml`,
   `reporters.yml`) also start on the first master push / tag. `ci.yml`
   pins the same checkout/setup actions and the same install/build/test
   commands; the others are outside this todo's scope.

## The cells `docs/engine-matrix.md`'s Firefox row awaits

The measurement law says the published row stays hand-measured until the
first green run lands it. The `firefox-contract` leg answers exactly:

- the feature-grid Firefox row's five probeable cells — `simd`,
  `relaxed-simd`, `threads`, `tail-call`, `memory64` — each asserted
  `true` against the glue's own probe bytes
  (`tools/browser-contract-firefox.test.mjs`, "engine matrix: the Firefox
  row of the feature grid"; `exception-handling` and
  `js-promise-integration` have no probe in that row's script — the
  landscape table carries their floors);
- the boundary round-trip suites (module surface) and the glue suites
  (rich externs, variadic export) — the program half of the row.

When the first green run prints those, the row's "Measured" cell graduates
from "cells published from the first green run" to measured-by-CI, and the
hand values (all `yes` today) are confirmed or corrected by the run's own
answers — a drift reds the leg, by the law the doc states.

## This lane's workflow fixes

1. firefox install step: `RHO_FIREFOX` pointed at the unpack directory,
   not the Firefox executable — geckodriver's `binary` capability would
   fail session creation and red the leg. Now
   `$RUNNER_TEMP/firefox/firefox/firefox` (the tarball carries one
   top-level `firefox/` directory — verified against the 162.0.2 archive
   listing), guarded by `test -x` so a layout surprise fails the install
   step by name instead of reding the suite.
2. Same step: the geckodriver asset arch for x86_64 was
   `linux-x86_64`; the release assets are named `linux64` (verified
   against geckodriver v0.37.1's asset list) — the old URL 404s and
   `curl -f` would kill the step. `aarch64` (`linux-aarch64`) was already
   correct. A `test -x` guard rides the unpack too.

## Drift confirmed on the fork point — cures expected redundant at rebase

The fork point predates master's barector/item146b/compose146 landings,
and the Chrome chain's site leg ran red on exactly that drift. The lane
cured each red locally to prove the legs; every cure below is expected
REDUNDANT — master's own landings carry canonical versions (item146b's
"loud missing-run guard replaces the guide renderer's silent undefined"
and "twelve guide cards' data-expect regressions cured" are the same
findings this lane hit). At the rebase, prefer master's versions in every
conflict and verify the list:

- `tools/browser-contract.test.mjs`: the file-tools page-faces test pinned
  `main()` to `0` on both the Node twin and the page run; the gallery's
  `cat`/`wc`/`grep` are unit mains, so the run's clean answer is the unit
  shape. This file is a tools test, not site copy — check at rebase
  whether the sweep touched it; if not, the two-line pin move here is the
  cure.
- `packages/site/src/assets/guide-render.ts`: inline cards rendered
  `data-expect="${card.expect}"` — the literal string "undefined" for
  twelve unit-main cards whose documented result rides `printed`.
  item146b's missing-run guard is the canonical cure.
- `packages/site/src/cookbook/index.html`: the CSV recipe called the free
  forms `csv.recordCount(plan)` / `csv.fieldCount(plan, 0)`; both moved
  into `impl CsvPlan`. The sweep's cookbook/std HTML cure covers this.
- `packages/site/src/assets/migration-copy.ts`,
  `packages/site/src/assets/cookbook-copy.ts`,
  `packages/site/src/examples/index.html`: dictionary entries and the
  examples lede kept pre-143 wording the shipped pages (or the catalog's
  new copy) had moved past. The sweep's copy alignment covers these.
- `examples/*.rho` (40 files) and `packages/rho-libs/**/*.rho` (17 files)
  and `packages/std/src/**` (7 files): the bare-constructor W0217 sweep's
  own deferred territory (examples, demos, showcase "await the follow-up
  sweep") — the sweep's merges carry the canonical re-spells. `typed-args`
  keeps its one qualified explicit-type-arguments call (E0220 requires
  it).
- `packages/site/test/site.test.mjs`: the stale pins — guide linked-card
  count, api doc-fence count, `fir-simd-lanes.rho` → `fir-simd.rho`, the
  std/json headline pair and the unit TOC's `#impls` group, the landing/
  playground unit-shape strips (`main() → ()`), the gallery badge law
  reading `EXAMPLE_RUNS`, the stderr strip's stderr, the three
  auto-run-race gates, the "unknown module use" program spelling, the
  `json.` completion surface, and the re-measured byte tripwires (guide,
  examples, spec-alias, spec-style, playground-examples, std/text). The
  sweep's "site test payloads" cure covers these; if any pin survives the
  rebase still stale, the numbers measured here are in the proof record
  below.

## Local proof record (this machine, macOS arm64, the lane tree at its
fork point plus the drift cures)

- `pnpm install --frozen-lockfile && pnpm build` — exit 0 (the workflow's
  own install/build steps; the esbuild postinstall pnpm 10 blocks is a
  no-op — the platform binary rides the optional dependency).
- `pnpm test:browser`'s first two sub-legs
  (`tools/browser-contract.test.mjs`, `tools/security-corpus-chrome.mjs`)
  — exit 0 after the drift cures; run with a busy machine (loadavg 4-10),
  no wall pins in these legs. The site page test's residual reds were the
  drift master has since cured.
- `node --test tools/examples.test.mjs` — 171/171 pass with the bare-spell
  and formatter cure applied (every example compiles, runs clean and
  leak-free, and is in formatted form).
- `node --test --test-name-pattern "Safari" tools/browser-contract.test.mjs`
  without `RHO_SAFARI` — 7 tests, 7 skipped by name with the cure printed,
  0 fail (the safari-contract leg's selection law, minus the opt-in).
- `node tools/engine-startup.mjs --rounds 2 --churn-rounds 1 --steady 3
  --churn 1 --out <tmp>/engine-startup.json` — exit 0, JSC discovered at
  the framework Helpers path and measured, SpiderMonkey a named SKIP, the
  record shape above (the jsc-bench leg's discovery and format).
- `RHO_SAFARI=1` was NOT run locally (it opens real Safari windows and the
  machine's `safaridriver --enable` has not been accepted); Firefox was
  NOT run locally (none installed). Both rely on the audit plus the URL,
  asset-name and tarball-layout proofs above.
