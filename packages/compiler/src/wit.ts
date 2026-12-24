/**
 * The component face's WIT world generator (`rho build --component`, piece
 * 1): the `#[export]` surface of a compiled module rendered as one WIT
 * package file — every export an interface function, every exported type a
 * WIT `record`/`variant`/`enum`/`list`/`option`/`result`/`tuple`, `map` and
 * `set` as a list of pairs, a defaulted parameter an `option`, docs as WIT
 * doc comments.
 *
 * The generator reads the module's `rho_abi` section through the one reader
 * (`readRhoAbi`, abi.ts) — the same source of truth the `.d.ts` generator
 * reads — so the WIT and the declarations cannot disagree: the same export
 * table, the same shape records, the same order. Types are named: every
 * composite an export's signature reaches joins the interface once (by its
 * runtime type tag), in first-mention order, after the `#[export]`-annotated
 * types' own records (the section's exported-types order) — the section's
 * own deterministic order, never a sort.
 *
 * An `#[export]`-annotated type takes its face from the mark: `#[export(value)]`
 * (or a value face default) crosses BY VALUE — the same shape record every
 * non-annotated struct spells — so its record joins the interface like any
 * other reached composite; a HANDLE-face type (`#[export(handle)]`, the
 * class face) refuses: the section spells its by-value shape while the core
 * export passes the live pointer, so a signature reaching one omits with
 * the `handle` kind named. What cannot cross the component face at all: a
 * `handle` position (the class face's method receiver — the dotted
 * `Type.method` rows the walk never reads), a closure (`fn` value), a
 * `map` or a `set` (the 0.1.0 face's carried set —
 * the pair-list spelling below is the documented mapping for the wave that
 * lifts the refusal), a cyclic shape (the section's `type-ref` leaf) and an
 * unknown pool kind — each omits its export from the world with the kind
 * named, the core module keeping every export it built. The refusal walk is
 * the one truth for this generator and the adapter synthesis both
 * (componentabi.ts's `componentRefusal`) — a shape one side carries, the
 * other does too.
 *
 * WIT names are kebab-case and share one namespace per interface (types and
 * functions cannot collide). The mapping is mechanical — camelCase
 * boundaries and `_` spell `-`, everything lowercased — and the face refuses
 * what it cannot spell: a name that kebab-ifies to nothing, one that lands
 * on a WIT keyword (the set below is the real parser's, probed word by word
 * against `wasm-tools component embed`), or two names landing on one
 * spelling. Every refusal is an omission with the kind named, never a
 * wrong-world byte.
 *
 * The emitted version pair spells the WIT package's semver with three
 * components (`@<major>.<minor>.0`) — the version the WIT parser accepts;
 * a two-part version refuses at parse.
 *
 * Zero Node-only dependencies for browser compatibility.
 */

import { readRhoAbi, type RhoAbiValueType } from "./abi.js";
import { componentRefusal } from "./componentabi.js";

/**
 * The identifiers WIT reserves — the exact keyword set the wit-parser the
 * embed step runs under rejects as an item name ("expected an identifier
 * or string, found keyword"), probed word by word. A rho name whose kebab
 * spelling lands here cannot name a WIT item: the face omits the item with
 * the kind named and the rename fix (`#[export("newName")]` on the
 * function, or rename the type).
 */
export const WIT_KEYWORDS: ReadonlySet<string> = new Set([
  "use",
  "world",
  "package",
  "interface",
  "record",
  "func",
  "variant",
  "enum",
  "flags",
  "resource",
  "static",
  "own",
  "tuple",
  "list",
  "option",
  "result",
  "string",
  "char",
  "bool",
  "u8",
  "u16",
  "u32",
  "u64",
  "s8",
  "s16",
  "s32",
  "s64",
  "f32",
  "f64",
  "future",
  "stream",
  "as",
  "export",
  "import",
  "include",
  "async",
  "borrow",
  "constructor",
]);

