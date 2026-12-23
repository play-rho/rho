// The vite-plugin probe's entry: imports the compiled module exactly the
// way an app would (a plain `.rho` import), crosses the boundary both
// ways, and reports through globalThis — the site's build imports this
// chunk and renders the numbers on the interop page, so everything the
// page says about the plugin's output is real output.
import { scaled, main, liveObjects, setWrite } from "./app.rho";

const printed = [];
setWrite((text) => {
  printed.push(text);
});
// The lazy glue (item 104): the wrappers answer promises — the wasm
// loads on the first wrapper used — so the probe awaits each call.
const scaledResult = await scaled(3);
const mainStatus = await main();
globalThis.__rhoViteProbe = {
  scaled: scaledResult,
  mainStatus,
  printed: printed.join(""),
  alive: await liveObjects(),
};
