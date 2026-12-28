/**
 * The surface instantiation pin: every public function the @rho-libs
 * packages publish is instantiated through the real compiler by a
 * synthesized call site. The December 2026 coverage wave found shipped
 * functions that had NEVER compiled (ndarray's randInt, nanMean, nanMin,
 * nanMax, scaleAddInto, trace, matmulMixed) because no leg instantiated
 * every pub fn — whole-program compilation only checks what a program
 * references, so a published name no program ever calls ships unchecked.
 * This leg closes that class mechanically:
 *
 * 1. ENUMERATE — per package, per module, the free `pub fn`s and the
 *    inherent-impl `pub fn` methods are read from the source each run
 *    (the same surface-vs-references shape the coverage auditor used);
 *    nothing is hand-maintained. Trait-impl methods are implementations,
 *    not call surface, and stay out. `#[cfg]` arms are selected the way a
 *    manifest-less build selects them (`simd` on, everything else off): a
 *    name an arm drops — its own, or the roof of its impl — is counted in
 *    the DERIVED cfg-dropped category, never instantiated, never a
 *    hand-maintained entry, never a false red.
 * 2. SYNTHESIZE — one call site per name, type-directed: literals for the
 *    primitives, splats for the lane families, annotated bindings for the
 *    allocating arguments (a consuming call over a temporary trips the RC
 *    balance checker), array literals and the owner-bound slice views,
 *    `Ok(...)`/`None` for the builtin enums, a discovered constructor for
 *    every handle type (the declaring module's acyclic, `new`-first,
 *    fewest-parameter fn returning it — a method constructor's receiver
 *    synthesizes first; a struct's own fields are the last arm), a
 *    generic parameter's concrete row resolved from the trait impls the
 *    repo itself states (the bounds intersected, f64 preferred). A name
 *    the synthesizer cannot argue types for is a NAMED skip with a
 *    reason — and the skip list is the drift guard: every entry must name
 *    a real pub fn (a stale entry reds), every non-instantiated name must
 *    have an entry (a new non-instantiable name reds), and the list may
 *    not grow past its ceiling without a deliberate edit.
 * 3. COMPILE — one driver per module instantiates the module's whole
 *    synthesized surface in one `main`; a compile failure reds. A failing
 *    module falls back to per-function compiles so the red names the
 *    exact function, its error, and its driver — a generic name walks a
 *    concrete-row ladder first (a body may need a float row), and only a
 *    name NO row compiles is a failure. That fallback is the wave's
 *    finds, caught: the class this leg exists for reds HERE.
 * 4. RUN — the drivers are cheap (placeholder arguments: zero scalars,
 *    empty windows), and each module's final driver exits 0. A call that
 *    traps on placeholder arguments is named by the `E <key>` marker
 *    lines the driver prints, dropped from the run driver (it STAYS in
 *    the compile driver — the compile pin never loses a name), and
 *    recorded in the skip list as a run trap. An UNLISTED trap reds.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  compileProject,
  instantiateRho,
} from "../packages/compiler/dist/src/index.js";
import { diskResolver } from "./import-resolver.mjs";
import {
  LIBRARIES,
  STD_ROOT,
  libRoot,
  repoDependencyTable,
  unitComposite,
} from "./package-catalog.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

// ------------------------------------------------------------- skip list --
/**
 * The named skips: `pkg/module.name` -> the one-line reason the name is
 * not auto-instantiated (or traps at run on placeholder arguments). The
 * drift law (enforced below): every entry names a pub fn the enumeration
 * actually found; every non-instantiated name has an entry; the list
 * never grows past SKIP_CEILING — a hand-lifted ceiling is the review
 * point that keeps the escape hatch an escape, not a landfill.
 */
const SKIP_CEILING = 60;
const SKIPS = {
  // takes `dyn traits.Reader` — a trait object needs a hand-written
  // implementor, not a placeholder expression
  "binary/io.overReader":
    "dyn traits.Reader parameter needs a hand-written implementor",
  // the buffer-coherence doors: `checkBuffer` raises on a placeholder
  // pair whose buffer is not the handle's own backing store — the
  // mismatched-argument refusal working as designed; the compile pin
  // keeps every name
  "ndarray/array.asSlice":
    "placeholder buffer is not the handle's backing store — checkBuffer raises InvariantFailed at run",
  "ndarray/array.rowSlice":
    "placeholder buffer is not the handle's backing store — checkBuffer raises InvariantFailed at run",
  "ndarray/array.windowSlice":
    "placeholder buffer is not the handle's backing store — checkBuffer raises InvariantFailed at run",
};

// ------------------------------------------------------- cfg selection ----

/** The cfg names a manifest-less build selects (the wasm tier's default surface). */
function cfgSelected(name) {
  return name === "simd";
}

/** The target a manifest-less build compiles for. */
function cfgTargetSelected(name) {
  return name === "wasm";
}

/** One `#[cfg(...)]` predicate against this build's selection. */
function cfgPredicateSelected(text) {
  const m = text.match(/^cfg\s*\((.*)\)\s*$/s);
  if (!m) return true; // not a cfg attribute — never drops an item
  const inner = m[1].trim();
  const not = inner.match(/^not\s*\((.*)\)\s*$/s);
  if (not) return !cfgPredicateSelected(`cfg(${not[1]})`);
  const target = inner.match(/^target\s*\((.*)\)\s*$/s);
  if (target) return cfgTargetSelected(target[1].trim());
  return cfgSelected(inner);
}

/** Whether every attribute (each the inside of one `#[...]`) selects. */
function attrsSelect(attrs) {
  return attrs.every((a) => cfgPredicateSelected(a));
}

// ------------------------------------------------------------ source scan --

/** The source with comments stripped and string literal contents masked. */
function cleanSource(src) {
  let out = "";
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === '"') {
      out += c;
      i++;
      while (i < n && src[i] !== '"') {
        if (src[i] === "\\") i++;
        i++;
      }
      out += '"';
      i++;
    } else if (c === "'") {
      // the char literal: a quote CHARACTER (`'"'`, the XML
      // attribute-quote test) opens a fake string in a scanner that only
      // knows strings, and every brace between it and the next real
      // quote vanishes from the walk — the impl blocks after it never
      // close
      out += "'";
      i++;
      while (i < n && src[i] !== "'") {
        if (src[i] === "\\") i++;
        i++;
      }
      out += "'";
      i++;
    } else if (c === "/" && src[i + 1] === "/") {
      while (i < n && src[i] !== "\n") i++;
    } else if (c === "/" && src[i + 1] === "*") {
      i += 2;
      while (i < n && !(src[i] === "*" && src[i + 1] === "/")) i++;
      i += 2;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/** The contiguous `#[...]` attribute run ending just before `at`. */
function attrsAbove(clean, at) {
  const attrs = [];
  let end = at;
  for (;;) {
    let j = end;
    while (j > 0 && /\s/.test(clean[j - 1])) j--;
    if (j === 0 || clean[j - 1] !== "]") break;
    let depth = 0;
    let k = j - 1;
    for (;;) {
      const ch = clean[k];
      if (ch === "]") depth++;
      else if (ch === "[") {
        depth--;
        if (depth === 0) break;
      }
      k--;
      if (k < 0) return attrs;
    }
    if (k === 0 || clean[k - 1] !== "#") break;
    // the attribute's INSIDE (`cfg(threads)`, `repr(packed)`) — the
    // brackets stay behind so the cfg predicate matches
    attrs.push(
      clean
        .slice(k + 1, j - 1)
        .replace(/\s+/g, " ")
        .trim(),
    );
    end = k - 1;
  }
  return attrs;
}

/** Split `text` on top-level commas (nesting brackets respected). */
function splitTop(text) {
  const parts = [];
  let depth = 0;
  let cur = "";
  for (const ch of text) {
    // rho nests with (), [] and {} — never angles (the `->` arrow's `>`
    // is no bracket, and counting it once corrupted every split below it)
    if ("([{".includes(ch)) depth++;
    else if (")]}".includes(ch)) depth--;
    if (ch === "," && depth === 0) {
      parts.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) parts.push(cur);
  return parts;
}

/** The index of the matching close bracket for the open at `from`. */
function balanced(clean, from, open, close) {
  let depth = 0;
  for (let i = from; i < clean.length; i++) {
    if (clean[i] === open) depth++;
    else if (clean[i] === close) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** The simple (last-segment) name of a type path, generic args stripped. */
function simpleName(typeText) {
  const head = typeText.split("<").join("[").split("[")[0].trim();
  const segs = head.split(".");
  return segs[segs.length - 1].trim();
}

/** Parse a generics clause `[T: A + B, U]` into [{ name, bounds }]. */
function parseGenerics(clause) {
  if (!clause) return [];
  return splitTop(clause)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const pm = p.match(/^([A-Za-z_]\w*)\s*(?::(.+))?$/s);
      if (!pm) return { name: p, bounds: [] };
      const bounds = pm[2]
        ? pm[2]
            .split("+")
            .map((b) => simpleName(b))
            .filter(Boolean)
        : [];
      return { name: pm[1], bounds };
    });
}

/** The parameters of one signature, each { text, type, isSelf, isMutSelf }. */
function parseParams(paramsText) {
  return splitTop(paramsText)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const isSelf = p === "self";
      const isMutSelf = p === "mut self";
      // the parameter's own name (`name: Type`, optionally `mut name: Type`)
      // rides ahead of the first top-level colon; the type is the rest
      let type = p;
      if (!isSelf && !isMutSelf) {
        const stripped = p.replace(/^mut\s+/, "");
        const colon = stripped.indexOf(":");
        type = colon >= 0 ? stripped.slice(colon + 1).trim() : stripped.trim();
      }
      return { text: p, type, isSelf, isMutSelf };
    });
}

