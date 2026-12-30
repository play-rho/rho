import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The compiler's browser-realm law, pinned at the sources (run
 * 52662106927's site leg red is the incident this test keeps dead): the
 * compiler rides the site's browser bundle (`assets/compiler.js`, plus
 * every page chunk and worker that imports the package at its own bundle
 * time), and a browser page has no `process` global, no `require`, and no
 * Node built-in modules. `legalizeOir` runs in every compile, so the
 * repair pass's bare `process.env.RHO_REPAIR_*` reads threw
 * `ReferenceError: process is not defined` on every page compile and took
 * the whole browser face down — 43 page tests, every one "The compiler
 * could not be loaded". The established browser-safe spelling reads the
 * knobs through a guarded `globalThis` property (incremental.ts and
 * pipeline-dev.ts carry it; the house comment names the same realm law).
 *
 * The pin holds the whole `src/` tree (minus the test files and the
 * deliberate `src/node/` driver subtree, whose header documents why it
 * stays out of the main entry) to:
 *
 * - no member access on the `process` identifier in code (`process.env`,
 *   `process.platform`, … — the shapes that throw in a page); the
 *   AudioWorklet callback's legitimate `process(inputs, outputs)` method
 *   name and the guarded `(globalThis as {…}).process` spelling pass;
 * - no import of a Node built-in module, bare or `node:`-prefixed.
 *
 * A small scanner blanks comments, string/template literals and regex
 * literals before the patterns run (doc text that names `process.env`
 * never trips the pin), while `${…}` interpolation content — code that
 * executes — stays visible, and the import check keeps string content
 * visible (the specifiers live in strings).
 */

/** The `src/`-relative path prefix that is deliberately Node-only and
 * never bundled (its header documents the seam). */
const NODE_ONLY_PREFIX = "node/";

/**
 * Collect every TypeScript source file under `src/`, tests excluded. The
 * suite runs from `dist/test/`, so the sources live two levels up; the
 * guards below keep a wrong path a loud failure instead of a vacuous
 * pass.
 */
const SRC_ROOT = join(import.meta.dirname, "..", "..", "src");
function sourceFiles(): string[] {
  const found: string[] = [];
  const walk = (dir: string, rel: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const relPath = rel === "" ? entry.name : `${rel}/${entry.name}`;
      if (entry.isDirectory()) walk(join(dir, entry.name), relPath);
      else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) {
        found.push(relPath);
      }
    }
  };
  walk(SRC_ROOT, "");
  return found.sort();
}

/**
 * Blank every region of `source` that is not code, keeping the output's
 * length and its newlines (so a violation reports the real line number).
 * Comments always blank; with `blankStrings` the string, template and
 * regex literals blank too, and without it their content stays visible
 * (the scanner still tracks the frames, so a `//` inside a string never
 * reads as a comment). `${…}` interpolation content inside a template is
 * code in both modes — it executes.
 */
function blankNonCode(source: string, blankStrings: boolean): string {
  const out = source.split("");
  const blank = (from: number, to: number): void => {
    if (!blankStrings) return;
    for (let j = from; j < to && j < out.length; j++) {
      if (out[j] !== "\n") out[j] = " ";
    }
  };
  // The last non-space code character and identifier chunk, for the
  // regex-literal-vs-division call.
  let prevCode = "";
  let prevWord = "";
  const expressionPosition = (): boolean => {
    switch (prevWord) {
      case "return":
      case "typeof":
      case "case":
      case "in":
      case "of":
      case "new":
      case "delete":
      case "void":
      case "do":
      case "else":
      case "yield":
      case "await":
      case "throw":
        return true;
    }
    return "(,=:[!&|?{};+-*%~^<>:".includes(prevCode);
  };
  // The mode stack: one root "code" frame, plus one frame per open
  // comment, string or template. A template's `${…}` pushes a code frame
  // of its own whose brace depth the closing `}` pops back to the
  // template.
  const stack: Array<{ mode: string; brace: number }> = [{ mode: "code", brace: 0 }];
  let i = 0;
  while (i < source.length) {
    const top = stack[stack.length - 1]!;
    const ch = source[i]!;
    const next = source[i + 1];
    if (top.mode === "code") {
      if (ch === "/" && next === "/") {
        stack.push({ mode: "//", brace: 0 });
        blank(i, i + 2);
        i += 2;
        continue;
      }
      if (ch === "/" && next === "*") {
        stack.push({ mode: "/*", brace: 0 });
        blank(i, i + 2);
        i += 2;
        continue;
      }
      if (ch === "'" || ch === '"' || ch === "`") {
        stack.push({ mode: ch, brace: 0 });
        blank(i, i + 1);
        i += 1;
        continue;
      }
      if (ch === "/" && next !== "=" && expressionPosition()) {
        // A regex literal: skip to the closing unescaped `/`, honouring
        // `[…]` character classes where `/` needs no escape.
        let j = i + 1;
        let inClass = false;
        let closed = false;
        while (j < source.length) {
          const c = source[j]!;
          if (c === "\\") j += 2;
          else if (c === "[") (inClass = true), j += 1;
          else if (c === "]") (inClass = false), j += 1;
          else if (c === "/" && !inClass) {
            closed = true;
            break;
          } else if (c === "\n") break; // unterminated: leave it as code
          else j += 1;
        }
        if (closed) {
          blank(i, j + 1);
          i = j + 1;
          prevCode = ")";
        } else {
          i += 1;
          prevCode = "/";
        }
        continue;
      }
      if (/\s/.test(ch)) {
        i += 1;
        continue;
      }
      if (/[A-Za-z0-9_$]/.test(ch)) {
        prevWord = (prevWord + ch).slice(-12);
      } else {
        prevWord = "";
      }
      prevCode = ch;
      if (ch === "{") top.brace += 1;
      if (ch === "}") {
        if (top.brace === 0 && stack.length > 1) {
          stack.pop(); // back into the template that opened `${`
          i += 1;
          continue;
        }
        top.brace -= 1;
      }
      i += 1;
      continue;
    }
    // Inside a comment, string or template: find its end.
    if (top.mode === "//") {
      if (ch === "\n") stack.pop();
      else blank(i, i + 1);
      i += 1;
      continue;
    }
    if (top.mode === "/*") {
      if (ch === "*" && next === "/") {
        blank(i, i + 2);
        stack.pop();
        i += 2;
      } else {
        blank(i, i + 1);
        i += 1;
      }
      continue;
    }
    // String or template body.
    if (ch === "\\") {
      blank(i, Math.min(i + 2, source.length));
      i += 2;
      continue;
    }
    if (ch === top.mode) {
      blank(i, i + 1);
      stack.pop();
      i += 1;
      continue;
    }
    if (top.mode === "`" && ch === "$" && next === "{") {
      stack.push({ mode: "code", brace: 0 });
      blank(i, i + 2);
      i += 2;
      continue;
    }
    blank(i, i + 1);
    i += 1;
  }
  return out.join("");
}

