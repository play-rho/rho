// The shared-library claims: the `rho build --lib --shared` shape — the
// auto-core artifact set — built by the REAL CLI into a scratch dir and
// loaded npm-less in-repo (the loader's bare "@play-rho/runtime" import
// resolves through the workspace, the same shape
// packages/cli/test/lib-shared.test.mjs drives). Each probe pins one
// claim: the zero-configuration load (no options.core anywhere — the
// runtime's createCore acquires the default core), values round-tripping
// with the heap back at zero, a foreign core's version mismatch refused
// by name, and two shared libraries composing in one app.
//
// Part of the claimcheck registry: tools/claim-registry.mjs assembles the
// one P array from these area files, in registry order.

// Each probe: name, source, expected stdout (string, may be ""), expected
// main() return. The marker in the expected-output slot ("LIB-SHARED"
// here) selects the specialized pass the runner in tools/claimcheck.mjs
// carries.

/** The printing, computing library of the single-lib probes. */
const GREETER = [
  "pub fn greet(name: string) -> string {",
  '  "hello " + name',
  "}",
  "",
  "pub fn shout(text: string) {",
  '  print(text + "!");',
  "}",
  "",
  "pub fn twice(x: i32) -> i32 {",
  "  x * 2",
  "}",
  "",
  "pub fn widen(x: i32) -> i64 {",
  "  (x as i64) * 1000",
  "}",
  "",
].join("\n");

/** The second library of the two-libs probe: its own tiny surface. */
const COUNTER = [
  "pub fn bump(x: i32) -> i32 {",
  "  x + 1",
  "}",
  "",
].join("\n");

/** The refusal's message: the module's required major and the offered one. */
const MAJOR_MISMATCH = (required, offered) =>
  `core major mismatch — this module requires core major ${required}, the core instance reports major ${offered}`;

export const libshared = [
  // The zero-configuration load: the artifact set names the shared flavor
  // (the loader's createCore leg, the optional-core declarations), and
  // the load call carries NO options at all — the
  // runtime's createCore acquires the default core, real calls cross the
  // boundary, and the heap reports zero live objects.
  ["lib/shared-loads-without-core", GREETER, "LIB-SHARED", {
    libs: [{ name: "greeter", source: GREETER }],
    run: async (libs) => {
      const g = libs[0];
      const { manifest, loader } = g;
      // The generated package document carries no marker: the shipped
      // entry IS the shared flavor, and the loader's auto-core leg is the
      // flavor's own proof (the manifest.rho marker is gone).
      if (manifest.rho !== undefined) throw new Error("the generated package document carries no marker, got " + JSON.stringify(manifest.rho));
      if (!/CORE = await createCore\(\{ write, read \}\);/.test(loader)) throw new Error("the loader text carries no createCore auto leg");
      if (!/import \{[^}]*createCore[^}]*\} from "@play-rho\/runtime";/.test(loader)) throw new Error("the loader does not import createCore from the runtime package");
      const lib = await g.mod.default();
      if (lib.twice(21) !== 42) throw new Error("twice(21) = " + lib.twice(21) + ", want 42");
      if (lib.greet("shared") !== "hello shared") throw new Error("greet answered " + JSON.stringify(lib.greet("shared")));
      const live = lib.liveObjects();
      if (live !== 0) throw new Error("leaked " + live + " objects");
      return lib.twice(21);
    },
    want: 42,
  }],
  // Values round-trip across the shared boundary with the default core:
  // scalars both ways, the wide i64 riding the bigint, the string coming
  // back spelled, and a print the CORE helper formats landing on the
  // caller's own sink — the auto-acquired core bound this call's write.
  ["lib/shared-values-roundtrip", GREETER, "LIB-SHARED", {
    libs: [{ name: "greeter", source: GREETER }],
    run: async (libs) => {
      const sink = [];
      const lib = await libs[0].mod.default({ write: (text, fd) => sink.push([fd, text]) });
      if (lib.twice(21) !== 42) throw new Error("twice(21) = " + lib.twice(21) + ", want 42");
      if (lib.widen(3) !== 3000n) throw new Error("widen(3) = " + lib.widen(3) + ", want 3000n");
      const back = lib.greet("round trip");
      if (back !== "hello round trip") throw new Error("greet answered " + JSON.stringify(back));
      lib.shout("through the core");
      if (JSON.stringify(sink) !== JSON.stringify([[1, "through the core!"]])) {
        throw new Error("the print landed as " + JSON.stringify(sink) + ', want [[1, "through the core!"]]');
      }
      const live = lib.liveObjects();
      if (live !== 0) throw new Error("leaked " + live + " objects");
      return back;
    },
    want: "hello round trip",
  }],
  // The explicit override stays the law: a runtime createCore core loads
  // and calls; a FOREIGN core — the real functions, another identity —
  // refuses with the named mismatch, the module's required major and the
  // offered core's major both spelled.
  ["lib/shared-foreign-core-refused", GREETER, "LIB-SHARED", {
    libs: [{ name: "greeter", source: GREETER }],
    run: async (libs) => {
      const runtime = await import("@play-rho/runtime");
      const core = await runtime.createCore();
      const lib = await libs[0].mod.default({ core });
      if (lib.twice(5) !== 10) throw new Error("twice(5) through the explicit core = " + lib.twice(5) + ", want 10");
      const foreign = { ...core, __rho_core_version: () => 2n << 32n };
      let refused = null;
      try {
        await libs[0].mod.default({ core: foreign });
      } catch (err) {
        refused = err;
      }
      if (refused === null) throw new Error("the foreign core must be refused, loaded instead");
      if (!(refused instanceof TypeError)) throw new Error("the refusal must be a TypeError, got " + refused?.constructor?.name);
      const want = MAJOR_MISMATCH(1, 2);
      if (!refused.message.includes(want)) throw new Error("the refusal must name both majors (" + want + "), got: " + refused.message);
      const live = lib.liveObjects();
      if (live !== 0) throw new Error("leaked " + live + " objects");
      return lib.twice(5);
    },
    want: 10,
  }],
  // Two shared libraries, one app: each loads with no options and calls
  // correctly through its own default core, and both compose over ONE
  // host-managed core — the shared bump heap rises with the first load's
  // allocations and the second load never rewinds it.
  ["lib/shared-two-libs-one-app", GREETER, "LIB-SHARED", {
    libs: [
      { name: "greeter", source: GREETER },
      { name: "counter", source: COUNTER },
    ],
    run: async (libs) => {
      const g = await libs[0].mod.default();
      const c = await libs[1].mod.default();
      if (g.greet("a") !== "hello a") throw new Error("greeter answered " + JSON.stringify(g.greet("a")));
      if (c.bump(41) !== 42) throw new Error("counter answered " + c.bump(41) + ", want 42");
      const runtime = await import("@play-rho/runtime");
      const core = await runtime.createCore();
      const g1 = await libs[0].mod.default({ core });
      g1.greet("keep");
      const raised = core.g_heap_ptr.value;
      const c1 = await libs[1].mod.default({ core });
      if (c1.bump(1) !== 2) throw new Error("counter through the shared core answered " + c1.bump(1) + ", want 2");
      if (core.g_heap_ptr.value < raised) throw new Error("the second load rewound the shared heap pointer");
      if (g1.greet("a") !== "hello a") throw new Error("greeter broke after the second load");
      const live = g1.liveObjects() + c1.liveObjects() + g.liveObjects() + c.liveObjects();
      if (live !== 0) throw new Error("leaked " + live + " objects across the four loads");
      return c1.bump(2);
    },
    want: 3,
  }],
];