/**
 * The kebab-case spelling a rho identifier takes as a WIT item name:
 * camelCase boundaries and underscores spell `-`, the whole thing
 * lowercased, runs of `-` collapsed, leading and trailing `-` trimmed.
 * `readLine` spells `read-line`, `ImageSlice` spells `image-slice`,
 * `HTTPServer` spells `http-server`, `image_slice` spells the same — which
 * is exactly why the naming law refuses two names landing on one spelling.
 * Returns the empty string when the name cannot spell at all (rho
 * identifiers are ASCII letters, `_` and digits, so anything else — and a
 * name that is only underscores — spells nothing); the caller omits with
 * the kind named. A `-` rides through (with the same collapse and trim
 * the contract spells): the component face feeds this function the
 * already-kebab name its own core exports carry (`acme:pkg/api#read-line`
 * unwraps to `read-line`), so a kebab spelling must be the spelling —
 * a rho identifier never carries one, so no source-named item changes.
 */
export function toWitName(name: string): string {
  let out = "";
  for (let i = 0; i < name.length; i++) {
    const ch = name.charAt(i);
    if (ch === "_" || ch === "-") {
      out += "-";
      continue;
    }
    const code = name.charCodeAt(i);
    if (code >= 65 && code <= 90) {
      // A-Z: a camel boundary sits before an uppercase letter that follows
      // a lowercase letter or digit, or that opens a lowercase tail after
      // an acronym run (`HTTPServer` spells `http-server`).
      const prev = i > 0 ? name.charAt(i - 1) : "";
      const next = i + 1 < name.length ? name.charAt(i + 1) : "";
      const lowerPrev = prev >= "a" && prev <= "z";
      const digitPrev = prev >= "0" && prev <= "9";
      const upperPrev = prev >= "A" && prev <= "Z";
      const lowerNext = next >= "a" && next <= "z";
      if ((lowerPrev || digitPrev) && out.length > 0 && !out.endsWith("-"))
        out += "-";
      else if (upperPrev && lowerNext && out.length > 0 && !out.endsWith("-"))
        out += "-";
      out += String.fromCharCode(code + 32);
      continue;
    }
    if ((code >= 97 && code <= 122) || (code >= 48 && code <= 57)) {
      out += ch;
      continue;
    }
    return ""; // rho identifiers are ASCII letters, `_` and digits only; anything else cannot spell
  }
  return out.replace(/-{2,}/g, "-").replace(/^-+|-+$/g, "");
}

/** True when `name` can name a WIT item: non-empty, not a keyword. */
export function isWitName(name: string): boolean {
  return name !== "" && !WIT_KEYWORDS.has(name);
}

/** The scalar prim names the boundary carries, mapped onto WIT's scalars. */
const SCALAR_WIT: Readonly<Record<string, string>> = {
  i32: "s32",
  byte: "u8",
  u32: "u32",
  u16: "u16",
  i8: "s8",
  i16: "s16",
  i64: "s64",
  u64: "u64",
  f32: "f32",
  f64: "f64",
  bool: "bool",
  char: "char",
};

/** The unit scalar's WIT spelling inside a result arm (`result<_, E>`). */
const UNIT = "unit";

/** Options of `generateWit` — the ids and the docs lookup. */
export interface WitOptions {
  /**
   * The WIT package id the world file's `package` line spells —
   * `<namespace>:<package>@<major>.<minor>.0`, versioned with the built
   * package (the manifest's `[package] namespace` key; absent, the package
   * name or the file stem serves on both sides). A namespace whose kebab
   * spelling is empty or keyword is the caller's refusal (the CLI's), not
   * this walk's — the generator spells the id verbatim.
   */
  packageId: string;
  /** The world's kebab name (the built package's or file stem's). */
  worldName: string;
  /** The interface's kebab name — the module's API face inside the world. */
  interfaceName: string;
  /**
   * The doc-text lookup: a name (the export's wasm name, or the rho source
   * name a rename sits beside; a reached type's declared name) to its
   * `///` doc-comment run. The caller builds it from the source (the same
   * extraction `rho doc` renders); WIT doc comments carry the lines
   * verbatim.
   */
  docs?: ReadonlyMap<string, string>;
}

