/**
 * The theme toggle, ported from the old chrome.ts: dark is the site's
 * default; the visitor's explicit choice rides in `<html data-theme>` —
 * set before the stylesheet applies by the boot script — and persists in
 * localStorage. Without a choice the page follows the OS preference.
 */

import { useState } from "react";
import { chromeLabel } from "./labels";
import { useI18n } from "./i18n";

const THEME_KEY = "rho.theme";

/** The scheme the page is showing right now: the explicit choice, else the OS. */
function currentScheme(): "light" | "dark" {
  // Prerendering runs in Node: no document, dark default (the prerendered
  // HTML ships the dark scheme's aria state, as the old static pages did).
  if (typeof window === "undefined" || window.matchMedia === undefined) return "dark";
  const theme = document.documentElement.dataset.theme;
  if (theme === "light" || theme === "dark") return theme;
  return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

export function ThemeToggle() {
  const { lang } = useI18n();
  // Prerender and hydration start from the same dark default; the OS
  // preference may differ at hydration, so the attribute drift is
  // suppressed — the first visitor interaction re-syncs everything.
  const [dark, setDark] = useState<boolean>(() => currentScheme() === "dark");

  const toggle = (): void => {
    const next = dark ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      // Without storage the choice still applies, just for this page view.
    }
    setDark(next === "dark");
  };

  return (
    <button
      className="icon-btn theme-btn"
      id="theme-toggle"
      type="button"
      aria-pressed={dark ? "true" : "false"}
      aria-label={chromeLabel(dark ? "themeToLight" : "themeToDark", lang)}
      onClick={toggle}
      suppressHydrationWarning
    >
      <svg className="icon icon-sun" viewBox="0 0 20 20" aria-hidden="true">
        <circle cx="10" cy="10" r="3.4" fill="none" stroke="currentColor" strokeWidth="1.7" />
        <g stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
          <line x1="10" y1="1.6" x2="10" y2="3.6" />
          <line x1="10" y1="16.4" x2="10" y2="18.4" />
          <line x1="1.6" y1="10" x2="3.6" y2="10" />
          <line x1="16.4" y1="10" x2="18.4" y2="10" />
          <line x1="4" y1="4" x2="5.4" y2="5.4" />
          <line x1="14.6" y1="14.6" x2="16" y2="16" />
          <line x1="4" y1="16" x2="5.4" y2="14.6" />
          <line x1="14.6" y1="5.4" x2="16" y2="4" />
        </g>
      </svg>
      <svg className="icon icon-moon" viewBox="0 0 20 20" aria-hidden="true">
        <path
          d="M16.7 12.6 A6.8 6.8 0 1 1 7.4 3.3 A5.4 5.4 0 0 0 16.7 12.6 Z"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinejoin="round"
        />
      </svg>
    </button>
  );
}
