// The `rho_abi` custom section's writer — lifted from emitWasm (module.ts) so the
// emitter's assembly stays inside the split's ceiling: the section is the module's
// self-description, read back by abi.ts's reader, the declaration generators and the
// glue.

import { ABI_VALUE_KIND_CODES, RhoAbiValueType, boundaryAbiValue } from "../../abi.js";
import { ByteWriter, ExportKind, SectionId } from "../encoder.js";
import { ParamDefault } from "../../types.js";
import { StructDef, EnumDef } from "../../types.js";
import { RHO_ABI_VERSION } from "../../host.js";
import { sha256BytesHex } from "../../sha256.js";
import { recordedWasmFeatures } from "../../features.js";
import { ALLOW_LEAKS_POLICY, OVERFLOW_TRAP_POLICY, recordedCapabilities } from "../../capabilities.js";
import { IrFunc } from "../../ir.js";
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
export interface AbiSectionInput {
  out: ByteWriter;
  /** The export entries, in the export section's order (plumbing entries included). */
  exports: AbiExportEntry[];
  /** The reachable externs, in declaration order (the import table). */
  keptExterns: IrFunc[];
  /** The kept functions: their `#[requires(...)]` contracts join the recorded feature set. */
  keptFuncs: IrFunc[];
  /** Whether the emitted code carries v128 (the `simd` tier's body-inferred mark). */
  usedV128: boolean;
  /** Whether the emitted code carries return_call (the `tail-call` tier's body-inferred mark). */
  usedTailCall: boolean;
  opts?: EmitOptions;
  /** The `#[export]`-annotated structs and enums, in the module's definition order. */
  exportedTypes: (StructDef | EnumDef)[];
  /**
   * The core version pair (ABI v8): the toolchain major.minor identity this
   * build's runtime carries (dynamiccore.ts's `coreVersionPair`). Recorded
   * after the exported-type table — the payload's last field — so a v7
   * reader's trailing-bytes refusal fires exactly as its law states.
   */
  coreVersion: { major: number; minor: number };
}

/**
 * Write the `rho_abi` custom section — rho's own metadata block, the glue's first
 * read after instantiation: format version (RHO_ABI_VERSION), compiler
 * version, the module's wasm feature set (v5 — the tiers the code needs,
 * probed by every host before instantiating), then every export with its
 * boundary signature, then every
 * reachable `extern` declaration with its boundary signature keyed
 * by the (module, field) pair the import section carries — a binding
 * generator types the host functions from the module alone. A mismatched
 * glue and module fail loudly here instead of corrupting memory. ABI v2
 * spells each fn parameter's SOURCE NAME (a string right after its VALUE,
 * exports and imports alike — the rho identifiers a declaration generator
 * spells instead of a positional argN; the plumbing entries carry empty
 * strings); earlier versions grew the composite kinds, whose values carry
 * their own shape records
 * (fields/variants with absolute offsets, the object's size and runtime
 * type tag for `rho_abi_alloc_obj`) — recursive, so the writer caps the
 * depth as a self-check: a layout is finite by construction (fields embed
 * by value), and a deeper shape is an internal error, not silent garbage.
 */
