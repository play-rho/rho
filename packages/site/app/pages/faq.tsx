/**
 * The FAQ: the traps, one runnable card each.
 */

import faqData from "../data/generated/faq.json";
import { PageFrame, usePageEngine } from "../page-frame";
import { FAQ_COPY } from "../../src/assets/faq-copy";
import { registerCopy } from "../../src/assets/i18n";

// Registered at module scope so the prerendered chrome (topbar, footer,
// meta) renders the page's full copy; the engine re-registers the same
// object, harmlessly.
registerCopy(FAQ_COPY);
import { mountDocsPage } from "../../src/assets/docs-cards";

export function meta() {
  return [
    { title: FAQ_COPY.en["faq.title"] },
    {
      name: "description",
      content: FAQ_COPY.en["faq.meta"],
      "data-i18n-attr": "content:faq.meta",
    },
  ];
}

export default function Faq() {
  usePageEngine(() => mountDocsPage(FAQ_COPY, "faq.title"));
  return <PageFrame page="docs-faq" body={faqData} />;
}
