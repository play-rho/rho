import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as compiler from "@play-rho/compiler";
import { STD_ROOT, stdUnits, unitComposite } from "../../../tools/package-catalog.mjs";
import { listExamples } from "../../../tools/examples.mjs";
import { EXAMPLE_CATALOG } from "../../../examples/catalog.ts";

/**
 * The built site's own laws, held against `dist/` in Node — the checks the
 * browser leg repeats against the served pages, run here where the fast
 * suite can afford them (the canonical loop builds before testing; without
 * a build the file skips with a named reason, like the std-units file's
 * shipped-assets check):
 *
 * - link integrity across every built page: every relative `src`/`href`
 *   resolves to a file the build produced, no URL is page-absolute, every
 *   same-page `#anchor` names an id the page ships, and — the gap the
 *   build's own walk leaves — every CROSS-PAGE `path#anchor` names an id
 *   the target page ships. A link that resolves to the right file but a
 *   dead anchor lands a visitor at the top of the wrong section; here it
 *   fails the fast suite instead.
 * - the search index agrees with the pages it indexes: every entry's route
 *   is a built page and its anchor an id on it, no entry spells a
 *   page-absolute URL (the client resolves entries against the site root —
 *   a leading slash escapes the /rho/ sub-path), titles equal the pages'
 *   own, (title, url) pairs are unique, every canonical page carries its
 *   page-level entry and the /spec alias stays out.
 * - the generated reference pages are complete: every unit and every
 *   library module the manifests list renders a page carrying an article
 *   for every pub fn, struct, enum and trait `rho doc` reports on the
 *   module's current source, and the generated per-page copy layers carry
 *   the same key laws as the hand-written ones (parity, coverage, and the
 *   taglines the hand layers carry).
 * - the changelog and the spec pages render the whole sources: every
 *   release heading and every `##` chapter of the markdown files appears
 *   on its page with its anchor and its TOC link.
 * - the spec page's diagnostics table is the compiler registry's own
 *   render: the rendered page's code set equals DIAGNOSTIC_CODES exactly
 *   (registry → site build → page, both routes), every row carries its
 *   errors-page anchor, and the page's hand-written source fragment pins
 *   no code at all — the drift the old hand-ported table carried is
 *   structurally impossible again.
 */

const SITE = fileURLToPath(new URL("../", import.meta.url));
const DIST = join(SITE, "dist");
const GENERATED = join(SITE, "app", "data", "generated");
const REPO = fileURLToPath(new URL("../../../", import.meta.url));

const READY =
  existsSync(join(DIST, "search-index.json")) && existsSync(join(GENERATED, "std-units.json"));
const SKIP = READY
  ? false
  : "the site is not built — the fast suite's canonical loop builds first (pnpm build)";

/** Every built page as its route (`""` for the landing, `std/json` under std/). */
function builtPages() {
  const routes = [];
  const walk = (rel) => {
    for (const entry of readdirSync(join(DIST, rel), { withFileTypes: true })) {
      const child = rel === "" ? entry.name : `${rel}/${entry.name}`;
      if (entry.isDirectory()) walk(child);
      else if (entry.name === "index.html") routes.push(child.slice(0, -"/index.html".length));
    }
  };
  walk("");
  return routes.sort();
}

/** The route's key in the search index's own spelling ("" stays ""). */
const indexUrlOf = (route) => (route === "" ? "" : `${route}/`);

/** The ids one built page ships. */
const idsOf = (html) => new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));

/** postprocess's stripTags, for deriving a page's index title from its markup. */
function stripTags(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/g, " ")
    .replace(/<pre[\s\S]*?<\/pre>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&")
    .replace(/\s+/g, " ")
    .trim();
}

