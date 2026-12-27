import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compile, instantiateRho, readRhoAbi } from "../src/index.js";
import type { RhoAbiValueType } from "../src/index.js";

/**
 * The boundary's unboxed-array crossing law: every shape the boundary set
 * admits crosses exactly as the section rows spell — the boxed word-slot
 * twin (`array-ref`) at every edge an unboxed-element array reaches, in
 * both directions. The export answer's TOP-LEVEL array boxes at the return
 * (the law the async-weather showcase pins); these legs pin the rest of the
 * law the same lever's storage shapes can reach:
 *
 * - the answer inside a carrier (an Option/Result payload, a heap struct's
 *   field, a tuple element) — each carrier rebuilt fresh around the
 *   converted edges;
 * - the inbound parameter (top-level and inside an Option) — the module
 *   unboxes the host-built twin into its own s-family storage;
 * - an extern's parameter (module → host) — the host's array-ref walk
 *   reads the boxed twin the call site hands over;
 * - the link doors (a library build's `$name` exports, the same function
 *   index another rho module's link binds) — the answer, its Option
 *   carrier and the inbound tree cross exactly as the rows spell, read
 *   from the JS consumer side;
 * - the one edge the crossing cannot serve — a table whose values reach
 *   the unboxed arrays — refuses at the checker with the cure named.
 *
 * Every leg reads and builds through the section's own shape records (the
 * one-reader law: `readRhoAbi` is the truth the walk spells), and every leg
 * holds the leak law (the exit-time live-objects count reads zero).
 */

/** A forecast row the legs share: two scalars and a heap-typed field. */
const DAY = [
  "pub struct Day {",
  "  high: i32,",
  "  low: i32,",
  "  sky: string,",
  "}",
  "",
  "fn dayAt(d: i32) -> Day {",
  '  Day { high: 12 + d, low: d, sky: "sun" }',
  "}",
  "",
  "fn build(days: i32) -> Array[Day] {",
  "  let mut out: Array[Day] = Array.new();",
  "  let mut d = 0;",
  "  while d < days {",
  "    out.push(dayAt(d));",
  "    d += 1;",
  "  }",
  "  out",
  "}",
  "",
].join("\n");

/** Read the string a rho string pointer names (len at +12, bytes at +24). */
function readString(memory: WebAssembly.Memory, ptr: number): string {
  const v = new DataView(memory.buffer);
  const bytes = new Uint8Array(memory.buffer);
  const len = v.getUint32(ptr + 12, true);
  return new TextDecoder().decode(bytes.subarray(ptr + 24, ptr + 24 + len));
}

/**
 * Walk one value per the descriptor: the boundary reading law the runtime's
 * walk spells, narrowed to what these legs meet — the scalars, string,
 * `array-ref` (word-pointer slots, each element read through its own kind),
 * `option` (the tag word's high half picks the arm, the payload sits at its
 * recorded offset), `result`, and `struct` (the fields at their recorded
 * offsets). A pointer is checked against the memory's size before anything
 * follows it, so a broken answer reads loud instead of silently wrong.
 */
