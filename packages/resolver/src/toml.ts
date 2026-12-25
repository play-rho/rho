/**
 * A vendored, strict subset-of-TOML parser for rho.toml manifests.
 *
 * The toolchain keeps its dependency count at zero by carrying this file
 * instead of a full TOML library — a manifest needs very little. Supported:
 *
 *   [table] and dotted [a.b] headers
 *   bare keys (A-Z a-z 0-9 _ -) and quoted keys (the scoped npm names), `key = value` pairs
 *   basic strings "…" with \\ \" \n \r \t \uXXXX escapes
 *   literal strings '…' (no escapes)
 *   integers (with _ separators) and the booleans true/false
 *   single-line inline tables `{ key = value }` (what `[dependencies]`
 *   uses for its npm spelling, `{ npm = "…" }`)
 *   single-line arrays of basic/literal strings (`["simd", "threads"]` —
 *   what `[build] features` uses); an array of anything else is refused
 *   # comments to end of line
 *
 * Everything else — multi-line strings, multi-line arrays, dates, floats —
 * is a positioned error, not a silent misread: a manifest is hand-written and
 * a typo should be named where it sits (`rho.toml:3:10: …`).
 */

export interface TomlTable {
  [key: string]: TomlValue;
}

export type TomlValue = string | number | boolean | string[] | TomlTable;

export interface TomlError {
  /** 1-based line of the offending character. */
  line: number;
  /** 1-based column (in code units) of the offending character. */
  column: number;
  message: string;
}

export type TomlResult =
  | { ok: true; root: TomlTable }
  | { ok: false; error: TomlError };

const BARE_KEY = /[A-Za-z0-9_-]/;

