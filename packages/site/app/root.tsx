/**
 * The site's root route: the document shell every page renders inside, the
 * i18n provider and the search provider.
 *
 * The <head> carries, in order: the boot script (the saved language and
 * theme applied before anything paints), the title and description the
 * matched route's meta export produced, the favicon, and the one shared
 * stylesheet — its href is page-relative (`./assets/…`, `../assets/…`,
 * `../../assets/…`) so the site works from any directory, GitHub Pages'
 * `/rho/` sub-path included. React Router's <Scripts/> closes the body
 * with the hydration entry; no scroll restoration, matching the old pages.
 */

import { Links, Meta, Outlet, Scripts, useLocation } from "react-router";
import type { ReactNode } from "react";
import { BOOT_SCRIPT, FAVICON_HREF } from "./boot";
import { I18nProvider } from "./chrome/i18n";
import { SearchProvider } from "./chrome/search";

export function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: BOOT_SCRIPT }} />
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <Meta />
        <Links />
        <link rel="icon" href={FAVICON_HREF} />
        <SiteStylesheet />
      </head>
      <body>
        {children}
        {/* In the Layout, not the root component: the Layout also wraps
            error renders (the SPA fallback prerender renders the root's
            boundary), and the hydration entry must be there for all of
            them. */}
        <Scripts />
      </body>
    </html>
  );
}

export default function Root() {
  return (
    <I18nProvider>
      <SearchProvider>
        <Outlet />
      </SearchProvider>
    </I18nProvider>
  );
}

/** The one stylesheet every page shares, at the page's own relative depth. */
function SiteStylesheet() {
  const location = useLocation();
  const segments = location.pathname.split("/").filter((segment) => segment !== "");
  const prefix = segments.length === 0 ? "./" : "../".repeat(segments.length);
  return <link rel="stylesheet" href={`${prefix}assets/site.css`} />;
}
