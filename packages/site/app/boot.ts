/**
 * The one inline script every page's <head> runs before anything paints:
 * the visitor's saved language and theme. Text swapping happens when the
 * React tree hydrates and the chrome applies the copy; this script only
 * sets `<html data-lang>`, `<html lang>` and `<html data-theme>` first, so
 * a returning visitor never sees a flash of the wrong scheme or language.
 * Rendered through root.tsx's Layout, verbatim, ahead of the stylesheet.
 */
export const BOOT_SCRIPT = `(function () {
  try {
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
