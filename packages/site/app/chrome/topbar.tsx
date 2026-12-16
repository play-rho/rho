/**
 * The site's shared chrome: the topbar (brand, nav, search, theme, language
 * switch, mobile drawer) and the footer, one React component set on every
 * page. The markup and classes are the ones the hand-rolled pages shipped —
 * same ids, same data-i18n attributes, same visual design — so the
 * stylesheet and the site tests read them exactly as before.
 *
 * The mobile drawer is React state now: it toggles the `nav-open` class on
 * the topbar, Escape closes it and hands focus back to the menu button,
 * and choosing a link closes it. Navigation is full-page (plain `<a>`):
 * the pages carry engines, so the site behaves like the multi-page site it
 * is — the router's job is the route table, the prerender and per-route
 * chunks.
 */

import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router";
import { chromeLabel } from "./labels";
import { useI18n } from "./i18n";
import { SearchButton } from "./search";
import { ThemeToggle } from "./theme";

export type PageId =
  | "landing"
  | "playground"
  | "guide"
  | "spec"
  | "spec-style"
  | "interop"
  | "examples"
  | "std"
  | "api"
  | "bench"
  | "changelog";

interface NavLink {
  key: string;
  href: string;
  optional?: boolean;
  current?: boolean;
}

/**
 * Every page's nav, exactly as the hand-rolled pages authored it: the
 * shared doc links in one order, each page marking itself current, the
 * landing prepending its in-page anchors. The playground is a full-app
 * page: brand and tools, no nav.
 */
