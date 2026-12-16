import { type RouteConfig, index, route } from "@react-router/dev/routes";

/**
 * The site's route table. Each route prerenders to its own
 * `dist/<route>/index.html` (see react-router.config.ts), one React route
 * module per page, in the order the pages were ported: the landing, the
 * changelog, the examples gallery, the guide, the spec (plus its style
 * guide companion, rendered from spec/style.md), the std reference, the api
 * reference, the interop page and — last, heaviest and most interactive —
 * the playground.
 */
export default [
  index("pages/landing.tsx"),
  route("changelog", "pages/changelog.tsx"),
  route("examples", "pages/examples.tsx"),
  route("guide", "pages/guide.tsx"),
  route("spec", "pages/spec.tsx"),
  route("spec/style", "pages/spec-style.tsx"),
  route("std", "pages/std.tsx"),
  route("api", "pages/api.tsx"),
  route("bench", "pages/bench.tsx"),
  route("interop", "pages/interop.tsx"),
  route("playground", "pages/playground.tsx"),
] satisfies RouteConfig;
