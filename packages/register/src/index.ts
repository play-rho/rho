/**
 * @play-rho/register — run .rho files from Node.
 *
 *   node --import @play-rho/register app.mjs
 *
 *   // app.mjs
 *   import { double, main } from "./math.rho";
 *   double(21);   // the wasm export, arguments validated in JS
 *   main();       // runs the program body, returns its status
 *
 * Every `.rho` import resolves through Node's synchronous module hooks
 * (`module.registerHooks`): the file compiles with @play-rho/compiler at
 * import time (multi-file projects included — `import "lib";` resolves
 * through the filesystem exactly as the CLI resolves it), the wasm
 * instantiates once at import time through the `rho build --web` glue, and
 * the import answers one function per `pub fn` plus `main`, `trapState`,
 * `liveObjects` and `setWrite`, with the whole module object as the default
 * export. A
 * `rho.toml` above the file supplies the project's `[build]` options, `[web]`
 * glue configuration and `[dependencies]` graph; without one the file
 * compiles as a single-file program with the builtin `std` dependency,
 * exactly like `rho run`.
 *
 * A file that does not compile refuses the import with the compiler's own
 * diagnostics — file, line:col, source snippet — as the error message; a
 * program whose `extern` declarations have no host module is refused by
 * name, naming the pair.
 *
 * The hooks need options (an externs module)? Register them from a wrapper
 * instead of the bare `--import`:
 *
 *   // rho-register.mjs
 *   import { rhoRegister } from "@play-rho/register";
 *   rhoRegister({ externs: "./rho-env.mjs" });
 *
 *   node --import ./rho-register.mjs app.mjs
 *
 * The `.d.ts` story stays with @play-rho/vite-plugin, which writes
 * declarations beside each source; a Node-only project type-checks its
 * `.rho` imports through a small ambient declaration of its own.
 *
 * This module is Node-only by design: `--import` runs it first, before any
 * application code, and the hooks ride the loading thread from there.
 */

import { registerHooks } from "node:module";

import { makeHooks, RhoModuleError } from "./hooks.js";
import type { RegisterOptions } from "./hooks.js";

export type { RegisterOptions, RhoHooks } from "./hooks.js";
export { makeHooks, RhoModuleError } from "./hooks.js";

/**
 * Register the hooks with explicit options, for a wrapper module passed to
 * `--import` (see the module doc comment). The bare `--import
 * @play-rho/register` spelling registers with the defaults already — use
 * one or the other, never both (each `registerHooks` call adds a link to
 * Node's hook chain, and two links of these hooks would disagree about
 * which configuration owns a `.rho` load).
 */
export function rhoRegister(options: RegisterOptions = {}): void {
  registerHooks(makeHooks(options));
}

// The `--import @play-rho/register` entry: hooks on, defaults in effect.
registerHooks(makeHooks());
