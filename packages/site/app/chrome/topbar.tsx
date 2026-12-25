/**
 * The site's shared chrome: the topbar (brand, nav, search, theme, language
 * switch, mobile drawer) and the footer, one React component set on every
 * page. The markup and classes are the ones the hand-rolled pages shipped —
 * same ids, same data-i18n attributes, same visual design — so the
 * stylesheet and the site tests read them exactly as before.
 *
 * The nav is one chrome-level data structure (NAV_ITEMS): the rewrite
 * plan's five destinations + repo, identical on every page. Two of them
 * are disclosure groups (Docs: the hub section's seventeen pages; Lib: the
 * reference's four), three are direct links (Playground, Changelog,
 * the external Repo). Desktop, a group is a disclosure button whose
 * dropdown panel lists its pages (hover or click opens, one panel at a
 * time, Escape or an outside interaction closes); the group holding the
 * current page is marked, and the page's own link keeps aria-current.
 * At phone width the same structure folds into the drawer: groups become
 * collapsible rows, links plain rows, and opening the drawer pre-expands
 * the current page's group.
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
  | "docs"
  | "docs-start"
  | "docs-guide"
  | "docs-errors"
  | "docs-modules"
  | "docs-interop"
  | "docs-publishing"
  | "docs-cli"
  | "docs-perf"
  | "docs-faq"
  | "docs-glossary"
  | "docs-migration"
  | "docs-cookbook"
  | "docs-cheatsheet"
  | "docs-spec"
  | "docs-spec-style"
  | "docs-spec-abi"
  | "docs-examples"
  | "std"
  | "std-unit"
  | "libs"
  | "libs-unit"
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
  kind: "group";
  id: string;
  labelKey: string;
  entries: NavEntry[];
}

/** One top-bar destination that is a link in its own right. */
interface NavLink {
  kind: "link";
  key: string;
  path: string;
  external?: boolean;
}

/** The top bar's items, in order: groups open dropdowns, links navigate. */
type NavItem = NavGroup | NavLink;

/**
 * The site's one navigation, chrome-level, in the rewrite plan's five
 * destinations + repo form: Docs opens the hub section's dropdown (start,
 * guide, errors, modules, interop, publishing, cli, perf, faq, glossary,
 * migration, cookbook, cheatsheet, spec, style, abi, examples), Playground
 * and Changelog are direct links, Lib opens the reference dropdown (std,
 * api, bench), Repo is the external GitHub link. Members and order are
 * identical on every page (the site tests pin both).
 */
const NAV_ITEMS: NavItem[] = [
  {
    kind: "group",
    id: "docs",
    labelKey: "nav.group.docs",
    entries: [
      { key: "nav.start", path: "docs/start/" },
      { key: "nav.guide", path: "docs/guide/" },
      { key: "nav.errors", path: "docs/errors/" },
      { key: "nav.modules", path: "docs/modules/" },
      { key: "nav.interop", path: "docs/interop/" },
      { key: "nav.publishing", path: "docs/publishing/" },
      { key: "nav.cli", path: "docs/cli/" },
      { key: "nav.perf", path: "docs/perf/" },
      { key: "nav.faq", path: "docs/faq/" },
      { key: "nav.glossary", path: "docs/glossary/" },
      { key: "nav.migration", path: "docs/migration/" },
      { key: "nav.cookbook", path: "docs/cookbook/" },
      { key: "nav.cheatsheet", path: "docs/cheatsheet/" },
      { key: "nav.spec", path: "docs/spec/" },
      { key: "nav.style", path: "docs/spec/style/" },
      { key: "nav.abi", path: "docs/spec/abi/" },
      { key: "nav.examples", path: "docs/examples/" },
    ],
  },
  { kind: "link", key: "nav.playground", path: "playground/" },
  {
    kind: "group",
    id: "lib",
    labelKey: "nav.group.lib",
    entries: [
      { key: "nav.std", path: "std/" },
      { key: "nav.libs", path: "libs/" },
      { key: "nav.api", path: "api/" },
      { key: "nav.bench", path: "bench/" },
    ],
  },
  { kind: "link", key: "nav.changelog", path: "changelog/" },
  { kind: "link", key: "nav.github", path: "https://github.com/play-rho/rho", external: true },
];

/** The nav groups (the disclosure items), in the top bar's order. */
const NAV_GROUPS: NavGroup[] = NAV_ITEMS.filter((item): item is NavGroup => item.kind === "group");

