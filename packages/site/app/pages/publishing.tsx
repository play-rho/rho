/**
 * The publishing and hosts page (/docs/publishing/): the build decorated the fragment's
 * cards; this route renders the body and registers the page's copy layer.
 */

import publishingData from "../data/generated/publishing.json";
import { PageFrame, usePageEngine } from "../page-frame";
import { PUBLISHING_COPY } from "../../src/assets/publishing-copy";
import { registerCopy } from "../../src/assets/i18n";

// Registered at module scope so the prerendered chrome (topbar, footer,
// meta) renders the page's full copy; the engine re-registers the same
// object, harmlessly.
registerCopy(PUBLISHING_COPY);
import { mountDocsPage } from "../../src/assets/docs-cards";

export function meta() {
  return [
    { title: PUBLISHING_COPY.en["page.title"] },
    {
      name: "description",
      content: PUBLISHING_COPY.en["page.meta"],
      "data-i18n-attr": "content:page.meta",
    },
  ];
}

export default function Publishing() {
  usePageEngine(() => mountDocsPage(PUBLISHING_COPY, "page.title"));
  return <PageFrame page="docs-publishing" body={publishingData} />;
}
