/**
 * The cookbook: task-shaped recipes, every card runnable in the browser.
 */

import cookbookData from "../data/generated/cookbook.json";
import { PageFrame, usePageEngine } from "../page-frame";
import { COOKBOOK_COPY } from "../../src/assets/cookbook-copy";
import { registerCopy } from "../../src/assets/i18n";

// Registered at module scope so the prerendered chrome (topbar, footer,
// meta) renders the page's full copy; the engine re-registers the same
// object, harmlessly.
registerCopy(COOKBOOK_COPY);
import { mountDocsPage } from "../../src/assets/docs-cards";

export function meta() {
  return [
    { title: COOKBOOK_COPY.en["cookbook.title"] },
    {
      name: "description",
      content: COOKBOOK_COPY.en["cookbook.meta"],
      "data-i18n-attr": "content:cookbook.meta",
    },
  ];
}

export default function Cookbook() {
  usePageEngine(() => mountDocsPage(COOKBOOK_COPY, "cookbook.title"));
  return <PageFrame page="docs-cookbook" body={cookbookData} />;
}
