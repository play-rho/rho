import { main } from "./app.rho";

// The program body runs under main(); its status is the answer the suite
// reads back from the built module (the wrapper's promise — the wasm
// loads on the first wrapper used, item 104's lazy glue).
export const status = await main();
