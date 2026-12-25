import { describe, it } from "node:test";
import { LIBRARIES, unitNames } from "./package-catalog.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  compile,
  compileProject,
  instantiateRho,
  rhoWebAudioGroupFor,
} from "../packages/compiler/dist/src/index.js";
import { wasiFileRootImports } from "../packages/runtime/dist/index.js";
import { generateGlue } from "../packages/cli/dist/glue.js";
import { generateBuiltinsDoc } from "../packages/cli/dist/doc.js";
import { generateModuleDeclarations } from "../packages/vite-plugin/dist/index.js";
import { listExamples } from "./examples.mjs";
import { SYNTAX_GROUPS, SYNTAX_INVENTORY } from "./syntax-inventory.mjs";
import { SHARED_COPY } from "../packages/site/src/assets/i18n.ts";
import { LANDING_COPY } from "../packages/site/src/assets/landing-copy.ts";
import { BENCH_COPY } from "../packages/site/src/assets/bench-copy.ts";
import { PG_COPY } from "../packages/site/src/assets/pg-copy.ts";
import { INTEROP_COPY } from "../packages/site/src/assets/interop-copy.ts";
import { GUIDE_COPY } from "../packages/site/src/assets/guide-copy.ts";
import { START_COPY } from "../packages/site/src/assets/start-copy.ts";
import { ERRORS_COPY } from "../packages/site/src/assets/errors-copy.ts";
import { MODULES_COPY } from "../packages/site/src/assets/modules-copy.ts";
import { PUBLISHING_COPY } from "../packages/site/src/assets/publishing-copy.ts";
import { CLI_COPY } from "../packages/site/src/assets/cli-copy.ts";
import { PERF_COPY } from "../packages/site/src/assets/perf-copy.ts";
import { GLOSSARY_COPY } from "../packages/site/src/assets/glossary-copy.ts";
import { MIGRATION_COPY } from "../packages/site/src/assets/migration-copy.ts";
import { COOKBOOK_COPY } from "../packages/site/src/assets/cookbook-copy.ts";
import { FAQ_COPY } from "../packages/site/src/assets/faq-copy.ts";
import { CHEATSHEET_COPY } from "../packages/site/src/assets/cheatsheet-copy.ts";
import { EXAMPLES_COPY } from "../packages/site/src/assets/examples-copy.ts";
import { STD_COPY } from "../packages/site/src/assets/std-copy.ts";
import { STD_UNIT_COPY } from "../packages/site/src/assets/std-unit-copy.ts";
// The unit pages' per-unit layer is generated (prepare.mjs writes it next
// to the pages' bodies); the tests read it like any hand-written layer.
import { STD_UNIT_PAGES_COPY } from "../packages/site/app/data/generated/std-unit-copy.ts";
import { SCRATCH_ROOT } from "../packages/cli/test/scratch-root.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const DIST = join(ROOT, "packages", "site", "dist");
const EXAMPLES = join(ROOT, "examples");
const STD = join(ROOT, "packages", "std", "src");

const examples = new Map(
  [
    ...listExamples(EXAMPLES),
    ...listExamples(join(ROOT, "lab", "kernels", "bench")),
  ].map((example) => [example.file, example]),
);

/** The text of a highlighted code block, with its tags and entities removed. */
function plainCode(html) {
  return html
    .replace(/<\/?span[^>]*>/g, "")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

/** Decode the five entities the pages' static text may use. */
function decodeEntities(text) {
  return text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");
}

/** Every code card of a built page, with its attribute head and code text. */
function cardsOf(page) {
  return [
    ...page.matchAll(
      /<figure class="code-card[^"]*"([^>]*)>([\s\S]*?)<\/figure>/g,
    ),
  ].map(([, head, body]) => {
    const code =
      /<pre class="code"><code>([\s\S]*?)<\/code><\/pre>/.exec(body)?.[1] ?? "";
    return { head, body, code: plainCode(code) };
  });
}

/** Compile one page snippet, run its main, and answer value + leak count. */
/**
 * The std unit an import path names, under any spelling the pages or the
 * repo may carry — the same law the site's own runtime fetcher implements
 * (packages/site/src/assets/std-units.ts): the pages' `data-needs` are
 * authored in the first-class `std/<name>` spelling, the shown sources may
 * carry the historical `std/<name>.rho` / `../std/<name>.rho` / bare
 * sibling spellings, and the in-memory key stays the path as written.
 */
function stdUnitName(imported) {
  const std = /^(?:\.\.\/)?std\/([\w-]+?)(?:\.rho)?$/.exec(imported);
  if (std !== null) return std[1];
  const bare = /^([\w-]+?)(?:\.rho)?$/.exec(imported);
  return bare === null ? undefined : bare[1];
}

/** The import paths a rho source declares, in order — aliased spellings
 * (`import "std/io" as traits;`) carry the same path. */
function declaredImportsOf(source) {
  return [
    ...source.matchAll(/^\s*import\s+"([^"]+)"(?:\s+as\s+[\w.]+)?;\s*$/gm),
  ].map((match) => match[1] ?? "");
}

/** The [package, module] pair a `<pkg>/<module>` need names, per the catalog. */
function libUnitOf(imported) {
  const pair = /^([\w-]+)\/([\w-]+?)(?:\.rho)?$/.exec(imported);
  if (pair === null) return undefined;
  const [pkg, mod] = [pair[1], pair[2]];
  const lib = LIBRARIES.find((entry) => entry.pkg === pkg);
  return lib !== undefined && lib.modules.includes(mod)
    ? [pkg, mod]
    : undefined;
}