function readValue(memory: WebAssembly.Memory, d: RhoAbiValueType, ptr: number): unknown {
  const v = new DataView(memory.buffer);
  const size = memory.buffer.byteLength;
  const within = (p: number, n: number): void => {
    assert.ok(p > 0 && p + n <= size, `pointer ${p} (+${n}) outside linear memory`);
  };
  switch (d.kind) {
    case "scalar":
      if (d.name === "i64" || d.name === "u64") return v.getBigInt64(ptr, true);
      if (d.name === "f32") return v.getFloat32(ptr, true);
      if (d.name === "f64") return v.getFloat64(ptr, true);
      return v.getInt32(ptr, true);
    case "string":
      within(ptr, 24);
      return readString(memory, ptr);
    case "array-ref":
    case "array-string": {
      within(ptr, 24);
      const len = v.getUint32(ptr + 12, true);
      const data = v.getUint32(ptr + 20, true);
      within(data, len * 4);
      const out: unknown[] = [];
      for (let i = 0; i < len; i++) {
        const ep = v.getUint32(data + 4 * i, true);
        out.push(d.kind === "array-string" ? readString(memory, ep) : readValue(memory, d.elem, ep));
      }
      return out;
    }
    case "option": {
      within(ptr, d.size);
      const variant = v.getUint32(ptr + 8, true) >>> 16;
      if (variant !== 0) return null; // the None arm
      return readValue(memory, d.inner, v.getUint32(ptr + d.offset, true));
    }
    case "result": {
      within(ptr, d.size);
      const variant = v.getUint32(ptr + 8, true) >>> 16;
      if (variant === 0) return readValue(memory, d.ok, v.getUint32(ptr + d.okOffset, true));
      return { err: readValue(memory, d.err, v.getUint32(ptr + d.errOffset, true)) };
    }
    case "struct": {
      within(ptr, d.size);
      const out: Record<string, unknown> = {};
      for (const f of d.fields) {
        if (f.value.kind === "scalar") {
          out[f.name] = readValue(memory, f.value, ptr + f.offset);
          continue;
        }
        // A heap-typed field's cell holds the pointer; the read follows it.
        out[f.name] = readValue(memory, f.value, v.getUint32(ptr + f.offset, true));
      }
      return out;
    }
    default:
      throw new Error(`the leg's reader does not spell the '${d.kind}' kind`);
  }
}

/**
 * The result word's reader: the export answered one wasm word (a scalar's
 * own value, or the pointer the row's rich kinds follow).
 */
function readAnswer(memory: WebAssembly.Memory, d: RhoAbiValueType | undefined, word: number): unknown {
  if (d === undefined) return undefined;
  if (d.kind === "scalar") return word;
  return readValue(memory, d, word);
}

/** The section's own descriptors, by export name: the row and its params. */
function descriptorsOf(wasm: Uint8Array, name: string): { result?: RhoAbiValueType; params: RhoAbiValueType[] } {
  const abi = readRhoAbi(wasm);
  const exp = abi?.exports.find((e) => e.kind === "fn" && e.name === name);
  assert.ok(exp !== undefined, `the section names the '${name}' export`);
  const row: { result?: RhoAbiValueType; params: RhoAbiValueType[] } = { params: exp.params };
  if (exp.result !== undefined) row.result = exp.result;
  return row;
}

/** An extern's import row: the boundary values the import section spells. */
function importParamsOf(wasm: Uint8Array, name: string): RhoAbiValueType[] {
  const abi = readRhoAbi(wasm);
  const imp = abi?.imports.find((i) => i.name === name);
  assert.ok(imp !== undefined, `the section names the '${name}' import`);
  return imp.params;
}

/**
 * The inbound tree builder: the same object law the runtime's walk spells —
 * buffers and strings through `rho_abi_alloc`, composites through
 * `rho_abi_alloc_obj`, every field at its recorded offset, every array a
 * word-pointer slot array. The tags and offsets read off the section's own
 * descriptors (the caller passes them), never hand-derived.
 */
