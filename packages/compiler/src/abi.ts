/**
 * The `rho_abi` custom section's READER — the one walker the law allows in
 * the tree: every consumer that walks a section
 * (the host loader, the feature probes, the declarations, the glue, the
 * vite plugin, the CLI gate, `abi.json`) imports this and nothing else
 * hand-parses the payload.
 *
 * The format it implements is the record grammar of spec/abi.md chapter 2:
 * an 8-byte fixed prologue with no LEB — `[u16 abiMajor][u16 abiMinor]
 * [u16 coreMajor][u16 coreMinor]`, little-endian — so a host that only
 * wants the identity compares two u16s and parses nothing; then a sequence
 * of length-prefixed records `[u8 kind | bit7 must-understand][u32 byte
 * length][payload]` in a fixed order. A reader skips an unknown record
 * whose must-understand bit is clear, refuses one whose bit is set naming
 * the record number, refuses a duplicate or a missing required record, and
 * every record's payload must be consumed exactly. The records carry what
 * the pre-grammar layout carried (same fields, same meaning — only the
 * shape moved): the identity (compiler version string; the build id rides
 * beside it, empty when the build recorded none), the module's wasm feature
 * set, the module's capability set, the TYPE POOL — the module's concrete
 * types as a DAG of nodes (node id = index; a by-value edge references
 * only smaller ids, so a cycle refuses in O(1); a handle edge goes through
 * a `type-ref` VALUE and may close a cycle; one node per monomorphization,
 * keyed by the structural hash of the node's canonical encoding), the
 * exported-type list (the `#[export]`-annotated types' pool ids), then the
 * export and import tables with their boundary signatures.
 *
 * A composite value no longer recurses inline inside a signature: the
 * signature carries a `type-ref` VALUE naming a pool node, and this reader
 * materializes the node's shape record back into the tree the decoded
 * surface has always exposed (`RhoAbiValueType`), so the declaration
 * generators, the glue and `abi.json` read the same shapes as before. A
 * pool node whose kind this reader does not know is skipped (its byte
 * length makes it skippable) and every export whose signature reaches it
 * is marked uncallable — naming the kind and its feature name — never the
 * module. A `type-ref` edge that closes a cycle materializes as the
 * `{kind: "type-ref"}` leaf (a cyclic shape has no finite descriptor
 * literal) and marks its export uncallable the same way.
 *
 * The reader never throws and keeps the `undefined` contract every caller
 * has today: a module without the section, with a truncated or otherwise
 * malformed one, or naming an `abiMajor` this reader does not implement
 * comes back as undefined. The refusal REASON — the spec's refusals name
 * their numbers and their fix — is reported through the optional
 * `refuse` callback (host.ts's loader and the CLI gate pass one to build
 * the loud error; nobody else needs it).
 *
 * Zero Node-only dependencies for browser compatibility.
 */

import type { ParamDefault, RhoType } from "./types.js";
import { alignTo, TYPE_TAG_OFFSET, valueStructMembers } from "./types.js";
import { FLAT_SLOT_BUDGET } from "./canonical.js";

/**
 * The section's ABI version pair — `abiMajor.abiMinor` — as this compiler
 * writes and reads it. The numbering restarted at 1.0 when the section
 * gained its record grammar (the pre-grammar counter's 1..8 are history):
 * an ADDITION to the section bumps `RHO_ABI_MINOR` and never refuses at
 * run time (the unknown records ride their must-understand bits); a BREAK
 * — the prologue, the record header, the meaning of a known kind — bumps
 * `RHO_ABI_MAJOR` and refuses at load, naming both numbers and the fix.
 * The additions so far: 1.1 the panic-hook and variadic-exports records,
 * 1.2 the VALUE-kind alphabet's growth (the tuple and the table-backed
 * collections), 1.3 the link and core records — the writers slice 3's
 * landing put behind every `rho build --lib` module (the grammar had
 * reserved the numbers; the writers' landing is the addition that rides
 * the minor), 1.4 the `fn` VALUE kind — a closure crossing out to the
 * host as its registration pair (the boundary thunk's table slot plus the
 * environment pointer), with the `rho_invoke` / `rho_js_release`
 * specification exports beside it, 1.5 the `handle` VALUE kind (the
 * handle face's receiver edge), 1.6 the alphabet's next growth, the
 * `array-packed` kind (edge 22), the packed-element array an
 * `Array[S]` over a `#[repr(packed)]` struct crosses OUT through
 * (item 130), 1.7 the docs record (the exports' attached `///`
 * runs — the carriage to the `.d.ts` as JSDoc), the worker-exports
 * record (the `#[export(worker)]` marks) — declaration polish's
 * additions — and the `extern-handle` VALUE kind (code 23 — the
 * `extern "ns" type/class` declarations' opaque host-object
 * references, the `rho.js_release` import the drop walk fires) — 1.8
 * the async face's records (the async-exports ordinals — the exported
 * async fn's `rho_async_watch` / `rho_async_done` pair — and the
 * async-imports ordinals — the async extern's `rho_async_resolve`
 * export, kinds 15 and 16) — and 1.9 the `dynamic` VALUE kind (code
 * 24 — the builtin `dynamic` type, a JavaScript value held opaque;
 * item 132). The numbering law is frozen at spec/abi.md's chapter 1.
 */
export const RHO_ABI_MAJOR = 1;
export const RHO_ABI_MINOR = 9;

/**
 * The record kinds, in the fixed order the emitter writes them (the byte
 * identity law). A kind's bit 7 is the must-understand bit; every kind the
 * emitter writes today carries it set. 9 (link) and 10 (core) write with
 * `--lib` builds since the link landing (abi 1.3); 8 (layouts) stays an
 * assigned number whose writer lands with the layout slices — the grammar
 * reserved the number so that landing rides a minor, never a renumber.
 * 11 (the panic hook's flag) is the one kind written with a CLEAR
 * bit: it is an annotation a 1.0 host may skip (the trap path's own bytes
 * are major-law, and a host that never learns the flag loses nothing it
 * could act on), so a 1.0 reader skips it and a 1.1 reader reads it.
 */
export const ABI_RECORD = {
  /** Compiler version string + the build id (empty when none). */
  identity: 1,
  /** The module's wasm feature tiers (features.ts's canonical order). */
  features: 2,
  /** The module's capability set (capabilities.ts's canonical order). */
  capabilities: 3,
  /** The type pool: the module's concrete types as a DAG of nodes. */
  types: 4,
  /** The `#[export]`-annotated types, as pool node ids. */
  exportedTypes: 5,
  /** The export table with boundary signatures. */
  exports: 6,
  /** The import table (the reachable externs) with boundary signatures. */
  imports: 7,
  /** The panic hook's flag: one byte, 1 when the build registers a hook. */
  panicHook: 11,
  // 8 layouts — assigned to the layout slices (spec/abi.md's grammar
  // chapter); the link (9) and core (10) records carry the link slices'
  // surface, below.
  /**
   * The variadic exports' names — the exports whose last parameter is a
   * variadic rest (`rest: T...`). Optional: the producer writes the record
   * only when the list is non-empty, with a CLEAR must-understand bit, so a
   * reader that does not know it skips the payload by the record's own
   * length (the forward-compatibility law) and a module that exports no
   * variadic function stays byte-identical to a build that knows none. The
   * kind sits beside the panic hook's flag record (11) — the two optional
   * records are the grammar's additions at this minor.
   */
  variadicExports: 12,
  /**
   * The docs record (declaration polish): the exports whose declarations
   * carry an attached `///` doc run — a u32 count, then that many (export
   * name, run) rows, the run one `\n`-joined string. Optional: written with
   * a CLEAR must-understand bit and only when the list is non-empty, so an
   * undocumented module stays byte-identical and a reader that does not
   * know the record skips it whole (the forward-compatibility law). The
   * consumer's declaration generator renders the run as JSDoc.
   */
  docs: 13,
  /**
   * The worker-exports record (declaration polish): the exports marked
   * `#[export(worker)]` — a u32 count, then that many export NAMES. The
   * mark is the glue's law: the export's wrapper answers a `Promise`, the
   * call running on a worker instance of the same module, the result
   * crossing by value. Optional: written with a CLEAR must-understand bit
   * and only when the list is non-empty.
   */
  workerExports: 14,
  /**
   * The async exports' ordinals: one row per EXPORTED async fn — the export's
   * JS-facing name (the exports record's own row, whose result edge the
   * Promise's type reads) and the ordinal keying the module's
   * `rho_async_done` import and the `rho_async_watch$<ordinal>` plumbing
   * export. Written with a CLEAR must-understand bit (the variadic record's
   * forward-compatibility law): a reader that does not know it skips by the
   * record's own length, and a module with no exported async fn stays
   * byte-identical to a build that knows none.
   */
  asyncExports: 15,
  /**
   * The async externs' resolve ordinals: one row per DECLARED async extern
   * — the (module, field) pair the import section spells and the ordinal
   * naming the module's `rho_async_resolve$<ordinal>` export (whose
   * boundary signature spells the delivered Result). Written with a CLEAR
   * must-understand bit (the async-exports record's forward-compatibility
   * law): a reader that does not know it skips by the record's own length,
   * and a module with no async extern stays byte-identical to a build that
   * knows none.
   */
  asyncImports: 16,
  /**
   * The link record (the link slices' `$name` doors): a library build's
   * cross-module surface — the doors keyed by signature content hash, the
   * per-function callee and segment lists the consumer's link prunes from,
   * and the type registry rows. Written with the must-understand bit,
   * after the import record, only when the build is a library.
   */
  link: 9,
  /**
   * The core record (the link slices' core negotiation): the rho.core
   * registry names a dynamic module imports. Written with the
   * must-understand bit, after the link record, only when the build is a
   * library.
   */
  core: 10,
} as const;

/** The must-understand bit of a record kind byte. */
export const ABI_RECORD_MUST_UNDERSTAND = 0x80;

/**
 * The boundary value kinds the `rho_abi` section records, with the one-byte
 * codes the payload spells them in. `scalar` is a wasm-native value whose rho
 * prim name rides the payload; `string`, `bytes` and `array-byte` are the
 * heap-backed kinds that cross the boundary as a pointer/length pair with the
 * `rho_abi_alloc`/`rho_abi_free` ownership contract (see wasm/emit.ts);
 * `struct`, `enum`, `option` and `result` are the composite
 * kinds — heap objects like the buffer kinds, one pointer at the wasm level,
 * whose section payload spells the shape (fields/variants/inner values with
 * their absolute offsets) a host needs to build and read them through the
 * `rho_abi_alloc_obj`/`rho_abi_free` pair. The typed scalar arrays 8..13
 * (`array-i32` .. `array-char`) are heap-backed kinds on the same
 * pointer/length contract as the byte kinds: the element type rides the
 * code, the payload carries nothing, and the alloc protocol derives the
 * object's slot width and runtime type tag from it (see wasm/abiwrappers.ts).
 */
