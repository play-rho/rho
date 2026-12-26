/**
 * The performance page (/docs/perf/): the build decorated the fragment's
 * cards; this route renders the body and registers the page's copy layer.
 */

import perfData from "../data/generated/perf.json";
import { PageFrame, usePageEngine } from "../page-frame";
import { PERF_COPY } from "../../src/assets/perf-copy";
import { registerCopy } from "../../src/assets/i18n";

// Registered at module scope so the prerendered chrome (topbar, footer,
// meta) renders the page's full copy; the engine re-registers the same
// object, harmlessly.
registerCopy(PERF_COPY);
import { mountDocsPage } from "../../src/assets/docs-cards";

export function meta() {
  return [
    { title: PERF_COPY.en["page.title"] },
    {
      name: "description",
      content: PERF_COPY.en["page.meta"],
      "data-i18n-attr": "content:page.meta",
    },
  ];
}

export default function Perf() {
  usePageEngine(() => mountDocsPage(PERF_COPY, "page.title"));
  return <PageFrame page="docs-perf" body={perfData} />;
}