/**
 * One scanned module. The spans come from a character walk: impl heads
 * delimit their blocks, and a pub fn is a method iff its position falls
 * inside an inherent impl's span.
 */
function scanModule(pkg, unit, composite) {
  const clean = cleanSource(composite);
  const freeFns = [];
  const methods = [];
  const types = new Map(); // simple name -> { kind, pkg, unit, genericVars, variants }
  const implRows = []; // { trait, forType, concrete }
  const assocTypes = new Map(); // `trait|forTypeSimple|assoc` -> type text

  // ---- impl blocks: head match, then the block's brace span ----
  const implSpans = [];
  for (const m of clean.matchAll(/\bimpl\b/g)) {
    const braceAt = clean.indexOf("{", m.index);
    const head = clean.slice(m.index, braceAt).trim();
    const close = balanced(clean, braceAt, "{", "}");
    if (close < 0) continue;
    const attrs = attrsAbove(clean, m.index);
    const implSelected = attrsSelect(attrs);
    if (!implSelected) {
      // the whole impl drops in this build: the span still delimits its
      // methods (they drop with it — they never become free fns), while
      // the head's rows and projections stay out
      const forSplit = head.split(/\s+for\s+/);
      const genericsM0 = head.match(/\[([^\]]*)\]/);
      const isTrait = forSplit.length === 2;
      let rest = head.replace(/^impl\s*/, "").trim();
      let clause0 = genericsM0 ? genericsM0[1] : null;
      const lead0 = rest.match(/^\[([^\]]*)\]\s*/);
      if (lead0) {
        clause0 = lead0[1];
        rest = rest.slice(lead0[0].length).trim();
      }
      implSpans.push({
        start: m.index,
        end: close,
        ctx: {
          kind: isTrait ? "trait" : "inherent",
          dropped: true,
          selfType: isTrait ? null : rest,
          genericVars: [],
          genericClause: clause0,
          cfgText: attrs.filter((a) => /^cfg\(/.test(a)).join(", ") || null,
        },
      });
      continue;
    }
    const forSplit = head.split(/\s+for\s+/);
    const genericsM = head.match(/\[([^\]]*)\]/);
    const genericClause = genericsM ? genericsM[1] : null;
    const genericVars = genericClause
      ? parseGenerics(genericClause).map((g) => g.name)
      : [];
    let ctx;
    if (forSplit.length === 2) {
      const traitText = forSplit[0]
        .replace(/^impl\s*/, "")
        .replace(/\[[^\]]*\]/g, "")
        .trim();
      const forType = forSplit[1].trim();
      const concrete = !genericVars.some((v) =>
        new RegExp(`(?<![A-Za-z0-9_])${v}(?![A-Za-z0-9_])`).test(forType),
      );
      ctx = {
        kind: "trait",
        trait: simpleName(traitText),
        forType: simpleName(forType),
        concrete,
        genericVars,
      };
      implRows.push({ trait: ctx.trait, forType: ctx.forType, concrete });
    } else {
      // the self type keeps its generic args (`impl Ray[T]` names the type
      // `Ray[T]`), and a specialization impl leads with its own clause
      // (`impl[f64: protocol.Real] NdArray[f64]`) — the clause's vars
      // substitute at synthesis time
      let rest = head.replace(/^impl\s*/, "").trim();
      let clause = genericClause;
      const lead = rest.match(/^\[([^\]]*)\]\s*/);
      if (lead) {
        clause = lead[1];
        rest = rest.slice(lead[0].length).trim();
      }
      const selfVars = clause ? parseGenerics(clause).map((g) => g.name) : [];
      const selfType = rest;
      ctx = {
        kind: "inherent",
        selfType,
        genericVars: selfVars,
        genericClause: clause,
      };
    }
    implSpans.push({ start: m.index, end: close, ctx });
    // associated-type projections inside concrete trait impls
    if (ctx.kind === "trait" && ctx.concrete) {
      const body = clean.slice(braceAt + 1, close);
      for (const tm of body.matchAll(
        /\btype\s+([A-Za-z_]\w*)\s*=\s*([^;]+);/g,
      )) {
        assocTypes.set(`${ctx.trait}|${ctx.forType}|${tm[1]}`, tm[2].trim());
      }
    }
  }

  // the INNERMOST containing impl (later spans scan first): a method
  // inside an impl nested in another names its own impl's self type
  const inherentAt = (pos) => {
    for (let i = implSpans.length - 1; i >= 0; i--) {
      const sp = implSpans[i];
      if (pos > sp.start && pos < sp.end && sp.ctx.kind === "inherent")
        return sp;
    }
    return null;
  };

  // ---- pub fn items ----
  for (const m of clean.matchAll(
    /\bpub\s+fn\s+([A-Za-z_]\w*)\s*(\[[^\]]*\])?\s*\(/g,
  )) {
    const attrs = attrsAbove(clean, m.index);
    const open = m.index + m[0].length - 1;
    const close = balanced(clean, open, "(", ")");
    if (close < 0) continue;
    const params = clean.slice(open + 1, close);
    const after = clean.slice(close + 1, close + 400);
    const retM = after.match(/^\s*(?:->\s*([^{]+?))?\s*\{/s);
    const impl = inherentAt(m.index);
    const entry = {
      pkg,
      unit,
      name: m[1],
      generics: m[2] ? m[2].slice(1, -1) : null,
      params,
      ret: retM && retM[1] ? retM[1].trim().replace(/\s+/g, " ") : "unit",
      selected: attrsSelect(attrs),
      cfgText: attrs.filter((a) => /^cfg\(/.test(a)).join(", ") || null,
      implSelfType: impl ? impl.ctx.selfType : null,
      implGenerics: impl ? impl.ctx.genericClause : null,
      implDropped: impl ? Boolean(impl.ctx.dropped) : false,
      implCfgText: impl ? impl.ctx.cfgText : null,
    };
    if (impl) methods.push(entry);
    else freeFns.push(entry);
  }

  // ---- struct / enum declarations ----
  for (const m of clean.matchAll(
    /\b(pub\s+)?(value\s+struct|struct|enum)\s+([A-Za-z_]\w*)/g,
  )) {
    const braceAt = clean.indexOf("{", m.index + m[0].length);
    const genericVars = [];
    const bracket = clean
      .slice(m.index + m[0].length, braceAt)
      .match(/\[([^\]]*)\]/);
    if (bracket)
      genericVars.push(...parseGenerics(bracket[1]).map((g) => g.name));
    const variants = [];
    const fields = [];
    if (braceAt >= 0 && m[2] === "enum") {
      const close = balanced(clean, braceAt, "{", "}");
      if (close > braceAt) {
        for (const partRaw of splitTop(clean.slice(braceAt + 1, close))) {
          const part = partRaw.trim();
          if (!part) continue;
          const vm = part.match(/^([A-Za-z_]\w*)\s*(?:\(([\s\S]*)\))?\s*$/);
          if (vm)
            variants.push({
              name: vm[1],
              payloads: vm[2] ? splitTop(vm[2]).map((p) => p.trim()) : [],
            });
        }
      }
    } else if (braceAt >= 0) {
      // struct fields: the `name: Type` lines at the body's top level (a
      // method line never matches — it opens with `fn` or a paren)
      const close = balanced(clean, braceAt, "{", "}");
      if (close > braceAt) {
        for (const line of clean.slice(braceAt + 1, close).split("\n")) {
          const fm = line.trim().match(/^([a-z_]\w*)\s*:\s*([^,{}]+),?$/);
          if (fm) fields.push({ name: fm[1], type: fm[2].trim() });
        }
      }
    }
    types.set(m[3], {
      kind: m[2] === "enum" ? "enum" : "struct",
      pkg,
      unit,
      genericVars,
      variants,
      fields,
    });
  }

  return { pkg, unit, freeFns, methods, types, implRows, assocTypes };
}

// ----------------------------------------------------------- surface model --

/** Every pub fn of every scanned module, deduped per surface name. */
function surfaceEntries(mods) {
  const seen = new Map();
  const out = [];
  for (const mod of mods) {
    for (const fn of [...mod.freeFns, ...mod.methods]) {
      // one module namespace: free fns by name, methods by their
      // receiver's type (Encoder.bytes and Decoder.bytes are two surface
      // names, and the drift law keys them apart)
      const key = fn.implSelfType
        ? `${mod.pkg}/${mod.unit}.${simpleName(fn.implSelfType)}.${fn.name}`
        : `${mod.pkg}/${mod.unit}.${fn.name}`;
      const prior = seen.get(key);
      if (prior) {
        // two declarations of one name: cfg variants or an overload pair —
        // the selected one wins; two selected ones are the checker's war,
        // not this leg's
        if (!fn.selected) continue;
        if (prior.selected) {
          const idx = out.indexOf(prior);
          out.splice(idx, 1);
        }
      }
      seen.set(key, fn);
      out.push({ ...fn, key, qualifier: mod.unit });
    }
  }
  return out.sort((a, b) => a.key.localeCompare(b.key));
}

/**
 * The type index the synthesizer reads: declaring modules per type name,
 * constructor candidates per type name, trait rows, associated-type
 * projections.
 */
function buildIndex(mods) {
  const byType = new Map(); // simple name -> [decl, ...] (stems collide: io.Reader in binary/io and std/io)
  const ctors = new Map(); // simple type name -> candidate fns (free or method)
  const rows = new Map(); // trait name -> Set(concrete for-type simple names)
  const assocTypes = new Map(); // `trait|forTypeSimple|assoc` -> type text
  for (const [trait, seeds] of Object.entries(BUILTIN_ROWS)) {
    rows.set(trait, new Set(seeds));
  }
  for (const mod of mods) {
    for (const [name, decl] of mod.types) {
      if (!byType.has(name)) byType.set(name, []);
      byType.get(name).push({ ...decl, mod });
    }
    for (const [k, v] of mod.assocTypes)
      if (!assocTypes.has(k)) assocTypes.set(k, v);
    const consider = (fn) => {
      const candidate = {
        ...fn,
        qualifier: mod.unit,
        pkg: mod.pkg,
        unit: mod.unit,
      };
      for (const t of returnNames(fn.ret)) {
        if (!ctors.has(t)) ctors.set(t, []);
        ctors.get(t).push(candidate);
      }
    };
    for (const fn of mod.freeFns) consider(fn);
    // methods construct too (`rgba.toImage() -> Image`, `dev.createBuffer()
    // -> Buffer`) — the receiver is synthesized first, depth-limited
    for (const fn of mod.methods) consider(fn);
    for (const r of mod.implRows) {
      if (!r.concrete) continue;
      if (!rows.has(r.trait)) rows.set(r.trait, new Set());
      rows.get(r.trait).add(r.forType);
    }
  }
  return { byType, ctors, rows, assocTypes };
}

/** Every type name a return text produces (containers unwrapped). */
function returnNames(ret) {
  const names = [];
  const walk = (t) => {
    if (!t) return;
    const head = simpleName(t);
    if (["Array", "Slice", "Option", "Result", "Map", "Set"].includes(head)) {
      const inner = t.match(/\[([\s\S]*)\]\s*$/s);
      if (inner) for (const part of splitTop(inner[1])) walk(part.trim());
      return;
    }
    if (t.trim().startsWith("(") && t.trim().endsWith(")")) {
      for (const part of splitTop(t.trim().slice(1, -1))) walk(part.trim());
      return;
    }
    if (/^[A-Z]\w*$/.test(head) || head.includes(".")) names.push(head);
  };
  walk(ret);
  return names;
}

// -------------------------------------------------------------- synthesis --

/** The concrete row preference order the generic resolution picks from. */
const ROW_PREFERENCE = [
  "f64",
  "f32",
  "i32",
  "i64",
  "bool",
  "byte",
  "f16",
  "bf16",
  "i8",
  "i16",
  "u16",
  "u32",
  "u64",
];

/**
 * The compiler-provided traits: no module states their impls, so the row
 * table seeds them. The printable/ordered/cloneable rows are the scalar
 * families; the operators ride the numeric ones. A user trait with no
 * concrete impl in the tree still refuses (the honest gap).
 */
const BUILTIN_ROWS = {
  Show: [
    "f64",
    "f32",
    "i32",
    "i64",
    "byte",
    "bool",
    "char",
    "string",
    "f16",
    "bf16",
    "i8",
    "i16",
    "u16",
    "u32",
    "u64",
  ],
  Eq: ["f64", "f32", "i32", "i64", "byte", "bool", "char", "string"],
  Cmp: ["f64", "f32", "i32", "i64", "byte", "char", "string"],
  Clone: [
    "f64",
    "f32",
    "i32",
    "i64",
    "byte",
    "bool",
    "char",
    "string",
    "i8",
    "i16",
    "u16",
    "u32",
    "u64",
  ],
  Drop: [
    "f64",
    "f32",
    "i32",
    "i64",
    "byte",
    "bool",
    "char",
    "string",
    "i8",
    "i16",
    "u16",
    "u32",
    "u64",
  ],
  Add: ["f64", "f32", "i32", "i64", "byte"],
  Sub: ["f64", "f32", "i32", "i64", "byte"],
  Mul: ["f64", "f32", "i32", "i64", "byte"],
  Div: ["f64", "f32", "i32", "i64", "byte"],
  Rem: ["f64", "f32", "i32", "i64", "byte"],
  Neg: ["f64", "f32", "i32", "i64"],
};

/** The primitive literals, spelled per the types reference's suffix law. */
const LITERAL = {
  i32: "0",
  i64: "0i64",
  byte: "0byte",
  i8: "0i8",
  i16: "0i16",
  u16: "0u16",
  u32: "0u32",
  u64: "0u64",
  bool: "false",
  char: "'x'",
  string: '"x"',
  f32: "0.0",
  f64: "0.0",
  f16: "f16.fromF32(0.0)",
  bf16: "bf16.fromF32(0.0)",
  Range: "0..0",
  unit: "()",
};

/** The builtin type names an annotation never qualifies. */
const BUILTIN_TYPE_NAMES = new Set([
  "Array",
  "Slice",
  "Option",
  "Result",
  "Map",
  "Set",
  "Range",
  "Bytes",
  "V128",
  "F32x4",
  "F64x2",
  "I32x4",
  "I64x2",
  "I16x8",
  "I8x16",
]);

/** The lane families: splat is the only scalar-to-vector constructor. */
const SPLAT = {
  F32x4: "F32x4.splat(0.0)",
  F64x2: "F64x2.splat(0.0)",
  I32x4: "I32x4.splat(0)",
  I64x2: "I64x2.splat(0i64)",
  I16x8: "I16x8.splat(0)",
  I8x16: "I8x16.splat(0)",
  V128: "I32x4.splat(0).bits()",
};

class Synthesizer {
  constructor(index) {
    this.index = index;
    this.lets = [];
    this.counter = 0;
    this.building = new Set(); // constructor cycle guard
    // the driver module being synthesized for (a driver file imports its
    // own unit too — every module member is qualified from outside)
    this.own = { pkg: null, unit: null };
    // the package whose perspective the type texts currently speak (a
    // foreign struct's fields speak the declaring module's dialect)
    this.ctxPkg = null;
    // the unit stem bare user-type names qualify with in annotations
    this.annotationQualifier = null;
    // an explicit row for the unbounded generics (the isolation ladder
    // retries a name at the next row before it declares a compile gap)
    this.overrideRow = null;
  }

  fresh(prefix) {
    this.counter += 1;
    return `${prefix}${this.counter}`;
  }

  /**
   * Bind one allocating expression into a driver local, annotated with its
   * type: the annotation carries the context a literal loses through a
   * `let` (`let t: Array[f32] = [0.0];` — bare, the literal answers f64),
   * and a consuming call over a TEMPORARY (`bytes.fillInto(
   * "x".intoBytes(), 0)`) trips the RC balance checker's use-after-move
   * across a module-qualified call, where the same argument under a
   * binding compiles — the drivers speak the annotated binding shape.
   */
  bindTemp(expr, typeText) {
    const name = this.fresh("t");
    const annotation = typeText ? `: ${this.qualifyAnnotation(typeText)}` : "";
    this.lets.push(`  let ${name}${annotation} = ${expr};`);
    return name;
  }

  /**
   * Qualify a type text for a driver annotation: the field and payload
   * types speak the DECLARING module's dialect, where a bare name is that
   * module's own — a driver file sees every type through its import
   * qualifier, so the bare user names gain the unit prefix (the builtin
   * types stay bare).
   */
  qualifyAnnotation(typeText) {
    const q = this.annotationQualifier;
    if (!q) return typeText;
    return typeText.replace(/(?<![.\w])([A-Z]\w*)/g, (m) =>
      BUILTIN_TYPE_NAMES.has(m) ? m : `${q}.${m}`,
    );
  }

  /**
   * The declaration a type text names, module-scoped: a qualified path
   * (`io.Reader`, `array.NdArray[T]`) speaks the perspective of the module
   * the signature was written in — `io` inside binary names binary/io, the
   * same stem inside std names std/io — so the qualifier resolves with the
   * writing module's own package first. A bare name is the writing unit's
   * own type, then its package's, then the one collision-free answer.
   */
  resolveDecl(name, qualifier) {
    const list = this.index.byType.get(name) || [];
    if (list.length === 0) return null;
    if (qualifier) {
      const prefs = [this.own.pkg, this.ctxPkg].filter(Boolean);
      const candidates = qualifierCandidates().get(qualifier) || [];
      let route = null;
      for (const p of prefs) {
        const hit = candidates.find((c) => c.route.startsWith(`${p}/`));
        if (hit) {
          route = hit.route;
          break;
        }
      }
      if (!route && candidates.length > 0) route = candidates[0].route;
      return route
        ? list.find((d) => `${d.pkg}/${d.unit}` === route) || null
        : null;
    }
    return (
      list.find((d) => d.pkg === this.own.pkg && d.unit === this.own.unit) ||
      list.find((d) => d.pkg === this.own.pkg) ||
      list[0]
    );
  }

  /** The concrete row for one generic parameter (null when none resolves). */
  rowFor(g) {
    if (!g.bounds.length) return this.overrideRow || "f64"; // unbounded: the driver picks the row
    let pool = null;
    for (const b of g.bounds) {
      const set = this.index.rows.get(b);
      if (!set || set.size === 0) return null; // a bound no concrete row implements
      pool =
        pool === null
          ? new Set(set)
          : new Set([...pool].filter((x) => set.has(x)));
    }
    for (const pref of ROW_PREFERENCE) if (pool.has(pref)) return pref;
    return [...pool].sort()[0];
  }

  /** Resolve a generics clause to { var -> row }; null with a reason on failure. */
  resolveGenerics(clause, pinMap) {
    const map = new Map();
    for (const g of parseGenerics(clause)) {
      let row = pinMap && pinMap.get(g.name);
      if (row === undefined) row = this.rowFor(g);
      if (row === null) {
        return {
          map,
          failed: `no concrete row implements the bound${g.bounds.length > 1 ? "s" : ""} ${g.bounds.join(" + ")} of '${g.name}'`,
        };
      }
      map.set(g.name, row);
    }
    return { map, failed: null };
  }

  /** Substitute generic vars and their associated-type projections into a type text. */
  substitute(typeText, genMap, genClause) {
    const gens = parseGenerics(genClause);
    const boundOf = new Map(gens.map((g) => [g.name, g]));
    let t = typeText;
    t = t.replace(
      /\b([A-Za-z_]\w*)\.(Store|Acc|Real|Vec|Compute)\b/g,
      (all, v, assoc) => {
        const row = genMap.get(v);
        if (row === undefined) return all;
        const g = boundOf.get(v);
        if (g) {
          for (const b of g.bounds) {
            const hit = this.resolveProjection(b, row, assoc, new Set());
            if (hit) return hit;
          }
        }
        // the bounds may not name the trait declaring the assoc (`T: Dtype`
        // reading `T.Store`, whose Store lives on the Cell row) — the impls
        // are coherent per type, so the row alone answers
        for (const [key, hit] of this.index.assocTypes) {
          if (key.endsWith(`|${row}|${assoc}`)) return hit;
        }
        return `@@${row}.${assoc}@@`; // the projection no row answers — refuse
      },
    );
    for (const [v, row] of genMap) {
      t = t.replace(
        new RegExp(`(?<![A-Za-z0-9_])${v}(?![A-Za-z0-9_])`, "g"),
        row,
      );
    }
    return t;
  }

  resolveProjection(bound, row, assoc, seen) {
    const key = `${bound}|${row}|${assoc}`;
    if (seen.has(key)) return null;
    seen.add(key);
    const direct = this.index.assocTypes.get(key);
    if (!direct) return null;
    if (!/\./.test(direct)) return simpleName(direct);
    const hop = direct.match(/(?:Self|self)\.(Store|Acc|Real|Vec|Compute)/);
    if (hop) return this.resolveProjection(bound, row, hop[1], seen);
    return simpleName(direct);
  }

  /**
   * An expression of type `t` (generic-substituted already), or null with
   * a reason. Owner bindings accumulate in `this.lets`.
   */
  exprOfType(t, depth) {
    const text = t.trim().replace(/\s+/g, " ");
    if (depth > 6)
      return {
        expr: null,
        reason: "type nesting past the synthesis depth limit",
      };

    if (LITERAL[text] !== undefined)
      return { expr: LITERAL[text], reason: null };
    if (SPLAT[text]) return { expr: SPLAT[text], reason: null };

    const arr = text.match(/^Array\[(.+)\]$/s);
    if (arr) {
      const elem = this.exprOfType(arr[1], depth + 1);
      return elem.expr
        ? { expr: this.bindTemp(`[${elem.expr}]`, text), reason: null }
        : elem;
    }

    // Bytes: a consuming call over the temporary trips the RC checker —
    // the binding shape is what reasonable caller code spells
    if (text === "Bytes") {
      return { expr: this.bindTemp('"x".intoBytes()'), reason: null };
    }

    // Slice[E]: a view never outlives the owner binding it borrows —
    // the driver binds the owner, then borrows the empty window
    const slice = text.match(/^Slice\[(.+)\]$/s);
    if (slice) {
      const elem = this.exprOfType(slice[1], depth + 1);
      if (!elem.expr) return elem;
      const owner = this.fresh("owner");
      this.lets.push(
        `  let ${owner}: ${this.qualifyAnnotation(`Array[${slice[1]}]`)} = [${elem.expr}];`,
      );
      return { expr: `${owner}[0..0]`, reason: null };
    }

    // Option[T]: the cheap arm; the parameter's own type pins the payload
    if (/^Option\[/.test(text)) return { expr: "None", reason: null };

    const res = text.match(/^Result\[(.+)\]$/s);
    if (res) {
      const parts = splitTop(res[1]);
      const okType = parts[0] ? parts[0].trim() : "";
      if (okType === "unit" || okType === "()")
        return { expr: "Ok(())", reason: null };
      const ok = this.exprOfType(okType, depth + 1);
      if (!ok.expr)
        return {
          expr: null,
          reason: `Result payload ${okType} does not synthesize: ${ok.reason}`,
        };
      return { expr: this.bindTemp(`Ok(${ok.expr})`, text), reason: null };
    }

    if (
      text.startsWith("(") &&
      text.endsWith(")") &&
      !/^\(.*\)\s*->/.test(text)
    ) {
      const exprs = [];
      for (const p of splitTop(text.slice(1, -1))) {
        const e = this.exprOfType(p.trim(), depth + 1);
        if (!e.expr)
          return {
            expr: null,
            reason: `tuple member ${p.trim()} does not synthesize: ${e.reason}`,
          };
        exprs.push(e.expr);
      }
      return {
        expr: this.bindTemp(`(${exprs.join(", ")})`, text),
        reason: null,
      };
    }

    const fn = text.match(/^\(([\s\S]*?)\)\s*->\s*(.+)$/s);
    if (fn) {
      const params = splitTop(fn[1]).filter((p) => p.trim());
      const ret = this.exprOfType(fn[2].trim(), depth + 1);
      if (!ret.expr)
        return {
          expr: null,
          reason: `closure return ${fn[2].trim()} does not synthesize: ${ret.reason}`,
        };
      return {
        expr: this.bindTemp(
          `fn(${params.map((_, i) => `a${i + 1}`).join(", ")}) => ${ret.expr}`,
          text,
        ),
        reason: null,
      };
    }

    if (/^dyn\s/.test(text))
      return {
        expr: null,
        reason: `dyn trait object (${text}) needs a hand-written implementor`,
      };
    if (text === "self" || text === "mut self") {
      return {
        expr: null,
        reason: "receiver argument leaked into the parameter list",
      };
    }

    // handle types: an enum variant or a discovered constructor. A
    // qualified path names the declaring unit (`io.Reader`, `wav.WavData`);
    // the constructor comes from THAT unit's namespace, never a same-stem
    // stranger's
    const qualM = text.match(/^([a-z_]\w*)\.([A-Z]\w*)/);
    const name = qualM ? qualM[2] : simpleName(text);
    const decl = this.resolveDecl(name, qualM ? qualM[1] : null);
    if (!decl)
      return { expr: null, reason: `no declaration found for type '${text}'` };

    if (decl.kind === "enum") {
      const variant =
        decl.variants.find((v) => v.payloads.length === 0) || decl.variants[0];
      if (!variant)
        return { expr: null, reason: `enum '${name}' carries no variant` };
      const enumMap = new Map(decl.genericVars.map((v) => [v, "i32"]));
      const args = [];
      const priorQual = this.annotationQualifier;
      this.annotationQualifier = decl.unit;
      try {
        for (const p of variant.payloads) {
          const concrete = this.substitute(
            p,
            enumMap,
            decl.genericVars.join(", "),
          );
          const e = this.exprOfType(concrete, depth + 1);
          if (!e.expr)
            return {
              expr: null,
              reason: `variant ${name}.${variant.name} payload ${concrete} does not synthesize: ${e.reason}`,
            };
          args.push(e.expr);
        }
      } finally {
        this.annotationQualifier = priorQual;
      }
      // a driver file imports the declaring unit — every construction is
      // qualified (`csv.CsvErr.Buffer(...)`, never a bare name); the
      // variant value binds like every allocating construction
      return {
        expr: this.bindTemp(
          `${decl.unit}.${name}.${variant.name}(${args.join(", ")})`,
        ),
        reason: null,
      };
    }

    if (this.building.has(name))
      return { expr: null, reason: `constructor cycle through '${name}'` };
    const candidates = (this.index.ctors.get(name) || []).filter(
      (c) => c.pkg === decl.pkg && c.unit === decl.unit,
    );
    if (candidates.length === 0) {
      const lit = this.tryStructLiteral(name, text, decl, depth);
      if (lit) return lit;
      return {
        expr: null,
        reason: `no pub fn in ${decl.pkg}/${decl.unit} returns '${name}' and the struct carries no synthesizable fields`,
      };
    }
    // acyclic constructors first (a constructor taking the type back is
    // the cycle arm — `curves(img: Image)` beside `newImage(w, h)`), then
    // `new`-named, then fewest parameters, then alphabetical
    const mentions = (cand) => {
      const params = parseParams(cand.params)
        .filter((p) => !p.isSelf && !p.isMutSelf)
        .map((p) => p.type);
      if (cand.implSelfType) params.push(cand.implSelfType);
      return params.some((p) => new RegExp(`\\b${name}\\b`).test(p));
    };
    // what the constructor hands back: the type itself, a Result of it,
    // a Result of an array of it (the element lands as the receiver) —
    // an exact yield ranks first so `midi.parse(...) -> Result[Array[Event]]`
    // never poses as one Event's constructor while an exact arm exists
    const yields = (cand) => {
      const ret = cand.ret.trim();
      const res = ret.match(/^Result\[\s*([^,]+?)\s*,/s);
      const inner = res ? res[1].trim() : ret;
      if (simpleName(inner) === name) return 0;
      const arr = inner.match(/^Array\[(.+?)\]\s*$/s);
      if (arr && simpleName(arr[1]) === name) return 1;
      return 2;
    };
    candidates.sort((a, b) => {
      const acyc = mentions(a) ? 1 : 0;
      const bcyc = mentions(b) ? 1 : 0;
      if (acyc !== bcyc) return acyc - bcyc;
      const ay = yields(a);
      const by = yields(b);
      if (ay !== by) return ay - by;
      const anew = a.name === "new" ? 0 : 1;
      const bnew = b.name === "new" ? 0 : 1;
      if (anew !== bnew) return anew - bnew;
      const ac = parseParams(a.params).filter(
        (p) => !p.isSelf && !p.isMutSelf,
      ).length;
      const bc = parseParams(b.params).filter(
        (p) => !p.isSelf && !p.isMutSelf,
      ).length;
      if (ac !== bc) return ac - bc;
      return a.name.localeCompare(b.name);
    });
    this.building.add(name);
    try {
      // the type text may pin the declaring type's own generics
      // (`array.NdArray[f16]`): the constructor of the same generic var
      // name inherits that pin — a constructor resolving its own row
      // would hand back the wrong instantiation
      const argsMatch = text.match(/\[([^\]]*)\]\s*$/);
      const argTexts = argsMatch
        ? splitTop(argsMatch[1]).map((a) => a.trim())
        : [];
      const pinMap = new Map();
      decl.genericVars.forEach((v, i) => {
        if (argTexts[i]) pinMap.set(v, argTexts[i]);
      });
      // trial the candidates in order; the first full synthesis wins
      let lastFail = null;
      for (const cand of candidates) {
        const beforeLets = this.lets.length;
        const gen = this.resolveGenerics(cand.generics, pinMap);
        if (gen.failed) {
          lastFail = `constructor '${cand.name}' generics do not resolve: ${gen.failed}`;
          continue;
        }
        let receiverVar = null;
        if (cand.implSelfType) {
          const implGen = this.resolveGenerics(cand.implGenerics);
          if (implGen.failed) {
            lastFail = `constructor '${cand.name}' impl generics do not resolve: ${implGen.failed}`;
            this.lets.length = beforeLets;
            continue;
          }
          const merged = new Map([...implGen.map, ...gen.map]);
          const selfType = this.substitute(
            cand.implSelfType,
            merged,
            cand.implGenerics,
          );
          if (/@@/.test(selfType)) {
            lastFail = `constructor '${cand.name}' receiver ${selfType} resolves to an unanswerable projection`;
            this.lets.length = beforeLets;
            continue;
          }
          const recv = this.exprOfType(selfType, depth + 1);
          if (!recv.expr) {
            lastFail = `constructor '${cand.name}' receiver ${selfType} does not synthesize: ${recv.reason}`;
            this.lets.length = beforeLets;
            continue;
          }
          receiverVar = recv.expr;
          // a mut-method constructor writes through the caller's object:
          // the synthesized value rebinds into a mutable place, the same
          // shape the entry-level receiver wrap spells
          if (parseParams(cand.params).some((p) => p.isMutSelf)) {
            const mutVar = this.fresh("mutv");
            this.lets.push(`  let mut ${mutVar} = ${receiverVar};`);
            receiverVar = mutVar;
          }
          const call = this.callOf(
            cand,
            merged,
            depth + 1,
            receiverVar,
            cand.generics,
          );
          if (!call.ok) {
            lastFail = `constructor '${cand.name}': ${call.reason}`;
            this.lets.length = beforeLets;
            continue;
          }
          return this.bindConstructor(call.text, cand.ret, depth, name);
        }
        const call = this.callOf(cand, gen.map, depth + 1, null, cand.generics);
        if (!call.ok) {
          lastFail = `constructor '${cand.name}': ${call.reason}`;
          this.lets.length = beforeLets;
          continue;
        }
        return this.bindConstructor(call.text, cand.ret, depth, name);
      }
      const lit = this.tryStructLiteral(name, text, decl, depth);
      if (lit) return lit;
      return {
        expr: null,
        reason: lastFail || `no constructor of '${name}' synthesizes`,
      };
    } finally {
      this.building.delete(name);
    }
  }

  /**
   * The struct-literal arm: a struct's fields are nameable wherever the
   * type is, so `svg.SvgFill { ... }` and `Vec3[f64] { x: 0.0, ... }` are
   * honest constructions when no constructor fn synthesizes. Null when
   * the fields do not synthesize.
   */
  tryStructLiteral(name, text, decl, depth) {
    if (!decl.fields || decl.fields.length === 0) return null;
    const argsMatch = text.match(/\[([^\]]*)\]\s*$/);
    const argTexts = argsMatch
      ? splitTop(argsMatch[1]).map((a) => a.trim())
      : [];
    const fieldMap = new Map();
    decl.genericVars.forEach((v, i) =>
      fieldMap.set(v, argTexts[i] || ROW_PREFERENCE[0]),
    );
    const parts = [];
    const priorCtx = this.ctxPkg;
    const priorQual = this.annotationQualifier;
    this.ctxPkg = decl.pkg;
    this.annotationQualifier = decl.unit;
    try {
      for (const f of decl.fields) {
        const fType = this.substitute(
          f.type,
          fieldMap,
          decl.genericVars.join(", "),
        );
        if (/@@/.test(fType)) return null;
        const e = this.exprOfType(fType, depth + 1);
        if (!e.expr) return null;
        parts.push(`${f.name}: ${e.expr}`);
      }
    } finally {
      this.ctxPkg = priorCtx;
      this.annotationQualifier = priorQual;
    }
    // the qualified head (`video.Y4mSpec { ... }`) — a driver file sees
    // every module type through its import qualifier
    const head = `${decl.unit}.${name}${argTexts.length ? `[${argTexts.join(", ")}]` : ""}`;
    const binding = this.fresh("v");
    this.lets.push(`  let ${binding} = ${head} { ${parts.join(", ")} };`);
    return { expr: binding, reason: null };
  }

  /**
   * Bind a constructor call into a driver let, unwrapping a Result arm.
   * A Result whose payload is an ARRAY of the target type yields the
   * array under one binding and the element under the next (`midi.parse`
   * answers the whole file's events; the receiver is its first).
   */
  bindConstructor(callText, retText, depth, targetName) {
    const binding = this.fresh("v");
    // the yield may wrap the target in a Result (unwrap through the arm —
    // the placeholder arguments may refuse at run; the driver exits 0
    // through `Err` and the later calls ride the next run driver) or in an
    // ARRAY of it (the only constructor of `Event` is the track's event
    // list — the receiver is its first element)
    const trim = retText.trim();
    let inner = trim;
    let unwraps = false;
    const res = trim.match(/^Result\[\s*([^,]+?)\s*,/s);
    if (res) {
      inner = res[1].trim();
      unwraps = true;
    }
    const arr = inner.match(/^Array\[(.+?)\]\s*$/s);
    const yieldsArray = arr && targetName && simpleName(arr[1]) === targetName;
    if (unwraps) {
      this.lets.push(`  let ${binding} = match ${callText} {`);
      this.lets.push(`    Ok(v) => v,`);
      this.lets.push(`    Err(_) => return 0`);
      this.lets.push(`  };`);
    } else {
      this.lets.push(`  let ${binding} = ${callText};`);
    }
    if (yieldsArray) {
      const elemBinding = this.fresh("v");
      this.lets.push(`  let ${elemBinding} = ${binding}[0];`);
      return { expr: elemBinding, reason: null };
    }
    return { expr: binding, reason: null };
  }

  /** The full call text for one entry. Turbofish carries only fn-level generics. */
  callOf(entry, genMap, depth, receiverVar, genClause) {
    if (depth > 8) return { ok: false, reason: "call depth limit exceeded" };
    const args = [];
    for (const p of parseParams(entry.params)) {
      if (p.isSelf || p.isMutSelf) continue; // receivers ride the binding
      const substituted = this.substitute(p.type, genMap, genClause);
      if (/@@/.test(substituted)) {
        return {
          ok: false,
          reason: `parameter '${p.text}' resolves to an associated-type projection no concrete row answers`,
        };
      }
      const e = this.exprOfType(substituted, depth);
      if (!e.expr)
        return {
          ok: false,
          reason: `parameter of type ${substituted} does not synthesize: ${e.reason}`,
        };
      args.push(e.expr);
    }
    const fnGenMap = new Map();
    if (genClause) {
      for (const g of parseGenerics(genClause)) {
        const row = genMap.get(g.name);
        if (row !== undefined) fnGenMap.set(g.name, row);
      }
    }
    const fish =
      fnGenMap.size > 0 ? `[${[...fnGenMap.values()].join(", ")}]` : "";
    const text = receiverVar
      ? `${receiverVar}.${entry.name}${fish}(${args.join(", ")})`
      : `${entry.qualifier}.${entry.name}${fish}(${args.join(", ")})`;
    return { ok: true, text, reason: null };
  }
}

// --------------------------------------------------------- qualifier routes --

/** The std units (stems), read once. */
let _stdUnits = null;
function stdUnitStems() {
  if (_stdUnits) return _stdUnits;
  const names = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith(".rho"))
        names.push(entry.name.slice(0, -4));
      else if (
        entry.isDirectory() &&
        existsSync(join(dir, entry.name, "mod.rho"))
      )
        names.push(entry.name);
    }
  };
  walk(STD_ROOT);
  _stdUnits = names.sort();
  return _stdUnits;
}

