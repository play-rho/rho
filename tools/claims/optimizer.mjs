// The optimizer recognition pins: the perf claims stay structurally
// true — the emitted wasm's shapes are counted and pinned so a silent
// regression goes red.
//
// Part of the claimcheck registry: tools/claim-registry.mjs assembles the
// one P array from these area files, in registry order.

// Each probe: name, source, expected stdout (string, may be ""), expected
// main() return. Markers in the expected-output slot ("RCCOUNT",
// "TRAP-KIND", "EXTERN-RUN", "PROJECT <unit>", "STDDEP …", "REPORT")  select the
// specialized passes the runner in tools/claimcheck.mjs carries.

export const optimizer = [
  // ---- optimizer recognition: the perf claims stay structurally true ----
  // The OPT sentinel compiles a program whose shape an optimizer must
  // rewrite and a semantically identical twin whose shape it must refuse,
  // then pins the structural difference: the body-count delta and the code
  // section's byte gap. No timing — a red here means the recognizer stopped
  // firing (silent perf rot) or fired wrongly (a miscompile).
  //
  // The bulk-fill rewrite: a fresh array + a counting push loop storing one
  // constant becomes one fill_new call. The loop's bound must come from
  // BEFORE the allocation (a parameter here — the recognition refuses any
  // span write outside the counter's own init chain, so a `let n = 200`
  // between the alloc and the loop refuses). The twin's pushed value is
  // COMPUTED, which the recognition refuses — a memory.fill paints one
  // byte, so only a uniform constant is expressible. The perf12 computed-fill
  // pre-sizing pass DOES take that twin (it is exactly the computed-fill
  // family), so the twin does not carry the push helper bodies and the
  // body sets now tie; the remaining byte gap isolates the one-instruction
  // memory.fill against the twin's store loop (measured 2026-12-17, contended
  // box; pages and bytes are deterministic so the number is exact).
  ["opt/bulkfill-fires",
    'fn fill(len: i32) -> Array[i32] {\n  let mut a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < len {\n    a.push(0);\n    i += 1;\n  }\n  a\n}\nfn main() -> i32 {\n  let mut a = fill(200);\n  let mut sum = 0;\n  for i in 0..200 {\n    sum += a.get(i);\n  }\n  return sum;\n}\n',
    "OPT",
    { twin:
        'fn fill(len: i32) -> Array[i32] {\n  let mut a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < len {\n    a.push(i * 0);\n    i += 1;\n  }\n  a\n}\nfn main() -> i32 {\n  let mut a = fill(200);\n  let mut sum = 0;\n  for i in 0..200 {\n    sum += a.get(i);\n  }\n  return sum;\n}\n',
      maxBodyDelta: 0, wantTwinBytesMore: 19 }],
  // The computed-fill pre-sizing rewrite (presize.ts): a fresh array + a
  // counting push loop storing one COMPUTED scalar per iteration becomes one
  // exact-capacity constructor call (`*_new_cap`) plus bounds-proven element
  // stores, with the length written once after the loop. This is the shape
  // bulkfill refuses (a computed value cannot paint through memory.fill) —
  // the lab fir/fnv fills. The twin refuses the rewrite the same way
  // bulkfill's own recognition does: the bound is written between the
  // allocation and the loop, so the constructor's capacity argument would not
  // be the value the condition sees. Re-taken 2026-12-29 on the structured-SSA
  // substrate: the old `let bound = len` twin no longer refuses — the pure
  // copy of the parameter dissolves into a def-use edge, so both spellings
  // are value-identical at the allocation and both sides pre-size (measured
  // byte-identical). The refusal twin is now the CALL-OPAQUE bound: the chase
  // stops at the call, the bound keeps a def between the allocation and the
  // loop, and pre-sizing would read a capacity the condition never saw
  // (measured gap 258 bytes, one body more for the pad helper; pinned at
  // 150). The LCG recurrence unroll composes on the firing side only when the
  // value rides an LCG recurrence — the value below is deliberately
  // recurrence-free so this probe pins presize alone.
  ["opt/presize-fires",
    'fn fill(len: i32) -> Array[i32] {\n  let mut a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < len {\n    a.push(i * 2 - 1);\n    i += 1;\n  }\n  a\n}\nfn main() -> i32 {\n  let mut a = fill(200);\n  let mut sum = 0;\n  for i in 0..200 {\n    sum += a.get(i);\n  }\n  return sum;\n}\n',
    "OPT",
    { twin:
        'fn pad() -> i32 {\n  return 0;\n}\nfn fill(len: i32) -> Array[i32] {\n  let mut a: Array[i32] = Array.new();\n  let bound = len + pad();\n  let mut i = 0;\n  while i < bound {\n    a.push(i * 2 - 1);\n    i += 1;\n  }\n  a\n}\nfn main() -> i32 {\n  let mut a = fill(200);\n  let mut sum = 0;\n  for i in 0..200 {\n    sum += a.get(i);\n  }\n  return sum;\n}\n',
      maxBodyDelta: -1, wantTwinBytesMore: 150 }],
  // Induction-address strength reduction: the affine site (`a.get(i)`, hoist
  // claimed, index m*i+R) reads one address register; the twin's index is
  // data-dependent (`(i * 7) % 200` — the modulo leaves affine form), so its
  // address chain stays and it carries the extra index computation besides.
  // The array is all zeros either way, so the sums agree exactly.
  ["opt/strength-fires",
    'fn fill(len: i32) -> Array[i32] {\n  let mut a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < len {\n    a.push(0);\n    i += 1;\n  }\n  a\n}\nfn main() -> i32 {\n  let mut a = fill(200);\n  let mut sum = 0;\n  for i in 0..200 {\n    sum += a.get(i);\n  }\n  return sum;\n}\n',
    "OPT",
    { twin:
        'fn fill(len: i32) -> Array[i32] {\n  let mut a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < len {\n    a.push(0);\n    i += 1;\n  }\n  a\n}\nfn main() -> i32 {\n  let mut a = fill(200);\n  let mut sum = 0;\n  for i in 0..200 {\n    sum += a.get((i * 7) % 200);\n  }\n  return sum;\n}\n',
      wantBodiesDelta: 0, wantTwinBytesMore: 16 }],
  // The frozen-copy law (strength.ts): a write-once copy of the induction
  // created BEFORE the loop (`let j = i`) snapped the induction's ENTRY
  // value, so the site's index never steps — the register walk must refuse
  // it and the per-access address must stay. resolve() must not descend
  // through the copy — that aliases the live induction and walks the frozen
  // site at the induction's rate: this program would read a[1],a[2],a[3] (60)
  // of a[1] three times (30).
  ["opt/strength-frozen-copy-refused",
    'fn fill(len: i32) -> Array[i32] {\n  let mut a: Array[i32] = Array.new();\n  let mut t = 0;\n  while t < len {\n    a.push(t * 10);\n    t += 1;\n  }\n  a\n}\nfn main() -> i32 {\n  let mut a = fill(6);\n  let mut i = 1;\n  let j = i;\n  let mut s = 0;\n  while i < 4 {\n    s += a.get(j);\n    i += 1;\n  }\n  s\n}\n',
    "", 30],
  // The frozen base in a COMBINATION index (`a.get(base + i)`): the base
  // atom stays a loop-invariant prologue term while only `i` steps, so the
  // register walks at 1x from base. resolve() folding the frozen copy
  // into the live induction would walk at 2x from the entry, reading past the
  // true indices: this program must read a[2],a[3],a[4] = 90.
  ["opt/strength-frozen-base-value",
    'fn fill(len: i32) -> Array[i32] {\n  let mut a: Array[i32] = Array.new();\n  let mut t = 0;\n  while t < len {\n    a.push(t * 10);\n    t += 1;\n  }\n  a\n}\nfn main() -> i32 {\n  let mut a = fill(6);\n  let mut i = 1;\n  let base = i;\n  let mut s = 0;\n  while i < 4 {\n    s += a.get(base + i);\n    i += 1;\n  }\n  s\n}\n',
    "", 90],
  // The perf half of the frozen-base case, pinned structurally: the frozen
  // atom must keep the site ELIGIBLE — the combination's register fires and
  // the rewritten site carries an addrLocal. A regression that simply
  // refuses frozen atoms (behaviorally safe — the value probe above stays
  // green) would silently drop the walk; this shape check catches it.
  ["opt/strength-frozen-base-irshape",
    'fn fill(len: i32) -> Array[i32] {\n  let mut a: Array[i32] = Array.new();\n  let mut t = 0;\n  while t < len {\n    a.push(t * 10);\n    t += 1;\n  }\n  a\n}\nfn main() -> i32 {\n  let mut a = fill(6);\n  let mut i = 1;\n  let base = i;\n  let mut s = 0;\n  while i < 4 {\n    s += a.get(base + i);\n    i += 1;\n  }\n  s\n}\n',
    "IRSHAPE",
    { run: (ir, expect) => {
        const main = ir.funcs.find((f) => f.name === "main");
        expect(main !== undefined, true, "main present");
        let annotated = 0;
        let total = 0;
        const walk = (instrs) => {
          for (const instr of instrs) {
            if (instr.k === "call" && instr.func.includes("array_get")) {
              total += 1;
              if (instr.addrLocal !== undefined) annotated += 1;
            }
            if (instr.k === "if") walk(instr.then), walk(instr.else);
            if (instr.k === "while") walk(instr.condInstrs), walk(instr.body);
            if (instr.k === "blockScope") walk(instr.body);
          }
        };
        walk(main.body);
        expect(total, 1, "one array_get site in main");
        expect(annotated, 1, "the frozen-base combination site keeps its register (addrLocal)");
      } }],
  // The for spellings are recognized: `for v in a` const-initializes its
  // cursor temp and `for i in a..b` copies the start temp in — spellings the
  // counting proof always chased and the interval law and the strength pass
  // take. The firing side elides AND strength-reduces the implicit
  // element read; the twin's computed index refuses both, keeping the check
  // and the index arithmetic. The twin's bound is a LOCAL so both sides
  // unroll (unroll.ts refuses a const bound) and the byte gap isolates the
  // elision+strength work instead of mixing in the unroll's duplication.
  // Re-measured 2026-12-29 on the structured-SSA substrate: gap 119 bytes
  // (the twin's modulo site rides a leaner lowering than before); pinned
  // at 90.
  ["opt/forin-recognized",
    'fn fill(len: i32) -> Array[i32] {\n  let mut a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < len {\n    a.push(0);\n    i += 1;\n  }\n  a\n}\nfn main() -> i32 {\n  let mut a = fill(200);\n  let mut sum = 0;\n  for v in a {\n    sum += v;\n  }\n  return sum;\n}\n',
    "OPT",
    { twin:
        'fn fill(len: i32) -> Array[i32] {\n  let mut a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < len {\n    a.push(0);\n    i += 1;\n  }\n  a\n}\nfn main() -> i32 {\n  let mut a = fill(200);\n  let mut sum = 0;\n  let n = 200;\n  let mut k = 0;\n  while k < n {\n    sum += a.get((k * 7) % 200);\n    k += 1;\n  }\n  return sum;\n}\n',
        wantBodiesDelta: 0, wantTwinBytesMore: 90 }],

  // The const-bound range loop: `for i in 0..200` elides through the build
  // law + interval recognition of the copy-init cursor. No byte pin here on
  // purpose: the elided check and the strength register's prologue nearly
  // cancel (measured gap 3 bytes either way), so the claim this probe pins
  // is structural — same body count, the twin's `| 0` spelling refusing —
  // with the rename itself pinned by the bounds suite.
  ["opt/for-range-recognized",
    'fn fill(len: i32) -> Array[i32] {\n  let mut a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < len {\n    a.push(0);\n    i += 1;\n  }\n  a\n}\nfn main() -> i32 {\n  let mut a = fill(200);\n  let mut sum = 0;\n  for i in 0..200 {\n    sum += a.get(i);\n  }\n  return sum;\n}\n',
    "OPT",
    { twin:
        'fn fill(len: i32) -> Array[i32] {\n  let mut a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < len {\n    a.push(0);\n    i += 1;\n  }\n  a\n}\nfn main() -> i32 {\n  let mut a = fill(200);\n  let mut sum = 0;\n  for i in 0..200 {\n    sum += a.get(i | 0);\n  }\n  return sum;\n}\n',
      wantBodiesDelta: 0 }],
  // The zip conjunction: `k < a.len() && k < b.len()` lowers to a
  // short-circuit `if` in the condition block, and the min law it implies —
  // every body entry observed both comparisons true, either receiver's own
  // length bounds its sites — deletes the inline check groups of the
  // pre-step bare-counter sites on both receivers. Re-taken 2026-12-29 on
  // the structured-SSA substrate with the firing side's loop reading
  // guard-free, and re-taken again 2026-12-30 on the retake tree: the
  // substrate's element guard returned inside the loop on BOTH spellings
  // (each read keeps its per-iteration guard group — the min-law proof does
  // not reach this walk, the same conservative class the slicebounds pins
  // held before their cure; the guard shape itself is the bounds suite's
  // and the slicebounds pair's to hold), and 1c9fbfb37 — the borrow
  // window's region-crossing cure riding the substrate's small-callee
  // inlining — dissolved the old `k + z()` twin's call boundary: z inlines
  // into the argument position, GVN folds k+0 back to k, and the twin's
  // reads spell the same guarded loads as the firing side (the gap fell
  // 26 -> 12, the blockScope's frame residue). The twin is re-spelled to
  // the UNFOLDABLE index `k + z2(k, k)` with `z2 = x*y - x*y`: no algebraic
  // fold exists, the index keeps its opacity through inlining (z2's body
  // dissolves — both sides stay 23 bodies), and the measured gap returns
  // to 26 (pinned at 16). The 26 bytes are the unfoldable arithmetic plus
  // the guard spelling the opaque index keeps — the twin is the opacity
  // boundary, not a kept callee; no A/B lever moves the walk at all (all
  // nine measured byte-identical), so the read treatment is unconditional
  // on this tree. The POST-step refusal twin is the trap probe in the
  // bounds suite, which must still trap.
  ["opt/zip-fires",
    'fn fill(len: i32) -> Array[i32] {\n  let mut a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < len {\n    a.push(0);\n    i += 1;\n  }\n  a\n}\nfn main() -> i32 {\n  let mut a = fill(200);\n  let b = fill(200);\n  let mut sum = 0;\n  let mut k = 0;\n  while k < a.len() && k < b.len() {\n    sum += a.get(k) + b.get(k);\n    k += 1;\n  }\n  return sum;\n}\n',
    "OPT",
    { twin:
        'fn z2(x: i32, y: i32) -> i32 {\n  return x * y - x * y;\n}\nfn fill(len: i32) -> Array[i32] {\n  let mut a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < len {\n    a.push(0);\n    i += 1;\n  }\n  a\n}\nfn main() -> i32 {\n  let mut a = fill(200);\n  let b = fill(200);\n  let mut sum = 0;\n  let mut k = 0;\n  while k < a.len() && k < b.len() {\n    sum += a.get(k) + b.get(k + z2(k, k));\n    k += 1;\n  }\n  return sum;\n}\n',
      wantBodiesDelta: 0, wantTwinBytesMore: 16 }],
  // The length-read collapse (hoist.ts): a condition-spelled
  // `while k < a.len()` qualifies the header-neutrality hoist, and the
  // per-iteration len call in the condition is REPLACED by a copy of the
  // hoisted length local — after coalescing the comparison names the
  // hoisted local directly and no call survives inside the condition (the
  // shape the hand-hoisted `let n = a.len(); while i < n` spelling emits).
  // The IR-shape check reads the compile result's IR; a red means the
  // collapse stopped firing (the per-iteration call is back: silent perf
  // rot) or the comparison drifted off the hoisted word (a miscompile).
  ["opt/condlen-collapse-irshape",
    'fn fill(len: i32) -> Array[i32] {\n  let mut a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < len {\n    a.push(0);\n    i += 1;\n  }\n  a\n}\nfn main() -> i32 {\n  let mut a = fill(200);\n  let mut sum = 0;\n  let mut k = 0;\n  while k < a.len() {\n    sum += a.get(k);\n    k += 1;\n  }\n  return sum;\n}\n',
    "IRSHAPE",
    { run: (ir, expect) => {
        const main = ir.funcs.find((f) => f.name === "main");
        const loop = main.body.find((ins) => ins.k === "while");
        expect(loop !== undefined, true, "the read loop is present");
        const scan = (instrs, out) => {
          for (const ins of instrs) {
            if (ins.k === "call") out.push(ins);
            if (ins.k === "if") scan(ins.then, out), scan(ins.else, out);
            if (ins.k === "while") scan(ins.condInstrs, out), scan(ins.body, out);
            if (ins.k === "blockScope") scan(ins.body, out);
          }
        };
        const condCalls = [];
        scan(loop.condInstrs, condCalls);
        expect(condCalls.length, 0, "no call survives in the collapsed condition");
        const hoisted = main.body.find((ins) => ins.k === "loadField" && ins.offset === 12);
        expect(hoisted !== undefined, true, "the prologue hoists the length word");
        const cmp = loop.condInstrs.find((ins) => ins.k === "binop" && ins.op === "lt");
        expect(cmp !== undefined, true, "the condition keeps its comparison");
        expect(cmp.lhs === hoisted.dst || cmp.rhs === hoisted.dst, true,
          "the comparison reads the hoisted length local directly");
        const bodyCalls = [];
        scan(loop.body, bodyCalls);
        const get = bodyCalls.find((c) => c.func.includes("array_get"));
        expect(get !== undefined, true, "the element access stays (the emitter expands it)");
        expect(get.func.includes("_unchecked"), true, "the access is bounds-elided");
        expect(get.hoistedLen, hoisted.dst, "the access reads the same hoisted word");
      } }],
  // The refusal twin: one guarded push in the body (the guard keeps the
  // program terminating) means the loop can change a header, so the hoist
  // refuses it wholesale and the condition's len call keeps re-reading the
  // live length every iteration. A red means the refusal stopped working —
  // the collapse firing here would freeze a length the loop grows.
  ["opt/condlen-push-keeps-call",
    'fn fill(len: i32) -> Array[i32] {\n  let mut a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < len {\n    a.push(0);\n    i += 1;\n  }\n  a\n}\nfn main() -> i32 {\n  let mut a = fill(200);\n  let mut sum = 0;\n  let mut k = 0;\n  while k < a.len() {\n    sum += a.get(k);\n    if sum > 1000000 {\n      a.push(1);\n    }\n    k += 1;\n  }\n  return sum;\n}\n',
    "IRSHAPE",
    { run: (ir, expect) => {
        const main = ir.funcs.find((f) => f.name === "main");
        const loop = main.body.find((ins) => ins.k === "while");
        const scan = (instrs, out) => {
          for (const ins of instrs) {
            if (ins.k === "call") out.push(ins);
            if (ins.k === "if") scan(ins.then, out), scan(ins.else, out);
            if (ins.k === "while") scan(ins.condInstrs, out), scan(ins.body, out);
            if (ins.k === "blockScope") scan(ins.body, out);
          }
        };
        const condCalls = [];
        scan(loop.condInstrs, condCalls);
        expect(condCalls.length, 1, "the condition keeps its per-iteration len call");
        expect(condCalls[0].func, "rho_array_len_b", "the len call survives");
        expect(condCalls[0].borrowRecv, true, "borrowed, as rc-insert picked it");
        const allCalls = [];
        scan(main.body, allCalls);
        expect(allCalls.some((c) => c.hoistedLen !== undefined || c.hoistedPtr !== undefined), false,
          "no hoist annotation anywhere in the refused loop");
      } }],
  // The string flavor: `rho_str_len` is the one collection len the emitter
  // does not expand in place, so a condition-spelled string loop would pay
  // a real runtime call every iteration. The collapse turns it into one
  // prologue load — this probe pins the VALUE and the zero-leak law (the
  // deleted call was borrowed, so no drop moved): 100 characters, hits =
  // sum(0..99).
  ["opt/condlen-strlen-run",
    'fn count(s: string) -> i32 {\n  let mut hits = 0;\n  let mut i = 0;\n  while i < s.len() {\n    hits += i;\n    i += 1;\n  }\n  hits\n}\nfn main() -> i32 {\n  let mut s = "";\n  let mut k = 0;\n  while k < 10 {\n    s = s + "abcdefghij";\n    k += 1;\n  }\n  count(s)\n}\n',
    "", 4950],
  // Const-at-use inlining: write-once const temps ride the reader's operand
  // position (shift amounts, element-set values, call arguments) instead of
  // round-tripping through a local. The value law, not the byte count, is
  // the guard here: a planned-away const whose slot some site still reads
  // would store or compute a zero — 15844108 decays to noise immediately.
  // The channel shape is the fill loops' (state >> 16) & 255 with the 16
  // produced into a temp the pair fold cannot serve (non-commutative rhs).
  ["opt/const-use-fires",
    'fn channel(state: i32) -> i32 { (state >> 16) & 255 }\nfn fill(len: i32, seed: i32) -> i64 {\n  let mut buf: Array[byte] = Array.new();\n  let mut state = seed;\n  let mut i = 0;\n  while i < len {\n    state = state * 1664525 + 1013904223;\n    buf.push((state >> 16 & 255) as byte);\n    i += 1;\n  }\n  let mut s: i64 = 0;\n  let mut j = 0;\n  while j < len { s += buf.get(j) as i64; j += 1; }\n  s\n}\nfn main() -> i32 {\n  let mut b: Bytes = Bytes.new();\n  b.push(1);\n  b.set(0, 300);\n  let mut xs: Array[i32] = Array.new();\n  xs.push(5); xs.push(6);\n  xs.set(1, 80);\n  return channel(-1214321559) * 100000 + (b.get(0) as i32) * 1000 + xs.get(1) + fill(10, 42) as i32 % 97;\n}\n',
    "", 15844108],
  // Set/setBytes value reposition: the store's value
  // operand is the tip of a straight-line single-use chain (the mask
  // `state >> 16 & 255` -> byte-cast chain), and the whole chain re-emits
  // inside the store expansion at the value operand position, after the
  // address push — the per-channel set/get round-trip disappears, and on
  // the structured-SSA substrate the ride is what lets the LCG group's four
  // store sites carry their per-channel advances whole. Re-taken
  // 2026-12-29: the old user-local twin (`let v = ...; buf.set(i2, v)`) no
  // longer refuses — the pure scalar temp dissolves into a def-use edge, so
  // both spellings lower identically (measured 1 byte apart). The refusal
  // twin is now the CALL-OPAQUE store value (`buf.set(i2, low(...))`):
  // the call boundary ends the chain, so no group forms and the twin's
  // store loop keeps one strength-reduced store site. The firing side
  // carries the 4x LCG group — four `*_unchecked_b` store sites at address
  // offsets 0..3 — and is therefore the LARGER module (the group duplicates
  // the store segment; measured 117 bytes; pinned at 100). Re-taken
  // 2026-12-30 on the retake tree: the substrate's small-callee inlining
  // dissolved the old twin's `low` helper — it inlines into the store loop
  // and tree-shakes, both sides read 23 bodies, and the body-delta
  // premise died while the ride refusal held untouched (the twin's fill
  // still spells one store site). The twin's `low` is now
  // recursive-but-terminating — `low(state, 3)` walks three hops to the
  // same byte expression, the inliner refuses recursion, and the helper
  // survives as the twin's 24th body (measured delta -1). Both sides must
  // produce the identical checksum with zero leaks. A red means the ride
  // stopped forming the group (silent perf rot), changed a value
  // (miscompile), or the twin's helper stopped being a body (the inliner
  // learned recursion).
  ["opt/setride-fires",
    'fn fill(len: i32) -> i64 {\n  let mut buf: Array[byte] = Array.new();\n  let mut i = 0;\n  while i < len {\n    buf.push(0);\n    i += 1;\n  }\n  let mut state: i32 = 123456789;\n  let mut i2 = 0;\n  while i2 < len {\n    state = state * 1664525 + 1013904223;\n    buf.set(i2, (state >> 16 & 255) as byte);\n    i2 += 1;\n  }\n  let mut s: i64 = 0;\n  let mut j = 0;\n  while j < len {\n    s += buf.get(j) as i64;\n    j += 1;\n  }\n  return s + state as i64;\n}\nfn main() -> i32 {\n  let x = fill(100);\n  if x == 0i64 {\n    return 1;\n  }\n  return 0;\n}\n',
    "OPT",
    { twin:
        'fn low(s: i32, n: i32) -> byte {\n  if n <= 0 {\n    return (s >> 16 & 255) as byte;\n  }\n  return low(s, n - 1);\n}\nfn fill(len: i32) -> i64 {\n  let mut buf: Array[byte] = Array.new();\n  let mut i = 0;\n  while i < len {\n    buf.push(0);\n    i += 1;\n  }\n  let mut state: i32 = 123456789;\n  let mut i2 = 0;\n  while i2 < len {\n    state = state * 1664525 + 1013904223;\n    buf.set(i2, low(state, 3));\n    i2 += 1;\n  }\n  let mut s: i64 = 0;\n  let mut j = 0;\n  while j < len {\n    s += buf.get(j) as i64;\n    j += 1;\n  }\n  return s + state as i64;\n}\nfn main() -> i32 {\n  let x = fill(100);\n  if x == 0i64 {\n    return 1;\n  }\n  return 0;\n}\n',
      maxBodyDelta: -1, wantSelfBytesMore: 100 }],
  // The chain ride's widened walk: the fill group's
  // recurrence chains (`state * 1664525 + 1013904223` per channel) ride
  // WHOLE into each store's expansion — the walk crosses the sibling
  // channels' pure segments and the earlier unchecked stores, so channels
  // one to three lose their `local.set`/`local.get` round-trip entirely
  // (the last channel keeps it: the loop tail's `state` write-back reads
  // its temp, which the member law refuses). Re-taken 2026-12-29 on the
  // structured-SSA substrate: the scalar round-trips are dissolved by the
  // substrate itself, so the ride's visible fingerprint is the 4x group the
  // whole-chain ride enables, and the old user-local twin no longer refuses
  // (the temp dissolves; both spellings byte-identical). The twin is the
  // call-opaque recursive store value of opt/setride-fires (2026-12-30:
  // the substrate's small-callee inlining dissolved the old flat `low`
  // helper, so the twin rides the recursive-but-terminating spelling the
  // setride pin records), at a length whose second group iteration must
  // cross a store: the firing side is the LARGER module (measured 117
  // bytes; pinned at 100 — without the crossing the group's duplication
  // collapses, so a red here means the widened walk stopped crossing
  // stores — silent perf rot).
  ["opt/chainride-fires",
    'fn fill(len: i32) -> i64 {\n  let mut buf: Array[byte] = Array.new();\n  let mut i = 0;\n  while i < len {\n    buf.push(0);\n    i += 1;\n  }\n  let mut state: i32 = 123456789;\n  let mut i2 = 0;\n  while i2 < len {\n    state = state * 1664525 + 1013904223;\n    buf.set(i2, (state >> 16 & 255) as byte);\n    i2 += 1;\n  }\n  let mut s: i64 = 0;\n  let mut j = 0;\n  while j < len {\n    s += buf.get(j) as i64;\n    j += 1;\n  }\n  return s + state as i64;\n}\nfn main() -> i32 {\n  let x = fill(16);\n  if x == 0i64 {\n    return 1;\n  }\n  return 0;\n}\n',
    "OPT",
    { twin:
        'fn low(s: i32, n: i32) -> byte {\n  if n <= 0 {\n    return (s >> 16 & 255) as byte;\n  }\n  return low(s, n - 1);\n}\nfn fill(len: i32) -> i64 {\n  let mut buf: Array[byte] = Array.new();\n  let mut i = 0;\n  while i < len {\n    buf.push(0);\n    i += 1;\n  }\n  let mut state: i32 = 123456789;\n  let mut i2 = 0;\n  while i2 < len {\n    state = state * 1664525 + 1013904223;\n    buf.set(i2, low(state, 3));\n    i2 += 1;\n  }\n  let mut s: i64 = 0;\n  let mut j = 0;\n  while j < len {\n    s += buf.get(j) as i64;\n    j += 1;\n  }\n  return s + state as i64;\n}\nfn main() -> i32 {\n  let x = fill(16);\n  if x == 0i64 {\n    return 1;\n  }\n  return 0;\n}\n',
      maxBodyDelta: -1, wantSelfBytesMore: 100 }],
  // The LCG recurrence rewrite: `state = state * 1664525 + 1013904223` plus
  // one byte-element store in a counting loop becomes a 4x group advanced by
  // the exact a^k/c^k i32-ring constants plus a verbatim tail — the
  // attribution lab's first-ranked lever (luma -34% measured at source
  // level). This probe pins the CORRECTNESS half: both sides must produce
  // the identical checksum with zero leaks. No byte pin on purpose — the
  // rewrite is a RUNTIME shape and deliberately duplicates the store segment
  // (the firing side is ~500 bytes larger here); the structural fingerprint
  // (4 group stores + 1 tail store) is pinned by lcgunroll.test.ts, and the
  // twin — the multiplier read through a call — is the shape the constants
  // derivation refuses.
  ["opt/lcg-fires",
    'fn fill(len: i32) -> i64 {\n  let mut buf: Array[byte] = Array.new();\n  let mut i = 0;\n  while i < len {\n    buf.push(0);\n    i += 1;\n  }\n  let mut state: i32 = 123456789;\n  let mut i2 = 0;\n  while i2 < len {\n    state = state * 1664525 + 1013904223;\n    buf.set(i2, (state >> 16 & 255) as byte);\n    i2 += 1;\n  }\n  let mut s: i64 = 0;\n  let mut j = 0;\n  while j < len {\n    s += buf.get(j) as i64;\n    j += 1;\n  }\n  return s + state as i64;\n}\nfn main() -> i32 {\n  let x = fill(100);\n  if x == 0i64 {\n    return 1;\n  }\n  return 0;\n}\n',
    "OPT",
    { twin:
        'fn fill(len: i32) -> i64 {\n  let mut buf: Array[byte] = Array.new();\n  let mut i = 0;\n  while i < len {\n    buf.push(0);\n    i += 1;\n  }\n  let mut state: i32 = 123456789;\n  let mut i2 = 0;\n  while i2 < len {\n    state = state * mult() + 1013904223;\n    buf.set(i2, (state >> 16 & 255) as byte);\n    i2 += 1;\n  }\n  let mut s: i64 = 0;\n  let mut j = 0;\n  while j < len {\n    s += buf.get(j) as i64;\n    j += 1;\n  }\n  return s + state as i64;\n}\nfn mult() -> i32 {\n  return 1664525;\n}\nfn main() -> i32 {\n  let x = fill(100);\n  if x == 0i64 {\n    return 1;\n  }\n  return 0;\n}\n',
      wantBodiesDelta: 0 }],
  // The counting-loop 2x unroll: a fir-shaped reduction loop (`s += x * y`
  // over element gets in a counting loop) becomes a group loop with both body
  // copies under one condition and one `k += 2`, plus the verbatim tail —
  // the perf-attribution lab's second-ranked lever. This probe pins the
  // SHAPE half: the firing side must actually duplicate the body (its code
  // section is larger than the refused twin's — the unroll trades bytes for
  // loop control), with no new function bodies (the growth is the loop body,
  // not helpers), and both sides must produce the identical checksum with
  // zero leaks (the copies preserve the exact op order, so f32 sums are
  // bit-exact). The twin's never-taken `break` makes the body non-flat, which
  // the shape law refuses; the coalescing and strength passes still fire on
  // BOTH sides (they are orthogonal levers), so the gap here isolates the
  // unroll. Measured gap 147 bytes; pinned at 100.
  ["opt/tap-unroll-fires",
    'fn sum(n: i32) -> i64 {\n  let mut a: Array[f32] = Array.new();\n  let mut i = 0;\n  while i < n {\n    a.push(i as f32);\n    i += 1;\n  }\n  let mut s: f32 = 0.0;\n  let mut k = 0;\n  while k < n {\n    s = s + a.get(k) * a.get(n - 1 - k);\n    k += 1;\n  }\n  let bits = s.toBits();\n  let mut b: i64 = bits as i64;\n  if bits < 0 {\n    b += 4294967296;\n  }\n  b\n}\nfn main() -> i32 {\n  let x = sum(200);\n  if x == 0 {\n    return 1;\n  }\n  return 0;\n}\n',
    "OPT",
    { twin:
        'fn sum(n: i32) -> i64 {\n  let mut a: Array[f32] = Array.new();\n  let mut i = 0;\n  while i < n {\n    a.push(i as f32);\n    i += 1;\n  }\n  let mut s: f32 = 0.0;\n  let mut k = 0;\n  while k < n {\n    s = s + a.get(k) * a.get(n - 1 - k);\n    if k == 2147483647 {\n      break;\n    }\n    k += 1;\n  }\n  let bits = s.toBits();\n  let mut b: i64 = bits as i64;\n  if bits < 0 {\n    b += 4294967296;\n  }\n  b\n}\nfn main() -> i32 {\n  let x = sum(200);\n  if x == 0 {\n    return 1;\n  }\n  return 0;\n}\n',
      // wantSelfBytesMore re-taken 2026-12-19 (const-at-use inlining): the
      // fold removes a const+set+get round-trip per constant site, and the
      // unrolled side carries far more of them (32 tap copies) than the
      // guarded twin, so the duplication delta moved 100 -> 97. The unroll
      // still duplicates (bodies delta 0 pinned below); 90 keeps the same
      // tripwire with the fold's savings banked. Re-measured 2026-12-29 on
      // the structured-SSA substrate (the counting skeleton needed the
      // step-chain's GVN-parked constant accepted from a dominating block):
      // gap 257, the 2x group visible as the 4-site 2-offset strength
      // pattern; the 90 tripwire unchanged.
      wantBodiesDelta: 0, wantSelfBytesMore: 90 }],
  // The cloned group's coalesced shape (the temp-local coalescing lever):
  // the group clones privately own every
  // non-heap temp they write, so the write-once law holds and coalescing
  // folds every copy — the group body carries NO loadLocal and exactly ONE
  // state write (the s4 store-back; the first cut cloned the recurrence's
  // step chain into every element segment: four dead `state = ...` writes
  // per group reading an UNINITIALIZED temp, ~56 dead wasm ops per 4 bytes
  // in luma and fir's fills). A red means the clone shape regressed to
  // aliased temps (silent perf rot) or the dead step chain returned.
  // The slice bounds elision's firing shape (bounds.ts's slice law): the
  // gap-spelled `let n = s.len(); while i < n` loop over a view keeps the
  // UNCHECKED element read (the elision fired — the read rides without the
  // bounds load) and exactly the view creation's bounds check outside the
  // loop. Re-recorded 2026-12-29 on the structured-SSA substrate with the
  // elision CONSERVATIVE (one per-iteration element guard survived: the
  // window proof's row tie — the loop bound naming the same view binding as
  // the group's own len word — refused on the substrate's materialized
  // group-row copies; bounds.ts proveSliceGroup's root-slot gate), and the
  // full deletion filed as a perf regression for the bounds lane.
  // Re-recorded again 2026-12-30 on the retake tree: the refusal is
  // CURED — 32033963f (bounds: the whole-window proofs land the mixed
  // window, the mirrored descending walk, and the fuzz findings' cures;
  // the whole-window law's own merge) completed the proof and the elision is now
  // COMPLETE here: no __rho_trap survives inside any loop, the creation
  // check remains (totalTraps 1), and every element read rides unchecked
  // (three rho_array_get_unchecked sites — the counting 2x unroll takes the
  // now-fully-proved reduction as its group pair plus the verbatim tail's
  // read, which is the unroll pins' shape, not this probe's). Attribution
  // verified by compiling the probe at 4c583b294 (numcure2's route-B prelude
  // precursor), where the guard still survived — the mover is the
  // whole-window landing, not the compound-index cure that followed it; the
  // probes read the pre-conversion IR, so converter-side cures do not move
  // these counts. A red means the elision regressed to the conservative
  // guard (a guard is back inside a loop), the recognizer stopped firing
  // entirely (the unchecked read vanished), or it deletes beyond its proof
  // (the creation check vanished: a miscompile).
  // The kept-check twin's live trap is bounds/slice-poststep-traps above.
  ["opt/slicebounds-irshape",
    'fn main() -> i32 {\n  let mut a: Array[i32] = Array.new();\n  a.push(3); a.push(1); a.push(4); a.push(1);\n  let s = a[0..4];\n  let n = s.len();\n  let mut i = 0;\n  let mut acc = 0;\n  while i < n {\n    acc += s[i];\n    i += 1;\n  }\n  acc * 10 + s.len()\n}\n',
    "IRSHAPE",
    { run: (ir, expect) => {
        const main = ir.funcs.find((f) => f.name === "main");
        expect(main !== undefined, true, "main present");
        let loopTraps = 0;
        let totalTraps = 0;
        let uncheckedGets = 0;
        const walk = (instrs, inLoop) => {
          for (const ins of instrs) {
            if (ins.k === "call") {
              if (ins.func === "__rho_trap") { totalTraps++; if (inLoop) loopTraps++; }
              if (String(ins.func).startsWith("rho_array_get_unchecked")) uncheckedGets++;
            } else if (ins.k === "if") { walk(ins.then, inLoop); walk(ins.else, inLoop); }
            else if (ins.k === "while") { walk(ins.condInstrs, true); walk(ins.body, true); }
            else if (ins.k === "blockScope") walk(ins.body, inLoop);
          }
        };
        walk(main.body, false);
        expect(loopTraps, 0, "no per-iteration guard survives: the whole-window elision is complete");
        expect(uncheckedGets >= 1, true, "the unchecked element read remains");
        expect(totalTraps, 1, "the view creation's bounds check remains");
      } }],
  // The field-path twin of opt/slicebounds-irshape: the view comes off a
  // struct field, and the elision fires on it the same way — the unchecked
  // read surviving, the field-path creation's bounds check outside the
  // loop. Re-recorded 2026-12-29 on the structured-SSA substrate with one
  // per-iteration element guard surviving (the same narrowed window proof as
  // the plain-slice pin), and re-recorded again 2026-12-30 on the
  // retake tree for the same cure: 32033963f's completed whole-window
  // proof elides the guard entirely here too (no in-loop __rho_trap, the
  // creation check remains, the reads ride unchecked). A red means
  // field-path views lost the elision (the unchecked read vanished), the
  // elision regressed to the conservative guard, or the creation check
  // vanished (a miscompile). The kept-check twin's live
  // trap is bounds/slice-fieldpath-poststep-traps above.
  ["opt/slicebounds-fieldpath-irshape",
    'struct Image { w: i32, h: i32, data: Array[i32] }\nfn main() -> i32 {\n  let img = Image { w: 2, h: 2, data: [10, 20, 30, 40] };\n  let s = img.data[0..4];\n  let n = s.len();\n  let mut i = 0;\n  let mut acc = 0;\n  while i < n {\n    acc += s[i];\n    i += 1;\n  }\n  return acc * 10 + s.len();\n}\n',
    "IRSHAPE",
    { run: (ir, expect) => {
        const main = ir.funcs.find((f) => f.name === "main");
        expect(main !== undefined, true, "main present");
        let loopTraps = 0;
        let totalTraps = 0;
        let uncheckedGets = 0;
        const walk = (instrs, inLoop) => {
          for (const ins of instrs) {
            if (ins.k === "call") {
              if (ins.func === "__rho_trap") { totalTraps++; if (inLoop) loopTraps++; }
              if (String(ins.func).startsWith("rho_array_get_unchecked")) uncheckedGets++;
            } else if (ins.k === "if") { walk(ins.then, inLoop); walk(ins.else, inLoop); }
            else if (ins.k === "while") { walk(ins.condInstrs, true); walk(ins.body, true); }
            else if (ins.k === "blockScope") walk(ins.body, inLoop);
          }
        };
        walk(main.body, false);
        expect(loopTraps, 0, "no per-iteration guard survives: the whole-window elision is complete");
        expect(uncheckedGets >= 1, true, "the unchecked element read remains");
        expect(totalTraps, 1, "the field-path creation's bounds check remains");
      } }],
  ["opt/lcg-coalesced-irshape",
    'fn fill(len: i32) -> i64 {\n  let mut buf: Array[byte] = Array.new();\n  let mut i = 0;\n  while i < len {\n    buf.push(0);\n    i += 1;\n  }\n  let mut state: i32 = 123456789;\n  let mut i2 = 0;\n  while i2 < len {\n    state = state * 1664525 + 1013904223;\n    buf.set(i2, (state >> 16 & 255) as byte);\n    i2 += 1;\n  }\n  let mut s: i64 = 0;\n  let mut j = 0;\n  while j < len {\n    s += buf.get(j) as i64;\n    j += 1;\n  }\n  return s + state as i64;\n}\nfn main() -> i32 {\n  let x = fill(100);\n  if x == 0i64 {\n    return 1;\n  }\n  return 0;\n}\n',
    "IRSHAPE",
    { run: (ir, expect) => {
        const fn = ir.funcs.find((f) => f.name === "fill");
        expect(fn !== undefined, true, "fill present");
        const stateLocal = fn.locals.findIndex((l) => l.name === "state");
        expect(stateLocal >= 0, true, "the state local present");
        // The substrate hands the state's advance over carrier rows too
        // (oir$arg homes), so the group law reads "no storeLocal of the
        // state row OR any of its carriers".
        const stateRows = new Set([stateLocal, ...fn.locals.filter((l) => l.carrierOf === stateLocal).map((l) => l.index)]);
        let group = null;
        const walk = (instrs) => {
          for (const instr of instrs) {
            if (instr.k !== "while") continue;
            let sets = 0;
            const scan = (list) => {
              for (const i of list) {
                if (i.k === "call" && String(i.func).includes("array_set")) sets++;
                if (i.k === "while") { scan(i.condInstrs); scan(i.body); }
                if (i.k === "if") { scan(i.then); scan(i.else); }
              }
            };
            scan(instr.body);
            if (sets === 4) group = instr;
            walk(instr.condInstrs);
            walk(instr.body);
          }
        };
        walk(fn.body);
        expect(group !== null, true, "the 4-store group loop present");
        // Re-recorded 2026-12-29 on the structured-SSA substrate: scalar
        // locals are def-use edges there, so the old fingerprint (one
        // storeLocal of the state row = the s4 store-back) is
        // unmeasurable — the advance is pure dataflow and the measured
        // group carries ZERO storeLocal of the state's rows. The law the
        // pin keeps: the group carries no loadLocal at all (every copy
        // folded: no temp round-trip survives coalescing) and no store of
        // the state row or its carriers (the advance never round-trips
        // through a row; a storeLocal of the state in the group would be
        // the dead step chain the group law deletes).
        expect(group.body.filter((i) => i.k === "loadLocal").length, 0,
          "every copy in the group folded: no loadLocal survives coalescing");
        expect(group.body.filter((i) => i.k === "storeLocal" && stateRows.has(i.dst)).length, 0,
          "no state-row store in the group (the advance is dataflow, not a row round-trip)");
      } }],
  // The sign-fix fold: `b = x as i64; if x < 0 { b += 2^32 }`
  // IS i64.extend_i32_u — the comparison, its zero constant and the whole
  // if are not emitted, so the branch (a coin flip on random data) leaves
  // the loop. The twin spells the identical value with `bits <= -1`, which
  // the fold's law (lt against the constant zero) refuses, so the twin
  // keeps the branch and must be the LARGER module. The gap records
  // at 19: the twin's kept `if` rides its adjacent
  // condition producer on the operand stack (its set/get pair gone, two
  // bytes). A red means the fold
  // stopped firing (silent perf rot) or changed a value (miscompile).
  ["opt/signfix-fires",
    'fn sum(n: i32) -> i64 {\n  let mut total: i64 = 0;\n  let mut i = 0;\n  while i < n {\n    let f: f32 = i as f32 * 1.5 - 100.0;\n    let bits = f.toBits();\n    let mut b: i64 = bits as i64;\n    if bits < 0 {\n      b += 4294967296;\n    }\n    total += b;\n    i += 1;\n  }\n  total\n}\nfn main() -> i32 {\n  let x = sum(50);\n  if x == 0 {\n    return 1;\n  }\n  return 0;\n}\n',
    "OPT",
    { twin:
        'fn sum(n: i32) -> i64 {\n  let mut total: i64 = 0;\n  let mut i = 0;\n  while i < n {\n    let f: f32 = i as f32 * 1.5 - 100.0;\n    let bits = f.toBits();\n    let mut b: i64 = bits as i64;\n    if bits <= -1 {\n      b += 4294967296;\n    }\n    total += b;\n    i += 1;\n  }\n  total\n}\nfn main() -> i32 {\n  let x = sum(50);\n  if x == 0 {\n    return 1;\n  }\n  return 0;\n}\n',
      wantTwinBytesMore: 19 }],
  // The walker-sharing law: two element-access sites whose
  // address forms differ only by a constant share one strength-reduced
  // register, the delta folded into the memarg offset (ir.ts addrOffset),
  // anchored at the group's smallest constant so every offset is
  // non-negative (a wrapped-negative memarg offset reads ~4 GiB ahead and
  // traps). The unrolled 2-tap loop offers exactly the shape: two register
  // walkers, and precisely the +4 offsets of the second tap of each pair.
  // The IR-shape check reads the compile result's annotations; a red means
  // the grouping stopped firing or an offset went negative (the trap law).
  // The loop bound is the RUNTIME parameter on purpose: the
  // full constant-trip unroll dissolves a `while k < 16` tap loop into
  // straight-line copies whose constant-index sites the strength pass's
  // static fold serves instead (no register exists — there is no loop), so
  // the sharing law is pinned on the 2x-unrolled runtime-bound shape where
  // the registers live.
  // The constant-folding pass: without it, `x += k()` where
  // `k() = 360.0 * pi() / 180.0` compiles ~35% larger than the literal
  // spelling because nothing folds the inlined constants.
  // The firing side is exactly that shape; the twin keeps BOTH f64 binops by
  // making the multiplicand a loop-written opaque (the fold's own law refuses
  // it), so the pair differs exactly where the fold fired. Both sides must
  // return the same checksum with zero leaks (the folded constant is
  // bit-for-bit what the runtime mul/div answers — 360*pi/180 === 2*pi in
  // IEEE doubles), and the folded loop must be measurably SMALLER code than
  // the mul/div twin (measured gap 50 bytes; pinned at 35). A red means the
  // fold stopped firing (silent perf rot) or folded to a different value
  // (miscompile).
  // The accumulator-chain fusion (emit plan skipStore + producer-less
  // skipGet pairs): a run of `acc = acc + p` sums keeps the running value on
  // the operand stack — one `local.get acc` at the run's head, one
  // `local.set acc` at its tail, the intermediate set/get round-trips gone.
  // The twin interleaves a second (zero-valued, opaque) accumulator: the
  // span between a skipped store and its consumer would then park the other
  // chain's deferred sums, which fold into nothing of the next member —
  // the INTERLEAVED-ACCUMULATORS law (the operand stack is LIFO across
  // chains; the second chain's producer-less pop would grab the wrong
  // chain's ride) refuses every step, so the twin keeps every round-trip.
  // Both sides answer the same checksum with zero leaks; the fused side must
  // be measurably smaller code (measured gap 225 bytes; pinned at 100).
  ["opt/accfuse-fires",
    'fn main() -> i32 {\n  let mut xs: Array[i32] = Array.new();\n  xs.push(3); xs.push(5); xs.push(7);\n  let mut acc: i32 = 0;\n  acc += xs.get(0);\n  acc += xs.get(1);\n  acc += xs.get(2);\n  return acc;\n}\n',
    "OPT",
    { twin:
        'fn main() -> i32 {\n  let mut xs: Array[i32] = Array.new();\n  xs.push(3); xs.push(5); xs.push(7); xs.push(0); xs.push(0);\n  let mut acc: i32 = 0;\n  let mut n: i32 = 0;\n  acc += xs.get(0);\n  n += xs.get(3);\n  acc += xs.get(1);\n  n += xs.get(4);\n  acc += xs.get(2);\n  return acc + n;\n}\n',
      maxBodyDelta: 0, wantTwinBytesMore: 100 }],
  // The INTER-ACCUMULATOR transfer law: `a = a + x; s = s + a` matches the
  // next-member shape through the commutative rhs, but the run's last kept
  // store writes the OTHER accumulator — the head accumulator would never be
  // written back and every later read of it would go stale. The plan scan
  // refuses it (the tail store must write the same accumulator the head
  // store writes). This exact shape is why the law exists: the pre-revert
  // compiler fused it and answered 14 (a stale `a`) where the spelling
  // demands 56*10+6 = 126 — recorded here so the refusal is a claim, not a
  // memory.
  ["opt/acc-transfer-refused",
    'fn main() -> i32 {\n  let mut xs: Array[i32] = Array.new();\n  xs.push(2); xs.push(2); xs.push(2);\n  let mut a: i32 = 0;\n  let mut s: i32 = 0;\n  a += xs.get(0);\n  s += a;\n  a += xs.get(1);\n  s += a;\n  a += xs.get(2);\n  s += a;\n  return s * 10 + a;\n}\n',
    "", 126],
  // A single-write temp an ALLOCATION also reads keeps its store. The plan's
  // fold laws judge a temp by its total read count, and the read-count scan
  // missed the operand sources of allocStruct fields / allocEnum payloads /
  // allocClosure captures (its enumeration twin counted them): the same
  // `u16 as u32` cast spelled twice — once feeding an adjacent comparison,
  // once an ESCAPING struct's field — commoned into one temp that looked
  // read once, the pair fold suppressed its store, and the construction's
  // `local.get` answered the unwritten slot (0). Observed live in std/wasm's
  // rho-side ABI reader (the prologue's version read again by the Abi
  // construction answered 0); the compiler suite holds the same law as
  // alloc-field-read.test.ts.
  ["opt/alloc-field-read-fresh",
    'struct Out {\n  v: u32,\n}\nfn main() -> i32 {\n  let x: u16 = 1;\n  if x as u32 != 1 {\n    return 1;\n  }\n  let mut sink: Array[Out] = Array.new();\n  sink.push(Out { v: x as u32 });\n  let o = sink.get(0);\n  if o.v != 1 {\n    return 2;\n  }\n  0\n}\n',
    "", 0],
  // The interleaved-accumulators refusal, as a value: three chains stepping
  // in alternation keep every set/get round-trip (the span law refuses each
  // chain), so the answers are the un-fused arithmetic — n=3, s=9.
  ["opt/acc-interleave-refused",
    'fn main() -> i32 {\n  let mut xs: Array[i32] = Array.new();\n  xs.push(1); xs.push(3); xs.push(1); xs.push(3); xs.push(1); xs.push(3);\n  let mut n: i32 = 0;\n  let mut s: i32 = 0;\n  n += xs.get(0);\n  s += xs.get(1);\n  n += xs.get(2);\n  s += xs.get(3);\n  n += xs.get(4);\n  s += xs.get(5);\n  return n * 10 + s;\n}\n',
    "", 39],
  // The while-condition inversion (emit plan invertCmp): the if-less while's
  // condition producer emits inverted so the branch test drops its
  // `i32.eqz` — one op per loop iteration in every kernel. The twin spells
  // the same loop over f32: float `lt` and `ge` disagree on NaN operands
  // (both false), so a float lt keeps its comparison and its eqz — the
  // NaN law the inversion must respect. Both sides answer the same trip
  // count; the inverted side must be measurably smaller code (measured gap
  // 23 bytes; pinned at 12). A red means the inversion stopped firing or a
  // float comparison started inverting (the NaN law broke).
  ["opt/condinvert-fires",
    'fn main() -> i32 {\n  let mut xs: Array[i32] = Array.new();\n  xs.push(10);\n  let mut i: i32 = 0;\n  let mut t: i32 = 0;\n  while i < xs.get(0) {\n    t += 1;\n    i += 1;\n  }\n  return t;\n}\n',
    "OPT",
    { twin:
        'fn main() -> i32 {\n  let mut xs: Array[f32] = Array.new();\n  xs.push(10.0);\n  let mut i: f32 = 0.0;\n  let mut t: i32 = 0;\n  while i < xs.get(0) {\n    t += 1;\n    i += 1.0;\n  }\n  return t;\n}\n',
      maxBodyDelta: 0, wantTwinBytesMore: 12 }],
  // The NaN half of the inversion law, as a value: a while whose float-lt
  // condition is NaN at entry answers zero trips (NaN < 3.0 is false, the
  // same answer the un-inverted eqz spelling gives). A build that inverted
  // the float lt would spin until the program's own guard trips and answer
  // 5 — red.
  ["opt/condinvert-nan-refused",
    'fn main() -> i32 {\n  let mut xs: Array[f32] = Array.new();\n  xs.push(0.0);\n  let nan: f32 = 0.0 / xs.get(0);\n  let mut t: i32 = 0;\n  while nan < 3.0 {\n    t += 1;\n    if t > 5 { break; }\n  }\n  return t;\n}\n',
    "", 0],
  ["opt/constprop-folds",
    'fn pi() -> f64 { 3.141592653589793 }\nfn deg2rad() -> f64 { 360.0 * pi() / 180.0 }\nfn main() -> i32 {\n  let mut x = 0.0;\n  let mut i = 0;\n  while i < 1000 { x += deg2rad(); i += 1; }\n  x as i32\n}\n',
    "OPT",
    { twin:
        'fn pi() -> f64 { 3.141592653589793 }\nfn deg2rad(d: f64) -> f64 { d * pi() / 180.0 }\nfn main() -> i32 {\n  let mut x = 0.0;\n  let mut d = 360.0;\n  let mut i = 0;\n  while i < 1000 { x += deg2rad(d); d += 0.0; i += 1; }\n  x as i32\n}\n',
      wantTwinBytesMore: 35 }],
  // The folded IR shape of the same tax case, pinned exactly: main carries
  // NO f64 mul/div anywhere (both folded), the one f64 constant the fold
  // answers is 2*pi bit-exact (the correctly rounded double, not an
  // intermediate), and no f64 const is writer-only — the pass's bounded
  // cleanup must have removed the fold's own orphans (pi's literal and its
  // carrier chain), leaving every remaining constant a reader. A red means
  // the fold regressed to keeping the arithmetic or the orphan cleanup
  // stopped cascading.
  ["opt/constprop-irshape",
    'fn pi() -> f64 { 3.141592653589793 }\nfn deg2rad() -> f64 { 360.0 * pi() / 180.0 }\nfn main() -> i32 {\n  let mut x = 0.0;\n  let mut i = 0;\n  while i < 5 { x += deg2rad(); i += 1; }\n  x as i32\n}\n',
    "IRSHAPE",
    { run: (ir, expect) => {
        const main = ir.funcs.find((f) => f.name === "main");
        expect(main !== undefined, true, "main present");
        const instrs = [];
        const walk = (list) => {
          for (const instr of list) {
            instrs.push(instr);
            if (instr.k === "if") walk(instr.then), walk(instr.else);
            if (instr.k === "while") walk(instr.condInstrs), walk(instr.body);
            if (instr.k === "blockScope") walk(instr.body);
          }
        };
        walk(main.body);
        expect(instrs.some((i) => i.k === "binop" && i.wasm === "f64" && (i.op === "mul" || i.op === "div")), false,
          "no f64 mul/div survives in main");
        const f64consts = instrs.filter((i) => i.k === "const" && i.wasm === "f64").map((i) => i.value);
        expect(f64consts.some((v) => Object.is(v, 6.283185307179586)), true,
          "the folded 2*pi constant present, consts " + JSON.stringify(f64consts));
        const reads = new Set();
        for (const instr of instrs) {
          for (const l of [instr.src, instr.lhs, instr.rhs, instr.init, instr.cond]) {
            if (typeof l === "number") reads.add(l);
          }
          for (const a of instr.args ?? []) reads.add(a);
        }
        const writersOnly = instrs
          .filter((i) => i.k === "const" && i.wasm === "f64" && !reads.has(i.dst))
          .map((i) => i.value);
        expect(writersOnly, [], "no writer-only f64 consts (the orphan cleanup ran), got " + JSON.stringify(writersOnly));
      } }],
  ["opt/walker-share-irshape",
    'fn sum(n: i32) -> i64 {\n  let mut a: Array[f32] = Array.new();\n  let mut i = 0;\n  while i < n {\n    a.push(i as f32 * 0.25 - 4.0);\n    i += 1;\n  }\n  let mut s: f32 = 0.0;\n  let mut k = 0;\n  while k < n {\n    s = s + a.get(k) * a.get(n - 1 - k);\n    k += 1;\n  }\n  let bits = s.toBits();\n  let mut b: i64 = bits as i64;\n  if bits < 0 {\n    b += 4294967296;\n  }\n  b\n}\nfn main() -> i32 {\n  let x = sum(64);\n  if x == 0 {\n    return 1;\n  }\n  return 0;\n}\n',
    "IRSHAPE",
    { run: (ir, expect) => {
        // The perf12 computed-fill pre-sizing pass rewrites the fill loop's
        // push into element stores, so the FILL loop now carries its own
        // strength-annotated site (its own walker). This probe's law is the
        // TAP loop's sharing — the two `a.get` sites on `a` walk two
        // registers, not four — so the scan walks the tap loop's body only.
        const sites = [];
        const walk = (instrs) => {
          for (const instr of instrs) {
            if (instr.k === "call" && instr.addrLocal !== undefined) sites.push(instr);
            if (instr.k === "if") walk(instr.then), walk(instr.else);
            if (instr.k === "while") walk(instr.condInstrs), walk(instr.body);
            if (instr.k === "blockScope") walk(instr.body);
          }
        };
        const loops = [];
        const findLoops = (instrs) => {
          for (const instr of instrs) {
            if (instr.k === "while") loops.push(instr);
            if (instr.k === "if") findLoops(instr.then), findLoops(instr.else);
            if (instr.k === "blockScope") findLoops(instr.body);
          }
        };
        for (const fn of ir.funcs) findLoops(fn.body);
        const taps = loops.find((l) => l.body.some((ins) => ins.k === "call" && ins.func.includes("array_get")));
        expect(taps !== undefined, true, "the tap loop is present");
        sites.length = 0;
        walk(taps.condInstrs, sites);
        walk(taps.body, sites);
        expect(sites.length, 4, "four strength-annotated sites in the tap loop (2 taps x 2 arrays)");
        expect(new Set(sites.map((x) => x.addrLocal)).size, 2, "two walkers, not four");
        const offs = sites.map((x) => x.addrOffset ?? 0).sort((a, b) => a - b);
        expect(JSON.stringify(offs), JSON.stringify([0, 0, 4, 4]), "offsets [0,0,4,4] — shared, non-negative");
      } }],
  // The push fast path: a scalar push loop's capacity check + store + length
  // bump expand in place (the perf-attribution lab's third-ranked lever,
  // ~-10% on fir); only a FULL array pays the runtime call, and the grow
  // path stays in the callee. This probe pins the CORRECTNESS half: the
  // firing side and the twin produce identical results with zero leaks, and
  // neither side grows the module's body set (the expansion is in-place, no
  // helper bodies move). No byte pin on purpose: the refused twin must push
  // HEAP values (the expander's own gate — only scalar pushes expand), and a
  // heap-valued twin drags in different runtime machinery, so any code-section
  // gap mixes the type difference with the rewrite. (The expansion's own
  // byte cost is small: fir's two push sites measure +96 bytes.)
  ["opt/push-inline-fires",
    'fn fill(n: i32) -> i64 {\n  let mut a: Array[i32] = Array.new();\n  let mut i = 0;\n  while i < n {\n    a.push(i * 3);\n    i += 1;\n  }\n  let mut s: i64 = 0;\n  let mut j = 0;\n  while j < n {\n    s += a.get(j) as i64;\n    j += 1;\n  }\n  s\n}\nfn main() -> i32 {\n  let x = fill(100);\n  if x == 0 {\n    return 1;\n  }\n  return 0;\n}\n',
    "OPT",
    { twin:
        'fn fill(n: i32) -> i64 {\n  let mut a: Array[string] = Array.new();\n  let mut i = 0;\n  while i < n {\n    a.push("x" + "y");\n    i += 1;\n  }\n  let mut s: i64 = 0;\n  let mut j = 0;\n  while j < n {\n    s += a.get(j).len() as i64;\n    j += 1;\n  }\n  s\n}\nfn main() -> i32 {\n  let x = fill(100);\n  if x == 0 {\n    return 1;\n  }\n  return 0;\n}\n',
      maxBodyDelta: 0 }],
  // The SIMD operand-copy fold (coalescing x std/simd): every v128/scalar
  // operand temp is a write-once loadLocal copy the coalescing pass renames
  // onto its producer's dst, so a splat/extract/replace-bearing body keeps
  // ZERO loadLocal instructions and all three SIMD kinds read their
  // operands directly. The enumeration MUST stay mirrored between the
  // pass's two switches (splat/extract read src, replace reads src AND
  // value): a count-without-rename or rename-without-count asymmetry could
  // delete a copy while a read survives — a read of a never-written local —
  // so the probe also pins the soundness invariant over EVERY function of
  // the module (no local is read but never written; params exempt). A red
  // means the fold stopped firing (the copies are back: silent perf rot) or
  // the invariant broke (a deleted copy left a dangling read: miscompile).
  ["opt/simd-coalesce-irshape",
    'fn main() -> i32 {\n  let mut xs: Array[f32] = Array.new();\n  let mut i = 0;\n  while i < 8 {\n    xs.push((i + 1) as f32);\n    i = i + 1;\n  }\n  let s = xs.loadF32x4(0).bits();\n  let m = s.f32x4Mul(s);\n  let one = 2.0f32.f32x4Splat();\n  let a = m.f32x4Add(one);\n  let k = (7).i32x4Splat().i32x4ReplaceLane(1, 9);\n  (a.f32x4ExtractLane(0) + a.f32x4ExtractLane(3)) as i32 + k.i32x4ExtractLane(1)\n}\n',
    "IRSHAPE",
    { run: (ir, expect) => {
        const countKinds = (fn) => {
          const counts = {};
          const walk = (instrs) => {
            for (const instr of instrs) {
              counts[instr.k] = (counts[instr.k] ?? 0) + 1;
              if (instr.k === "if") walk(instr.then), walk(instr.else);
              if (instr.k === "while") walk(instr.condInstrs), walk(instr.body);
              if (instr.k === "blockScope") walk(instr.body);
            }
          };
          walk(fn.body);
          return counts;
        };
        const main = ir.funcs.find((f) => f.name === "main");
        const counts = countKinds(main);
        expect(counts.loadLocal, undefined, "no operand copy survives in main");
        expect(counts.simdSplat, 2, "f32 splat + i32 splat present");
        expect(counts.simdReplaceLane, 1, "replace present");
        expect(counts.simdExtractLane, 3, "three extracts present");
        // The soundness invariant, every function: each read local is a
        // param or written somewhere in the same function.
        for (const fn of ir.funcs) {
          const written = new Set(fn.params.map((p) => p.index));
          const reads = [];
          const walk = (instrs) => {
            for (const instr of instrs) {
              const w = instr.dst;
              if (w !== undefined && ["const", "loadStaticString", "loadLocal", "storeLocal", "dup", "binop", "unop", "simdSplat", "simdExtractLane", "simdReplaceLane", "convert", "reinterpret", "convertInt", "enumTag", "loadField", "loadPayload", "concatN", "allocStruct", "allocEnum", "allocClosure", "allocDyn"].includes(instr.k)) written.add(w);
              if (instr.k === "declareLocal") written.add(instr.local);
              if (instr.k === "call" || instr.k === "callIndirect") { if (instr.dst !== undefined) written.add(instr.dst); }
              const note = (l) => { if (l !== undefined) reads.push(l); };
              switch (instr.k) {
                case "loadLocal": case "storeLocal": case "unop": case "convert": case "reinterpret": case "convertInt": case "simdSplat": case "simdExtractLane": note(instr.src); break;
                case "simdReplaceLane": note(instr.src); note(instr.value); break;
                case "declareLocal": note(instr.init); break;
                case "binop": note(instr.lhs); note(instr.rhs); break;
                case "enumTag": case "loadField": case "loadPayload": case "drop": case "dropField": note(instr.local); break;
                case "storeField": note(instr.local); note(instr.src); break;
                case "dupReg": note(instr.reg); break;
                case "dup": note(instr.src); break;
                case "call": for (const a of instr.args) note(a); break;
                case "callIndirect": note(instr.callee); note(instr.slot); for (const a of instr.args) note(a); break;
                case "if": case "while": note(instr.cond); break;
                case "return": note(instr.src); break;
                case "concatN": for (const p of instr.pieces) note(p); break;
                case "allocStruct": for (const f of instr.fields) note(f.src); break;
                case "allocEnum": for (const p of instr.payloads) note(p.src); break;
                case "allocClosure": for (const c of instr.captures) note(c.src); break;
                case "allocDyn": note(instr.payload); break;
                default: break;
              }
              if (instr.k === "if") walk(instr.then), walk(instr.else);
              if (instr.k === "while") walk(instr.condInstrs), walk(instr.body);
              if (instr.k === "blockScope") walk(instr.body);
            }
          };
          walk(fn.body);
          const dangling = [...new Set(reads)].filter((r) => !written.has(r));
          expect(dangling, [], `${fn.name}: no read of a never-written local`);
        }
      } }],
  // The bulk copy rewrite: the graphics/image row-copy idiom
  // `cur[x] = inflated[rowStart + 1 + x]` in a bounds-proven loop becomes one
  // `__rho_bytes_copy` call (memory.copy, with the helper keeping the scalar's
  // own order for the one overlap direction memmove would get wrong). This
  // probe pins the byte comparison: the firing side and a semantically
  // identical twin whose copy loop sits behind a parameter bound (its sites
  // keep their checks, so the rewrite refuses and no helper body is included)
  // must run to the same value with zero leaks. Re-taken 2026-12-29 on the
  // structured-SSA substrate: the row copy's bulk lowering is now the
  // VECTORIZER's — the copy loop carries one
  // rho_simd_bytes_load_i32x4_unchecked_b + one
  // rho_simd_bytes_store_i32x4_unchecked_b (plus a scalar strength-reduced
  // tail loop for the bound's remainder) instead of the runtime
  // `__rho_bytes_copy` helper call, which no longer fires on this shape.
  // The old parameter-bound twin no longer refuses (the vectorizer needs no
  // constant bound — the twin's copy loop vectorizes identically, measured
  // 14 bytes apart). The refusal twin is now the value-identical DESCENDING
  // walk (`x -= 1` from the bound), which the vector law refuses (the
  // counting shape must ascend), keeping its scalar copy loop. The firing
  // side is therefore the LARGER module — the bulk form duplicates the copy
  // work into the vector loop + tail (measured 145 bytes; pinned at 60) —
  // with no new function bodies. A red means the bulk form stopped firing
  // on the ascending row (silent perf rot) or changed a value (miscompile
  // the checksum catches).
  ["opt/bytecopy-fires",
    'fn main() -> i32 {\n  let mut inflated = Bytes.new();\n  let mut k = 0;\n  while k < 100 {\n    inflated.push(k as byte);\n    k += 1;\n  }\n  let mut cur = Bytes.new();\n  let mut f = 0;\n  while f < 50 {\n    cur.push(0);\n    f += 1;\n  }\n  let rowBytes = 50;\n  let rowStart = 0;\n  let mut x = 0;\n  while x < rowBytes {\n    cur[x] = inflated[rowStart + 1 + x];\n    x += 1;\n  }\n  let mut bad = 0;\n  let mut j = 0;\n  while j < 50 {\n    if cur[j] as i32 != j + 1 {\n      bad += 1;\n    }\n    j += 1;\n  }\n  return bad;\n}\n',
    "OPT",
    { twin:
        'fn main() -> i32 {\n  let mut inflated = Bytes.new();\n  let mut k = 0;\n  while k < 100 {\n    inflated.push(k as byte);\n    k += 1;\n  }\n  let mut cur = Bytes.new();\n  let mut f = 0;\n  while f < 50 {\n    cur.push(0);\n    f += 1;\n  }\n  let rowBytes = 50;\n  let rowStart = 0;\n  let mut x = rowBytes;\n  while x > 0 {\n    x -= 1;\n    cur[x] = inflated[rowStart + 1 + x];\n  }\n  let mut bad = 0;\n  let mut j = 0;\n  while j < 50 {\n    if cur[j] as i32 != j + 1 {\n      bad += 1;\n    }\n    j += 1;\n  }\n  return bad;\n}\n',
      wantBodiesDelta: 0, wantSelfBytesMore: 60 }],
  // The overlap-safety behavior probe: the one direction where memmove and
  // the ascending scalar loop DIFFER — destination window above the source
  // window, overlapping — is exactly the case the bulk forms must refuse or
  // reproduce in the scalar's byte order (the smear). Re-taken 2026-12-29
  // on the structured-SSA substrate: the vectorizer REFUSES the distance-4
  // self-copy on BOTH sides (measured: each keeps the scalar
  // strength-reduced copy loop — `get_b`/`set_b` sites with address
  // registers and hoisted checks) and both run to the SAME accumulator with
  // zero leaks — the conservative refusal plus the scalar order is the law.
  // The old byte pin is gone deliberately: the firing side's constant-trip
  // check loop fully unrolls to 64 straight-line unchecked reads while the
  // twin's stays looped (an unroll-composition difference measured at 767
  // bytes, unrelated to the copy rewrite), so the size gap no longer
  // isolates anything. A red means the values drifted (a vector law that
  // fires on overlapping windows would be a miscompile memmove would hide,
  // since the memmove direction agrees either way) or the bodies grew.
  ["opt/bytecopy-overlap",
    'fn main() -> i32 {\n  let mut buf = Bytes.new();\n  let mut k = 0;\n  while k < 64 {\n    buf.push(k as byte);\n    k += 1;\n  }\n  let mut i = 0;\n  while i < 32 {\n    buf[i + 4] = buf[i];\n    i += 1;\n  }\n  let mut acc = 0;\n  let mut j = 0;\n  while j < 64 {\n    acc += buf[j] as i32;\n    j += 1;\n  }\n  return acc;\n}\n',
    "OPT",
    { twin:
        'fn smear(mut buf: Bytes, n: i32) -> i32 {\n  let mut i = 0;\n  while i < n {\n    buf[i + 4] = buf[i];\n    i += 1;\n  }\n  let mut acc = 0;\n  let mut j = 0;\n  while j < 64 {\n    acc += buf[j] as i32;\n    j += 1;\n  }\n  acc\n}\nfn main() -> i32 {\n  let mut buf = Bytes.new();\n  let mut k = 0;\n  while k < 64 {\n    buf.push(k as byte);\n    k += 1;\n  }\n  return smear(buf, 32);\n}\n',
      maxBodyDelta: 1 }],
  // The bulk-copy fire's IR shape. Re-recorded 2026-12-29 on the
  // structured-SSA substrate: the bulk lowering is the VECTORIZER's — the
  // copy loop carries exactly one rho_simd_bytes_load_i32x4_unchecked_b and
  // one rho_simd_bytes_store_i32x4_unchecked_b (the i32x4 borrowed pair,
  // whose _b spellings the rc verifier leans on) and NO scalar byte access,
  // and the runtime `__rho_bytes_copy` helper call is gone from the module
  // (the scalar remainder rides a separate strength-reduced tail loop
  // outside the vector loop). A red means the emitted vector shape drifted
  // (the borrow law is what the balance verifier and the emitter's dup
  // logic lean on) or the helper form came back.
  ["opt/bytecopy-irshape",
    'fn main() -> i32 {\n  let mut inflated = Bytes.new();\n  let mut k = 0;\n  while k < 100 {\n    inflated.push(k as byte);\n    k += 1;\n  }\n  let mut cur = Bytes.new();\n  let mut f = 0;\n  while f < 50 {\n    cur.push(0);\n    f += 1;\n  }\n  let rowBytes = 50;\n  let rowStart = 0;\n  let mut x = 0;\n  while x < rowBytes {\n    cur[x] = inflated[rowStart + 1 + x];\n    x += 1;\n  }\n  let mut bad = 0;\n  let mut j = 0;\n  while j < 50 {\n    if cur[j] as i32 != j + 1 {\n      bad += 1;\n    }\n    j += 1;\n  }\n  return bad;\n}\n',
    "IRSHAPE",
    { run: (ir, expect) => {
        const copies = [];
        const vectorLoops = [];
        const walk = (instrs, inLoop) => {
          for (const instr of instrs) {
            if (instr.k === "call" && instr.func === "__rho_bytes_copy") copies.push(instr);
            if (instr.k === "while") {
              const scalar = [];
              let simdLoad = 0;
              let simdStore = 0;
              const scan = (list) => {
                for (const i of list) {
                  if (i.k === "call") {
                    const f = String(i.func);
                    if (f === "rho_simd_bytes_load_i32x4_unchecked_b") simdLoad++;
                    if (f === "rho_simd_bytes_store_i32x4_unchecked_b") simdStore++;
                    if (f.startsWith("rho_bytes_get") || f.startsWith("rho_bytes_set")) scalar.push(f);
                  }
                  if (i.k === "while") { scan(i.condInstrs); scan(i.body); }
                  if (i.k === "if") { scan(i.then); scan(i.else); }
                }
              };
              scan(instr.body);
              if (simdLoad > 0 || simdStore > 0) vectorLoops.push({ simdLoad, simdStore, scalar });
              walk(instr.condInstrs, true);
              walk(instr.body, true);
            }
            if (instr.k === "if") walk(instr.then, inLoop), walk(instr.else, inLoop);
            if (instr.k === "blockScope") walk(instr.body, inLoop);
          }
        };
        for (const fn of ir.funcs) walk(fn.body, false);
        expect(copies.length, 0, "no __rho_bytes_copy helper call remains");
        expect(vectorLoops.length, 1, "one vector copy loop");
        expect(vectorLoops[0].simdLoad, 1, "one borrowed i32x4 load in the copy loop");
        expect(vectorLoops[0].simdStore, 1, "one borrowed i32x4 store in the copy loop");
        expect(JSON.stringify(vectorLoops[0].scalar), JSON.stringify([]),
          "no scalar byte access left in the vector copy loop");
      } }],

  // The scalar-append fire: `s += "${c}"` (one char piece) lowers to ONE
  // rho_str_concat_char call — no rho_fmt_char, no rho_str_concat in the
  // function — where the generic `s = s + "${c}"` spelling keeps the
  // format-then-concat chain and the fresh one-value string it allocates.
  // Both sides must hash the same 60-char accumulator with zero leaks, and
  // the firing side must not carry MORE runtime bodies (one helper replaces
  // the formatter pair). The work removed is pinned by the irshape probe
  // below (the formatter's absence), not by code bytes: the char helper's
  // UTF-8 ladder is bigger than the formatter body it replaces, so the
  // firing module is bytes-larger while doing strictly less work per append
  // (measured: firing side +99 code bytes, one allocation+drop fewer per
  // appended character).
  ["opt/scalarappend-fires",
    'fn main() -> i32 {\n  let mut s = "";\n  let mut i = 0;\n  while i < 60 {\n    let c: char = (97 + i % 26) as byte as char;\n    s += "${c}";\n    i += 1;\n  }\n  let mut h = 0;\n  for ch in s {\n    h = h * 131 + ch as i32;\n  }\n  return h;\n}\n',
    "OPT",
    { twin:
        'fn main() -> i32 {\n  let mut s = "";\n  let mut i = 0;\n  while i < 60 {\n    let c: char = (97 + i % 26) as byte as char;\n    s = s + "${c}";\n    i += 1;\n  }\n  let mut h = 0;\n  for ch in s {\n    h = h * 131 + ch as i32;\n  }\n  return h;\n}\n',
      maxBodyDelta: 0 }],
  // The append lever's IR shape: the whole function carries ONE
  // rho_str_concat_char call consuming the accumulator, and no formatter
  // call anywhere — the intermediate one-value string is the thing the lever
  // deletes, so a surviving rho_fmt_char means the intercept stopped firing.
  ["opt/scalarappend-irshape",
    'fn main() -> i32 {\n  let mut s = "";\n  let mut i = 0;\n  while i < 60 {\n    let c: char = (97 + i % 26) as byte as char;\n    s += "${c}";\n    i += 1;\n  }\n  let mut h = 0;\n  for ch in s {\n    h = h * 131 + ch as i32;\n  }\n  return h;\n}\n',
    "IRSHAPE",
    { run: (ir, expect) => {
        const appends = [];
        const fmts = [];
        const walk = (instrs) => {
          for (const instr of instrs) {
            if (instr.k === "call") {
              if (instr.func === "rho_str_concat_char") appends.push(instr);
              if (instr.func.startsWith("rho_fmt_")) fmts.push(instr.func);
            }
            if (instr.k === "if") walk(instr.then), walk(instr.else);
            if (instr.k === "while") walk(instr.condInstrs), walk(instr.body);
            if (instr.k === "blockScope") walk(instr.body);
          }
        };
        for (const fn of ir.funcs) walk(fn.body);
        expect(appends.length, 1, "one rho_str_concat_char call");
        expect(JSON.stringify(fmts), JSON.stringify([]), "no formatter call — no intermediate string");
      } }],
  // The digit twin: an i32 append fires rho_str_concat_i32 (digits formatted
  // straight into the accumulator) against the generic `+` twin, same value.
  ["opt/scalarappend-digit-fires",
    'fn main() -> i32 {\n  let mut s = "";\n  let mut i = 0;\n  while i < 40 {\n    s += "${i % 10}";\n    i += 1;\n  }\n  return s.len();\n}\n',
    "OPT",
    { twin:
        'fn main() -> i32 {\n  let mut s = "";\n  let mut i = 0;\n  while i < 40 {\n    s = s + "${i % 10}";\n    i += 1;\n  }\n  return s.len();\n}\n',
      maxBodyDelta: 0, wantTwinBytesMore: 40 }],

];