export const ABI_VALUE_KIND_CODES = {
  scalar: 0,
  string: 1,
  bytes: 2,
  "array-byte": 3,
  struct: 4,
  enum: 5,
  option: 6,
  result: 7,
  "array-i32": 8,
  "array-i64": 9,
  "array-f32": 10,
  "array-f64": 11,
  "array-bool": 12,
  "array-char": 13,
  /**
   * A reference to a type-pool node (the payload is the node's u32 id). On
   * the WIRE this is how a composite value appears inside a signature (the
   * pool node carries the shape) and how a pool node's handle edge closes a
   * cycle (the node itself carries the shape on the current path). The
   * decoded surface materializes DAG references back into shape trees; an
   * edge that closes a cycle stays a `type-ref` leaf, and its export is
   * uncallable — a cyclic shape has no finite descriptor literal. The
   * kind's feature name is `handle` (the ownership attribute the later
   * slice assigns to by-handle positions), so a refusal over it says
   * "needs `handle`".
   */
  "type-ref": 14,
  /**
   * A TUPLE — the anonymous positional struct `(T0, T1, ...)`. The payload
   * spells `size:u32, tag:u32, count:u32, (offset:u32 EDGE)^count`: the same
   * object law a struct carries (one heap object, `rho_abi_alloc_obj` shell,
   * elements at their recorded absolute offsets from the object start), with
   * POSITIONAL elements — JavaScript maps it to the fixed-length array
   * `[T0, T1, ...]`, never to an object keyed "0", "1". The kind took the
   * last code of the grammar's assigned band (0..15); the kinds below it took
   * theirs from the reserved band (16..127), the record grammar's addition
   * range — every one an additive minor rise (this batch rides 1.2), an older
   * reader refusing the edge code by name because an unframed edge cannot be
   * skipped.
   */
  tuple: 15,
  /**
   * `Array[string]` — the heap-element array whose elements are string
   * objects: the existing 24-byte array object (len +12, cap +16, indirect
   * data pointer +20) over 4-byte pointer slots, element i at `data + 4*i`.
   * JavaScript maps it to `string[]`, deep-copied element by element — no
   * typed-array view exists for it (the copy law).
   */
  "array-string": 16,
  /**
   * `Array[T]` over an exported composite element (a heap struct or tuple —
   * the class face's element type). The payload is ONE EDGE, the element
   * type (a `type-ref` into the pool for a named struct, or an inline
   * `tuple`). JavaScript maps it to the element's own array, converted
   * element by element under the same copy law.
   */
  "array-ref": 17,
  /**
   * `Map[K, V]` — the module's own hash-table object (the 40-byte layout of
   * chapter 3: len +12, cap +16, slot array +20, used +24, slot byte size
   * +28, modification counter +32, control-byte array +36; each slot a
   * control word, an 8-byte key, a value word — 16-byte slots, or 24 for an
   * i64/f64 value). The payload is TWO EDGEs, the key type then the value
   * type. JavaScript maps it to a `Map`: a RESULT walks the table's live
   * slots in slot order (hash-table order, deliberately unspecified — the
   * same order rho's own iteration answers), a PARAMETER builds the table
   * through the module's `rho_abi_table_new`/`rho_abi_table_insert` doors,
   * the module's own insert law hashing and probing.
   */
  map: 18,
  /**
   * `Set[T]` — the same table object under a set tag, elements where a map's
   * keys live. The payload is ONE EDGE, the element type (the key law).
   * JavaScript maps it to a `Set` under the same walk/build law as `map`.
   */
  set: 19,
  /**
  /**
   * An `fn` value — a closure crossing OUT to the host. The wasm wire rides
   * TWO i32 slots at the signature position: the boundary thunk's funcref
   *-table slot (the uniform `(env, args) -> i32` trampoline one per fn
   * signature, `rho_invoke` dispatches through) and the closure object
   * pointer (the environment the trampoline reads its captures from). The
   * payload spells the closure's own boundary signature — the packed
   * invoke-area slots and the result slot — so a host lays arguments out
   * and reads the answer back through the same record. A module-side
   * registration table holds the environment alive until the host calls
   * `rho_js_release` on it; the payload is self-delimiting (a slot count,
   * then offset/edge pairs, then the optional result) so any reader can
   * skip it. JavaScript maps it to a callable (the generated glue and the
   * convenience layer build one over `rho_invoke`); the callable carries a
   * `release()` and rides a `FinalizationRegistry` as the fallback.
   */
  fn: 20,
  /**
   * A HANDLE — an exported struct's instance crossing at a position the
   * handle face spells (item 81's handle wave): the type's `pub` inherent
   * methods' `self` parameter. The wasm wire rides ONE i32 slot — the live
   * object's pointer, exactly the composite law's pointer — but the
   * ownership is the held-longer class: the host class instance keeps the
   * pointer across calls and releases it once (the handle surface's
   * `rho_release` door, the same one-release law `rho_abi_free` serves the
   * value face), so a handle parameter is BORROWED by the callee — the body
   * never drops it, never copies it, and the glue forwards the instance's
   * own pointer after checking the instance and the type. The payload is
   * ONE EDGE — the referenced struct's pool node — and, alone among the
   * edges, it may reference ANY id: a handle position may close a shape
   * cycle (the DAG law's handle spelling), because the receiver never
   * builds the shape from the edge (it holds the object already). 1.5's
   * addition (the minor rides from 1.4), refused by name on an older
   * reader.
   */
  handle: 21,
  /**
   * `Array[T]` over a `#[repr(packed)]` struct — the item-130 storage law:
   * the module's own inline group array whose elements sit at the PACKED
   * byte stride (element i at `data + i * size`, bytes little-endian, no
   * padding — exactly the field-by-field encoding). The payload is ONE
   * u32, the element's packed byte size (the array's element stride —
   * `sizeOf(T)`; a 1,000-entry `Array[Vertex]` at 12 bytes each is a
   * 12,000-byte buffer). JavaScript maps it to a `Uint8Array` of
   * `len * size` bytes, copied out — the buffer the GPU upload path hands
   * to a host with no serialization. The kind crosses OUT only (a result,
   * or an extern parameter riding the same direction): the boundary has no
   * door that builds the module's packed-element array shape, so a
   * parameter position refuses naming the cure (`Bytes` in, elements
   * written through the module's own calls). 1.6's addition (the minor
   * rides from 1.5 — the `fn` and `handle` kinds took edges 20 and 21),
   * refused by name on an older reader.
   */
  "array-packed": 22,
  /**
   * An EXTERN HANDLE — an opaque host-object reference, the
   * `extern "ns" type/class Name` declarations (item 80's opaque
   * references). The wasm wire rides ONE i32 slot at the signature
   * position: the module-side handle object's pointer,
   * `[RC header][namespace][id]` (the host's object-table id at +16, the
   * section's namespace rank at +12). The host keeps the JS object alive
   * in its table for exactly as long as some module-side reference exists
   * — one `rho.js_release(id)` per object death, the import the drop walk
   * fires — so a host GC sees the object exactly as long as rho does. The
   * payload spells the namespace and the declared name (both
   * length-prefixed) plus the object's runtime type tag and the
   * namespace's rank, self-delimiting like the fn kind: signature
   * position only, never a pool node. Distinct from the handle face's
   * code 21 — that kind's payload is a pool-node edge into this module's
   * own type pool, a shape this record has no need to name (the object
   * lives on the host side). 1.7's addition (the minor rides from 1.6 —
   * master's `fn`, `handle` and `array-packed` kinds took edges 20..22
   * while this lane was in flight), refused by name on an older reader.
   */
  "extern-handle": 23,
  /**
   * A DYNAMIC — the builtin `dynamic` type (item 132): a JavaScript value
   * held opaque. The wasm wire rides ONE i32 slot — the module-side handle
   * object's pointer, the extern-handle object's exact shape
   * (`[RC header][ns][id]`, the host's object-table id at +16) — but no
   * declaration stands behind the position: the value is any host value
   * (an object, an array, a function, a primitive), the doors it carries
   * are the synthesized `dynamic.get/set/call/index/as/has` imports the
   * host's dynamic bridge serves, and `rho.js_release` fires on the drop
   * exactly like the extern-handle's. The payload spells the object's
   * runtime type tag and the namespace (`js`, length-prefixed) plus its
   * table rank, self-delimiting like the extern-handle kind: signature
   * position only, never a pool node. 1.8's addition, refused by name on
   * an older reader.
   */
  dynamic: 24,
} as const;

/** One boundary value kind, by its section spelling. */
export type RhoAbiValueKind = keyof typeof ABI_VALUE_KIND_CODES;

/** One field of a `struct` boundary value, as the section records it. */
export interface RhoAbiStructField {
  /** The field's name, as the struct declares it. */
  name: string;
  /** The field's absolute byte offset from the object start (fields begin at +12). */
  offset: number;
  /** The field's boundary value (scalars ride inline; heap kinds ride a pointer). */
  value: RhoAbiValueType;
}

/** One variant of an `enum` boundary value, as the section records it. */
export interface RhoAbiEnumVariant {
  /** The variant's name, as the enum declares it. */
  name: string;
  /**
   * The payload slots, in declaration order, each with its absolute byte
   * offset from the object start (slots begin at +12; the variant itself
   * rides the type-tag word's high half — the +8 word reads
   * `tag | (variant << 16)`). Empty for a payload-less variant.
   */
  payloads: { offset: number; value: RhoAbiValueType }[];
}

/** One value in an export's boundary signature, as the section records it. */
export type RhoAbiValueType =
  | {
      /** A wasm-native scalar. */
      kind: "scalar";
      /** The rho prim name (`"i32"`, `"byte"`, ...). */
      name?: string;
    }
  | { kind: "string" }
  | { kind: "bytes" }
  | { kind: "array-byte" }
  | { kind: "array-i32" }
  | { kind: "array-i64" }
  | { kind: "array-f32" }
  | { kind: "array-f64" }
  | { kind: "array-bool" }
  | { kind: "array-char" }
  | {
      kind: "struct";
      /** The struct's declared name (a monomorphized generic keeps its mangled key). */
      name: string;
      /** The object's total size in bytes (the `rho_abi_alloc_obj` size argument). */
      size: number;
      /** The object's runtime type tag (the `rho_abi_alloc_obj` tag argument). */
      tag: number;
      fields: RhoAbiStructField[];
    }
  | {
      kind: "enum";
      /** The enum's declared name (a monomorphized generic keeps its mangled key). */
      name: string;
      size: number;
      /** The enum's base runtime type tag (the low half of the +8 word). */
      tag: number;
      /** The variants in declaration order; a variant's tag is its index here. */
      variants: RhoAbiEnumVariant[];
    }
  | {
      kind: "option";
      size: number;
      /** The base runtime type tag (Some = the tag itself, None = tag | (1 << 16)). */
      tag: number;
      /**
       * The `Some` payload slot's absolute byte offset from the object start
       * (+12 for a 4-byte inner; an 8-byte inner keeps its natural alignment
       * at +16). Recorded, never recomputed — the section's own law.
       */
      offset: number;
      /** The `Some` payload's value; `None` carries none (and reads as `null`). */
      inner: RhoAbiValueType;
    }
  | {
      kind: "result";
      size: number;
      /** The base runtime type tag (Ok = the tag itself, Err = tag | (1 << 16)). */
      tag: number;
      /** The `Ok` payload slot's absolute byte offset (variant 0's first slot). */
      okOffset: number;
      /** The `Err` payload slot's absolute byte offset (variant 1's first slot). */
      errOffset: number;
      /** The `Ok` payload's value (variant tag 0). */
      ok: RhoAbiValueType;
      /** The `Err` payload's value (variant tag 1). */
      err: RhoAbiValueType;
    }
  | {
      kind: "type-ref";
      /** The referenced type-pool node's id (its index in the pool). */
      node: number;
    }
  | {
      /** A tuple: the anonymous positional struct `(T0, T1, ...)`. */
      kind: "tuple";
      /** The canonical spelling (`"(i32, string)"`) — the TypeError phrase's noun. */
      name: string;
      /** The object's total size in bytes (the `rho_abi_alloc_obj` size argument). */
      size: number;
      /** The object's runtime type tag (the `rho_abi_alloc_obj` tag argument). */
      tag: number;
      /**
       * The elements in positional order (field `"0"`, `"1`, ...), each with
       * its absolute byte offset from the object start — the struct layout
       * law's recorded offsets, never re-derived.
       */
      elems: { offset: number; value: RhoAbiValueType }[];
    }
  | { kind: "array-string" }
  | {
      /**
       * `Array[T]` over a `#[repr(packed)]` struct — the packed-element
       * group array, element i at `data + i * size` bytes. `size` is the
       * element's packed byte size (the stride, `sizeOf(T)`); the bytes
       * are the field-by-field packed encoding, little-endian.
       */
      kind: "array-packed";
      /** The element's packed byte size — the array's element stride in bytes. */
      size: number;
    }
  | {
      /** `Array[T]` over an exported composite element (a struct or tuple). */
      kind: "array-ref";
      /** The element type: a pool `type-ref`, or an inline `tuple`. */
      elem: RhoAbiValueType;
    }
  | {
      /** `Map[K, V]` — the module's own table object, walked or built element by element. */
      kind: "map";
      /** The key type — the key kinds the table row spells (scalars, string, Bytes). */
      key: RhoAbiValueType;
      /** The value type — any boundary value, recursively. */
      value: RhoAbiValueType;
    }
  | {
      /** `Set[T]` — the set tags' table object, elements per the key law. */
      kind: "set";
      /** The element type — the key kinds the table row spells. */
      elem: RhoAbiValueType;
    }
  | {
      /**
       * An `fn` value — a closure crossing out to the host. The wasm wire
       * rides two i32 slots (the boundary thunk's table slot, then the
       * closure object pointer); this record spells the closure's boundary
       * signature so a host packs `rho_invoke`'s argument area and decodes
       * its answer. The slots carry the INVOKE SET only (the scalars,
       * `string`, `Bytes`, `Array[byte]` and the typed scalar arrays — the
       * kinds a host builds and reads through `rho_abi_alloc` alone); the
       * offsets are absolute into the module's invoke area, recorded, never
       * re-derived.
       */
      kind: "fn";
      /**
       * The invoke area's absolute address in the module's linear memory —
       * the boundary region's first 512 bytes (the fixed block every fn
       * kind of the module shares). The host writes the packed arguments
       * there and reads the answer back through the recorded offsets.
       */
      area: number;
      /** The parameters' invoke-area slots, in declaration order. */
      slots: { offset: number; value: RhoAbiValueType }[];
      /** The result's value; absent for a unit result. */
      result?: RhoAbiValueType;
      /** The result slot's absolute offset into the invoke area (with `result`). */
      resultOffset?: number;
    }
  | {
      /**
       * A HANDLE position (item 81's handle face): the live instance of the
       * referenced struct crossing as the pointer its class holds. The
       * inner value is the referenced struct's shape (a materialized
       * `struct` tree); before resolution — and, alone among the edges,
       * legitimately forever, when the handle closes a shape cycle — it
       * stays the `type-ref` leaf. JavaScript maps it to the struct's own
       * handle class: a parameter accepts the class instance (refusing a
       * plain object and a disposed instance by name) and forwards its
       * pointer; a result wraps the returned pointer live.
       */
      kind: "handle";
      type: RhoAbiValueType;
    }
  | {
      /**
       * An EXTERN HANDLE position (the `extern "ns" type/class`
       * declarations, item 80's opaque references). The wire is ONE i32 —
       * the module-side handle object's pointer; the host's id sits at
       * +16, the namespace rank at +12. The record carries what a host
       * needs to materialize the object (`rho_abi_alloc_obj(size, tag)`,
       * then the two words) and to name the shape in its refusals.
       */
      kind: "extern-handle";
      /** The object's byte size (always 20: header 16 + namespace + id). */
      size: number;
      /** The object's runtime type tag (the `rho_abi_alloc_obj` tag argument). */
      tag: number;
      /** The declaration's namespace, exactly as written. */
      ns: string;
      /** The namespace's rank in the section's namespace table. */
      nsIndex: number;
      /** The declared type name (the refusals' noun). */
      name: string;
    }
  | {
      /**
       * A DYNAMIC position (the builtin `dynamic` type, item 132). The wire
       * is ONE i32 — the module-side handle object's pointer, the
       * extern-handle shape (`rho_abi_alloc_obj(size, tag)`, the id at +16,
       * the namespace rank at +12); no declaration stands behind the
       * position, and the doors are the synthesized `dynamic.*` imports.
       */
      kind: "dynamic";
      /** The object's byte size (always 20: header 16 + namespace + id). */
      size: number;
      /** The object's runtime type tag (the `rho_abi_alloc_obj` tag argument). */
      tag: number;
      /** The namespace, fixed `js` (the dynamic bridge's import namespace). */
      ns: string;
      /** The namespace's rank in the section's namespace table. */
      nsIndex: number;
    };

/** The object-shaped kinds, which carry a size and a runtime type tag. */
export type RhoAbiObjectKind = "struct" | "enum" | "option" | "result" | "tuple";

/**
 * The typed scalar-array kinds (`Array[T]` of a boundary scalar beyond
 * `byte`): element type `i32`, `i64`, `f32`, `f64`, `bool` or `char`. Each
 * crosses by copy over the same `rho_abi_alloc`/`rho_abi_free` pointer
 * protocol the byte kinds live by — the element type rides the kind code
 * itself, which tells the allocator the object's slot width (4-byte word
 * slots for `i32`/`f32`/`bool`/`char`, 8-byte slots for `i64`/`f64`, all
 * under the shared scalar-array tag) and the glue the JS element law.
 */
export type RhoAbiArrayKind = "array-i32" | "array-i64" | "array-f32" | "array-f64" | "array-bool" | "array-char";

/**
 * The element-walking kinds (`Array[string]`, `Array[T]` over an exported
 * composite, `Map[K, V]`, `Set[T]`): each crosses as the heap collection it
 * already is, converted element by element under the copy law — a deep copy
 * on the way out, a fully validated build on the way in (every element
 * checked before anything crosses, errors naming the element), and no view
 * in either direction (a string array, a table and a struct array have no
 * typed-array class to alias them).
 */
export type RhoAbiCollectionKind = "array-string" | "array-ref" | "map" | "set";

/** True when the value is one of the object-shaped composite kinds. */
export function isObjectValue(value: RhoAbiValueType): value is Extract<RhoAbiValueType, { kind: RhoAbiObjectKind }> {
  return (
    value.kind === "struct" ||
    value.kind === "enum" ||
    value.kind === "option" ||
    value.kind === "result" ||
    value.kind === "tuple"
  );
}

/** True when the value is one of the element-walking collection kinds. */
export function isCollectionValue(value: RhoAbiValueType): value is Extract<RhoAbiValueType, { kind: RhoAbiCollectionKind }> {
  return value.kind === "array-string" || value.kind === "array-ref" || value.kind === "map" || value.kind === "set";
}

