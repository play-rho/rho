#!/usr/bin/env node
/**
 * Machine-generated diagnostic census for the rho compiler.
 *
 * Passes:
 *   1. STATIC — extracts every diagnostic-emitting call site from the compiler
 *      sources (lexer/parser/checker/project/index), its phase, code, and
 *      message template, plus the curated user-facing runtime/CLI messages
 *      (OOM, exit status, internal emitter errors, CLI reasons).
 *   2. PIN — scans test sources for a hole-filled literal match of each
 *      template (tests usually pin with `.includes("...")` or exact equality).
 *   3. DYNAMIC — runs every test file separately under an import hook that
 *      instruments `packages/compiler/dist/src/span.js` (the single choke
 *      point all compiler diagnostics flow through) and records every
 *      diagnostic actually emitted during that file's run: per-test-file
 *      coverage ground truth.
 *
 * Usage: node .probe/diag-census.mjs [--static-only] [--json <out>]
 * Output: stdout + .probe/diag-census.out.txt
 */
import {
  readFileSync,
  writeFileSync,
  existsSync,
  readdirSync,
  statSync,
  mkdtempSync,
  rmSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, dirname, sep } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

// ---------------------------------------------------------------------------
// Pass 1: static extraction
// ---------------------------------------------------------------------------

/** Files that may contain diagnostic sites, with the phase each contributes. */
const SOURCES = [
  { file: "packages/compiler/src/lexer.ts", phase: "lexer" },
  { file: "packages/compiler/src/parser.ts", phase: "parser" },
  { file: "packages/compiler/src/checker.ts", phase: "checker" },
  { file: "packages/compiler/src/project.ts", phase: "project" },
  { file: "packages/compiler/src/index.ts", phase: "emit" },
  { file: "packages/compiler/src/span.ts", phase: "limit" },
];

const DEFAULT_CODES = {
  "this.error:parser": "E0100",
  "this.error:checker": "E0200",
  "this.warning:checker": "W0200",
  "errorAt:project": "E0210",
  "makeWarning:limit": "E0008",
};

const HELPERS = ["this.error", "this.warning", "makeError", "makeWarning", "errorAt"];

/** Which argument holds the message for each helper. */
const MESSAGE_ARG = { errorAt: 1 };

