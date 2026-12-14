/**
 * The language overview: the repository's specification, ported rule by
 * rule, with its outline. The body follows the repository's English
 * document; only the page chrome is localized.
 */

import specData from "../data/generated/spec.json";
import { PageFrame, usePageEngine } from "../page-frame";
import { SPEC_COPY } from "../../src/assets/spec-copy";
import { registerCopy } from "../../src/assets/i18n";

// Registered at module scope so the prerendered chrome (topbar, footer,
// meta) renders the page's full copy; the engine re-registers the same
// object, harmlessly.
registerCopy(SPEC_COPY);
import { mountDocsPage } from "../../src/assets/docs-cards";

export function meta() {
  return [
    { title: SPEC_COPY.en["spec.title"] },
    {
      name: "description",
      content: SPEC_COPY.en["spec.meta"],
      "data-i18n-attr": "content:spec.meta",
    },
  ];
}

export default function Spec() {
  usePageEngine(() => mountDocsPage(SPEC_COPY, "spec.title"));
  return <PageFrame page="spec" body={specData} />;
}
