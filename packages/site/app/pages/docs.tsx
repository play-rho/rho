/**
 * The Docs hub (/docs/): the Docs section's short landing — the five docs
 * pages as one card grid each (reusing the std index's card classes), so
 * the section's root is a real destination, never a bare redirect target.
 * Pure links: no engine work beyond the docs-page mount's copy wiring.
 */

import docsData from "../data/generated/docs.json";
import { PageFrame, usePageEngine } from "../page-frame";
import { DOCS_COPY } from "../../src/assets/docs-copy";
import { registerCopy } from "../../src/assets/i18n";

// Registered at module scope so the prerendered chrome (topbar, footer,
// meta) renders the page's full copy; the engine re-registers the same
// object, harmlessly.
registerCopy(DOCS_COPY);
import { mountDocsPage } from "../../src/assets/docs-cards";

export function meta() {
  return [
    { title: DOCS_COPY.en["docs.title"] },
    {
      name: "description",
      content: DOCS_COPY.en["docs.meta"],
      "data-i18n-attr": "content:docs.meta",
    },
  ];
}

export default function Docs() {
  usePageEngine(() => mountDocsPage(DOCS_COPY, "docs.title"));
  return <PageFrame page="docs" body={docsData} />;
}
