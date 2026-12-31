/**
 * The capability vocabulary: what a module needs, stated and inferred, and
 * the selection law the build's feature set applies to the conditional-
 * compilation attributes.
 *
 * Three word-groups, one flat name space:
 *
 * - *The wasm feature tiers* (`features.ts`'s `WASM_FEATURES`): `simd`, the
 *   opt-in `threads` and `tail-call` tiers, and the reserved tiers
 *   (`relaxed-simd`, `memory64`, `js-promise-integration`). These are the
 *   names the manifest's `[build].features` list spells, the names
 *   `#[cfg(...)]` and `#[requires(...)]` carry, and the names the
 *   `rho_abi` section records. The body-inferred members are `simd`
 *   (the emitted v128 bytes say so) and `tail-call` (an emitted
 *   return_call says so); `threads` records when the build declares it
 *   (the shared memory is module-wide) or a `requires` contract states it;
 *   `memory64` is inferred only when its codegen lands or a contract
 *   states it — the reserved-tier declare+probe law.
 * - *The host groups*: the built-in `rho_*` import namespaces a host binds —
 *   `rho_clock` (clock), `rho_canvas` (canvas), `rho_webaudio` (audio),
 *   `rho_serial` (serial ports), `rho_webcodecs` (video frames and
 *   encoders), `rho_webgl` (WebGL contexts), `rho_webgpu` (WebGPU devices
 *   over the recorded replay engine), `rho_midi` (MIDI devices over the
 *   recorded replay engine), `rho_securerandom` (crypto),
 *   `rho_log` (console), `rho_stream` (stream input), `rho_env` (the
 *   program's arguments and environment), `rho_process` (the process
 *   surface — the cancellation poll and the interrupt registration),
 *   `rho_debug` (the instrumented build's step hook) and `rho_net`
 *   (sockets — the group std/net wraps; a host binds it or refuses the
 *   module by name, there is no default binding, a socket is a live
 *   connection no host can invent). A module
 *   never states one (the attribute grammar names wasm tiers only); the
 *   compiler infers the group from the module's reachable `extern`
 *   declarations — a module whose kept externs name `rho_clock` needs the
 *   clock group at instantiate, exactly as the import section already says.
 *   A user-chosen extern namespace (`extern "env" fn ...`) is a raw import
 *   the import table carries; it joins neither list.
 * - *Pure*: the empty set. A module with no recorded capability instantiates
 *   from the empty import object on any baseline engine.
 *
 * A fourth group rides the same recorded list: the
 * *build-policy names* a module states about ITSELF (not needs — decisions
 * the build made), appended after the host groups. `allow-leaks` says the
 * build opted out of the hosts' exit-time live-objects check (the manifest's
 * `[build] allow-leaks = true`); a conforming host reads the record and
 * skips the check. `overflow-trap` says the build turned the i32/i64
 * `+`/`-`/`*` overflow checks on in a release build (the manifest's
 * `[build] overflow = "trap"`); the record is what the capability page and
 * the bench records read. Neither name is stateable in source (no `cfg` or
 * `requires` spelling) — they are the manifest's decisions, and the section
 * records them so every host that runs the module sees them.
 *
 * The consumers: the project driver applies `attributeSelects` to drop the
 * `#[cfg]` variants a build does not select before anything type-checks; the
 * checker refuses a use whose stated `#[requires]` the build does not meet
 * (E0318); the emitter records the union (used or declared or stated wasm
 * tiers, inferred host groups) into the `rho_abi` section; `rho doc
 * --capabilities` and the capability page read the same vocabulary over the
 * std sources.
 *
 * The WASI seam rides the same law from the manifest side: the `[host]
 * wasi` setting (`none | streams | fs | full` — see `WASI_SETTINGS` below)
 * names the tiers the build's host surface offers, and the checker refuses
 * every need that outruns it (E0320): a `print` under `none`, an fs-tier
 * declaration under `streams`.
 *
 * Zero imports of the checker (the driver imports this, not the reverse) and
 * zero Node-only dependencies for browser compatibility.
 */

import { WASM_FEATURES, isWasmFeatureName } from "./features.js";
import type { Attribute } from "./ast.js";

/**
 * The built-in host import namespaces, in the order the `rho_abi` section's
 * capability list and the capability page's columns record them.
 */