/** What `generateWit` produced for one module. */
export interface WitGeneration {
  /** The full world file's text, newline-terminated. */
  text: string;
  /**
   * The command face's foreign-package file (the `wasi:cli@0.2.6` run
   * interface the world exports), when the module carried a main — the
   * world references it, and the wasm-tools embed reads it from the
   * directory layout's `deps/wasi-cli/` beside the world file. Undefined on
   * a library build (one package, one file).
   */
  depsText?: string;
  /**
   * The exports the component face OMITTED, in section order, each naming
   * the export and the kind that refused it. The core module keeps every
   * export — the omission is the component face's alone. The kinds:
   * `handle` (a signature reaching a class-face receiver), `closure` (an
   * `fn` value), `map` and `set` (outside the 0.1.0 face's carried set),
   * `cyclic shape` (a `type-ref` leaf), `unknown pool kind`
   * (a record the reader could not materialize — its own reason rides the
   * export's `uncallable` row), `name cannot spell`, `name is a WIT
   * keyword`, `names collide` (two items on one kebab spelling), and the
   * member-level causes (`field name`, `variant name`, `field type`,
   * `variant payload`, and their collide forms) that refuse the composite
   * an export reaches.
   */
  omitted: { name: string; kind: string }[];
  /** The interface's function names, in section order (kebab spellings). */
  functions: string[];
}

/** One WIT named type collected off a reached composite shape. */
interface WitType {
  /** The WIT item name (kebab, uniqueness checked by the collector). */
  name: string;
  /** The shape's DECLARED name — the docs lookup's key (a rename's rho side). */
  declared: string;
  /** The full definition's lines (indented one level, inside the interface). */
  lines: string[];
  /** The shape's runtime type tag (the identity two shapes of one type share). */
  tag: number;
}

/** The doc lines a name carries, as the lookup answers (empty when none). */
function docLines(
  docs: ReadonlyMap<string, string> | undefined,
  names: string[],
): string[] {
  if (docs === undefined) return [];
  for (const name of names) {
    const text = docs.get(name);
    if (text !== undefined && text.trim().length > 0)
      return text.replace(/\r\n/g, "\n").split("\n");
  }
  return [];
}

/** The `///` doc-comment block, indented one level. */
function docBlock(lines: string[], indent: string): string[] {
  return lines.map((line) => `${indent}/// ${line}`);
}

/**
 * The walk context: the composites registered so far (by tag) and the
 * names taken. The walk refuses nothing itself — a spelling failure
 * returns undefined and the export-level walk names the cause.
 */
class TypeCollector {
  readonly byTag = new Map<number, WitType>();
  readonly taken: Set<string>;

  constructor(interfaceName: string) {
    // The interface's own name is taken: a type spelling onto it collides.
    this.taken = new Set([interfaceName]);
  }

  /** The WIT name of an already-collected composite, if any. */
  nameOfTag(tag: number): string | undefined {
    return this.byTag.get(tag)?.name;
  }

  /**
   * Register a composite under a fresh unique kebab name derived from its
   * declared name; `undefined` when the name cannot spell, is a keyword, or
   * every suffixed variant is taken (the caller omits with the kind named).
   */
  register(
    declaredName: string,
    tag: number,
    fail: (kind: string) => void,
  ): string | undefined {
    const existing = this.byTag.get(tag);
    if (existing !== undefined) return existing.name;
    const base = toWitName(declaredName);
    if (base === "") {
      fail("name cannot spell");
      return undefined;
    }
    if (WIT_KEYWORDS.has(base)) {
      fail("name is a WIT keyword");
      return undefined;
    }
    let name = base;
    let n = 2;
    while (this.taken.has(name)) {
      name = `${base}-${n}`;
      n++;
    }
    this.taken.add(name);
    this.byTag.set(tag, { name, declared: declaredName, lines: [], tag });
    return name;
  }

  /** Record a registered composite's definition lines. */
  define(tag: number, lines: string[]): void {
    const entry = this.byTag.get(tag);
    if (entry !== undefined) entry.lines = lines;
  }

  /** Undo a registration whose members refused (the export omits instead). */
  unregister(tag: number, name: string): void {
    this.byTag.delete(tag);
    this.taken.delete(name);
  }
}

/**
 * One value's WIT type spelling, in the collector's context: named
 * composites reference their collected item; anonymous kinds spell inline.
 * Returns undefined when the shape has no WIT spelling the face carries —
 * a `handle`, a closure, a cyclic `type-ref` leaf, or an unknown scalar
 * name (a hand-built section's).
 */
