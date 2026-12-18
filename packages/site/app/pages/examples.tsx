/**
 * The examples gallery: every example in the repository, one runnable card
 * each, grouped and titled (the headings carry data-example-title for the
 * language switch).
 */

import examplesData from "../data/generated/examples.json";
import { PageFrame, usePageEngine } from "../page-frame";
import { EXAMPLES_COPY } from "../../src/assets/examples-copy";
import { registerCopy } from "../../src/assets/i18n";

// Registered at module scope so the prerendered chrome (topbar, footer,
// meta) renders the page's full copy; the engine re-registers the same
// object, harmlessly.
registerCopy(EXAMPLES_COPY);
import { mountDocsPage } from "../../src/assets/docs-cards";

export function meta() {
  return [
    { title: EXAMPLES_COPY.en["examples.title"] },
    {
      name: "description",
      content: EXAMPLES_COPY.en["examples.meta"],
      "data-i18n-attr": "content:examples.meta",
    },
  ];
}

export default function Examples() {
  usePageEngine(() => mountDocsPage(EXAMPLES_COPY, "examples.title"));
  return <PageFrame page="docs-examples" body={examplesData} />;
}
