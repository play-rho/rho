/**
 * The frame every /std/<unit> page renders. The page's body — the unit's
 * generated reference (functions with signatures and doc comments, types,
 * impl blocks, the source panel) — is prerendered HTML that prepare.mjs
 * built from the unit's own source through rho doc; the i18n provider
 * translates the page's chrome on a switch, and nothing here is dynamic
 * beyond the document title, which is registered for the provider's
 * title-key walk.
 */

import { PageFrame, usePageEngine, type PageBody } from "../page-frame";
import { registerPageTitle } from "../../src/assets/i18n";
import { wireApiDocCode } from "../../src/assets/api-doc-code";

export function StdUnitPage({ unit, body }: { unit: string; body: PageBody }) {
  usePageEngine(() => {
    // The chrome keeps `document.title` in step with the language through
    // the registered key; the key itself is the per-unit one the generated
    // copy layer (STD_UNIT_PAGES_COPY) carries.
    registerPageTitle(`std-unit.title.${unit}`);
    // The generated body's doc-example code blocks (a doc run's fenced rho
    // block) each carry a copy button; wiring at mount keeps it live.
    wireApiDocCode();
  });
  return <PageFrame page="std-unit" body={body} />;
}
