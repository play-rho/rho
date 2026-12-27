/**
 * The `rho add` / `rho remove` text surface: the one place that parses an
 * add spec and edits rho.toml's `[dependencies]` table as text.
 *
 * rho.toml is the authored authority — comments, ordering and spelling are
 * the author's — so an add or remove REWRITES ONE ROW and leaves the rest
 * of the file byte-identical. These helpers never re-serialize the
 * manifest through a parser: the edit is a line-level insertion or removal
 * inside the `[dependencies]` table (a new section appended at the end
 * when the table does not exist yet), so a scaffold's commented reference
 * blocks and an author's own grouping survive every add.
 *
 * The row `rho add` writes is the route/package grammar the shared
 * manifest grammar accepts beside the npm spelling:
 *
 *   ndarray = { package = "@rho-libs/ndarray", version = "^0.3.0" }
 *   words = { version = "^4.0.0" }          # the route IS the package name
 *
 * An unscoped package with no alias collapses to the short table (the
 * grammar's `package` key defaults to the route); a scoped package or an
 * explicit `--as` alias spells the decoupling out. Errors are
 * `ManifestError`s with complete user-facing lines, the same shape the
 * rest of this package throws.
 *
 * Pure string in, string out: the caller reads and writes the file, and
 * every consumer (the CLI today, an editor quick fix tomorrow) shares one
 * edit law instead of growing its own.
 */

import { ManifestError, isValidNpmPackageName, routeName } from "./manifest.js";

/** A `[dependencies]` key as a row spells it: bare, or quoted. */
const BARE_KEY = /^[A-Za-z0-9_-]+$/;

/** One parsed `rho add` argument: the npm package and its explicit range, if any. */
export interface AddSpec {
  /** The npm package name (`@scope/name` included). */
  name: string;
  /** The range spelled with a trailing `@...` on the argument, when one was. */
  explicitRange?: string;
}

/**
 * Parse one `rho add` argument: `<package>` or `<package>@<range>`. The
 * split sits at the LAST `@` that starts a non-empty tail, so a scoped
 * name (`@rho-libs/ndarray@^0.3.0`) splits after the package and a
 * trailing empty range (`words@`) refuses. The name must be a legal npm
 * package name; the range, when spelled, must be non-empty. The errors
 * are user-facing refusals naming the argument and the accepted shapes.
 */
export function parseAddSpec(spec: string): AddSpec {
  if (spec.length === 0) {
    throw new ManifestError("add a package: 'rho add <package>[@<range>]' (a registry package; a local path dependency stays a hand-written rho.toml entry)");
  }
  const at = spec.lastIndexOf("@");
  // `@scope/name` carries its scope's `@` at index 0; a split there would
  // read the scope as a range. A scoped name's range `@` sits later — or
  // does not exist.
  const rangeAt = at > 0 ? at : -1;
  if (rangeAt > 0) {
    const name = spec.slice(0, rangeAt);
    const range = spec.slice(rangeAt + 1);
    if (!isValidNpmPackageName(name)) {
      throw new ManifestError(
        `'${spec}' is not a package name — use letters, digits, '.', '_' or '-', starting with a letter or digit; a scoped package spells '@scope/name'`,
      );
    }
    if (range.length === 0) {
      throw new ManifestError(
        `'${spec}' spells no range after the '@' — write '${name}@<range>' (for example '${name}@^1.0.0'), or drop the '@' and let the registry's latest answer`,
      );
    }
    return { name, explicitRange: range };
  }
  if (!isValidNpmPackageName(spec)) {
    throw new ManifestError(
      `'${spec}' is not a package name — use letters, digits, '.', '_' or '-', starting with a letter or digit; a scoped package spells '@scope/name', and a range rides with '@' ('${spec}@^1.0.0')`,
    );
  }
  return { name: spec };
}

/**
 * The import route `rho add` records for a package when the author spells
 * no alias: the package name's unscoped basename — `@rho-libs/ndarray`
 * routes as `ndarray`, `words` routes as `words`. A route is an import
 * path segment, never a scoped identity.
 */
export function defaultRouteForPackage(packageName: string): string {
  return routeName(packageName);
}

/**
 * The `[dependencies]` row for one route, package and range: the short
 * table when the route IS the package name (the grammar's own default),
 * the spelled-out `package` form when an alias or a scope decouples them.
 */
export function renderDependencyEntry(route: string, packageName: string, range: string): string {
  return route === packageName
    ? `${route} = { version = "${range}" }`
    : `${route} = { package = "${packageName}", version = "${range}" }`;
}

/** One edited manifest: the new text, or the refusal the command prints. */
export type ManifestEdit =
  | { ok: true; text: string }
  | { ok: false; error: string };

/** The file's line separator, as the existing text spells it (LF, or CRLF when any line carries one). */
function lineSeparatorOf(text: string): string {
  return text.includes("\r\n") ? "\r\n" : "\n";
}

