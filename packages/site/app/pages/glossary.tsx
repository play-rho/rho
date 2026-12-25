/**
 * The the glossary page (/docs/glossary/): the build decorated the fragment's
 * cards; this route renders the body and registers the page's copy layer.
 */

import glossaryData from "../data/generated/glossary.json";
import { PageFrame, usePageEngine } from "../page-frame";
import { GLOSSARY_COPY } from "../../src/assets/glossary-copy";
import { registerCopy } from "../../src/assets/i18n";

// Registered at module scope so the prerendered chrome (topbar, footer,
// meta) renders the page's full copy; the engine re-registers the same
// object, harmlessly.
registerCopy(GLOSSARY_COPY);
import { mountDocsPage } from "../../src/assets/docs-cards";

export function meta() {
  return [
    { title: GLOSSARY_COPY.en["page.title"] },
    {
      name: "description",
      content: GLOSSARY_COPY.en["page.meta"],
      "data-i18n-attr": "content:page.meta",
    },
  ];
}

export default function Glossary() {
  usePageEngine(() => mountDocsPage(GLOSSARY_COPY, "page.title"));
  return <PageFrame page="docs-glossary" body={glossaryData} />;
}
