/**
 * The standard library index: one card per unit — name, tagline, counts —
 * each linking the unit's own generated reference page (/std/<unit>, built
 * by prepare.mjs through `rho doc`), plus the four flagship cards that
 * compile against the real units in the browser.
 */

import stdData from "../data/generated/std.json";
import { PageFrame, usePageEngine } from "../page-frame";
import { STD_COPY } from "../../src/assets/std-copy";
import { registerCopy } from "../../src/assets/i18n";

// Registered at module scope so the prerendered chrome (topbar, footer,
// meta) renders the page's full copy; the engine re-registers the same
// object, harmlessly.
registerCopy(STD_COPY);
import { mountDocsPage } from "../../src/assets/docs-cards";

export function meta() {
  return [
    { title: STD_COPY.en["std.title"] },
    {
      name: "description",
      content: STD_COPY.en["std.meta"],
      "data-i18n-attr": "content:std.meta",
    },
  ];
}

export default function Std() {
  usePageEngine(() => mountDocsPage(STD_COPY, "std.title"));
  return <PageFrame page="std" body={stdData} />;
}
