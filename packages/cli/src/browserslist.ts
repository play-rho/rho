/**
 * Browserslist auto-config for the wasm feature gates — the mapping the
 * build integrations apply when the user has NOT configured the compile
 * features explicitly: read the project's browserslist config (a
 * `.browserslistrc` file or the `browserslist` field of a package.json,
 * found by walking up from the project root — plain fs reads, this module
 * is Node-only build-side code) and map it onto the feature gates that
 * have a deployment answer. The vite and webpack plugins both run this
 * mapping; explicit configuration always wins over it.
 *
 * This is NOT a browserslist implementation. There is no caniuse data, no
 * usage statistics, no full query grammar: the module answers ONE question
 * — "can every selected engine compile wasm SIMD?" — over the common
 * subset of queries, with a conservative law:
 *
 * - a query that provably selects SIMD-capable engines votes CAPABLE;
 * - a query that provably selects engines below the cutoffs, or that the
 *   module cannot prove either way (usage percentages, unbounded
 *   complements), votes MIXED — and one MIXED query disables SIMD;
 * - a query the parser does not understand at all is an ERROR, named
 *   honestly, so a typo never silently changes the compiled output.
 *
 * The version cutoffs are the fixed-width SIMD proposal's real availability
 * numbers: Chrome and Edge 91 (May 2021), Opera 77, Firefox 89 (June 2021),
 * Safari and iOS 16.4 (March 2023), Samsung Internet 16, Opera Mobile 80,
 * and the V8 9.1 runtimes — Node 16.4 and Deno 1.9 — which is the same
 * engine generation Chrome 91 shipped (V8 turned fixed-width SIMD on by
 * default in 9.1). Android WebView and the Android shells track Chromium;
 * IE, Opera Mini, Blackberry and KaiOS never shipped it. The `last N
 * versions` thresholds are pinned to a December 2026 reading of those
 * lines: they are deliberately tight, so an aggressive `last N versions`
 * votes MIXED instead of claiming capability the data cannot prove.
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

/** One browser family's first wasm-SIMD version, per the caniuse table. */
interface Family {
  /** The lowest version (in the family's own version scheme) with wasm SIMD. */
  cutoff: number;
  /** The human name the INFO log and errors spell. */
  label: string;
  /** How far back `last N <browser> versions` may reach and stay provably capable. */
  lastMax: number;
}

/**
 * The SIMD-capable families, keyed by their browserslist names (plus the
 * common aliases handled in `normalizeFamily`). A family absent here — and
 * not aliased — is treated as never capable (its every version votes MIXED),
 * which is the honest reading for the shells whose Chromium baseline is
 * unknown to this module.
 */
const SIMD_FAMILIES: Readonly<Record<string, Family>> = {
  chrome: { cutoff: 91, label: "Chrome 91", lastMax: 40 },
  edge: { cutoff: 91, label: "Edge 91", lastMax: 40 },
  opera: { cutoff: 77, label: "Opera 77", lastMax: 40 },
  firefox: { cutoff: 89, label: "Firefox 89", lastMax: 40 },
  safari: { cutoff: 16.4, label: "Safari 16.4", lastMax: 8 },
  ios_saf: { cutoff: 16.4, label: "iOS Safari 16.4", lastMax: 8 },
  op_mob: { cutoff: 80, label: "Opera Mobile 80", lastMax: 12 },
  samsung: { cutoff: 16, label: "Samsung Internet 16", lastMax: 12 },
  // The Android system WebView has been evergreen Chromium for years (its
  // caniuse row reports no usable history); the mapping pins it to the
  // Chromium cutoff.
  android: { cutoff: 91, label: "Android WebView 91", lastMax: 40 },
  and_chr: { cutoff: 91, label: "Chrome for Android 91", lastMax: 40 },
  and_ff: { cutoff: 89, label: "Firefox for Android 89", lastMax: 40 },
  electron: { cutoff: 13, label: "Electron 13 (Chromium 91)", lastMax: 20 },
  node: { cutoff: 16.4, label: "Node.js 16.4", lastMax: 8 },
  deno: { cutoff: 1.9, label: "Deno 1.9", lastMax: 12 },
  ie: { cutoff: Number.POSITIVE_INFINITY, label: "IE (never shipped wasm SIMD)", lastMax: 0 },
  op_mini: { cutoff: Number.POSITIVE_INFINITY, label: "Opera Mini (never shipped wasm SIMD)", lastMax: 0 },
  bb: { cutoff: Number.POSITIVE_INFINITY, label: "Blackberry (never shipped wasm SIMD)", lastMax: 0 },
  kaios: { cutoff: Number.POSITIVE_INFINITY, label: "KaiOS (never shipped wasm SIMD)", lastMax: 0 },
};

