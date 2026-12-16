import type { AppRhoImports } from "./app.rho";

// The host side of app.rho's extern declarations, typed by the AppRhoImports
// interface the generated app.rho.d.ts spells — the interface's name carries
// the module's own name, so a second .rho file's imports type would sit
// beside it without colliding. `scale` answers a number, `tag` receives the
// string the module built (borrowed for the call only) and answers with a
// fresh one — the glue allocates it through the module's own rho_abi_alloc.
// A `null` answer would report allocation failure and trap the call.
const env = {
  env: {
    scale: (n: number) => n * 2,
    tag: (name: string) => `<<${name}>>`,
  },
} satisfies AppRhoImports;

export default env;