function witTypeOf(
  value: RhoAbiValueType,
  collector: TypeCollector,
): string | undefined {
  switch (value.kind) {
    case "scalar":
      return value.name === undefined ? undefined : SCALAR_WIT[value.name];
    case "string":
      return "string";
    case "bytes":
    case "array-byte":
      return "list<u8>";
    case "array-i32":
      return "list<s32>";
    case "array-i64":
      return "list<s64>";
    case "array-f32":
      return "list<f32>";
    case "array-f64":
      return "list<f64>";
    case "array-bool":
      return "list<bool>";
    case "array-char":
      return "list<char>";
    case "array-string":
      return "list<string>";
    case "array-ref":
    case "set": {
      const elem = witTypeOf(value.elem, collector);
      return elem === undefined ? undefined : `list<${elem}>`;
    }
    case "map": {
      const key = witTypeOf(value.key, collector);
      const val = witTypeOf(value.value, collector);
      return key === undefined || val === undefined
        ? undefined
        : `list<tuple<${key}, ${val}>>`;
    }
    case "tuple": {
      const elems = value.elems.map((e) => witTypeOf(e.value, collector));
      if (elems.some((t) => t === undefined)) return undefined;
      return `tuple<${elems.join(", ")}>`;
    }
    case "option": {
      const inner = witTypeOf(value.inner, collector);
      return inner === undefined ? undefined : `option<${inner}>`;
    }
    case "result": {
      const ok =
        value.ok.kind === "scalar" && value.ok.name === UNIT
          ? "_"
          : witTypeOf(value.ok, collector);
      const err =
        value.err.kind === "scalar" && value.err.name === UNIT
          ? "_"
          : witTypeOf(value.err, collector);
      if (ok === undefined || err === undefined) return undefined;
      if (ok === "_" && err === "_") return "result";
      if (err === "_") return `result<${ok}>`;
      if (ok === "_") return `result<_, ${err}>`;
      return `result<${ok}, ${err}>`;
    }
    case "struct":
    case "enum":
      // A registered composite references its item; the caller guarantees
      // the walk below registered every composite before spelling runs.
      return collector.nameOfTag(value.tag);
    default:
      // `handle` (the class face's receiver), `fn` (a closure), `type-ref`
      // (a cycle): no WIT spelling — the caller refuses with the kind named.
      return undefined;
  }
}

/**
 * One composite shape's WIT item: the `record`/`variant`/`enum` definition
 * lines (already indented one level, inside the interface). `undefined`
 * when a member cannot spell — the caller refuses the export with the
 * member cause named.
 */
function witTypeLines(
  value: Extract<RhoAbiValueType, { kind: "struct" | "enum" }>,
  itemName: string,
  collector: TypeCollector,
): { lines?: string[]; memberFailure?: { path: string; kind: string } } {
  const lines: string[] = [];
  if (value.kind === "struct") {
    lines.push(`  record ${itemName} {`);
    const seen = new Map<string, string>();
    for (const field of value.fields) {
      const fieldName = toWitName(field.name);
      if (!isWitName(fieldName)) {
        return {
          memberFailure: {
            path: `${itemName}.${field.name}`,
            kind: "field name",
          },
        };
      }
      const clash = seen.get(fieldName);
      if (clash !== undefined) {
        return {
          memberFailure: {
            path: `${itemName}.${field.name} and ${clash}`,
            kind: "field names collide",
          },
        };
      }
      seen.set(fieldName, field.name);
      const type = witTypeOf(field.value, collector);
      if (type === undefined) {
        return {
          memberFailure: {
            path: `${itemName}.${field.name}`,
            kind: "field type",
          },
        };
      }
      lines.push(`    ${fieldName}: ${type},`);
    }
    lines.push(`  }`);
    return { lines };
  }
  // An enum shape: WIT `enum` when every variant is payload-less (the
  // C-family face), `variant` when any carries payload slots — one payload
  // spelling a bare type, several spelling their tuple (a WIT variant case
  // carries exactly one payload type).
  const allBare = value.variants.every((v) => v.payloads.length === 0);
  if (allBare) {
    lines.push(`  enum ${itemName} {`);
    const seen = new Map<string, string>();
    for (const variant of value.variants) {
      const caseName = toWitName(variant.name);
      if (!isWitName(caseName)) {
        return {
          memberFailure: {
            path: `${itemName}.${variant.name}`,
            kind: "variant name",
          },
        };
      }
      const clash = seen.get(caseName);
      if (clash !== undefined) {
        return {
          memberFailure: {
            path: `${itemName}.${variant.name} and ${clash}`,
            kind: "variant names collide",
          },
        };
      }
      seen.set(caseName, variant.name);
      lines.push(`    ${caseName},`);
    }
    lines.push(`  }`);
    return { lines };
  }
  lines.push(`  variant ${itemName} {`);
  const seen = new Map<string, string>();
  for (const variant of value.variants) {
    const caseName = toWitName(variant.name);
    if (!isWitName(caseName)) {
      return {
        memberFailure: {
          path: `${itemName}.${variant.name}`,
          kind: "variant name",
        },
      };
    }
    const clash = seen.get(caseName);
    if (clash !== undefined) {
      return {
        memberFailure: {
          path: `${itemName}.${variant.name} and ${clash}`,
          kind: "variant names collide",
        },
      };
    }
    seen.set(caseName, variant.name);
    const slots = variant.payloads.map((slot) =>
      witTypeOf(slot.value, collector),
    );
    if (slots.some((t) => t === undefined)) {
      return {
        memberFailure: {
          path: `${itemName}.${variant.name}`,
          kind: "variant payload",
        },
      };
    }
    // A WIT variant case carries exactly one payload type: one slot spells
    // the bare type, several spell their tuple.
    const payload =
      slots.length === 0
        ? ""
        : slots.length === 1
          ? `(${slots[0]})`
          : `(tuple<${slots.join(", ")}>)`;
    lines.push(`    ${caseName}${payload},`);
  }
  lines.push(`  }`);
  return { lines };
}