/** Browserslist's alias spellings this module normalizes. */
const FAMILY_ALIASES: Readonly<Record<string, string>> = {
  ios: "ios_saf",
  safari_ios: "ios_saf",
  ios_safari: "ios_saf",
  chromeandroid: "and_chr",
  chrome_android: "and_chr",
  chromeforandroid: "and_chr",
  firefoxandroid: "and_ff",
  firefox_android: "and_ff",
  firefoxforandroid: "and_ff",
  operaandroid: "op_mob",
  operamobile: "op_mob",
  opera_mobile: "op_mob",
  blackberry: "bb",
};

/** How far back `last N versions` (every browser line) may reach. */
const LAST_VERSIONS_ALL_MAX = 8;

/** A found browserslist config: the queries and where they came from. */
export interface BrowserslistSource {
  queries: string[];
  /** The file the config came from, for the INFO log. */
  source: string;
}

/**
 * Find the project's browserslist config, browserslist-style: walk up from
 * `root`, and at each directory prefer the package.json `browserslist`
 * field over a `.browserslistrc` file (the same order browserslist
 * documents). The `BROWSERSLIST`/`BROWSERSLIST_CONFIG` environment
 * variables are not honored here — a build pipeline that needs them can
 * pass the integration the decision explicitly. Returns null when no
 * config exists up the tree: the integration keeps the compiler's defaults
 * and says nothing (a project without a browserslist has made no claim
 * about its targets).
 */