/**
 * The qualifier routes a driver can import: module stem -> the candidate
 * (pkg, unit) routes, own package first. Stems collide across packages
 * (`kernels/protocol` and `binary/protocol`), so the driver resolves each
 * qualifier by the member it addresses.
 */
function qualifierCandidates() {
  const map = new Map();
  const add = (stem, route, priority) => {
    if (!map.has(stem)) map.set(stem, []);
    map.get(stem).push({ route, priority });
  };
  for (const lib of LIBRARIES)
    for (const unit of lib.modules) add(unit, `${lib.pkg}/${unit}`, 1);
  for (const unit of stdUnitStems()) add(unit, `std/${unit}`, 2);
  for (const list of map.values())
    list.sort(
      (a, b) => a.priority - b.priority || a.route.localeCompare(b.route),
    );
  return map;
}

/** The module members a route publishes (for the member-aware resolution). */
function routeMembers(mods) {
  const map = new Map();
  for (const mod of mods) {
    const names = new Set();
    for (const [n] of mod.types) names.add(n);
    for (const f of mod.freeFns) names.add(f.name);
    map.set(`${mod.pkg}/${mod.unit}`, names);
  }
  return map;
}

/**
 * The import plan a driver text needs. Every `word.member` pair resolves
 * member-aware (the route publishing the member wins; the driver's own
 * package wins ties) — one stem can address two modules (`io.Reader` in
 * std/io beside `io.overBytes` in binary/io), so a second route for one
 * stem imports under a numbered alias and the generated text rewrites its
 * occurrences to it.
 */
