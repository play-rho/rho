// examples/browser-counter/vite.config.mjs — the vite plugin
// serves .rho sources as compiled wasm (byte-identical with the
// CLI; the plugin's own acceptance law). The page then
// instantiates the module like any hand-built artifact.
import { defineConfig } from "vite";
import rho from "vite-plugin-rho";

export default defineConfig({
  plugins: [rho()],
});
