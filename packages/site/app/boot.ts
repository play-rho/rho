/**
 * The one inline script every page's <head> runs before anything paints:
 * the URL normalized to its directory form, then the visitor's saved
 * language and theme. Text swapping happens when the React tree hydrates
 * and the chrome applies the copy; this script only rewrites a literal
 * `.../index.html` address (static hosts serve every prerendered page at
 * it too) and sets `<html data-lang>`, `<html lang>` and
 * `<html data-theme>` first, so hydration matches the prerendered tree
 * and a returning visitor never sees a flash of the wrong scheme or
 * language. Rendered through root.tsx's Layout, verbatim, ahead of the
 * stylesheet.
 */
export const BOOT_SCRIPT = `(function () {
  try {
    var path = location.pathname;
    if (path.slice(-11) === "/index.html") {
      // The route table has no ".html" match, so on the literal address
      // the router hydrates its boundary where the document carries a
      // page — React #418, and it wipes the whole tree (the playground's
      // editor included). Normalizing before the router boots gives both
      // trees the same pathname; search and hash ride along, so a share
      // link's ?code= survives the rewrite.
      var dir = path.slice(0, -10);
      history.replaceState(null, "", (dir === "" ? "/" : dir) + location.search + location.hash);
    }
    var saved = localStorage.getItem("rho.lang");
    var lang = saved === "zh" || saved === "en"
      ? saved
      : (navigator.language || "").toLowerCase().indexOf("zh") === 0 ? "zh" : "en";
    var root = document.documentElement;
    root.dataset.lang = lang;
    root.lang = lang === "zh" ? "zh-CN" : "en";
    var theme = localStorage.getItem("rho.theme");
    if (theme === "light" || theme === "dark") root.dataset.theme = theme;
  } catch (error) { /* storage unavailable: the page default (English) stays. */ }
})();`;

/**
 * The site's favicon: the rho glyph, inline as a data URL (one fewer
 * request, and it works at every deployment path).
 */
export const FAVICON_HREF =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='14' fill='%230c1016'/%3E%3Ctext x='32' y='47' font-size='44' text-anchor='middle' fill='%2340d6c4' font-family='Georgia,serif'%3Eρ%3C/text%3E%3C/svg%3E";
