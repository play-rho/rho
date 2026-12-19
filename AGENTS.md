# rho — Agent & Development Rules (0.1.x)

## Architecture & Scope

- **Host Language (0.1.x)**: TypeScript (`pnpm` workspace under `@play-rho/*`). Self-hosting is a long-term option re-evaluated against the browser-compiler property, not a scheduled stage — see `spec/charter.md`.
- **Compilation Target (0.1.x)**: Standard WebAssembly (linear memory). Input and output go over WASI preview1: `fd_write` for `print`/`println`/`eprint`/`eprintln`, `fd_read` for `readLine`. No native backends in 0.1.x.
- **Runtime**: Tests execute compiled modules in-process via `WebAssembly.instantiate` in Node.js; `lab/bench-run.mjs` and `rho run --wasmtime` also use an external `wasmtime` when it is on `PATH`.
- **Memory Model**: Linear memory with deterministic RC inserted by a dedicated IR pass, verified by an IR balance checker. Heap object headers carry both the strong and the weak count.
- **Browser Compatibility**: `@play-rho/compiler` must stay free of Node-only APIs (`fs`, `path`, `child_process`). The website bundles it with esbuild into one lazily loaded `assets/compiler.js`; `@play-rho/playground` is the framework-free library the website's pages are built from.
- **Website Deployment**: `@play-rho/site` builds static files into `packages/site/dist`. Every URL in the pages must be relative (no leading `/`), because the site is published under GitHub Pages' `/rho/` sub-path.

## Repo Conventions

- Default branch is `master`. Previous exploration lines are archived at `backup/first-pass` and `backup/second-pass`; the retired scratch measurement tree is archived at `backup/lab-scratch-2026-12`.
- Write all commit messages, code comments, and documentation in English.
- Keep the default feedback loop fast and make the slow legs explicit scripts. `pnpm build && pnpm test` is the fast suite: every `tools/*.test.mjs` except the Chrome leg (`tools/browser-contract.test.mjs`, excluded by filename in the root `test` script), and every package's suite except the compiler's soak pins (its `test:fast` filters `stack-safety`), the site's Chrome page test (its `test:fast` filters `site.test`) and the vite plugin's Chrome E2E (its `test:fast` filters `browser.test`). Measured on an M4 Pro: ~20 s build, ~1 min 50 s test at ~7,300 checks; the compiler suite with its soak pins runs ~30 s and the soak leg alone ~12 s (the deep-nesting inputs once cost the coalesce pass a quadratic walk; its veto query is now a binary search). Each package's own `test` script still runs its full suite; when a pin or a machine moves these numbers, re-measure and update this line instead of letting it drift. The fast suite never asserts wall-clock against a loaded machine: wall pins (the `wall-pins.ts` guards behind `constprop.test.ts`'s perf pin and `scaling.test.ts`'s cadence and ceilings) run a fixed-kernel calibration first — a uniformly slowed machine skips every wall pin with the observed ratio named — then churn-probe the load for bursty spread; both skip cleanly and the suite still exits 0. `RHO_WALLPINS=1` forces the assertions past the churn probe, but not past a loaded calibration: a provably misbiased clock gives a false red with the guard off. The darwin corner (same-priority burners inflate compiles while the calibration kernel reads ~1.0x) is named with its measured numbers in `wall-pins.ts`'s header and remains covered by the churn probe.
- The slow legs have their own commands: `pnpm test:browser` — the headless-Chrome legs (`tools/browser-contract.test.mjs`, the site's page test and the vite plugin's `test/browser.test.mjs`; minutes; needs a Chrome or Chromium, `RHO_BROWSER` if it is not found; run `pnpm build` first) — and `pnpm test:soak` — the compiler's compile-scaling soak pins alone (~12 s). The engine-parity sweep (`node tools/wasmparity.mjs`, ~1 min) runs the whole corpus under both WebAssembly engines — its fast representative leg rides `pnpm test`, and the exit-status window above 126 is the documented boundary the sweep pins. `pnpm test:all` composes the three and is what the release gate's `suite` gate runs (docs/release-gates.md).

## Showing the Language

- **A feature may be called working only when a test compiles and runs it.** Before a document, page or example claims something, run it through the real compiler.
- **Comments are only comments.** No machine-readable expectation convention may live in any comment — not `// expect:` headers, not `<!-- result: N -->` annotations. What a program computes is pinned by a real test that compiles and runs it.
- **`examples/*.rho` are the only place showcased programs are written.** Each file starts with a `// title:` line (the site's labels read it) followed by prose; the code carries nothing machine-parsed. The README, the playground, the website and the benchmarks read them, and `tools/examples.test.mjs` compiles and runs every one, checks that the run is clean and leak-free, and checks that it is in formatted form. A number means one file: a multi-file example is a `rho.toml` project under `examples/projects/<name>/`, never a numbered directory.
- **What an example computes is pinned under `tests/examples/*.test.rho`** — real rho programs whose in-code `std/test` checks replicate the example's computation and hold it to the exact values and printed lines (`rho test tests/examples` runs them; `tools/example-tests.test.mjs` is the fast-suite leg). An example project pins itself the same way with its own `src/*.test.rho` suite, compiled with the project's manifest.
- **Test expectations live in code, never in comments.** A `*.test.rho` file is an ordinary program: `rho test` compiles it, runs it, and judges it by its run's exit status — 0 passes, anything else fails, and the run's own output (the suite's failure report) prints under the failing line. The conventional shape is a std/test `Suite`: check, print, and return `test::exitCode(s)` from `main` — 0 only when every check passed. No tool parses an expectation out of a comment; the leading `// title:` is display metadata only, and an expectation header never returns.
- **Every fenced `rho` block in `README.md` is compiled** (and run when it has a `main`) by `tools/readme.test.mjs`; the results are stated in the surrounding prose, never in machine-read comments.
- **Keep test counts out of prose.** They go stale; the test runner is the source of truth.
- **The formatter must never lose a comment.** When the printer cannot place a comment, `formatResult` returns the source untouched with `unplacedComments` set, and `rho fmt` leaves the file alone. Do not "fix" a failing case by dropping the comment.
- **Visitor programs never run on the page thread.** The website compiles on the main thread and executes in a worker with a time limit (`packages/site/src/assets/runner.ts`). Type-checking on each keystroke is fine because it cannot loop.

## Measurement tools

- `node tools/claimcheck.mjs` — one probe per language claim through the real pipeline (compile + run + leak check via `__rho_live_objects()`). Every probe must report OK; a red probe means the claim broke. A lone argument is a probe-name filter, not a flag (the rest report as SKIP, and the script exits 0 either way) — the gate is the unfiltered run's tally: `RED=0`.
- `pnpm coverage` — line coverage for the compiler/CLI/LSP suites, remapped onto the TypeScript sources (`tools/coverage.mjs --help` for flags). Measurement only; no thresholds, not a CI gate.
- `tools/fuzz.mjs` — seeded compiler fuzz (grammar generation, mutation, stress, multi-file projects) plus the formatter invariant check (`fmt∘fmt` idempotence, never lose a comment). Any throw, span-law violation or hang is a bug with the minimized seed reported.

## Working on the Website

- Build and preview: `pnpm --filter @play-rho/site build` then `pnpm --filter @play-rho/site preview`.
- `node packages/site/test/browser.mjs --out <dir>` takes screenshots of the site's pages (light, dark, phone) in headless Chrome; look at them after layout changes.
- The site tests need Chrome or Chromium (set `RHO_BROWSER` if it is not found); without one the browser tests are skipped and say so.
