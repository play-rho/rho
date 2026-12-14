/**
 * The React face of the site's i18n, on top of src/assets/i18n.ts.
 *
 * The language state lives in a context; React-rendered chrome (topbar,
 * footer, search, theme) re-renders from it through useI18n, and the
 * provider's effect applies the language to the whole document the way the
 * old applyLang did: `<html data-lang>` / `<html lang>`, every
 * `data-i18n` / `data-i18n-html` / `data-i18n-attr` element (the pages'
 * raw bodies are prerendered HTML carried by the route components, so
 * their translatable elements are swapped in place — one URL, both
 * languages, exactly as before), and `<title>` through the page's
 * registered title key. The page engines' dynamic panels keep re-rendering
 * through the legacy onLangChange listeners.
 *
 * The prerendered HTML always ships English; hydration starts there, and
 * the provider's first effect applies the visitor's saved choice. The boot
 * script (app/boot.ts) has already set `<html data-lang>` before first
 * paint, so only text follows.
 */

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  applyLang,
  initialLang,
  LANG_STORAGE_KEY,
  registeredPageTitle,
  t,
  tf,
  type Lang,
} from "../../src/assets/i18n";

interface I18nContextValue {
  /** The language the chrome is showing right now. */
  lang: Lang;
  /** One string in the current language; unknown keys fall back to English. */
  t: (key: string) => string;
  /** One string with `{name}` placeholders filled in. */
  tf: (key: string, args: Record<string, string | number>) => string;
  /** Switch the site's language and remember the choice. */
  setLang: (lang: Lang) => void;
}

const I18nContext = createContext<I18nContextValue | undefined>(undefined);

function saveLang(lang: Lang): void {
  try {
    localStorage.setItem(LANG_STORAGE_KEY, lang);
  } catch {
    // Without storage the choice still applies, just for this page view.
  }
}

export function I18nProvider({ children }: { children: ReactNode }) {
  // English at first render (hydration must match the prerendered HTML);
  // the first effect swaps in the saved or browser-derived choice.
  const [lang, setLangState] = useState<Lang>("en");

  useEffect(() => {
    const saved = initialLang();
    if (saved !== "en") setLangState(saved);
  }, []);

  useEffect(() => {
    applyLang(lang);
    const titleKey = registeredPageTitle();
    if (titleKey !== undefined) document.title = t(titleKey, lang);
  }, [lang]);

  const value = useMemo<I18nContextValue>(
    () => ({
      lang,
      t: (key: string) => t(key, lang),
      tf: (key: string, args: Record<string, string | number>) => tf(key, args, lang),
      setLang: (next: Lang) => {
        saveLang(next);
        setLangState(next);
      },
    }),
    [lang],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

/** The i18n context of the page this component renders in. */
export function useI18n(): I18nContextValue {
  const value = useContext(I18nContext);
  if (value === undefined) {
    throw new Error("useI18n must run under I18nProvider");
  }
  return value;
}