export const HOST_GROUP_NAMES = [
  "rho_clock",
  "rho_canvas",
  "rho_webaudio",
  "rho_serial",
  "rho_webcodecs",
  "rho_webgl",
  "rho_webgpu",
  "rho_midi",
  "rho_securerandom",
  "rho_log",
  "rho_stream",
  "rho_env",
  "rho_process",
  "rho_debug",
  "rho_net",
] as const;

/** One built-in host import namespace. */
export type HostGroupName = (typeof HOST_GROUP_NAMES)[number];

/** True for a namespace the vocabulary names as a host group. */
export function isHostGroupName(name: string): name is HostGroupName {
  return (HOST_GROUP_NAMES as readonly string[]).includes(name);
}

/**
 * The WASI seam tiers (the host surface): the capability names a
 * module's `wasi_snapshot_preview1` externs declare, by preview1's own
 * function names — `fd_read`/`fd_write` (fd 0/1/2, what print and
 * readLine need) are the streams tier, every other preview1 function the
 * seam units declare (the `path_*` set and the remaining `fd_*` file
 * functions) is the fs tier, and the blocking wait `poll_oneoff`
 * (std/clock's `sleep`) is the poll tier — the tier a host that cannot
 * block its thread (a browser page) never serves, the door the language's
 * `await` seam fits. They ride the capability page and the
 * playground's unit index beside the host groups; the `rho_abi` section's
 * capability list records the subset the module's import section carries —
 * the declared externs and the fixed imports alike (print's `fd_write`,
 * a status main's `proc_exit`).
 */
export const WASI_TIERS = ["wasi-streams", "wasi-fs", "wasi-poll"] as const;

/** One WASI seam tier name. */
export type WasiTierName = (typeof WASI_TIERS)[number];

/** True for a name in the WASI seam tier vocabulary. */
export function isWasiTierName(name: string): name is WasiTierName {
  return (WASI_TIERS as readonly string[]).includes(name);
}

/**
 * The `[host] wasi` manifest setting's spellings, in the order the
 * documentation lists them: `none` (the build's host surface offers no
 * WASI at all — a module built under it instantiates from the empty import
 * object, and `print` refuses at its call site naming the setting),
 * `streams` (the fd 0/1/2 tier: print, readLine, std/stream), `fs` (the
 * streams tier plus the file functions: std/fs), and `full` (everything
 * preview1's seam declares — the fs set and the blocking wait; the
 * spelling names the whole surface, so a future tier lands without a new
 * word). Absent (the
 * manifest and the compiler options alike): `full`, byte-identical to the
 * shape before the setting existed.
 */
export const WASI_SETTINGS = ["none", "streams", "fs", "full"] as const;

/** One `[host] wasi` setting spelling. */
export type WasiSetting = (typeof WASI_SETTINGS)[number];

/** True for a spelling the `[host] wasi` key accepts. */
export function isWasiSettingName(name: string): name is WasiSetting {
  return (WASI_SETTINGS as readonly string[]).includes(name);
}

/**
 * The setting's default: `full` — the surface every build offered before
 * the key existed, so an absent key changes no bytes anywhere.
 */
export const DEFAULT_WASI_SETTING: WasiSetting = "full";

/**
 * Whether `setting`'s host surface offers `tier`: `none` offers no tier,
 * `streams` only the streams tier, `fs` the streams and fs tiers (the fs
 * spelling carries the streams tier with it — the file functions compose
 * over fd 0/1/2's raw seam, std/fs calls std/stream's wrappers), and
 * `full` everything — the poll tier (the blocking wait) rides `full`
 * alone, the setting whose surface names the whole of preview1's seam; a
 * build under a lower setting refuses the wait's declaration, the way it
 * refuses any tier it does not offer.
 */
export function wasiSettingAllows(setting: WasiSetting, tier: WasiTierName): boolean {
  switch (setting) {
    case "none":
      return false;
    case "streams":
      return tier === "wasi-streams";
    case "fs":
      return tier === "wasi-streams" || tier === "wasi-fs";
    case "full":
      return true;
  }
}

/** The preview1 functions the streams tier covers. */
const WASI_STREAMS_FUNCTIONS: ReadonlySet<string> = new Set(["fd_read", "fd_write", "proc_exit"]);

/** The preview1 functions the poll tier covers: the blocking wait. */
const WASI_POLL_FUNCTIONS: ReadonlySet<string> = new Set(["poll_oneoff"]);