const NAV_LINKS: Record<PageId, NavLink[] | undefined> = {
  landing: [
    { key: "nav.language", href: "#language" },
    { key: "nav.tour", href: "#tour" },
    { key: "nav.numbers", href: "#numbers", optional: true },
    { key: "nav.spec", href: "./spec/", optional: true },
    { key: "nav.guide", href: "./guide/" },
    { key: "nav.interop", href: "./interop/", optional: true },
    { key: "nav.std", href: "./std/", optional: true },
    { key: "nav.api", href: "./api/", optional: true },
    { key: "nav.bench", href: "./bench/", optional: true },
    { key: "nav.changelog", href: "./changelog/", optional: true },
    { key: "nav.playground", href: "./playground/" },
    { key: "nav.github", href: "https://github.com/play-rho/rho", optional: true },
  ],
  guide: [
    { key: "nav.guide", href: "./", current: true },
    { key: "nav.spec", href: "../spec/" },
    { key: "nav.interop", href: "../interop/", optional: true },
    { key: "nav.examples", href: "../examples/" },
    { key: "nav.std", href: "../std/", optional: true },
    { key: "nav.api", href: "../api/", optional: true },
    { key: "nav.bench", href: "../bench/", optional: true },
    { key: "nav.changelog", href: "../changelog/", optional: true },
    { key: "nav.playground", href: "../playground/" },
    { key: "nav.github", href: "https://github.com/play-rho/rho", optional: true },
  ],
  spec: [
    { key: "nav.guide", href: "../guide/" },
    { key: "nav.spec", href: "./", current: true },
    { key: "nav.interop", href: "../interop/", optional: true },
    { key: "nav.examples", href: "../examples/", optional: true },
    { key: "nav.std", href: "../std/", optional: true },
    { key: "nav.api", href: "../api/", optional: true },
    { key: "nav.bench", href: "../bench/", optional: true },
    { key: "nav.changelog", href: "../changelog/", optional: true },
    { key: "nav.playground", href: "../playground/" },
    { key: "nav.github", href: "https://github.com/play-rho/rho", optional: true },
  ],
  "spec-style": [
    { key: "nav.guide", href: "../../guide/" },
    { key: "nav.spec", href: "../", current: true },
    { key: "nav.interop", href: "../../interop/", optional: true },
    { key: "nav.examples", href: "../../examples/", optional: true },
    { key: "nav.std", href: "../../std/", optional: true },
    { key: "nav.api", href: "../../api/", optional: true },
    { key: "nav.bench", href: "../../bench/", optional: true },
    { key: "nav.changelog", href: "../../changelog/", optional: true },
    { key: "nav.playground", href: "../../playground/" },
    { key: "nav.github", href: "https://github.com/play-rho/rho", optional: true },
  ],
  interop: [
    { key: "nav.guide", href: "../guide/" },
    { key: "nav.spec", href: "../spec/" },
    { key: "nav.interop", href: "./", current: true },
    { key: "nav.examples", href: "../examples/" },
    { key: "nav.std", href: "../std/", optional: true },
    { key: "nav.api", href: "../api/", optional: true },
    { key: "nav.bench", href: "../bench/", optional: true },
    { key: "nav.changelog", href: "../changelog/", optional: true },
    { key: "nav.playground", href: "../playground/" },
    { key: "nav.github", href: "https://github.com/play-rho/rho", optional: true },
  ],
  examples: [
    { key: "nav.guide", href: "../guide/" },
    { key: "nav.spec", href: "../spec/" },
    { key: "nav.interop", href: "../interop/", optional: true },
    { key: "nav.examples", href: "./", current: true },
    { key: "nav.std", href: "../std/", optional: true },
    { key: "nav.api", href: "../api/", optional: true },
    { key: "nav.bench", href: "../bench/", optional: true },
    { key: "nav.changelog", href: "../changelog/", optional: true },
    { key: "nav.playground", href: "../playground/" },
    { key: "nav.github", href: "https://github.com/play-rho/rho", optional: true },
  ],
  std: [
    { key: "nav.guide", href: "../guide/" },
    { key: "nav.spec", href: "../spec/" },
    { key: "nav.interop", href: "../interop/", optional: true },
    { key: "nav.examples", href: "../examples/" },
    { key: "nav.std", href: "../std/", optional: true, current: true },
    { key: "nav.api", href: "../api/", optional: true },
    { key: "nav.bench", href: "../bench/", optional: true },
    { key: "nav.changelog", href: "../changelog/", optional: true },
    { key: "nav.playground", href: "../playground/" },
    { key: "nav.github", href: "https://github.com/play-rho/rho", optional: true },
  ],
  api: [
    { key: "nav.guide", href: "../guide/" },
    { key: "nav.spec", href: "../spec/" },
    { key: "nav.interop", href: "../interop/", optional: true },
    { key: "nav.examples", href: "../examples/", optional: true },
    { key: "nav.std", href: "../std/", optional: true },
    { key: "nav.api", href: "./", optional: true, current: true },
    { key: "nav.bench", href: "../bench/", optional: true },
    { key: "nav.changelog", href: "../changelog/", optional: true },
    { key: "nav.playground", href: "../playground/" },
    { key: "nav.github", href: "https://github.com/play-rho/rho", optional: true },
  ],
  bench: [
    { key: "nav.guide", href: "../guide/" },
    { key: "nav.spec", href: "../spec/" },
    { key: "nav.interop", href: "../interop/", optional: true },
    { key: "nav.examples", href: "../examples/", optional: true },
    { key: "nav.std", href: "../std/", optional: true },
    { key: "nav.api", href: "../api/", optional: true },
    { key: "nav.bench", href: "./", optional: true, current: true },
    { key: "nav.changelog", href: "../changelog/", optional: true },
    { key: "nav.playground", href: "../playground/" },
    { key: "nav.github", href: "https://github.com/play-rho/rho", optional: true },
  ],
  changelog: [
    { key: "nav.guide", href: "../guide/" },
    { key: "nav.spec", href: "../spec/" },
    { key: "nav.interop", href: "../interop/", optional: true },
    { key: "nav.examples", href: "../examples/", optional: true },
    { key: "nav.std", href: "../std/", optional: true },
    { key: "nav.api", href: "../api/", optional: true },
    { key: "nav.bench", href: "../bench/", optional: true },
    { key: "nav.changelog", href: "./", current: true },
    { key: "nav.playground", href: "../playground/" },
    { key: "nav.github", href: "https://github.com/play-rho/rho", optional: true },
  ],
  playground: undefined,
};

/**
 * The relative prefix that reaches the site root from the page this
 * component renders on: `./` at the root, `../` one directory deep
 * (`guide/`), `../../` two (`spec/style/`). Only the brand and the footer
 * derive their hrefs from it; the nav links are authored per page.
 */
function depthPrefix(pathname: string): string {
  const segments = pathname.split("/").filter((segment) => segment !== "");
  return segments.length === 0 ? "./" : "../".repeat(segments.length);
}

/** The language switch: EN / 中文, aria-pressed on the active choice. */
function LangSwitch() {
  const { lang, t, setLang } = useI18n();
  return (
    <div className="lang-switch" role="group" aria-label={t("lang.switch.aria")} data-i18n-attr="aria-label:lang.switch.aria">
      <button
        type="button"
        className="lang-btn"
        data-lang-choice="en"
        aria-pressed={lang === "en" ? "true" : "false"}
        onClick={() => setLang("en")}
      >
        EN
      </button>
      <button
        type="button"
        className="lang-btn"
        data-lang-choice="zh"
        aria-pressed={lang === "zh" ? "true" : "false"}
        onClick={() => setLang("zh")}
      >
        中文
      </button>
    </div>
  );
}

