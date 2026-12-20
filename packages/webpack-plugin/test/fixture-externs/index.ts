import type { MathRhoImports } from "./math.rho";

// The host side of math.rho's extern declaration, typed by the MathRhoImports
// interface the generated math.rho.d.ts spells — the interface's name carries
// the module's own name, so a second .rho file's imports type would sit
// beside it without colliding. `scale` answers a number; a `null` answer
// would report allocation failure and trap the call.
const env = {
  env: {
    scale: (n: number) => n * 10,
  },
} satisfies MathRhoImports;

export default env;