/** The WASI seam tier one preview1 function name rides in. */
export function wasiTierForFunction(name: string): WasiTierName | undefined {
  if (!isWasiExternName(name)) return undefined;
  if (WASI_STREAMS_FUNCTIONS.has(name)) return "wasi-streams";
  if (WASI_POLL_FUNCTIONS.has(name)) return "wasi-poll";
  return "wasi-fs";
}

/** Whether a name is one of preview1's functions the seam units declare. */
export function isWasiExternName(name: string): boolean {
  return (
    name === "fd_read" ||
    name === "fd_write" ||
    name === "proc_exit" ||
    name === "fd_close" ||
    name === "fd_seek" ||
    name === "fd_filestat_get" ||
    name === "fd_prestat_get" ||
    name === "fd_prestat_dir_name" ||
    name === "fd_readdir" ||
    name === "path_open" ||
    name === "path_filestat_get" ||
    name === "path_create_directory" ||
    name === "path_remove_directory" ||
    name === "path_unlink_file" ||
    name === "path_rename" ||
    name === "poll_oneoff"
  );
}

/**
 * The build-policy names the `rho_abi` section records after the host
 * groups, with the build state each one carries. `allow-leaks`: the build
 * opted out of the hosts' exit-time live-objects check (`[build]
 * allow-leaks = true` — a daemon that never drops, a fixture that leaks on
 * purpose); a conforming host reads the record and skips the check.
 * `overflow-trap`: the build turned the i32/i64 `+`/`-`/`*` overflow checks
 * on in a release build (`[build] overflow = "trap"` — the protocol and
 * money code that wants the trap in production); the record is what the
 * capability page and the bench records read, a runtime behavior of the
 * module's own code (no host support involved).
 */
export const BUILD_POLICY_NAMES = [
  "allow-leaks",
  "overflow-trap",
  "optional-externs",
  "canonical-flat",
  "fn-values",
  "handles",
  "component",
  "extern-handles",
  "dynamic",
  "target-wasm",
  "target-browser",
  "target-node",
] as const;

/** One build-policy name. */
export type BuildPolicyName = (typeof BUILD_POLICY_NAMES)[number];

/** The one build-policy name a manifest's opt-out records. */
export const ALLOW_LEAKS_POLICY: BuildPolicyName = "allow-leaks";

/** The one build-policy name the release overflow opt-in records. */
export const OVERFLOW_TRAP_POLICY: BuildPolicyName = "overflow-trap";

/**
 * The one build-policy name an `optional` extern records: the source spelled
 * `extern "ns" optional fn …;`, so the module declares host functions the
 * loader MAY bind (through the exported `rho_optional` table) and a host
 * that binds none is a supported shape — the module instantiates and its
 * unbound calls trap with the named record while `externBound` answers the
 * fallback. Stated by the source, never a manifest knob.
 */
export const OPTIONAL_EXTERNS_POLICY: BuildPolicyName = "optional-externs";

/**
 * The one build-policy name a canonical-flat build records: the manifest
 * spelled `[abi] canonical = "flat"`, so every root-module export's
 * composite crossing rides the FLAT wire form — a flat scalar struct and a
 * boxed enum's scalar slots as multi-value wasm (at most 16 slots; beyond,
 * the pointer form), the thunk door validating tags, ranges and rich
 * parameters' spans in wasm (the kind-13 record) before the body runs. The
 * export rows still describe the SHAPES (the same heap-form records the
 * host constructs from); this policy is what says the WIRE is the flat
 * expansion of those shapes. A reader that does not know the name refuses
 * the module naming it — the correct loud answer, since calling the flat
 * wire with the heap convention corrupts the crossing.
 */
export const CANONICAL_FLAT_POLICY: BuildPolicyName = "canonical-flat";

/**
 * The build-policy name a build whose boundary carries an `fn` value
 * records: a signature hands the host a callable — the module carries the
 * `rho_invoke` / `rho_js_release` specification exports, the boundary
 * region (the invoke area, the entry-context save stack, the registration
 * table) and the registration law (spec/abi.md chapter 5's fn kind). A
 * host reading the list knows the module expects its fn-kind import rows
 * to be answered with retained callables and released through
 * `rho_js_release` — the count `rho_js_release` answers is the table's
 * live entries.
 */
export const FN_VALUES_POLICY: BuildPolicyName = "fn-values";

