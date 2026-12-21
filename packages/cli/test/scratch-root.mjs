/**
 * The scratch root the glue tests build and import under: INSIDE the
 * workspace, not under the system temp dir. A generated glue imports its
 * machinery from `@play-rho/runtime` (item 78), and Node resolves that
 * bare specifier by walking `node_modules` upward from the importing file
 * — a walk that starts under the system temp dir leaves the repo and never
 * finds the workspace link. A scratch under the repo root resolves the
 * package the same way any consumer's project does.
 */
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** `<repo>/.scratch/`, created on first use. */
export const SCRATCH_ROOT = (() => {
  // `../../../` lands at the repo root from packages/cli/test; tools/*
  // import this helper two levels deeper, so anchor on this file's URL.
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const dir = `${root}.scratch/`;
  mkdirSync(dir, { recursive: true });
  return dir;
})();
