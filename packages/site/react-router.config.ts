import type { Config } from "@react-router/dev/config";
import { STD_UNIT_ROUTES } from "./app/data/generated/std-routes";
import { LIBS_ROUTES } from "./app/data/generated/libs-routes";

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
 *   The Docs section's routes carry the hub and its seventeen pages; `/spec`
 *   stays prerendered as the alias of the canonical `/docs/spec/` (the
 *   rewrite plan's URL map: alias, not redirect); the `/std/<unit>` routes
 *   are the std units' generated reference pages (the route list comes
 *   from prepare.mjs, which generates the pages the same way — the router
 *   can only prerender pages this build produced). The routes the map
 *   moved (/guide, /spec/style, /interop, /examples) are NOT prerendered
 *   here — postprocess.mjs emits their static redirect pages from its
 *   REDIRECTS table.
 */
export default {
  ssr: false,
  buildDirectory: "dist",
  prerender: [
    "/",
    "/playground",
    "/docs",
    "/docs/start",
    "/docs/guide",
    "/docs/errors",
    "/docs/modules",
    "/docs/migration",
    "/docs/cookbook",
    "/docs/faq",
    "/docs/cheatsheet",
    "/docs/glossary",
    "/docs/publishing",
    "/docs/cli",
    "/docs/perf",
    "/docs/spec",
    "/docs/spec/style",
    "/docs/spec/abi",
    "/docs/interop",
    "/docs/examples",
    "/spec",
    "/std",
    ...STD_UNIT_ROUTES.map(([path]) => `/${path}`),
    "/libs",
    ...LIBS_ROUTES.map(([path]) => `/${path}`),
    "/api",
    "/bench",
    "/changelog",
  ],
} satisfies Config;
