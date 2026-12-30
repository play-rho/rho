// The `rho_abi` custom section's writer. The section is the module's
// self-description, read back by abi.ts's reader, the declaration generators and the
// glue.

import {
  ABI_RECORD,
  ABI_RECORD_MUST_UNDERSTAND,
  ABI_VALUE_KIND_CODES,
  RHO_ABI_MAJOR,
  RHO_ABI_MINOR,
  RhoAbiValueType,
  boundaryAbiValue,
} from "../../abi.js";
import { ByteWriter, ExportKind, SectionId } from "../encoder.js";
import { ParamDefault } from "../../types.js";
import { StructDef, EnumDef } from "../../types.js";
import { sha256BytesHex } from "../../sha256.js";
import { recordedWasmFeatures } from "../../features.js";
import { ALLOW_LEAKS_POLICY, buildTarget, buildTargetPolicyName, CANONICAL_FLAT_POLICY, COMPONENT_POLICY, DYNAMIC_POLICY, EXTERN_HANDLES_POLICY, FN_VALUES_POLICY, HANDLES_POLICY, OPTIONAL_EXTERNS_POLICY, OVERFLOW_TRAP_POLICY, recordedCapabilities } from "../../capabilities.js";
import { IrFunc } from "../../ir.js";
import { fnv1a64Hex, structuralSpelling } from "../../link.js";
import { boundaryRegionEmit } from "./state.js";
import type { EmitOptions } from "./options.js";

/**
 * One export's boundary signature, recorded in the `rho_abi` section. The
 * parameter names ride along (ABI v2): the rho source's identifiers for an
 * export, empty strings for the compiler's own plumbing entries — those are
 * never declared, so no name needs recovering.
 */
export type ExportSig = {
  params: RhoAbiValueType[];
  paramNames: string[];
  /** The trailing defaults (v4), parallel to `params`; rows undefined where required. */
  paramDefaults?: (ParamDefault | undefined)[];
  /**
   * True for a variadic export: the LAST parameter is the rest parameter the
   * call sites gather into (`rest: T...`). The wasm signature stays fixed —
   * the last row is the gathered `Array[T]` — and this mark is what makes
   * the generated declarations spell the JS rest parameter (`...rest: T[]`)
   * and the glue pack its rest arguments into that array. ABI v10 records
   * the variadic exports' names as the payload's last field.
   */
  variadicRest?: boolean;
  /**
   * The export's attached `///` doc run (the declaration's, one
   * `\n`-joined string; absent when it carries none). The section's docs
   * record keys it by the export's surface name — the generated `.d.ts`
   * renders it as JSDoc.
   */
  doc?: string;
  /** True for a `#[export(worker)]` export (the worker-exports record names it). */
  worker?: boolean;
  result?: RhoAbiValueType;
};

/** One wasm export entry: the name, the kind, the function/memory index, and the boundary signature the section records. */
export interface AbiExportEntry {
  name: string;
  kind: ExportKind;
  index: number;
  sig?: ExportSig;
}

/** Everything the section writer reads off the finished module. */
/**
 * The link plan (emit/linkplan.ts) the section writer spells into the link
 * and core records: a library build's `$name` doors keyed by signature
 * content hash, the per-function callee and segment lists the consumer's
 * link prunes from, and the rho.core registry names the core record
 * carries. Present only when the build is a library.
 */
export interface LinkPlan {
  /** The wasm function-index base the internal functions sit above (the import count). */
  importFuncCount: number;
  doors: { name: string; funcIndex: number; signatureHash: string }[];
  /** One row per internal function (the kept functions' body order maps onto the code section's). */
  funcs: { callees: number[]; segments: number[] }[];
  keptSegments: number[];
  coreRequires: string[];
}

interface AbiSectionInput {
  out: ByteWriter;
  /** The export entries, in the export section's order (plumbing entries included). */
  exports: AbiExportEntry[];
  /** The reachable externs, in declaration order (the import table). */
  keptExterns: IrFunc[];
  /**
   * The FIXED preview1 imports the emitter decided on its own (print's
   * `fd_write`, readLine's `fd_read`, a status main's `proc_exit`): their
   * seam tiers join the capability recording beside the declared externs',
   * so the section's capability list is the whole import section's tiers.
   * Empty for a module with none.
   */
  fixedWasiImports: { module: string; name: string }[];
  /** The kept functions: their `#[requires(...)]` contracts join the recorded feature set. */
  keptFuncs: IrFunc[];
  /** Whether the emitted code carries v128 (the `simd` tier's body-inferred mark). */
  usedV128: boolean;
  /** Whether the emitted code carries return_call (the `tail-call` tier's body-inferred mark). */
  usedTailCall: boolean;
  /** The exception-handling tier's per-byte mark (an unwind build). */
  usedEH: boolean;
  opts?: EmitOptions;
  /** The `#[export]`-annotated structs and enums, in the module's definition order. */
  exportedTypes: (StructDef | EnumDef)[];
  /**
   * The core version pair: the core layer's major.minor identity this
   * build's runtime carries (dynamiccore.ts's `coreVersionPair`). It rides
   * the 8-byte prologue's trailing u16s — the identity a host compares
   * before it parses anything.
   */
  coreVersion: { major: number; minor: number };
  /**
   * The panic-hook flag: true when the build's reachable code registered a
   * hook (`setPanicHook`) — the module's trap path fires the registered
   * closure with the record's contents before the `unreachable` ends the
   * call. The panicHook record is emitted ONLY for a true flag, so a
   * hook-less build's section is byte-identical to the shape without the
   * record (the byte-identity default); a 1.0 host skips the record whole
   * (the clear must-understand bit, the forward-compatibility law).
   */
  hookPath: boolean;
  /**
   * The link plan (a library build only): the doors, the pruning edges and
   * the core negotiation the link (9) and core (10) records spell. Absent
   * on every other build — a program module carries no link surface and
   * its section ends at the optional records.
   */
  link?: LinkPlan;
  /**
   * The exported async fns' Promise-face rows, in declaration order: the
   * JS-facing export name and the ordinal keying its
   * `rho_async_done$<ordinal>` import and its `rho_async_watch$<ordinal>`
   * plumbing export. The async-exports record (13) rides the rows —
   * written only when the list is non-empty, with a CLEAR must-understand
   * bit (the variadic record's forward-compatibility law: a reader that
   * does not know it skips by the record's own length), so a module that
   * exports no async fn is byte-identical to a build that knows none.
   */
  asyncExports?: { export: string; ordinal: number }[];
  /**
   * The async externs' resolve-ordinal rows, in declaration order: the
   * (module, field) pair and the ordinal keying the module's
   * `rho_async_resolve$<ordinal>` export. The async-imports record (14)
   * rides the rows — the async-exports record's forward-compatibility law
   * exactly: a clear must-understand bit, an empty list writes NO record.
   */
  asyncImports?: { module: string; name: string; ordinal: number }[];
}