/** Lines that DECLARE the helpers rather than call them — skip these. */
function isDefinitionSite(lineText, helper) {
  if (/function\s+(makeError|makeWarning|errorAt)\s*\(/.test(lineText)) return true;
  if (/^\s*(private\s+)?(error|warning)\s*\(\s*message/.test(lineText)) return true;
  return false;
}

/**
 * Resolution of message-building indirections: helper closures that receive a
 * message string from their call sites, and helper functions that return
 * messages. Each entry lists the templates produced for the opaque
 * `<dynamic:...>` row at `file:line`.
 */
const MESSAGE_RESOLVERS = [
  { file: "packages/compiler/src/parser.ts", line: 1924, kind: "calls", names: ["fail"] },
  { file: "packages/compiler/src/checker.ts", line: 4469, kind: "calls", names: ["rejected", "invalid"] },
  { file: "packages/compiler/src/checker.ts", line: 4548, kind: "calls", names: ["rejected", "invalid"] },
  { file: "packages/compiler/src/checker.ts", line: 4854, kind: "returns", name: "placeMutabilityError" },
  { file: "packages/compiler/src/project.ts", line: 330, kind: "returns", name: "validateImportPath" },
];

/** Extract literal templates from direct calls to the named helpers. */
function templatesFromCalls(src, names) {
  const out = [];
  for (const name of names) {
    const re = new RegExp(`(^|[^A-Za-z0-9_$])${name}\\s*\\(`, "g");
    let m;
    while ((m = re.exec(src)) !== null) {
      const openIdx = src.indexOf("(", m.index + m[0].length - 1);
      const closeIdx = matchCall(src, openIdx);
      if (closeIdx < 0) continue;
      const args = splitArgs(src.slice(openIdx + 1, closeIdx));
      if (args.length === 0) continue;
      for (const t of normalizeTemplates(args[0])) {
        if (!t.startsWith("<")) out.push(t);
      }
    }
  }
  return out;
}

/** Extract literal templates from every `return <literal>` in a function body. */
function templatesFromFunctionReturns(src, name) {
  const decl = src.search(new RegExp(`(function ${name}\\s*\\(|private ${name}\\s*\\()`));
  if (decl < 0) return [];
  const openIdx = src.indexOf("{", src.indexOf("(", decl));
  const closeIdx = matchBrace(src, openIdx);
  if (closeIdx < 0) return [];
  const body = src.slice(openIdx, closeIdx);
  const out = [];
  const re = /return\s+/g;
  let m;
  while ((m = re.exec(body)) !== null) {
    const rest = body.slice(m.index + m[0].length);
    // take the expression up to the terminating `;` at depth 0
    let depth = 0;
    let end = rest.length;
    for (let i = 0; i < rest.length; i++) {
      const c = rest[i];
      if (c === "(" || c === "[" || c === "{") depth++;
      else if (c === ")" || c === "]" || c === "}") depth--;
      else if (c === '"' || c === "'" || c === "`") i = skipString(rest, i, c);
      else if (c === ";" && depth === 0) {
        end = i;
        break;
      }
    }
    for (const t of normalizeTemplates(rest.slice(0, end))) {
      if (!t.startsWith("<")) out.push(t);
    }
  }
  return out;
}

function matchBrace(source, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < source.length; i++) {
    const c = source[i];
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return i;
    } else if (c === '"' || c === "'" || c === "`") i = skipString(source, i, c);
  }
  return -1;
}

/** Attach resolved templates to the opaque `<dynamic:...>` sites they feed. */
function applyMessageResolvers(sites) {
  const byFile = new Map();
  for (const s of sites) {
    if (!byFile.has(s.file)) byFile.set(s.file, []);
    byFile.get(s.file).push(s);
  }
  const extraSites = [];
  for (const r of MESSAGE_RESOLVERS) {
    const src = readFileSync(join(ROOT, r.file), "utf8");
    const templates =
      r.kind === "calls"
        ? templatesFromCalls(src, r.names)
        : templatesFromFunctionReturns(src, r.name);
    for (const t of templates) {
      extraSites.push({
        code: null,
        phase: null,
        severity: "error",
        helper: "resolved",
        file: r.file,
        line: r.line,
        lineText: "",
        template: t,
      });
    }
  }
  // inherit code/phase from the opaque row at the same file:line
  for (const extra of extraSites) {
    const host = sites.find(
      (s) =>
        s.file === extra.file && s.line === extra.line && s.template.startsWith("<dynamic:"),
    );
    if (host) {
      extra.code = host.code;
      extra.phase = host.phase;
      extra.severity = host.severity;
    }
  }
  sites.push(...extraSites);
}

