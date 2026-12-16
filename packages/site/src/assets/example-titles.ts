/**
 * The example dropdown's and the examples gallery's title lookup. The map
 * itself is pure data in example-titles-data.ts (no runtime imports, so the
 * site tests can pin it straight from TypeScript); this module adds the
 * runtime lookup, whose fallback is the file's own English `// title:`
 * header — a malformed entry can never hide an example, and the tests force
 * the map to stay complete.
 */

import { currentLang, type Copy, type Lang } from "./i18n.js";
import { EXAMPLE_TITLES } from "./example-titles-data.js";

export { EXAMPLE_TITLES };

/** The title of one example, in `lang`; falls back to the file's own title. */
export function exampleTitle(file: string, original: string, lang: Lang = currentLang()): string {
  return EXAMPLE_TITLES[file]?.[lang] ?? original;
}

/** Type re-export so page modules can name the copy shape without two imports. */
export type { Copy };