// A unit's composite: a file module's own text, a directory module's files
// joined entry first the way the compiler joins them — the module law's
// both shapes under one flat text, exactly what the runtime fetcher serves.
function unitText(dir, name) {
  const flat = join(dir, `${name}.rho`);
  if (existsSync(flat)) return readFileSync(flat, "utf8");
  const entry = join(dir, name, "mod.rho");
  if (!existsSync(entry))
    throw new Error(`no module answers for ${name} under ${dir}`);
  const parts = [readFileSync(entry, "utf8")];
  const walk = (base, prefix) => {
    for (const item of readdirSync(base, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      if (
        item.isFile() &&
        item.name.endsWith(".rho") &&
        !item.name.endsWith(".test.rho")
      ) {
        if (item.name === "mod.rho" && prefix === "") continue;
        parts.push(readFileSync(join(base, item.name), "utf8"));
      } else if (
        item.isDirectory() &&
        existsSync(join(base, item.name, "mod.rho"))
      ) {
        walk(join(base, item.name), `${prefix}${item.name}/`);
      }
    }
  };
  walk(join(dir, name), "");
  return parts.join("\n");
}

async function runSnippet(source, needs, externs, fsFiles) {
  let compiled;
  if (needs.length > 0) {
    const files = new Map([["main.rho", source]]);
    // The fetch walks the import closure, exactly the runtime fetcher's
    // law (std-units.ts fetchStdUnit): a fetched unit's own imports join
    // too — a std unit's bare siblings under `std/`, a package module's
    // bare siblings under its package, a dependency spelling by its key.
    const queue = [];
    for (const unit of needs) {
      const lib = libUnitOf(unit);
      const name = lib !== undefined ? lib[1] : stdUnitName(unit);
      const dir =
        lib !== undefined
          ? join(ROOT, "packages", "rho-libs", lib[0], "src")
          : STD;
      const sourceText = unitText(dir, name);
      // Every key is .rho-formed — the same law the site's runtime fetcher
      // implements (std-units.ts registerUnit): a bare `std/<name>` key
      // would answer an import's `std/<name>` probe AND its `std/<name>.rho`
      // probe, and the candidate law refuses an import with two answers.
      const keys =
        lib !== undefined
          ? [`${lib[0]}/${name}.rho`]
          : [`std/${name}.rho`, `../std/${name}.rho`, `${name}.rho`];
      for (const key of keys) {
        if (!files.has(key)) files.set(key, sourceText);
      }
      queue.push({ from: keys[0], text: sourceText });
    }
    while (queue.length > 0) {
      const { from, text } = queue.shift();
      const fromPkg =
        from.includes("/") && !from.startsWith("std/")
          ? from.split("/")[0]
          : undefined;
      for (const imported of declaredImportsOf(text)) {
        let target;
        if (imported.startsWith("std/")) {
          target = `std/${stdUnitName(imported)}.rho`;
        } else if (libUnitOf(imported) !== undefined) {
          target = `${imported}.rho`;
        } else if (imported.includes("/")) {
          continue;
        } else {
          // A bare sibling: the importing unit's own tier.
          target =
            fromPkg !== undefined
              ? `${fromPkg}/${imported}.rho`
              : `std/${imported}.rho`;
        }
        if (files.has(target)) continue;
        const pair = /^([\w-]+)\/([\w-]+)\.rho$/.exec(target);
        const dir =
          pair !== null && pair[1] !== "std"
            ? join(ROOT, "packages", "rho-libs", pair[1], "src")
            : STD;
        const name =
          pair !== null && pair[1] !== "std"
            ? pair[2]
            : target.slice(4, -".rho".length);
        const sourceText = unitText(dir, name);
        files.set(target, sourceText);
        queue.push({ from: target, text: sourceText });
      }
    }
    // The PROJECT compile, exactly the runtime's shape: the file map holds
    // the `.rho`-formed keys, and a bare sibling inside a fetched module
    // joins against that module's display path's directory.
    const checked = compileProject(source, {
      path: "main.rho",
      resolve: (path, importingFile) => {
        // The law the browser resolver (project.ts projectResolver) runs:
        // a candidate carrying a directory reads as written (the
        // dependency-routed spellings the map keys hold), a bare sibling
        // joins against the importing file's directory — and a dir-less
        // root's bare unit falls back to the std tier's canonical key
        // (the map's `std/<stem>.rho`), exactly the single-file scope.
        const cut = importingFile.lastIndexOf("/");
        const target =
          path.includes("/") || cut === -1
            ? path
            : `${importingFile.slice(0, cut)}/${path}`;
        const text =
          files.get(target) ??
          (cut === -1 ? files.get(`std/${path}`) : undefined);
        if (text === undefined) return null;
        return { source: text, display: target };
      },
    });
    compiled = checked.result;
  } else {
    compiled = compile(source);
  }
  assert.equal(
    compiled.ok,
    true,
    `the website shows a snippet that does not compile:\n${compiled.diagnostics
      .map((d) => `${d.severity}: ${d.message}`)
      .join("\n")}\n---\n${source}`,
  );
  // An externs-bearing snippet instantiates with the host functions its page
  // itself ships (the rho-env module card), exactly as the plugin's glue
  // would receive them. The built-in host audio graph rides the same
  // instantiate, bound exactly when the module declares the namespace —
  // the law the site's own run worker follows (run-worker.ts): a std/webaudio
  // card renders through the deterministic offline engine here, as it does
  // in the browser. A card with a seeded file root (`data-fs-input`) binds
  // the same in-memory preview1 root the page binds (docs-cards.ts: the
  // seed's `input.txt` is the one file the file-seam examples open), so the
  // card answers here exactly what the browser run and `rho run` answer.
  const audio = rhoWebAudioGroupFor(compiled.wasm.slice());
  const stdout = { text: "" };
  const fsRoot =
    fsFiles === undefined
      ? undefined
      : wasiFileRootImports(fsFiles, (text, fd) => {
          if (fd === 1) stdout.text += text;
        });
  const imports = {
    ...(audio?.imports ?? {}),
    ...(externs ?? {}),
    ...(fsRoot !== undefined ? fsRoot.imports : {}),
  };
  const instance = await instantiateRho(
    compiled.wasm.slice(),
    (chunk, fd) => {
      if (fd === 1) stdout.text += chunk;
    },
    undefined,
    Object.keys(imports).length > 0 ? { imports } : undefined,
  );
  audio?.attach(instance);
  fsRoot?.attach(instance);
  const value = instance.exports.main
    ? instance.exports.main() === undefined
      ? undefined // the unit shape: main answers nothing, the run exits 0
      : String(instance.exports.main())
    : undefined;
  const live = instance.exports.__rho_live_objects
    ? instance.exports.__rho_live_objects()
    : undefined;
  return { value, live, stdout: stdout.text };
}

/**
 * A page card that carries a JavaScript/TypeScript module snippet (its
 * `data-name` is referenced by another card's `data-externs`): load its
 * default export the way an app would — Node strips the types of the shown
 * `.ts` snippet.
 */
const moduleSnippets = new Map();
async function moduleSnippetOf(pagePath, cards, name) {
  const key = `${pagePath}.${name}`;
  if (!moduleSnippets.has(key)) {
    const card = cards.find((c) =>
      new RegExp(`data-name="${name}"`).test(c.head),
    );
    assert.ok(card, `no module snippet card named '${name}'`);
    const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-site-module-"));
    const file = join(dir, `${name}.ts`);
    writeFileSync(file, card.code);
    moduleSnippets.set(key, (await import(pathToFileURL(file).href)).default);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
  return moduleSnippets.get(key);
}

/** The pages and the copy layers each one's bundle registers. */
const PAGES = [
  { path: "index.html", layers: [SHARED_COPY, LANDING_COPY] },
  { path: "playground/index.html", layers: [SHARED_COPY, PG_COPY] },
  { path: "docs/start/index.html", layers: [SHARED_COPY, START_COPY] },
  { path: "docs/guide/index.html", layers: [SHARED_COPY, GUIDE_COPY] },
  { path: "docs/errors/index.html", layers: [SHARED_COPY, ERRORS_COPY] },
  { path: "docs/modules/index.html", layers: [SHARED_COPY, MODULES_COPY] },
  { path: "docs/publishing/index.html", layers: [SHARED_COPY, PUBLISHING_COPY] },
  { path: "docs/cli/index.html", layers: [SHARED_COPY, CLI_COPY] },
  { path: "docs/perf/index.html", layers: [SHARED_COPY, PERF_COPY] },
  { path: "docs/glossary/index.html", layers: [SHARED_COPY, GLOSSARY_COPY] },
  { path: "docs/migration/index.html", layers: [SHARED_COPY, MIGRATION_COPY] },
  { path: "docs/cookbook/index.html", layers: [SHARED_COPY, COOKBOOK_COPY] },
  { path: "docs/faq/index.html", layers: [SHARED_COPY, FAQ_COPY] },
  {
    path: "docs/cheatsheet/index.html",
    layers: [SHARED_COPY, CHEATSHEET_COPY],
  },
  { path: "docs/interop/index.html", layers: [SHARED_COPY, INTEROP_COPY] },
  { path: "docs/examples/index.html", layers: [SHARED_COPY, EXAMPLES_COPY] },
  { path: "std/index.html", layers: [SHARED_COPY, STD_COPY] },
  // The std units' generated reference pages: same honesty pins as the
  // other generated pages, one per unit. The unit pages register the
  // shared chrome, STD_UNIT_COPY and the generated per-unit layer; the
  // key-resolution test below runs over them too, so the layers ride
  // here. (A unit page imports no example cards; the card walks skip it.)
  ...unitNames(STD).map((unit) => ({
    path: `std/${unit}/index.html`,
    layers: [SHARED_COPY, STD_UNIT_COPY, STD_UNIT_PAGES_COPY],
  })),
  { path: "bench/index.html", layers: [SHARED_COPY, BENCH_COPY] },
];

describe("site docs: the pages only show code that is real", () => {
  const pages = new Map(
    PAGES.map(({ path }) => [path, readFileSync(join(DIST, path), "utf8")]),
  );

  it("every page exists in the built site", () => {
    for (const { path } of PAGES) {
      assert.ok(existsSync(join(DIST, path)), `${path} was not built`);
    }
  });

  it("example cards show real example files verbatim, with their documented result", () => {
    let checked = 0;
    for (const [path, page] of pages) {
      for (const card of cardsOf(page)) {
        const file = /data-example="([^"]+)"/.exec(card.head)?.[1];
        if (file === undefined) continue;
        const example = examples.get(file);
        assert.ok(
          example !== undefined,
          `${path} shows '${file}', which is not in examples/`,
        );
        assert.equal(
          card.code,
          example.program,
          `${path}: '${file}' is not shown verbatim`,
        );
        if (/data-badge/.test(card.body)) {
          const badge = /<span class="card-expect">→ (.+?)<\/span>/.exec(
            card.body,
          )?.[1];
          const stated = /data-expect="([^"]+)"/.exec(card.head)?.[1];
          assert.ok(
            stated !== undefined,
            `${path}: '${file}' badge card states no data-expect`,
          );
          assert.equal(
            badge,
            stated,
            `${path}: '${file}' badge disagrees with its data-expect`,
          );
        }
        checked += 1;
      }
    }
    assert.ok(
      checked >= 40,
      `expected the gallery, guide and landing cards, found ${checked}`,
    );
  });

  for (const [path, page] of pages) {
    const cards = cardsOf(page);
    for (const [index, card] of cards.entries()) {
      if (!/data-inline/.test(card.head)) continue;
      const name =
        /data-name="([^"]+)"/.exec(card.head)?.[1] ?? `inline card ${index}`;
      const needs = (/data-needs="([^"]+)"/.exec(card.head)?.[1] ?? "")
        .split(/\s+/)
        .filter(Boolean);
      const externsName = /data-externs="([^"]+)"/.exec(card.head)?.[1];
      const expect = /data-expect="([^"]+)"/.exec(card.head)?.[1];
      // The card's seeded file root (`data-fs-input` names the bytes of
      // input.txt — the guide renderer writes the attribute, the browser
      // runner seeds the in-memory root over it): the harness binds the
      // same root, so a file-reading card runs against the same bytes
      // here that the browser run answers over.
      const fsInput = /data-fs-input="([^"]*)"/.exec(card.head)?.[1];
      const fsFiles =
        fsInput === undefined
          ? undefined
          : {
              "input.txt": decodeEntities(fsInput).replaceAll("&#10;", "\n"),
            };
      it(`${path}: inline snippet '${name}' compiles, runs cleanly and returns its documented result`, async () => {
        assert.equal(
          card.code.includes("<span"),
          false,
          `${name}: the snippet was never highlighted`,
        );
        const externs =
          externsName === undefined
            ? undefined
            : await moduleSnippetOf(path, cards, externsName);
        const { value, live, stdout } = await runSnippet(
          card.code,
          needs,
          externs,
          fsFiles,
        );
        assert.equal(live, 0, `${name} left heap objects alive`);
        if (expect !== undefined) {
          // A unit-main card documents its printed output (the exact
          // stdout); a status main documents the value it returns.
          if (value === undefined) {
            assert.equal(
              stdout,
              expect,
              `${name} printed '${stdout}', the page documents '${expect}'`,
            );
          } else {
            assert.equal(
              value,
              expect,
              `${name} returns '${value}', the page documents '${expect}'`,
            );
          }
        }
      });
    }
  }

  // A project card carries several `<pre class="code" data-file="…">`
  // panes — a multi-file program the page compiles as one project with
  // main.rho as the root, the way the CLI compiles a directory. The
  // browser selftest runs it; this Node leg holds the same law in the
  // fast suite, so the card cannot rot behind the Chrome skip.
  for (const [path, page] of pages) {
    const cards = cardsOf(page);
    for (const [index, card] of cards.entries()) {
      if (!/data-project/.test(card.head)) continue;
      const name =
        /data-name="([^"]*)"/.exec(card.head)?.[1] ?? `project card ${index}`;
      const expect = /data-expect="([^"]*)"/.exec(card.head)?.[1];
      it(`${path}: project card '${name}' compiles as one project, runs cleanly and returns its documented result`, async () => {
        const files = new Map();
        for (const [, file, code] of card.body.matchAll(
          /<pre class="code" data-file="([^"]*)"><code>([\s\S]*?)<\/code><\/pre>/g,
        )) {
          files.set(file, plainCode(code));
        }
        assert.ok(
          files.has("main.rho"),
          `${name}: the project card carries a main.rho pane`,
        );
        const project = compileProject(files.get("main.rho"), {
          path: "main.rho",
          resolve: (imported) =>
            files.get(imported) ?? files.get(`${imported}.rho`) ?? null,
        });
        assert.equal(
          project.result.ok,
          true,
          project.result.ok
            ? ""
            : `the website shows a project that does not compile:\n${project.result.diagnostics
                .map((d) => `${d.severity}: ${d.message}`)
                .join("\n")}`,
        );
        const stdout = { text: "" };
        const instance = await instantiateRho(
          project.result.wasm.slice(),
          (chunk, fd) => {
            if (fd === 1) stdout.text += chunk;
          },
        );
        const value = instance.exports.main
          ? instance.exports.main() === undefined
            ? undefined // the unit shape: main answers nothing
            : String(instance.exports.main())
          : undefined;
        assert.equal(
          instance.exports.__rho_live_objects(),
          0,
          `${name} left heap objects alive`,
        );
        if (expect !== undefined) {
          // A unit-main project card documents its printed output; a
          // status main documents the value it returns.
          if (value === undefined) {
            assert.equal(
              stdout.text,
              expect,
              `${name} printed '${stdout.text}', the page documents '${expect}'`,
            );
          } else {
            assert.equal(
              value,
              expect,
              `${name} returns '${value}', the page documents '${expect}'`,
            );
          }
        }
      });
    }
  }

  it("every badge card carries a documented result", () => {
    for (const [path, page] of pages) {
      for (const card of cardsOf(page)) {
        if (!/data-badge/.test(card.head)) continue;
        // The badge states the documented result: a single-line output as
        // `→ <line>`, a multi-line one as `prints <N> lines`, a status main
        // as `exit <N>`, the stderr lesson as `writes stderr` — the digest
        // the build derived from the card's `data-expect` contract.
        assert.match(
          card.body,
          /<span class="card-expect">(→ .+?|prints \d+ lines?|exit \d+|writes stderr)<\/span>/,
          `${path}: a badge card documents no result`,
        );
      }
    }
  });

  it("the interop page's generated files are what rho build --web writes for the demo module", async () => {
    const page = pages.get("docs/interop/index.html");
    const textarea =
      /<textarea id="demo-source"[^>]*>([\s\S]*?)<\/textarea>/.exec(page);
    assert.ok(textarea, "the demo module textarea");
    const source = decodeEntities(textarea[1]).replace(/^\n/, "");
    const compiled = compile(source);
    assert.equal(compiled.ok, true, "the demo module compiles");
    // The page shows real `rho build --web` output: the sibling module's
    // name rides the generated declarations, as the command's own build
    // passes it (see prepare.mjs).
    const generated = generateGlue(
      compiled.wasm,
      WebAssembly.Module.imports(new WebAssembly.Module(compiled.wasm.slice())),
      { moduleName: "library", wasmName: "library.wasm" },
    );
    assert.ok(
      generated !== undefined,
      "the demo module carries a rho_abi section",
    );

    // The declarations card, verbatim.
    const dtsCard = cardsOf(page).find((card) =>
      card.body.includes("library.d.ts"),
    );
    assert.ok(dtsCard, "the declarations card");
    assert.equal(
      dtsCard.code,
      generated.dts,
      "the shown .d.ts is not the generated file",
    );

    // The glue excerpt: byte-exact excerpt of the real glue, method for method.
    const jsCard = cardsOf(page).find((card) =>
      card.body.includes("library.js — excerpt"),
    );
    assert.ok(jsCard, "the glue excerpt card");
    const shown = jsCard.code;
    for (const method of shown.split("\n\n")) {
      const name = /^  const ([a-zA-Z0-9_]+) = \(/.exec(method)?.[1];
      assert.ok(
        name,
        `excerpt member does not open with a generated method: ${method.slice(0, 60)}`,
      );
      assert.ok(
        generated.js.includes(`${method}\n`),
        `the shown method '${name}' is not an excerpt of the generated glue`,
      );
    }

    // The CLI session lines: real byte count, real export count, the CLI's words.
    const out = /<span class="out">([\s\S]*?)<\/span>/.exec(page)?.[1] ?? "";
    const lines = decodeEntities(out).split("\n");
    assert.deepEqual(
      lines,
      [
        `wrote library.wasm (${compiled.wasm.length} bytes)`,
        `wrote library.js (glue, ${generated.exports} export${generated.exports === 1 ? "" : "s"})`,
        "wrote library.d.ts (glue declarations)",
      ],
      "the shown build session is not what the CLI prints for this module",
    );
  });

  it("the interop page's usage example works against the real generated glue", async () => {
    const page = pages.get("docs/interop/index.html");
    const textarea =
      /<textarea id="demo-source"[^>]*>([\s\S]*?)<\/textarea>/.exec(page);
    const source = decodeEntities(textarea[1]).replace(/^\n/, "");
    const compiled = compile(source);
    assert.equal(compiled.ok, true, "the demo module compiles");
    const generated = generateGlue(
      compiled.wasm,
      WebAssembly.Module.imports(new WebAssembly.Module(compiled.wasm.slice())),
      { moduleName: "library", wasmName: "library.wasm" },
    );

    const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-site-glue-"));
    try {
      // The usage card's call, verbatim: loadLibrary() called bare reads
      // library.wasm from beside the glue — the wasm sits there, and no
      // bytes are passed anywhere.
      writeFileSync(join(dir, "library.wasm"), compiled.wasm);
      writeFileSync(join(dir, "library.js"), generated.js);
      const glue = await import(pathToFileURL(join(dir, "library.js")).href);
      const lib = await glue.loadLibrary();
      assert.equal(lib.add(6, 7), 13);
      // The i64 parameter law: a plain safe integer crosses (the glue
      // converts with BigInt(v)), the bigint spelling crosses the same way,
      // and the result answers bigint either way.
      assert.equal(lib.fib(30), 832040n);
      assert.equal(lib.fib(30n), 832040n);
      assert.equal(lib.shout("rho"), "Hello, rho!");
      assert.equal(lib.checksum(new Uint8Array([1, 2, 3])), 6);
      assert.throws(
        () => lib.add(2 ** 31, 0),
        (error) =>
          error instanceof TypeError &&
          error.message ===
            "add: parameter 'a' must be an i32 (integer in [-2147483648, 2147483647])",
        "the usage card's refused call must raise exactly that TypeError",
      );
      assert.equal(lib.liveObjects(), 0, "clean calls leave nothing behind");
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }

    // And the usage card shows those very calls, with those very answers.
    const usage = cardsOf(page).find((card) => card.body.includes("app.mjs"));
    assert.ok(usage, "the usage card");
    for (const line of [
      'import { loadLibrary } from "./library.js";',
      "const lib = await loadLibrary();",
      "lib.add(6, 7);                        // 13",
      "lib.fib(30);                          // 832040n — a safe integer in, a bigint out",
      'lib.shout("rho");                     // "Hello, rho!"',
      "lib.checksum(new Uint8Array([1, 2, 3])); // 6",
    ]) {
      assert.ok(
        usage.code.includes(line),
        `the usage card must show: ${line}`,
      );
    }
    // The card's file names no module path it has to manage: no readFile,
    // no module-path argument — the comment may mention the sibling file,
    // the CODE never touches it.
    assert.ok(
      !usage.code.includes("readFile"),
      "the usage card reads no module file",
    );
    assert.ok(
      !usage.code.includes('"./library.wasm"'),
      "the usage card names no module path",
    );
  });

  it("the vite section shows the plugin story: install line, config, externs host, app calls", () => {
    const page = pages.get("docs/interop/index.html");
    assert.match(
      page,
      /npm install -D @play-rho\/vite-plugin/,
      "the install line",
    );

    const cards = cardsOf(page);
    const config = cards.find((card) => card.body.includes("vite.config.mjs"));
    assert.ok(config, "the vite config card");
    for (const line of [
      'import { rhoPlugin } from "@play-rho/vite-plugin";',
      'rhoPlugin({ externs: "./src/rho-env" })',
    ]) {
      assert.ok(
        config.code.includes(line),
        `the config card must show: ${line}`,
      );
    }

    const env = cards.find((card) => card.body.includes("src/rho-env.ts"));
    assert.ok(env, "the externs host card");
    for (const line of [
      'import type { AppRhoImports } from "./app.rho";',
      "const env: AppRhoImports = {",
      "scale: (n) => n * 2,",
      "tag: (name) => `<<${name}>>`,",
    ]) {
      assert.ok(
        env.code.includes(line),
        `the externs card must show: ${line}`,
      );
    }

    const app = cards.find((card) => card.body.includes("src/main.ts"));
    assert.ok(app, "the app card");
    for (const line of [
      'import { greet, liveObjects, main, setWrite } from "./app.rho";',
      "setWrite((text) => {",
      'greet("vite");',
      "const status = main();",
    ]) {
      assert.ok(
        app.code.includes(line),
        `the app card must show: ${line}`,
      );
    }
  });

  it("the vite section's declarations card is what the plugin writes beside the section's module", () => {
    const page = pages.get("docs/interop/index.html");
    const cards = cardsOf(page);
    const appCard = cards.find((card) =>
      /data-name="vite-app\.rho"/.test(card.head),
    );
    assert.ok(appCard, "the section's module card");
    const compiled = compile(appCard.code);
    assert.equal(compiled.ok, true, "the section's module compiles");
    const generated = generateModuleDeclarations(compiled.wasm, {
      moduleName: "app",
    });
    assert.ok(generated !== undefined, "the module carries a rho_abi section");
    const dtsCard = cards.find((card) =>
      card.body.includes("app.rho.d.ts — generated"),
    );
    assert.ok(dtsCard, "the generated declarations card");
    assert.equal(
      dtsCard.code,
      generated,
      "the shown .d.ts is not what the plugin generates",
    );
    // The declared surface names the module's real API: the pub fns, main,
    // the externs interface — the story the section tells. The vite
    // flavor's wrappers are lazy (the wasm loads on the first wrapper
    // call), so the declarations say Promise throughout.
    for (const line of [
      "export declare const twice: (n: number) => Promise<number>;",
      "export declare const greet: (name: string) => Promise<string>;",
      "export declare const main: () => Promise<number>;",
      '"scale"(n: number): number;',
      '"tag"(name: string): string | null;',
    ]) {
      assert.ok(
        generated.includes(line),
        `the generated .d.ts must spell: ${line}`,
      );
    }
  });

  it("the vite section's no-bundler card runs against the real compiler runtime", () => {
    const page = pages.get("docs/interop/index.html");
    const cards = cardsOf(page);
    const appCard = cards.find((card) =>
      /data-name="vite-app\.rho"/.test(card.head),
    );
    const nodeCard = cards.find((card) =>
      card.body.includes("app.mjs — no bundler"),
    );
    assert.ok(nodeCard, "the no-bundler card");

    // The source the card runs: the section's own module, verbatim. No
    // .wasm step — the card's whole point is source in, report out.
    const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-site-nobundler-"));
    try {
      writeFileSync(join(dir, "app.rho"), appCard.code);
      // The shown specifier is what an installed app uses; the test points
      // it at the workspace's compiler, same API, same runtime.
      const code = nodeCard.code.replaceAll(
        '"@play-rho/compiler"',
        JSON.stringify(
          pathToFileURL(
            join(ROOT, "packages", "compiler", "dist", "src", "index.js"),
          ).href,
        ),
      );
      writeFileSync(join(dir, "app.mjs"), code);
      const run = spawnSync(process.execPath, [join(dir, "app.mjs")], {
        encoding: "utf8",
        cwd: dir,
      });
      assert.equal(run.status, 0, `the no-bundler card failed: ${run.stderr}`);
      assert.equal(
        run.stdout,
        "rho ready\nmain() → 24\n",
        "the card's documented output",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("the node section's documented command runs: node --import @play-rho/register app.mjs", () => {
    const page = pages.get("docs/interop/index.html");
    const cards = cardsOf(page);
    const appCard = cards.find((card) =>
      card.body.includes("app.mjs — the import is the whole setup"),
    );
    assert.ok(appCard, "the register app card");

    // The documented flow, end to end: the app card verbatim imports a
    // math.rho whose main prints "rho ready" and returns double(42) — the
    // terminal block's own numbers — through the real register package,
    // resolved the way an installed app resolves it (a node_modules link).
    const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-site-node-"));
    try {
      mkdirSync(join(dir, "node_modules", "@play-rho"), { recursive: true });
      symlinkSync(
        join(ROOT, "packages", "register"),
        join(dir, "node_modules", "@play-rho", "register"),
        "dir",
      );
      writeFileSync(
        join(dir, "math.rho"),
        'pub fn double(x: i32) -> i32 { x * 2 }\n\nfn main() -> i32 {\n  println("rho ready");\n  double(42)\n}\n',
      );
      const app = appCard.code;
      assert.ok(
        app.includes('from "./math.rho"'),
        "the card imports the module",
      );
      writeFileSync(join(dir, "app.mjs"), app);
      const run = spawnSync(
        process.execPath,
        ["--import", "@play-rho/register", "app.mjs"],
        {
          cwd: dir,
          encoding: "utf8",
        },
      );
      assert.equal(
        run.status,
        0,
        `the documented command failed:\n${run.stderr || run.stdout}`,
      );
      // The terminal block's documented output, exactly.
      assert.equal(run.stdout, "rho ready\n84\n");
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("the node section's refusal card is what a broken file actually prints", () => {
    const page = pages.get("docs/interop/index.html");
    const cards = cardsOf(page);
    const refusalCard = cards.find((card) =>
      card.body.includes("a broken file refuses with a diagnostic"),
    );
    assert.ok(refusalCard, "the refusal card");

    // The card's text claims to be Node's own report: run the exact broken
    // file the card shows and hold the card to the run's stderr.
    const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-site-node-broken-"));
    try {
      mkdirSync(join(dir, "node_modules", "@play-rho"), { recursive: true });
      symlinkSync(
        join(ROOT, "packages", "register"),
        join(dir, "node_modules", "@play-rho", "register"),
        "dir",
      );
      writeFileSync(
        join(dir, "bad.rho"),
        "fn helper() -> i32 { 1 }\n\nfn main() -> i32 { nope }\n",
      );
      writeFileSync(
        join(dir, "app.mjs"),
        'import { main } from "./bad.rho";\nmain();\n',
      );
      const run = spawnSync(
        process.execPath,
        ["--import", "@play-rho/register", "app.mjs"],
        {
          cwd: dir,
          encoding: "utf8",
        },
      );
      assert.notEqual(run.status, 0, "the broken file must refuse");
      assert.ok(
        run.stderr.includes(refusalCard.code),
        `the card drifted from the real refusal:\n${run.stderr}`,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("the node section's esbuild card builds the same file, and the bundle runs", async () => {
    const page = pages.get("docs/interop/index.html");
    const cards = cardsOf(page);
    const esbuildCard = cards.find((card) =>
      card.body.includes("the same file through esbuild"),
    );
    assert.ok(esbuildCard, "the esbuild card");
    for (const line of [
      'import { rhoEsbuildPlugin } from "@play-rho/esbuild-plugin";',
      "plugins: [rhoEsbuildPlugin()]",
    ]) {
      assert.ok(
        esbuildCard.code.includes(line),
        `the esbuild card must show: ${line}`,
      );
    }

    const dir = mkdtempSync(join(SCRATCH_ROOT, "rho-site-node-esbuild-"));
    try {
      // The card's entry name and the module it imports, resolved through
      // the workspace's own esbuild and esbuild-plugin packages.
      writeFileSync(
        join(dir, "math.rho"),
        'pub fn double(x: i32) -> i32 { x * 2 }\n\nfn main() -> i32 {\n  println("rho ready");\n  double(42)\n}\n',
      );
      // The card verbatim, its two specifiers pointed at the workspace's own
      // packages (the names an installed app writes are unchanged).
      const app = esbuildCard.code
        .replace(
          'import esbuild from "esbuild";',
          `import esbuild from ${JSON.stringify(pathToFileURL(join(ROOT, "node_modules", "esbuild", "lib", "main.js")).href)};`,
        )
        .replace(
          'import { rhoEsbuildPlugin } from "@play-rho/esbuild-plugin";',
          `import { rhoEsbuildPlugin } from ${JSON.stringify(pathToFileURL(join(ROOT, "packages", "esbuild-plugin", "dist", "index.js")).href)};`,
        )
        .replace(
          'entryPoints: ["app.mjs"]',
          `entryPoints: [${JSON.stringify(join(dir, "app.mjs"))}]`,
        )
        .replace(
          'outfile: "out/app.js"',
          `outfile: ${JSON.stringify(join(dir, "out", "app.js"))}`,
        )
        // The plugin's build-start declaration pass walks absWorkingDir (the
        // process cwd when the option is absent): the card's verbatim code
        // inherits this test's cwd — the repo root — and would drop a .d.ts
        // beside every .rho source in the checkout. Pin the scratch dir, the
        // same law the plugin's own tests follow (their builds pin
        // absWorkingDir so the walk never touches the runner's cwd).
        .replace(
          "plugins: [rhoEsbuildPlugin()]",
          `absWorkingDir: ${JSON.stringify(dir)}, plugins: [rhoEsbuildPlugin()]`,
        );
      writeFileSync(
        join(dir, "app.mjs"),
        'import lib, { double, main } from "./math.rho";\n\ndouble(42);\nconst status = main();\n\nconsole.log(status);\n',
      );
      const buildFile = join(dir, "build.mjs");
      writeFileSync(buildFile, app);
      const build = spawnSync(process.execPath, [buildFile], {
        encoding: "utf8",
      });
      assert.equal(
        build.status,
        0,
        `the documented build failed:\n${build.stderr || build.stdout}`,
      );
      const run = spawnSync(process.execPath, [join(dir, "out", "app.js")], {
        encoding: "utf8",
      });
      assert.equal(
        run.status,
        0,
        `the bundle failed:\n${run.stderr || run.stdout}`,
      );
      assert.equal(
        run.stdout,
        "rho ready\n84\n",
        "the same documented output as the register flow",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  // The landing's library teaser (module card + generated .d.ts card) moved
  // to the interop page in the landing trim — the interop page owns that
  // story now
  // (its own live demo, pinned by the vite-section tests above), and the
  // std reference moved to the generated per-unit pages the std suite pins.
  // No landing teaser test: there is no teaser module on the landing anymore.

  it("the landing lab table matches the committed lab baseline, date and method included", () => {
    const page = pages.get("index.html");
    const baseline = JSON.parse(
      readFileSync(join(ROOT, "lab", "results", "baseline.json"), "utf8"),
    );
    const kernels = baseline.kernels;
    assert.ok(
      kernels && Object.keys(kernels).length >= 4,
      "the baseline records the kernels",
    );

    // The page rounds each time to one decimal, half away from zero — the
    // same convention the lab's own README prints. Fixed here so a re-measure
    // makes this test (not a human) catch a stale table.
    const ms = (value) =>
      (Math.round(Number(value.toFixed(2)) * 10) / 10).toFixed(1);

    const block =
      /<div class="lab-block" id="lab">([\s\S]*?)<\/div>\s*<\/div>\s*<\/section>/.exec(
        page,
      );
    assert.ok(block, "the landing page has the lab block");
    // The block's own markup, whitespace-normalized, so the row law below is
    // about structure, not about the source's indentation.
    const blockHtml = block[1].replace(/\s+/g, " ");
    const rows = [
      ...blockHtml.matchAll(
        /<tr data-lab="([a-z0-9]+)"> <th scope="row">([^<]*)<\/th> <td class="num">([^<]*)<\/td> <td class="num">([^<]*)<\/td> <td class="num">([^<]*)<\/td> <td class="num">([^<]*)<\/td> <\/tr>/g,
      ),
    ];
    assert.deepEqual(
      rows.map((row) => row[1]),
      Object.keys(kernels),
      "the table lists exactly the kernels the baseline records, in order",
    );
    for (const [, name, label, rho, rust, js, ratio] of rows) {
      const kernel = kernels[name];
      assert.ok(kernel, `the baseline has no kernel '${name}'`);
      assert.equal(
        decodeEntities(rho).trim(),
        ms(kernel.rho_ms),
        `${name}: the rho ms column is stale`,
      );
      assert.equal(
        decodeEntities(rust).trim(),
        ms(kernel.rust_ms),
        `${name}: the Rust ms column is stale`,
      );
      assert.equal(
        decodeEntities(js).trim(),
        ms(kernel.js_ms),
        `${name}: the JavaScript ms column is stale`,
      );
      assert.equal(
        decodeEntities(ratio).trim(),
        String(kernel.ratio_rust),
        `${name}: the rho ÷ Rust column is stale`,
      );
      // The row's label names the kernel and carries a parameter sketch that
      // draws its head figure from the baseline's own params text.
      assert.ok(
        label.startsWith(`${name} ·`),
        `${name}: the row label does not name the kernel`,
      );
      const head = kernel.params.match(/\d+/)?.[0];
      assert.ok(
        head !== undefined && label.includes(head),
        `${name}: the label's parameters ignore the baseline ('${kernel.params}')`,
      );
    }

    // The date and one method line travel with the numbers, and the lab
    // itself is one click away. The note's <code> wrapper around
    // performance.now is markup, not part of the quoted words.
    const note =
      /<p class="lab-note muted"[^>]*>([\s\S]*?)<\/p>/.exec(block[1])?.[1] ??
      "";
    const noteText = decodeEntities(plainCode(note))
      .replace(/<\/?code>/g, "")
      .replace(/\s+/g, " ");
    assert.ok(
      noteText.includes(baseline.date),
      `the note must quote the measurement date (${baseline.date})`,
    );
    assert.match(
      noteText,
      /Min of 9 wall-clock runs after 3 warm-ups \(performance\.now\), churn-guarded/,
      "the note must quote the baseline's timing method",
    );
    assert.match(
      note,
      /href="https:\/\/github\.com\/play-rho\/rho\/tree\/master\/lab"/,
      "the note must link to the repository's lab/ directory",
    );
  });

  it("the std reference is generated from the units themselves, and the copy matches", () => {
    // The module law's both shapes: the unit names the module tree holds —
    // the file modules' stems and the directory modules' names.
    const units = unitNames(STD);
    // The index: one card per unit, each linking the unit's own page
    // relatively and carrying the unit's English tagline — the same text
    // the copy layer localizes on the switch (docs-cards swaps it in), so
    // pin the shipped text and the dictionary together.
    const index = pages.get("std/index.html");
    const cards = [
      ...index.matchAll(
        /<a class="std-unit-card" href="([a-z0-9]+)\/">([\s\S]*?)<\/a>/g,
      ),
    ];
    assert.deepEqual(
      cards.map(([, unit]) => unit).sort(),
      [...units].sort(),
      "one card per unit (the pages section them in the build's canonical order)",
    );
    for (const [, unit, rawBody] of cards) {
      const tagline =
        /<span class="std-unit-card-desc" data-std-unit="[a-z0-9]+">([\s\S]*?)<\/span>/.exec(
          rawBody,
        )?.[1] ?? "";
      assert.ok(
        tagline.length > 0,
        `std/${unit}: no tagline on the index card`,
      );
      assert.equal(
        decodeEntities(tagline),
        STD_COPY.en[`std.unit.${unit}`],
        `std/${unit}: the copy layer's English tagline drifted from the generated one`,
      );
    }
    // Each unit's page: one anchored entry per pub fn the unit's source
    // declares, each signature the source's own, and the tagline as the
    // page's lede — the reference is rho doc's output over that source,
    // nothing hand-maintained. (`pub fn name[` covers the generic forms.)
    for (const unit of units) {
      const page = pages.get(`std/${unit}/index.html`);
      const source = unitText(STD, unit);
      const declared = [
        ...source.matchAll(
          /^pub (?:async )?fn ([A-Za-z_][A-Za-z0-9_]*)(?=[[(])/gm,
        ),
      ].map((m) => m[1]);
      const shown = [
        ...page.matchAll(
          /<article class="api-item" id="fn-([A-Za-z_][A-Za-z0-9_]*)">/g,
        ),
      ].map((m) => m[1]);
      assert.deepEqual(
        shown,
        declared,
        `std/${unit}: the page's function list is not the unit's`,
      );
      for (const name of shown) {
        assert.ok(
          source.includes(`pub fn ${name}(`) ||
            source.includes(`pub fn ${name}[`) ||
            source.includes(`pub async fn ${name}(`) ||
            source.includes(`pub async fn ${name}[`),
          `std/${unit}'s page shows 'pub fn ${name}' which the source does not declare`,
        );
      }
      const tagline =
        /<p class="lede" data-i18n="std-unit\.tagline\.[a-z0-9]+">([\s\S]*?)<\/p>/.exec(
          page,
        )?.[1] ?? "";
      assert.equal(
        decodeEntities(tagline),
        STD_COPY.en[`std.unit.${unit}`],
        `std/${unit}: the page's lede drifted from the unit's tagline`,
      );
      assert.ok(
        page.includes(`<summary>std/${unit}.rho · `) ||
          page.includes(`<summary>std/${unit}/ · `),
        `std/${unit}: the source panel does not name the unit's file`,
      );
    }

    // The units the runnable cards import were copied beside the assets. A
    // need is spelled the way the card's import spells it (`std/<name>`, the
    // declared std dependency's route, or `<pkg>/<module>` for a @rho-libs
    // package — the assets root holds both, the packages under
    // assets/std/<pkg>/<module>.rho).
    const needs = new Set(
      [...pages.values()].flatMap((p) =>
        [...p.matchAll(/data-needs="([^"]+)"/g)].flatMap(([, list]) =>
          list.split(/\s+/),
        ),
      ),
    );
    for (const unit of needs) {
      const lib = libUnitOf(unit);
      const name =
        lib !== undefined
          ? `${lib[0]}/${lib[1]}.rho`
          : `${stdUnitName(unit)}.rho`;
      assert.ok(
        name !== undefined,
        `a data-needs entry is not a library unit: '${unit}'`,
      );
      assert.ok(
        existsSync(join(DIST, "assets", "std", name)),
        `dist is missing the unit '${unit}'`,
      );
    }
  });

  it("the cheat sheet renders every syntax-inventory construct and every Option/Result method", () => {
    // The completeness law: the page's syntax table is
    // generated one row per inventory entry and the method tables from the
    // compiler's builtin tables — the build cannot omit a construct, and
    // this pin holds the built page to both inventories independently.
    const page = pages.get("docs/cheatsheet/index.html");
    const syntaxSection =
      /<section class="guide-stop" id="syntax">([\s\S]*?)<\/section>/.exec(
        page,
      )?.[1] ?? "";
    const rows = [...syntaxSection.matchAll(/<tr><td class="cheat-code">/g)];
    assert.equal(
      rows.length,
      SYNTAX_INVENTORY.length,
      `the syntax table carries ${rows.length} rows for ${SYNTAX_INVENTORY.length} inventory entries`,
    );
    for (const group of SYNTAX_GROUPS) {
      assert.ok(
        page.includes(`data-i18n="${group.key}"`),
        `the syntax table lost the '${group.key}' group header`,
      );
    }
    for (const entry of SYNTAX_INVENTORY) {
      for (const spelling of entry.spellings) {
        // The build's esc(): `&`, `<`, `>` only — quotes ship raw.
        const shown = spelling
          .replaceAll("&", "&amp;")
          .replaceAll("<", "&lt;")
          .replaceAll(">", "&gt;");
        assert.ok(
          page.includes(shown),
          `the syntax table lost '${spelling}' (${entry.file})`,
        );
      }
    }
    // The Option/Result tables: the methods the compiler's own builtin
    // tables carry, by name — the signatures' spellings ride the page as
    // the tables render them.
    const builtins = generateBuiltinsDoc();
    for (const [typeName, display] of [
      ["Option", "Option[T]"],
      ["Result", "Result[T, E]"],
    ]) {
      const type = builtins.types.find(
        (candidate) => candidate.name === typeName,
      );
      assert.ok(
        type !== undefined,
        `the builtin tables carry no '${typeName}'`,
      );
      for (const method of type.methods) {
        assert.ok(
          page.includes(
            method.signature
              .replaceAll("&", "&amp;")
              .replaceAll("<", "&lt;")
              .replaceAll(">", "&gt;"),
          ),
          `the cheat sheet lost ${display}'s ${method.name}`,
        );
      }
    }
  });

  it("every page's data-i18n keys resolve in its own copy layers, in both languages", () => {
    // Same key registered twice would silently shadow; the dictionaries are
    // hand-maintained, so collisions are refused here.
    const seen = new Map();
    for (const layer of [
      SHARED_COPY,
      LANDING_COPY,
      PG_COPY,
      INTEROP_COPY,
      GUIDE_COPY,
      COOKBOOK_COPY,
      FAQ_COPY,
      EXAMPLES_COPY,
      STD_COPY,
      STD_UNIT_COPY,
      STD_UNIT_PAGES_COPY,
      BENCH_COPY,
    ]) {
      for (const lang of ["en", "zh"]) {
        for (const key of Object.keys(layer[lang])) {
          const owner = seen.get(`${lang}:${key}`);
          assert.ok(
            owner === undefined,
            `key '${key}' (${lang}) is declared by two layers: ${owner}`,
          );
          seen.set(`${lang}:${key}`, layer.constructor?.name ?? "layer");
        }
      }
      assert.deepEqual(
        Object.keys(layer.zh).sort(),
        Object.keys(layer.en).sort(),
        "a copy layer's languages carry different keys",
      );
      for (const lang of ["en", "zh"]) {
        for (const [key, value] of Object.entries(layer[lang])) {
          assert.ok(value.trim().length > 0, `${lang} '${key}' is empty`);
        }
      }
    }
    for (const { path, layers } of PAGES) {
      const html = pages.get(path);
      const merged = (lang) =>
        Object.assign({}, ...layers.map((layer) => layer[lang]));
      for (const [, attribute] of html.matchAll(
        /data-i18n(?:-html|-attr)?="([^"]+)"/g,
      )) {
        const keys = attribute.includes(":")
          ? attribute
              .split(";")
              .map((pair) => pair.slice(pair.indexOf(":") + 1))
          : [attribute];
        for (const key of keys) {
          assert.ok(
            key in merged("en"),
            `${path}: key '${key}' is missing from the page's copy`,
          );
          assert.ok(
            key in merged("zh"),
            `${path}: key '${key}' is missing in Chinese`,
          );
        }
      }
    }
  });
});