/** Curated non-Diagnostic user-facing messages (runtime/CLI/internal). */
const EXTRA_SITES = [
  {
    file: "packages/compiler/src/host.ts",
    phase: "runtime",
    label: "RhoExit",
    re: /super\(`([^`]+)`\)/g,
  },
  {
    file: "packages/compiler/src/host.ts",
    phase: "runtime",
    label: "RhoOOM",
    re: /super\("([^"]+)"\)/g,
  },
  {
    file: "packages/compiler/src/wasm/emit.ts",
    phase: "emit",
    label: "internal",
    re: /throw new Error\(`([^`]+)`\)/g,
  },
  {
    file: "packages/cli/src/cli.ts",
    phase: "cli",
    label: "console.error",
    re: /console\.error\(`([^`]+)`\)/g,
  },
  {
    file: "packages/cli/src/cli.ts",
    phase: "cli",
    label: "reason",
    re: /reason: "([^"]+)"/g,
  },
];

function extractSites() {
  const sites = [];
  for (const { file, phase } of SOURCES) {
    const src = readFileSync(join(ROOT, file), "utf8");
    const lines = src.split("\n");
    for (const helper of HELPERS) {
      // parser.ts has a sub-parser (`sub.error(...)`); match any receiver.
      const recv = helper.startsWith("this.") ? "(?:this|[A-Za-z_$][A-Za-z0-9_$]*)\\." : "";
      const name = helper.replace("this.", "");
      const re = new RegExp(`(^|[^A-Za-z0-9_$])${recv}${name}\\s*\\(`, "g");
      let m;
      while ((m = re.exec(src)) !== null) {
        const line = src.slice(0, m.index).split("\n").length;
        const lineText = (lines[line - 1] ?? "").trim();
        if (isDefinitionSite(lineText, helper)) continue;
        // parser.ts and checker.ts funnel through their own error()/warning()
        // methods; their bare makeError/makeWarning calls are plumbing, not sites.
        if (
          (helper === "makeError" || helper === "makeWarning") &&
          phase !== "lexer" && phase !== "emit" && phase !== "limit"
        ) {
          continue;
        }
        const openIdx = src.indexOf("(", m.index + m[0].length - 1);
        const closeIdx = matchCall(src, openIdx);
        if (closeIdx < 0) continue;
        const args = splitArgs(src.slice(openIdx + 1, closeIdx));
        if (args.length === 0) continue;
        const msgIdx = MESSAGE_ARG[helper] ?? 0;
        if (args.length <= msgIdx) continue;
        let code;
        for (const a of args) {
          const cm = a.match(/^["']([EW]\d{4})["']$/);
          if (cm) code = cm[1];
        }
        if (code === undefined) code = DEFAULT_CODES[`${helper}:${phase}`] ?? null;
        const severity = helper === "this.warning" || helper === "makeWarning" ? "warning" : "error";
        for (const template of normalizeTemplates(args[msgIdx])) {
          sites.push({
            code,
            phase,
            severity,
            helper,
            file,
            line,
            lineText,
            template,
          });
        }
      }
    }
  }
  for (const { file, phase, label, re } of EXTRA_SITES) {
    const src = readFileSync(join(ROOT, file), "utf8");
    const lines = src.split("\n");
    let m;
    while ((m = re.exec(src)) !== null) {
      const line = src.slice(0, m.index).split("\n").length;
      sites.push({
        code: null,
        phase,
        severity: "error",
        helper: label,
        file,
        line,
        lineText: (lines[line - 1] ?? "").trim(),
        template: m[1].replace(/\$\{[^{}]*(\{[^{}]*\}[^{}]*)*\}/g, "{}"),
      });
    }
  }
  const seen = new Set();
  applyMessageResolvers(sites);
  return sites.filter((s) => {
    const k = `${s.file}:${s.line}|${s.template}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

// ---------------------------------------------------------------------------
// String scanning utilities
// ---------------------------------------------------------------------------

/** Find the closing paren of the call that opens at index `openIdx` (at `(`). */
function matchCall(source, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < source.length; i++) {
    const c = source[i];
    if (c === "(") depth++;
    else if (c === ")") {
      depth--;
      if (depth === 0) return i;
    } else if (c === '"' || c === "'" || c === "`") {
      i = skipString(source, i, c);
    } else if (c === "/" && source[i + 1] === "/") {
      while (i < source.length && source[i] !== "\n") i++;
    } else if (c === "/" && source[i + 1] === "*") {
      i = source.indexOf("*/", i + 2) + 1;
    }
  }
  return -1;
}

function skipString(source, quoteIdx, quote) {
  let i = quoteIdx + 1;
  while (i < source.length) {
    if (source[i] === "\\") {
      i += 2;
      continue;
    }
    if (quote === '"' || quote === "'") {
      if (source[i] === quote) return i;
    } else {
      if (source[i] === "$" && source[i + 1] === "{") {
        let d = 1;
        i += 2;
        while (i < source.length && d > 0) {
          if (source[i] === '"' || source[i] === "'" || source[i] === "`") {
            i = skipString(source, i, source[i]);
          } else if (source[i] === "{") d++;
          else if (source[i] === "}") d--;
          i++;
        }
        continue;
      }
      if (source[i] === "`") return i;
    }
    i++;
  }
  return source.length - 1;
}

function splitArgs(argText) {
  const args = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < argText.length; i++) {
    const c = argText[i];
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    else if (c === '"' || c === "'" || c === "`") i = skipString(argText, i, c);
    else if (c === "/" && argText[i + 1] === "/") {
      while (i < argText.length && argText[i] !== "\n") i++;
    } else if (c === "," && depth === 0) {
      args.push(argText.slice(start, i));
      start = i + 1;
    }
  }
  args.push(argText.slice(start));
  return args.map((a) => a.trim()).filter((a) => a.length > 0);
}