/**
 * Generate the WIT world for a compiled module, or `undefined` when the
 * module carries no `rho_abi` section (nothing to read the surface from).
 * The world file's text is a pure function of the module bytes and the
 * options — two reads of one module generate one text, and the byte law
 * holds (`rho build --component` twice writes the same file).
 */
export function generateWit(
  wasm: Uint8Array,
  opts: WitOptions,
): WitGeneration | undefined {
  const abi = readRhoAbi(wasm);
  if (abi === undefined) return undefined;

  const collector = new TypeCollector(opts.interfaceName);
  const omitted: { name: string; kind: string }[] = [];
  const functions: string[] = [];

  // The handle faces' type names (the section's `handles` rows): the section
  // spells a handle-marked struct's by-value shape while the core export
  // passes the live pointer (the class face's crossing), so a signature
  // reaching one refuses with the `handle` kind — the component face has no
  // resource spelling this item carries, and spelling the record would hand
  // a host the pointer rendered as its first field.
  const handleNames = new Set<string>(abi.handles.map((h) => h.typeName));

  // The dotted names are the class face's method rows (`Decoder.decode`) —
  // the handle surface's members, never the world's functions (the same
  // skip the declaration walk makes); rho identifiers cannot spell a dot,
  // so nothing else produces one. The `$` doors and the module's own
  // plumbing are the runtime's, not API.
  const isInternal = (name: string): boolean =>
    name.includes(".") ||
    name.startsWith("$") ||
    name === "memory" ||
    name === "__rho_live_objects" ||
    name === "__rho_trap_leaked" ||
    name === "rho_trap" ||
    name.startsWith("__rho_stats") ||
    name === "main" ||
    name === "_start" ||
    name === "rho_abi_alloc" ||
    name === "rho_abi_free" ||
    name === "rho_abi_alloc_obj" ||
    name === "rho_invoke" ||
    name === "rho_js_release" ||
    name === "rho_release" ||
    name === "rho_abi_table_new" ||
    name === "rho_abi_table_insert" ||
    name === "rho_optional" ||
    name === "rho_gc_collect" ||
    name === "rho_abi_reset" ||
    name.startsWith("cabi_");

  /**
   * The component face's core export name (`ns:pkg/iface#kebab@x.y.z`) is
   * the wasm spelling the wit-component toolchain binds; the API row behind
   * it is the same export. The strip after the `#` recovers the API name;
   * a plain export name passes through untouched. Undefined when the name
   * is not a component core spelling (rho identifiers cannot spell `#`, so
   * every plain name is unambiguous).
   */
  const componentApiName = (name: string): string | undefined => {
    const hash = name.indexOf("#");
    if (hash === -1) return undefined;
    const head = name.slice(0, hash);
    // The version rides the package id (`ns:pkg@1.0.0/iface`, the WIT
    // package-address law); an interface-scoped version is accepted too.
    if (!/^[a-z0-9-]+:[a-z0-9.-]+(@[0-9]+\.[0-9]+\.[0-9]+)?\/[a-z0-9-]+(@[0-9]+\.[0-9]+\.[0-9]+)?$/.test(head)) {
      return undefined;
    }
    return name.slice(hash + 1);
  };

  /**
   * Register one reached composite (recursively through its members),
   * answering true when every composite the value reaches registered
   * cleanly — anonymous kinds register nothing and answer their children's
   * verdict; a leaf answers true.
   */
  const collect = (value: RhoAbiValueType): boolean => {
    switch (value.kind) {
      case "struct":
      case "enum": {
        if (collector.nameOfTag(value.tag) !== undefined) return true;
        const name = collector.register(value.name, value.tag, (kind) =>
          omitted.push({ name: value.name, kind }),
        );
        if (name === undefined) return false;
        // The members' composites register FIRST (the walk runs before any
        // spelling, so a self-reference inside one interface is an ordinary
        // item reference; a rho type cycle is refused at the checker, and a
        // hand-built cyclic section marks its export uncallable upstream, so
        // a callable export never reaches this walk with one).
        let memberFailed = false;
        if (value.kind === "struct") {
          for (const field of value.fields) {
            if (!collect(field.value)) memberFailed = true;
          }
        } else {
          for (const variant of value.variants) {
            for (const slot of variant.payloads) {
              if (!collect(slot.value)) memberFailed = true;
            }
          }
        }
        if (memberFailed) {
          collector.unregister(value.tag, name);
          return false;
        }
        const built = witTypeLines(value, name, collector);
        if (built.memberFailure !== undefined || built.lines === undefined) {
          const failure = built.memberFailure ?? {
            path: value.name,
            kind: "type",
          };
          omitted.push({ name: failure.path, kind: failure.kind });
          collector.unregister(value.tag, name);
          return false;
        }
        collector.define(value.tag, built.lines);
        return true;
      }
      case "array-ref":
      case "set":
        return collect(value.elem);
      case "map":
        return collect(value.key) && collect(value.value);
      case "tuple":
        return value.elems.every((e) => collect(e.value));
      case "option":
        return collect(value.inner);
      case "result":
        return collect(value.ok) && collect(value.err);
      default:
        return true;
    }
  };

  /** The spelling of one signature side's shape, with its refusal kinds. */
  const spell = (value: RhoAbiValueType): string | undefined => {
    const kind = componentRefusal(value, handleNames);
    if (kind !== undefined) return undefined;
    if (!collect(value)) return undefined;
    return witTypeOf(value, collector);
  };

  // The `#[export]`-annotated types' own records first, in the section's
  // deterministic order: every exported type is a WIT item, named or not —
  // the handle faces excepted (a handle type is not a component-face type;
  // its record would spell the pointer face the refusal above keeps out).
  for (const type of abi.types) {
    if (type.kind === "struct" && handleNames.has(type.name)) continue;
    if (type.kind === "enum" && handleNames.has(type.name)) continue;
    if (type.kind === "struct" || type.kind === "enum") collect(type);
  }

  interface FnLine {
    name: string;
    lines: string[];
  }
  const fnLines: FnLine[] = [];

  for (const exp of abi.exports) {
    if (exp.kind !== "fn") continue;
    // The component face's protocol doors (`cabi_realloc`, the
    // `cabi_post_return_*` wire) skip before the unwrap: they are the
    // canonical ABI's own, never world functions. Every other name
    // unwraps to its API row (a component core spelling's `#kebab`) or
    // stays itself, and the internal filter runs on that row name.
    if (exp.name.startsWith("cabi_")) continue;
    // The command door's row is the world's wasi:cli/run export, not an api
    // function (the world spelling below carries it).
    if (exp.name.startsWith("wasi:cli/")) continue;
    const rowName = componentApiName(exp.name) ?? exp.name;
    if (isInternal(rowName)) continue;
    if (exp.uncallable !== undefined) {
      omitted.push({ name: rowName, kind: exp.uncallable });
      continue;
    }
    // The refusal kinds walk first (a handle or a closure omits with the
    // kind named), then the parameter spellings.
    const paramKinds = exp.params.map((p) => componentRefusal(p, handleNames));
    const resultKind =
      exp.result !== undefined ? componentRefusal(exp.result, handleNames) : undefined;
    const kind = paramKinds.find((k) => k !== undefined) ?? resultKind;
    if (kind !== undefined) {
      omitted.push({ name: rowName, kind });
      continue;
    }
    const fnName = toWitName(rowName);
    if (!isWitName(fnName)) {
      omitted.push({
        name: rowName,
        kind: fnName === "" ? "name cannot spell" : "name is a WIT keyword",
      });
      continue;
    }
    const paramTypes = exp.params.map((p) => spell(p));
    if (paramTypes.some((t) => t === undefined)) {
      // The spelling failure's cause is already in `omitted` (the collector
      // reported the member it could not spell); the export cannot cross.
      if (omitted.every((o) => o.name !== rowName))
        omitted.push({ name: rowName, kind: "type spelling" });
      continue;
    }
    const resultType = exp.result === undefined ? undefined : spell(exp.result);
    if (exp.result !== undefined && resultType === undefined) {
      if (omitted.every((o) => o.name !== rowName))
        omitted.push({ name: rowName, kind: "type spelling" });
      continue;
    }
    // The parameters' source names, kebab-named; the section's defaults
    // make a parameter optional — the WIT face spells `option`.
    const names = exp.params.map((p, i) => {
      const raw = exp.paramNames[i] ?? "";
      const kebab = raw === "" ? "" : toWitName(raw);
      return isWitName(kebab) ? kebab : `arg${i}`;
    });
    const defaults = exp.paramDefaults;
    const params = paramTypes.map((t, i) => {
      const type = defaults?.[i] !== undefined ? `option<${t}>` : t;
      return `${names[i]}: ${type}`;
    });
    const head = params.length > 0 ? `func(${params.join(", ")})` : "func()";
    const tail = resultType === undefined ? ";" : ` -> ${resultType};`;
    const docs = docLines(opts.docs, [rowName]);
    fnLines.push({
      name: fnName,
      lines: [...docBlock(docs, "  "), `  ${fnName}: ${head}${tail}`],
    });
    functions.push(fnName);
  }

  // The function-name namespace is shared with the types': a function and a
  // type landing on one spelling omits the LATER item (the first mention
  // keeps the name), deterministically by walk order.
  const fnTaken = new Set<string>();
  const keptFns: FnLine[] = [];
  for (const fn of fnLines) {
    if (collector.taken.has(fn.name) || fnTaken.has(fn.name)) {
      omitted.push({ name: fn.name, kind: "names collide" });
      continue;
    }
    fnTaken.add(fn.name);
    keptFns.push(fn);
  }

  // The world file: the package line, the interface with its types (in
  // first-mention order — the collector's registration order) and functions,
  // then the world exporting the interface.
  const out: string[] = [];
  out.push(`package ${opts.packageId};`);
  out.push("");
  out.push(`interface ${opts.interfaceName} {`);
  for (const type of collector.byTag.values()) {
    if (type.lines.length === 0) continue; // a registered-but-refused composite has no lines
    out.push("");
    out.push(
      ...docBlock(docLines(opts.docs, [type.declared, type.name]), "  "),
    );
    out.push(...type.lines);
  }
  for (const fn of keptFns) {
    out.push("");
    out.push(...fn.lines);
  }
  functions.length = 0;
  functions.push(...keptFns.map((fn) => fn.name));
  out.push(`}`);
  out.push("");
  // The command face: main's run door carries the wasi:cli address (the
  // injection names it for the wasmtime command runner) — the world exports
  // the foreign interface beside the api, and the foreign package's own
  // file rides the answer (the embed reads the directory layout's deps).
  const commandDoor = abi.exports.find(
    (exp) => componentApiName(exp.name) === "run" && exp.name.startsWith("wasi:cli/run"),
  );
  out.push(`world ${opts.worldName} {`);
  out.push(`  export ${opts.interfaceName};`);
  let depsText: string | undefined;
  if (commandDoor !== undefined) {
    out.push(`  export wasi:cli/run@0.2.6;`);
    depsText = [
      "package wasi:cli@0.2.6;",
      "",
      "interface run {",
      "  run: func() -> result;",
      "}",
      "",
    ].join("\n");
  }
  out.push(`}`);
  return { text: out.join("\n") + "\n", ...(depsText !== undefined ? { depsText } : {}), omitted, functions };
}