describe("the built pages' link integrity", { skip: SKIP }, () => {
  it("every relative src/href resolves to a built file or a shipped anchor, and no URL is page-absolute", () => {
    const pages = builtPages();
    const idsByRoute = new Map(pages.map((route) => [route, idsOf(readFileSync(join(DIST, route, "index.html"), "utf8"))]));
    for (const route of pages) {
      const file = join(DIST, route, "index.html");
      const html = readFileSync(file, "utf8");
      const isRedirect = html.includes("data-redirect");
      const ownIds = idsByRoute.get(route);
      for (const [, url] of html.matchAll(/\b(?:src|href)="([^"]+)"/g)) {
        if (url.startsWith("#")) {
          if (!isRedirect) {
            assert.ok(
              ownIds.has(url.slice(1)),
              `${route}/ links '${url}', which the page does not render`,
            );
          }
          continue;
        }
        assert.doesNotMatch(
          url,
          /^\/(?!\/)/,
          `${route}/: '${url}' is page-absolute — every URL must be relative so the site works under any path`,
        );
        if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(url)) continue;
        const hashAt = url.indexOf("#");
        const pathPart = (hashAt === -1 ? url : url.slice(0, hashAt)).split("?")[0];
        const anchor = hashAt === -1 ? undefined : url.slice(hashAt + 1);
        const target = join(dirname(file), pathPart);
        assert.ok(existsSync(target), `${route}/ refers to '${url}', which the build did not produce`);
        if (anchor !== undefined) {
          const rel = target.slice(DIST.length).replaceAll("\\", "/");
          let targetRoute = rel;
          if (targetRoute.endsWith("/index.html")) targetRoute = targetRoute.slice(0, -"/index.html".length);
          if (targetRoute.endsWith("/")) targetRoute = targetRoute.slice(0, -1);
          if (targetRoute.startsWith("/")) targetRoute = targetRoute.slice(1);
          const targetIds = idsByRoute.get(targetRoute === "" ? "" : targetRoute);
          assert.ok(
            targetIds !== undefined && targetIds.has(anchor),
            `${route}/ links '${url}', whose target page does not render the anchor '${anchor}'`,
          );
        }
      }
    }
  });

  it("every redirect page carries the mark and lands on a built canonical page", () => {
    for (const route of builtPages()) {
      const html = readFileSync(join(DIST, route, "index.html"), "utf8");
      if (!html.includes("data-redirect")) continue;
      const refresh = /<meta http-equiv="refresh" content="0; url=([^"]+)"/.exec(html);
      assert.ok(refresh !== null, `${route}/ carries no meta refresh`);
      assert.doesNotMatch(refresh[1], /^\/(?!\/)/, `${route}/'s refresh target must be relative`);
      const target = join(DIST, route, refresh[1]);
      assert.ok(
        existsSync(join(target, "index.html")),
        `${route}/ redirects to '${refresh[1]}', which the build did not produce as a page`,
      );
    }
  });
});