function importPlanFor(text, ownPkg, mods) {
  const candidates = qualifierCandidates();
  const members = routeMembers(mods);
  const resolveRoute = (q, member) => {
    const list = candidates.get(q);
    if (!list || list.length === 0) return null;
    if (list.length === 1) return list[0].route;
    for (const c of list) {
      const names = members.get(c.route);
      if (names && names.has(member)) return c.route;
    }
    return list[0].route;
  };
  // the pairs ride per line: a `println("E binary/codec.Encoder.bytes")`
  // marker line spells a surface key — data, never a qualifier reference —
  // and stays out of the plan
  const lineRefs = [];
  const lines = text.split("\n");
  lines.forEach((line, li) => {
    if (line.trim().startsWith("println(")) return;
    for (const m of line.matchAll(/\b([a-z_]\w*)\.([A-Za-z_]\w*)/g)) {
      lineRefs.push({
        li,
        line,
        q: m[1],
        member: m[2],
        whole: m[0],
        index: m.index,
      });
    }
  });
  const pairs = lineRefs.filter((p) => candidates.has(p.q));
  // per qualifier: the routes its occurrences resolve to
  const aliasByRoute = new Map(); // `${q}|${route}` -> alias spelling
  const imports = new Map(); // alias -> route
  const routesByQ = new Map();
  for (const p of pairs) {
    const route = resolveRoute(p.q, p.member);
    if (!route) continue;
    if (!routesByQ.has(p.q)) routesByQ.set(p.q, []);
    if (!routesByQ.get(p.q).includes(route)) routesByQ.get(p.q).push(route);
  }
  for (const [q, routes] of routesByQ) {
    routes.forEach((route, i) => {
      const alias = i === 0 ? q : `${q}${i + 1}`;
      aliasByRoute.set(`${q}|${route}`, alias);
      imports.set(alias, route);
    });
  }
  // rewrite occurrences whose route is not the qualifier's first choice,
  // per line, right to left so the indices stay valid
  const byLine = new Map();
  for (const p of pairs) {
    const route = resolveRoute(p.q, p.member);
    if (!route) continue;
    const alias = aliasByRoute.get(`${p.q}|${route}`);
    if (alias && alias !== p.q) {
      if (!byLine.has(p.li)) byLine.set(p.li, []);
      byLine.get(p.li).push({ ...p, alias });
    }
  }
  const out = lines.slice();
  for (const [li, rewrites] of byLine) {
    let line = out[li];
    for (const r of rewrites.reverse()) {
      line =
        line.slice(0, r.index) +
        `${r.alias}.${r.member}` +
        line.slice(r.index + r.whole.length);
    }
    out[li] = line;
  }
  return { text: out.join("\n"), imports: [...imports] }; // [alias, route] pairs
}

