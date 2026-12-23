import { liveObjects, main, setWrite } from "./app.rho";

// The workers option's lifecycle: main() is async — the pool spawns at
// the module's import (before any export runs), a successful main joins
// it (every worker's verdict lands before the call returns). The output
// capture registers before the first main() call, the same law the
// plain fixture keeps.
let printed = "";
setWrite((text) => {
  printed += text;
});

const status = await main();

// The wrappers answer promises (item 104's lazy glue — every export
// dispatches through the module promise), so the leak read awaits like
// every other call.
export const results = {
  status,
  printed,
  leaks: await liveObjects(),
};
