/**
 * The generated core surface record: `packages/core/SURFACE.md`, rendered
 * from the emitter's own tables — the runtime registry the compiler emits
 * into every module (`buildRuntimeDefs` + `RUNTIME_DEPS` and the four
 * demand-included families in packages/compiler/src/wasm/emit/runtimedefs.ts,
 * the group-array family's builder in wasm/emit/groups.ts, the fixed
 * low-memory constants in wasm/emit/layout.ts and ir.ts) and from four
 * fixture compiles that ground the boundary section in real artifacts.
 *
 * item 52 phase 2 made the embedded runtime a documented interface: it is
 * @play-rho/core's surface, and this page is the record that keeps the
 * package honest. It is generated, never hand-edited:
 * `packages/core/test/surface.test.mjs` re-renders it and fails the suite
 * the moment the file drifts from the tables. Regenerate by hand after a
 * registry change:
 *
 *     node tools/gen-core-surface.mjs
 */

import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  buildBorrowDefs,
  buildInlineEnumDefs,
  buildRuntimeDefs,
  buildTextHelpers,
  buildWideDefs,
  RUNTIME_DEPS,
} from "../packages/compiler/dist/src/wasm/emit/runtimedefs.js";
import { buildGroupArrayHelper } from "../packages/compiler/dist/src/wasm/emit/groups.js";
import {
  DEFAULT_STACK_BUDGET,
  DROP_STACK_BASE,
  FREE_HEADS,
  FREE_LIST_CLASSES,
  FRAME_FIXED_OVERHEAD_BYTES,
  GLOBAL_HEAP_PTR,
  GLOBAL_LIVE_OBJECTS,
  GLOBAL_STACK_BYTES,
  GLOBAL_TRAP_OFFSET,
  INPUT_BUF,
  INPUT_LEN,
  SCRATCH_PRINT,
  SHARED_REGION_BYTES,
} from "../packages/compiler/dist/src/wasm/emit/layout.js";
import {
  STRING_POOL_BASE,
  TRAP_RECORD_ADDR,
  TRAP_RECORD_SIZE,
} from "../packages/compiler/dist/src/ir.js";
import { VERSION, compile } from "../packages/compiler/dist/src/index.js";

export const CORE_SURFACE = "packages/core/SURFACE.md";

/** The wasm value type one ValType byte names; an unknown byte is a bug. */
function valTypeName(byte) {
  switch (byte) {
    case 0x7f:
      return "i32";
    case 0x7e:
      return "i64";
    case 0x7d:
      return "f32";
    case 0x7c:
      return "f64";
    default:
      throw new Error(`core surface: unknown ValType byte 0x${byte.toString(16)} in the registry`);
  }
}

/** `(i32, i32) -> i32`; a multi-result body spells `-> (i32, i64)`. */
function signature(params, results) {
  const lhs = params.map(valTypeName).join(", ");
  const rhs =
    results.length === 0
      ? "()"
      : results.length === 1
        ? valTypeName(results[0])
        : `(${results.map(valTypeName).join(", ")})`;
  return `(${lhs}) -> ${rhs}`;
}

/** One markdown table row for a registry entry with a calls array. */
function helperRow(helper) {
  const calls = helper.calls.length === 0 ? "—" : helper.calls.map((c) => `\`${c}\``).join(", ");
  return `| \`${helper.name}\` | ${signature(helper.params, helper.results)} | ${calls} |`;
}

/**
 * Compile a fixture through the real pipeline and answer the boundary the
 * artifact shows: its export names and import (module, field) pairs, read
 * from the wasm module itself. A fixture that fails to compile is a
 * generator bug — the record describes shipped behavior, not intentions.
 */
function boundaryOf(source, label, build) {
  const result = compile(source, build);
  if (result.ok !== true) {
    throw new Error(`core surface: fixture '${label}' failed to compile: ${result.diagnostics.map((d) => d.message).join("; ")}`);
  }
  const mod = new WebAssembly.Module(result.wasm);
  return {
    label,
    exports: WebAssembly.Module.exports(mod).map((e) => e.name),
    imports: WebAssembly.Module.imports(mod).map((i) => `${i.module}.${i.name}`),
  };
}