function makeBuilder(instance: WebAssembly.Instance): {
  memory: WebAssembly.Memory;
  buildValue(d: RhoAbiValueType, v: unknown): number;
} {
  const E = instance.exports as unknown as {
    rho_abi_alloc: (len: number, kind: number) => number;
    rho_abi_alloc_obj: (size: number, tag: number) => number;
    memory: WebAssembly.Memory;
  };
  const memory = E.memory;
  const view = (): DataView => new DataView(memory.buffer);
  const bytes = (): Uint8Array => new Uint8Array(memory.buffer);
  const string = (text: string): number => {
    const e = new TextEncoder().encode(text);
    const p = E.rho_abi_alloc(e.length, 1);
    bytes().set(e, p + 24);
    return p;
  };
  const buildValue = (d: RhoAbiValueType, v: unknown): number => {
    switch (d.kind) {
      case "scalar":
        throw new Error("a scalar crosses inline — the caller writes it at its own offset");
      case "string":
        return string(v as string);
      case "array-ref":
      case "array-string": {
        const arr = v as unknown[];
        const p = E.rho_abi_alloc(arr.length, 14);
        const data = view().getUint32(p + 20, true);
        arr.forEach((x, i) => {
          const ep = d.kind === "array-string" ? string(x as string) : buildValue(d.elem, x);
          // Every build refreshes the view pair the writes read (an
          // allocation can grow the memory under the old buffers).
          view().setUint32(data + 4 * i, ep, true);
        });
        return p;
      }
      case "option": {
        const obj = E.rho_abi_alloc_obj(d.size, d.tag);
        if (v === null) {
          view().setUint32(obj + 8, d.tag | (1 << 16), true);
        } else {
          view().setUint32(obj + 8, d.tag, true);
          view().setUint32(obj + d.offset, buildValue(d.inner, v), true);
        }
        return obj;
      }
      case "struct": {
        const obj = E.rho_abi_alloc_obj(d.size, d.tag);
        const src = v as Record<string, unknown>;
        for (const f of d.fields) {
          if (f.value.kind === "scalar") {
            const name = f.value.name;
            const x = src[f.name] as number;
            if (name === "f32") view().setFloat32(obj + f.offset, x, true);
            else if (name === "f64") view().setFloat64(obj + f.offset, x, true);
            else if (name === "i64" || name === "u64") view().setBigInt64(obj + f.offset, BigInt(x), true);
            else if (name === "byte") view().setUint8(obj + f.offset, x);
            else view().setInt32(obj + f.offset, x, true);
            continue;
          }
          const fv = buildValue(f.value, src[f.name]);
          view().setUint32(obj + f.offset, fv, true);
        }
        return obj;
      }
      default:
        throw new Error(`the leg's builder does not spell the '${d.kind}' kind`);
    }
  };
  return { memory, buildValue };
}