/**
 * Normalize a message expression into message templates; ${...} holes become
 * {}. A complex expression (ternary, call) yields the literals it contains;
 * a bare identifier stays opaque (resolved via the dynamic unmatched list).
 */
function normalizeTemplates(expr) {
  const flat = expr.replace(/\s+/g, " ").trim();
  const single = flat.match(/^`(.*)`$|^"(.*)"$|^'(.*)'$/s);
  if (single) {
    return [unescapeTemplate(single[1] ?? single[2] ?? single[3])];
  }
  if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(flat)) return [`<dynamic:${flat}>`];
  // complex expression: pull out every top-level literal it contains, using a
  // scanner so nested template literals inside ${...} holes are skipped whole
  const out = [];
  let i = 0;
  while (i < flat.length) {
    const c = flat[i];
    if (c === '"' || c === "'" || c === "`") {
      const end = skipString(flat, i, c);
      const raw = flat.slice(i + 1, Math.min(end, flat.length));
      const tpl = unescapeTemplate(raw);
      // skip fragments that are bare identifiers (e.g. token kinds compared in
      // a ternary) — messages always contain spaces or punctuation
      if (!/^[A-Za-z0-9_$]+$/.test(tpl) && tpl.trim().length > 0) out.push(tpl);
      i = end + 1;
      continue;
    }
    i++;
  }
  if (out.length > 0) return out;
  return [`<expr:${flat}>`];
}