/** Parse one whole TOML document. Never throws; errors carry a position. */
export function parseToml(text: string): TomlResult {
  // A UTF-8 BOM (U+FEFF) at the very start of the file is an encoding mark,
  // not content: editors add it silently, so it is skipped instead of
  // rejected — the same law the compiler's lexer keeps for .rho sources.
  // Anywhere else it stays an ordinary unexpected character.
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const root: TomlTable = {};
  const definedTables = new Set<string>([""]);
  /** The table the next key/value pair lands in; a path of bare keys. */
  let current: string[] = [];
  let line = 1;
  let column = 1;
  let i = 0;

  const fail = (message: string): { ok: false; error: TomlError } => ({
    ok: false,
    error: { line, column, message },
  });

  /** Peek at the current character ("" at end of input). */
  const here = (): string => (i < text.length ? text[i]! : "");

  const advance = (): void => {
    if (text[i] === "\n") {
      line += 1;
      column = 1;
    } else {
      column += 1;
    }
    i += 1;
  };

  /** Skip spaces and tabs; stop at a newline, `#`, or any other character. */
  const skipInlineSpace = (): void => {
    while (here() === " " || here() === "\t") advance();
  };

  /** Skip to and past the end of the line (a comment must already be consumed). */
  const endLine = (): TomlResult | null => {
    skipInlineSpace();
    if (here() === "#") {
      while (here() !== "" && here() !== "\n") advance();
    }
    if (here() === "\r") advance();
    if (here() === "\n") advance();
    else if (here() !== "") return fail(`expected end of line, found '${here()}'`);
    return null;
  };

  /**
   * The table a dotted path lands in, creating the intermediate tables.
   * Null when a NON-table value (a scalar, or the new string array) already
   * occupies a path segment — a `[a.b]` header over `a = ["x"]` is a
   * conflicting definition, and the caller turns the null into the
   * positioned error.
   */
  const tableAt = (path: string[]): TomlTable | null => {
    let table = root;
    for (const key of path) {
      const existing = table[key];
      if (existing !== undefined && typeof existing === "object" && existing !== null && !Array.isArray(existing)) {
        table = existing;
      } else if (existing === undefined) {
        const fresh: TomlTable = {};
        table[key] = fresh;
        table = fresh;
      } else {
        return null;
      }
    }
    return table;
  };

  const parseBareKey = (): { ok: false; error: TomlError } | { ok: true; key: string } => {
    // A quoted key: the basic-string spelling TOML allows wherever a bare
    // key stands — the scoped npm dependency names need it
    // (`"@rho-libs/graphics" = { npm = "..." }`).
    if (here() === '"') {
      const str = parseString();
      if (!str.ok) return str;
      return { ok: true, key: str.value };
    }
    let key = "";
    while (here() !== "" && BARE_KEY.test(here())) {
      key += here();
      advance();
    }
    if (key.length === 0) {
      return fail(here() === "" ? "expected a key" : `expected a key, found '${here()}'`);
    }
    return { ok: true, key };
  };

  const parseString = (): { ok: false; error: TomlError } | { ok: true; value: string } => {
    const quote = here();
    advance(); // the opening quote
    if (quote === "'") {
      let literal = "";
      for (;;) {
        const ch = here();
        if (ch === "" || ch === "\n") return fail("unterminated literal string");
        if (ch === "'") {
          advance();
          return { ok: true, value: literal };
        }
        literal += ch;
        advance();
      }
    }
    let value = "";
    for (;;) {
      const ch = here();
      if (ch === "" || ch === "\n") return fail("unterminated string");
      if (ch === '"') {
        advance();
        return { ok: true, value };
      }
      if (ch === "\\") {
        advance();
        const esc = here();
        if (esc === "") return fail("unterminated string escape");
        if (esc === "u") {
          advance();
          const hex = text.slice(i, i + 4);
          if (!/^[0-9A-Fa-f]{4}$/.test(hex)) return fail("expected 4 hex digits after \\u");
          for (let k = 0; k < 4; k++) advance();
          value += String.fromCharCode(parseInt(hex, 16));
          continue;
        }
        const known: Record<string, string> = {
          '"': '"',
          "\\": "\\",
          n: "\n",
          r: "\r",
          t: "\t",
          b: "\b",
          f: "\f",
        };
        if (!(esc in known)) return fail(`unknown string escape '\\${esc}'`);
        value += known[esc];
        advance();
        continue;
      }
      value += ch;
      advance();
    }
  };

  const parseValue = (): { ok: false; error: TomlError } | { ok: true; value: TomlValue } => {
    const ch = here();
    if (ch === '"' || ch === "'") return parseString();
    if (ch === "t" || ch === "f") {
      const word = text.slice(i, i + 5).match(/^(true|false)/);
      if (!word) return fail(`expected a value, found '${ch}'`);
      for (let k = 0; k < word[0].length; k++) advance();
      return { ok: true, value: word[0] === "true" };
    }
    if (ch === "-" || ch === "+" || /[0-9]/.test(ch)) {
      const match = text.slice(i).match(/^[-+]?[0-9][0-9_]*(?![A-Za-z0-9_.])/);
      if (!match) {
        return fail(
          "expected a string, integer or boolean — arrays, floats and dates are not supported in rho.toml",
        );
      }
      const digits = match[0];
      for (let k = 0; k < digits.length; k++) advance();
      return { ok: true, value: parseInt(digits.replace(/_/g, ""), 10) };
    }
    if (ch === "[") return parseStringArray();
    if (ch === "{") return parseInlineTable();
    const shown = ch === "" ? "end of file" : ch === "\n" ? "end of line" : ch;
    return fail(`expected a value, found '${shown}'`);
  };

  /**
   * One single-line array of strings `["a", "b"]` — the shape `[build]
   * features` uses. TOML allows multi-line arrays and mixed element types;
   * this parser keeps the same one-line law its inline tables live by (a
   * newline inside is a positioned error) and accepts string elements only
   * (any other element names the supported shape), with no trailing comma
   * and a comma required between elements.
   */
  const parseStringArray = (): { ok: false; error: TomlError } | { ok: true; value: string[] } => {
    advance(); // the '['
    const items: string[] = [];
    skipInlineSpace();
    if (here() === "]") {
      advance();
      return { ok: true, value: items };
    }
    for (;;) {
      skipInlineSpace();
      if (here() === "" || here() === "\n") {
        return fail("an array stays on one line");
      }
      if (here() !== '"' && here() !== "'") {
        return fail("only arrays of quoted strings are supported in rho.toml");
      }
      const item = parseString();
      if (!item.ok) return item;
      items.push(item.value);
      skipInlineSpace();
      if (here() === ",") {
        advance();
        skipInlineSpace();
        if (here() === "]") {
          return fail("a trailing comma in an array names the next element or nothing — drop it");
        }
        continue;
      }
      if (here() === "]") {
        advance();
        return { ok: true, value: items };
      }
      const shown = here() === "" ? "end of file" : here() === "\n" ? "end of line" : here();
      return fail(`expected ',' or ']' in an array, found '${shown}'`);
    }
  };

  /**
   * One single-line inline table `{ key = value, … }` — TOML keeps them on
   * one line with no trailing comma, and so does this parser: a newline
   * inside one is a positioned error, not a recovered guess. Values are any
   * supported value (an inline table may nest); keys are bare keys with the
   * same set-twice law as everything else.
   */
  const parseInlineTable = (): { ok: false; error: TomlError } | { ok: true; value: TomlTable } => {
    advance(); // the '{'
    const table: TomlTable = {};
    skipInlineSpace();
    if (here() === "}") {
      advance();
      return { ok: true, value: table };
    }
    for (;;) {
      skipInlineSpace();
      if (here() === "" || here() === "\n") {
        return fail("an inline table stays on one line");
      }
      const keyLine = line;
      const keyColumn = column;
      const key = parseBareKey();
      if (!key.ok) return key;
      skipInlineSpace();
      if (here() !== "=") return fail(`expected '=' after key '${key.key}'`);
      advance();
      skipInlineSpace();
      const value = parseValue();
      if (!value.ok) return value;
      if (key.key in table) {
        return {
          ok: false,
          error: { line: keyLine, column: keyColumn, message: `key '${key.key}' is set twice` },
        };
      }
      table[key.key] = value.value;
      skipInlineSpace();
      if (here() === ",") {
        advance();
        continue;
      }
      if (here() === "}") {
        advance();
        return { ok: true, value: table };
      }
      if (here() === "" || here() === "\n") {
        return fail("an inline table stays on one line");
      }
      return fail(`expected ',' or '}' in the inline table, found '${here()}'`);
    }
  };

  for (;;) {
    if (here() === "") break;
    skipInlineSpace();
    if (here() === "\r") advance();
    if (here() === "\n") {
      advance();
      continue;
    }
    if (here() === "#") {
      while (here() !== "" && here() !== "\n") advance();
      continue;
    }
    if (here() === "") break;

    if (here() === "[") {
      const headerLine = line;
      const headerColumn = column;
      advance();
      const path: string[] = [];
      for (;;) {
        skipInlineSpace();
        const key = parseBareKey();
        if (!key.ok) return key;
        path.push(key.key);
        skipInlineSpace();
        if (here() === ".") {
          advance();
          continue;
        }
        break;
      }
      if (here() !== "]") return fail("expected ']' to close the table header");
      advance();
      const end = endLine();
      if (end) return end;
      const joined = path.join(".");
      if (definedTables.has(joined)) {
        // Reported at the header's own position, not where the scan stands now.
        return {
          ok: false,
          error: { line: headerLine, column: headerColumn, message: `table '[${joined}]' is defined twice` },
        };
      }
      definedTables.add(joined);
      current = path;
      if (tableAt(path) === null) {
        // A non-table value already sits on the header's path: the
        // conflicting definition is refused where the header sits.
        return {
          ok: false,
          error: {
            line: headerLine,
            column: headerColumn,
            message: `table '[${joined}]' conflicts with a non-table value already at that path`,
          },
        };
      }
      continue;
    }

    const keyLine = line;
    const keyColumn = column;
    const key = parseBareKey();
    if (!key.ok) return key;
    skipInlineSpace();
    if (here() !== "=") return fail(`expected '=' after key '${key.key}'`);
    advance();
    skipInlineSpace();
    const value = parseValue();
    if (!value.ok) return value;
    const end = endLine();
    if (end) return end;

    const table = tableAt(current);
    if (table === null) {
      return {
        ok: false,
        error: {
          line: keyLine,
          column: keyColumn,
          message: `key '${key.key}' sits under a non-table value`,
        },
      };
    }
    if (key.key in table) {
      // Reported at the key's own position, not where the scan stands now.
      return {
        ok: false,
        error: { line: keyLine, column: keyColumn, message: `key '${key.key}' is set twice` },
      };
    }
    table[key.key] = value.value;
  }

  return { ok: true, root };
}
