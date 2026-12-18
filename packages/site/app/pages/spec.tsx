/**
 * The language overview: the repository's specification, ported rule by
 * rule, with its outline. The body is bilingual: the English fragment
 * ships as the page, and the language switch swaps the same region to the
 * Chinese body (spec/index.zh.html, decorated by the same build pass, so
 * its cards run too) — imported lazily on first use.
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
  usePageEngine(() =>
    mountDocsPage(SPEC_COPY, "spec.title", () => import("../data/generated/spec-zh.json")),
  );
  return <PageFrame page="docs-spec" body={specData} />;
}
