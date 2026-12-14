import { reactRouter } from "@react-router/dev/vite";
import { defineConfig } from "vite";

/**
 * The site's vite build. `base: "./"` keeps every asset reference the
 * router emits relative (`./assets/...`), which build.mjs rewrites to the
 * page's own depth (`../assets/...` under `guide/`, `../../assets/...`
 * under `spec/style/`) — the site must work from any directory, GitHub
 * Pages' `/rho/` sub-path included, so no URL may start with a `/`.
 *
 * The compiler bundle (`assets/compiler.js`) is NOT part of this build:
 * every page loads it lazily on first use, and build.mjs bundles it with
 * esbuild exactly as before, straight into `dist/assets/`.
 */
export default defineConfig({
  base: "./",
  plugins: [reactRouter()],
});
