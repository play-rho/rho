/**
 * The getting started page (/docs/start/): the build decorated the fragment's
 * cards; this route renders the body and registers the page's copy layer.
 */

import startData from "../data/generated/start.json";
import { PageFrame, usePageEngine } from "../page-frame";
import { START_COPY } from "../../src/assets/start-copy";
import { registerCopy } from "../../src/assets/i18n";

// Registered at module scope so the prerendered chrome (topbar, footer,
// meta) renders the page's full copy; the engine re-registers the same
// object, harmlessly.
registerCopy(START_COPY);
import { mountDocsPage } from "../../src/assets/docs-cards";

export function meta() {
  return [
    { title: START_COPY.en["page.title"] },
    {
      name: "description",
      content: START_COPY.en["page.meta"],
      "data-i18n-attr": "content:page.meta",
    },
  ];
}

export default function Start() {
  usePageEngine(() => mountDocsPage(START_COPY, "page.title"));
  return <PageFrame page="docs-start" body={startData} />;
}