/**
 * The build-policy name a build whose boundary carries a HANDLE records
 * (the handle face): an exported struct's handle face is present —
 * the type's instances cross as live pointers the host class holds across
 * calls, the type's `pub` inherent methods are the boundary's method
 * exports (`Type.method`, the section's method table beside the
 * exported-type rows), and the module carries the `rho_release(ptr)`
 * specification export, the one-release door the class's `dispose()` /
 * `[Symbol.dispose]()` / finalizer calls (the same drop `rho_abi_free`
 * serves the value face, under the handle surface's name). A host reading
 * the list knows the module expects its handle-kind parameters answered
 * with the class's own live instances and its results wrapped, never
 * copied.
 */
export const HANDLES_POLICY: BuildPolicyName = "handles";

/** The component face: the canonical wire speaks the component model. */
export const COMPONENT_POLICY: BuildPolicyName = "component";

/**
 * The build-policy name a build whose boundary carries an EXTERN HANDLE
 * records (the opaque-handle law): an `extern "ns" type/class`
 * declaration's value crosses a signature — the module holds the host's
 * object as a `[RC header][namespace][id]` record, its member calls go
 * through the `rho_extern_<ns>` doors the host binding implements, and the
 * record's last drop fires the `rho.js_release(id)` import — the one
 * release per object death that keeps the host's table bounded (the count
 * `rho.js_release` answers is the table's live entries). A host reading
 * the list knows the module expects its extern-handle parameters answered
 * with its own objects and binds the release door.
 */
export const EXTERN_HANDLES_POLICY: BuildPolicyName = "extern-handles";

/**
 * The build-policy name a build whose boundary carries a DYNAMIC records
 * — the builtin `dynamic` type crosses a signature — a
 * JavaScript value held opaque, the module holding it as the
 * `[RC header][namespace][id]` record (the same wire the extern handles
 * ride), its doors the synthesized `dynamic.get/set/call/index/as/has`
 * imports the host's dynamic bridge implements, and the record's last
 * drop firing the same `rho.js_release(id)` import. A host reading the
 * list knows the module expects its dynamic-kind edges answered with
 * wrapped values and its doors served.
 */
export const DYNAMIC_POLICY: BuildPolicyName = "dynamic";

/**
 * The build-policy name a build whose manifest names a target records (`[host]
 * target = "browser"` records `target-browser`): the target the `cfg(target(…))`
 * arms were selected against, the decision the build made — which arm of every
 * target group compiled — read straight off the section. The default target
 * (`wasm`) records nothing: a section without a `target-` name was built for
 * the plain engine target, so a build that spells no `[host].target` stays
 * byte-identical to the shape before the vocabulary existed. A host reading
 * the list sees which arm built; the capability page's policy section
 * documents the three names.
 */
export const BUILD_TARGET_POLICY_PREFIX = "target-";

/**
 * The host group's short column label on the capability page and in
 * `rho doc --capabilities` output (`rho_clock` reads "clock"). The namespace
 * itself for a name the table does not know — never reached for the
 * canonical vocabulary, kept total for generated tables.
 */
export function hostGroupLabel(name: string): string {
  switch (name) {
    case "rho_clock":
      return "clock";
    case "rho_canvas":
      return "canvas";
    case "rho_webaudio":
      return "audio";
    case "rho_serial":
      return "serial";
    case "rho_webcodecs":
      return "webcodecs";
    case "rho_webgl":
      return "webgl";
    case "rho_webgpu":
      return "webgpu";
    case "rho_midi":
      return "midi";
    case "rho_securerandom":
      return "crypto";
    case "rho_log":
      return "console";
    case "rho_stream":
      return "stream";
    case "rho_env":
      return "env";
    case "rho_process":
      return "process";
    case "rho_debug":
      return "debug";
    case "rho_net":
      return "net";
    default:
      return name;
  }
}

/**
 * The shared region's build contract (E0323): the manifest loader accepts
 * `shared-region-bytes` without the feature on purpose (a profile may layer
 * the `threads` feature in), so the pairing is the compile's own contract
 * to judge — the check stage refuses with this message naming the cure, in
 * both drivers. The emitter keeps its own refusal as the direct-API
 * backstop.
 */
export const SHARED_REGION_ORPHAN_MESSAGE =
  'this build spells a shared region (the manifest\'s shared-region-bytes) without the threads tier — the region exists only where a shared memory does; add "threads" to the build\'s [build].features list, or drop shared-region-bytes';

/**
 * The build's enabled feature set: the `[build].features` list spelled
 * exactly, and the default surface (`simd` on, nothing else) when the build
 * spells none. The retired `simd` boolean spelling has no say here (the
 * manifest refuses the key and the API's type no longer carries it).
 */