/**
 * The boundary fixtures: four programs whose shapes cover the static
 * boundary's membership law — a library (no main), a printing program (the
 * WASI streams subset), the rich boundary (string and composite crossing),
 * and the hook-OOM build (the compiler's own import). Each row is read off
 * the compiled artifact while this page renders.
 */
function boundaryFixtures() {
  return [
    boundaryOf("pub fn add(a: i32, b: i32) -> i32 {\n  a + b\n}\n", "a library (no main)"),
    boundaryOf(
      `fn main() -> i32 {\n  println("hi");\n  let line = match readLine() { Option.Some(l) => l, Option.None => "" };\n  println("\${line.len()}");\n  0\n}\n`,
      "a program that prints, reads and exits with a status",
    ),
    boundaryOf(
      `pub struct Pair {\n  x: i32,\n  name: string,\n}\n\npub fn make(x: i32, name: string) -> Pair {\n  Pair { x, name }\n}\n\nfn main() {\n  let p = make(1, "p");\n  println("\${p.x}");\n}\n`,
      "a program with string and composite values crossing",
    ),
    boundaryOf(
      `fn main() -> i32 {\n  let mut a: Array[i32] = Array.new();\n  a.push(1);\n  0\n}\n`,
      "the same allocation under oom = \"hook\"",
      { build: { oom: "hook" } },
    ),
  ];
}

/**
 * The group-array family's seven shapes, derived through the builder the
 * emitter itself uses: the sample names parse to one helper per kind (the
 * width letters `i j f d` generalize — the builder reads the widths out of
 * the name, so a signature below is the kind's own law at the sample
 * widths, produced by the same code the module build runs).
 */
function groupFamilyRows() {
  const samples = [
    ["`rho_array_newg<widths>`", "rho_array_newgij"],
    ["`rho_array_new_capg<widths>`", "rho_array_new_capgij"],
    ["`rho_array_fill_valg<widths>`", "rho_array_fill_valgij"],
    ["`rho_array_pushg<widths>`", "rho_array_pushgij"],
    ["`rho_array_popg<widths>`", "rho_array_popgij"],
    ["`rho_array_getg<widths>` (and `…_unchecked`)", "rho_array_getgij"],
    ["`rho_array_setg<widths>` (and `…_unchecked`)", "rho_array_setgij"],
  ];
  return samples.map(([grammar, name]) => {
    const helper = buildGroupArrayHelper(name);
    if (helper === undefined || helper.name !== name) {
      throw new Error(`core surface: the group-array sample '${name}' does not build`);
    }
    return `| ${grammar} | ${signature(helper.params, helper.results)} |`;
  });
}