export function findBrowserslistConfig(root: string): BrowserslistSource | null {
  let dir = root;
  for (;;) {
    const pkgPath = join(dir, "package.json");
    if (existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { browserslist?: unknown };
        if (pkg.browserslist !== undefined) {
          return {
            queries: splitQueries(typeof pkg.browserslist === "string" ? [pkg.browserslist] : (pkg.browserslist as unknown[]).map(String)),
            source: pkgPath,
          };
        }
      } catch {
        // An unparseable package.json: not this module's error to raise —
        // the build tool's own config loading will trip over it too.
      }
    }
    const rcPath = join(dir, ".browserslistrc");
    if (existsSync(rcPath) && statSync(rcPath).isFile()) {
      return { queries: splitQueries([readFileSync(rcPath, "utf8")]), source: rcPath };
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * Split a config's text into queries: browserslist treats commas and
 * newlines as OR separators; comments run from `#` to end of line.
 */
function splitQueries(entries: string[]): string[] {
  const queries: string[] = [];
  for (const entry of entries) {
    const withoutComments = entry.replace(/#[^\n]*/g, "");
    for (const part of withoutComments.split(/,|\n/)) {
      const query = part.trim();
      if (query !== "") queries.push(query);
    }
  }
  return queries;
}

/** The SIMD decision a config maps to, with the reason for the log. */
export interface SimdDecision {
  /** Whether the compiler's SIMD builtin surface stays available. */
  simd: boolean;
  /** When false, why: the query (or queries) that forced the conservative off. */
  reason: string;
}

/** Parse a version string ("91", "16.4") into its numeric parts. */
function versionParts(text: string): number[] {
  return text.split(".").map((part) => parseInt(part, 10));
}

/** True when version `a` is at least `b`, comparing part by part. */
function versionAtLeast(a: number[], b: number[]): boolean {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const pa = a[i] ?? 0;
    const pb = b[i] ?? 0;
    if (pa !== pb) return pa > pb;
  }
  return true;
}

/** A query's vote on the SIMD question. */
type Vote = { kind: "capable" } | { kind: "mixed"; reason: string };

/**
 * Evaluate one query. The grammar is the common subset the project's
 * configs actually use: `defaults`, `not <query>` (only `not dead` is
 * provably safe — any other complement is unbounded), `dead`, usage
 * percentages, `since <year>`, `last N versions` (optionally per family),
 * and `<family> <spec>` with `> >= < <=`, ranges, `all`, and single
 * versions. Anything else is an error, so a query the parser misreads can
 * never silently flip the gate.
 */
function evaluateQuery(raw: string, remedy: string): Vote {
  const query = raw.toLowerCase().replace(/\s+/g, " ").trim();

  if (query === "defaults") {
    // The `defaults` keyword is an explicit claim on the modern baseline
    // (`> 0.5%, last 2 versions, Firefox ESR, not dead`), pinned here to a
    // December 2026 reading: every member line cleared the 2021/2023 cutoffs
    // years ago. An explicit usage query, by contrast, is data this module
    // does not have, and votes MIXED below.
    return { kind: "capable" };
  }

  if (query === "not dead") {
    // Dead browsers (no updates for two years or more) predate the cutoffs
    // by the same reading as `defaults` above.
    return { kind: "capable" };
  }

  if (query === "dead") {
    return { kind: "mixed", reason: `'${raw}' targets dead engines` };
  }

  const notMatch = /^not (.+)$/.exec(query);
  if (notMatch !== null) {
    // `not X` selects everything EXCEPT X: only X = dead is provably safe
    // (handled above). Any other complement is unbounded — it can admit
    // engines below the cutoffs even when X itself would not.
    return {
      kind: "mixed",
      reason: `'${raw}' is an unbounded complement — only 'not dead' is provably safe`,
    };
  }

  const usageMatch = /^[<>]=?\s*([\d.]+)\s*%$/.exec(query);
  if (usageMatch !== null) {
    return {
      kind: "mixed",
      reason: `'${raw}' selects by usage, and this plugin carries no usage data to prove it`,
    };
  }

  const sinceMatch = /^since (\d{4})$/.exec(query);
  if (sinceMatch !== null) {
    // Versions released since 2024 are all past Safari 16.4 (March 2023),
    // the last family to ship SIMD; anything earlier reaches the Safari
    // 16.0-16.3 gap and cannot be proven.
    const year = parseInt(sinceMatch[1]!, 10);
    return year >= 2024
      ? { kind: "capable" }
      : { kind: "mixed", reason: `'${raw}' reaches Safari versions before 16.4` };
  }

  const lastAllMatch = /^last (\d+) versions$/.exec(query);
  if (lastAllMatch !== null) {
    const n = parseInt(lastAllMatch[1]!, 10);
    return n <= LAST_VERSIONS_ALL_MAX
      ? { kind: "capable" }
      : { kind: "mixed", reason: `'${raw}' can reach Safari versions before 16.4` };
  }

  const lastFamilyMatch = /^last (\d+) ([\w.]+) versions$/.exec(query);
  if (lastFamilyMatch !== null) {
    const n = parseInt(lastFamilyMatch[1]!, 10);
    const name = normalizeFamily(lastFamilyMatch[2]!);
    const family = SIMD_FAMILIES[name];
    if (family === undefined || n > family.lastMax) {
      return {
        kind: "mixed",
        reason:
          family === undefined
            ? `'${raw}' names '${lastFamilyMatch[2]}', and this plugin cannot prove its SIMD support`
            : `'${raw}' can reach ${family.label} or earlier`,
      };
    }
    return { kind: "capable" };
  }

  const esrMatch = /^([\w.]+) esr$/.exec(query);
  if (esrMatch !== null) {
    // The ESR line is maintained current; by the pinned reading it is far
    // past Firefox 89 regardless of which family names it.
    return { kind: "capable" };
  }

  const unreleasedMatch = /^(last \d+ )?unreleased versions$/.exec(query);
  if (unreleasedMatch !== null) {
    return { kind: "capable" };
  }

  // `<family> <spec>`: the versioned forms. The capability law is one
  // comparison — the spec's LOWER BOUND must be at or above the family's
  // cutoff; a spec whose lower bound is unbounded (`<`, `<=`, `all`) votes
  // MIXED because it reaches into engines below the cutoffs.
  const familyMatch = /^([\w.]+) (.+)$/.exec(query);
  if (familyMatch !== null) {
    const name = normalizeFamily(familyMatch[1]!);
    const family = SIMD_FAMILIES[name];
    if (family === undefined) {
      return {
        kind: "mixed",
        reason: `'${raw}' names '${familyMatch[1]}', and this plugin cannot prove its SIMD support`,
      };
    }
    const spec = familyMatch[2]!;
    if (spec === "all") {
      return { kind: "mixed", reason: `'${raw}' includes versions before ${family.label}` };
    }
    const rangeMatch = /^([\d.]+)\s*-\s*([\d.]+)$/.exec(spec);
    if (rangeMatch !== null) {
      const low = versionParts(rangeMatch[1]!);
      return versionAtLeast(low, versionParts(String(family.cutoff)))
        ? { kind: "capable" }
        : { kind: "mixed", reason: `'${raw}' includes versions before ${family.label}` };
    }
    const compareMatch = /^(>=|<=|>|<)\s*([\d.]+)$/.exec(spec);
    if (compareMatch !== null) {
      const op = compareMatch[1]!;
      const bound = versionParts(compareMatch[2]!);
      if (op === "<" || op === "<=") {
        return { kind: "mixed", reason: `'${raw}' includes versions before ${family.label}` };
      }
      return versionAtLeast(bound, versionParts(String(family.cutoff)))
        ? { kind: "capable" }
        : { kind: "mixed", reason: `'${raw}' includes versions before ${family.label}` };
    }
    const singleMatch = /^([\d.]+)$/.exec(spec);
    if (singleMatch !== null) {
      return versionAtLeast(versionParts(singleMatch[1]!), versionParts(String(family.cutoff)))
        ? { kind: "capable" }
        : { kind: "mixed", reason: `'${raw}' includes versions before ${family.label}` };
    }
  }

  // `node current`-style pseudo-versions and anything else: an honest
  // error, not a guess. The escape hatch is explicit feature configuration.
  throw new Error(
    `unsupported browserslist query '${raw}' — this plugin parses <browser> <version> lists (with > >= < <=, ranges, all), ` +
      `defaults, dead, not dead, usage percentages, since <year>, last <N> versions and <browser> ESR; ` +
      `configure ${remedy} to decide the feature gates yourself`,
  );
}

/** Map a query's family spelling onto the SIMD_FAMILIES key. */
function normalizeFamily(name: string): string {
  const folded = name.toLowerCase().trim();
  return FAMILY_ALIASES[folded] ?? folded;
}

/**
 * How the refusals name the escape hatch. The default is the vite plugin's
 * spelling — the wording this module's texts shipped with; the webpack
 * plugin passes its own option's name, so the remedy a user reads is the
 * one their build takes.
 */
export interface BrowserslistOptions {
  /** The option's spelling in the refusal texts (`rhoPlugin({ features: ... })`). */
  remedy?: string;
}

/**
 * The SIMD row of the per-feature mapping, kept under the upstream
 * data's name:
 * SIMD stays available only when EVERY query provably selects SIMD-capable
 * engines. One MIXED vote turns it off (conservative: a module with v128
 * instructions cannot even load in an engine without SIMD, so the safe
 * reading wins), and one unparseable query fails the build with the query
 * named.
 */
export function browserslistSimdDecision(queries: string[], opts?: BrowserslistOptions): SimdDecision {
  const remedy = opts?.remedy ?? "rhoPlugin({ features: ... })";
  let mixedReason: string | undefined;
  for (const query of queries) {
    const vote = evaluateQuery(query, remedy);
    if (vote.kind === "mixed" && mixedReason === undefined) {
      mixedReason = vote.reason;
    }
  }
  return mixedReason === undefined
    ? { simd: true, reason: "" }
    : { simd: false, reason: mixedReason };
}

/** One requested feature's browserslist answer, with the reason for the log. */
export interface FeatureDecision {
  /** The feature name, as the build's `features` list spells it. */
  feature: string;
  /** Whether the build keeps the feature. */
  enabled: boolean;
  /** When disabled, why: the query (or the data gap) that forced the conservative off. */
  reason: string;
}

/**
 * Map a browserslist config onto the requested feature list, per feature —
 * the SIMD rule generalized. `"simd"` votes through the family table above
 * (the one tier whose availability data the repo pins); every other tier is
 * reserved: this module carries no availability data for it, so no query
 * can prove it and it stays off unless the build spells it explicitly (the
 * integration's `features` option) — a browserslist never auto-enables a
 * reserved tier. An unparseable query fails the build the same way the SIMD
 * row does, whichever features are requested.
 */
export function browserslistFeatureDecision(
  queries: string[],
  requested: readonly string[],
  opts?: BrowserslistOptions,
): FeatureDecision[] {
  const simd = browserslistSimdDecision(queries, opts);
  const remedy = opts?.remedy ?? "rhoPlugin({ features: ... })";
  return requested.map((feature) => {
    if (feature === "simd") {
      return { feature, enabled: simd.simd, reason: simd.reason };
    }
    return {
      feature,
      enabled: false,
      reason:
        `the '${feature}' tier is reserved and this plugin carries no availability data to prove it from a browserslist — ` +
        `configure it explicitly with ${remedy}`,
    };
  });
}

/**
 * The project's browserslist, resolved against the build's root directory:
 * the config's queries when one exists, null otherwise. (A thin wrapper so
 * an integration's call site reads as the law it implements.)
 */
export function browserslistForRoot(root: string): BrowserslistSource | null {
  return findBrowserslistConfig(root);
}