export function enabledFeatures(build?: { features?: string[] }): readonly string[] {
  if (build?.features !== undefined) return build.features;
  return DEFAULT_FEATURES;
}

/**
 * The default feature set a build that spells no `features` list gets: the
 * default surface — the SIMD tier on, every reserved tier off.
 */
export const DEFAULT_FEATURES: readonly string[] = ["simd"];

/**
 * The build's memory flags as cfg selectors: the `fixed-memory` flag and
 * the shared-memory build (the `threads` tier) are the two builds whose
 * linear memory cannot detach a host view, and both select `fixed-memory`.
 * The name is reserved: the manifest's `[features]` table may not declare
 * it, and the parser admits it in every cfg vocabulary beside the wasm
 * tiers.
 */
export const CFG_MEMORY_FLAGS = ["fixed-memory"] as const;

/** True for a name the build's memory flags know. */
export function isCfgMemoryFlagName(name: string): name is (typeof CFG_MEMORY_FLAGS)[number] {
  return (CFG_MEMORY_FLAGS as readonly string[]).includes(name);
}

/**
 * The selection set the `#[cfg]` law reads for one build: the enabled wasm
 * tiers plus the enabled build memory flags. A build that spells no
 * `features` list gets the default tier surface; a fixed-memory build and a
 * shared-memory (`threads`) build select `fixed-memory`.
 */
export function cfgSelectionFeatures(build?: { features?: string[]; fixedMemory?: boolean }): readonly string[] {
  const tiers = enabledFeatures(build);
  const flags: string[] = [];
  if (build?.fixedMemory === true || tiers.includes("threads")) flags.push("fixed-memory");
  return [...tiers, ...flags];
}

/**
 * The build targets the conditional-compilation grammar names: `#[cfg(target(browser))]`
 * and its `not` twin select by the target the manifest's `[host].target`
 * spells. `wasm` is the plain engine target — every conforming wasm host,
 * wasmtime its reference engine — and the default when the manifest names
 * none; `browser` and `node` are the two JS hosts, the targets whose glue
 * and shims the build's consumer shapes. The vocabulary is closed: a target
 * name outside it is a pointed parse error, exactly like an unknown tier.
 */
export const BUILD_TARGETS = ["wasm", "browser", "node"] as const;

/** One canonical build-target name. */
export type BuildTargetName = (typeof BUILD_TARGETS)[number];

/** True for a name the target vocabulary knows; the parser refuses everything else. */
export function isBuildTargetName(name: string): name is BuildTargetName {
  return (BUILD_TARGETS as readonly string[]).includes(name);
}

/** The target a build that spells none compiles for. */
export const DEFAULT_BUILD_TARGET: BuildTargetName = "wasm";

/**
 * The build's target: the `[host].target` name spelled exactly, or the
 * default (`wasm`) when the build names none. An unknown name is a hard
 * refusal naming the vocabulary — a build never selects against a target
 * the grammar cannot spell.
 */
export function buildTarget(build?: { target?: string }): BuildTargetName {
  const spelled = build?.target;
  if (spelled === undefined) return DEFAULT_BUILD_TARGET;
  if (!isBuildTargetName(spelled)) {
    throw new Error(
      `unknown build target '${spelled}' — the targets are: ${BUILD_TARGETS.join(", ")} (the manifest's [host].target names one)`,
    );
  }
  return spelled;
}

/** The build-policy name a spelled target records into the `rho_abi` section (`target-browser` of `"browser"`). */
export function buildTargetPolicyName(target: string): string {
  return `${BUILD_TARGET_POLICY_PREFIX}${target}`;
}

/**
 * Whether one attribute SELECTS its item under `features` and `target` — the
 * law the project driver applies per item before anything type-checks:
 *
 * - `cfg(name)` selects when the build's features include `name`;
 *   `cfg(not(name))` selects when they do not;
 * - `cfg(target(name))` selects when the build's target IS `name`;
 *   `cfg(not(target(name)))` selects when it is not — the same negation over
 *   the other vocabulary;
 * - a `requires` attribute never selects (it states a contract the checker
 *   enforces at the uses) — it keeps its item under every build;
 * - an `export` attribute never selects either (it marks the host boundary,
 *   not a variant) — it keeps its item under every build;
 * - stacked attributes conjunct: an item is selected only when every `cfg`
 *   attribute on it selects.
 *
 * `features` absent means the default surface (`DEFAULT_FEATURES`); `target`
 * absent means the default target (`DEFAULT_BUILD_TARGET`, `wasm`).
 */