/** The hamburger that opens the mobile drawer. */
function NavToggle({
  expanded,
  onToggle,
  toggleRef,
}: {
  expanded: boolean;
  onToggle: () => void;
  toggleRef: React.RefObject<HTMLButtonElement | null>;
}) {
  const { lang } = useI18n();
  return (
    <button
      ref={toggleRef}
      className="icon-btn nav-toggle"
      id="nav-toggle"
      type="button"
      aria-expanded={expanded ? "true" : "false"}
      aria-controls="site-nav"
      aria-label={chromeLabel("menu", lang)}
      onClick={onToggle}
    >
      <svg className="icon" viewBox="0 0 20 20" aria-hidden="true">
        <g stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <line x1="3" y1="5.5" x2="17" y2="5.5" />
          <line x1="3" y1="10" x2="17" y2="10" />
          <line x1="3" y1="14.5" x2="17" y2="14.5" />
        </g>
      </svg>
    </button>
  );
}

/**
 * The topbar. On the playground it renders the app's own controls (the
 * example select, the format/rename/download/run buttons and the status
 * line) as static shells — the playground engine, mounted by the page,
 * owns their state and options; React never touches their children after
 * the first render, so the engine's imperative updates stand. The program
 * input (stdin) is not here: it sits with the editor it feeds, in the
 * page's own fragment (src/playground/index.html).
 */
export function Topbar({ page }: { page: PageId }) {
  const { t } = useI18n();
  const location = useLocation();
  const prefix = depthPrefix(location.pathname);
  const links = NAV_LINKS[page];
  const [navOpen, setNavOpen] = useState(false);
  const toggleRef = useRef<HTMLButtonElement>(null);

  // Escape closes the drawer and hands focus back to the menu button,
  // wherever focus sits.
  useEffect(() => {
    if (!navOpen) return undefined;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        setNavOpen(false);
        toggleRef.current?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [navOpen]);

  const isPlayground = page === "playground";

  return (
    <header className={`topbar${navOpen ? " nav-open" : ""}`}>
      <div className={isPlayground ? "wrap pg-bar" : "wrap"}>
        <a className="brand" href={prefix}>
          <span className="glyph">ρ</span>rho
          {isPlayground ? undefined : <span className="tag">0.1</span>}
        </a>
        {isPlayground ? (
          <>
            <label className="visually-hidden" htmlFor="example" data-i18n="pg.example">
              Example program
            </label>
            <select className="select" id="example" aria-label={t("pg.example")} data-i18n-attr="aria-label:pg.example" />
            <span className="spacer" />
            <button className="btn" id="format" type="button" disabled title="Format the program (Alt+Shift+F)" data-i18n="pg.format" data-i18n-attr="title:pg.format.title">
              Format
            </button>
            <button className="btn" id="rename" type="button" disabled title="Rename the symbol at the caret (F2)" data-i18n="pg.rename" data-i18n-attr="title:pg.rename.title">
              Rename
            </button>
            <button className="btn" id="download" type="button" disabled data-i18n="pg.download">
              Download .wasm
            </button>
            <button className="btn btn-primary" id="run" type="button" data-i18n="pg.run">
              Run
            </button>
            <p className="pg-status" id="status" aria-live="polite" data-i18n="pg.status.loading">
              Loading the compiler…
            </p>
          </>
        ) : (
          <nav id="site-nav" aria-label={t("nav.sections")} data-i18n-attr="aria-label:nav.sections">
            {links?.map((link) => (
              <a
                key={link.key}
                href={link.href}
                className={link.optional ? "optional" : undefined}
                aria-current={link.current ? "page" : undefined}
                data-i18n={link.key}
                onClick={() => setNavOpen(false)}
              >
                {t(link.key)}
              </a>
            ))}
          </nav>
        )}
        <SearchButton />
        <ThemeToggle />
        <LangSwitch />
        {isPlayground ? undefined : (
          <NavToggle
            expanded={navOpen}
            onToggle={() => setNavOpen((open) => !open)}
            toggleRef={toggleRef}
          />
        )}
      </div>
    </header>
  );
}

/** The footer: license line and project links. The playground has none. */
export function Footer() {
  const { t } = useI18n();
  const location = useLocation();
  const prefix = depthPrefix(location.pathname);
  return (
    <footer>
      <div className="wrap">
        <span data-i18n="footer.license">{t("footer.license")}</span>
        <nav aria-label={t("footer.links")} data-i18n-attr="aria-label:footer.links">
          <a href="https://github.com/play-rho/rho">GitHub</a>
          <a href={`${prefix}changelog/`} data-i18n="footer.changelog">
            {t("footer.changelog")}
          </a>
          <a href={`${prefix}spec/`} data-i18n="footer.overview">
            {t("footer.overview")}
          </a>
        </nav>
      </div>
    </footer>
  );
}
