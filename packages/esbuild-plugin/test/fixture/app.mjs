import lib, { greet, half, liveObjects, main, total, twice } from "./math.rho";

const doubled = twice(21); // 42
const hello = greet("esbuild"); // "rho:esbuild"
const summed = total(10n); // 55n
const status = main(); // prints "rho ready", returns 24

export const results = {
  doubled,
  hello,
  summed,
  status,
  viaDefault: lib.half(5.0),
  leaks: liveObjects(),
};