describe("the search index agrees with the pages it indexes", { skip: SKIP }, () => {
  const entries = JSON.parse(readFileSync(join(DIST, "search-index.json"), "utf8"));

  it("every entry resolves: its route is a built page, its anchor an id on it, no URL page-absolute", () => {
    const pages = builtPages();
    const idsByRoute = new Map(pages.map((route) => [route, idsOf(readFileSync(join(DIST, route, "index.html"), "utf8"))]));
    for (const entry of entries) {
      assert.equal(typeof entry.t, "string", "every entry carries a string title");
      assert.ok(entry.t.length > 0, `an entry for ${entry.u} has an empty title`);
      assert.ok(entry.p?.length > 0, `the entry '${entry.t}' carries no page label`);
      assert.equal(typeof entry.x, "string", `the entry '${entry.t}' carries no snippet`);
      assert.doesNotMatch(
        entry.u,
        /^\/(?!\/)/,
        `the entry '${entry.t}' spells '${entry.u}' — a page-absolute URL escapes the /rho/ sub-path when the client resolves it against the site root`,
      );
      const hashAt = entry.u.indexOf("#");
      const route = hashAt === -1 ? (entry.u === "" ? "" : entry.u.replace(/\/$/, "")) : entry.u.slice(0, hashAt).replace(/\/$/, "");
      const anchor = hashAt === -1 ? undefined : entry.u.slice(hashAt + 1);
      assert.ok(idsByRoute.has(route), `the entry '${entry.t}' names '${entry.u}', which is not a built page`);
      if (anchor !== undefined) {
        assert.ok(
          idsByRoute.get(route).has(anchor),
          `the entry '${entry.t}' anchors '${anchor}', which ${route}/ does not render`,
        );
      }
    }
  });

  it("no (title, url) pair ships twice — a query never returns the same section twice", () => {
    const seen = new Map();
    for (const entry of entries) {
      const key = `${entry.t}\n${entry.u}`;
      assert.ok(!seen.has(key), `the index carries '${entry.t}' -> '${entry.u}' twice`);
      seen.set(key, entry);
    }
  });

  it("every canonical page carries its page-level entry with the page's own title; the /spec alias stays out", () => {
    const byUrl = new Map(entries.map((entry) => [entry.u, entry]));
    const canonical = builtPages().filter((route) => route !== "spec");
    for (const route of canonical) {
      const html = readFileSync(join(DIST, route, "index.html"), "utf8");
      const isRedirect = html.includes("data-redirect");
      if (isRedirect) {
        assert.equal(byUrl.get(indexUrlOf(route)), undefined, `the redirect page ${route}/ must stay out of the index`);
        continue;
      }
      const entry = byUrl.get(indexUrlOf(route));
      assert.ok(entry !== undefined, `no search entry for the ${route || "landing"} page`);
      const raw = /<title>([\s\S]*?)<\/title>/.exec(html)[1];
      const title = stripTags(raw).replace(/^rho — /, "");
      assert.equal(entry.t, title, `the ${route || "landing"} entry's title went stale against the page's own`);
      assert.ok(entry.x.length > 0, `the ${route || "landing"} entry carries no description`);
    }
    assert.equal(byUrl.get("spec/"), undefined, "the /spec alias must stay out of the index");
  });

  it("every std unit and every libs route the manifests list is searchable under its label", () => {
    const byUrl = new Map(entries.map((entry) => [entry.u, entry]));
    const units = JSON.parse(readFileSync(join(GENERATED, "std-units.json"), "utf8")).units;
    for (const unit of units) {
      const entry = byUrl.get(`std/${unit}/`);
      assert.ok(entry !== undefined, `no search entry for the std/${unit} page`);
      assert.ok(entry.t.includes(unit), `the std/${unit} entry's title lost the unit's name`);
      assert.equal(entry.p, "Std", `the std/${unit} entry carries the wrong page label`);
    }
    const manifest = JSON.parse(readFileSync(join(GENERATED, "libs-manifest.json"), "utf8"));
    for (const route of manifest.routes) {
      const entry = byUrl.get(`${route}/`);
      assert.ok(entry !== undefined, `no search entry for the ${route} page`);
      assert.equal(entry.p, "Libs", `the ${route} entry carries the wrong page label`);
    }
  });
});