function unescapeTemplate(raw) {
  // replace each ${...} hole (possibly containing nested braces/strings) with {}
  let out = "";
  let i = 0;
  while (i < raw.length) {
    if (raw[i] === "$" && raw[i + 1] === "{") {
      let depth = 1;
      i += 2;
      while (i < raw.length && depth > 0) {
        if (raw[i] === '"' || raw[i] === "'" || raw[i] === "`") i = skipString(raw, i, raw[i]);
        else if (raw[i] === "{") depth++;
        else if (raw[i] === "}") depth--;
        i++;
      }
      out += "{}";
      continue;
    }
    if (raw[i] === "\\") {
      const next = raw[i + 1];
      out += next === "n" ? "\n" : next ?? "";
      i += 2;
      continue;
    }
    out += raw[i];
    i++;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Pass 2: pin scan — hole-filled template regex against test sources
// ---------------------------------------------------------------------------

const STATIC_TEST_DIRS = [
  "packages/compiler/test",
  "tools",
  "packages/cli/test",
  "packages/lsp/test",
  "packages/playground/test",
  "packages/site/test",
  "packages/vscode/test",
];

function collectStaticTestFiles() {
  const out = [];
  for (const dir of STATIC_TEST_DIRS) {
    const abs = join(ROOT, dir);
    if (!existsSync(abs)) continue;
    for (const entry of readdirSync(abs)) {
      const p = join(abs, entry);
      if (statSync(p).isDirectory()) continue;
      if (/\.(test|spec)\.[cm]?[jt]s$/.test(entry)) out.push(p);
    }
  }
  const cc = join(ROOT, ".probe/claimcheck.mjs");
  if (existsSync(cc)) out.push(cc);
  return out.sort();
}

/** Escape then re-wildcard: a template with holes becomes a search regex. */
function templateRegex(template) {
  const parts = template
    .split("{}")
    .map((p) => p.replace(/^['"`\s]+/, "").replace(/['"`\s]+$/, ""))
    .map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(parts.filter((p) => p.length > 0).join("[^\"'`]{0,80}"));
}

function staticPinScan(sites, testFiles) {
  const contents = new Map(testFiles.map((f) => [f, readFileSync(f, "utf8")]));
  const flat = new Map([...contents].map(([f, t]) => [f, t.replace(/\s+/g, " ")]));
  for (const site of sites) {
    if (site.template.startsWith("<dynamic:") || site.template.startsWith("<expr:")) {
      site.staticPin = "dynamic-expr";
      site.pinFiles = [];
      continue;
    }
    const re = templateRegex(site.template);
    const hits = [];
    for (const [f, text] of flat) {
      if (re.test(text)) hits.push(f);
    }
    site.staticPin = hits.length > 0 ? "pinned" : "NONE";
    site.pinFiles = hits.map((f) => rel(f));
  }
}

// ---------------------------------------------------------------------------
// Pass 3: dynamic coverage — run each test file under the instrumenting hook
// ---------------------------------------------------------------------------

function collectDynamicTestFiles() {
  const out = [];
  const dirs = [join(ROOT, "packages/compiler/dist/test"), join(ROOT, "tools")];
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir)) {
      const p = join(dir, entry);
      if (statSync(p).isFile() && /\.(test|spec)\.[cm]?[jt]s$/.test(entry)) out.push(p);
    }
  }
  const cc = join(ROOT, ".probe/claimcheck.mjs");
  if (existsSync(cc)) out.push(cc);
  return out.sort();
}

function runDynamic() {
  const hook = pathToFileURL(join(ROOT, ".probe/diag-hook.mjs")).href;
  const testFiles = collectDynamicTestFiles();
  const logDir = mkdtempSync(join(tmpdir(), "rho-diagcensus-"));
  const perFile = new Map();
  try {
    for (const f of testFiles) {
      const log = join(logDir, `${rel(f).replace(/[^A-Za-z0-9]/g, "_")}.jsonl`);
      const res = spawnSync(
        process.execPath,
        ["--test", "--import", hook, "--test-reporter=dot", "--test-reporter-destination=stdout", f],
        { cwd: ROOT, env: { ...process.env, RHO_DIAG_LOG: log }, encoding: "utf8", timeout: 240_000 },
      );
      let recs = [];
      try {
        recs = readFileSync(log, "utf8")
          .split("\n")
          .filter((l) => l.trim())
          .map((l) => JSON.parse(l));
      } catch {}
      perFile.set(rel(f), { recs, failed: res.status !== 0 });
    }
  } finally {
    rmSync(logDir, { recursive: true, force: true });
  }
  return perFile;
}

/** Does a concrete emitted message correspond to a static template? */
function templateMatches(template, message) {
  if (template.startsWith("<dynamic:") || template.startsWith("<expr:")) return false;
  const parts = template.split("{}").map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(parts.join(".*")).test(message);
}

function rel(p) {
  return p.startsWith(ROOT) ? p.slice(ROOT.length + 1) : p;
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

function main() {
  const args = process.argv.slice(2);
  const staticOnly = args.includes("--static-only");
  const jsonIdx = args.indexOf("--json");

  const sites = extractSites();
  const testFiles = collectStaticTestFiles();
  staticPinScan(sites, testFiles);

  let dyn = null;
  let siteless = [];
  if (!staticOnly) {
    dyn = runDynamic();
    // Attribute each emitted message to the MOST SPECIFIC template (generic
    // templates like `expected {}, found {}` would otherwise swallow the
    // specific `expected 'in' after 'for x', found '5'` rows).
    const litChars = (t) => t.split("{}").join("").length;
    const sitesBySpecificity = [...sites].sort((a, b) => litChars(b.template) - litChars(a.template));
    const emittedBy = new Map();
    const unmatched = new Map();
    for (const [tf, { recs }] of dyn) {
      for (const r of recs) {
        let matched = false;
        for (const site of sitesBySpecificity) {
          if ((site.code ?? "") !== (r.code ?? "")) continue;
          if (templateMatches(site.template, r.message)) {
            const key = `${site.file}:${site.line}|${site.template}`;
            if (!emittedBy.has(key)) emittedBy.set(key, new Set());
            emittedBy.get(key).add(tf);
            matched = true;
            break;
          }
        }
        if (!matched) {
          const k = `${r.code ?? "-"}|${r.message}`;
          unmatched.set(k, (unmatched.get(k) ?? 0) + 1);
        }
      }
    }
    for (const site of sites) {
      const key = `${site.file}:${site.line}|${site.template}`;
      site.dynFiles = [...(emittedBy.get(key) ?? [])].sort();
    }
    siteless = [...unmatched.entries()].sort((a, b) => b[1] - a[1]);
  }

  // Aggregate rows per (code, template)
  const rows = new Map();
  for (const s of sites) {
    const k = `${s.code}|${s.template}`;
    if (!rows.has(k)) rows.set(k, { code: s.code, phase: s.phase, template: s.template, sites: [] });
    rows.get(k).sites.push(s);
  }

  const sorted = [...rows.values()].sort(
    (a, b) =>
      (a.code ?? "~").localeCompare(b.code ?? "~") || a.template.localeCompare(b.template),
  );

  const out = [];
  out.push("# rho diagnostic census (generated by .probe/diag-census.mjs — do not edit)\n");
  out.push(`Sources scanned: ${SOURCES.map((s) => s.file).join(", ")} + curated runtime/CLI sites`);
  out.push(
    `Diagnostic call sites: ${sites.length}; distinct (code, message) rows: ${sorted.length}\n`,
  );
  out.push("| code | phase | site(s) | message template | pinned by | emitted by N test files |");
  out.push("|---|---|---|---|---|---|");
  for (const r of sorted) {
    const first = r.sites[0];
    const locs =
      r.sites.length <= 3
        ? r.sites.map((s) => `${rel(s.file)}:${s.line}`).join(", ")
        : `${rel(first.file)}:${first.line} (+${r.sites.length - 1} more)`;
    const allDyn = dyn ? [...new Set(r.sites.flatMap((s) => s.dynFiles ?? []))] : [];
    let pin = first.staticPin;
    if (pin === "pinned" && first.pinFiles.length > 2) {
      pin = `${first.pinFiles.slice(0, 2).join(", ")} (+${first.pinFiles.length - 2} more)`;
    }
    out.push(
      `| ${r.code ?? "(runtime)"} | ${r.phase} | ${locs} | \`${r.template}\` | ${pin} | ${dyn ? allDyn.length : "-"} |`,
    );
  }
  if (siteless.length > 0) {
    out.push(`\n## Diagnostics emitted by tests but not matched to a static site\n`);
    for (const [k, n] of siteless) out.push(`- (${n}x) ${k}`);
  }
  const report = out.join("\n") + "\n";

  if (jsonIdx >= 0) {
    writeFileSync(args[jsonIdx + 1], JSON.stringify({ sites, rows: sorted, siteless }, null, 2));
  }
  writeFileSync(join(ROOT, ".probe/diag-census.out.txt"), report);
  console.log(report);
}

main();
