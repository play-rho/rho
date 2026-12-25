/**
 * The errors page (/docs/errors/): the build decorated the fragment's
 * cards; this route renders the body and registers the page's copy layer.
 */

import errorsData from "../data/generated/errors.json";
import { PageFrame, usePageEngine } from "../page-frame";
import { ERRORS_COPY } from "../../src/assets/errors-copy";
import { registerCopy } from "../../src/assets/i18n";

// Registered at module scope so the prerendered chrome (topbar, footer,
// meta) renders the page's full copy; the engine re-registers the same
// object, harmlessly.
registerCopy(ERRORS_COPY);
import { mountDocsPage } from "../../src/assets/docs-cards";

export function meta() {
  return [
    { title: ERRORS_COPY.en["page.title"] },
    {
      name: "description",
      content: ERRORS_COPY.en["page.meta"],
      "data-i18n-attr": "content:page.meta",
    },
  ];
}

export default function Errors() {
  usePageEngine(() => mountDocsPage(ERRORS_COPY, "page.title"));
  return <PageFrame page="docs-errors" body={errorsData} />;
}