/** Line number (1-based) of `index` in `text`. */
const lineAt = (text: string, index: number): number =>
  text.slice(0, index).split("\n").length;

/** The raw source line a violation sits on, trimmed for the report. */
const rawLine = (rel: string, text: string, index: number): string => {
  const raw = readFileSync(join(SRC_ROOT, rel), "utf8");
  return `${rel}:${lineAt(text, index)} ${raw.split("\n")[lineAt(text, index) - 1]!.trim()}`;
};

describe("the compiler's browser realm", () => {
  it("walks the real source tree", () => {
    // Vacuity guard: a wrong path or a changed layout must red, never
    // pass over zero files.
    const files = sourceFiles();
    assert.ok(files.length > 100, `the source walk found only ${files.length} files`);
    assert.ok(files.includes("oir/legalize.ts"), "the walk missed oir/legalize.ts");
    assert.ok(files.includes("index.ts"), "the walk missed index.ts");
  });

  it("reads no member off the `process` identifier outside the guarded spelling", () => {
    const violations: string[] = [];
    for (const rel of sourceFiles()) {
      if (rel.startsWith(NODE_ONLY_PREFIX)) continue;
      const raw = readFileSync(join(SRC_ROOT, rel), "utf8");
      const code = blankNonCode(raw, true);
      const pattern = /\bprocess\s*(\.|\[)/g;
      let m: RegExpExecArray | null;
      while ((m = pattern.exec(code)) !== null) {
        violations.push(rawLine(rel, code, m.index));
      }
    }
    assert.deepEqual(
      violations,
      [],
      "a member access on `process` in the browser-reachable sources throws " +
        "ReferenceError in the site's browser bundle (run 52662106927's site " +
        "leg red is the precedent) — read host knobs through the guarded " +
        "`globalThis` spelling (incremental.ts, pipeline-dev.ts):\n" +
        violations.join("\n"),
    );
  });

  it("imports no Node built-in module outside the src/node driver subtree", () => {
    const violations: string[] = [];
    for (const rel of sourceFiles()) {
      if (rel.startsWith(NODE_ONLY_PREFIX)) continue;
      const raw = readFileSync(join(SRC_ROOT, rel), "utf8");
      // String content stays visible here (the specifiers live in
      // strings); only the comments blank, so doc text naming the modules
      // cannot trip the pattern.
      const noComments = blankNonCode(raw, false);
      const pattern =
        /(?:\bfrom\s|\bimport\s*\(\s*)["'](node:[\w./@-]+|fs|path|child_process|os|url|util|module|crypto|worker_threads|process|http|https|net|tls|dns|stream|readline|events)["']/g;
      let m: RegExpExecArray | null;
      while ((m = pattern.exec(noComments)) !== null) {
        violations.push(rawLine(rel, noComments, m.index));
      }
    }
    assert.deepEqual(
      violations,
      [],
      "a Node built-in import outside src/node/ breaks the browser bundle's " +
        "load (esbuild leaves the specifier, the page cannot resolve it) — " +
        "keep host disk access behind src/node/resolution.ts's seam:\n" +
        violations.join("\n"),
    );
  });
});
