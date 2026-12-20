import { greet, half, liveObjects, main, setWrite, total, twice } from "./math.rho";

// Program output lands on stdout (stderr for fd 2) by default; point it at
// a buffer so this app can pin it. Nothing has run yet — instantiation is
// silent — so registering before the first main() call is enough.
let printed = "";
setWrite((text) => {
  printed += text;
});

// JavaScript calls rho's pub fns: the wasm exports, with every argument
// validated on the JavaScript side of the boundary.
const doubled = twice(21); // 42
const hello = greet("webpack"); // "rho:webpack"
const summed = total(10n); // an i64 export crosses exactly, as a bigint

// Running the program: it prints and returns its status.
const status = main();

export const results = {
  doubled,
  hello,
  summed,
  status,
  printed,
  leaks: liveObjects(),
};

// The app exposes the module's whole surface, as a host that hands the
// boundary to its own consumers would.
export { twice, greet, total, half, main, liveObjects, setWrite };
