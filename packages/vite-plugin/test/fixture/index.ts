import { greet, half, liveObjects, main, setWrite, total, twice } from "./app.rho";

// Program output lands on stdout (stderr for fd 2) by default; point it at
// a buffer so this app can pin it. Nothing has run yet — instantiation is
// silent — so registering before the first main() call is enough.
let printed = "";
setWrite((text) => {
  printed += text;
});

// JavaScript calls rho's pub fns: the wasm exports, with every argument
// validated on the JavaScript side of the boundary. The wrappers answer
// promises (the wasm loads on the first wrapper used — item 104's lazy
// glue), so the app awaits each call; this entry's own awaits are what
// first trigger the fetch.
const doubled = await twice(21); // scale(21) = 42 in the JS host, doubled again: 84
const hello = await greet("vite"); // rho calls back into JS (env.tag): "<<rho:vite>>"
const summed = await total(10n); // an i64 export crosses exactly, as a bigint

// Running the program: it prints and returns its status. A second run
// would return the same value — the module keeps no global state a clean
// call disturbs.
const status = await main();

export const results = {
  doubled,
  hello,
  summed,
  status,
  printed,
  leaks: await liveObjects(),
};

// The app exposes the module's whole surface, as a host that hands the
// boundary to its own consumers would — a vite build keeps an entry chunk's
// unused imports out of the bundle, so the re-export is what pins them in.
export { twice, greet, total, half, main, liveObjects, setWrite };
