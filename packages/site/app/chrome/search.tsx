/**
 * The site search, ported from the old chrome.ts into React: the Cmd+K
 * (Ctrl+K) dialog, the build-time index fetch, the substring ranking and
 * the keyboard contract — ↑↓ choose, enter opens, esc closes — unchanged.
 *
 * The index (`search-index.json`) is the pages' own text, read back at
 * build time by postprocess.mjs; the dialog fetches it on first use,
 * relative to this module's own chunk URL (`../search-index.json`), so it
 * resolves to the site root whatever path the site is published under.
 */

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { chromeLabel } from "./labels";
import { useI18n } from "./i18n";

type SearchEntry = { t: string; u: string; p: string; x?: string };

/** The site root, from this module's own URL: `assets/…` sits one level under it. */
const SITE_ROOT = new URL("../", import.meta.url);
const INDEX_URL = new URL("../search-index.json", import.meta.url);

let index: SearchEntry[] | undefined;
let indexPromise: Promise<SearchEntry[]> | undefined;

function loadIndex(): Promise<SearchEntry[]> {
  if (index !== undefined) return Promise.resolve(index);
  if (indexPromise === undefined) {
    indexPromise = fetch(INDEX_URL)
      .then((response) => {
        if (!response.ok) {
          throw Object.assign(new Error(`index ${response.status}`), { status: response.status });
        }
        return response.json() as Promise<SearchEntry[]>;
      })
      .then((entries) => {
        index = entries;
        return entries;
      })
      .catch((error: unknown) => {
        indexPromise = undefined;
        throw error;
      });
  }
  return indexPromise;
}

/** Case-insensitive substring match over title, snippet and section id. */
function matches(entry: SearchEntry, query: string): boolean {
  return `${entry.t}\n${entry.x ?? ""}\n${entry.u}`.toLowerCase().includes(query);
}

/**
 * Rank the matching entries so the item a query NAMES lands first: an
 * exact title match (searching "fixed" lands on std/fmt's `fixed` fn, not
 * the first page whose prose contains the word), then a title that starts
 * with the query, then everything else — each group in the index's own
 * order (a stable sort never reorders equals).
 */
function ranked(entries: SearchEntry[], query: string): SearchEntry[] {
  const exact: SearchEntry[] = [];
  const prefix: SearchEntry[] = [];
  const rest: SearchEntry[] = [];
  for (const entry of entries) {
    const title = entry.t.toLowerCase();
    if (title === query) exact.push(entry);
    else if (title.startsWith(query)) prefix.push(entry);
    else rest.push(entry);
  }
  return [...exact, ...prefix, ...rest];
}

function openEntryUrl(entry: SearchEntry): string {
  return new URL(entry.u, SITE_ROOT).toString();
}

interface SearchContextValue {
  openSearch: () => void;
}

const SearchContext = createContext<SearchContextValue | undefined>(undefined);

/**
 * Provides the dialog for every page (the topbar's search button and the
 * Cmd+K chord both open it) and owns the document-level key handling.
 */
export function SearchProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((current) => !current);
      } else if (event.key === "Escape") {
        // Native modal Escape closes the dialog on its own (the onClose
        // handler syncs state); this explicit branch keeps the same
        // contract when the event is synthesized (tests, assistive
        // tooling) and never reaches the browser UI layer.
        setOpen((current) => (current ? false : current));
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const value = useMemo<SearchContextValue>(() => ({ openSearch: () => setOpen(true) }), []);

  return (
    <SearchContext.Provider value={value}>
      {children}
      <SearchDialog open={open} close={() => setOpen(false)} />
    </SearchContext.Provider>
  );
}

/** The topbar's magnifier button. */
export function SearchButton() {
  const { lang } = useI18n();
  const search = useContext(SearchContext);
  if (search === undefined) throw new Error("SearchButton must run under SearchProvider");
  return (
    <button
      className="icon-btn"
      id="search-open"
      type="button"
      aria-label={chromeLabel("search", lang)}
      aria-keyshortcuts="Control+K Meta+K"
      onClick={search.openSearch}
    >
      <svg className="icon" viewBox="0 0 20 20" aria-hidden="true">
        <circle cx="9" cy="9" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.8" />
        <line x1="13" y1="13" x2="17" y2="17" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
    </button>
  );
}