/**
 * The nav key each page marks current (the style guide is the docs hub's
 * own page and marks Style; a unit's generated page is the std reference's
 * companion and marks Std; the /spec alias renders the same route module
 * as /docs/spec and marks Spec like its canonical URL). The landing and
 * the playground mark nothing.
 */
const CURRENT_KEY: Record<PageId, string | undefined> = {
  landing: undefined,
  playground: undefined,
  docs: undefined,
  "docs-start": "nav.start",
  "docs-guide": "nav.guide",
  "docs-errors": "nav.errors",
  "docs-modules": "nav.modules",
  "docs-interop": "nav.interop",
  "docs-publishing": "nav.publishing",
  "docs-cli": "nav.cli",
  "docs-perf": "nav.perf",
  "docs-faq": "nav.faq",
  "docs-glossary": "nav.glossary",
  "docs-migration": "nav.migration",
  "docs-cookbook": "nav.cookbook",
  "docs-cheatsheet": "nav.cheatsheet",
  "docs-spec": "nav.spec",
  "docs-spec-style": "nav.style",
  "docs-spec-abi": "nav.abi",
  "docs-examples": "nav.examples",
  std: "nav.std",
  "std-unit": "nav.std",
  libs: "nav.libs",
  "libs-unit": "nav.libs",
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
 * The topbar. On the playground it carries only the brand and the shared
 * tools (search, theme, language): every control the page drives — the
 * example picker, the format/rename/download/run buttons, the status line
 * and the program input — lives in the page's own fragment
 * (src/playground/index.html), below the code it acts on. The playground
 * engine, mounted by the page, owns those nodes from the mount on.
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
      <div className="wrap">
        <a className="brand" href={prefix}>
          <span className="glyph">ρ</span>rho
          {isPlayground ? undefined : <span className="tag">{SITE_VERSION_TAG}</span>}
        </a>
        {isPlayground ? undefined : (
          <nav id="site-nav" aria-label={t("nav.sections")} data-i18n-attr="aria-label:nav.sections">
            {NAV_ITEMS.map((item) => {
              if (item.kind === "link") {
                // A direct destination: plain row in the drawer, plain link
                // in the top bar (no panel to open, one Tab stop).
                return (
                  <a
                    key={item.key}
                    className={`nav-link${item.external ? " nav-link-ext" : ""}`}
                    href={item.external ? item.path : `${prefix}${item.path}`}
                    aria-current={item.key === currentKey ? "page" : undefined}
                    data-i18n={item.key}
                    onClick={() => {
                      setOpenGroup(null);
                      setDrawerOpenGroups([]);
                      setNavOpen(false);
                    }}
                  >
                    {t(item.key)}
                  </a>
                );
              }
              const open = panelOpen(item.id);
              const isCurrent = currentGroupId === item.id;
              return (
                <div
                  key={item.id}
                  className={`nav-group${open ? " open" : ""}${isCurrent ? " current" : ""}`}
                  data-nav-group={item.id}
                  onPointerEnter={() => {
                    if (!navOpen && hoverDevice()) setOpenGroup(item.id);
                  }}
                  onPointerLeave={() => {
                    if (!navOpen && hoverDevice()) setOpenGroup((id) => (id === item.id ? null : id));
                  }}
                >
                  <button
                    type="button"
                    className="nav-group-btn"
                    aria-expanded={open ? "true" : "false"}
                    aria-controls={`nav-panel-${item.id}`}
                    data-i18n={item.labelKey}
                    onClick={() => {
                      if (navOpen) {
                        // Drawer row: groups expand independently.
                        setDrawerOpenGroups((ids) =>
                          ids.includes(item.id) ? ids.filter((id) => id !== item.id) : [...ids, item.id],
                        );
                      } else {
                        setOpenGroup((id) => (id === item.id ? null : item.id));
                      }
                    }}
                  >
                    {t(item.labelKey)}
                  </button>
                  <div className="nav-panel" id={`nav-panel-${item.id}`}>
                    {item.entries.map((entry) => (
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
          <a href={`${prefix}docs/spec/`} data-i18n="footer.overview">
            {t("footer.overview")}
          </a>
          <a href={`${prefix}docs/`} data-i18n="footer.docs">
            {t("footer.docs")}
          </a>
        </nav>
      </div>
    </footer>
  );
}
