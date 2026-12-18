/**
 * The /spec alias (the plan's URL map: alias, not redirect). It renders
 * the language overview from the same fragment as the canonical
 * /docs/spec/ route — same route component shape, same copy layer — but
 * carries the alias payload: prepare.mjs generates the page body a second
 * time with the relative prefixes the one-directory-deep URL actually
 * sits at (the canonical body's links assume /docs/spec/'s depth). The
 * canonical link points at /docs/spec/ through the route's own meta —
 * part of the rendered head, so hydration sees exactly what the
 * prerender shipped (a postbuild injection would break React's head
 * match and reset the boot script's attributes on recovery).
 */

import specAliasData from "../data/generated/spec-alias.json";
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
    // The alias names its canonical path; the href is relative (the
    // site's law) and resolves against the alias's own URL.
    { tagName: "link", rel: "canonical", href: "../docs/spec/" },
  ];
}

export default function SpecAlias() {
  usePageEngine(() =>
    mountDocsPage(SPEC_COPY, "spec.title", () => import("../data/generated/spec-zh-alias.json")),
  );
  return <PageFrame page="docs-spec" body={specAliasData} />;
}