/** The dialog and its list, rendered per query state. */
function SearchDialog({ open, close }: { open: boolean; close: () => void }) {
  const { lang } = useI18n();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const [entries, setEntries] = useState<SearchEntry[] | undefined>(index);
  const [errorStatus, setErrorStatus] = useState<number | undefined>(undefined);

  // Load the index when the dialog is first used; a visitor typing while
  // it loads sees the results arrive, exactly like the old render loop.
  useEffect(() => {
    if (!open || entries !== undefined) return;
    let alive = true;
    void loadIndex().then(
      (loaded) => {
        if (alive) setEntries(loaded);
      },
      (problem: unknown) => {
        if (alive) {
          setErrorStatus(typeof (problem as { status?: unknown })?.status === "number"
            ? (problem as { status: number }).status
            : 0);
        }
      },
    );
    return () => {
      alive = false;
    };
  }, [open, entries]);

  // The showModal/close contract, driven by one piece of state.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) return;
    if (open && !dialog.open) {
      setQuery("");
      setSelected(0);
      setErrorStatus(undefined);
      if (inputRef.current !== null) inputRef.current.value = "";
      dialog.showModal();
      inputRef.current?.focus();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  // The active row scrolls into view when the selection moves.
  useEffect(() => {
    const active = listRef.current?.children[selected] as HTMLElement | undefined;
    active?.scrollIntoView({ block: "nearest" });
    inputRef.current?.setAttribute("aria-activedescendant", `search-option-${selected}`);
  }, [selected, query, entries]);

  // The query field is uncontrolled and wired with a native input listener:
  // typing fires input events either way, and the field keeps working when
  // a test (or an extension) sets its value programmatically — React's
  // controlled-input change dedupe would swallow exactly that.
  useEffect(() => {
    const input = inputRef.current;
    if (input === null) return undefined;
    const onInput = (): void => {
      setQuery(input.value);
      setSelected(0);
    };
    input.addEventListener("input", onInput);
    return () => input.removeEventListener("input", onInput);
  }, []);

  const label = (name: string) => chromeLabel(name, lang);

  const results = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    if (trimmed === "" || entries === undefined) return [];
    return ranked(entries.filter((entry) => matches(entry, trimmed)), trimmed).slice(0, 20);
  }, [query, entries]);

  const status =
    query.trim() === ""
      ? label("emptyQuery")
      : errorStatus !== undefined
        ? label("indexError").replace("{status}", errorStatus === 0 ? "network" : String(errorStatus))
        : results.length === 0
          ? label("noResults")
          : `${results.length} ${label("results")}`;

  const onInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === "ArrowDown" && results.length > 0) {
      event.preventDefault();
      setSelected((current) => Math.min(current + 1, results.length - 1));
    } else if (event.key === "ArrowUp" && results.length > 0) {
      event.preventDefault();
      setSelected((current) => Math.max(current - 1, 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      const picked = results[selected];
      if (picked !== undefined) {
        close();
        window.location.href = openEntryUrl(picked);
      }
    }
  };

  const pick = (entry: SearchEntry): void => {
    close();
    window.location.href = openEntryUrl(entry);
  };

  return (
    <dialog
      ref={dialogRef}
      className="search-dialog"
      aria-label={label("search")}
      onClose={close}
    >
      <div className="search-bar">
        <input
          ref={inputRef}
          type="search"
          className="search-input"
          placeholder={label("query")}
          aria-label={label("search")}
          autoComplete="off"
          spellCheck={false}
          onKeyDown={onInputKeyDown}
        />
      </div>
      <p className="search-status">{status}</p>
      <ul ref={listRef} className="search-results" role="listbox">
        {results.map((entry, at) => (
          <li
            key={`${entry.u}-${at}`}
            role="option"
            id={`search-option-${at}`}
            className={`search-result${at === selected ? " is-active" : ""}`}
            aria-selected={at === selected ? "true" : "false"}
            data-url={entry.u}
            onClick={() => pick(entry)}
          >
            <span className="search-page">{entry.p}</span>
            <span className="search-title">{entry.t}</span>
            <span className="search-snippet">{entry.x ?? ""}</span>
          </li>
        ))}
      </ul>
      <p className="search-hint">{label("hint")}</p>
    </dialog>
  );
}
