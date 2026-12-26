/**
 * The canonical ABI planner (componentabi.ts): the flatten, layout and
 * signature laws the component face's core exports speak — pinned at the
 * planner, where every rule is a pure function over the boundary shapes the
 * `rho_abi` section spells. The end-to-end crossings these laws serve run in
 * component.test.ts; here the wire arithmetic itself is the surface: the
 * refusal walk, the discriminant ladder, the canonical memory layouts, the
 * flat slot lists with their join and padding rules, and the 16-word budget
 * that flips a signature into the memory mode.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_FLAT_PARAMS,
  componentRefusal,
  discriminantSize,
  flattenType,
  memLayout,
  planSignature,
  variantLayout,
} from "../src/index.js";
import type { RhoAbiValueType } from "../src/index.js";

const S = (name: string): RhoAbiValueType => ({ kind: "scalar", name });
const STR: RhoAbiValueType = { kind: "string" };
const BYTES: RhoAbiValueType = { kind: "bytes" };
const BYTE_LIST: RhoAbiValueType = { kind: "array-byte" };
const I32_LIST: RhoAbiValueType = { kind: "array-i32" };
const STRING_LIST: RhoAbiValueType = { kind: "array-string" };

describe("componentabi: MAX_FLAT_PARAMS", () => {
  it("the slot budget is the canonical 16 words", () => {
    assert.equal(MAX_FLAT_PARAMS, 16);
  });
});

describe("componentabi: discriminantSize", () => {
  it("the ladder spells u8 to 256 cases, u16 to 65536, u32 beyond", () => {
    assert.equal(discriminantSize(1), 1);
    assert.equal(discriminantSize(2), 1);
    assert.equal(discriminantSize(256), 1);
    assert.equal(discriminantSize(257), 2);
    assert.equal(discriminantSize(65536), 2);
    assert.equal(discriminantSize(65537), 4);
  });
});

describe("componentabi: componentRefusal", () => {
  it("the flat boundary set crosses: scalars, string, bytes and the rich lists", () => {
    for (const shape of [
      S("i32"),
      S("i64"),
      S("f32"),
      S("f64"),
      S("byte"),
      S("u8"),
      S("i8"),
      S("u16"),
      S("i16"),
      S("bool"),
      S("char"),
      S("u32"),
      S("u64"),
      STR,
      BYTES,
      BYTE_LIST,
      I32_LIST,
      STRING_LIST,
      { kind: "array-i64" } as RhoAbiValueType,
      { kind: "array-f32" } as RhoAbiValueType,
      { kind: "array-f64" } as RhoAbiValueType,
      { kind: "array-bool" } as RhoAbiValueType,
      { kind: "array-char" } as RhoAbiValueType,
    ]) {
      assert.equal(componentRefusal(shape), undefined, `${shape.kind} crosses`);
    }
  });

  it("the refused kinds answer by name (the five rows the whole face shares)", () => {
    // The five kinds themselves are pinned against the real pipeline in
    // component.test.ts's refusals suite; this file keeps one row per kind
    // beside the walks below so the table reads whole.
    assert.equal(
      componentRefusal({ kind: "handle", type: S("i32") } as RhoAbiValueType),
      "handle",
    );
    assert.equal(
      componentRefusal({ kind: "fn", area: 0, slots: [] } as RhoAbiValueType),
      "closure",
    );
    assert.equal(
      componentRefusal({
        kind: "map",
        key: S("i32"),
        value: S("i32"),
      } as RhoAbiValueType),
      "map",
    );
    assert.equal(
      componentRefusal({ kind: "set", elem: S("i32") } as RhoAbiValueType),
      "set",
    );
    assert.equal(
      componentRefusal({ kind: "type-ref", node: 1 } as RhoAbiValueType),
      "cyclic shape",
    );
  });

  it("a refused kind refuses through every carrier: structs, tuples, options, results, enums and arrays", () => {
    const map = {
      kind: "map",
      key: S("i32"),
      value: S("i32"),
    } as RhoAbiValueType;
    const carrier: RhoAbiValueType[] = [
      {
        kind: "struct",
        name: "Bad",
        size: 16,
        tag: 1,
        fields: [{ name: "m", offset: 12, value: map }],
      },
      {
        kind: "tuple",
        name: "",
        size: 0,
        tag: 0,
        elems: [
          { offset: 0, value: S("i32") },
          { offset: 0, value: map },
        ],
      },
      { kind: "option", size: 0, tag: 0, offset: 0, inner: map },
      {
        kind: "result",
        size: 0,
        tag: 0,
        okOffset: 4,
        errOffset: 4,
        ok: S("i32"),
        err: map,
      },
      {
        kind: "enum",
        name: "",
        size: 0,
        tag: 0,
        variants: [
          { name: "A", payloads: [{ offset: 0, value: map }] },
          { name: "B", payloads: [] },
        ],
      },
      { kind: "array-ref", elem: map },
    ];
    for (const shape of carrier) {
      assert.equal(
        componentRefusal(shape),
        "map",
        `${shape.kind} carries the refusal to the whole value`,
      );
    }
  });

  it("a clean payload inside every carrier crosses", () => {
    const carriers: RhoAbiValueType[] = [
      {
        kind: "struct",
        name: "Ok",
        size: 8,
        tag: 1,
        fields: [{ name: "x", offset: 4, value: S("i32") }],
      },
      {
        kind: "tuple",
        name: "",
        size: 0,
        tag: 0,
        elems: [
          { offset: 0, value: S("i32") },
          { offset: 0, value: STR },
        ],
      },
      { kind: "option", size: 0, tag: 0, offset: 0, inner: S("i64") },
      {
        kind: "result",
        size: 0,
        tag: 0,
        okOffset: 4,
        errOffset: 4,
        ok: S("i32"),
        err: STR,
      },
      {
        kind: "array-ref",
        elem: {
          kind: "struct",
          name: "P",
          size: 8,
          tag: 1,
          fields: [{ name: "x", offset: 4, value: S("i32") }],
        },
      },
    ];
    for (const shape of carriers)
      assert.equal(componentRefusal(shape), undefined, `${shape.kind} crosses`);
  });

  it("the handle-name law refuses a named struct at any depth, and only by name", () => {
    const handles = new Set(["Counter"]);
    const counterShape: RhoAbiValueType = {
      kind: "struct",
      name: "Counter",
      size: 16,
      tag: 1,
      fields: [{ name: "value", offset: 12, value: S("i32") }],
    };
    const carriers: RhoAbiValueType[] = [
      counterShape,
      {
        kind: "tuple",
        name: "",
        size: 0,
        tag: 0,
        elems: [{ offset: 0, value: counterShape }],
      },
      { kind: "option", size: 0, tag: 0, offset: 0, inner: counterShape },
      { kind: "array-ref", elem: counterShape },
    ];
    for (const shape of carriers) {
      assert.equal(
        componentRefusal(shape, handles),
        "handle",
        `${shape.kind} reaches the named handle type`,
      );
      assert.equal(
        componentRefusal(shape),
        undefined,
        `without the list the same ${shape.kind} crosses`,
      );
    }
    // Another struct's name is not on the list: it crosses beside the refusal.
    const other: RhoAbiValueType = { ...counterShape, name: "Plain" };
    assert.equal(componentRefusal(other, handles), undefined);
  });

  it("a kind outside the boundary vocabulary refuses with the unknown-pool kind", () => {
    // No real shape spells an unknown kind — the producer refuses one at the
    // seed — so the arm is pinned with a synthetic spelling: the walk's own
    // default is the one truth a future kind falls into.
    assert.equal(
      componentRefusal({ kind: "mystery" } as never),
      "unknown pool kind",
    );
  });
});

describe("componentabi: memLayout", () => {
  it("the boundary scalars spell the C-family widths", () => {
    // [name, size, align, flat word] — the cell's own three facts.
    const cells: [string, number, number, string][] = [
      ["byte", 1, 1, "i32"],
      ["u8", 1, 1, "i32"],
      ["i8", 1, 1, "i32"],
      ["bool", 1, 1, "i32"],
      ["u16", 2, 2, "i32"],
      ["i16", 2, 2, "i32"],
      ["i32", 4, 4, "i32"],
      ["u32", 4, 4, "i32"],
      ["char", 4, 4, "i32"],
      ["i64", 8, 8, "i64"],
      ["u64", 8, 8, "i64"],
      ["f32", 4, 4, "f32"],
      ["f64", 8, 8, "f64"],
    ];
    for (const [name, size, align, val] of cells) {
      assert.deepEqual(
        memLayout(S(name)),
        { size, align, val },
        `${name}'s canonical cell`,
      );
    }
  });

  it("every list form rides the (ptr, count) pair", () => {
    for (const shape of [
      STR,
      BYTES,
      BYTE_LIST,
      I32_LIST,
      STRING_LIST,
      { kind: "map", key: S("i32"), value: S("i32") } as RhoAbiValueType,
      { kind: "set", elem: S("i32") } as RhoAbiValueType,
    ]) {
      assert.deepEqual(
        memLayout(shape),
        { size: 8, align: 4 },
        `${shape.kind} is 8 bytes at align 4`,
      );
    }
  });

  it("a record lays its members out at their natural offsets", () => {
    const layout = memLayout({
      kind: "struct",
      name: "P",
      size: 0,
      tag: 0,
      fields: [
        { name: "a", offset: 0, value: S("byte") },
        { name: "b", offset: 0, value: S("i64") },
        { name: "c", offset: 0, value: S("i32") },
      ],
    });
    assert.deepEqual(layout, {
      size: 24,
      align: 8,
      members: [
        { offset: 0, value: S("byte") },
        { offset: 8, value: S("i64") },
        { offset: 16, value: S("i32") },
      ],
    });
    // A nested struct is one member: the outer layout rides the inner's.
    const nested = memLayout({
      kind: "struct",
      name: "Outer",
      size: 0,
      tag: 0,
      fields: [
        {
          name: "in",
          offset: 0,
          value: {
            kind: "struct",
            name: "In",
            size: 0,
            tag: 0,
            fields: [{ name: "x", offset: 0, value: S("byte") }],
          },
        },
        { name: "b", offset: 0, value: S("i64") },
      ],
    });
    assert.deepEqual(nested, {
      size: 16,
      align: 8,
      members: [
        {
          offset: 0,
          value: {
            kind: "struct",
            name: "In",
            size: 0,
            tag: 0,
            fields: [{ name: "x", offset: 0, value: S("byte") }],
          },
        },
        { offset: 8, value: S("i64") },
      ],
    });
  });

  it("a variant lays the discriminant first, the widest payload after the aligned gap", () => {
    // An option over i64: the u8 discriminant pads to the payload's 8-alignment.
    const opt = variantLayout({
      kind: "option",
      size: 0,
      tag: 0,
      offset: 0,
      inner: S("i64"),
    });
    assert.deepEqual(opt, {
      size: 16,
      align: 8,
      discrSize: 1,
      payloadOffset: 8,
      cases: [{ members: [{ offset: 8, value: S("i64") }] }, { members: [] }],
    });
    // An enum whose cases carry different widths: both members sit at the
    // same payload offset, each case walked on its own.
    const mixed = variantLayout({
      kind: "enum",
      name: "",
      size: 0,
      tag: 0,
      variants: [
        { name: "Named", payloads: [{ offset: 0, value: STR }] },
        { name: "Small", payloads: [{ offset: 0, value: S("byte") }] },
      ],
    });
    assert.deepEqual(mixed, {
      size: 12,
      align: 4,
      discrSize: 1,
      payloadOffset: 4,
      cases: [
        { members: [{ offset: 4, value: STR }] },
        { members: [{ offset: 4, value: S("byte") }] },
      ],
    });
    // A result's ok/err pair walks the same way.
    const res = variantLayout({
      kind: "result",
      size: 0,
      tag: 0,
      okOffset: 0,
      errOffset: 0,
      ok: S("i64"),
      err: STR,
    });
    assert.deepEqual(res, {
      size: 16,
      align: 8,
      discrSize: 1,
      payloadOffset: 8,
      cases: [
        { members: [{ offset: 8, value: S("i64") }] },
        { members: [{ offset: 8, value: STR }] },
      ],
    });
  });

  it("a refused kind has no layout", () => {
    assert.equal(
      memLayout({ kind: "handle", type: S("i32") } as RhoAbiValueType),
      undefined,
    );
    assert.equal(
      memLayout({ kind: "fn", area: 0, slots: [] } as RhoAbiValueType),
      undefined,
    );
    assert.equal(
      memLayout({ kind: "type-ref", node: 1 } as RhoAbiValueType),
      undefined,
    );
    assert.equal(
      memLayout(S("zzz")),
      undefined,
      "an unknown scalar name has no cell",
    );
    // A record reaching a refused member has no layout either (a map or set
    // member does refuse nothing here — the pair layouts as always).
    assert.equal(
      memLayout({
        kind: "struct",
        name: "Bad",
        size: 0,
        tag: 0,
        fields: [
          {
            name: "m",
            offset: 0,
            value: { kind: "handle", type: S("i32") } as RhoAbiValueType,
          },
        ],
      }),
      undefined,
    );
  });
});

describe("componentabi: flattenType", () => {
  it("a scalar is one word at its width", () => {
    assert.deepEqual(flattenType(S("i32")), ["i32"]);
    assert.deepEqual(flattenType(S("byte")), ["i32"]);
    assert.deepEqual(flattenType(S("bool")), ["i32"]);
    assert.deepEqual(flattenType(S("char")), ["i32"]);
    assert.deepEqual(flattenType(S("i64")), ["i64"]);
    assert.deepEqual(flattenType(S("f32")), ["f32"]);
    assert.deepEqual(flattenType(S("f64")), ["f64"]);
  });

  it("every list form flattens to the (ptr, count) pair", () => {
    for (const shape of [STR, BYTES, BYTE_LIST, I32_LIST, STRING_LIST]) {
      assert.deepEqual(
        flattenType(shape),
        ["i32", "i32"],
        `${shape.kind} is two words`,
      );
    }
  });

  it("a record flattens to its members' words in order", () => {
    assert.deepEqual(
      flattenType({
        kind: "tuple",
        name: "",
        size: 0,
        tag: 0,
        elems: [
          { offset: 0, value: S("i32") },
          { offset: 0, value: STR },
          { offset: 0, value: S("i64") },
        ],
      }),
      ["i32", "i32", "i32", "i64"],
    );
    assert.deepEqual(
      flattenType({
        kind: "struct",
        name: "P",
        size: 0,
        tag: 0,
        fields: [
          { name: "x", offset: 0, value: S("i32") },
          { name: "y", offset: 0, value: S("i64") },
        ],
      }),
      ["i32", "i64"],
    );
  });

  it("a variant is the discriminant plus the joined slot words", () => {
    // An option over i64: the none case carries nothing, the some case one
    // i64 — the slot keeps the widest word.
    assert.deepEqual(
      flattenType({
        kind: "option",
        size: 0,
        tag: 0,
        offset: 0,
        inner: S("i64"),
      }),
      ["i32", "i64"],
    );
    // An option over i32: no join needed.
    assert.deepEqual(
      flattenType({
        kind: "option",
        size: 0,
        tag: 0,
        offset: 0,
        inner: S("i32"),
      }),
      ["i32", "i32"],
    );
    // A heap payload's canonical form is its own flat expansion: an option
    // over string pads to the pair.
    assert.deepEqual(
      flattenType({ kind: "option", size: 0, tag: 0, offset: 0, inner: STR }),
      ["i32", "i32", "i32"],
    );
    // Two differing numeric slot types join to i64: f32 against i64.
    assert.deepEqual(
      flattenType({
        kind: "enum",
        name: "",
        size: 0,
        tag: 0,
        variants: [
          { name: "A", payloads: [{ offset: 0, value: S("f32") }] },
          { name: "B", payloads: [{ offset: 0, value: S("i64") }] },
        ],
      }),
      ["i32", "i64"],
    );
    // byte against i64 joins the same way.
    assert.deepEqual(
      flattenType({
        kind: "enum",
        name: "",
        size: 0,
        tag: 0,
        variants: [
          { name: "A", payloads: [{ offset: 0, value: S("byte") }] },
          { name: "B", payloads: [{ offset: 0, value: S("i64") }] },
        ],
      }),
      ["i32", "i64"],
    );
  });

  it("a refused kind has no flat form", () => {
    assert.equal(
      flattenType({ kind: "handle", type: S("i32") } as RhoAbiValueType),
      undefined,
    );
    assert.equal(
      flattenType({ kind: "fn", area: 0, slots: [] } as RhoAbiValueType),
      undefined,
    );
    assert.equal(
      flattenType({ kind: "type-ref", node: 1 } as RhoAbiValueType),
      undefined,
    );
    assert.equal(flattenType(S("zzz")), undefined);
    // A record reaching a refused member has no flat form either.
    assert.equal(
      flattenType({
        kind: "tuple",
        name: "",
        size: 0,
        tag: 0,
        elems: [
          {
            offset: 0,
            value: { kind: "handle", type: S("i32") } as RhoAbiValueType,
          },
        ],
      }),
      undefined,
    );
  });
});

describe("componentabi: planSignature", () => {
  it("a list inside the 16-word budget stays flat", () => {
    const plan = planSignature(
      Array.from({ length: 16 }, () => S("i32")),
      undefined,
    );
    assert.deepEqual(plan, {
      params: Array.from({ length: 16 }, () => "i32"),
      paramsInMemory: false,
      results: [],
      resultIsArea: false,
    });
    // Mixed widths count their own words: four i64s and a string ride 16.
    const mixed = planSignature(
      [S("i64"), S("i64"), S("i64"), S("i64"), STR],
      undefined,
    );
    assert.deepEqual(mixed, {
      params: ["i64", "i64", "i64", "i64", "i32", "i32"],
      paramsInMemory: false,
      results: [],
      resultIsArea: false,
    });
  });

  it("a list past the budget lowers into memory: one pointer, whatever the overflow", () => {
    // 17 scalars.
    const scalars = planSignature(
      Array.from({ length: 17 }, () => S("i32")),
      undefined,
    );
    assert.deepEqual(scalars, {
      params: ["i32"],
      paramsInMemory: true,
      results: [],
      resultIsArea: false,
    });
    // 15 scalars plus a string pair rides 17 words — the same memory mode.
    const mixed = planSignature(
      [...Array.from({ length: 15 }, () => S("i32")), STR],
      undefined,
    );
    assert.deepEqual(mixed, {
      params: ["i32"],
      paramsInMemory: true,
      results: [],
      resultIsArea: false,
    });
    // The memory mode keeps the result law: a string result rides the area
    // beside the packed parameters.
    const withResult = planSignature(
      Array.from({ length: 17 }, () => S("i32")),
      STR,
    );
    assert.deepEqual(withResult, {
      params: ["i32"],
      paramsInMemory: true,
      results: ["i32"],
      resultIsArea: true,
    });
  });

  it("the result law: unit empty, one word flat, anything wider an area pointer", () => {
    assert.deepEqual(planSignature([], undefined), {
      params: [],
      paramsInMemory: false,
      results: [],
      resultIsArea: false,
    });
    assert.deepEqual(planSignature([], S("i32")), {
      params: [],
      paramsInMemory: false,
      results: ["i32"],
      resultIsArea: false,
    });
    assert.deepEqual(planSignature([], S("i64")), {
      params: [],
      paramsInMemory: false,
      results: ["i64"],
      resultIsArea: false,
    });
    assert.deepEqual(planSignature([], S("f64")), {
      params: [],
      paramsInMemory: false,
      results: ["f64"],
      resultIsArea: false,
    });
    assert.deepEqual(planSignature([], STR), {
      params: [],
      paramsInMemory: false,
      results: ["i32"],
      resultIsArea: true,
    });
    assert.deepEqual(
      planSignature([], {
        kind: "struct",
        name: "P",
        size: 0,
        tag: 0,
        fields: [
          { name: "x", offset: 0, value: S("i32") },
          { name: "y", offset: 0, value: S("i32") },
        ],
      }),
      {
        params: [],
        paramsInMemory: false,
        results: ["i32"],
        resultIsArea: true,
      },
    );
  });

  it("a shape without a flat form refuses the plan; the caller omits the export", () => {
    // map and set flatten at the plan level (the refusal walk names them
    // first); the plan's own refusal is the no-flat-form walk: handle, fn,
    // type-ref, an unknown scalar.
    assert.equal(
      planSignature(
        [{ kind: "handle", type: S("i32") } as RhoAbiValueType],
        undefined,
      ),
      undefined,
    );
    assert.equal(
      planSignature(
        [{ kind: "fn", area: 0, slots: [] } as RhoAbiValueType],
        undefined,
      ),
      undefined,
    );
    assert.equal(
      planSignature(
        [{ kind: "type-ref", node: 1 } as RhoAbiValueType],
        undefined,
      ),
      undefined,
    );
    assert.equal(planSignature([S("zzz")], undefined), undefined);
    // A clean parameter beside the refused one refuses the whole plan too.
    assert.equal(
      planSignature(
        [S("i32"), { kind: "handle", type: S("i32") } as RhoAbiValueType],
        undefined,
      ),
      undefined,
    );
  });
});