/**
 * Whether any value in the list (or the optional result, or anything the
 * composites reach) carries the `dynamic` kind — the policy check the
 * capabilities record runs over the kept externs' boundary values.
 */
function signatureReachesKind(values: RhoAbiValueType[], result?: RhoAbiValueType): boolean {
  const reaches = (value: RhoAbiValueType): boolean => {
    switch (value.kind) {
      case "dynamic":
        return true;
      case "option":
        return reaches(value.inner);
      case "result":
        return reaches(value.ok) || reaches(value.err);
      case "array-ref":
        return reaches(value.elem);
      case "map":
        return reaches(value.key) || reaches(value.value);
      case "set":
        return reaches(value.elem);
      case "tuple":
        return value.elems.some((e) => reaches(e.value));
      case "struct":
        return value.fields.some((f) => reaches(f.value));
      case "enum":
        return value.variants.some((v) => v.payloads.some((p) => reaches(p.value)));
      default:
        return false;
    }
  };
  return values.some(reaches) || (result !== undefined && reaches(result));
}

/**
 * Write the `rho_abi` custom section — rho's own metadata block, the glue's
 * first read after instantiation: the 8-byte fixed prologue (no LEB —
 * `[u16 abiMajor][u16 abiMinor][u16 coreMajor][u16 coreMinor]`, so a host
 * that only wants the identity compares two u16s and parses nothing), then
 * the record grammar's length-prefixed records in the fixed order:
 * identity (compiler version string, the build id beside it — empty when
 * the build recorded none), the wasm feature set, the capability set, the
 * TYPE POOL (one node per monomorphization, keyed by the structural hash of
 * the node's canonical encoding; a by-value edge references only smaller
 * ids, so a cycle refuses in O(1)), the exported-type list (pool node ids),
 * and the export and import tables with their boundary signatures. Every
 * record carries the must-understand bit; every payload is consumed
 * exactly; the lengths are fixed-width, the payload-internal integers
 * canonical LEB — the byte identity law (spec/abi.md chapter 2).
 */