/** True when the value is a typed scalar-array kind (`Array[i32]`, ...). */
export function isArrayValue(value: RhoAbiValueType): value is Extract<RhoAbiValueType, { kind: RhoAbiArrayKind }> {
  return (
    value.kind === "array-i32" ||
    value.kind === "array-i64" ||
    value.kind === "array-f32" ||
    value.kind === "array-f64" ||
    value.kind === "array-bool" ||
    value.kind === "array-char"
  );
}

/**
 * Whether the resolved boundary value reaches an `array-packed` kind
 * anywhere (a signature position, a composite field, a payload slot): the
 * direction law's scan. The packed-element array crosses OUT only — the
 * boundary has no door that builds the module's packed-element array shape
 * — so a position the host must BUILD (an export's parameter tree, an
 * extern's result) refuses naming the cure; a position the host only reads
 * (an export's result tree, an extern's parameter tree) carries it.
 */
export function valueReachesPackedArray(value: RhoAbiValueType): boolean {
  switch (value.kind) {
    case "array-packed":
      return true;
    case "struct":
      return value.fields.some((f) => valueReachesPackedArray(f.value));
    case "tuple":
      return value.elems.some((e) => valueReachesPackedArray(e.value));
    case "enum":
      return value.variants.some((v) => v.payloads.some((p) => valueReachesPackedArray(p.value)));
    case "option":
      return valueReachesPackedArray(value.inner);
    case "result":
      return valueReachesPackedArray(value.ok) || valueReachesPackedArray(value.err);
    case "array-ref":
      return valueReachesPackedArray(value.elem);
    case "map":
      return valueReachesPackedArray(value.key) || valueReachesPackedArray(value.value);
    case "set":
      return valueReachesPackedArray(value.elem);
    default:
      return false;
  }
}

/** One export the `rho_abi` section records, with its boundary signature. */
export interface RhoAbiExport {
  /** The wasm export's name. */
  name: string;
  /** `"fn"` for functions, `"memory"` for the module's linear memory, `"global"` for a runtime global (the core provider's surface), `"table"` for the optional externs' dispatch table — `rho_optional`, no signature row. */
  kind: "fn" | "memory" | "global" | "table";
  /** The parameters' boundary values, in order. */
  params: RhoAbiValueType[];
  /**
   * Present only when the export is UNCALLABLE for this reader: the reason,
   * naming the boundary value kind and its feature name. An uncallable
   * export's signature rows read empty (no params, no result) — the module
   * loads and every other export stays callable; the caller that would call
   * this one refuses with this string. Today's producer never writes it
   * (every kind it writes is known here); it fires for a future minor's
   * unknown pool kinds and for cyclic handle shapes.
   */
  uncallable?: string;
  /**
   * The parameters' source names, in the same order as `params` (v2): the
   * rho source's parameter identifier, or `""` when the producer recorded
   * none (the compiler's own plumbing entries, or a hand-built section).
   * A declaration generator falls back to the positional `argN` spelling
   * for an empty name.
   */
  paramNames: string[];
  /**
   * The parameters' trailing defaults (v4), parallel to `params`: the row
   * for a defaulted trailing parameter carries its folded constant VALUE
   * (scalar or string) — what the parameter fills at the call sites that
   * omit it; the rho source's call sites inline the default EXPRESSION, and
   * the generated glue fills an omitted JS argument with this spelled
   * value. A required parameter's row is undefined. Present (non-empty)
   * only when at least one parameter carries a default; the import table
   * never carries defaults, an extern refuses them.
   */
  paramDefaults?: (ParamDefault | undefined)[];
  /** The result's boundary value; absent for a unit result. */
  result?: RhoAbiValueType;
  /**
   * The export's attached `///` doc run (the docs record, abi 1.7), one
   * `\n`-joined string; absent when the declaration carries none. A
   * declaration generator renders it as JSDoc above the export's row, so
   * the host's hover reads the author's words.
   */
  doc?: string;
  /**
   * True for a `#[export(worker)]` export (the worker-exports record, abi
   * 1.7): the glue flavor's wrapper answers a `Promise` — the call running
   * on a worker instance of the same module, the result crossing by value.
   * The raw flavor keeps its pointer-law signature (the worker machinery is
   * the glue's).
   */
  worker?: boolean;
}

/**
 * One import the `rho_abi` section records: a reachable `extern` declaration
 * with its boundary signature — the mirror image of `RhoAbiExport`'s fn shape,
 * keyed by the (module, field) pair the wasm import section carries. The
 * compiler's own plumbing imports (the WASI shims, the `rho.oom` hook) are
 * never recorded: they are the runtime's, not the source program's surface.
 */
export interface RhoAbiImport {
  /** The wasm import's module name, as the `extern` declaration wrote it. */
  module: string;
  /** The wasm import's field name (an imported module's is qualified). */
  name: string;
  /** The parameters' boundary values, in order. */
  params: RhoAbiValueType[];
  /**
   * The parameters' source names, in the same order as `params` (v2): the
   * `extern` declaration's parameter identifiers, or `""` when the producer
   * recorded none. A declaration generator falls back to the positional
   * `argN` spelling for an empty name.
   */
  paramNames: string[];
  /** The result's boundary value; absent for a unit result. */
  result?: RhoAbiValueType;
  /**
   * The optional cells: an `optional` extern's row carries the 1 byte and
   * the slot's index in the module's exported `rho_optional` table — the
   * cell a loader reads to bind the pair's host function after
   * instantiation. An optional extern contributes NO wasm import (the host
   * may omit it — that is the point) and binds through the table instead.
   * Absent for a required extern: its row spells a hard import the engine
   * refuses to instantiate without.
   */
  optional?: { slot: number };
  /**
   * A `throws`-marked group (`extern "ns" throws fn ...;`): the boundary
   * catches the group's host exceptions and answers the row's own result
   * composite — `Result[T, JsError]`, whose Err arm carries the caught
   * exception's constructor name and message text (`JsError { name,
   * message }`). A generated glue reads this cell to know the import needs
   * the catching wrapper; a raw host reads it to know a throw from the
   * bound function is answered, not propagated, only under a wrapper
   * implementing the same law. Absent for the default law: the host
   * exception propagates out of the export call uncaptured.
   */
  throws?: boolean;
  /**
   * Present only when the import's signature cannot be decoded for this
   * reader (an unknown pool kind on its edge): the named reason, with the
   * signature rows read empty. The same law an uncallable export lives by.
   */
  uncallable?: string;
}

/**
 * One door of the section's link record (kind 9, library builds): the
 * `$name` another rho module calls through, the absolute wasm function
 * index its export points at, and the signature content hash — the
 * structural hash of the boundary signature with every composite resolved
 * and the module-local runtime tag excluded (link.ts's spelling), so two
 * separately compiled modules that spell the same signature compute the
 * same hash.
 */
export interface RhoAbiLinkDoor {
  name: string;
  funcIndex: number;
  signatureHash: string;
}

/** One internal function's pruning edges, in the link record's index order. */
export interface RhoAbiLinkFuncEdges {
  /** The absolute wasm function indices this body can call (internal only). */
  callees: number[];
  /** The data segment indices this body's code references. */
  segments: number[];
}

/** The link record (kind 9) decoded — the consumer's link prunes from these lists. */
export interface RhoAbiLink {
  /** The wasm function-index base the internal functions sit above (the import count). */
  importFuncCount: number;
  doors: RhoAbiLinkDoor[];
  /** One row per internal function (code-section order). */
  funcs: RhoAbiLinkFuncEdges[];
  /** The module-level segments the pruning keeps regardless of reachability. */
  keptSegments: number[];
  /** The module's named types: the runtime tag and the tag-free structural hash — the registry rows. */
  registry: { tag: number; hash: string }[];
}

/** The core record (kind 10) decoded: the rho.core registry names the module imports. */
export interface RhoAbiCoreRequires {
  names: string[];
}

/** What a module's `rho_abi` section says, decoded. */
export interface RhoAbi {
  /**
   * The section's ABI version pair, off the prologue's two leading u16s.
   * This reader implements major `RHO_ABI_MAJOR`; a module whose major
   * differs is refused (undefined + `refuse`), a higher minor loads and
   * its unknown records ride the must-understand bits.
   */
  abiVersion: { major: number; minor: number };
  /**
   * The build identity, the identity record's second name: the string the
   * build's `--build-id` spelled — a literal, the content digest over the
   * compile's source and defines, or the module-hash digest over the
   * module's pre-section bytes; empty when the build named none (the
   * byte-identity default). The glue reports it, the capability page shows
   * it, and `rho run --build-info` prints it (`none` for the empty string).
   */
  buildId: string;
  /**
   * The variadic exports' names (the variadic record, kind 12; empty when the
   * module carries no such record): the exports whose LAST parameter is a
   * variadic rest (`rest: T...`). The wasm signature stays fixed — the last
   * boundary row is the gathered `Array[T]` — and this list is what makes
   * the generated declarations spell the JS rest parameter (`...rest: T[]`)
   * and the glue pack its rest arguments into that array.
   */
  variadicExports: string[];
  /**
   * The async exports' ordinals (the async-exports record; empty when the
   * module exports no async fn): the export's JS-facing name and the ordinal
   * the module's `rho_async_done` import and its `rho_async_watch$<ordinal>`
   * plumbing export key.
   */
  asyncExports: { export: string; ordinal: number }[];
  /**
   * The async externs' resolve ordinals (the async-imports record; empty
   * when the module declares no async extern): the (module, field) pair
   * the import table spells and the ordinal keying the module's
   * `rho_async_resolve$<ordinal>` export — the resolve a host driver calls
   * to deliver the Result on its own turn.
   */
  asyncImports: { module: string; name: string; ordinal: number }[];
  /** The compiler version string the module was built with (may be empty). */
  compilerVersion: string;
  /**
   * The wasm feature tiers the module's code needs (v5), in the section's
   * order — the canonical tier order the emitter writes: `simd` when the
   * code carries v128, plus every reserved tier the build declared or a
   * `requires` contract stated. Empty for a baseline module (the default
   * build of a program that never calls the SIMD surface). See features.ts
   * for the tier law and the probes.
   */
  features: string[];
  /**
   * The module's capability set (v6): the `features` list's wasm tiers plus
   * every built-in host group (`rho_clock`, `rho_canvas`, `rho_webaudio`,
   * `rho_serial`, `rho_webcodecs`, `rho_webgl`, `rho_webgpu`, `rho_securerandom`,
   * `rho_log`, `rho_stream`, `rho_env`, `rho_debug`) among the
   * import table's namespaces, in canonical order — tiers first, then host
   * groups — then any build-policy names the build states (`allow-leaks`,
   * the exit-check opt-out the manifest's `[build] allow-leaks = true`
   * records; `overflow-trap`, the release build's overflow-check opt-in the
   * manifest's `[build] overflow = "trap"` records). The one list a consumer reads to
   * answer "what does this module need": `rho doc --capabilities`, the
   * capability page and the generated glue all read it instead of
   * re-deriving groups from the import table. Empty for a pure module.
   */
  capabilities: string[];
  /** One entry per export, in the export section's order. */
  exports: RhoAbiExport[];
  /**
   * One entry per reachable `extern` declaration, in declaration order
   * (the import table; always present in what this reader returns,
   * empty for a module that declares no extern).
   */
  imports: RhoAbiImport[];
  /**
   * The exported types' shape records: one composite value per
   * `#[export]`-annotated struct or enum of the module, in the emitter's
   * deterministic order — materialized from the type pool (the
   * exported-types record carries the nodes' ids), the same shapes a
   * signature's composite value spells, so JavaScript can construct the
   * type even when no export's signature mentions it. Empty when the
   * module annotates no type.
   */
  types: RhoAbiValueType[];
  /**
   * The handle faces (the exported-types record's face rows, 1.5's
   * addition): one entry per HANDLE-exported struct, in the same
   * deterministic order as `types` (this list is a filter of it), each
   * carrying the type's `pub` inherent method table — the wasm export
   * names (the `Type.method` spellings) paired with their export-table
   * signature rows, in declaration order. The generated glue and
   * declarations build the host class's methods and the release surface
   * from this list; a module with no handle face carries none.
   */
  handles: { typeName: string; methods: RhoAbiExport[] }[];
  /**
   * The core version pair, off the prologue's trailing u16s: the
   * major.minor identity the module's core layer carries
   * (dynamiccore.ts's `coreVersionPair`). A dynamic module's loader
   * refuses a core instance whose major differs or whose minor does not
   * meet the module's, naming both sides; `abi.json` repeats the pair so a
   * consumer reads the identity without parsing the section.
   */
  coreVersion: { major: number; minor: number };
  /**
   * The panic-hook flag (the panicHook record, 1.1's addition): true when
   * the build's reachable code registered a hook — the module's trap path
   * fires the registered closure with the record's contents before the trap
   * ends the call, so a host knows anything it observes between the record
   * write and the engine's RuntimeError (a log line, an exit) belongs to
   * the trap. False for every other build (no record; the default).
   */
  hookPath: boolean;
  /**
   * The link record (kind 9), decoded — present only on a library build
   * (the `--lib` shape): the `$name` doors keyed by signature content hash,
   * the per-function callee and segment lists the consumer's link prunes
   * from, and the type registry rows. Absent on every other build (a
   * program module carries no link surface).
   */
  link?: RhoAbiLink;
  /**
   * The core record (kind 10), decoded — present only on a library build:
   * the exact rho.core registry names the module imports (the negotiation
   * list a host provisions a core instance against, the loader's field-set
   * validation spelled in the section).
   */
  core?: RhoAbiCoreRequires;
}

/**
 * The boundary scalar row of the value-mapping table: a rho
 * boundary scalar name → the TypeScript type a generated declaration spells
 * it with. `i32`, `f32`, `f64`, `byte`, `u32`, `u16`, `i8`, `i16` and
 * `char` are numbers — a `char` is its Unicode scalar value by default,
 * with a per-export configuration mapping it to a one-character string
 * where the glue flavor applies it, a `u32` is its UNSIGNED decimal
 * reading (0..4294967295; the all-ones word comes back 4294967295, never
 * -1), and a `u16` its 0..65535 reading —
 * `i64` and `u64` are exact as `bigint` (a `u64` is its UNSIGNED decimal
 * reading, 0..2^64-1; the all-ones word comes back 18446744073709551615n,
 * never -1n), `bool` is `boolean`, and the unit type — which
 * never appears as a recorded result, the section simply omits it — maps to
 * `void` where a declaration needs a return type. The rich kinds (`string`,
 * `bytes`, `array-byte`) have their own row in `RHO_RICH_TS_TYPES`; anything
 * else (a struct, a wider array, a map, ...) is outside the boundary set and
 * has no row.
 */