describe("the boundary crosses unboxed-array edges exactly as the rows spell", () => {
  it("an Option payload's rows read through the array-ref walk, the leak law holds", async () => {
    const src =
      DAY +
      "#[export]\npub fn someRows(days: i32) -> Option[Array[Day]] {\n  Option.Some(build(days))\n}\n" +
      "#[export]\npub fn noRows() -> Option[Array[Day]] {\n  Option.None\n}\n";
    const result = compile(src, { path: "boundary-out-option.rho" });
    assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
    const instance = await instantiateRho(result.wasm!.slice());
    const memory = instance.exports.memory as WebAssembly.Memory;
    const { result: option } = descriptorsOf(result.wasm!, "someRows");
    assert.equal(option?.kind, "option", "the row spells the option kind");
    assert.equal(option?.inner.kind, "array-ref", "the payload edge spells array-ref");
    const some = instance.exports.someRows as (days: number) => number;
    const none = instance.exports.noRows as () => number;
    const free = instance.exports.rho_abi_free as (ptr: number) => void;
    // The answer tree is the host's to release: one `rho_abi_free` of the
    // root after the read (the crossing's ownership law — the same call the
    // generated glue's wrapper spells), the disposal walk freeing the
    // nested objects.
    const someRoot = some(3);
    assert.deepEqual(
      readAnswer(memory, option, someRoot),
      [
        { high: 12, low: 0, sky: "sun" },
        { high: 13, low: 1, sky: "sun" },
        { high: 14, low: 2, sky: "sun" },
      ],
      "the Some arm's rows read exact through the payload's word slots",
    );
    free(someRoot);
    const noneRoot = none();
    assert.equal(readAnswer(memory, option, noneRoot), null, "the None arm reads null");
    free(noneRoot);
    assert.equal((instance.exports.__rho_live_objects as () => number)(), 0, "the leak law holds");
  });

  it("a Result payload's rows read exact and a struct field's carrier too", async () => {
    const src =
      DAY +
      "pub struct Forecast {\n  label: string,\n  rows: Array[Day],\n}\n" +
      "#[export]\npub fn okRows(days: i32) -> Result[Array[Day], string] {\n  Result.Ok(build(days))\n}\n" +
      "#[export]\npub fn wrapped(days: i32) -> Forecast {\n  Forecast { label: \"week\", rows: build(days) }\n}\n";
    const result = compile(src, { path: "boundary-out-carriers.rho" });
    assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
    const instance = await instantiateRho(result.wasm!.slice());
    const memory = instance.exports.memory as WebAssembly.Memory;
    const ok = instance.exports.okRows as (days: number) => number;
    const wrapped = instance.exports.wrapped as (days: number) => number;
    const free = instance.exports.rho_abi_free as (ptr: number) => void;
    const { result: okRow } = descriptorsOf(result.wasm!, "okRows");
    assert.equal(okRow?.kind, "result", "the row spells the result kind");
    const okRoot = ok(2);
    assert.deepEqual(readAnswer(memory, okRow, okRoot), [
      { high: 12, low: 0, sky: "sun" },
      { high: 13, low: 1, sky: "sun" },
    ], "the Ok arm's rows read exact");
    free(okRoot);
    const { result: wrapRow } = descriptorsOf(result.wasm!, "wrapped");
    assert.equal(wrapRow?.kind, "struct", "the row spells the struct kind");
    const wrapRoot = wrapped(2);
    assert.deepEqual(
      readAnswer(memory, wrapRow, wrapRoot),
      {
        label: "week",
        rows: [
          { high: 12, low: 0, sky: "sun" },
          { high: 13, low: 1, sky: "sun" },
        ],
      },
      "the struct field's rows read exact through the field's word",
    );
    free(wrapRoot);
    assert.equal((instance.exports.__rho_live_objects as () => number)(), 0, "the leak law holds");
  });

  it("an inbound Array[Day] parameter unboxes: the body's s-family reads answer exact", async () => {
    const src =
      DAY +
      "#[export]\npub fn firstHigh(rows: Array[Day]) -> i32 {\n  rows[0].high\n}\n" +
      "#[export]\npub fn someFirstHigh(rows: Option[Array[Day]]) -> i32 {\n  match rows {\n    Some(t) => t[0].high,\n    None => -3,\n  }\n}\n";
    const result = compile(src, { path: "boundary-in.rho" });
    assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
    const instance = await instantiateRho(result.wasm!.slice());
    const firstHigh = instance.exports.firstHigh as (rows: number) => number;
    const someFirstHigh = instance.exports.someFirstHigh as (rows: number) => number;
    const builder = makeBuilder(instance);
    const { params: firstDesc } = descriptorsOf(result.wasm!, "firstHigh");
    assert.equal(firstDesc[0]?.kind, "array-ref", "the parameter row spells array-ref");
    const { params: optDesc } = descriptorsOf(result.wasm!, "someFirstHigh");
    assert.equal(optDesc[0]?.kind, "option", "the Option parameter's row spells the option kind");
    const rows = [
      { high: 7, low: 2, sky: "sun" },
      { high: 20, low: 9, sky: "cloud" },
    ];
    assert.equal(firstHigh(builder.buildValue(firstDesc[0]!, rows)), 7, "the body reads the unboxed twin's first row");
    assert.equal(someFirstHigh(builder.buildValue(optDesc[0]!, rows)), 7, "the Some arm reads the unboxed twin");
    assert.equal(someFirstHigh(builder.buildValue(optDesc[0]!, null)), -3, "the None arm answers its own arm");
    assert.equal((instance.exports.__rho_live_objects as () => number)(), 0, "the leak law holds");
  });

  it("a lone Array[Day] export ships the shell allocator: the host builds the element tree and the body answers exact", async () => {
    // The lone-array leg: the module's ONLY composite edge is the Array[Day]
    // parameter — no top-level composite anywhere in the export set. The
    // section spells the element shape for exactly the host's build walk
    // (the word-slot array shell through `rho_abi_alloc`, each element
    // object through `rho_abi_alloc_obj`), so the shell allocator must ship
    // beside the boundary pair — a build without the door invites a build
    // that cannot run. The param scan reaches through the array-ref rows
    // (the answer side only reads, so a lone `Array[Day]` ANSWER needs no
    // door — the reading legs above pin that law).
    const src =
      DAY +
      "#[export]\npub fn firstHighLone(rows: Array[Day]) -> i32 {\n  rows[0].high\n}\n";
    const result = compile(src, { path: "boundary-in-lone.rho" });
    assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
    assert.ok(
      WebAssembly.Module.exports(new WebAssembly.Module(result.wasm!.slice())).some((e) => e.name === "rho_abi_alloc_obj"),
      "the export set carries the shell allocator the element walk builds through",
    );
    const instance = await instantiateRho(result.wasm!.slice());
    const firstHigh = instance.exports.firstHighLone as (rows: number) => number;
    const builder = makeBuilder(instance);
    const { params: desc } = descriptorsOf(result.wasm!, "firstHighLone");
    assert.equal(desc[0]?.kind, "array-ref", "the parameter row spells array-ref");
    const elem = (desc[0] as Extract<RhoAbiValueType, { kind: "array-ref" }>).elem;
    assert.equal(elem.kind, "struct", "the element edge spells the struct the host builds");
    const rows = [
      { high: 7, low: 2, sky: "sun" },
      { high: 20, low: 9, sky: "cloud" },
    ];
    assert.equal(firstHigh(builder.buildValue(desc[0]!, rows)), 7, "the body read the built tree's first row");
    assert.equal((instance.exports.__rho_live_objects as () => number)(), 0, "the leak law holds");
  });

  it("an async entry over the lone tree ships the door too: the built tree crosses the await machine", async () => {
    // The async face's decomposition rows say the host builds the tree the
    // entry unboxes, so the async entry rides the same param scan — the
    // shell allocator ships for a signature whose composite reaches only
    // through the array-ref rows, and the built tree crosses the await
    // state machine whole (the entry's register holds the host-built
    // pointer; the awaited extern borrows it on the way out).
    const src =
      DAY +
      'extern "host" async fn work(rows: Array[Day]) -> i32;\n' +
      "#[export]\npub async fn totalLone(rows: Array[Day]) -> i32 {\n  let r = await work(rows);\n  match r {\n    Ok(v) => v,\n    Err(_) => 0 - 1,\n  }\n}\n" +
      "fn main() -> i32 { 0 }\n";
    const result = compile(src, { path: "boundary-in-async-lone.rho" });
    assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
    assert.ok(
      WebAssembly.Module.exports(new WebAssembly.Module(result.wasm!.slice())).some((e) => e.name === "rho_abi_alloc_obj"),
      "the async entry's rows arm the shell allocator exactly as the sync scan does",
    );
    const mod = new WebAssembly.Module(result.wasm!.slice());
    const tickets: number[] = [];
    const borrowed: number[] = [];
    const done: { ok: number; value: number }[] = [];
    const host: Record<string, unknown> = {};
    const env: Record<string, unknown> = {};
    for (const imp of WebAssembly.Module.imports(mod)) {
      if (imp.module === "host") {
        host[imp.name] = (...args: unknown[]) => {
          borrowed.push(args[0] as number);
          tickets.push(args[args.length - 1] as number);
          return 0;
        };
      } else if (imp.name.startsWith("rho_async_done$")) {
        env[imp.name] = (_ord: number, _ticket: number, ok: number, value: number) => {
          done.push({ ok, value });
        };
      }
    }
    const instance = await instantiateRho(result.wasm!.slice(), () => {}, () => null, {
      imports: { host, env } as never,
    });
    const builder = makeBuilder(instance);
    const { params: desc } = descriptorsOf(result.wasm!, "totalLone");
    assert.equal(desc[0]?.kind, "array-ref", "the async entry's parameter row spells array-ref");
    const rows = [
      { high: 7, low: 2, sky: "sun" },
      { high: 20, low: 9, sky: "cloud" },
    ];
    (instance.exports.main as () => number)();
    const frame = (instance.exports.totalLone as (rows: number) => number)(builder.buildValue(desc[0]!, rows));
    assert.ok(frame !== 0, "the entry answered a live frame");
    const watch = Object.keys(instance.exports).find((n) => n.startsWith("rho_async_watch$"));
    assert.ok(watch !== undefined, "the watch door ships");
    (instance.exports[watch!] as (frame: number, ordinal: number) => void)(frame, 77);
    // The awaited extern's call carries the borrowed tree's pointer and the
    // machine's own ticket (the resolve's number — the watch's ordinal is
    // the host's bookkeeping, not the ticket).
    assert.equal(tickets.length, 1, "the awaited extern claimed one ticket");
    assert.ok(borrowed[0]! > 0, "the awaited extern received the built tree's pointer");
    assert.deepEqual(done, [], "a pending machine settles nothing");
    const resolve = Object.keys(instance.exports).find((n) => n.startsWith("rho_async_resolve$"));
    assert.ok(resolve !== undefined, "the resolve door ships");
    (instance.exports[resolve!] as (...a: number[]) => void)(tickets[0]!, 1, 29, 0, 0, 0, 0, 0);
    assert.deepEqual(done, [{ ok: 1, value: 29 }], "the machine completed over the built tree and delivered");
    assert.equal((instance.exports.__rho_live_objects as () => number)(), 0, "the leak law holds");
  });

  it("an extern's rows parameter crosses as the boxed twin the host's walk reads", async () => {
    const src =
      DAY +
      'extern "host" fn takeRows(rows: Array[Day]) -> i32;\n' +
      "#[export]\npub fn roundTrip(days: i32) -> i32 {\n  takeRows(build(days))\n}\n";
    const result = compile(src, { path: "boundary-extern.rho" });
    assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
    // The takeRows parameter's own descriptor — the shape the host's walk
    // reads the borrowed tree through (the import section's row).
    const params = importParamsOf(result.wasm!, "takeRows");
    assert.equal(params[0]?.kind, "array-ref", "the extern's parameter row spells array-ref");
    const rowsDesc = params[0] as Extract<RhoAbiValueType, { kind: "array-ref" }>;
    const elemDesc = rowsDesc.elem;
    let seen: unknown[] = [];
    let instance: WebAssembly.Instance | undefined;
    const hostRead = (ptr: number): number => {
      const memory = instance!.exports.memory as WebAssembly.Memory;
      const v = new DataView(memory.buffer);
      const len = v.getUint32(ptr + 12, true);
      const data = v.getUint32(ptr + 20, true);
      for (let i = 0; i < len; i++) {
        const ep = v.getUint32(data + 4 * i, true);
        seen.push(readValue(memory, elemDesc, ep));
      }
      const first = seen[0] as { high: number };
      return first.high;
    };
    instance = await instantiateRho(result.wasm!.slice(), () => {}, () => null, {
      imports: { host: { takeRows: hostRead } },
    });
    assert.deepEqual(seen, [], "the host reads nothing before the call");
    const roundTrip = instance.exports.roundTrip as (days: number) => number;
    assert.equal(roundTrip(2), 12, "the host read the twin's first row and the answer came back");
    assert.deepEqual(seen, [
      { high: 12, low: 0, sky: "sun" },
      { high: 13, low: 1, sky: "sun" },
    ], "the host's array-ref walk read exact rows off the s-family array's twin");
    assert.equal((instance.exports.__rho_live_objects as () => number)(), 0, "the leak law holds");
  });

  it("a tuple element's carrier reads exact: the answer (Array[Day], i32) crosses whole", async () => {
    // The tuple rides the struct law's walk (a tuple is the anonymous
    // positional struct), so its reached element converts like a field's —
    // the twin rebuilt fresh around the boxed rows, the scalar element
    // carried beside it.
    const src =
      DAY +
      "#[export]\npub fn pair(days: i32) -> (Array[Day], i32) {\n  (build(days), days)\n}\n";
    const result = compile(src, { path: "boundary-out-tuple.rho" });
    assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
    const instance = await instantiateRho(result.wasm!.slice());
    const memory = instance.exports.memory as WebAssembly.Memory;
    const { result: row } = descriptorsOf(result.wasm!, "pair");
    assert.equal(row?.kind, "tuple", "the row spells the tuple kind");
    const tupleRow = row as Extract<RhoAbiValueType, { kind: "tuple" }>;
    assert.equal(tupleRow.elems[0]?.value.kind, "array-ref", "the tuple's array edge spells array-ref");
    const pair = instance.exports.pair as (days: number) => number;
    const free = instance.exports.rho_abi_free as (ptr: number) => void;
    const root = pair(2);
    const view = new DataView(memory.buffer);
    assert.deepEqual(
      tupleRow.elems.map((el) =>
        el.value.kind === "scalar" ? view.getInt32(root + el.offset, true) : readValue(memory, el.value, view.getUint32(root + el.offset, true)),
      ),
      [
        [
          { high: 12, low: 0, sky: "sun" },
          { high: 13, low: 1, sky: "sun" },
        ],
        2,
      ],
      "the tuple's rows read exact through the element's word, the scalar beside",
    );
    free(root);
    assert.equal((instance.exports.__rho_live_objects as () => number)(), 0, "the leak law holds");
  });

  it("a library build's doors cross the rows too: the answer and its Option carrier read exact from the JS consumer side", async () => {
    // The link scenario: a `rho build --lib` module exports its doors (the
    // `$name` entries, the same function index the plain exports carry) and
    // the JS consumer binds them raw — exactly what another rho module's
    // link does at instantiate. The repro: the door's Array[Day] answer and
    // its Option carrier must arrive as the boxed word-slot twins the rows
    // spell, never the module's own s-family storage (the pre-fix door read
    // the packed buffer as word slots and the rows came back zeros and
    // empty strings).
    const src =
      DAY +
      "#[export]\npub fn rows(days: i32) -> Array[Day] {\n  build(days)\n}\n" +
      "#[export]\npub fn someRows(days: i32) -> Option[Array[Day]] {\n  Option.Some(build(days))\n}\n";
    const result = compile(src, { path: "boundary-door-out.rho", build: { library: true } });
    assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
    // The library's link record names one door per export, and the door's
    // row in the section spells the boundary signature whole.
    const abi = readRhoAbi(result.wasm!);
    assert.ok(abi?.link, "the library build writes the link record");
    const doorNames = abi!.link!.doors.map((d) => d.name);
    assert.ok(doorNames.includes("$rows") && doorNames.includes("$someRows"), "the doors ship under the $ names");
    const { result: rowsRow } = descriptorsOf(result.wasm!, "$rows");
    assert.equal(rowsRow?.kind, "array-ref", "the door's answer row spells array-ref");
    const { result: someRow } = descriptorsOf(result.wasm!, "$someRows");
    assert.equal(someRow?.kind, "option", "the carrier door's row spells the option kind");
    assert.equal(someRow?.inner.kind, "array-ref", "the carrier's payload edge spells array-ref");
    const instance = await instantiateRho(result.wasm!.slice());
    const memory = instance.exports.memory as WebAssembly.Memory;
    const rows = instance.exports["$rows"] as (days: number) => number;
    const someRows = instance.exports["$someRows"] as (days: number) => number;
    const free = instance.exports.rho_abi_free as (ptr: number) => void;
    const rowsRoot = rows(3);
    assert.deepEqual(
      readAnswer(memory, rowsRow, rowsRoot),
      [
        { high: 12, low: 0, sky: "sun" },
        { high: 13, low: 1, sky: "sun" },
        { high: 14, low: 2, sky: "sun" },
      ],
      "the door's rows read exact off the boxed twin",
    );
    free(rowsRoot);
    const someRoot = someRows(2);
    assert.deepEqual(
      readAnswer(memory, someRow, someRoot),
      [
        { high: 12, low: 0, sky: "sun" },
        { high: 13, low: 1, sky: "sun" },
      ],
      "the carrier door's payload reads exact through the word slots",
    );
    free(someRoot);
    assert.equal((instance.exports.__rho_live_objects as () => number)(), 0, "the leak law holds");
  });

  it("a door taking an Array[Day] unboxes the host-built tree: the body's s-family read answers exact", async () => {
    // The link scenario's inbound half: the consumer (here the JS builder,
    // the same object law the runtime's walk spells) hands the door a
    // host-built array-ref tree; the door's body reads its own s-family
    // storage, so the entry unboxes the twin into it. The pre-fix door
    // read the word slots as packed member words and the answer was
    // garbage.
    const src =
      DAY +
      "#[export]\npub fn firstHigh(rows: Array[Day]) -> i32 {\n  rows[0].high\n}\n" +
      // The link face's other doors pull the composite shell allocator
      // (`rho_abi_alloc_obj`) into the export set — the builder's door —
      // the way a real dependency's surface carries doors of several
      // shapes side by side.
      "#[export]\npub fn someFirstHigh(rows: Option[Array[Day]]) -> i32 {\n  match rows {\n    Some(t) => t[0].high,\n    None => -3,\n  }\n}\n";
    const result = compile(src, { path: "boundary-door-in.rho", build: { library: true } });
    assert.equal(result.ok, true, `compile failed: ${JSON.stringify(result.diagnostics, null, 2)}`);
    const abi = readRhoAbi(result.wasm!);
    assert.ok(abi?.link?.doors.some((d) => d.name === "$firstHigh"), "the door ships under the $ name");
    const { params: desc } = descriptorsOf(result.wasm!, "$firstHigh");
    assert.equal(desc[0]?.kind, "array-ref", "the door's parameter row spells array-ref");
    const instance = await instantiateRho(result.wasm!.slice());
    const firstHigh = instance.exports["$firstHigh"] as (rows: number) => number;
    const someFirstHigh = instance.exports["$someFirstHigh"] as (rows: number) => number;
    const builder = makeBuilder(instance);
    const { params: optDesc } = descriptorsOf(result.wasm!, "$someFirstHigh");
    assert.equal(optDesc[0]?.kind, "option", "the Option door's parameter row spells the option kind");
    const rows = [
      { high: 7, low: 2, sky: "sun" },
      { high: 20, low: 9, sky: "cloud" },
    ];
    assert.equal(firstHigh(builder.buildValue(desc[0]!, rows)), 7, "the door's body read the unboxed twin's first row");
    assert.equal(someFirstHigh(builder.buildValue(optDesc[0]!, rows)), 7, "the Some arm read the unboxed twin through the door");
    assert.equal(someFirstHigh(builder.buildValue(optDesc[0]!, null)), -3, "the None arm answers its own arm through the door");
    assert.equal((instance.exports.__rho_live_objects as () => number)(), 0, "the leak law holds");
  });

  it("a table whose values reach the unboxed arrays refuses with the cure named", async () => {
    const src =
      DAY +
      "#[export]\npub fn table(days: i32) -> Map[i32, Array[Day]] {\n  Map.new()\n}\n";
    const result = compile(src, { path: "boundary-table-refusal.rho" });
    assert.equal(result.ok, false, "the table edge refuses");
    const text = JSON.stringify(result.diagnostics);
    assert.match(text, /Map or Set whose values reach an Array over a struct/, "the refusal names the table edge");
    assert.match(text, /E0236/, "the export restriction's own code");
    assert.match(text, /gather the rows as an Array of structs/, "the cure is named");
  });

  it("an extern carrying the same table edge refuses with E0237", async () => {
    const src =
      DAY +
      'extern "host" fn takeTable(t: Map[i32, Array[Day]]) -> i32;\n' +
      "fn main() -> i32 {\n  0\n}\n";
    const result = compile(src, { path: "boundary-table-extern-refusal.rho" });
    assert.equal(result.ok, false, "the extern's table edge refuses");
    const text = JSON.stringify(result.diagnostics);
    assert.match(text, /E0237/, "the extern restriction's own code");
    assert.match(text, /Map or Set whose values reach an Array over a struct/, "the refusal names the table edge");
  });
});