export function attributeSelects(
  attr: Pick<Attribute, "attr" | "negated" | "name" | "isTarget">,
  features: readonly string[] | undefined,
  target?: string,
): boolean {
  if (attr.attr !== "cfg") return true;
  const on = attr.isTarget === true
    ? (target ?? DEFAULT_BUILD_TARGET) === attr.name
    : (features ?? DEFAULT_FEATURES).includes(attr.name);
  return attr.negated ? !on : on;
}

/** True when every `cfg` attribute in the run selects under `features` and `target`. */
export function attributesSelect(
  attrs: readonly Pick<Attribute, "attr" | "negated" | "name" | "isTarget">[] | undefined,
  features: readonly string[] | undefined,
  target?: string,
): boolean {
  if (attrs === undefined) return true;
  return attrs.every((attr) => attributeSelects(attr, features, target));
}

/**
 * The spelling of the FIRST `cfg` attribute in the run that fails under
 * `features`/`target` (`cfg(simd)`, `cfg(not(threads))`,
 * `cfg(target(browser))`), or undefined when every `cfg` selects — the
 * variant a dropped item names in diagnostics.
 */
export function firstFailingCfg(
  attrs: readonly Pick<Attribute, "attr" | "negated" | "name" | "isTarget">[] | undefined,
  features: readonly string[] | undefined,
  target?: string,
): string | undefined {
  if (attrs === undefined) return undefined;
  for (const attr of attrs) {
    if (attr.attr === "cfg" && !attributeSelects(attr, features, target)) return cfgVariantSpelling(attr);
  }
  return undefined;
}

/**
 * The wasm tier names an attribute run STATES: the `#[requires(...)]` /
 * `#![requires(...)]` names, in spelling order, deduplicated. `cfg`
 * attributes state nothing (they select). The names are the build's feature
 * set — the parser refused anything else, and a refused name (the attribute
 * carries the parser's mark) never reads as a stated tier: the refusal is
 * the one diagnostic for it, and the checker's E0318 and the emitter's
 * recorded set judge only names the vocabulary accepted.
 */
export function statedRequires(
  attrs: readonly Pick<Attribute, "attr" | "name" | "refused">[] | undefined,
): string[] {
  if (attrs === undefined) return [];
  const out: string[] = [];
  for (const attr of attrs) {
    if (attr.attr === "requires" && attr.refused !== true && !out.includes(attr.name)) out.push(attr.name);
  }
  return out;
}

/** The `#[cfg]`-variant spelling a dropped item names in diagnostics. */
export function cfgVariantSpelling(attr: Pick<Attribute, "negated" | "name" | "isTarget">): string {
  const predicate = attr.isTarget === true ? `target(${attr.name})` : attr.name;
  return attr.negated ? `cfg(not(${predicate}))` : `cfg(${predicate})`;
}

/**
 * The capability set a module's SOURCE declares, before any build gate:
 * the stated wasm tiers (the `requires` contracts over the module and its
 * items) — `features` — and the host groups the module's `extern`
 * declarations name — `hostGroups`, canonical order, deduplicated. This is
 * the maximal reading (a `#[cfg(not(simd))]` baseline body does not subtract
 * from it); the build's own gate decides which bodies compile, and the
 * emitted module's `rho_abi` section records the build-shaped union.
 *
 * `simdMethodNames` is the SIMD builtin surface's method-name set (the
 * checker's own tables, passed in so this module stays independent of it):
 * a call whose method name is in the set, or a type spelled `V128`, infers
 * the `simd` tier exactly as the emitted v128 bytes later will.
 */