export const RHO_SCALAR_TS_TYPES: Readonly<Record<string, string>> = {
  i32: "number",
  f32: "number",
  f64: "number",
  byte: "number",
  u32: "number",
  u16: "number",
  u64: "bigint",
  i8: "number",
  i16: "number",
  char: "number",
  i64: "bigint",
  bool: "boolean",
  unit: "void",
};

/**
 * The rich kinds' TypeScript row: a `string` boundary value is a JS string
 * (UTF-8 at the boundary, decoded leniently — see the generated glue's
 * header), and both buffer kinds are byte views. The glue copies results out
 * of linear memory before releasing them, so a plain `Uint8Array` (never a
 * memory-backed view) is the honest type. The composite kinds have no cell
 * here on purpose: `rhoValueTsType` spells them through the RAW pointer law
 * (one `number`), and the glue flavor names them with its own generated
 * interfaces instead of this table.
 */
export const RHO_RICH_TS_TYPES: Readonly<Record<"string" | "bytes" | "array-byte", string>> = {
  string: "string",
  bytes: "Uint8Array",
  "array-byte": "Uint8Array",
};

/**
 * The typed scalar-array row of the value-mapping table (collections by
 * copy): per array kind, the TypeScript spelling a generated
 * declaration uses. A PARAMETER takes the union — the plain JS array of the
 * element's JS type, or the matching typed array whose class IS the element
 * guarantee (`Array[i32]` as `number[] | Int32Array`, `Array[i64]` as
 * `(bigint | number)[] | BigInt64Array` — the plain leg carries the glue's
 * i64 element law, a safe integer number converting with BigInt(v) on the
 * way in, `Array[char]` as `number[] | Uint32Array` of
 * code points; `Array[bool]` has no JS typed-array class, so it stays the
 * plain `boolean[]` both ways). A RESULT comes back as exactly the typed
 * array class (or the plain array for bool): the glue copies the elements
 * into a fresh JS-owned view before releasing the module's object, so the
 * result never aliases module memory — the same law a copied `Uint8Array`
 * result lives by. The plain flavor (raw `rho build --dts`) spells the
 * parameter union for both positions (a direct host builds its own views);
 * the glue flavor narrows results through this table's `result` row.
 */
export const RHO_ARRAY_TS_TYPES: Readonly<Record<RhoAbiArrayKind, { param: string; result: string }>> = {
  "array-i32": { param: "number[] | Int32Array", result: "Int32Array" },
  "array-i64": { param: "(bigint | number)[] | BigInt64Array", result: "BigInt64Array" },
  "array-f32": { param: "number[] | Float32Array", result: "Float32Array" },
  "array-f64": { param: "number[] | Float64Array", result: "Float64Array" },
  "array-bool": { param: "boolean[]", result: "boolean[]" },
  "array-char": { param: "number[] | Uint32Array", result: "Uint32Array" },
};

/**
 * The TypeScript type a boundary value spells with on the GLUE side of a
 * declaration — the JS row a generated wrapper converts — or undefined when
 * the value is outside the boundary table. (The raw `--dts` flavor does not
 * read this table for its rich rows: there every non-scalar value is one
 * `number`, the pointer the wasm export takes — see dts.ts's `rawTsType`.)
 * The composite kinds (`struct`, `enum`, `option`, `result`) spell as
 * `number` — the RAW pointer protocol a direct host implements (the object
 * pointer, shape in the section); the ES-module glue's own declarations
 * spell them with their natural named types, built in the CLI's glue
 * generator from the section's shape records. With the `"glue-import"`
 * flavor — the generated ES-module glue's IMPORT side — a rich result
 * additionally spells `| null`: the host may answer `null`/`undefined` to
 * report allocation failure (the glue's wrapper crosses it as 0 and the
 * call traps with the kind-6 record), and the declarations must name that
 * one legal null. Parameters never take the union: a rich parameter is
 * borrowed for the call only, never null — so the flavor only changes
 * results, and scalars spell exactly as the plain flavor does (a rich
 * scalar's own `| null` law does not exist). Composite kinds never ride an
 * extern (the checker keeps externs at the flat scalar/buffer set), so the
 * flavor never meets one.
 */
export function rhoValueTsType(value: RhoAbiValueType, flavor?: "glue-import"): string | undefined {
  if (value.kind === "scalar") {
    const base = RHO_SCALAR_TS_TYPES[value.name ?? ""];
    if (base === undefined) return undefined;
    return base;
  }
  if (value.kind === "string" || value.kind === "bytes" || value.kind === "array-byte") {
    const base = RHO_RICH_TS_TYPES[value.kind];
    if (flavor === "glue-import") return `${base} | null`;
    return base;
  }
  // The typed scalar arrays: the parameter union is the honest spelling for
  // both positions a caller of this function meets (the glue flavor narrows
  // results separately, through RHO_ARRAY_TS_TYPES' result row). Under the
  // import flavor the same `| null` law the byte kinds live by applies —
  // unreachable from the real compiler (the checker keeps arrays off
  // externs), spelled for a hand-built section the same way.
  if (isArrayValue(value)) {
    const base = RHO_ARRAY_TS_TYPES[value.kind].param;
    if (flavor === "glue-import") return `${base} | null`;
    return base;
  }
  // Array[string] needs no shape records: its row spells here once, both
  // flavors (the glue's declarations and the raw pointer walk agree — a
  // string array converts element by element, never as a pointer).
  if (value.kind === "array-string") {
    const base = "string[]";
    if (flavor === "glue-import") return `${base} | null`;
    return base;
  }
  // An fn value spells as the callable it arrives as: the invoke-set
  // parameters in order, the result (unit reads void). The generated glue
  // and the convenience layer hand the host exactly this callable; its
  // `release()` member is additive and unnamed in the signature spelling.
  if (value.kind === "fn") {
    const params = value.slots.map((slot, i) => `p${i}: ${rhoValueTsType(slot.value) ?? "unknown"}`);
    const ret = value.result === undefined ? "void" : (rhoValueTsType(value.result) ?? "unknown");
    return `(${params.join(", ")}) => ${ret}`;
  }
  // The composite kinds: the raw pointer law. The glue's declarations name
  // them through their shape records, never through this function.
  // A dynamic (item 132) spells `unknown`: the value is ANY JavaScript
  // value held opaque — the host hands its own value over and receives it
  // back, with no shape the declarations could name.
  if (value.kind === "dynamic") return "unknown";
  return "number";
}

/**
 * The boundary value a rho type maps to when it may cross the wasm boundary
 * of this milestone, or undefined when it may not. Scalars — `char` included,
 * riding the wasm i32 its code point occupies and read back by its own name,
 * the same way `byte` and `bool` are — and `string` cross as parameters and
 * results; `Bytes` and `Array[byte]` (whose object layout matches `Bytes`:
 * 24-byte object, len at +12, cap at +16, indirect data pointer at +20 — see
 * ir.ts) cross the same way, and so do the typed scalar arrays
 * `Array[i32]`/`Array[i64]`/`Array[f32]`/`Array[f64]`/`Array[bool]`/
 * `Array[char]` — the same 24-byte array object (len/cap in elements, the
 * indirect data buffer at +20), copied element by element through the
 * alloc protocol, each element kind its own boundary kind code so the
 * allocator picks the slot width and the glue the JS element law (see
 * wasm/abiwrappers.ts). The composite kinds cross the same
 * one-pointer way: a struct or a user enum crosses as the heap object it
 * already is (shape in the section), `Option[T]` and `Result[T, E]` as the
 * built-in enums they lower to, with their own kinds so the glue spells the
 * absence/failure mapping (`T | null`, a typed throw) rather than a generic
 * tagged object. Arrays of non-boundary elements, maps, sets, fn types and
 * dyn objects stay outside: no mapping layer exists for them — a trait
 * object crosses no host boundary in 0.1, and an exported `dyn` parameter
 * refuses at compile time with the supported boundary types named (the
 * .d.ts of the refused export is never produced; the refusal IS the stated
 * law).
 *
 * `nested` marks a position INSIDE a composite (a struct field, an enum
 * payload, an Option's inner value): the error-throwing `Result` mapping
 * only works at a signature's top level — a nested `Err` has no throw to
 * ride — so a nested `Result` (and an `Option` whose inner is one) is
 * outside the boundary set. For the same round-trip reason an
 * `Option` may not wrap another `Option`: both read as `null` in JS and the
 * arms would collide. Weak fields and payloads stay outside too (a weak
 * reference is not an owned value; the host would free what it does not
 * own). A RECURSIVE type is outside the set as well — the section spells
 * every field's and payload's shape inline, so a type that reaches itself
 * (`struct Node { next: Option[Node] }`, whether declared directly or
 * recovered out of malformed source by the parser) has no finite payload to
 * record: the walk carries the set of composite defs on the current path
 * and a second arrival refuses the whole composite the same way any
 * non-boundary type does (`undefined` — the checker's E0201/E0202 voice
 * names it). This ONE table is the whole boundary value set — the checker's
 * export and extern signature rules, the emitter's rich-boundary detection
 * and the section writer all read it, so the two crossing surfaces can
 * never drift apart. A `char` needs no section format change — it rides the
 * existing scalar encoding (kind byte plus prim name).
 */
export function boundaryAbiValue(
  type: RhoType,
  nested = false,
  opts?: { componentArms?: boolean },
): RhoAbiValueType | undefined {
  return boundaryAbiValueWalk(type, nested, new Set<object>(), opts);
}

/**
 * The LINK DOOR boundary: the flat set only — the kinds a shared-heap call
 * between two modules hands over raw (the scalars, `string`, `Bytes`, the
 * scalar arrays). Everything else the host boundary takes (a heap struct,
 * an enum, `Option`, `Result`) stays outside: a door's two sides agree on
 * nothing but the flat shapes — whose heap forms are the built-in tags, so
 * a raw crossing needs no id agreement; a composite crossing reads its
 * identity through the link's type registry (the chain resolves every
 * linked module's registry rows at instantiation, spec/abi.md chapter 6),
 * and the door spelling that would carry one is the handle wave's work.
 * A value struct, a fn value, `unit`, a weak reference and a recursive
 * type are outside both sets (the host walk refuses them first), so the
 * door check is this table's flat kinds on top of the host walk.
 */
export function flatDoorValue(type: RhoType): RhoAbiValueType | undefined {
  const value = boundaryAbiValue(type);
  if (value === undefined) return undefined;
  switch (value.kind) {
    case "scalar":
    case "string":
    case "bytes":
    case "array-byte":
    case "array-i32":
    case "array-i64":
    case "array-f32":
    case "array-f64":
    case "array-bool":
    case "array-char":
      return value;
    default:
      return undefined;
  }
}

