/**
 * The site's shared chrome: the topbar (brand, nav, search, theme, language
 * switch, mobile drawer) and the footer, one React component set on every
 * page. The markup and classes are the ones the hand-rolled pages shipped —
 * same ids, same data-i18n attributes, same visual design — so the
 * stylesheet and the site tests read them exactly as before.
 *
 * The nav is one chrome-level data structure (NAV_GROUPS): four stable
 * categories whose membership is identical on every page, replacing the
 * per-page link lists each page used to author by hand. Desktop, a group
 * is a disclosure button whose dropdown panel lists its pages (hover or
 * click opens, one panel at a time, Escape or an outside interaction
 * closes); the group holding the current page is marked, and the page's
 * own link keeps aria-current. At phone width the same structure folds
 * into the drawer: each group becomes a collapsible row, and opening the
 * drawer pre-expands the current page's group.
 *
 * The drawer is React state: it toggles the `nav-open` class on the
 * topbar, Escape closes it and hands focus back to the menu button, and
 * choosing a link closes it. Navigation is full-page (plain `<a>`): the
 * pages carry engines, so the site behaves like the multi-page site it
 * is — the router's job is the route table, the prerender and per-route
 * chunks.
 */

import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router";
import { chromeLabel } from "./labels";
import { useI18n } from "./i18n";
import { SearchButton } from "./search";
import { ThemeToggle } from "./theme";
import { SITE_VERSION_TAG } from "../data/generated/site-version";

export type PageId =
  | "landing"
  | "playground"
  | "guide"
  | "spec"
  | "spec-style"
  | "interop"
  | "examples"
  | "std"
  | "std-unit"
  | "api"
  | "bench"
  | "changelog";

/** One page (or external site) inside a nav group. */
interface NavEntry {
  /** The copy key naming the page (SHARED_COPY, EN + zh). */
  key: string;
  /** The page's path from the site root; external URLs ride as written. */
  path: string;
  external?: boolean;
}

/** One stable nav category: a label and the pages it holds. */
interface NavGroup {
  id: string;
  labelKey: string;
  entries: NavEntry[];
}

/**
 * The site's one navigation, chrome-level: four stable categories whose
 * members and order are identical on every page (the site tests pin both).
 * 学习 Learn teaches the language; 参考 Reference carries the generated
 * references; 生态 Ecosystem is where the language runs; 项目 Project is
 * the repository itself.
 */
const NAV_GROUPS: NavGroup[] = [
  {
    id: "learn",
    labelKey: "nav.group.learn",
    entries: [
      { key: "nav.guide", path: "guide/" },
      { key: "nav.spec", path: "spec/" },
      { key: "nav.examples", path: "examples/" },
    ],
  },
  {
    id: "reference",
    labelKey: "nav.group.reference",
    entries: [
      { key: "nav.std", path: "std/" },
      { key: "nav.api", path: "api/" },
      { key: "nav.bench", path: "bench/" },
    ],
  },
  {
    id: "ecosystem",
    labelKey: "nav.group.ecosystem",
    entries: [
      { key: "nav.interop", path: "interop/" },
      { key: "nav.playground", path: "playground/" },
    ],
  },
  {
    id: "project",
    labelKey: "nav.group.project",
    entries: [
      { key: "nav.changelog", path: "changelog/" },
      { key: "nav.github", path: "https://github.com/play-rho/rho", external: true },
    ],
  },
];

/**
 * The nav key each page marks current (the style guide is the spec's own
 * companion route and marks Spec, exactly as the per-page lists did; a
 * unit's generated page is the std reference's companion and marks Std).
 * The landing and the playground mark nothing.
 */
const CURRENT_KEY: Record<PageId, string | undefined> = {
  landing: undefined,
  playground: undefined,
  guide: "nav.guide",
  spec: "nav.spec",
  "spec-style": "nav.spec",
  interop: "nav.interop",
  examples: "nav.examples",
  std: "nav.std",
  "std-unit": "nav.std",
  api: "nav.api",
  bench: "nav.bench",
  changelog: "nav.changelog",
};

/**
 * The relative prefix that reaches the site root from the page this
 * component renders on: `./` at the root, `../` one directory deep
 * (`guide/`), `../../` two (`spec/style/`). The brand, the footer and the
 * grouped nav's links derive their hrefs from it — the one place depth is
 * handled, instead of each page authoring its own relative paths.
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

/** True when the device has a real hover pointer: only there does a
    pointer entering a group open its panel (a touch tap also fires
    pointerenter, and must not). */