// ---------------------------------------------------------------- the leg --

async function compileDriver(source) {
  const compiled = compileProject(source, {
    path: join(ROOT, "tools", "surface-instantiation-driver.rho"),
    scopes: [{ dir: join(ROOT, "tools"), dependencies: repoDependencyTable() }],
    resolve: diskResolver(),
  });
  if (!compiled.result.ok) {
    return {
      ok: false,
      diags: compiled.result.diagnostics
        .slice(0, 6)
        .map((d) => `${d.severity}: ${d.message}`)
        .join("\n  "),
    };
  }
  return { ok: true, wasm: compiled.result.wasm };
}

/**
 * Instantiate one driver. A module whose import graph carries the
 * preview1 file system throws RhoFsUnavailable in this leg's plain host
 * — the error is tagged `fsTier` so the run loop can gate the whole
 * module on the host capability (the compile pin keeps every name).
 */
async function instantiateDriver(wasm, log) {
  try {
    return await instantiateRho(wasm.slice(), (chunk, fd) => {
      if (fd === 1) log.text += chunk;
    });
  } catch (err) {
    // the plain host provides no preview1 file system and no browser-tier
    // host APIs (`rho_canvas`, `rho_webgl`, ...) — a module whose import
    // graph carries either gates on the host, never a per-fn red
    if (/RhoFsUnavailable|Import #\d+ "rho_/.test(String(err))) {
      err.fsTier = true;
    }
    throw err;
  }
}

