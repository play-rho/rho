/**
 * The interop page: the typed JavaScript boundary — the mapping table, the
 * editable demo module, the `rho build --web` flow, the native run, the
 * vite plugin (with the site's own real multi-file build of
 * test/fixtures/interop-demo/) and the instance contract. The interop engine wires the
 * demo's compile step and the boundary calls.
 */

import interopData from "../data/generated/interop.json";
import { PageFrame, usePageEngine } from "../page-frame";
import { INTEROP_COPY } from "../../src/assets/interop-copy";
import { registerCopy } from "../../src/assets/i18n";

// Registered at module scope so the prerendered chrome (topbar, footer,
// meta) renders the page's full copy; the engine re-registers the same
// object, harmlessly.
registerCopy(INTEROP_COPY);
import { mountInterop } from "../../src/assets/interop";

export function meta() {
  return [
    { title: INTEROP_COPY.en["interop.title"] },
    {
      name: "description",
      content: INTEROP_COPY.en["interop.meta"],
      "data-i18n-attr": "content:interop.meta",
    },
  ];
}

export default function Interop() {
  usePageEngine(() => mountInterop());
  return <PageFrame page="docs-interop" body={interopData} />;
}