export function inferSourceCapabilities(
  ast: {
    attributes?: Attribute[];
    items: Array<{
      kind: string;
      name?: string;
      attributes?: Attribute[];
      module?: string;
      returnType?: unknown;
      params?: Array<{ type: unknown }>;
      methods?: Array<{ attributes?: Attribute[]; params?: Array<{ type: unknown }>; returnType?: unknown; body?: unknown }>;
      body?: unknown;
      fields?: Array<{ type: unknown }>;
      variants?: Array<{ payload?: unknown[] }>;
      init?: unknown;
    }>;
  },
  simdMethodNames: ReadonlySet<string>,
): { features: string[]; hostGroups: string[] } {
  const features = new Set<string>(statedRequires(ast.attributes));
  const hostGroups = new Set<string>();
  const mentionV128 = (type: unknown): void => {
    // TypeExpr nodes carry their written name; `V128` and the six lane-typed
    // family primitives (`F32x4`, `I32x4`, `F64x2`, `I64x2`, `I16x8`,
    // `I8x16`) are the SIMD vectors' spellings in every type position the
    // parser accepts.
    const name = type !== null && typeof type === "object" ? (type as { name?: unknown }).name : undefined;
    if (
      name === "V128" ||
      name === "F32x4" ||
      name === "I32x4" ||
      name === "F64x2" ||
      name === "I64x2" ||
      name === "I16x8" ||
      name === "I8x16"
    ) {
      features.add("simd");
    }
    // The builtin `dynamic`: the same textual law — the written
    // name in any type position states the policy (the bridge doors, the
    // release import), exactly like the extern-type declaration states
    // `extern-handles`.
    if (type !== null && typeof type === "object" && (type as { name?: unknown }).name === "dynamic") {
      features.add("dynamic");
    }
  };
  const walkExpr = (expr: unknown): void => {
    if (expr === null || typeof expr !== "object") return;
    const node = expr as Record<string, unknown>;
    // A call whose METHOD name is on the SIMD surface infers the tier (the
    // window loads/stores over Array/Bytes, the splats, the arithmetic).
    // The parser spells a method call as a PathExpr callee (`recv.method`,
    // two segments) — the checker's FieldExpr desugar has not run here — so
    // the last segment is the name; a bare FieldExpr (`x.method` read as a
    // value) carries it on `field`.
    if (node.kind === "PathExpr" && Array.isArray(node.segments)) {
      const segs = node.segments as unknown[];
      const last = segs[segs.length - 1];
      if (typeof last === "string" && simdMethodNames.has(last)) features.add("simd");
      // A call path naming a vector type — the typed surface's associated
      // heads (`F32x4.splat(x)`, `I32x4.truncSatF64x2SZero(fv)`) and the
      // raw `V128` in a qualified spelling — infers the tier exactly as a
      // family-typed signature does.
      for (const seg of segs) {
        if (
          seg === "V128" ||
          seg === "F32x4" ||
          seg === "I32x4" ||
          seg === "F64x2" ||
          seg === "I64x2" ||
          seg === "I16x8" ||
          seg === "I8x16"
        ) {
          features.add("simd");
        }
      }
    }
    const method = node.method ?? node.field;
    if (typeof method === "string" && simdMethodNames.has(method)) features.add("simd");
    for (const key of Object.keys(node)) {
      const value = node[key];
      if (Array.isArray(value)) {
        for (const item of value) walkExpr(item);
      } else if (value !== null && typeof value === "object") {
        walkExpr(value);
      }
    }
  };
  const walkFn = (fn: { attributes?: Attribute[]; params?: Array<{ type: unknown }>; returnType?: unknown; body?: unknown }): void => {
    for (const name of statedRequires(fn.attributes)) features.add(name);
    for (const param of fn.params ?? []) mentionV128(param.type);
    mentionV128(fn.returnType);
    walkExpr(fn.body);
  };
  for (const item of ast.items) {
    for (const name of statedRequires(item.attributes)) features.add(name);
    if (item.kind === "ExternDecl") {
      if (typeof item.module === "string" && isHostGroupName(item.module)) {
        hostGroups.add(item.module);
      }
      // The WASI seam's tiers, by the declared function's own name.
      if (item.module === "wasi_snapshot_preview1" && typeof item.name === "string") {
        const tier = wasiTierForFunction(item.name);
        if (tier !== undefined) hostGroups.add(tier);
      }
      // An `fn`-typed parameter hands the host a callable: the unit rides
      // the fn-kind boundary (the invoke pair, the registration law), the
      // same policy the build-shaped section records from its kept externs.
      // The parser spells the type node `FnTypeExpr`.
      for (const param of item.params ?? []) {
        const t = param.type as { kind?: unknown } | null | undefined;
        if (t !== null && typeof t === "object" && t.kind === "FnTypeExpr") {
          features.add("fn-values");
          break;
        }
      }
      continue;
    }
    if (item.kind === "StructDecl") {
      // The handle face: the export mark on a struct whose
      // inherent impls carry a `pub` method — or the face spelled directly —
      // rides the handles policy (the method exports, the release door),
      // the same policy the build-shaped section records from its
      // exported-type rows. The textual attribute walk answers here: the
      // inference reads the declarations, not resolutions.
      const decl = item as unknown as {
        isPub?: boolean;
        isValue?: boolean;
        name?: string;
        attributes?: { attr?: string; mode?: string }[];
      };
      const mark = decl.attributes?.find((a) => a.attr === "export");
      if (mark !== undefined && decl.isPub === true && decl.isValue !== true) {
        const spelled = mark.mode !== undefined;
        const hasMethod = ast.items.some(
          (other) =>
            other.kind === "ImplDecl" &&
            (other as unknown as { traitName?: string }).traitName === undefined &&
            (other as unknown as { targetType?: { name?: string } }).targetType?.name === decl.name &&
            ((other as unknown as { methods?: { isPub?: boolean; params?: { isSelf?: boolean }[] }[] }).methods ?? []).some(
              (m) => m.isPub === true && m.params?.[0]?.isSelf === true,
            ),
        );
        if (mark.mode === "handle" || (!spelled && hasMethod)) {
          features.add("handles");
        }
      }
      continue;
    }
    if (item.kind === "ExternTypeDecl") {
      // The extern handles: the declaration itself states the
      // policy — its values cross as the opaque host-object records and the
      // module imports the `rho.js_release` door (see
      // EXTERN_HANDLES_POLICY). The textual walk answers here: the
      // inference reads the declarations, not resolutions.
      features.add("extern-handles");
      continue;
    }
    if (item.kind === "FnDecl") {
      walkFn(item as never);
      continue;
    }
    if (item.kind === "ImplDecl" || item.kind === "ExtDecl") {
      for (const method of item.methods ?? []) walkFn(method);
      continue;
    }
    if (item.kind === "TraitDecl") {
      for (const method of item.methods ?? []) {
        for (const name of statedRequires(method.attributes)) features.add(name);
        for (const param of method.params ?? []) mentionV128(param.type);
        mentionV128(method.returnType);
      }
      continue;
    }
    if (item.kind === "StructDecl") {
      for (const field of item.fields ?? []) mentionV128(field.type);
      continue;
    }
    if (item.kind === "EnumDecl") {
      for (const variant of item.variants ?? []) {
        for (const payload of variant.payload ?? []) mentionV128(payload);
      }
      continue;
    }
    if (item.kind === "ConstDecl") {
      mentionV128((item as { type?: unknown }).type);
      walkExpr(item.init);
    }
  }
  return {
    features: [...features],
    // The rho_* groups in canonical order, then the WASI seam tiers.
    hostGroups: [
      ...HOST_GROUP_NAMES.filter((g) => hostGroups.has(g)),
      ...WASI_TIERS.filter((t) => hostGroups.has(t)),
    ],
  };
}