describe("the generated reference pages carry every documented member", { skip: SKIP }, () => {
  /** `rho doc` over one module's composite source, through the built generator. */
  async function docOf(source, name, path) {
    const { generateApiDoc } = await import(pathToFileURL(join(REPO, "packages", "cli", "dist", "doc.js")).href);
    const doc = generateApiDoc(source, { name, path });
    assert.deepEqual(doc.diagnostics, [], `${path} does not parse, so its page cannot document it`);
    return doc;
  }

  /** Every documented member's article id must be on the built page. */
  async function assertPageDocuments(route, source, name, path) {
    const html = readFileSync(join(DIST, route, "index.html"), "utf8");
    const ids = new Set([...html.matchAll(/<article class="api-item" id="([^"]+)">/g)].map((m) => m[1]));
    const doc = await docOf(source, name, path);
    const missing = [];
    for (const fn of doc.functions) if (!ids.has(`fn-${fn.name}`)) missing.push(`fn ${fn.name}`);
    for (const type of [...doc.structs, ...doc.enums, ...doc.traits]) {
      if (!ids.has(`type-${type.name}`)) missing.push(`type ${type.name}`);
    }
    assert.deepEqual(missing, [], `${route}/ does not document: ${missing.join(", ")}`);
  }

  it("the manifests list exactly the repo's modules", async () => {
    const units = JSON.parse(readFileSync(join(GENERATED, "std-units.json"), "utf8")).units;
    assert.deepEqual(
      [...units].sort(),
      [...stdUnits()].sort(),
      "the site's std manifest and the repo's std tree disagree",
    );
    const manifest = JSON.parse(readFileSync(join(GENERATED, "libs-manifest.json"), "utf8"));
    const LIB_PKG = new Map(
      JSON.parse(readFileSync(join(GENERATED, "std-lib-modules.ts"), "utf8").match(/= (.*);/s)[1]),
    );
    for (const [pkg, mods] of LIB_PKG) {
      assert.ok(manifest.packages.includes(pkg), `the libs manifest lost the ${pkg} package`);
      for (const mod of mods) {
        assert.ok(manifest.routes.includes(`libs/${pkg}/${mod}`), `the libs manifest lost the ${pkg}/${mod} route`);
      }
    }
  });

  it("every std unit's page documents every pub fn, struct, enum and trait of the unit's current source", async () => {
    const units = JSON.parse(readFileSync(join(GENERATED, "std-units.json"), "utf8")).units;
    for (const unit of units) {
      await assertPageDocuments(`std/${unit}`, unitComposite(STD_ROOT, unit), unit, `std/${unit}`);
    }
  });

  it("every libs module's page documents every pub fn, struct, enum and trait of the module's current source", async () => {
    const manifest = JSON.parse(readFileSync(join(GENERATED, "libs-manifest.json"), "utf8"));
    const compositeOf = (root, name) => {
      const flat = join(root, `${name}.rho`);
      if (existsSync(flat)) return readFileSync(flat, "utf8");
      const entry = join(root, name, "mod.rho");
      if (!existsSync(entry)) return undefined;
      const parts = [readFileSync(entry, "utf8")];
      const walk = (base, prefix) => {
        for (const item of readdirSync(base, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
          if (item.isFile() && item.name.endsWith(".rho") && !item.name.endsWith(".test.rho")) {
            if (item.name === "mod.rho" && prefix === "") continue;
            parts.push(readFileSync(join(base, item.name), "utf8"));
          } else if (item.isDirectory() && existsSync(join(base, item.name, "mod.rho"))) {
            walk(join(base, item.name), `${prefix}${item.name}/`);
          }
        }
      };
      walk(join(root, name), "");
      return parts.join("\n");
    };
    for (const route of manifest.routes) {
      const bare = route.slice("libs/".length);
      if (manifest.packages.includes(bare)) continue; // the package hub page documents the tree, not items
      const [pkg, mod, sub] = bare.split("/");
      // The source root the relocation gave every @rho-libs package: the
      // modules live under the package's src/.
      const holder = sub === undefined ? join(REPO, "packages", "rho-libs", pkg, "src") : join(REPO, "packages", "rho-libs", pkg, "src", mod);
      const name = sub === undefined ? mod : sub;
      const source = compositeOf(holder, name);
      assert.ok(source !== undefined, `${route}: no module source answers under packages/rho-libs (the package src/ root): ${bare}`);
      await assertPageDocuments(route, source, name, route);
    }
  });

  it("the generated per-page copy layers carry both languages for every listed page, with the hand layers' taglines", async () => {
    const { STD_UNIT_PAGES_COPY } = await import(pathToFileURL(join(GENERATED, "std-unit-copy.ts")).href);
    const { LIBS_PKG_PAGES_COPY, LIB_UNIT_PAGES_COPY } = await import(
      pathToFileURL(join(GENERATED, "libs-unit-copy.ts")).href
    );
    const { STD_COPY } = await import(pathToFileURL(join(SITE, "src", "assets", "std-copy.ts")).href);
    const { LIBS_COPY } = await import(pathToFileURL(join(SITE, "src", "assets", "libs-copy.ts")).href);
    for (const [name, copy] of [
      ["STD_UNIT_PAGES_COPY", STD_UNIT_PAGES_COPY],
      ["LIBS_PKG_PAGES_COPY", LIBS_PKG_PAGES_COPY],
      ["LIB_UNIT_PAGES_COPY", LIB_UNIT_PAGES_COPY],
    ]) {
      const en = Object.keys(copy.en);
      const zh = Object.keys(copy.zh);
      assert.deepEqual(
        [...en].sort(),
        [...zh].sort(),
        `${name}: the generated layer's English and Chinese key sets drifted apart`,
      );
      for (const key of en) {
        assert.ok(copy.en[key]?.trim()?.length > 0, `${name}: '${key}' has an empty English value`);
        assert.ok(copy.zh[key]?.trim()?.length > 0, `${name}: '${key}' has an empty Chinese value`);
      }
    }
    const units = JSON.parse(readFileSync(join(GENERATED, "std-units.json"), "utf8")).units;
    for (const unit of units) {
      for (const key of [`std-unit.title.${unit}`, `std-unit.meta.${unit}`, `std-unit.tagline.${unit}`]) {
        assert.ok(key in STD_UNIT_PAGES_COPY.en && key in STD_UNIT_PAGES_COPY.zh, `STD_UNIT_PAGES_COPY lost '${key}'`);
      }
      assert.equal(
        STD_UNIT_PAGES_COPY.en[`std-unit.tagline.${unit}`],
        STD_COPY.en[`std.unit.${unit}`],
        `std/${unit}: the generated tagline drifted from the hand-written one`,
      );
      assert.equal(
        STD_UNIT_PAGES_COPY.zh[`std-unit.tagline.${unit}`],
        STD_COPY.zh[`std.unit.${unit}`],
        `std/${unit}: the generated Chinese tagline drifted from the hand-written one`,
      );
    }
    const manifest = JSON.parse(readFileSync(join(GENERATED, "libs-manifest.json"), "utf8"));
    for (const pkg of manifest.packages) {
      for (const key of [`libs-pkg.title.${pkg}`, `libs-pkg.meta.${pkg}`]) {
        assert.ok(key in LIBS_PKG_PAGES_COPY.en && key in LIBS_PKG_PAGES_COPY.zh, `LIBS_PKG_PAGES_COPY lost '${key}'`);
      }
    }
    for (const route of manifest.routes) {
      const bare = route.slice("libs/".length);
      if (manifest.packages.includes(bare)) continue;
      for (const key of [`lib-unit.title.${bare}`, `lib-unit.meta.${bare}`]) {
        assert.ok(key in LIB_UNIT_PAGES_COPY.en && key in LIB_UNIT_PAGES_COPY.zh, `LIB_UNIT_PAGES_COPY lost '${key}'`);
      }
      // The module's tagline rides the hand-written libs layer (the
      // generated title and meta are the formulaic frames around it).
      for (const lang of ["en", "zh"]) {
        assert.ok(
          LIBS_COPY[lang][`lib.tagline.${bare}`]?.trim()?.length > 0,
          `LIBS_COPY.${lang} lost the ${bare} module's tagline`,
        );
      }
    }
  });
});

describe("the changelog page renders the whole CHANGELOG.md", { skip: SKIP }, () => {
  const markdown = readFileSync(join(REPO, "CHANGELOG.md"), "utf8");
  const html = readFileSync(join(DIST, "changelog", "index.html"), "utf8");

  /** Every `## [version] - date` heading of the markdown, as its page slug. */
  const releasesOf = () => {
    const releases = [];
    for (const raw of markdown.split("\n")) {
      const match = /^## \[(.+?)\](?: - (.+))?$/.exec(raw.trim());
      if (match !== null) {
        releases.push({
          version: match[1],
          date: match[2] ?? "",
          slug: match[1] === "Unreleased" ? "unreleased" : `v${match[1]}-${match[2] ?? ""}`,
        });
      }
    }
    return releases;
  };

  it("every release heading renders a section with the slug law, and carries its sections", () => {
    const loose = [];
    let kinds = 0;
    let inRelease = false;
    for (const raw of markdown.split("\n")) {
      const line = raw.trimEnd();
      if (/^## \[(.+?)\](?: - (.+))?$/.test(line.trim())) {
        inRelease = true;
        kinds = 0;
      } else if (/^### /.test(line.trim())) {
        if (inRelease) kinds += 1;
      } else if (/^##(?!#) /.test(line.trim())) {
        loose.push(line.trim());
      }
    }
    assert.deepEqual(loose, [], "CHANGELOG.md carries h2 lines outside the release grammar — the page parser drops them silently");
    const releases = releasesOf();
    assert.ok(releases.length >= 1, "CHANGELOG.md declares no release");
    const ids = releases.map((release) => release.slug);
    const rendered = [...html.matchAll(/<section class="release" id="([^"]+)">/g)].map((m) => m[1]);
    assert.deepEqual(
      rendered,
      ids,
      "the changelog page's release sections drifted from the markdown's release headings",
    );
    // Each release's `### kind` headings render one h3 apiece.
    const sections = html.split(/<section class="release" id="/).slice(1);
    const perRelease = [];
    for (const raw of markdown.split("\n")) {
      const line = raw.trimEnd();
      if (/^## \[(.+?)\](?: - (.+))?$/.test(line.trim())) perRelease.push(0);
      else if (/^### /.test(line.trim()) && perRelease.length > 0) perRelease[perRelease.length - 1] += 1;
    }
    for (const [at, count] of perRelease.entries()) {
      const body = sections[at];
      const renderedKinds = [...body.matchAll(/<h3 class="release-kind">/g)].length;
      assert.equal(
        renderedKinds,
        count,
        `release ${ids[at]}: the page renders ${renderedKinds} kind headings for the markdown's ${count}`,
      );
    }
  });

  it("the TOC links every release exactly once", () => {
    const ids = releasesOf().map((release) => release.slug);
    const tocLinks = [...html.matchAll(/<a href="#([^"]+)">/g)]
      .map((m) => m[1])
      .filter((anchor) => ids.includes(anchor));
    assert.deepEqual(tocLinks, ids, "the changelog TOC's release links drifted from the markdown's releases");
  });
});

describe("the playground's generated payload ships the real sources", { skip: SKIP }, () => {
  const payload = JSON.parse(readFileSync(join(GENERATED, "playground-examples.json"), "utf8"));

  it("the example dropdown payload is the showcase, byte for byte, in the catalog's curated order", () => {
    const showcase = new Map(listExamples(join(REPO, "examples")).map((e) => [e.file, e]));
    assert.equal(payload.examples.length, showcase.size, "the payload's example count drifted from the showcase's");
    // The order is the catalog's — the same list the gallery presents.
    const order = EXAMPLE_CATALOG.map((entry) => entry.file);
    assert.deepEqual(payload.examples.map((entry) => entry.file), order, "the payload's example order is not the catalog's curated order");
    for (const [at, file] of order.entries()) {
      const example = showcase.get(file);
      const entry = payload.examples[at];
      assert.equal(entry.file, example.file, `the payload's example ${at} is '${entry.file}', the showcase's is '${example.file}'`);
      assert.equal(entry.program, example.program, `${example.file}: the payload's program is not the file's own bytes`);
      assert.equal(entry.title, example.title, `${example.file}: the payload's title drifted from the header`);
    }
  });

  it("the bench payload's kernels are the lab's own examples, byte for byte", () => {
    const lab = listExamples(join(REPO, "lab", "kernels", "bench"));
    assert.equal(payload.bench.length, lab.length, "the payload's bench count drifted from the lab's");
    for (const [at, example] of lab.entries()) {
      const entry = payload.bench[at];
      assert.equal(entry.file, example.file, `the payload's bench kernel ${at} is '${entry.file}', the lab's is '${example.file}'`);
      assert.equal(entry.program, example.program, `${example.file}: the payload's kernel source is not the file's own bytes`);
    }
  });

  it("every example project payload is complete: its entry is among its files, and every file carries source", () => {
    const projectsDir = join(REPO, "examples", "projects");
    const onDisk = readdirSync(projectsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && existsSync(join(projectsDir, entry.name, "rho.toml")))
      .map((entry) => entry.name);
    assert.deepEqual(
      payload.projects.map((project) => project.name),
      onDisk,
      "the payload's example projects drifted from examples/projects/",
    );
    for (const project of payload.projects) {
      assert.ok(project.entry in project.files, `${project.name}: the entry '${project.entry}' is not among the payload's files`);
      assert.ok(Object.keys(project.files).length >= 1, `${project.name}: the payload carries no files`);
      for (const [name, source] of Object.entries(project.files)) {
        assert.ok(source.length > 0, `${project.name}/${name}: the payload carries empty source`);
      }
    }
  });
});

describe("the 404 page ships self-contained and relative", { skip: SKIP }, () => {
  it("dist's 404 page is the bilingual, asset-free page the sources ship", () => {
    const file = join(DIST, "404.html");
    assert.ok(existsSync(file), "the build produced no 404.html");
    const html = readFileSync(file, "utf8");
    for (const [, url] of html.matchAll(/\b(?:src|href)="([^"]+)"/g)) {
      assert.doesNotMatch(url, /^\/(?!\/)/, `404.html must not use an absolute path: ${url}`);
      assert.doesNotMatch(url, /^https?:\/\/(?!github\.com\/play-rho\/rho)/, `404.html must stay self-contained: ${url}`);
    }
    assert.equal(/<script src=/.test(html), false, "404.html must not fetch scripts — it computes its way home inline");
    assert.equal(/<link\s/.test(html), false, "404.html must not fetch stylesheets — the page styles itself inline");
    assert.match(html, /lang-en/, "404.html lost its English copy");
    assert.match(html, /lang-zh/, "404.html lost its Chinese copy");
    assert.match(html, /id="home-link"/, "404.html lost its way home");
  });
});

describe("the spec pages render the whole sources", { skip: SKIP }, () => {
  /** The section id the renderers derive for one `##` heading (the shared slug law). */
  const sectionIdOf = (heading) => {
    const explicit = /^(.*?)\s*\{#([a-z0-9-]+)\}$/.exec(heading);
    if (explicit !== null) return `s-${explicit[2]}`;
    const slug = heading
      .toLowerCase()
      .replaceAll(/[^a-z0-9\s-]/g, "")
      .trim()
      .replace(/\s+/g, "-");
    return `s-${slug}`;
  };

  for (const [file, route, name] of [
    ["spec/style.md", "docs/spec/style", "the style guide"],
    ["spec/abi.md", "docs/spec/abi", "the ABI spec"],
  ]) {
    it(`${name}: every ## chapter of ${file} renders its section and its TOC link`, () => {
      const markdown = readFileSync(join(REPO, file), "utf8");
      const headings = [...markdown.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
      assert.ok(headings.length >= 5, `${file} lost its chapters`);
      const page = readFileSync(join(DIST, route, "index.html"), "utf8");
      const ids = [...page.matchAll(/<section class="spec-section" id="([^"]+)">/g)].map((m) => m[1]);
      const wanted = headings.map(sectionIdOf);
      assert.deepEqual(
        ids,
        wanted,
        `${route}/'s rendered sections drifted from ${file}'s ## headings`,
      );
      const tocAnchors = [...page.matchAll(/<nav class="docs-toc"[^>]*>([\s\S]*?)<\/nav>/g)]
        .flatMap((m) => [...m[1].matchAll(/<a href="#([^"]+)"/g)].map((a) => a[1]));
      assert.deepEqual(tocAnchors, ids, `${route}/'s sidebar TOC drifted from its sections`);
    });
  }

  it("the overview: every ## section of spec/overview.md renders its section, its heading and its outline entry", () => {
    const markdown = readFileSync(join(REPO, "spec", "overview.md"), "utf8");
    const headings = [...markdown.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
    assert.ok(headings.length >= 3, "spec/overview.md lost its sections");
    const slugOf = (heading) =>
      `s-${heading
        .toLowerCase()
        .replaceAll(/[^a-z0-9\s-]/g, "")
        .trim()
        .replace(/\s+/g, "-")}`;
    // The canonical page and the /spec alias both render the one generated
    // body, so both hold to the source.
    for (const route of ["docs/spec", "spec"]) {
      const page = readFileSync(join(DIST, route, "index.html"), "utf8");
      for (const heading of headings) {
        const id = slugOf(heading);
        assert.ok(
          page.includes(`id="${id}"`),
          `${route}/: spec/overview.md's '${heading}' rendered no section`,
        );
        assert.ok(
          page.includes(`>${heading}</h2>`),
          `${route}/: the '${heading}' heading text is gone`,
        );
        assert.ok(
          page.includes(`href="#${id}"`),
          `${route}/: the outline lost the '${heading}' entry`,
        );
      }
    }
  });
});

describe("the spec page's diagnostics render the registry end to end", { skip: SKIP }, () => {
  it("the rendered page's diagnostic codes equal the registry's set exactly", () => {
    const documented = compiler.DIAGNOSTIC_CODES.map((row) => row.code).sort();
    for (const [name, file] of [
      ["docs/spec/", "docs/spec/index.html"],
      ["the /spec alias", "spec/index.html"],
    ]) {
      const page = readFileSync(join(DIST, file), "utf8");
      const codes = new Set([...page.matchAll(/[EW]\d{4}/g)].map((m) => m[0]));
      assert.deepEqual(
        [...codes].sort(),
        documented,
        `${name}'s diagnostic codes drifted from the registry`,
      );
    }
  });

  it("every registry row renders a table row anchored at the generated errors page", () => {
    const page = readFileSync(join(DIST, "docs", "spec", "index.html"), "utf8");
    const rows = [...page.matchAll(/<tr><th scope="row"><a href="[^"]*#([EW]\d{4})"/g)].map(
      (m) => m[1],
    );
    assert.deepEqual(
      rows,
      compiler.DIAGNOSTIC_CODES.map((row) => row.code),
      "the spec page's diagnostics table is not the registry's own render",
    );
    const { errorsAnchor } = compiler;
    for (const row of compiler.DIAGNOSTIC_CODES) {
      assert.ok(
        page.includes(errorsAnchor(row.code)),
        `the table lost ${row.code}'s errors-page anchor`,
      );
    }
  });
});

describe("the spec page's source fragment carries no hand-pinned law", () => {
  it("packages/site/src/spec/index.html names no diagnostic code — the table is the build's render", () => {
    const fragment = readFileSync(join(SITE, "src", "spec", "index.html"), "utf8");
    const codes = [...fragment.matchAll(/[EW]\d{4}/g)].map((m) => m[0]);
    assert.equal(
      codes.length,
      0,
      `the spec fragment hand-pins diagnostic codes again: ${codes.join(", ")}`,
    );
  });
});