function hoverDevice(): boolean {
  return typeof window !== "undefined" && !!window.matchMedia?.("(hover: hover) and (pointer: fine)").matches;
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
  const [navOpen, setNavOpen] = useState(false);
  // The dropdown state (desktop): one panel at a time, menubar-style.
  const [openGroup, setOpenGroup] = useState<string | null>(null);
  // The drawer's expanded groups (phone): independent collapsible rows.
  const [drawerOpenGroups, setDrawerOpenGroups] = useState<string[]>([]);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const currentKey = CURRENT_KEY[page];
  const currentGroupId =
    NAV_GROUPS.find((group) => group.entries.some((entry) => entry.key === currentKey))?.id ?? null;
  const panelOpen = (id: string): boolean =>
    navOpen ? drawerOpenGroups.includes(id) : openGroup === id;

  // Escape closes whatever the chrome has open: the drawer (focus back to
  // the menu button) or an open dropdown panel (focus back to its group
  // button) — wherever focus sits.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      if (navOpen) {
        setNavOpen(false);
        setDrawerOpenGroups([]);
        toggleRef.current?.focus();
      } else if (openGroup !== null) {
        setOpenGroup(null);
        document
          .querySelector<HTMLButtonElement>(`.nav-group[data-nav-group="${openGroup}"] > .nav-group-btn`)
          ?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [navOpen, openGroup]);

  // A press or a focus landing outside the open dropdown closes it:
  // clicking elsewhere, tabbing past the panel's last link, moving into
  // the page. (The drawer's groups need no outside rule — the rows toggle
  // explicitly.)
  useEffect(() => {
    if (navOpen || openGroup === null) return undefined;
    const outside = (event: Event): void => {
      const target = event.target instanceof Element ? event.target : null;
      if (target === null || target.closest(`.nav-group[data-nav-group="${openGroup}"]`) === null) {
        setOpenGroup(null);
      }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [navOpen, openGroup]);

  const isPlayground = page === "playground";

  return (
    <header className={`topbar${navOpen ? " nav-open" : ""}`}>
      <div className={isPlayground ? "wrap pg-bar" : "wrap"}>
        <a className="brand" href={prefix}>
          <span className="glyph">ρ</span>rho
          {isPlayground ? undefined : <span className="tag">{SITE_VERSION_TAG}</span>}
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
            {NAV_GROUPS.map((group) => {
              const open = panelOpen(group.id);
              const isCurrent = currentGroupId === group.id;
              return (
                <div
                  key={group.id}
                  className={`nav-group${open ? " open" : ""}${isCurrent ? " current" : ""}`}
                  data-nav-group={group.id}
                  onPointerEnter={() => {
                    if (!navOpen && hoverDevice()) setOpenGroup(group.id);
                  }}
                  onPointerLeave={() => {
                    if (!navOpen && hoverDevice()) setOpenGroup((id) => (id === group.id ? null : id));
                  }}
                >
                  <button
                    type="button"
                    className="nav-group-btn"
                    aria-expanded={open ? "true" : "false"}
                    aria-controls={`nav-panel-${group.id}`}
                    data-i18n={group.labelKey}
                    onClick={() => {
                      if (navOpen) {
                        // Drawer row: groups expand independently.
                        setDrawerOpenGroups((ids) =>
                          ids.includes(group.id) ? ids.filter((id) => id !== group.id) : [...ids, group.id],
                        );
                      } else {
                        setOpenGroup((id) => (id === group.id ? null : group.id));
                      }
                    }}
                  >
                    {t(group.labelKey)}
                  </button>
                  <div className="nav-panel" id={`nav-panel-${group.id}`}>
                    {group.entries.map((entry) => (
                      <a
                        key={entry.key}
                        href={entry.external ? entry.path : `${prefix}${entry.path}`}
                        aria-current={entry.key === currentKey ? "page" : undefined}
                        data-i18n={entry.key}
                        onClick={() => {
                          setOpenGroup(null);
                          setDrawerOpenGroups([]);
                          setNavOpen(false);
                        }}
                      >
                        {t(entry.key)}
                      </a>
                    ))}
                  </div>
                </div>
              );
            })}
          </nav>
        )}
        <SearchButton />
        <ThemeToggle />
        <LangSwitch />
        {isPlayground ? undefined : (
          <NavToggle
            expanded={navOpen}
            onToggle={() => {
              // Opening the drawer pre-expands the current page's group (the
              // visitor's likeliest destination); closing collapses again.
              const next = !navOpen;
              setNavOpen(next);
              setOpenGroup(null);
              setDrawerOpenGroups(next && currentGroupId !== null ? [currentGroupId] : []);
            }}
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