/** Run one instantiated driver; stdout markers ride a trap's error. */
async function runDriver(instance, log) {
  try {
    instance.exports.main();
  } catch (err) {
    err.markerLog = log.text;
    throw err;
  }
  return log.text;
}

/** The last `E <name>` marker a trapped run printed — the trapper's name. */
function lastMarker(text) {
  const hits = [...text.matchAll(/^E (\S+)$/gm)];
  return hits.length ? hits[hits.length - 1][1] : null;
}

/**
 * Assemble one module's driver: an import line per resolved qualifier
 * route, then the `E <name>` marker + synthesized lets + call per entry.
 */
function assembleDriver(mod, synthesized, mods) {
  const body = [];
  for (const s of synthesized) {
    body.push(`  println("E ${s.entry.key}");`);
    for (const l of s.lets) body.push(l);
    body.push(`  let _ = ${s.call};`);
  }
  const plan = importPlanFor(body.join("\n"), mod.pkg, mods);
  const lines = [];
  for (const [alias, route] of plan.imports) {
    if (route === `${mod.pkg}/${mod.unit}`) continue; // the own unit imports bare
    lines.push(
      alias === aliasFromRoute(route)
        ? `import "${route}";`
        : `import "${route}" as ${alias};`,
    );
  }
  lines.push(`import "${mod.pkg}/${mod.unit}";`);
  lines.push("", "fn main() -> i32 {", plan.text, "  return 0;", "}");
  return lines.join("\n");
}

