# rho — Agent & Development Rules (0.1.x)

## Architecture & Scope

- **Host Language (0.1.x)**: TypeScript (`pnpm` workspace under `@play-rho/*`). Self-hosting is deferred to 0.2.x.
- **Compilation Target (0.1.x)**: Standard WebAssembly (linear memory). Input and output go over WASI preview1: `fd_write` for `print`/`println`/`eprint`/`eprintln`, `fd_read` for `read_line`. No native backends in 0.1.x.
- **Runtime**: Tests execute compiled modules in-process via `WebAssembly.instantiate` in Node.js; `bench/run.mjs` and `rho run --wasmtime` also use an external `wasmtime` when it is on `PATH`.
- **Memory Model**: Linear memory with deterministic RC inserted by a dedicated IR pass, verified by an IR balance checker. Heap object headers carry both the strong and the weak count.
- **Browser Compatibility**: `@play-rho/compiler` must stay free of Node-only APIs (`fs`, `path`, `child_process`). The website bundles it with esbuild into one lazily loaded `assets/compiler.js`; `@play-rho/playground` is the framework-free library the website's pages are built from.
- **Website Deployment**: `@play-rho/site` builds static files into `packages/site/dist`. Every URL in the pages must be relative (no leading `/`), because the site is published under GitHub Pages' `/rho/` sub-path.

## Repo Conventions

- Default branch is `master`. Previous exploration lines are archived at `backup/first-pass` and `backup/second-pass`.
- Write all commit messages, code comments, and documentation in English.
- Keep build and unit test feedback loops short: `pnpm build && pnpm test` should finish well under a minute on a developer machine (the browser tests take most of it).

## Showing the Language

- **A feature may be called working only when a test compiles and runs it.** Before a document, page or example claims something, run it through the real compiler.
- **`examples/*.rho` are the only place showcased programs are written.** Each file starts with `// title:` and `// expect:` headers. The README, the playground, the website and the benchmarks read them, and `tools/examples.test.mjs` compiles and runs every one, checks its result, checks the stdout lines in its optional `// expect-print:` header, and checks that it is in formatted form.
- **Every fenced `rho` block in `README.md` is compiled** (and run when it has a `main`) by `tools/readme.test.mjs`. A `<!-- result: N -->` comment after a block states what `main()` returns.
- **Keep test counts out of prose.** They go stale; the test runner is the source of truth.
- **The formatter must never lose a comment.** When the printer cannot place a comment, `formatResult` returns the source untouched with `unplacedComments` set, and `rho fmt` leaves the file alone. Do not "fix" a failing case by dropping the comment.
- **Visitor programs never run on the page thread.** The website compiles on the main thread and executes in a worker with a time limit (`packages/site/src/assets/runner.ts`). Type-checking on each keystroke is fine because it cannot loop.

## Measurement tools

- `node .probe/claimcheck.mjs` — one probe per language claim through the real pipeline (compile + run + leak check via `__rho_live_objects()`). Every probe must report OK; a red probe means the claim broke.
- `pnpm coverage` — line coverage for the compiler/CLI/LSP suites, remapped onto the TypeScript sources (`tools/coverage.mjs --help` for flags). Measurement only; no thresholds, not a CI gate.
- `.probe/fuzz.mjs` — seeded compiler fuzz (grammar generation, mutation, stress, multi-file projects) plus the formatter invariant check (`fmt∘fmt` idempotence, never lose a comment). Any throw, span-law violation or hang is a bug with the minimized seed reported.

## Working on the Website

- Build and preview: `pnpm --filter @play-rho/site build` then `pnpm --filter @play-rho/site preview`.
- `node packages/site/test/browser.mjs --out <dir>` takes screenshots of both pages (light, dark, phone) in headless Chrome; look at them after layout changes.
- The site tests need Chrome or Chromium (set `RHO_BROWSER` if it is not found); without one the browser tests are skipped and say so.
