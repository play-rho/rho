/**
 * The API reference: generated at build time by `rho doc`'s own generator
 * (imported from @play-rho/cli/doc) over the std unit sources and the
 * compiler's builtin tables — signatures and doc comments that exist.
 */

import apiData from "../data/generated/api.json";
import { PageFrame, usePageEngine } from "../page-frame";
import { API_COPY } from "../../src/assets/api-copy";
import { registerCopy } from "../../src/assets/i18n";

// Registered at module scope so the prerendered chrome (topbar, footer,
// meta) renders the page's full copy; the engine re-registers the same
// object, harmlessly.
registerCopy(API_COPY);
import { mountDocsPage } from "../../src/assets/docs-cards";

export function meta() {
  return [
    { title: API_COPY.en["api.title"] },
    {
      name: "description",
      content: API_COPY.en["api.meta"],
      "data-i18n-attr": "content:api.meta",
    },
  ];
}

export default function Api() {
  usePageEngine(() => mountDocsPage(API_COPY, "api.title"));
  return <PageFrame page="api" body={apiData} />;
}