/** The natural alias a route imports under: its module stem. */
function aliasFromRoute(route) {
  return route.split("/").pop();
}

/** Synthesize one entry's call + lets, or the reason it cannot. */
function synthesizeEntry(entry, index, overrideRow) {
  const synth = new Synthesizer(index);
  synth.own = { pkg: entry.pkg, unit: entry.unit };
  synth.overrideRow = overrideRow || null;
  // the entry's own signatures speak its module's dialect: a bare name in
  // a parameter type is the entry's unit's own type, and the annotation
  // spellings take that unit's qualifier
  synth.annotationQualifier = entry.unit;
  const gen = entry.generics
    ? synth.resolveGenerics(entry.generics)
    : { map: new Map(), failed: null };
  const impl = entry.implSelfType
    ? synth.resolveGenerics(entry.implGenerics)
    : { map: new Map(), failed: null };
  const merged = new Map([...impl.map, ...gen.map]);
  let fail = gen.failed || impl.failed;
  let receiverVar = null;
  if (!fail && entry.implSelfType) {
    const selfType = synth.substitute(
      entry.implSelfType,
      merged,
      entry.implGenerics,
    );
    if (/@@/.test(selfType)) {
      fail = `receiver type ${entry.implSelfType} resolves to an associated-type projection no concrete row answers`;
    } else {
      const recv = synth.exprOfType(selfType, 1);
      if (!recv.expr)
        fail = `receiver of type ${selfType} does not synthesize: ${recv.reason}`;
      else receiverVar = recv.expr;
    }
  }
  if (!fail) {
    // a `mut self` method writes through the caller's object: the call's
    // receiver must be a mutable place, so the synthesized value rebinds
    let callVar = receiverVar;
    if (receiverVar && parseParams(entry.params).some((p) => p.isMutSelf)) {
      callVar = synth.fresh("mutv");
      synth.lets.push(`  let mut ${callVar} = ${receiverVar};`);
    }
    const call = synth.callOf(entry, merged, 1, callVar, entry.generics);
    if (!call.ok) fail = call.reason;
    else
      return {
        entry,
        lets: synth.lets.slice(),
        call: call.text,
        overrideRow: synth.overrideRow || undefined,
      };
  }
  return { entry, reason: fail };
}

/** The whole package tree, scanned once: modules, index, surface. */
function scanAll() {
  const mods = [];
  for (const lib of LIBRARIES) {
    for (const unit of lib.modules) {
      mods.push(
        scanModule(lib.pkg, unit, unitComposite(libRoot(lib.pkg), unit)),
      );
    }
  }
  // std rides the INDEX only: the packages' signatures name std types
  // (`random.Xo`, `io.Reader`, `complex.Complex128`) and its impls fill
  // the row table beside the rho-libs ones. std's own surface is the
  // toolchain's suite's to pin; this leg's scope is the @rho-libs tree.
  const stdMods = [];
  for (const unit of stdUnitStems()) {
    stdMods.push(scanModule("std", unit, unitComposite(STD_ROOT, unit)));
  }
  const index = buildIndex([...mods, ...stdMods]);
  return { mods, stdMods, index, entries: surfaceEntries(mods) };
}

/**
 * The internals are exported for reuse (a one-off probe script imports
 * them); the tests themselves register only when this file is the entry,
 * the way `node --test` runs it — an import from another script reads the
 * machinery without running the suite.
 */