/** The walk behind `boundaryAbiValue`: `active` holds the composite defs on the current path. */
function boundaryAbiValueWalk(
  type: RhoType,
  nested: boolean,
  active: Set<object>,
  opts?: { componentArms?: boolean },
): RhoAbiValueType | undefined {
  if (type.kind === "prim") {
    if (RHO_SCALAR_TS_TYPES[type.name] !== undefined && type.name !== "unit") {
      return { kind: "scalar", name: type.name };
    }
    if (type.name === "string") return { kind: "string" };
    return undefined;
  }
  if (type.kind === "bytes") return { kind: "bytes" };
  // An extern handle (the `extern "ns" type/class` declaration's type)
  // crosses at any signature position, nested included: the wire is the
  // module-side object's pointer (the id rides at +16), the edge is
  // self-contained, and the drop walk releases the host table's row — no
  // invoke-area involvement, no nested-shape walk. The nsIndex is not
  // known here (module assembly ranks the namespaces); the section writer
  // fills it. The builtin `dynamic` handle (item 132) rides the same
  // object wire but its OWN kind (code 24): no declaration stands behind
  // the position, and the doors are the synthesized `dynamic.*` doors.
  // The dynamic kind crosses at a signature's OWN position only — inside
  // a composite it stays refused (the walk trio reads composites by
  // shape records, and the dynamic's identity is the host table's row,
  // not a shape a descriptor can spell; E0202's wording names it).
  if (type.kind === "handle" && type.def.dynamic === true) {
    if (nested) return undefined;
    return { kind: "dynamic", size: type.def.size, tag: type.def.typeId, ns: type.def.ns, nsIndex: -1 };
  }
  if (type.kind === "handle") {
    return {
      kind: "extern-handle",
      size: type.def.size,
      tag: type.def.typeId,
      ns: type.def.ns,
      nsIndex: -1,
      name: type.def.name,
    };
  }
  // An fn value crosses OUT at a signature's own position only: an extern's
  // parameter (or, once the export side lands, an export's surface). Inside
  // a composite it stays refused — the walk reaches the `nested` branch and
  // returns undefined there, the checker's E0228 clause naming it.
  if (!nested && type.kind === "fn") {
    const paramValues: RhoAbiValueType[] = [];
    for (const param of type.params) {
      const value = invokeSetValue(param);
      if (value === undefined) return undefined;
      paramValues.push(value);
    }
    const result = type.ret.kind === "prim" && type.ret.name === "unit" ? undefined : invokeSetValue(type.ret);
    if (type.ret.kind !== "prim" && result === undefined) return undefined;
    const layout = fnInvokeLayout(paramValues, result);
    if (layout.total > INVOKE_AREA_BYTES) return undefined;
    return {
      kind: "fn",
      area: boundaryAreaAddress(),
      slots: layout.slots,
      ...(result !== undefined ? { result, resultOffset: layout.resultOffset } : {}),
    };
  }
  // A value struct INSIDE a composite never crosses (E0214): it is an inline
  // group of wasm locals whose members embed in place — the wire has no
  // embed-vs-pointer spelling for a nested group yet, so the transitive
  // refusal keeps naming it. The TOP-LEVEL value struct crosses on the flat
  // wire (the top-level struct branch below records it), which is why this
  // refusal is the nested one only.
  if (nested && type.kind === "struct" && type.def.value === true) return undefined;
  // The element-walking collections cross at any depth (a table, a string
  // array and a struct array are heap objects the walk converts element by
  // element, so no throw/collapse law restricts their nesting the way a
  // Result's or an Option's does):
  if (type.kind === "map") {
    const key = boundaryKeyKind(type.key);
    if (key === undefined) return undefined;
    const value = boundaryAbiValueWalk(type.val, true, active);
    if (value === undefined) return undefined;
    return { kind: "map", key, value };
  }
  if (type.kind === "set") {
    const elem = boundaryKeyKind(type.elem);
    if (elem === undefined) return undefined;
    return { kind: "set", elem };
  }
  if (type.kind === "array") {
    const elem = type.elem;
    if (elem.kind === "prim") {
      if (elem.name === "byte") return { kind: "array-byte" };
      // The typed scalar arrays: the element prim name IS the kind (the
      // boundary scalars only).
      const elemKind = ARRAY_ELEMENT_KINDS[elem.name];
      if (elemKind !== undefined) return { kind: elemKind };
      // Array[string]: the heap-element array over string objects, walked
      // element by element under the copy law.
      if (elem.name === "string") return { kind: "array-string" };
      return undefined;
    }
    // Array[T] over an exported composite: a heap struct or tuple element
    // rides the `array-ref` kind, its element edge spelled beside it. An
    // enum element stays outside (the class face's array is the struct's).
    if (elem.kind === "struct" && elem.def.value !== true) {
      const elemValue = boundaryAbiValueWalk(elem, true, active);
      if (elemValue === undefined) return undefined;
      return { kind: "array-ref", elem: elemValue };
    }
    // Array[T] over a PACKED struct: the packed-element group array —
    // element i at `data + i * packedSize` bytes, no padding, little-endian,
    // so the raw data region IS the field-by-field encoding. The kind
    // records the element's packed byte size (the stride) alone; the
    // direction law (out only) is the signature walk's, not the kind's.
    if (elem.kind === "struct" && elem.def.packed === true) {
      return { kind: "array-packed", size: elem.def.size };
    }
    return undefined;
  }
  if (nested) {
    // Inside a composite: no Result (the throw mapping cannot nest), no
    // weak reference (the host would read a borrow it does not own), and
    // no value struct (an inline group of locals is not a heap object — it
    // has no section kind, size/tag pair or object identity to record; the
    // checker's boundary refusal reports the carrier transitively).
    if (type.kind === "struct" && type.def.value === true) return undefined;
    if (type.kind === "weak") return undefined;
    if (type.kind === "enum" && type.def.genericBase === "Result") return undefined;
    if (type.kind === "enum" && type.def.genericBase === "Option") {
      // Option[Option[T]] collapses: both None and Some(None) read as null.
      const inner = type.def.typeArgs?.[0];
      if (inner === undefined || inner.kind === "enum" && inner.def.genericBase === "Option") return undefined;
      const innerValue = boundaryAbiValueWalk(inner, true, extendActive(active, type.def));
      return innerValue === undefined
        ? undefined
        : {
            kind: "option",
            size: type.def.size,
            tag: type.def.typeId,
            offset: type.def.variants[0]!.slots[0]!.offset,
            inner: innerValue,
          };
    }
    if (type.kind === "struct") {
      if (active.has(type.def)) return undefined; // recursive — refuse below
      active = extendActive(active, type.def);
      // A tuple maps to its own kind: positional elements (`"0"`, `"1"`, ...)
      // with their recorded offsets — JavaScript reads the fixed-length
      // array, never an object keyed by digit.
      if (type.def.isTuple === true) {
        const elems: { offset: number; value: RhoAbiValueType }[] = [];
        for (const field of type.def.fields) {
          const value = boundaryAbiValueWalk(field.type, true, active);
          if (value === undefined) return undefined;
          elems.push({ offset: field.offset, value });
        }
        return { kind: "tuple", name: type.def.name, size: type.def.size, tag: type.def.typeId, elems };
      }
      const fields: RhoAbiStructField[] = [];
      for (const field of type.def.fields) {
        const value = boundaryAbiValueWalk(field.type, true, active);
        if (value === undefined) return undefined;
        fields.push({ name: field.name, offset: field.offset, value });
      }
      return { kind: "struct", name: type.def.name, size: type.def.size, tag: type.def.typeId, fields };
    }
    if (type.kind === "enum") {
      if (active.has(type.def)) return undefined; // recursive — refuse below
      active = extendActive(active, type.def);
      const variants: RhoAbiEnumVariant[] = [];
      for (const variant of type.def.variants) {
        const payloads: RhoAbiEnumVariant["payloads"] = [];
        for (const slot of variant.slots) {
          const value = boundaryAbiValueWalk(slot.type, true, active);
          if (value === undefined) return undefined;
          payloads.push({ offset: slot.offset, value });
        }
        variants.push({ name: variant.name, payloads });
      }
      return { kind: "enum", name: type.def.name, size: type.def.size, tag: type.def.typeId, variants };
    }
    return undefined;
  }
  if (type.kind === "enum") {
    if (type.def.genericBase === "Option") {
      const value = boundaryAbiValueWalk(type, true, active);
      return value !== undefined && value.kind === "option" ? value : undefined;
    }
    if (type.def.genericBase === "Result") {
      const okType = type.def.typeArgs?.[0];
      const errType = type.def.typeArgs?.[1];
      if (okType === undefined || errType === undefined) return undefined;
      const isUnit = (t: RhoType): boolean => t.kind === "prim" && t.name === "unit";
      const ok = isUnit(okType)
        ? // A unit Ok arm records the unit scalar on the component face only
          // (opts.componentArms): the JS throw face serves the export with
          // the Err-as-throw convention and records no row at all, so a
          // component build is the one shape where the arm must ride the
          // section for the WIT generator's `result<_, E>` spelling.
          opts?.componentArms === true
          ? ({ kind: "scalar", name: "unit" } as const)
          : undefined
        : boundaryAbiValueWalk(okType, true, extendActive(active, type.def), opts);
      const err = isUnit(errType)
        ? opts?.componentArms === true
          ? ({ kind: "scalar", name: "unit" } as const)
          : undefined
        : boundaryAbiValueWalk(errType, true, extendActive(active, type.def), opts);
      if (ok === undefined || err === undefined) return undefined;
      return {
        kind: "result",
        size: type.def.size,
        tag: type.def.typeId,
        // A unit arm's variant carries no slot; the offset word reads 0 (the
        // same 0-law the kind-2 record keeps for shared runtime helpers).
        okOffset: type.def.variants[0]!.slots[0]?.offset ?? 0,
        errOffset: type.def.variants[1]!.slots[0]?.offset ?? 0,
        ok,
        err,
      };
    }
    const value = boundaryAbiValueWalk(type, true, active);
    return value !== undefined && value.kind === "enum" ? value : undefined;
  }
  if (type.kind === "struct") {
    // A top-level VALUE STRUCT crosses on the flat wire (the
    // `canonical-flat` policy): its record is the same struct shape every
    // heap struct spells — the def's own heap-form field offsets and size
    // (layoutStructFields laid them from +12), the tag the def minted —
    // with every field a boundary scalar. The flat member list the wire
    // speaks is the group's own member law (`valueStructMembers`
    // flattened), whose member offsets are the same fields rebased — the
    // layout record names the element layout the group arrays embed. A
    // field that is itself a group (a nested value struct, a fixed array,
    // an inline enum) keeps the boundary refusal: the record's edge has no
    // embed spelling, and the walk below refuses it transitively. A
    // signature whose flat expansion would pass the slot budget refuses
    // the same way — a group has no pointer form to fall back to, so the
    // budget is a boundary-set law here, not a plan choice.
    if (type.def.value === true) {
      if (type.def.slice !== undefined) return undefined;
      const members = valueStructMembers(type.def);
      if (members.length === 0 || members.length > FLAT_SLOT_BUDGET) return undefined;
      // A PACKED def lays its field offsets out from 0 (the packed law — no
      // header, no padding); the flat record is the heap FORM like every
      // value struct's, so the packed offsets rebase to the object form's
      // +12 and the size grows by the same header, 8-rounded — the record
      // names where the fields sit if the value ever takes the object form,
      // while the wire itself speaks the flat locals either way.
      const packed = type.def.packed === true;
      const rebase = (offset: number): number => (packed ? offset + TYPE_TAG_OFFSET + 4 : offset);
      const fields: RhoAbiStructField[] = [];
      for (const field of type.def.fields) {
        const value = boundaryAbiValueWalk(field.type, true, active);
        if (value === undefined) return undefined;
        fields.push({ name: field.name, offset: rebase(field.offset), value });
      }
      const size = packed ? alignTo(type.def.size + TYPE_TAG_OFFSET + 4, 8) : type.def.size;
      return { kind: "struct", name: type.def.name, size, tag: type.def.typeId, fields };
    }
    const value = boundaryAbiValueWalk(type, true, active);
    return value !== undefined && (value.kind === "struct" || value.kind === "tuple") ? value : undefined;
  }
  return undefined;
}

/**
 * The key law a boundary `Map`'s key type and a `Set`'s element type walk:
 * the integer scalars, `bool` and `char` (the table's raw-halves key mode),
 * `string` (the inline-compare mode) and `Bytes` (the indirect-buffer
 * compare mode). A composite key — a struct or a nested collection — stays
 * outside: the module's own tables serve it through a synthesized equality
 * closure the boundary's insert door has no argument to carry, so a `Map`
 * keyed by one refuses with the path named. Float keys (`f32`/`f64`) stay
 * outside too: the table's key equality is exact on the raw halves, and the
 * boundary's element walk has no honest spelling for a float key's bit
 * pattern in a JavaScript `Map`.
 */
function boundaryKeyKind(type: RhoType): RhoAbiValueType | undefined {
  if (type.kind === "prim") {
    if (type.name === "string") return { kind: "string" };
    const scalar =
      RHO_SCALAR_TS_TYPES[type.name] !== undefined && type.name !== "unit" && type.name !== "f32" && type.name !== "f64"
        ? { kind: "scalar" as const, name: type.name }
        : undefined;
    return scalar;
  }
  if (type.kind === "bytes") return { kind: "bytes" };
  return undefined;
}

/**
 * The invoke area's byte capacity: the module's fixed linear-memory block
 * `rho_invoke`'s trampolines read their arguments from and write their
 * answer into. An fn signature whose packed layout would not fit refuses at
 * compile time naming the two numbers (the checker's invoke-set voice) —
 * the area is a fixed region, never grown.
 */
export const INVOKE_AREA_BYTES = 512;

/**
 * The wire width of one INVOKE-SET value inside an fn signature: every
 * scalar rides its own wasm width (i64/u64 one 8-byte slot, f64 8, f32 4,
 * the i32-width scalars, bool and char 4) and every rich kind rides the
 * 4-byte pointer slot its heap object crosses by. Alignment is natural
 * (8-byte values 8-aligned); the packing rule walks the parameters in
 * declaration order and places the result slot after them.
 */
export function invokeSlotWidth(value: RhoAbiValueType): { width: number; align: number } {
  if (value.kind === "scalar" && (value.name === "i64" || value.name === "u64")) return { width: 8, align: 8 };
  if (value.kind === "scalar" && value.name === "f64") return { width: 8, align: 8 };
  if (value.kind === "scalar" && value.name === "f32") return { width: 4, align: 4 };
  return { width: 4, align: 4 };
}

/**
 * The invoke area's layout for one fn signature: the parameters packed in
 * declaration order at natural alignment from offset 0, the result slot
 * after them. `total` past `INVOKE_AREA_BYTES` is the checker's refusal —
 * the walk returns the numbers and the checker names them.
 */
export function fnInvokeLayout(
  params: RhoAbiValueType[],
  result?: RhoAbiValueType,
): { slots: { offset: number; value: RhoAbiValueType }[]; resultOffset?: number; total: number } {
  const slots: { offset: number; value: RhoAbiValueType }[] = [];
  let cursor = 0;
  for (const value of params) {
    const { width, align } = invokeSlotWidth(value);
    cursor = Math.ceil(cursor / align) * align;
    slots.push({ offset: cursor, value });
    cursor += width;
  }
  let resultOffset: number | undefined;
  if (result !== undefined) {
    const { width, align } = invokeSlotWidth(result);
    cursor = Math.ceil(cursor / align) * align;
    resultOffset = cursor;
    cursor += width;
  }
  return { slots, ...(resultOffset !== undefined ? { resultOffset } : {}), total: cursor };
}

/**
 * The INVOKE SET walk: the boundary values an fn signature may carry. The
 * kinds a host builds and reads through `rho_abi_alloc` alone — the
 * scalars, `string`, `Bytes` and `Array[byte]`. A composite, a collection
 * or a typed scalar array inside an fn signature stays outside (the
 * invoke door builds and reads those kinds only; the checker's refusal
 * names the set).
 */
export function invokeSetValue(type: RhoType): RhoAbiValueType | undefined {
  if (type.kind === "prim") {
    if (RHO_SCALAR_TS_TYPES[type.name] !== undefined && type.name !== "unit") {
      return { kind: "scalar", name: type.name };
    }
    if (type.name === "string") return { kind: "string" };
    return undefined;
  }
  if (type.kind === "bytes") return { kind: "bytes" };
  if (type.kind === "array" && type.elem.kind === "prim" && type.elem.name === "byte") {
    return { kind: "array-byte" };
  }
  return undefined;
}

/**
 * The invoke area's absolute address, stamped by the section writer once
 * the emitter has reserved the boundary region (`setBoundaryAreaAddress`).
 * The checker's boundary walk writes 0 — the checker has no memory layout
 * — and every fn-kind record the SECTION writes carries the real number.
 */
let boundaryAreaAddress = (): number => 0;

/** The section writer's hook: one call at emit time, before the records write. */
export function setBoundaryAreaAddress(read: () => number): void {
  boundaryAreaAddress = read;
}

/**
 * The path set extended by one composite def. Copying (not mutating) keeps
 * the caller's set clean, so a diamond (`struct S { a: T, b: T }`) walks its
 * two `T` fields independently and stays legal: only a def met twice on ONE
 * path — the cycle re-entry the `active.has(def)` guards refuse — is a
 * recursive shape. Monomorphized generics give every instantiation its own
 * def (`Option[Node]` differs from `Option[Option[Node]]`), so those never
 * collide either.
 */
function extendActive(active: Set<object>, def: object): Set<object> {
  const next = new Set<object>(active);
  next.add(def);
  return next;
}

/** Export kind bytes, as the wasm export section spells them. */
const KIND_FN = 0x00;
/** A table export (the optional externs' `rho_optional` dispatch table). */
const KIND_TABLE = 0x01;
const KIND_MEMORY = 0x02;
/** A global export (v8: the core provider's runtime globals ride the export table too). */
const KIND_GLOBAL = 0x03;

/**
 * The element prim name a typed scalar-array kind carries, one row per
 * element kind `boundaryAbiValue` maps (`byte` stays on its own byte-packed
 * kind and a `string` element has no row — heap elements do not cross).
 * Exported beside `boundaryAbiValue`: the checker's export-closure walk
 * reads the same table, so the two surfaces of the one boundary set cannot
 * drift.
 */
export const ARRAY_ELEMENT_KINDS: Readonly<Record<string, RhoAbiArrayKind>> = {
  i32: "array-i32",
  i64: "array-i64",
  f32: "array-f32",
  f64: "array-f64",
  bool: "array-bool",
  char: "array-char",
};

/** The value-kind codes back to their names, indexed by the byte itself. */
const KIND_BY_CODE: (RhoAbiValueKind | undefined)[] = [];
for (const [kind, code] of Object.entries(ABI_VALUE_KIND_CODES) as [RhoAbiValueKind, number][]) {
  KIND_BY_CODE[code] = kind;
}

