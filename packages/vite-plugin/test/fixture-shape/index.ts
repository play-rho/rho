// The app imports ONLY a type from the .rho module: `import type` erases
// at the bundler, the glue chunk shakes out with it, and — the lazy glue
// carrying no top-level side effects to keep the chunk alive — no wasm
// asset ships and the page fetches none (item 104's pin).
import type { helper } from "./lib.rho";

export type Helper = typeof helper;
export const answer = 42;