/**
 * The `rho_abi` section's capability list for a build: the wasm tiers the
 * module needs (used, declared or stated — `features`, already canonical)
 * unioned with the KNOWN host groups among the import table's namespaces
 * and the WASI seam tiers among the preview1 import functions' own names
 * (`fd_read`/`fd_write` through std/stream are the `wasi-streams` tier,
 * the path and file functions through std/fs the `wasi-fs` tier), in
 * canonical order (wasm tiers, then host groups, then the seam tiers),
 * then any build-policy names the build states (`policies` — the opt-outs
 * a manifest spelled, already validated). A baseline module with no
 * externs records an empty list — pure. Unknown namespaces ride the
 * import table, never this list: the list is the canonical vocabulary
 * only.
 */
export function recordedCapabilities(
  features: readonly string[],
  externs: readonly string[] | readonly { module: string; name: string }[],
  policies: readonly string[] = [],
): string[] {
  const set = new Set<string>(features);
  for (const entry of externs) {
    if (typeof entry === "string") {
      if (isHostGroupName(entry)) set.add(entry);
      continue;
    }
    if (isHostGroupName(entry.module)) set.add(entry.module);
    if (entry.module === "wasi_snapshot_preview1") {
      const tier = wasiTierForFunction(entry.name);
      if (tier !== undefined) set.add(tier);
    }
  }
  const tiers = WASM_FEATURES.filter((f) => set.has(f));
  const groups = HOST_GROUP_NAMES.filter((g) => set.has(g));
  const seamTiers = WASI_TIERS.filter((t) => set.has(t));
  return [...tiers, ...groups, ...seamTiers, ...policies];
}

/** True for a name in the capability vocabulary (a wasm tier or a host group). */
export function isCapabilityName(name: string): boolean {
  return isWasmFeatureName(name) || isHostGroupName(name);
}