export function emitAbiSection(input: AbiSectionInput): void {
  const { out, exports, keptExterns, keptFuncs, usedV128, opts, exportedTypes, coreVersion, hookPath, fixedWasiImports } = input;
  const abiPayload = new ByteWriter();

  // The prologue: four fixed-width u16s, no LEB.
  abiPayload.u16(RHO_ABI_MAJOR).u16(RHO_ABI_MINOR).u16(coreVersion.major).u16(coreVersion.minor);

  // -- the type pool -------------------------------------------------------
  //
  // The classifier still refuses recursive shapes (a by-value cycle has no
  // section spelling), so every tree below is finite; the pool interns each
  // composite once (one node per monomorphization), children before
  // parents — post-order, so every by-value edge references a smaller id
  // and the reader's O(1) cycle law holds by construction. The node key is
  // the canonical encoding of the shape (its own fields with nested
  // composites spelled out recursively), never a compiler mangled name:
  // two builds that name the same struct produce the same key, and the
  // recorded hash is the structural identity the type registry (the link
  // record's rows, resolved at instantiation — spec/abi.md chapter 6)
  // matches on.

  interface PoolEntry {
    /** The canonical encoding the node dedups (and hashes) by. */
    canonical: string;
    /**
     * The node's STRUCTURAL encoding: the shape with every composite child
     * resolved whole and the module-local runtime tag EXCLUDED — the
     * encoding two separately compiled modules that name the same type
     * spell identically, and the registry key (the link record's row)
     * hashes.
     */
    structural: string;
    /** FNV-1a over the canonical encoding's UTF-8 bytes. */
    hash: bigint;
    /** The node's kind (the pool holds composite shapes only). */
    kind: "struct" | "enum" | "option" | "result";
    /** The node's runtime type tag (the module-local id the registry row carries). */
    tag: number;
    /** The node body: the kind's payload with edges as pool references. */
    body: ByteWriter;
  }
  const pool: PoolEntry[] = [];
  const poolByCanonical = new Map<string, number>();

  /** FNV-1a (64-bit) over a canonical encoding's UTF-8 bytes. */
  const structuralHash = (canonical: string): bigint => {
    let hash = 0xcbf29ce484222325n;
    for (const byte of new TextEncoder().encode(canonical)) {
      hash ^= BigInt(byte);
      hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
    }
    return hash;
  };

  /**
   * Intern one composite value: its descendants first (smaller ids), then
   * the node itself, deduped by canonical encoding. Returns the node id.
   */
  const internComposite = (value: Extract<RhoAbiValueType, { kind: "struct" | "enum" | "option" | "result" }>): number => {
    const body = new ByteWriter();
    let canonical: string;
    if (value.kind === "struct") {
      const fields = value.fields.map((f) => ({ name: f.name, offset: f.offset, edge: internEdge(f.value) }));
      body.name(value.name).u32(value.size).u32(value.tag).u32(fields.length);
      for (const field of fields) {
        body.name(field.name).u32(field.offset);
        writeEdge(body, field.edge);
      }
      canonical =
        `struct ${JSON.stringify(value.name)} ${value.size} ${value.tag} [` +
        fields.map((f) => `${JSON.stringify(f.name)}@${f.offset}=${f.edge}`).join(",") +
        "]";
    } else if (value.kind === "enum") {
      const variants = value.variants.map((v) => ({
        name: v.name,
        payloads: v.payloads.map((s) => ({ offset: s.offset, edge: internEdge(s.value) })),
      }));
      body.name(value.name).u32(value.size).u32(value.tag).u32(variants.length);
      for (const variant of variants) {
        body.name(variant.name).u32(variant.payloads.length);
        for (const payload of variant.payloads) {
          body.u32(payload.offset);
          writeEdge(body, payload.edge);
        }
      }
      canonical =
        `enum ${JSON.stringify(value.name)} ${value.size} ${value.tag} [` +
        variants
          .map((v) => `${JSON.stringify(v.name)}(${v.payloads.map((p) => `${p.offset}=${p.edge}`).join(",")})`)
          .join(",") +
        "]";
    } else if (value.kind === "option") {
      const inner = internEdge(value.inner);
      body.u32(value.size).u32(value.tag).u32(value.offset);
      writeEdge(body, inner);
      canonical = `option ${value.size} ${value.tag} ${value.offset}=${inner}`;
    } else {
      const ok = internEdge(value.ok);
      const err = internEdge(value.err);
      body.u32(value.size).u32(value.tag).u32(value.okOffset).u32(value.errOffset);
      writeEdge(body, ok);
      writeEdge(body, err);
      canonical = `result ${value.size} ${value.tag} ${value.okOffset} ${value.errOffset} ok=${ok} err=${err}`;
    }
    const existing = poolByCanonical.get(canonical);
    if (existing !== undefined) return existing;
    const id = pool.length;
    pool.push({
      canonical,
      structural: structuralSpelling(value),
      hash: structuralHash(canonical),
      kind: value.kind,
      tag: value.tag,
      body,
    });
    poolByCanonical.set(canonical, id);
    return id;
  };

  /**
   * One pool edge, interned: a leaf value rides inline (its own kind byte
   * plus payload), a composite value references its pool node through a
   * `type-ref` leaf, and the element-walking kinds (tuple, array-string,
   * array-ref, map, set) ride inline with their element edges interned
   * beside them — the wire's payload is self-delimiting, and no pool node is
   * minted for the anonymous or built-in shapes (a tuple never carries the
   * `#[export]` mark, and the collections are runtime families, so neither
   * ever joins the exported-type table or the registry). The structured
   * spelling carries what both the wire writer and the canonical text need.
   */
  // The namespaces the module's handle edges name: the rank table is the
  // sorted set (one entry per distinct namespace), written into each handle
  // edge so a host materializes the object's namespace word without a
  // second table.
  const handleNamespaces = new Set<string>();
  let nsRank: (ns: string) => number = () => 0;

  type EdgeSpelling =
    | { readonly t: "ref"; readonly id: number }
    | { readonly t: "scalar"; readonly name: string }
    | { readonly t: "extern-handle"; readonly size: number; readonly tag: number; readonly ns: string; readonly name: string }
    | { readonly t: "dynamic"; readonly tag: number; readonly ns: string }
    | { readonly t: "plain"; readonly kind: keyof typeof ABI_VALUE_KIND_CODES }
    | { readonly t: "packed"; readonly size: number }
    | {
        readonly t: "tuple";
        readonly name: string;
        readonly size: number;
        readonly tag: number;
        readonly elems: readonly { readonly offset: number; readonly edge: EdgeSpelling }[];
      }
    | { readonly t: "handle"; readonly id: number }
    | { readonly t: "single"; readonly kind: "array-ref" | "set"; readonly elem: EdgeSpelling }
    | { readonly t: "pair"; readonly key: EdgeSpelling; readonly value: EdgeSpelling }
    | {
        readonly t: "fn";
        readonly area: number;
        readonly slots: readonly { readonly offset: number; readonly edge: EdgeSpelling }[];
        readonly result?: EdgeSpelling;
        readonly resultOffset?: number;
      };

  const internEdge = (value: RhoAbiValueType): EdgeSpelling => {
    if (
      value.kind === "struct" || value.kind === "enum" || value.kind === "option" || value.kind === "result"
    ) {
      const id = internComposite(value);
      return { t: "ref", id };
    }
    if (value.kind === "scalar") return { t: "scalar", name: value.name ?? "" };
    if (value.kind === "tuple") {
      return {
        t: "tuple",
        name: value.name,
        size: value.size,
        tag: value.tag,
        elems: value.elems.map((e) => ({ offset: e.offset, edge: internEdge(e.value) })),
      };
    }
    if (value.kind === "extern-handle") {
      // The nsIndex is not known until every edge has interned (the rank is
      // the sorted namespace table's); writeEdge fills it.
      handleNamespaces.add(value.ns);
      return { t: "extern-handle", size: value.size, tag: value.tag, ns: value.ns, name: value.name };
    }
    if (value.kind === "dynamic") {
      // The builtin dynamic: the namespace joins the same rank
      // table (writeEdge fills it) — the object's +12 word and the edge's
      // rank byte read the table like an extern-handle's.
      handleNamespaces.add(value.ns);
      return { t: "dynamic", tag: value.tag, ns: value.ns };
    }
    if (value.kind === "array-string") return { t: "plain", kind: "array-string" };
    if (value.kind === "array-packed") return { t: "packed", size: value.size };
    if (value.kind === "array-ref") return { t: "single", kind: "array-ref", elem: internEdge(value.elem) };
    if (value.kind === "map") return { t: "pair", key: internEdge(value.key), value: internEdge(value.value) };
    if (value.kind === "set") return { t: "single", kind: "set", elem: internEdge(value.elem) };
    if (value.kind === "fn") {
      return {
        t: "fn",
        area: boundaryRegionEmit >= 0 ? boundaryRegionEmit : value.area,
        slots: value.slots.map((s) => ({ offset: s.offset, edge: internEdge(s.value) })),
        ...(value.result !== undefined
          ? { result: internEdge(value.result), resultOffset: value.resultOffset }
          : {}),
      };
    }
    if (value.kind === "handle") {
      // The handle edge's wire payload is the referenced node's id alone
      // (byte 21, then the u32 — the type-ref's payload spelling): the
      // inner value is always a composite whose node the pool carries.
      const inner = internEdge(value.type);
      if (inner.t !== "ref") {
        throw new Error(`internal: a handle edge's inner value interned as ${inner.t}, not a pool reference`);
      }
      return { t: "handle", id: inner.id };
    }
    return { t: "plain", kind: value.kind };
  };

  /** The canonical text one edge contributes to its node's encoding. */
  const edgeText = (spelling: EdgeSpelling): string => {
    switch (spelling.t) {
      case "ref":
        return `ref(${spelling.id})`;
      case "scalar":
        return `scalar:${spelling.name}`;
      case "extern-handle":
        return `extern-handle ${JSON.stringify(spelling.ns)}:${JSON.stringify(spelling.name)} @${spelling.tag}`;
      case "dynamic":
        return `dynamic ${JSON.stringify(spelling.ns)} @${spelling.tag}`;
      case "plain":
        return spelling.kind;
      case "packed":
        return `array-packed ${spelling.size}`;
      case "tuple":
        return (
          `tuple ${JSON.stringify(spelling.name)} ${spelling.size} ${spelling.tag} [` +
          spelling.elems.map((e) => `${e.offset}=${edgeText(e.edge)}`).join(",") +
          "]"
        );
      case "handle":
        return `handle(ref(${spelling.id}))`;
      case "single":
        return `${spelling.kind}(${edgeText(spelling.elem)})`;
      case "pair":
        return `map(${edgeText(spelling.key)}=${edgeText(spelling.value)})`;
      case "fn":
        return (
          `fn @${spelling.area} [` +
          spelling.slots.map((s) => `${s.offset}=${edgeText(s.edge)}`).join(",") +
          (spelling.result !== undefined ? ` r@${spelling.resultOffset}=${edgeText(spelling.result)}` : "") +
          "]"
        );
    }
  };

  /** Write one interned edge's wire bytes: the leaf, the type-ref, or the walking kind's payload. */
  const writeEdge = (out: ByteWriter, spelling: EdgeSpelling): void => {
    switch (spelling.t) {
      case "ref":
        out.byte(ABI_VALUE_KIND_CODES["type-ref"]).u32(spelling.id);
        return;
      case "scalar":
        out.byte(ABI_VALUE_KIND_CODES.scalar).name(spelling.name);
        return;
      case "plain":
        out.byte(ABI_VALUE_KIND_CODES[spelling.kind]);
        return;
      case "packed":
        out.byte(ABI_VALUE_KIND_CODES["array-packed"]).u32(spelling.size);
        return;
      case "tuple":
        out.byte(ABI_VALUE_KIND_CODES.tuple).name(spelling.name).u32(spelling.size).u32(spelling.tag).u32(spelling.elems.length);
        for (const e of spelling.elems) {
          out.u32(e.offset);
          writeEdge(out, e.edge);
        }
        return;
      case "handle":
        out.byte(ABI_VALUE_KIND_CODES.handle).u32(spelling.id);
        return;
      case "single":
        out.byte(ABI_VALUE_KIND_CODES[spelling.kind]);
        writeEdge(out, spelling.elem);
        return;
      case "pair":
        out.byte(ABI_VALUE_KIND_CODES.map);
        writeEdge(out, spelling.key);
        writeEdge(out, spelling.value);
        return;
      case "extern-handle":
        // The reader's order (self-delimiting): tag, namespace rank, then
        // the two length-prefixed names (namespace, declared name) — the
        // object size is the kind's own constant (20), never spelled.
        out.byte(ABI_VALUE_KIND_CODES["extern-handle"]).u32(spelling.tag).u32(nsRank(spelling.ns)).name(spelling.ns).name(spelling.name);
        return;
      case "dynamic":
        // The reader's order (self-delimiting): tag, namespace rank, then
        // the length-prefixed namespace — the declared name is the kind's
        // own constant (`dynamic`), the object size its own (20).
        out.byte(ABI_VALUE_KIND_CODES.dynamic).u32(spelling.tag).u32(nsRank(spelling.ns)).name(spelling.ns);
        return;
      case "fn":
        out.byte(ABI_VALUE_KIND_CODES.fn).u32(spelling.area).u32(spelling.slots.length);
        for (const s of spelling.slots) {
          out.u32(s.offset);
          writeEdge(out, s.edge);
        }
        if (spelling.result !== undefined) {
          out.byte(1);
          writeEdge(out, spelling.result);
          out.u32(spelling.resultOffset!);
        } else {
          out.byte(0);
        }
        return;
    }
  };

  // The `#[export]`-annotated types intern first, in the deterministic
  // definition order (structs, then enums) — the same order the exported
  // types have always been recorded in; a signature's composite that names
  // one of them then dedups onto the existing node.
  const exportedTypeValue = (t: StructDef | EnumDef): Extract<RhoAbiValueType, { kind: "struct" | "enum" }> => {
    const value = boundaryAbiValue(t.kind === "enum" ? { kind: "enum", def: t } : { kind: "struct", def: t });
    if (value === undefined || (value.kind !== "struct" && value.kind !== "enum")) {
      throw new Error(`internal: exported type '${t.name}' carries a member outside the boundary set`);
    }
    return value;
  };
  const exportedTypeIds = exportedTypes.map((t) => internComposite(exportedTypeValue(t)));
  // The export signatures' composites (the compiler's plumbing entries
  // carry none) and the import rows' composites intern before ANY record
  // byte is written — the pool record (the first to emit) must already
  // carry every node the tables reference.
  const exportEdges = exports.map((exp) => ({
    params: exp.sig?.params.map((p) => internEdge(p)) ?? [],
    result: exp.sig?.result !== undefined ? internEdge(exp.sig.result) : undefined,
  }));
  const importEdges = keptExterns.map((fn) => ({
    params: fn.params.map((p) => internEdge(boundaryAbiValue(p.type)!)),
    result: fn.wasmRet === "none" ? undefined : internEdge(boundaryAbiValue(fn.retType)!),
  }));
  // Every edge has interned: the namespace table is final, so the ranks bind.
  const nsList = [...handleNamespaces].sort();
  nsRank = (ns) => nsList.indexOf(ns);


  // -- the records ---------------------------------------------------------

  /** Emit one record: kind byte with the must-understand bit, fixed-width length, payload. */
  const emitRecord = (kind: number, payload: ByteWriter): void => {
    abiPayload.byte(kind | ABI_RECORD_MUST_UNDERSTAND).rawU32(payload.bytes.length).raw(payload.bytes);
  };

  // 1 identity: the compiler version string, the build id beside it. The
  // build id is a literal the host spelled, or the `module-hash` mode's
  // digest, computed HERE over every byte the module carries before this
  // section (the digest cannot describe the section that records it — no
  // self-describing fixed point — so it is defined as the hash of the
  // plain module's other sections, and two builds of the same inputs hash
  // the same bytes and record the same identity). The `content` mode
  // resolved earlier in the pipeline (compileChecked, where the source and
  // defines live). The empty string when the build names none — the
  // byte-identity default. A literal "module-hash" in the host's own
  // grammar names the mode; a build wanting that exact literal spells it
  // otherwise (the CLI's documented grammar reserves the word).
  const buildId = opts?.buildId === "module-hash" ? sha256BytesHex(out.bytes) : opts?.buildId ?? "";
  const identity = new ByteWriter();
  identity.name(opts?.compilerVersion ?? "");
  identity.name(buildId);
  emitRecord(ABI_RECORD.identity, identity);

  // 2 features: the wasm feature tiers the module NEEDS (features.ts's
  // canonical order; a baseline module records none). The kept EXTERNS'
  // stated `#[requires(...)]` contracts join the kept bodies': an extern is
  // an import entry, never in `keptFuncs`, so its declaration's contract
  // rides the signature and records through this walk — a host binding the
  // extern provides the tier exactly as it would for a body that emits the
  // bytes (a contracted extern whose every call died with the tree shaking
  // is not kept, and records nothing — the kept law the bodies ride).
  const stated = new Set<string>();
  for (const fn of keptFuncs) {
    for (const feature of fn.requires ?? []) stated.add(feature);
  }
  for (const fn of keptExterns) {
    for (const feature of fn.requires ?? []) stated.add(feature);
  }
  const recordedFeatures = recordedWasmFeatures(usedV128, input.usedTailCall, input.usedEH, opts?.features, [...stated]);
  const featuresRecord = new ByteWriter();
  featuresRecord.u32(recordedFeatures.length);
  for (const feature of recordedFeatures) featuresRecord.name(feature);
  emitRecord(ABI_RECORD.features, featuresRecord);

  // 3 capabilities: the feature list's tiers plus the built-in host groups
  // among the import table's namespaces, in canonical order, then the
  // build-policy names in the vocabulary's canonical order: `allow-leaks`
  // when the build opted out of the hosts' exit-time live-objects check
  // (EmitOptions.allowLeaks), the record a conforming host reads to skip
  // the check for this module; `overflow-trap` when the build turned the
  // release overflow checks on (EmitOptions.overflow === "trap"), the
  // record the capability page and the bench records read.
  const policies: string[] = [];
  if (opts?.allowLeaks === true) policies.push(ALLOW_LEAKS_POLICY);
  if (opts?.overflow === "trap") policies.push(OVERFLOW_TRAP_POLICY);
  // The canonical-flat build states its wire form: every composite crossing
  // rides the flat expansion of the shapes these export rows describe (see
  // CANONICAL_FLAT_POLICY). A reader without the name refuses the module —
  // calling the flat wire with the heap convention corrupts the crossing.
  if (opts?.canonical === "flat") policies.push(CANONICAL_FLAT_POLICY);
  // The component face states its own policy (EmitOptions.component): the
  // module's exports speak the canonical ABI — flattened parameters, one
  // flat word or an area pointer per result, the `cabi_realloc` export
  // beside the API, the `cabi_post_return_*` doors — and a host binds them
  // through the component model's own embed (see COMPONENT_POLICY).
  if (opts?.component === true) policies.push(COMPONENT_POLICY);
  // An `optional` extern in the kept set states the policy itself (the
  // source spelled it — no manifest knob): the module declares host
  // functions the loader MAY bind through the `rho_optional` table, and a
  // reduced host is a supported shape, not a load failure.
  if (keptExterns.some((fn) => fn.extern!.optional !== undefined)) policies.push(OPTIONAL_EXTERNS_POLICY);
  // The closures-out crossing states its own policy (the source spelled it
  // — no manifest knob): the boundary carries an `fn` value, so the module
  // carries the invoke door, the release door and the registration table
  // (see FN_VALUES_POLICY).
  if (keptExterns.some((fn) => fn.params.some((p) => p.type.kind === "fn"))) policies.push(FN_VALUES_POLICY);
  // The handle face states its own policy (the source spelled it — no
  // manifest knob): the boundary carries the handle kind, so the module
  // exports the `rho_release` door and the method table rides the
  // exported-type rows (see HANDLES_POLICY).
  if (exportedTypes.some((t) => t.kind === "struct" && t.exportHandle === true)) policies.push(HANDLES_POLICY);
  // The extern handles state their own policy (the source spelled it — no
  // manifest knob): the boundary carries the extern-handle kind — the
  // namespace table the edges filled covers the nested crossings too (a
  // struct field riding one) — so the module imports the `rho.js_release`
  // door its drop walk fires (see EXTERN_HANDLES_POLICY).
  if (handleNamespaces.size > 0) {
    policies.push(EXTERN_HANDLES_POLICY);
  }
  // The dynamic kind states its own policy (the source spelled the type —
  // no manifest knob): the boundary carries the dynamic kind,
  // so the module imports the `dynamic.*` bridge doors and fires the same
  // `rho.js_release` drop (see DYNAMIC_POLICY).
  if (
    keptExterns.some(
      (fn) =>
        fn.params.some((p) => {
          const value = boundaryAbiValue(p.type);
          return value !== undefined && signatureReachesKind([value]);
        }) ||
        (fn.wasmRet !== "none" &&
          (() => {
            const value = boundaryAbiValue(fn.retType);
            return value !== undefined && signatureReachesKind([], value);
          })()),
    )
  ) {
    policies.push(DYNAMIC_POLICY);
  }
  // The spelled target states its own policy: the target the cfg(target(…))
  // arms were selected against, read off the section (`target-browser`). The
  // default target records nothing — a build that names no [host].target
  // stays byte-identical to the pre-vocabulary shape.
  if (opts?.target !== undefined) {
    buildTarget({ target: opts.target }); // validates, naming the known set
    policies.push(buildTargetPolicyName(opts.target));
  }
  const capabilities = recordedCapabilities(
    recordedFeatures,
    [
      ...keptExterns.map((fn) => {
        const ext = fn.extern!;
        // The tier derives from the WASM field name — the name the import
        // section carries (preview1 binds by the plain declared name).
        return { module: ext.module, name: ext.wasmName ?? ext.name };
      }),
      // The fixed preview1 imports record their tiers too: print's
      // `fd_write` makes the module a streams-tier module to every host
      // reading the capability list, exactly as a declared extern would.
      ...fixedWasiImports,
    ],
    policies,
  );
  const capabilitiesRecord = new ByteWriter();
  capabilitiesRecord.u32(capabilities.length);
  for (const capability of capabilities) capabilitiesRecord.name(capability);
  emitRecord(ABI_RECORD.capabilities, capabilitiesRecord);

  // 4 types: the pool — one framed node per monomorphization.
  const typesRecord = new ByteWriter();
  typesRecord.u32(pool.length);
  for (const node of pool) {
    typesRecord.u64(node.hash).rawU32(node.body.bytes.length + 1).byte(
      node.kind === "struct"
        ? ABI_VALUE_KIND_CODES.struct
        : node.kind === "enum"
          ? ABI_VALUE_KIND_CODES.enum
          : node.kind === "option"
            ? ABI_VALUE_KIND_CODES.option
            : ABI_VALUE_KIND_CODES.result,
    ).raw(node.body.bytes);
  }
  emitRecord(ABI_RECORD.types, typesRecord);

  // 5 exported types: the `#[export]`-annotated types as pool node ids — a
  // host constructs an annotated type through `rho_abi_alloc_obj` even when
  // no export's signature mentions it. Each row carries its FACE byte and,
  // for the handle face, the method table: the `pub` inherent
  // methods the boundary exports, each naming the wasm export whose
  // signature row spells the method whole (`Decoder.decode`) — the class's
  // members, in declaration order.
  const handleMethodNames = (t: StructDef | EnumDef): string[] =>
    keptFuncs
      .filter((f) => f.handleSelf === true && f.exportName !== undefined && f.exportName.startsWith(`${t.name}.`))
      .map((f) => f.exportName!.slice(t.name.length + 1));
  const exportedTypesRecord = new ByteWriter();
  exportedTypesRecord.u32(exportedTypeIds.length);
  exportedTypes.forEach((t, i) => {
    exportedTypesRecord.u32(exportedTypeIds[i]!);
    if (t.kind === "struct" && t.exportHandle === true) {
      exportedTypesRecord.byte(1);
      const methods = handleMethodNames(t);
      exportedTypesRecord.u32(methods.length);
      for (const m of methods) exportedTypesRecord.name(m);
    } else {
      exportedTypesRecord.byte(0);
    }
  });
  emitRecord(ABI_RECORD.exportedTypes, exportedTypesRecord);

  // 6 exports: the export section's order, plumbing entries included. Each
  // parameter carries its source name (the rho identifier a declaration
  // generator spells, "" for the plumbing) and its trailing default (the
  // folded constant the glue fills an omitted JS argument with); a
  // composite value rides as a pool reference.
  const exportsRecord = new ByteWriter();
  exportsRecord.u32(exports.length);
  const abiDefaultValue = (out: ByteWriter, dflt: ParamDefault): void => {
    if (dflt.kind === "string") {
      out.byte(1).name(dflt.value);
      return;
    }
    out.byte(0).name(dflt.name);
    if (typeof dflt.value === "boolean") out.byte(dflt.value ? 1 : 0);
    else if (typeof dflt.value === "bigint") out.s64(dflt.value);
    else if (dflt.name === "f32") out.f32(dflt.value);
    else if (dflt.name === "f64") out.f64(dflt.value);
    else if (dflt.name === "u32") out.s32(Number(dflt.value) | 0); // the bit pattern; the reader reads it unsigned
    else out.s32(dflt.value);
  };
  exports.forEach((exp, k) => {
    exportsRecord.name(exp.name).byte(exp.kind);
    exportsRecord.u32(exp.sig?.params.length ?? 0);
    const names = exp.sig?.paramNames ?? [];
    const defaults = exp.sig?.paramDefaults;
    exp.sig?.params.forEach((_p, i) => {
      writeEdge(exportsRecord, exportEdges[k]!.params[i]!);
      exportsRecord.name(names[i] ?? "");
      const dflt = defaults?.[i];
      exportsRecord.byte(dflt !== undefined ? 1 : 0);
      if (dflt !== undefined) abiDefaultValue(exportsRecord, dflt);
    });
    exportsRecord.byte(exp.sig?.result !== undefined ? 1 : 0);
    if (exp.sig?.result !== undefined) writeEdge(exportsRecord, exportEdges[k]!.result!);
  });
  emitRecord(ABI_RECORD.exports, exportsRecord);

  // 7 imports: the reachable externs in declaration order — exactly the
  // entries the import section carries (the compiler's WASI/oom shims are
  // the runtime's plumbing, never recorded). Each parameter's source name
  // rides along; a rich value reads back by its kind, spelling the same
  // borrow/alloc contract the exports' rich rows do (wasm/abiwrappers.ts).
  // The row ends with the optional cells: a 0 byte for the ordinary
  // import, and — for an `optional` one — the 1 byte plus the slot's index
  // in the module's exported `rho_optional` table (the loader writes the
  // bound host functions there after instantiation; a slot the loader
  // leaves null traps the call with the kind-12 record). An optional
  // extern contributes no wasm import — this record is where a host still
  // sees its declaration. After the optional cells rides the throws cell:
  // a 0 byte for the default law (a host exception propagates out of the
  // export call uncaptured), a 1 for a `throws`-marked group (`extern "ns"
  // throws fn ...;`) — the boundary catches the host exception and answers
  // the row's own result composite, `Result[T, JsError]`, whose Err arm
  // carries the exception's constructor name and message text. A throws
  // row's result is always that composite (the checker wrapped the declared
  // return), so the cell and the result edge agree by construction.
  const importsRecord = new ByteWriter();
  importsRecord.u32(keptExterns.length);
  keptExterns.forEach((fn, k) => {
    const ext = fn.extern!;
    // The row's function name is the WASM field name (the name the import
    // section carries — preview1 binds by the plain declared name), which
    // an extern whose rho name differs spells through `wasmName`.
    importsRecord.name(ext.module).name(ext.wasmName ?? ext.name);
    importsRecord.u32(fn.params.length);
    fn.params.forEach((_p, i) => {
      writeEdge(importsRecord, importEdges[k]!.params[i]!);
      importsRecord.name(fn.params[i]!.name ?? "");
    });
    importsRecord.byte(importEdges[k]!.result !== undefined ? 1 : 0);
    if (importEdges[k]!.result !== undefined) writeEdge(importsRecord, importEdges[k]!.result!);
    const optional = ext.optional;
    if (optional !== undefined) {
      importsRecord.byte(1).u32(optional.slot);
    } else {
      importsRecord.byte(0);
    }
    importsRecord.byte(ext.throws === true ? 1 : 0);
  });
  emitRecord(ABI_RECORD.imports, importsRecord);

  // 9 link, and only on a library build: the cross-module surface — the
  // `$name` doors keyed by signature content hash, the per-function callee
  // and segment lists the consumer's link prunes from, the module-level
  // kept segments, and the type registry rows (every pool node's runtime
  // tag beside the tag-free structural hash of its shape). A program
  // module carries no link surface: without the record its section ends at
  // the optional records, byte-identical to the shape that never knew the
  // grammar.
  if (input.link !== undefined) {
    const linkPayload = new ByteWriter();
    linkPayload.u32(input.link.importFuncCount);
    linkPayload.u32(input.link.doors.length);
    for (const door of input.link.doors) {
      linkPayload.name(door.name).u32(door.funcIndex).u64(BigInt("0x" + door.signatureHash));
    }
    linkPayload.u32(input.link.funcs.length);
    for (const row of input.link.funcs) {
      linkPayload.u32(row.callees.length);
      for (const callee of row.callees) linkPayload.u32(callee);
      linkPayload.u32(row.segments.length);
      for (const seg of row.segments) linkPayload.u32(seg);
    }
    linkPayload.u32(input.link.keptSegments.length);
    for (const seg of input.link.keptSegments) linkPayload.u32(seg);
    linkPayload.u32(pool.length);
    for (const node of pool) {
      linkPayload.u32(node.tag).u64(BigInt("0x" + fnv1a64Hex(node.structural)));
    }
    emitRecord(ABI_RECORD.link, linkPayload);

    // 10 core: the rho.core registry names this dynamic module imports —
    // the negotiation list a host provisions a core instance against, the
    // same set the loader's field-set validation checks. Library builds
    // only, beside the link record.
    const corePayload = new ByteWriter();
    corePayload.u32(input.link.coreRequires.length);
    for (const name of input.link.coreRequires) corePayload.name(name);
    emitRecord(ABI_RECORD.core, corePayload);
  }

  // 11 panicHook, and only when the flag stands (a hook-less build records
  // nothing — the section ends at the imports record, byte-identical to the
  // shape without the hook): one byte, 1, with a CLEAR must-understand bit —
  // the annotation a 1.0 host skips whole and a 1.1 host reads to know the
  // module may run rho code inside its own trap path.
  if (hookPath) {
    const panicHookRecord = new ByteWriter();
    panicHookRecord.byte(1);
    abiPayload.byte(ABI_RECORD.panicHook).rawU32(panicHookRecord.bytes.length).raw(panicHookRecord.bytes);
  }

  // 12 variadic exports, optional: a u32 count, then that many export NAMES —
  // the exports whose last parameter is a variadic rest (`rest: T...`). The
  // wasm signature stays fixed (the last boundary row is the gathered
  // `Array[T]`); the mark is what makes the generated declarations spell the
  // JS rest parameter and the glue pack its rest arguments into one array.
  // The record carries a CLEAR must-understand bit — a reader that does not
  // know it skips the payload by the record's own length, the
  // forward-compatibility law the grammar's walk runs on — and an empty list
  // writes NO record at all: a module that exports no variadic function is
  // byte-identical to a build that knows none. Emitted inline, not through
  // emitRecord: that one sets the bit, and this record must not.
  const variadicExports = exports
    .filter((exp) => exp.sig?.variadicRest === true)
    .map((exp) => exp.name);
  if (variadicExports.length > 0) {
    const variadicRecord = new ByteWriter();
    variadicRecord.u32(variadicExports.length);
    for (const name of variadicExports) variadicRecord.name(name);
    abiPayload.byte(ABI_RECORD.variadicExports)
      .rawU32(variadicRecord.bytes.length)
      .raw(variadicRecord.bytes);
  }

  // 13 docs, optional: a u32 count, then that many (export name, doc run)
  // rows — the exports whose declarations carry an attached `///` run (the
  // doc-text convention), the run as one `\n`-joined string. The consumer's
  // declarations render it as JSDoc, so a documented export's `.d.ts`
  // carries the author's words, not just its signature. Like the variadic
  // record, this one carries a CLEAR must-understand bit (an annotation a
  // 1.0 host skips whole by the record's own length) and an empty list
  // writes NO record at all: a module with no documented export is
  // byte-identical to a build that knows none. Emitted inline, not through
  // emitRecord: that one sets the bit, and this record must not.
  // Written BEFORE the worker-exports record below: the reader's order law
  // is strictly increasing record kinds, and a documented worker export
  // (`/// doc` above `#[export(worker)]` — the corpus-real shape) carries
  // both records, so 13 must land before 14. (The declpol84 merge left the
  // two blocks crossed; every such module's section refused whole —
  // "record 13 appears out of the fixed order" — and `rho build --web`
  // silently wrote no glue at all.)
  const docRows = exports
    .filter((exp) => exp.sig?.doc !== undefined)
    .map((exp) => [exp.name, exp.sig!.doc!] as const);
  if (docRows.length > 0) {
    const docsRecord = new ByteWriter();
    docsRecord.u32(docRows.length);
    for (const [name, doc] of docRows) {
      docsRecord.name(name).name(doc);
    }
    abiPayload.byte(ABI_RECORD.docs)
      .rawU32(docsRecord.bytes.length)
      .raw(docsRecord.bytes);
  }

  // 14 worker-exports, optional: a u32 count, then that many export names —
  // the exports marked `#[export(worker)]` (the long-export law: the glue
  // answers the call with a Promise running on a worker instance). Clear
  // must-understand bit, written only when the list is non-empty, after the
  // docs record (the kinds must increase).
  const workerExports = exports
    .filter((exp) => exp.sig?.worker === true)
    .map((exp) => exp.name);
  if (workerExports.length > 0) {
    const workerRecord = new ByteWriter();
    workerRecord.u32(workerExports.length);
    for (const name of workerExports) workerRecord.name(name);
    abiPayload.byte(ABI_RECORD.workerExports)
      .rawU32(workerRecord.bytes.length)
      .raw(workerRecord.bytes);
  }

  // 15 async exports, optional: a u32 count, then per row the JS-facing
  // export name and the u32 ordinal — the ordinal keys the module's
  // `rho_async_done$<ordinal>` import (the done closure's completion
  // handoff) and its `rho_async_watch$<ordinal>` plumbing export (the
  // frame-and-ticket call that names the host's Promise). The answer's
  // boundary word is not recorded: the entry export's own boundary
  // signature spells the result type, and the done import's signature
  // follows it. Written with a CLEAR must-understand bit — a reader that
  // does not know it skips the payload by the record's own length, the
  // forward-compatibility law the grammar's walk runs on — and an empty
  // list writes NO record at all: a module that exports no async fn is
  // byte-identical to a build that knows none. Emitted inline, not through
  // emitRecord: that one sets the bit, and this record must not.
  const asyncExports = input.asyncExports ?? [];
  if (asyncExports.length > 0) {
    const asyncRecord = new ByteWriter();
    asyncRecord.u32(asyncExports.length);
    for (const row of asyncExports) asyncRecord.name(row.export).u32(row.ordinal);
    abiPayload.byte(ABI_RECORD.asyncExports)
      .rawU32(asyncRecord.bytes.length)
      .raw(asyncRecord.bytes);
  }

  // 16 async imports, optional: a u32 count, then per row the (module,
  // field) pair the import table spells and the u32 ordinal — the ordinal
  // names the module's `rho_async_resolve$<ordinal>` export, the resolve a
  // host driver calls to deliver the extern's Result on its own turn. The
  // same clear-bit law record 15 keeps.
  const asyncImports = input.asyncImports ?? [];
  if (asyncImports.length > 0) {
    const asyncImportRecord = new ByteWriter();
    asyncImportRecord.u32(asyncImports.length);
    for (const row of asyncImports) asyncImportRecord.name(row.module).name(row.name).u32(row.ordinal);
    abiPayload.byte(ABI_RECORD.asyncImports)
      .rawU32(asyncImportRecord.bytes.length)
      .raw(asyncImportRecord.bytes);
  }

  const abiSection = new ByteWriter();
  abiSection.name("rho_abi").raw(abiPayload.bytes);
  out.section(SectionId.Custom, abiSection.bytes);
}
