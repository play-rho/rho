/**
 * The extension libraries' index: one card per @rho-libs package — name,
 * description, module count — each linking the package's own page
 * (/libs/<pkg>, built by prepare.mjs), which links the modules' generated
 * reference pages. The card taglines on the package pages localize
 * through the data-lib-unit walk (docs-cards.ts) against LIBS_COPY.
 */

import libsData from "../data/generated/libs.json";
import { PageFrame, usePageEngine } from "../page-frame";
import { LIBS_COPY } from "../../src/assets/libs-copy";
import { STD_COPY } from "../../src/assets/std-copy";
import { registerCopy } from "../../src/assets/i18n";
import { mountDocsPage } from "../../src/assets/docs-cards";

// Registered at module scope so the prerendered chrome (topbar, footer,
// meta) renders the page's full copy; the engine re-registers the same
// objects, harmlessly.
registerCopy(LIBS_COPY);
registerCopy(STD_COPY);

export function meta() {
  return [
    { title: LIBS_COPY.en["libs.title"] },
    {
      name: "description",
      content: LIBS_COPY.en["libs.meta"],
      "data-i18n-attr": "content:libs.meta",
    },
  ];
}

export default function Libs() {
  usePageEngine(() => mountDocsPage(LIBS_COPY, "libs.title"));
  return <PageFrame page="libs" body={libsData} />;
}
