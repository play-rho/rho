/**
 * The rho.toml subset-of-TOML parser, as one import: the grammar lives in
 * @play-rho/resolver (the shared authoring-manifest reader's foundation),
 * and the CLI's manifest loader re-exports it here so the package's own
 * imports keep one spelling. There is one parser in the tree.
 */

export { parseToml } from "@play-rho/resolver";
export type { TomlError, TomlResult, TomlTable, TomlValue } from "@play-rho/resolver";
