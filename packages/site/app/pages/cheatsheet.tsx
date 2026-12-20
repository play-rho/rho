/**
 * The cheat sheet: the whole surface on one page, the syntax and method
 * tables generated from the compiler's own inventories.
 */

import cheatsheetData from "../data/generated/cheatsheet.json";
import { PageFrame, usePageEngine } from "../page-frame";
import { CHEATSHEET_COPY } from "../../src/assets/cheatsheet-copy";
import { registerCopy } from "../../src/assets/i18n";

// Registered at module scope so the prerendered chrome (topbar, footer,
// meta) renders the page's full copy; the engine re-registers the same
// object, harmlessly.
registerCopy(CHEATSHEET_COPY);
import { mountDocsPage } from "../../src/assets/docs-cards";

export function meta() {
  return [
    { title: CHEATSHEET_COPY.en["cheat.title"] },
    {
      name: "description",
      content: CHEATSHEET_COPY.en["cheat.meta"],
      "data-i18n-attr": "content:cheat.meta",
    },
  ];
}

export default function Cheatsheet() {
  usePageEngine(() => mountDocsPage(CHEATSHEET_COPY, "cheat.title"));
  return <PageFrame page="docs-cheatsheet" body={cheatsheetData} />;
}