/** Options of `readRhoAbi`. */
export interface ReadRhoAbiOptions {
  /**
   * Called at each refusal with the reason the spec's reading law names —
   * the record number, the abiMajor pair, the truncated record. The loader
   * and the CLI gate pass a collector so their refusal says the fix;
   * callers that only want the decoded surface (the generators, the glue)
   * omit it and see plain `undefined`.
   */
  refuse?: (reason: string) => void;
  /**
   * Called once when the prologue has been read, with its identity pair —
   * before any record parse (and before a major-mismatch refusal). The
   * loader captures the module's pair here so its refusal names the
   * numbers the section actually carries.
   */
  onPrologue?: (abiVersion: { major: number; minor: number }, coreVersion: { major: number; minor: number }) => void;
}

/** One parsed pool node, before signature resolution. */
interface PoolNode {
  /**
   * The node's shape as a tree whose composite edges are still
   * `{kind: "type-ref"}` leaves (unresolved ids). Present only for a node
   * whose kind this reader knows and whose body parsed.
   */
  tree?: RhoAbiValueType;
  /** Present for a node this reader skipped: the named reason. */
  unknown?: string;
}

/** Internal signal: the section is refused; `reason` is the spec's named voice. */
class AbiRefusal extends Error {
  constructor(reason: string) {
    super(reason);
  }
}

/** Internal signal: one export's signature cannot be decoded for this reader. */
class ExportUncallable extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

/**
 * Decode a compiled module's `rho_abi` section, or return undefined when
 * there is nothing readable: no such custom section, any refusal the
 * reading law names (a truncated or otherwise malformed section, an
 * out-of-order, duplicate, missing or must-understand-unknown record, a
 * payload not consumed exactly, an `abiMajor` this reader does not
 * implement). Custom sections other than `rho_abi` are stepped over; where
 * several name themselves `rho_abi`, the first decides. The reason for a
 * refusal goes to `opts.refuse` when given.
 */
export function readRhoAbi(wasm: Uint8Array, opts?: ReadRhoAbiOptions): RhoAbi | undefined {
  try {
    return readRhoAbiWalk(wasm, opts);
  } catch (error) {
    if (error instanceof AbiRefusal) {
      opts?.refuse?.(error.message);
      return undefined;
    }
    throw error;
  }
}

