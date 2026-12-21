/**
 * The ABI spec (/docs/spec/abi): the repository's spec/abi.md, rendered at
 * build time by prepare.mjs into the spec section's page shape. The body
 * is English; the chrome (nav, title, head, lede) is bilingual through
 * ABI_COPY.
 */

import abiData from "../data/generated/spec-abi.json";
import { PageFrame, usePageEngine } from "../page-frame";
import { ABI_COPY } from "../../src/assets/abi-copy";
import { registerCopy } from "../../src/assets/i18n";

// Registered at module scope so the prerendered chrome (topbar, footer,
// meta) renders the page's full copy; the engine re-registers the same
// object, harmlessly.
registerCopy(ABI_COPY);
import { mountDocsPage } from "../../src/assets/docs-cards";

export function meta() {
  return [
    { title: ABI_COPY.en["abi.title"] },
    {
      name: "description",
      content: ABI_COPY.en["abi.meta"],
      "data-i18n-attr": "content:abi.meta",
    },
  ];
}

export default function SpecAbi() {
  usePageEngine(() => mountDocsPage(ABI_COPY, "abi.title"));
  return <PageFrame page="docs-spec-abi" body={abiData} />;
}