/** Split into lines WITHOUT the separators, so a join with the file's own separator rebuilds it. */
function splitLines(text: string): string[] {
  return text.split(/\r?\n/);
}

/** True when the line is a table header (`[anything]`), after trimming. */
function isTableHeader(line: string): boolean {
  return line.trimStart().startsWith("[");
}

/** The row's key, when the line is a `key = ...` row: bare, or quoted. Undefined otherwise. */
function rowKeyOf(line: string): string | undefined {
  const eq = line.indexOf("=");
  if (eq === -1) return undefined;
  const raw = line.slice(0, eq).trim();
  if (BARE_KEY.test(raw)) return raw;
  const quote = raw[0];
  if ((quote === '"' || quote === "'") && raw.length >= 2 && raw[raw.length - 1] === quote) {
    return raw.slice(1, -1);
  }
  return undefined;
}

/**
 * Insert one `[dependencies]` row for `route` -> `packageName` + `range`.
 * The table keeps the author's order and comments: the new row appends at
 * the end of the existing `[dependencies]` table, and a manifest without
 * the table gains the section at the end of the file. A route already
 * declared refuses by name — one route, one entry; `rho remove` or a
 * different `--as` route is the way out of a genuine duplicate.
 */
export function insertDependencyEntry(
  manifestText: string,
  route: string,
  packageName: string,
  range: string,
): ManifestEdit {
  if (!BARE_KEY.test(route)) {
    return {
      ok: false,
      error: `invalid route '${route}' — a route is an import path segment (letters, digits, '_', '-'), not a scoped npm identity`,
    };
  }
  const entry = renderDependencyEntry(route, packageName, range);
  const lines = splitLines(manifestText);
  let tableAt = -1;
  let tableEnd = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (line === "[dependencies]") {
      tableAt = i;
      tableEnd = lines.length;
      for (let j = i + 1; j < lines.length; j++) {
        const candidate = lines[j]!.trim();
        if (candidate !== "" && isTableHeader(lines[j]!)) {
          tableEnd = j;
          break;
        }
      }
      break;
    }
  }
  if (tableAt >= 0) {
    for (let i = tableAt + 1; i < tableEnd; i++) {
      const key = rowKeyOf(lines[i]!);
      if (key === route) {
        return {
          ok: false,
          error: `dependency route '${route}' is already declared in rho.toml's [dependencies] — one route has one entry; 'rho remove ${route}' removes it, or pass --as <other-route> to import the package under a different route`,
        };
      }
    }
    // The row joins the table's end: after its last non-blank row, so a
    // trailing comment or blank line inside the table stays below it.
    let insertAt = tableEnd;
    while (insertAt > tableAt + 1 && lines[insertAt - 1]!.trim() === "") insertAt--;
    lines.splice(insertAt, 0, entry);
    return { ok: true, text: lines.join(lineSeparatorOf(manifestText)) };
  }
  // No [dependencies] table: the section joins the file's end, blank-line
  // separated (a file that ends mid-comment still reads — the section is
  // new lines after the last one).
  const trimmedEnd = [...lines];
  while (trimmedEnd.length > 0 && trimmedEnd[trimmedEnd.length - 1]!.trim() === "") trimmedEnd.pop();
  const sep = lineSeparatorOf(manifestText);
  const suffix = trimmedEnd.length === lines.length ? "" : sep;
  return {
    ok: true,
    text: `${trimmedEnd.join(sep)}${sep}${suffix}[dependencies]${sep}${entry}${sep}`,
  };
}

/**
 * Remove the `[dependencies]` row whose key is `route`. The rest of the
 * file is byte-identical; an empty table stays behind (a legal TOML
 * shape). A route the table does not declare refuses by name — with the
 * installed-but-undeclared case named, since that is the state a stale
 * `npm install` leaves and `rho remove` is not its cure.
 */
export function removeDependencyEntry(manifestText: string, route: string): ManifestEdit {
  const lines = splitLines(manifestText);
  let tableAt = -1;
  let tableEnd = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]!.trim() === "[dependencies]") {
      tableAt = i;
      tableEnd = lines.length;
      for (let j = i + 1; j < lines.length; j++) {
        if (lines[j]!.trim() !== "" && isTableHeader(lines[j]!)) {
          tableEnd = j;
          break;
        }
      }
      break;
    }
  }
  if (tableAt < 0) {
    return {
      ok: false,
      error: `no [dependencies] table in rho.toml — '${route}' is not a declared dependency, so there is nothing to remove`,
    };
  }
  for (let i = tableAt + 1; i < tableEnd; i++) {
    if (rowKeyOf(lines[i]!) === route) {
      lines.splice(i, 1);
      return { ok: true, text: lines.join(lineSeparatorOf(manifestText)) };
    }
  }
  return {
    ok: false,
    error: `'${route}' is not declared in rho.toml's [dependencies] — nothing to remove; a package sitting under node_modules without a declared route rides another package's install or a hand 'npm install', and the package manager is what removes it`,
  };
}