export function emitAbiSection(input: AbiSectionInput): void {
  const { out, exports, keptExterns, keptFuncs, usedV128, usedTailCall, opts, exportedTypes, coreVersion } = input;
  const abiPayload = new ByteWriter();
  // v7's type table rows, written after the import table below: one shape
  // record per `#[export]`-annotated struct or enum — the same composite
  // payload a signature's value spells. The closure law refused every type
  // whose members do not cross, so the classifier cannot miss here.
  const exportedTypeValue = (t: StructDef | EnumDef): RhoAbiValueType => {
    const value = boundaryAbiValue(t.kind === "enum" ? { kind: "enum", def: t } : { kind: "struct", def: t });
    if (value === undefined || (value.kind !== "struct" && value.kind !== "enum")) {
      throw new Error(`internal: exported type '${t.name}' carries a member outside the boundary set`);
    }
    return value;
  };
  const abiValue = (value: RhoAbiValueType, depth = 0): void => {
    if (depth > 64) throw new Error("internal: boundary value shape nests past the section writer's depth cap");
    abiPayload.byte(ABI_VALUE_KIND_CODES[value.kind]);
    if (value.kind === "scalar") {
      abiPayload.name(value.name ?? "");
    } else if (value.kind === "struct") {
      abiPayload.name(value.name).u32(value.size).u32(value.tag).u32(value.fields.length);
      for (const field of value.fields) {
        abiPayload.name(field.name).u32(field.offset);
        abiValue(field.value, depth + 1);
      }
    } else if (value.kind === "enum") {
      abiPayload.name(value.name).u32(value.size).u32(value.tag).u32(value.variants.length);
      for (const variant of value.variants) {
        abiPayload.name(variant.name).u32(variant.payloads.length);
        for (const payload of variant.payloads) {
          abiPayload.u32(payload.offset);
          abiValue(payload.value, depth + 1);
        }
      }
    } else if (value.kind === "option") {
      abiPayload.u32(value.size).u32(value.tag).u32(value.offset);
      abiValue(value.inner, depth + 1);
    } else if (value.kind === "result") {
      abiPayload.u32(value.size).u32(value.tag).u32(value.okOffset).u32(value.errOffset);
      abiValue(value.ok, depth + 1);
      abiValue(value.err, depth + 1);
    }
  };
  abiPayload.u32(RHO_ABI_VERSION);
  abiPayload.name(opts?.compilerVersion ?? "");
  // ABI v5's feature set, before the export table: the wasm feature tiers
  // the module NEEDS — `simd` when the emitted code carries v128 (any
  // spelling of the build's surface gate: the declared-but-unused tier
  // records nothing), plus every reserved tier the build declared, plus
  // every tier the kept functions' `#[requires(...)]` contracts state (a
  // stated requirement must hold at instantiate even when the body's own
  // bytes stay baseline). A baseline module records none, and every host
  // probes the recorded names (tiny per-feature modules under
  // WebAssembly.validate) before instantiating, refusing by name.
  const stated = new Set<string>();
  for (const fn of keptFuncs) {
    for (const feature of fn.requires ?? []) stated.add(feature);
  }
  const recordedFeatures = recordedWasmFeatures(usedV128, input.usedTailCall, opts?.features, [...stated]);
  abiPayload.u32(recordedFeatures.length);
  for (const feature of recordedFeatures) {
    abiPayload.name(feature);
  }
  // ABI v6's capability set: the feature list's tiers plus the built-in
  // host groups among the import table's namespaces, in canonical order —
  // the self-describing "what does this module need" list the capability
  // page and `rho doc --capabilities` read (capabilities.ts) — then the
  // build-policy names, in the vocabulary's canonical order:
  // `allow-leaks` when the build opted out of the hosts' exit-time
  // live-objects check (EmitOptions.allowLeaks), the record a conforming
  // host reads to skip the check for this module; `overflow-trap` when the
  // build turned the release overflow checks on (EmitOptions.overflow ===
  // "trap"), the record the capability page and the bench records read.
  const policies: string[] = [];
  if (opts?.allowLeaks === true) policies.push(ALLOW_LEAKS_POLICY);
  if (opts?.overflow === "trap") policies.push(OVERFLOW_TRAP_POLICY);
  const capabilities = recordedCapabilities(
    recordedFeatures,
    keptExterns.map((fn) => fn.extern!.module),
    policies,
  );
  abiPayload.u32(capabilities.length);
  for (const capability of capabilities) {
    abiPayload.name(capability);
  }
  abiPayload.u32(exports.length);
  const abiDefaultValue = (dflt: ParamDefault): void => {
    if (dflt.kind === "string") {
      abiPayload.byte(1).name(dflt.value);
      return;
    }
    abiPayload.byte(0).name(dflt.name);
    if (typeof dflt.value === "boolean") abiPayload.byte(dflt.value ? 1 : 0);
    else if (typeof dflt.value === "bigint") abiPayload.s64(dflt.value);
    else if (dflt.name === "f32") abiPayload.f32(dflt.value);
    else if (dflt.name === "f64") abiPayload.f64(dflt.value);
    else if (dflt.name === "u32") abiPayload.s32(Number(dflt.value) | 0); // the bit pattern; the reader reads it unsigned
    else abiPayload.s32(dflt.value);
  };
  for (const exp of exports) {
    abiPayload.name(exp.name).byte(exp.kind);
    abiPayload.u32(exp.sig?.params.length ?? 0);
    const names = exp.sig?.paramNames ?? [];
    const defaults = exp.sig?.paramDefaults;
    exp.sig?.params.forEach((p, i) => {
      abiValue(p);
      // ABI v2's per-parameter source name: "" where the producer has none
      // (the plumbing entries), the rho identifier for a pub fn export.
      abiPayload.name(names[i] ?? "");
      // ABI v4's trailing default: a has-default byte, then the folded
      // constant value when set — what the generated glue fills an omitted
      // JS argument with.
      const dflt = defaults?.[i];
      abiPayload.byte(dflt !== undefined ? 1 : 0);
      if (dflt !== undefined) abiDefaultValue(dflt);
    });
    abiPayload.byte(exp.sig?.result !== undefined ? 1 : 0);
    if (exp.sig?.result !== undefined) abiValue(exp.sig.result);
  }
  // The import table: the reachable externs in declaration order — exactly
  // the entries the import section carries (the compiler's WASI/oom shims
  // are the runtime's plumbing, never recorded). Every extern passed the
  // checker's boundary set, so the classifier never misses here; a rich
  // value reads back by its kind, spelling the same borrow/alloc contract
  // the exports' rich rows do (wasm/abiwrappers.ts). Each parameter's
  // source name rides along (ABI v2), the `extern` declaration's own
  // identifier.
  abiPayload.u32(keptExterns.length);
  for (const fn of keptExterns) {
    const ext = fn.extern!;
    abiPayload.name(ext.module).name(ext.name);
    abiPayload.u32(fn.params.length);
    for (const p of fn.params) {
      abiValue(boundaryAbiValue(p.type)!);
      abiPayload.name(p.name ?? "");
    }
    const result = fn.wasmRet === "none" ? undefined : boundaryAbiValue(fn.retType)!;
    abiPayload.byte(result !== undefined ? 1 : 0);
    if (result !== undefined) abiValue(result);
  }
  // The type table (v7): the `#[export]`-annotated types' shape records, in
  // the module's deterministic definition order (structs, then enums). A
  // host reads them to construct an annotated type through
  // `rho_abi_alloc_obj` even when no export's signature mentions it.
  abiPayload.u32(exportedTypes.length);
  for (const t of exportedTypes) {
    abiValue(exportedTypeValue(t));
  }
  // The core version pair (v8), the payload's last field: the toolchain
  // major.minor identity this build's runtime carries — a dynamic module's
  // loader refuses a core instance whose major differs or whose minor does
  // not meet the module's, naming both sides (spec/abi.md chapter 1).
  // Appended as two u32s, so every earlier field kept its place; the bump
  // (not an in-place steal) is the section's own law — an old reader refuses
  // trailing bytes instead of stepping over them.
  abiPayload.u32(coreVersion.major);
  abiPayload.u32(coreVersion.minor);
  // The build identity (v9), the payload's last field: the build's
  // `EmitOptions.buildId` — a literal the host spelled, or the `module-hash`
  // mode's digest, computed HERE over every byte the module carries before
  // this section (the digest cannot describe the section that records it —
  // no self-describing fixed point — so it is defined as the hash of the
  // plain module's other sections, and two builds of the same inputs hash
  // the same bytes and record the same identity). The `content` mode
  // resolved earlier in the pipeline (compileChecked, where the source and
  // defines live). The empty string when the build names none — the
  // byte-identity default. A literal "module-hash" in the host's own grammar
  // names the mode; a build wanting that exact literal spells it otherwise
  // (the CLI's documented grammar reserves the word).
  const buildId =
    opts?.buildId === "module-hash" ? sha256BytesHex(out.bytes) : opts?.buildId ?? "";
  abiPayload.name(buildId);
  // The variadic exports (v10), the payload's last field: a u32 count, then
  // that many export NAMES — the exports whose last parameter is a variadic
  // rest (`rest: T...`). The wasm signature stays fixed (the last boundary
  // row is the gathered `Array[T]`); the mark is what makes the generated
  // declarations spell the JS rest parameter and the glue pack its rest
  // arguments into one array. Appended after every earlier field, so a v9
  // reader's trailing-bytes refusal fires exactly as its law states.
  const variadicExports = exports
    .filter((exp) => exp.sig?.variadicRest === true)
    .map((exp) => exp.name);
  abiPayload.u32(variadicExports.length);
  for (const name of variadicExports) {
    abiPayload.name(name);
  }
  const abiSection = new ByteWriter();
  abiSection.name("rho_abi").raw(abiPayload.bytes);
  out.section(SectionId.Custom, abiSection.bytes);
}