/** The whole page: generated-by marker, then the record's body. */
export function renderCoreSurface() {
  const runtimeDefs = buildRuntimeDefs();
  if (RUNTIME_DEPS.length !== runtimeDefs.length) {
    throw new Error("core surface: RUNTIME_DEPS and runtimeDefs disagree in length");
  }
  const textHelpers = buildTextHelpers();
  const wideDefs = buildWideDefs();
  const borrowDefs = buildBorrowDefs();
  const inlineEnumDefs = buildInlineEnumDefs();

  const fixedRows = runtimeDefs
    .map(([name, params, results], ord) => {
      const calls = RUNTIME_DEPS[ord]
        .map((dep) => runtimeDefs[dep]?.[0])
        .filter((n) => n !== undefined)
        .map((n) => `\`${n}\``)
        .join(", ");
      return `| ${ord} | \`${name}\` | ${signature(params, results)} | ${calls.length === 0 ? "—" : calls} |`;
    })
    .join("\n");

  const boundaryRows = boundaryFixtures()
    .map((f) => {
      const exports_ = f.exports.map((n) => `\`${n}\``).join(", ");
      const imports = f.imports.length === 0 ? "none" : f.imports.map((n) => `\`${n}\``).join(", ");
      return `| ${f.label} | ${exports_} | ${imports} |`;
    })
    .join("\n");

  const groupRows = groupFamilyRows().join("\n");

  return `<!-- Generated by tools/gen-core-surface.mjs from the compiler's runtime
     registry tables (packages/compiler/src/wasm/emit/runtimedefs.ts, the
     group-array builder in wasm/emit/groups.ts and the fixed low-memory
     constants in wasm/emit/layout.ts and ir.ts) and from four fixture
     compiles read at render time (read from @play-rho/compiler ${VERSION}).
     Regenerate: node tools/gen-core-surface.mjs -->

# The core surface

@play-rho/core is the toolchain's runtime package: the allocator, the
reference counting, the object headers, the containers' layouts, the string
encoding, the template formatting, the trap record and the shadow stack —
the code the compiler emits calls to and embeds into every module it builds.
The placement law (spec/abi.md chapter 1): **what the compiler emits calls
to is core; the environment provides nothing here.** Every environment
service — I/O, time, randomness, anything a host supplies — crosses a
declared extern group or the WASI subset, never a core call; a static build's
import section names only the host surfaces its own shape needs.

This page is generated from the emitter's registry tables, so it cannot
drift from what the compiler ships: the registry rows below are the tables
the emitter itself includes from, and the boundary rows are read off
compiled artifacts. The layouts the functions implement — the object header,
the containers' payload layouts, the trap record's fields, the shadow stack's
entries, the full region map of the low memory — are spec/abi.md chapters
3 and 4's law, pinned by the conformance suite (\`tools/abi-conformance.test.mjs\`).

## The boundary a static build shows the host

Four fixtures compiled while this page rendered, their wasm export and
import sections read verbatim:

| Fixture | Exports | Imports |
| --- | --- | --- |
${boundaryRows}

The membership law the rows show: \`memory\` and \`__rho_live_objects\` are
in every module; \`main\` and \`_start\` (the WASI-command wrapper) only in
a program build — the \`proc_exit\` import rides only a status-returning
\`main\` whose status the wrapper relays; the boundary
allocators \`rho_abi_alloc\` / \`rho_abi_free\` / \`rho_abi_alloc_obj\`
exactly when a signature or an annotated type carries the values they
serve; the WASI functions only what the program's own shape reaches
(\`fd_write\` when it writes, \`fd_read\` when it reads). A library build
takes the program surface out. The two imports no default build carries: a
hook-OOM build imports \`rho.oom\` (the allocator's failure hook; the
default trap mode reports through the trap record and imports nothing), and
a threads build imports \`rho.memory\` (the one shared linear memory). All
of these names are specification names — fixed by spec/abi.md chapter 7,
never shortened.

## The runtime registry

The module carries the runtime bodies its own shape demands, under two
inclusion rules over one registry.

### The fixed runtime (included by reachability)

A fixed-runtime function is in the module whenever an included function
reaches it. The \`calls\` column is the fixed call graph (the emitter's
\`RUNTIME_DEPS\`); the closure over it puts a whole connected family into
the module together. Four build-conditional edges ride on top of the
printed ones, decided per module: \`rho_drop\` also calls
\`rho_weak_drop\` when some declared type has a weak slot to dispose; a
cycle-collector build's disposal walk adds \`__rho_class_size\`; the
alloc-log builds' \`rho_alloc\` and \`rho_drop\` add
\`__rho_alloclog_put\` and \`__rho_alloclog_remove\`; and in trap-OOM
builds (the default) every body with a bump path — the two allocators, the
drop-stack, trace-stack and alloc-log reservations — reports through
\`__rho_trap\`.

| # | Function | Signature | Calls (fixed edges) |
| --- | --- | --- | --- |
${fixedRows}

### The demand-included families

A body in these tables is emitted only when the program (or an included
body) calls it. A program that never puts an i64 into a collection carries
no wide-slot body; a program whose every call site keeps the receiver owned
carries no borrowed twin; the text helpers arrive one formatter at a time.
The \`calls\` columns are the declared edges that close each family's set.

#### Text, formatting and printing (${textHelpers.length} helpers)

| Function | Signature | Calls |
| --- | --- | --- |
${textHelpers.map(helperRow).join("\n")}

#### Wide-slot collection widths (the \`1\`/\`8\`/\`8f\` suffixes; ${wideDefs.length} helpers)

| Function | Signature | Calls |
| --- | --- | --- |
${wideDefs.map(helperRow).join("\n")}

#### Borrowed receivers (the \`_b\` suffix; ${borrowDefs.length} helpers)

| Function | Signature | Calls |
| --- | --- | --- |
${borrowDefs.map(helperRow).join("\n")}

#### Inline-enum lookups (the \`_o\` suffix; ${inlineEnumDefs.length} helpers)

| Function | Signature | Calls |
| --- | --- | --- |
${inlineEnumDefs.map(helperRow).join("\n")}

#### The group-array family (inline value-struct elements)

An \`Array[T]\` whose element \`T\` is a value struct stores the elements
inline, one packed group per element. The family is named by layout: the
suffix \`g\` plus one width letter per member (\`i\` i32, \`j\` i64,
\`f\` f32, \`d\` f64) in member order, and the name IS the signature — the
emitter derives both from the same parse. The seven kinds, their signatures
built through the emitter's own builder at the sample widths
(\`gij\` = an i32 member then an i64 member):

| Name shape | Signature at \`gij\` |
| --- | --- |
${groupRows}

The \`get\` and \`set\` kinds have \`_unchecked\` twins (the range analysis
proves the index in bounds and the check drops out; the twin drops
\`__rho_trap\` from their calls). Borrowed-receiver twins of the group
family compose the same way the scalar families do: the \`_b\` suffix on a
group name leaves the receiver's reference with the caller.

## The fixed low memory

The runtime's region below the string literal pool is fixed for every
module, so a host can read the state it describes (the trap record, the
shadow stack, the leak counter). The constants here are the emitter's own;
the full region map and the object layouts are spec/abi.md chapter 3.

| Constant | Value | Meaning |
| --- | --- | --- |
| \`GLOBAL_HEAP_PTR\` | ${GLOBAL_HEAP_PTR} | wasm global: the bump heap's base |
| \`GLOBAL_LIVE_OBJECTS\` | ${GLOBAL_LIVE_OBJECTS} | wasm global: the live-object counter \`__rho_live_objects\` answers |
| \`GLOBAL_TRAP_OFFSET\` | ${GLOBAL_TRAP_OFFSET} | wasm global: the frame-budget bytes charged |
| \`GLOBAL_STACK_BYTES\` | ${GLOBAL_STACK_BYTES} | wasm global: the stack budget in force |
| \`SHARED_REGION_BYTES\` | ${SHARED_REGION_BYTES} | the runtime's low region, below the pool |
| \`STRING_POOL_BASE\` | ${STRING_POOL_BASE} | the string literal pool's base (static data above the low region) |
| \`FREE_HEADS\` | ${FREE_HEADS} | the free-list head table's base |
| \`FREE_LIST_CLASSES\` | ${FREE_LIST_CLASSES} | one LIFO head word per size class |
| \`TRAP_RECORD_ADDR\` | ${TRAP_RECORD_ADDR} | the trap record's base |
| \`TRAP_RECORD_SIZE\` | ${TRAP_RECORD_SIZE} | six u32 words: kind, index, length, offset, msgPtr, msgLen |
| \`DROP_STACK_BASE\` | ${DROP_STACK_BASE} | the disposal walk's stack-state cells |
| \`INPUT_LEN\` | ${INPUT_LEN} | the stdin queue's unconsumed-byte count |
| \`INPUT_BUF\` | ${INPUT_BUF} | the stdin queue's byte buffer |
| \`SCRATCH_PRINT\` | ${SCRATCH_PRINT} | the direct printers' one-line staging |
| \`DEFAULT_STACK_BUDGET\` | ${DEFAULT_STACK_BUDGET} | the frame budget the prologue check charges against |
| \`FRAME_FIXED_OVERHEAD_BYTES\` | ${FRAME_FIXED_OVERHEAD_BYTES} | the fixed engine-overhead charge per frame |

The demand-driven inclusion means a specific module carries a subset —
the smallest set its own shape closes over, never more. What the module
actually carries for a given program is readable from its \`name\` section
(the runtime bodies carry their registry names) and is pinned per shape by
the compiler's \`runtime-demand.test.ts\`; this page pins the registry the
subsets are cut from.
`;
}

/** Write the page into the repository. */
export function main() {
  const page = renderCoreSurface();
  const path = fileURLToPath(new URL(`../${CORE_SURFACE}`, import.meta.url));
  writeFileSync(path, page);
  console.log(`wrote ${CORE_SURFACE} (${page.length} bytes)`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main();
}