export {
  scanModule,
  scanAll,
  buildIndex,
  surfaceEntries,
  synthesizeEntry,
  assembleDriver,
  Synthesizer,
};

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1])
) {
  describe("the surface instantiation pin", () => {
    it(
      "every pub fn in every @rho-libs module compiles through a synthesized call, and the cheap drivers run to exit 0",
      { timeout: 10 * 60 * 1000 },
      async () => {
        // ---- scan every module of every package ----
        const { mods, index, entries } = scanAll();
        assert.ok(
          entries.length >= 1000,
          `the scan saw only ${entries.length} pub fns — the enumeration broke`,
        );

        // ---- synthesize one call per name ----
        const instantiated = [];
        const unlisted = [];
        const cfgDropped = [];
        const perPackage = new Map();
        for (const entry of entries) {
          if (!perPackage.has(entry.pkg))
            perPackage.set(entry.pkg, { inst: 0, skip: 0, cfg: 0, total: 0 });
          const tally = perPackage.get(entry.pkg);
          tally.total += 1;
          const listed = SKIPS[entry.key];
          if (!entry.selected || entry.implDropped) {
            // a `#[cfg]` arm this build drops (the fn's own, or the impl's
            // roof): derived mechanically from the source's own attributes
            // every run — a counted category beside the hand-maintained
            // skips, never a list entry to maintain
            tally.cfg += 1;
            cfgDropped.push(entry.key);
            if (listed) {
              unlisted.push(
                `${entry.key} is listed as a skip but is only dropped by its cfg arm (${entry.cfgText || entry.implCfgText}) — drop the entry`,
              );
            }
            continue;
          }
          const s = synthesizeEntry(entry, index);
          if (!s.reason) {
            instantiated.push(s);
            tally.inst += 1;
            // a listed entry whose fn synthesizes is a RUN-trap skip by
            // design — staleness (the fn ran clean) is adjudicated in the
            // run loop, where the trap either happens or it does not
            continue;
          }
          tally.skip += 1;
          if (!listed) unlisted.push(`${entry.key} — ${s.reason}`);
        }
        assert.deepEqual(
          unlisted,
          [],
          `pub fn(s) the synthesizer cannot instantiate and the skip list does not name:\n  ${unlisted.join("\n  ")}`,
        );
        assert.ok(
          Object.keys(SKIPS).length <= SKIP_CEILING,
          `the named-skip list grew past ${SKIP_CEILING} (${Object.keys(SKIPS).length} entries) — lift the ceiling deliberately`,
        );
        const keys = new Set(entries.map((e) => e.key));
        const stale = Object.keys(SKIPS).filter((k) => !keys.has(k));
        assert.deepEqual(
          stale,
          [],
          `skip list entries naming fns that no longer exist: ${stale.join(", ")}`,
        );

        // ---- per-module drivers: compile everything, run clean ----
        const byUnit = new Map();
        for (const s of instantiated) {
          const unitKey = `${s.entry.pkg}/${s.entry.unit}`;
          if (!byUnit.has(unitKey)) byUnit.set(unitKey, []);
          byUnit.get(unitKey).push(s);
        }
        const compileFailures = [];
        const runTraps = [];
        const fsGated = [];
        for (const unitKey of [...byUnit.keys()].sort()) {
          const [pkg, unit] = unitKey.split("/");
          const mod = mods.find((m) => m.pkg === pkg && m.unit === unit);
          const all = byUnit
            .get(unitKey)
            .sort((a, b) => a.entry.name.localeCompare(b.entry.name));

          // the compile driver: every name, allowed to trap at run
          const compileSource = assembleDriver(mod, all, mods);
          let compiled = await compileDriver(compileSource);
          let survivors = all;
          if (!compiled.ok) {
            // per-function isolation: name the exact function, its error, and
            // the synthesized driver — with a ROW LADDER first (a generic
            // fn's body may need a float row; the default instantiation is
            // the preference row, and the ladder walks the concrete rows
            // before any name is declared a compile gap)
            const perFn = [];
            const rescued = [];
            for (const s of all) {
              let placed = null;
              let firstDiags = null;
              let firstDriver = null;
              // the ladder only means something for generics: a monomorphic
              // name has no row to walk
              const hasGenerics = Boolean(
                s.entry.generics || s.entry.implGenerics,
              );
              const rows = hasGenerics ? ROW_PREFERENCE : [null];
              for (const row of rows) {
                const cand = synthesizeEntry(s.entry, index, row);
                if (cand.reason) continue; // this row's types do not synthesize
                const one = assembleDriver(mod, [cand], mods);
                const oneCompiled = await compileDriver(one);
                if (oneCompiled.ok) {
                  placed = cand;
                  break;
                }
                if (!firstDiags) {
                  firstDiags = oneCompiled.diags;
                  firstDriver = one;
                }
              }
              if (placed) {
                rescued.push(placed);
              } else {
                perFn.push(
                  `${s.entry.key}:\n  ${firstDiags}\n--- driver ---\n${firstDriver}`,
                );
              }
            }
            if (perFn.length > 0) {
              compileFailures.push(
                `${unitKey} (per-function isolation):\n  ${perFn.join("\n  ")}`,
              );
            }
            survivors = rescued;
            if (survivors.length === 0) continue; // no run driver when no name compiles
            // rebuild the module driver over the rows the ladder placed
            const rebuilt = assembleDriver(mod, survivors, mods);
            compiled = await compileDriver(rebuilt);
            if (!compiled.ok) {
              compileFailures.push(
                `${unitKey} (rebuilt over the ladder's rows):\n  ${compiled.diags}`,
              );
              continue;
            }
          }

          // the run loop: the markers name a trapper. A trap a listed skip
          // names is expected (placeholder arguments refuse at run); the
          // name leaves the run driver — the compile driver keeps it — and
          // the rerun proceeds. An UNLISTED trap reds: it is either a new
          // finding or a name the skip list must declare deliberately. An
          // instantiate-time RhoFsUnavailable gates the whole module on the
          // host's file system — a derived category beside the cfg-drops,
          // never a red. A LISTED name that rode a clean run never trapped:
          // its skip entry is stale and the drift law reds it.
          let alive = all;
          const cleanRunNames = [];
          for (let round = 0; round <= all.length; round++) {
            const log = { text: "" };
            let instance;
            try {
              instance = await instantiateDriver(compiled.wasm, log);
            } catch (err) {
              if (err.fsTier) {
                fsGated.push(
                  `${unitKey} — the import graph carries the preview1 file system; ${alive.length} names compile-pinned, the run gates on the host`,
                );
                break;
              }
              runTraps.push(
                `${unitKey}: instantiate threw — ${String(err).slice(0, 120)}`,
              );
              break;
            }
            try {
              await runDriver(instance, log);
              for (const st of alive) {
                if (SKIPS[st.entry.key]) cleanRunNames.push(st.entry.key);
              }
              break; // exit 0 — this module's run is clean
            } catch (err) {
              const key = lastMarker(err.markerLog || "");
              if (!key) {
                runTraps.push(
                  `${unitKey}: a trap no marker names — ${String(err).slice(0, 120)}`,
                );
                break;
              }
              if (!SKIPS[key]) {
                runTraps.push(
                  `${key} traps at run on placeholder arguments and the skip list does not name it (${String(err).slice(0, 80)})`,
                );
                break;
              }
              alive = alive.filter((st) => st.entry.key !== key);
              if (alive.length === 0) break;
              const nextSource = assembleDriver(mod, alive, mods);
              compiled = await compileDriver(nextSource);
              if (!compiled.ok) {
                compileFailures.push(
                  `${unitKey} (run driver after dropping ${key}):\n  ${compiled.diags}`,
                );
                break;
              }
            }
          }
          for (const staleRun of cleanRunNames) {
            runTraps.push(
              `${staleRun} is listed as a run-trap skip but ran clean this calibration — drop the entry`,
            );
          }
        }
        assert.deepEqual(
          compileFailures,
          [],
          `pub fn(s) that FAIL TO COMPILE through their synthesized calls:\n  ${compileFailures.join("\n  ")}`,
        );
        assert.deepEqual(
          runTraps,
          [],
          `run-trap drift:\n  ${runTraps.join("\n  ")}`,
        );

        // the calibration tally (RHO_SURFACE_TALLY=1 names it on success):
        // per package, the names instantiated, the mechanically derived
        // cfg-dropped arms, the hand-maintained skips, and the total
        if (process.env.RHO_SURFACE_TALLY) {
          for (const [pkg, t] of [...perPackage].sort()) {
            console.log(
              `surface ${pkg}: instantiated ${t.inst}, cfg-dropped ${t.cfg}, named-skip ${t.skip}, total ${t.total}`,
            );
          }
          const total = [...perPackage.values()].reduce(
            (a, t) => ({
              inst: a.inst + t.inst,
              skip: a.skip + t.skip,
              cfg: a.cfg + t.cfg,
              total: a.total + t.total,
            }),
            { inst: 0, skip: 0, cfg: 0, total: 0 },
          );
          console.log(
            `surface TOTAL: instantiated ${total.inst}, cfg-dropped ${total.cfg}, named-skip ${total.skip}, total ${total.total}`,
          );
          for (const g of fsGated) console.log(`run-gated ${g}`);
        }
      },
    );

    it("the nine names the coverage waves found never-compiled instantiate today", async () => {
      // The wave's own finds, pinned by name: each drives through the real
      // compiler in a dedicated per-function driver. The first seven are
      // the December wave's; eye and zipMap are the two this leg itself
      // caught (the alias's missing turbofish, the walk's missing root
      // slice) — cured on this lane, the run pins ride tests/ndarray.
      const wave = [
        "randInt",
        "nanMean",
        "nanMin",
        "nanMax",
        "scaleAddInto",
        "trace",
        "matmulMixed",
        "eye",
        "zipMap",
      ];
      const { mods, index } = scanAll();
      const mod = mods.find((m) => m.pkg === "ndarray" && m.unit === "numeric");
      const fns = new Map(
        [...mod.freeFns, ...mod.methods].map((f) => [f.name, f]),
      );
      for (const name of wave) {
        const fn = fns.get(name);
        assert.ok(
          fn,
          `${name} vanished from ndarray/numeric — amend the wave pin`,
        );
        const s = synthesizeEntry(
          { ...fn, key: `ndarray/numeric.${name}`, qualifier: "numeric" },
          index,
        );
        assert.ok(!s.reason, `${name} does not synthesize: ${s.reason}`);
        const source = assembleDriver(mod, [s], mods);
        const compiled = await compileDriver(source);
        assert.equal(
          compiled.ok,
          true,
          `${name} does not compile:\n  ${compiled.diags}`,
        );
      }
    });
  });
}
