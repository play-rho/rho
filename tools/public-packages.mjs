/**
 * The public npm package list — the one catalog every release surface reads.
 *
 * The lists live here because three consumers must never drift apart:
 *
 * - `tools/publish.test.mjs` packs and audits exactly these packages (the
 *   `pack` gate);
 * - `.github/workflows/release.yml` publishes and packs exactly these
 *   packages on a tag push (its lists are pinned to this file by
 *   `tools/release-workflow.test.mjs`);
 * - the release runbooks in `docs/release-gates.md` describe the same set.
 *
 * A package added to `packages/` that a user must be able to `npm install`
 * joins `PUBLIC` here first; the pack gate, the workflow and the docs all
 * follow. A package that must never reach the registry joins `PRIVATE`
 * instead — the pack gate refuses to publish it, and the workflow lockstep
 * test refuses to see it in a publish or pack list.
 *
 * Entries are `packages/` directory paths; the npm identity of an entry is
 * `@play-rho/<name>`, or `@rho-libs/<name>` for the `rho-libs/<name>` source
 * libraries.
 */

/** Directories under `packages/`, in the order `pnpm publish` releases them. */
export const PUBLIC = [
  "compiler",
  "runtime",
  "resolver",
  "cli",
  "std",
  "rho-libs/collections",
  "rho-libs/binary",
  "rho-libs/crypto",
  "rho-libs/decimal",
  "rho-libs/csv",
  "rho-libs/ini",
  "rho-libs/xml",
  "rho-libs/graphics",
  "rho-libs/audio",
  "rho-libs/web",
  "rho-libs/nn",
  "rho-libs/kernels",
  "rho-libs/ndarray",
  "rho-libs/tensors",
  "lsp",
  "playground",
  "vite-plugin",
  "register",
  "esbuild-plugin",
  "webpack-plugin",
  "prettier-plugin-rho",
];

/** Packages that must never ship to the npm registry. */
export const PRIVATE = ["site", "vscode", "realhw"];

/** The npm identity a public package directory publishes under. */
export function npmName(pkg) {
  return pkg.startsWith("rho-libs/")
    ? `@rho-libs/${pkg.slice("rho-libs/".length)}`
    : `@play-rho/${pkg}`;
}
