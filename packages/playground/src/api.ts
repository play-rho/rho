import type * as Compiler from "@play-rho/compiler";

/**
 * The part of `@play-rho/compiler` the playground uses. Pages load it lazily:
 * the compiler is by far the heaviest script on a page, so it ships as its own
 * bundle (`compiler.js`) and is passed into the playground functions.
 */
export type CompilerApi = typeof Compiler;

/** Load the compiler bundle at `url` (see `compilerUrl`). */
export async function loadCompiler(url: string): Promise<CompilerApi> {
  return (await import(url)) as CompilerApi;
}

/**
 * URL of the compiler bundle that was built next to the caller's script, i.e.
 * `assets/compiler.js` next to `assets/<page>.js`. Resolved from the script's
 * own URL so the page works at any deployment path, GitHub Pages' `/rho/`
 * included.
 */
export function compilerUrl(): string {
  return new URL("./compiler.js", import.meta.url).href;
}
