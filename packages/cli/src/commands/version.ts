/** The `rho --version` arm (the `-V`, `-v` and `version` spellings included). */

import { VERSION } from "@play-rho/compiler/constants";
import type { CommandContext } from "./context.js";

export async function runVersion({ args, cmd }: CommandContext): Promise<void> {
  console.log(`rho ${VERSION}`);
  process.exit(0);
}