/** The walk behind `readRhoAbi`; every refusal throws `AbiRefusal` (the outer catch reports it). */
function readRhoAbiWalk(wasm: Uint8Array, opts?: ReadRhoAbiOptions): RhoAbi | undefined {
  const refuse: (reason: string) => never = (reason) => {
    throw new AbiRefusal(reason);
  };
  let p = 8; // the fixed magic + version header

  const readByte = (): number => {
    if (p >= wasm.length) throw new AbiRefusal("the section ends mid-record");
    return wasm[p++]!;
  };

  /** Canonical unsigned LEB128 — overlong and truncated encodings refuse. */
  const readU32 = (): number => {
    let result = 0;
    let shift = 0;
    let bytes = 0;
    let lastGroup = 0;
    for (;;) {
      const byte = readByte();
      bytes += 1;
      if (bytes > 5) refuse("an overlong LEB128 (a u32 in more than five bytes)");
      lastGroup = byte & 0x7f;
      result += lastGroup * 2 ** shift;
      shift += 7;
      if ((byte & 0x80) === 0) {
        // A fifth byte may only carry bits 28..31; anything above is out of
        // the u32 range.
        if (bytes === 5 && (lastGroup & 0x70) !== 0) refuse("a u32 LEB128 carries bits above 32");
        // The encoding must be the shortest one: a value the earlier bytes
        // already determine spells an overlong encoding.
        if (bytes > 1 && result < 2 ** (7 * (bytes - 1))) refuse("an overlong LEB128 (a shorter encoding exists)");
        return result;
      }
    }
  };

  /** Fixed-width little-endian u16 (the prologue's four fields). */
  const readU16 = (): number => {
    if (p + 2 > wasm.length) throw new AbiRefusal("the section ends mid-field");
    const value = wasm[p]! | (wasm[p + 1]! << 8);
    p += 2;
    return value;
  };

  /** Fixed-width little-endian u32 (the frame lengths; the byte identity law). */
  const readRawU32 = (): number => {
    if (p + 4 > wasm.length) throw new AbiRefusal("the section ends mid-field");
    const value = (wasm[p]! | (wasm[p + 1]! << 8) | (wasm[p + 2]! << 16) | (wasm[p + 3]! << 24)) >>> 0;
    p += 4;
    return value;
  };

  const readName = (): string => {
    const len = readU32();
    if (p + len > wasm.length) refuse("a name runs past the section's end");
    let text = "";
    for (let i = 0; i < len; i++) text += String.fromCharCode(wasm[p++]!);
    return text;
  };

  const readS32 = (): number => {
    let result = 0;
    let shift = 0;
    for (;;) {
      const byte = readByte();
      result |= (byte & 0x7f) << shift;
      shift += 7;
      if ((byte & 0x80) === 0) {
        // Sign-extend the low bit of the final byte's high half (LEB128's
        // signed law): byte 0x7f reads -1, not 127.
        if (shift < 32 && (byte & 0x40) !== 0) result |= -1 << shift;
        return result;
      }
    }
  };

  const readS64 = (): bigint => {
    let result = 0n;
    let shift = 0n;
    for (;;) {
      const byte = readByte();
      result |= BigInt(byte & 0x7f) << shift;
      shift += 7n;
      if ((byte & 0x80) === 0) {
        if (shift < 64n && (byte & 0x40) !== 0) result |= -1n << shift;
        return result;
      }
    }
  };

  const readF32 = (): number => {
    const bytes = [readByte(), readByte(), readByte(), readByte()];
    return new Float32Array(new Uint8Array(bytes).buffer)[0]!;
  };

  const readF64 = (): number => {
    const bytes = Array.from({ length: 8 }, () => readByte());
    return new Float64Array(new Uint8Array(bytes).buffer)[0]!;
  };

  // -- locate the section -------------------------------------------------

  let sectionStart = -1;
  let sectionEnd = -1;
  while (p < wasm.length) {
    const id = wasm[p++]!;
    const size = readU32();
    const bodyEnd = p + size;
    // A section body must fit in the module; anything else is a malformed
    // binary (this also rules out a corrupt size rewinding the cursor).
    if (bodyEnd > wasm.length) break;
    if (id === 0) {
      const name = readName();
      if (name === "rho_abi") {
        sectionStart = p;
        sectionEnd = bodyEnd;
        break;
      }
    }
    p = bodyEnd;
  }
  if (sectionStart < 0) {
    opts?.refuse?.("the module carries no rho_abi section");
    return undefined;
  }
  p = sectionStart;

  // -- the prologue ---------------------------------------------------------

  if (p + 8 > sectionEnd) refuse("the prologue is truncated (the section holds fewer than 8 bytes)");
  const abiVersion = { major: readU16(), minor: readU16() };
  const coreVersion = { major: readU16(), minor: readU16() };
  opts?.onPrologue?.(abiVersion, coreVersion);
  if (abiVersion.major !== RHO_ABI_MAJOR) {
    refuse(
      `module needs rho ABI ${abiVersion.major}.${abiVersion.minor}, this reader implements ${RHO_ABI_MAJOR}.${RHO_ABI_MINOR} — recompile the module`,
    );
  }

  // -- the records ----------------------------------------------------------

  /**
   * The pool parsed from the types record, indexed by node id. Filled
   * before the export/import tables (the fixed record order), so their
   * `type-ref` values resolve in one pass.
   */
  const pool: PoolNode[] = [];
  let exportedTypeIds: number[] = [];
  const handleRows: { id: number; methods: string[] }[] = [];
  let exports: RhoAbiExport[] = [];
  let imports: RhoAbiImport[] = [];
  let compilerVersion = "";
  let buildId = "";
  const variadicExports: string[] = [];
  const asyncExports: { export: string; ordinal: number }[] = [];
  const asyncImports: { module: string; name: string; ordinal: number }[] = [];
  let hookPath = false;
  let link: RhoAbiLink | undefined;
  let core: RhoAbiCoreRequires | undefined;
  const features: string[] = [];
  const capabilities: string[] = [];
  let lastKind = 0; // the kinds must appear in strictly increasing order
  const seen = new Set<number>();

  while (p < sectionEnd) {
    if (p + 5 > sectionEnd) refuse("a record header runs past the section's end");
    const kindByte = readByte();
    const kind = kindByte & 0x7f;
    const mustUnderstand = (kindByte & ABI_RECORD_MUST_UNDERSTAND) !== 0;
    const length = readRawU32();
    const recordEnd = p + length;
    if (recordEnd > sectionEnd) refuse(`record ${kind} runs past the section's end`);
    if (kind === 0) refuse("record 0 is not a record (the numbering starts at 1)");
    if (kind <= ABI_RECORD.imports) {
      // A known kind of this ABI major: it must carry the must-understand
      // bit, appear once, and appear in the fixed order.
      if (!mustUnderstand) refuse(`record ${kind} carries a clear must-understand bit`);
      if (kind <= lastKind) {
        refuse(kind === lastKind ? `duplicate record ${kind}` : `record ${kind} appears out of the fixed order`);
      }
      lastKind = kind;
      seen.add(kind);
      switch (kind) {
        case ABI_RECORD.identity: {
          compilerVersion = readName();
          buildId = readName();
          break;
        }
        case ABI_RECORD.features: {
          const count = readU32();
          for (let i = 0; i < count; i++) features.push(readName());
          break;
        }
        case ABI_RECORD.capabilities: {
          const count = readU32();
          for (let i = 0; i < count; i++) capabilities.push(readName());
          break;
        }
        case ABI_RECORD.types: {
          readPool(recordEnd);
          break;
        }
        case ABI_RECORD.exportedTypes: {
          const count = readU32();
          exportedTypeIds = [];
          handleRows.length = 0;
          for (let i = 0; i < count; i++) {
            const id = readU32();
            if (id >= pool.length) refuse(`exported-type row ${i} names pool node ${id}, past the pool's end`);
            const node = pool[id]!;
            if (node.tree === undefined) {
              refuse(`exported-type row ${i} names pool node ${id}, which this reader does not know: ${node.unknown}`);
            }
            exportedTypeIds.push(id);
            // The face byte (1.5): 0 the value face, 1 the handle face with
            // its method table — one name per method, each naming the wasm
            // export whose signature row spells the method whole.
            const face = readByte();
            if (face === 1) {
              const methodCount = readU32();
              const names: string[] = [];
              for (let m = 0; m < methodCount; m++) names.push(readName());
              handleRows.push({ id, methods: names });
            } else if (face !== 0) {
              refuse(`exported-type row ${i} carries face byte ${face} (0 the value face, 1 the handle face)`);
            }
          }
          break;
        }
        case ABI_RECORD.exports: {
          exports = readExports();
          break;
        }
        case ABI_RECORD.imports: {
          imports = readImports();
          break;
        }
      }
      if (p !== recordEnd) {
        refuse(`record ${kind}'s payload was not consumed exactly (${recordEnd - p} trailing bytes)`);
      }
    } else if (kind === ABI_RECORD.link) {
      // The link record (kind 9, library builds): the `$name` doors keyed by
      // signature content hash, the per-function callee and segment lists,
      // the registry rows. A must-understand record of this ABI minor, in
      // the fixed order — a reader without it refuses, exactly the law the
      // required kinds live by.
      if (!mustUnderstand) refuse(`record ${kind} carries a clear must-understand bit`);
      if (kind <= lastKind) {
        refuse(kind === lastKind ? `duplicate record ${kind}` : `record ${kind} appears out of the fixed order`);
      }
      lastKind = kind;
      link = readLinkRecord(recordEnd);
      if (p !== recordEnd) {
        refuse(`record ${kind}'s payload was not consumed exactly (${recordEnd - p} trailing bytes)`);
      }
    } else if (kind === ABI_RECORD.core) {
      // The core record (kind 10, library builds): the rho.core registry
      // names the module imports — the core negotiation's list.
      if (!mustUnderstand) refuse(`record ${kind} carries a clear must-understand bit`);
      if (kind <= lastKind) {
        refuse(kind === lastKind ? `duplicate record ${kind}` : `record ${kind} appears out of the fixed order`);
      }
      lastKind = kind;
      core = readCoreRecord(recordEnd);
      if (p !== recordEnd) {
        refuse(`record ${kind}'s payload was not consumed exactly (${recordEnd - p} trailing bytes)`);
      }
    } else if (kind === ABI_RECORD.panicHook) {
      // 1.1's addition, written with a CLEAR must-understand bit: an
      // annotation a 1.0 host skips whole (the forward-compatibility law),
      // a 1.1 host reads — one byte, 1 when the build's reachable code
      // registered a hook. The payload is consumed exactly like every
      // other record's.
      if (kind <= lastKind) {
        refuse(kind === lastKind ? `duplicate record ${kind}` : `record ${kind} appears out of the fixed order`);
      }
      lastKind = kind;
      const flag = readByte();
      if (flag !== 0 && flag !== 1) refuse(`the panic-hook flag reads ${flag} (0 or 1)`);
      hookPath = flag === 1;
      if (p !== recordEnd) {
        refuse(`record ${kind}'s payload was not consumed exactly (${recordEnd - p} trailing bytes)`);
      }
    } else if (kind === ABI_RECORD.asyncExports) {
      // The async exports' ordinals (kind 13, written only when the module
      // exports an async fn, with a clear must-understand bit — an older
      // reader skips it by the record's own length). The order law covers
      // it like every must-understand kind: strictly increasing kinds, once.
      if (kind <= lastKind) {
        refuse(kind === lastKind ? `duplicate record ${kind}` : `record ${kind} appears out of the fixed order`);
      }
      lastKind = kind;
      const count = readU32();
      for (let a = 0; a < count; a++) {
        const name = readName();
        const ordinal = readU32();
        asyncExports.push({ export: name, ordinal });
      }
      if (p !== recordEnd) {
        refuse(`record ${kind}'s payload was not consumed exactly (${recordEnd - p} trailing bytes)`);
      }
    } else if (kind === ABI_RECORD.asyncImports) {
      // The async imports' ordinals (kind 14, written only when the module
      // declares an async extern, with a clear must-understand bit). The
      // order law covers it like every must-understand kind.
      if (kind <= lastKind) {
        refuse(kind === lastKind ? `duplicate record ${kind}` : `record ${kind} appears out of the fixed order`);
      }
      lastKind = kind;
      const count = readU32();
      for (let a = 0; a < count; a++) {
        const rowModule = readName();
        const rowName = readName();
        const ordinal = readU32();
        asyncImports.push({ module: rowModule, name: rowName, ordinal });
      }
      if (p !== recordEnd) {
        refuse(`record ${kind}'s payload was not consumed exactly (${recordEnd - p} trailing bytes)`);
      }
    } else if (kind === ABI_RECORD.variadicExports) {
      // The grammar's other optional record (the producer writes it only
      // when the list is non-empty, with a clear must-understand bit — an
      // older reader skips it by the record's own length). The order law
      // still covers it: strictly increasing kinds, once.
      if (kind <= lastKind) {
        refuse(kind === lastKind ? `duplicate record ${kind}` : `record ${kind} appears out of the fixed order`);
      }
      lastKind = kind;
      const count = readU32();
      for (let v = 0; v < count; v++) variadicExports.push(readName());
      if (p !== recordEnd) {
        refuse(`record ${kind}'s payload was not consumed exactly (${recordEnd - p} trailing bytes)`);
      }
    } else if (kind === ABI_RECORD.docs) {
      // The docs record (abi 1.7, declaration polish): the exports whose
      // declarations carry an attached `///` run — (export name, run) rows,
      // the run one `\n`-joined string. Optional (clear bit; the producer
      // writes it only when some export carries a run). The rows attach to
      // the export table by name: a row naming no export in the table
      // refuses (the section's rows must agree — a declaration generator
      // would have nowhere to render it).
      if (kind <= lastKind) {
        refuse(kind === lastKind ? `duplicate record ${kind}` : `record ${kind} appears out of the fixed order`);
      }
      lastKind = kind;
      const count = readU32();
      const byName = new Map(exports.map((exp) => [exp.name, exp]));
      for (let v = 0; v < count; v++) {
        const name = readName();
        const doc = readName();
        const exp = byName.get(name);
        if (exp === undefined) {
          refuse(`the docs record names '${name}', which the export table carries no row for`);
        }
        exp!.doc = doc;
      }
      if (p !== recordEnd) {
        refuse(`record ${kind}'s payload was not consumed exactly (${recordEnd - p} trailing bytes)`);
      }
    } else if (kind === ABI_RECORD.workerExports) {
      // The worker-exports record (abi 1.7, declaration polish): the
      // exports marked `#[export(worker)]` — a name list. Optional (clear
      // bit; written only when the list is non-empty). The marks attach to
      // the export table by name, same as the docs rows: a name the export
      // table does not carry refuses.
      if (kind <= lastKind) {
        refuse(kind === lastKind ? `duplicate record ${kind}` : `record ${kind} appears out of the fixed order`);
      }
      lastKind = kind;
      const count = readU32();
      const byName = new Map(exports.map((exp) => [exp.name, exp]));
      for (let v = 0; v < count; v++) {
        const name = readName();
        const exp = byName.get(name);
        if (exp === undefined) {
          refuse(`the worker-exports record names '${name}', which the export table carries no row for`);
        }
        exp!.worker = true;
      }
      if (p !== recordEnd) {
        refuse(`record ${kind}'s payload was not consumed exactly (${recordEnd - p} trailing bytes)`);
      }
    } else if (mustUnderstand) {
      // An unknown kind the producer marked must-understand: refuse naming
      // the record number — never guess at what the payload means.
      refuse(`unknown record ${kind} carries the must-understand bit — rebuild with a rho that knows it`);
    }
    // An unknown kind with a clear bit: skip its payload via the record's
    // byte length (the forward-compatibility law) and keep walking.
    p = recordEnd;
  }

  // Every required record appeared exactly once (the order check covered
  // the ones that did); anything missing refuses naming the record.
  for (let kind = 1; kind <= ABI_RECORD.imports; kind++) {
    if (!seen.has(kind)) refuse(`missing required record ${kind}`);
  }

  // The exported types: materialized cycle-tolerantly — a shape that closes
  // a cycle keeps its `type-ref` leaf here (the construction shape is still
  // visible), while a SIGNATURE that reaches it goes uncallable.
  const types = exportedTypeIds.map((id) => materializeTolerant(pool[id]!.tree!));
  // The handle faces: pair each face row's method names with their
  // export-table signature rows (the methods ARE exports; the pairing is
  // the record's law — a name with no row refuses, a row is shared by one
  // name only by construction).
  const handles = handleRows.map(({ id, methods }) => {
    const node = pool[id]!.tree!;
    const typeName = node.kind === "struct" ? node.name : `pool node ${id}`;
    const sigs = methods.map((m) => {
      const row = exports.find((e) => e.name === `${typeName}.${m}`);
      if (row === undefined) {
        refuse(`handle face of '${typeName}' names method '${m}', whose export row the section does not carry`);
      }
      return row!;
    });
    return { typeName, methods: sigs };
  });
  return {
    abiVersion,
    buildId,
    compilerVersion,
    features,
    capabilities,
    exports,
    imports,
    types,
    handles,
    coreVersion,
    hookPath,
    variadicExports,
    asyncExports,
    asyncImports,
    ...(link !== undefined ? { link } : {}),
    ...(core !== undefined ? { core } : {}),
  };

  // -- the type pool --------------------------------------------------------

  /** Parse the pool spanning [cursor, recordEnd); fills `pool`. */
  function readPool(recordEnd: number): void {
    const count = readU32();
    pool.length = 0;
    for (let i = 0; i < count; i++) {
      // The node's frame: an 8-byte structural hash (the node's canonical
      // encoding, FNV-1a — recorded so the later slice's registry reads it
      // without re-deriving it), the body's fixed-width byte length, then
      // the kind byte — the length sits before the kind so an unknown kind
      // is skippable.
      if (p + 12 > recordEnd) refuse(`pool node ${i}'s frame runs past the record's end`);
      p += 8; // the structural hash, recorded
      const bodyLength = readRawU32();
      const nodeEnd = p + bodyLength;
      if (nodeEnd > recordEnd) refuse(`pool node ${i}'s body runs past the record's end`);
      const kindCode = wasm[p++]!;
      const kindName = KIND_BY_CODE[kindCode];
      if (kindName === "struct" || kindName === "enum" || kindName === "option" || kindName === "result") {
        const tree = readNodeBody(kindName, i);
        if (p !== nodeEnd) refuse(`pool node ${i}'s body was not consumed exactly`);
        pool.push({ tree });
      } else if (kindName === undefined) {
        // Unknown node kind: skip the framed body, name the node, and let
        // the exports that reach it go uncallable — never the module.
        pool.push({ unknown: `boundary value kind ${kindCode} (feature 'abi-kind-${kindCode}')` });
      } else {
        // A leaf kind (scalar, string, the arrays) is not a shape: the pool
        // holds the module's concrete types only.
        refuse(`pool node ${i} carries leaf kind ${kindCode} — the pool holds composite shapes only`);
      }
      p = nodeEnd;
    }
  }

  /**
   * One node body: the kind's own payload, with every composite edge as a
   * `{kind: "type-ref"}` leaf naming a smaller node (a by-value edge; the
   * O(1) cycle law). Inline composite kinds in edge position refuse. The
   * element-walking kinds (tuple, array-string, array-ref, map, set — the
   * reserved band's first allocations) parse inline beside the leaves: each
   * payload is self-delimiting (a tuple's element count, an array-ref's one
   * edge, a map's two), so the walk never guesses an extent.
   */
  function readNodeBody(kind: "struct" | "enum" | "option" | "result", self: number): RhoAbiValueType {
    /** One edge: an inline leaf, a walking kind, or a type-ref honoring the smaller-id law. */
    const readEdge = (): RhoAbiValueType => {
      const code = readByte();
      const name = KIND_BY_CODE[code];
      if (name === "scalar") return { kind: "scalar", name: readName() };
      if (name === "string" || name === "bytes" || name === "array-byte") return { kind: name };
      if (
        name === "array-i32" || name === "array-i64" || name === "array-f32" ||
        name === "array-f64" || name === "array-bool" || name === "array-char" ||
        name === "array-string"
      ) {
        return { kind: name };
      }
      if (name === "array-packed") {
        const size = readU32();
        if (size === 0) refuse("an array-packed edge names the element's packed byte size, and 0 is not a size");
        return { kind: "array-packed", size };
      }
      if (name === "tuple") {
        const tupleName = readName();
        const size = readU32();
        const tag = readU32();
        const count = readU32();
        const elems: { offset: number; value: RhoAbiValueType }[] = [];
        for (let j = 0; j < count; j++) {
          const offset = readU32();
          elems.push({ offset, value: readEdge() });
        }
        return { kind: "tuple", name: tupleName, size, tag, elems };
      }
      if (name === "array-ref") return { kind: "array-ref", elem: readEdge() };
      if (name === "map") return { kind: "map", key: readEdge(), value: readEdge() };
      if (name === "set") return { kind: "set", elem: readEdge() };
      if (name === "type-ref") {
        const id = readU32();
        // The by-value law first: a back-reference names the cycle, not the
        // range (a node's own id is never smaller than itself).
        if (id >= self) {
          refuse(
            `pool node ${self} references pool node ${id} — a by-value edge references only smaller ids (a by-value cycle)`,
          );
        }
        if (id >= pool.length) {
          refuse(`pool node ${self} references pool node ${id}, past the pool's end`);
        }
        return { kind: "type-ref", node: id };
      }
      if (name === "handle") {
        // The handle edge (1.5): ONE edge payload, the referenced struct's
        // node. Alone among the edges it may reference ANY id — a handle
        // position may close a shape cycle (the DAG law's handle
        // spelling), because the receiver never builds the shape from the
        // edge; the range check is the pool's end alone.
        const id = readU32();
        if (id >= pool.length) {
          refuse(`pool node ${self} references pool node ${id}, past the pool's end`);
        }
        return { kind: "handle", type: { kind: "type-ref", node: id } };
      }
      if (name === undefined) {
        // The edge alphabet is frozen at this ABI major: an unknown byte in
        // edge position is a refusal naming the number (the node frame
        // cannot recover an unframed edge's extent).
        refuse(`unknown boundary value kind ${code} in edge position`);
      }
      refuse(`boundary value kind ${code} is a pool node kind, not an inline edge`);
    };
    if (kind === "struct") {
      const name = readName();
      const size = readU32();
      const tag = readU32();
      const fieldCount = readU32();
      const fields: RhoAbiStructField[] = [];
      for (let i = 0; i < fieldCount; i++) {
        const fieldName = readName();
        const offset = readU32();
        fields.push({ name: fieldName, offset, value: readEdge() });
      }
      return { kind, name, size, tag, fields };
    }
    if (kind === "enum") {
      const name = readName();
      const size = readU32();
      const tag = readU32();
      const variantCount = readU32();
      const variants: RhoAbiEnumVariant[] = [];
      for (let i = 0; i < variantCount; i++) {
        const variantName = readName();
        const payloadCount = readU32();
        const payloads: RhoAbiEnumVariant["payloads"] = [];
        for (let j = 0; j < payloadCount; j++) {
          const offset = readU32();
          payloads.push({ offset, value: readEdge() });
        }
        variants.push({ name: variantName, payloads });
      }
      return { kind, name, size, tag, variants };
    }
    if (kind === "option") {
      const size = readU32();
      const tag = readU32();
      const offset = readU32();
      return { kind, size, tag, offset, inner: readEdge() };
    }
    const size = readU32();
    const tag = readU32();
    const okOffset = readU32();
    const errOffset = readU32();
    return { kind, size, tag, okOffset, errOffset, ok: readEdge(), err: readEdge() };
  }

  /**
   * Resolve a node-body tree's `type-ref` leaves into the referenced
   * shapes. An unknown referent, or a reference that closes a cycle (the
   * handle case — the shape has no finite descriptor), raises
   * `ExportUncallable` naming why.
   */
  function materialize(value: RhoAbiValueType, at: string, path: Set<number> = new Set()): RhoAbiValueType {
    if (value.kind === "type-ref") {
      const node = pool[value.node]!;
      if (node.unknown !== undefined) {
        throw new ExportUncallable(
          `${at} reaches pool node ${value.node}, which this reader does not know: ${node.unknown}`,
        );
      }
      if (path.has(value.node)) {
        throw new ExportUncallable(
          `${at} closes a cycle at pool node ${value.node} (feature 'handle') — the shape has no finite descriptor`,
        );
      }
      const next = new Set(path);
      next.add(value.node);
      return materialize(node.tree!, at, next);
    }
    if (value.kind === "struct") {
      return { ...value, fields: value.fields.map((f) => ({ ...f, value: materialize(f.value, at, path) })) };
    }
    if (value.kind === "tuple") {
      return { ...value, elems: value.elems.map((e) => ({ offset: e.offset, value: materialize(e.value, at, path) })) };
    }
    if (value.kind === "enum") {
      return {
        ...value,
        variants: value.variants.map((v) => ({
          name: v.name,
          payloads: v.payloads.map((s) => ({ offset: s.offset, value: materialize(s.value, at, path) })),
        })),
      };
    }
    if (value.kind === "handle") {
      const inner = value.type;
      if (inner.kind === "type-ref") {
        const node = pool[inner.node];
        if (node === undefined || node.tree === undefined) {
          throw new Error(`internal: handle edge names pool node ${inner.node}, which has no tree`);
        }
        return { kind: "handle", type: materialize(node.tree!, at, path) };
      }
      return value;
    }
    if (value.kind === "option") return { ...value, inner: materialize(value.inner, at, path) };
    if (value.kind === "result") {
      return { ...value, ok: materialize(value.ok, at, path), err: materialize(value.err, at, path) };
    }
    if (value.kind === "array-ref") return { ...value, elem: materialize(value.elem, at, path) };
    if (value.kind === "map") {
      return { ...value, key: materialize(value.key, at, path), value: materialize(value.value, at, path) };
    }
    if (value.kind === "set") return { ...value, elem: materialize(value.elem, at, path) };
    return value;
  }

  /**
   * The cycle-tolerant materialization the exported-type table reads with:
   * a `type-ref` whose cycle closes stays a leaf (the shape remains
   * visible), an unknown referent stays a leaf naming its reason.
   */
  function materializeTolerant(value: RhoAbiValueType, path: Set<number> = new Set()): RhoAbiValueType {
    if (value.kind === "handle") {
      const inner = value.type;
      if (inner.kind !== "type-ref") return value;
      const node = pool[inner.node]!;
      if (node.unknown !== undefined) return value;
      return { kind: "handle", type: materializeTolerant(node.tree!, path) };
    }
    if (value.kind === "type-ref") {
      const node = pool[value.node]!;
      if (node.unknown !== undefined || path.has(value.node)) return value;
      const next = new Set(path);
      next.add(value.node);
      return materializeTolerant(node.tree!, next);
    }
    if (value.kind === "struct") {
      return { ...value, fields: value.fields.map((f) => ({ ...f, value: materializeTolerant(f.value, path) })) };
    }
    if (value.kind === "tuple") {
      return { ...value, elems: value.elems.map((e) => ({ offset: e.offset, value: materializeTolerant(e.value, path) })) };
    }
    if (value.kind === "enum") {
      return {
        ...value,
        variants: value.variants.map((v) => ({
          name: v.name,
          payloads: v.payloads.map((s) => ({ offset: s.offset, value: materializeTolerant(s.value, path) })),
        })),
      };
    }
    if (value.kind === "option") return { ...value, inner: materializeTolerant(value.inner, path) };
    if (value.kind === "result") {
      return { ...value, ok: materializeTolerant(value.ok, path), err: materializeTolerant(value.err, path) };
    }
    if (value.kind === "array-ref") return { ...value, elem: materializeTolerant(value.elem, path) };
    if (value.kind === "map") {
      return { ...value, key: materializeTolerant(value.key, path), value: materializeTolerant(value.value, path) };
    }
    if (value.kind === "set") return { ...value, elem: materializeTolerant(value.elem, path) };
    return value;
  }

  /** Decode one export's signature rows, or mark the export uncallable. */
  function decodeSignature(
    name: string,
    read: () => { params: RhoAbiValueType[]; paramNames: string[]; result?: RhoAbiValueType },
  ): Pick<RhoAbiExport, "params" | "paramNames" | "paramDefaults" | "result" | "uncallable"> {
    try {
      const raw = read();
      return {
        params: raw.params.map((v) => materialize(v, `export '${name}'`)),
        paramNames: raw.paramNames,
        ...(raw.result !== undefined ? { result: materialize(raw.result, `export '${name}'`) } : {}),
      };
    } catch (error) {
      if (error instanceof ExportUncallable) {
        return { params: [], paramNames: [], uncallable: error.reason };
      }
      throw error;
    }
  }

  /**
   * One EDGE in a signature: the inline leaves, the element-walking kinds
   * (each payload self-delimiting), a type-ref into the pool, and refusals
   * for everything else — a composite kind outside the pool, the reserved
   * range, the refused range (naming the number).
   */
  function readSignatureEdge(): RhoAbiValueType {
    const code = readByte();
    const name = KIND_BY_CODE[code];
    if (name === "scalar") return { kind: "scalar", name: readName() };
    if (name === "string" || name === "bytes" || name === "array-byte") return { kind: name };
    if (
      name === "array-i32" || name === "array-i64" || name === "array-f32" ||
      name === "array-f64" || name === "array-bool" || name === "array-char" ||
      name === "array-string"
    ) {
      return { kind: name };
    }
    if (name === "array-packed") {
      const size = readU32();
      if (size === 0) refuse("an array-packed edge names the element's packed byte size, and 0 is not a size");
      return { kind: "array-packed", size };
    }
    if (name === "tuple") {
      const tupleName = readName();
      const size = readU32();
      const tag = readU32();
      const count = readU32();
      const elems: { offset: number; value: RhoAbiValueType }[] = [];
      for (let j = 0; j < count; j++) {
        const offset = readU32();
        elems.push({ offset, value: readSignatureEdge() });
      }
      return { kind: "tuple", name: tupleName, size, tag, elems };
    }
    if (name === "array-ref") return { kind: "array-ref", elem: readSignatureEdge() };
    if (name === "map") return { kind: "map", key: readSignatureEdge(), value: readSignatureEdge() };
    if (name === "set") return { kind: "set", elem: readSignatureEdge() };
    if (name === "fn") {
      // The fn kind's payload is self-delimiting: the slot count, then
      // offset/value pairs, then the optional result (flag, value, offset).
      // Its slots carry the invoke set only — leaves, no edges to resolve —
      // so materialization returns it unchanged.
      const area = readU32();
      const count = readU32();
      const slots: { offset: number; value: RhoAbiValueType }[] = [];
      for (let j = 0; j < count; j++) {
        const offset = readU32();
        const value = readInvokeEdge();
        if (value === undefined) refuse(`an fn slot carries a kind outside the invoke set`);
        slots.push({ offset, value });
      }
      const hasResult = readByte();
      if (hasResult !== 0 && hasResult !== 1) refuse(`an fn result flag reads ${hasResult} (0 or 1)`);
      if (hasResult === 1) {
        const result = readInvokeEdge();
        if (result === undefined) refuse(`an fn result carries a kind outside the invoke set`);
        const resultOffset = readU32();
        return { kind: "fn", area, slots, result, resultOffset };
      }
      return { kind: "fn", area, slots };
    }
    if (name === "extern-handle") {
      // Self-delimiting like the fn kind: tag, namespace rank, then the two
      // length-prefixed names (the namespace, the declared name).
      const tag = readU32();
      const nsIndex = readU32();
      const ns = readName();
      const handleName = readName();
      return { kind: "extern-handle", size: 20, tag, ns, nsIndex, name: handleName };
    }
    if (name === "dynamic") {
      // Self-delimiting like the extern-handle kind: tag, namespace rank,
      // then the length-prefixed namespace — the declared name is the kind's
      // own constant (`dynamic`), the object size its own (20).
      const tag = readU32();
      const nsIndex = readU32();
      const ns = readName();
      return { kind: "dynamic", size: 20, tag, ns, nsIndex };
    }
    if (name === "type-ref") {
      const id = readU32();
      if (id >= pool.length) refuse(`a signature references pool node ${id}, past the pool's end`);
      return { kind: "type-ref", node: id };
    }
    if (name === "handle") {
      // The handle edge (1.5): the referenced struct's node id — the live
      // instance the host class holds, forwarded never built. Alone among
      // the signature edges it may name any pool id (a handle position may
      // close a shape cycle); the range check is the pool's end alone.
      const id = readU32();
      if (id >= pool.length) refuse(`a signature references pool node ${id}, past the pool's end`);
      return { kind: "handle", type: { kind: "type-ref", node: id } };
    }
    if (name === undefined) {
      if (code >= 128) refuse(`boundary value kind ${code} is in the refused range (128..255)`);
      refuse(`reserved boundary value kind ${code} (25..127 is reserved)`);
    }
    refuse(`boundary value kind ${code} is a pool node kind — a signature carries it through 'type-ref'`);
  }

  /**
   * One INVOKE-SET leaf (the kinds an fn signature's slots may carry): the
   * scalars, string, Bytes and the byte/typed-array kinds. Everything else
   * — a composite, a collection, a nested fn, a type-ref — answers
   * undefined; the caller refuses naming the slot.
   */
  function readInvokeEdge(): RhoAbiValueType | undefined {
    const code = readByte();
    const name = KIND_BY_CODE[code];
    if (name === "scalar") return { kind: "scalar", name: readName() };
    if (name === "string" || name === "bytes" || name === "array-byte") return { kind: name };
    if (
      name === "array-i32" || name === "array-i64" || name === "array-f32" ||
      name === "array-f64" || name === "array-bool" || name === "array-char"
    ) {
      return { kind: name };
    }
    return undefined;
  }

  /**
   * Decode one default-parameter row: 0 scalar (the prim name, then the
   * value in its own width), 1 string (length-prefixed UTF-8).
   */
  function readParamDefault(): ParamDefault {
    const row = readByte();
    if (row === 0) {
      const name = readName();
      if (name === "bool") return { kind: "scalar", name, value: readByte() !== 0 };
      if (name === "i64") return { kind: "scalar", name, value: readS64() };
      if (name === "f32") return { kind: "scalar", name, value: readF32() };
      if (name === "f64") return { kind: "scalar", name, value: readF64() };
      // A u32 default spells its bit pattern; the JS value is the UNSIGNED
      // reading (0xFFFFFFFFu32 fills 4294967295, never -1).
      if (name === "u32") return { kind: "scalar", name, value: readS32() >>> 0 };
      return { kind: "scalar", name, value: readS32() };
    }
    if (row === 1) return { kind: "string", value: readName() };
    refuse(`a default row carries row byte ${row} (0 scalar, 1 string)`);
  }

  function readExports(): RhoAbiExport[] {
    const count = readU32();
    const rows: RhoAbiExport[] = [];
    for (let k = 0; k < count; k++) {
      const name = readName();
      const kindByte = readByte();
      if (kindByte !== KIND_FN && kindByte !== KIND_TABLE && kindByte !== KIND_MEMORY && kindByte !== KIND_GLOBAL) {
        refuse(`export '${name}' carries export-kind byte ${kindByte} (0 fn, 1 table, 2 memory, 3 global)`);
      }
      const paramCount = readU32();
      const paramNames: string[] = [];
      const paramDefaults: (ParamDefault | undefined)[] = new Array(paramCount).fill(undefined);
      let anyDefault = false;
      const rawParams: RhoAbiValueType[] = [];
      const rawResult: RhoAbiValueType[] = [];
      for (let i = 0; i < paramCount; i++) {
        rawParams.push(readSignatureEdge());
        paramNames.push(readName());
        // The trailing default: a has-default byte, then the folded
        // constant value when set. The import table carries no such bytes
        // (an extern refuses defaults), so only the export walk reads them.
        const hasDefault = readByte();
        if (hasDefault !== 0 && hasDefault !== 1) refuse(`a has-default byte reads ${hasDefault} (0 or 1)`);
        if (hasDefault === 1) {
          paramDefaults[i] = readParamDefault();
          anyDefault = true;
        }
      }
      const hasResult = readByte();
      if (hasResult !== 0 && hasResult !== 1) refuse(`a has-result byte reads ${hasResult} (0 or 1)`);
      if (hasResult === 1) rawResult.push(readSignatureEdge());
      const sig = decodeSignature(name, () => ({
        params: rawParams,
        paramNames,
        ...(rawResult.length === 1 ? { result: rawResult[0] } : {}),
      }));
      rows.push({
        name,
        kind: kindByte === KIND_MEMORY ? "memory" : kindByte === KIND_GLOBAL ? "global" : kindByte === KIND_TABLE ? "table" : "fn",
        ...sig,
        ...(anyDefault ? { paramDefaults } : {}),
      });
    }
    return rows;
  }

  function readImports(): RhoAbiImport[] {
    const count = readU32();
    const rows: RhoAbiImport[] = [];
    for (let k = 0; k < count; k++) {
      const impModule = readName();
      const impName = readName();
      const paramCount = readU32();
      const paramNames: string[] = [];
      const rawParams: RhoAbiValueType[] = [];
      const rawResult: RhoAbiValueType[] = [];
      for (let i = 0; i < paramCount; i++) {
        rawParams.push(readSignatureEdge());
        paramNames.push(readName());
      }
      const hasResult = readByte();
      if (hasResult !== 0 && hasResult !== 1) refuse(`a has-result byte reads ${hasResult} (0 or 1)`);
      if (hasResult === 1) rawResult.push(readSignatureEdge());
      // The optional cells: a 0 byte spells the hard import every earlier
      // row carried; a 1 byte spells the `optional` extern, whose row then
      // carries the slot's index in the module's exported `rho_optional`
      // table — the loader binds the pair by writing that slot after
      // instantiation, and leaves it null when the host omits the group.
      const optionalByte = readByte();
      if (optionalByte !== 0 && optionalByte !== 1) refuse(`an optional byte reads ${optionalByte} (0 or 1)`);
      const optional = optionalByte === 1 ? { slot: readU32() } : undefined;
      // The throws cell: a 0 byte spells the default law (a host exception
      // propagates out of the export call uncaptured); a 1 spells a
      // `throws`-marked group — the boundary catches the exception and
      // answers the row's own result composite (Result[T, JsError]).
      const throwsByte = readByte();
      if (throwsByte !== 0 && throwsByte !== 1) refuse(`a throws byte reads ${throwsByte} (0 or 1)`);
      const throws = throwsByte === 1 ? true : undefined;
      // The row is consumed whole before the pool references resolve, so an
      // uncallable import cannot leave the cursor mid-row.
      const at = `import '${impModule}.${impName}'`;
      let sig: ReturnType<typeof decodeSignature>;
      try {
        sig = {
          params: rawParams.map((v) => materialize(v, at)),
          paramNames,
          ...(rawResult.length === 1 ? { result: materialize(rawResult[0]!, at) } : {}),
        };
      } catch (error) {
        if (!(error instanceof ExportUncallable)) throw error;
        sig = { params: [], paramNames: [], uncallable: error.reason };
      }
      rows.push({
        module: impModule,
        name: impName,
        ...sig,
        ...(optional !== undefined ? { optional } : {}),
        ...(throws !== undefined ? { throws } : {}),
      });
    }
    return rows;
  }

  /**
   * The link record (kind 9): the library build's cross-module surface —
   * `u32 importFuncCount`, the doors (`u32 count`, per door `name`,
   * `u32 funcIndex`, fixed-width `u64` signature hash), the per-function
   * pruning lists (`u32 funcCount`, per function the callees then the data
   * segments), the module-level kept segments, and the registry rows (tag,
   * hash). Every index is a plain u32 LEB; every hash is fixed-width
   * little-endian u64, the byte identity law.
   */
  function readLinkRecord(recordEnd: number): RhoAbiLink {
    const importFuncCount = readU32();
    const doorCount = readU32();
    const doors: RhoAbiLinkDoor[] = [];
    for (let i = 0; i < doorCount; i++) {
      const name = readName();
      const funcIndex = readU32();
      if (p + 8 > recordEnd) refuse(`door '${name}'s hash runs past the record's end`);
      let hash = 0n;
      for (let b = 0; b < 8; b++) hash |= BigInt(readByte()) << BigInt(8 * b);
      if (funcIndex < importFuncCount) {
        refuse(`door '${name}' names function ${funcIndex}, inside the import span`);
      }
      doors.push({ name, funcIndex, signatureHash: hash.toString(16).padStart(16, "0") });
    }
    const funcCount = readU32();
    const funcs: RhoAbiLinkFuncEdges[] = [];
    for (let i = 0; i < funcCount; i++) {
      const calleeCount = readU32();
      const callees: number[] = [];
      for (let c = 0; c < calleeCount; c++) callees.push(readU32());
      const segCount = readU32();
      const segments: number[] = [];
      for (const _s of Array.from({ length: segCount })) segments.push(readU32());
      funcs.push({ callees, segments });
    }
    const keptCount = readU32();
    const keptSegments: number[] = [];
    for (let i = 0; i < keptCount; i++) keptSegments.push(readU32());
    const registryCount = readU32();
    const registry: { tag: number; hash: string }[] = [];
    for (let i = 0; i < registryCount; i++) {
      const tag = readU32();
      if (p + 8 > recordEnd) refuse(`registry row ${i}'s hash runs past the record's end`);
      let hash = 0n;
      for (let b = 0; b < 8; b++) hash |= BigInt(readByte()) << BigInt(8 * b);
      registry.push({ tag, hash: hash.toString(16).padStart(16, "0") });
    }
    void recordEnd;
    return { importFuncCount, doors, funcs, keptSegments, registry };
  }

  /** The core record (kind 10): the rho.core registry names, in import order. */
  function readCoreRecord(recordEnd: number): RhoAbiCoreRequires {
    const count = readU32();
    const names: string[] = [];
    for (let i = 0; i < count; i++) names.push(readName());
    void recordEnd;
    return { names };
  }
}
