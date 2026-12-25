/**
 * The modules, rho.toml and packages page (/docs/modules/): the build decorated the fragment's
 * cards; this route renders the body and registers the page's copy layer.
 */

import modulesData from "../data/generated/modules.json";
import { PageFrame, usePageEngine } from "../page-frame";
import { MODULES_COPY } from "../../src/assets/modules-copy";
import { registerCopy } from "../../src/assets/i18n";

// Registered at module scope so the prerendered chrome (topbar, footer,
// meta) renders the page's full copy; the engine re-registers the same
// object, harmlessly.
registerCopy(MODULES_COPY);
import { mountDocsPage } from "../../src/assets/docs-cards";

export function meta() {
  return [
    { title: MODULES_COPY.en["page.title"] },
    {
      name: "description",
      content: MODULES_COPY.en["page.meta"],
      "data-i18n-attr": "content:page.meta",
    },
  ];
}

export default function Modules() {
  usePageEngine(() => mountDocsPage(MODULES_COPY, "page.title"));
  return <PageFrame page="docs-modules" body={modulesData} />;
}
