import type { Config } from "@react-router/dev/config";
import { STD_UNIT_ROUTES } from "./app/data/generated/std-routes";

/**
 * React Router framework mode, in its static-site configuration:
 *
 * - `ssr: false` — no server runtime ships. The server build exists only to
 *   render pages at build time; the published site is plain files on
 *   GitHub Pages under the `/rho/` sub-path, every URL in the output
 *   relative (`base: "./"` in vite.config.ts, plus the per-page depth
 *   rewrite `build.mjs` applies after the router build).
 * - `prerender` lists every route explicitly: the build renders each one to
 *   `dist/<route>/index.html`, so every page is its own static HTML file
 *   and the search index and the site tests read the real markup back.
 *   `/spec/style` is the style-guide page, rendered from spec/style.md;
 *   the `/std/<unit>` routes are the std units' generated reference pages
 *   (the route list comes from prepare.mjs, which generates the pages the
 *   same way — the router can only prerender pages this build produced).
 */
export default {
  ssr: false,
  buildDirectory: "dist",
  prerender: [
    "/",
    "/playground",
    "/guide",
    "/spec",
    "/spec/style",
    "/interop",
    "/examples",
    "/std",
    ...STD_UNIT_ROUTES.map(([path]) => `/${path}`),
    "/api",
    "/bench",
    "/changelog",
  ],
} satisfies Config;
