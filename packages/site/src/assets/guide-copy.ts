/**
 * The guide page's own copy (English + Simplified Chinese). The section
 * prose teaches the language; the example cards it embeds are real files
 * from `examples/`, whose titles come from `example-titles.ts`.
 */

import type { Copy } from "./i18n.js";

export const GUIDE_COPY: Copy = {
  en: {
    "guide.title": "rho — the language guide",
    "guide.meta":
      "The rho language guide: types, control flow, pattern matching, traits and generics, closures, collections, errors and the memory model — every example runnable in your browser.",
    "guide.eyebrow": "The guide",
    "guide.head": "The language, <em>one runnable step</em> at a time",
    "guide.lede":
      "Short sections take the language apart, and every card compiles and runs right here — most are the repository's own example files, the rest checked by the same test suite.",
    "guide.spec": "The full language overview →",

    "guide.vars.title": "Variables and types",
      "guide.vars.body":
      "<code>let</code> binds a name once; <code>let mut</code> allows assignment, compound forms included. A type is spelled, inferred, or written on the collection: <code>Array[i32]</code>, <code>Map[string, i32]</code>. Nothing converts on its own — <code>as</code> is the only route between numeric kinds, and two types that do not match are a compile error, not a surprise at run time. A top-level <code>const</code> names one compile-time value: the annotation is part of the grammar — no inference — and the initializer must be a scalar literal, so anything computed is refused; every use site inlines the literal it names, and another file reads it qualified (<code>lib.SCALE</code>) — <code>pub</code> on a constant is inert notation.",
    "guide.vars.body2":
      "The primitives are <code>i32</code>, <code>i64</code>, <code>f32</code>, <code>f64</code>, <code>byte</code> (masked to 8 bits), <code>bool</code>, <code>char</code> (a Unicode scalar value) and <code>string</code> — with <code>unit</code> and the lane-typed SIMD families completing the set. Literals may carry digit separators (<code>8_000_000_000</code>) and are range-checked against their type.",

    "guide.flow.title": "Control flow",
    "guide.flow.body":
      "<code>if</code> is an expression — the branch taken is the value of the whole <code>if</code> — and blocks are expressions too, so a function's last expression is its return value. <code>while</code> loops carry <code>break</code> and <code>continue</code>; <code>loop { ... }</code> is the loop with no condition — only <code>break</code>, <code>return</code> or a trap leaves it, and a body without a <code>break</code> is proven diverging, so the code after it is unreachable and a function ending in one owes no tail return. <code>for x in a..b</code> walks an exclusive range and <code>a..=b</code> an inclusive one, and <code>for</code> also walks arrays, strings, sets, bytes, a Map's <code>(key, value)</code> pairs, and any value whose type implements the iterator trait (<code>std/iter</code>'s <code>Iterator</code>: an associated <code>type Item</code> plus <code>fn next(mut self) -> Option[Item]</code>) — the loop owns the iterator and pulls one value at a time.",
    "guide.flow.body2":
      "Recursion is ordinary; a function that ends in a call to itself compiles to a loop — the deep-recursion example sums one million numbers with no stack growth.",
    "guide.flow.body3":
      "<code>outer: while ...</code> labels a loop, <code>break outer;</code> and <code>continue outer;</code> reach it from any depth — labels must be unique among enclosing loops, never crossing closures. <code>for i, v in items</code> binds position and element, the counter a fresh immutable <code>i32</code> — collections only: a range is its own counter.",
    "guide.flow.body4":
      "<code>if let PATTERN = expr</code> and <code>while let PATTERN = expr</code> are the two-arm <code>match</code> spelled flat: the pattern must be refutable (an irrefutable one is rejected with the honest spelling named), the bindings live in the branch that earned them, <code>else if let</code> chains read flat, and a <code>while let</code>'s non-match is the loop's normal exit — no <code>break</code> needed.",

    "guide.patterns.title": "Pattern matching",
    "guide.patterns.body":
      "<code>match</code> takes a value apart: enum variants, struct shapes, tuple positions, ranges, literals and or-patterns, each arm possibly guarded by <code>if</code>. An at-binding <code>v @ subpattern</code> binds the whole value while the sub-pattern checks it — <code>Some(v @ 1..=9)</code> arms the range in place — and a slice pattern <code>[a, b, ..rest]</code> matches an array's prefix and binds the rest as a view, the length checked at run time so a wrong length falls through to the next arm, never trapping. Matching is exhaustive — a missing case is a compile error — and every arm produces the same type. Bindings fall out of the patterns: a struct pattern names the fields it wants and <code>..</code> absorbs the rest. The same shapes drive <code>if let</code> and <code>while let</code> — see control flow above.",

    "guide.enums.title": "Enums",
    "guide.enums.body":
      "An <code>enum</code> is a sum of variants, and a variant carries zero, one or several payloads — <code>enum Shape { Circle(i32), Rect(i32, i32), Empty }</code>. Constructors are spelled through the enum's name (<code>Shape.Circle(2)</code>), enums can be generic (<code>enum Tree[T]</code>) and recursive, and <code>match</code> must cover every variant — a missing case is a compile error.",
    "guide.enums.body2":
      "Two enums come predefined: <code>Option[T]</code> (<code>Some</code>/<code>None</code>) and <code>Result[T, E]</code> (<code>Ok</code>/<code>Err</code>) — and <code>?</code> hands the failure straight back to the caller: on a <code>Result</code> the error returns early (converted through a <code>From[E] for F</code> impl when the two error types differ), and on an <code>Option</code> in an <code>Option</code>-returning function <code>Some(v)</code> unwraps to <code>v</code> while <code>None</code> returns <code>None</code>.",
    "guide.enums.body3":
      "The constructors spell bare — <code>Some(x)</code>, <code>None</code>, <code>Ok(v)</code>, <code>Err(e)</code>, in expressions and in <code>match</code> arms alike. Each one resolves by the type the site expects (a pattern, by the scrutinee's), so the same four spellings build an <code>Option[i32]</code> or a <code>Result[string, E]</code> without a qualification. The qualified forms <code>Option.Some(...)</code> and <code>Result.Err(...)</code> stay as the fallbacks: where the call writes explicit type arguments (<code>Result.Err[string, MyErr](e)</code>), where a name you declared shadows a constructor, or where the constructor itself is a value (<code>xs.map(Result.Ok)</code> — the bare name has no value spelling). A qualified spelling the bare form would carry identically draws the compiler's style warning, and the language server rewrites it.",

    "guide.traits.title": "Structs, traits and dyn",
    "guide.traits.body":
      "A <code>struct</code> is a product of named fields; an <code>enum</code> a sum of variants that carry data. A literal can be built from a base: <code>P { x: 7, ..base }</code> lists the fields that change, the rest copy field-wise from <code>base</code> — which is read, never consumed. Inside a literal a bare identifier field puns: <code>Vec3 { x, y, z }</code> spells <code>field: field</code>, mixing freely with the longhand and the update's listed fields. A <code>trait</code> lists the methods a type must provide and an <code>impl</code> provides them. Where any implementing value will do, the parameter is typed <code>dyn Trait</code> and the call dispatches through a vtable — a trait's bare name is not a type.",
    "guide.traits.body2":
      "Operators are traits too: <code>impl Add for Vec2</code> gives your type <code>+</code>, <code>impl Eq</code> gives it <code>==</code>. Primitives keep their built-in operators, so only your own types can be overloaded. Methods take <code>self</code> by value; <code>mut self</code> marks the mutating ones — the call borrows the caller's object in place, so its binding stays fully usable after every call, and the receiver of a mut call must be a mutable place: a <code>let mut</code> binding, or a field chain over one.",
    "guide.traits.body3":
      "Dispatch through <code>dyn</code> costs a vtable hop and buys heterogeneity: one <code>Array[dyn Area]</code> holds every impl, each element boxes its value behind the vtable, and a call through the box reaches the impl of the value inside — a walk over the collection needs no <code>match</code>. Reach for <code>dyn</code> when the values arrive together at run time; where the set of types is fixed and known, a generic with a bound keeps every call statically dispatched.",

    "guide.valuestructs.title": "Value structs",
    "guide.valuestructs.body":
      "A <code>value struct</code> is a struct stored inline — no heap object, no reference counting, nothing for the leak counter to see. A value rides one wasm local per scalar field, and every copy — assignment, argument pass, method receiver — is those fields' plain copies, so writing a copy never touches the original. Fields must be non-heap themselves — numbers, <code>bool</code>, <code>byte</code>, <code>char</code>, or other value structs — and a generic one refuses a heap argument at the instantiation, naming the field.",
    "guide.valuestructs.body2":
      "A value struct is a legal return of functions, methods and closures — the multi-value wasm ABI carries the group out as one flattened value per member at zero RC cost, so <code>impl Add for Vec2</code> opens and <code>a + b</code> reads as math. The placements an inline group still cannot travel are compile errors naming the workaround: a closure capture, a <code>dyn</code> box, a collection element, an enum payload, <code>weak</code>, and the export/extern boundary (the host ABI keeps its refusal). Heap structs may hold value structs inline.",

    "guide.tuples.title": "Tuples",
    "guide.tuples.body":
      "A tuple <code>(T1, T2, ...)</code> is an anonymous fixed-size product of at least two elements: the type is written <code>(i32, string)</code> in any type position, elements are positional (<code>t.0</code>, <code>t.1</code>, nested chains like <code>t.1.0</code>), and the same shapes <code>match</code> uses take them apart — <code>let (n, label) = point;</code>. They are immutable: a new tuple replaces the old one whole. Underneath a tuple is an anonymous struct — same layout, same reference counting.",

    "guide.generics.title": "Generics and bounds",
    "guide.generics.body":
      "Functions and types take type parameters — <code>struct Pair[T]</code>, <code>fn swap[T](pair: Pair[T]) -> Pair[T]</code> — and bounds like <code>T: Shape</code> put contracts on them: a call whose type lacks the bound's impl does not compile. Type arguments infer from the arguments, or a call site pins them explicitly — <code>id[i32](5)</code>, <code>Map.new[K, V]()</code> — which is what makes zero-sample constructors (<code>fn newStack[T]() -> Stack[T]</code>) callable. A generic function is checked once and compiled per use; a self-recursive one still compiles, monomorphized. A parameter named through an associated-type projection counts as named — <code>data: Array[T.Store]</code> names <code>T</code> — and a <code>phantom</code> parameter is named in no field type at all: every construction spells it, through the explicit list or the annotation. An impl block can bound a parameter the declaration left free — <code>impl[T: Dtype] NdArray[T] { ... }</code> — and the block's members resolve exactly where the instance's argument carries the bound; bounds never specialize. The ten binary operator traits carry an associated type <code>Rhs</code>, the right operand's type: an impl binds it in the trait's type-argument list on the header — <code>impl[T] Mul[f64] for Arr[T]</code> — or binds it to <code>Self</code> by writing none; coherence keys an impl by trait, type and binding, so the two impls coexist, and <code>a * b</code> resolves by both operand types — an exact <code>Rhs</code> match beats the <code>Self</code> binding.",

    "guide.closures.title": "Closures and function values",
    "guide.closures.body":
      "A function's name is a value, a parameter can be typed <code>(i32, i32) -> i32</code>, and <code>fn(x: i32) -> i32 { ... }</code> is a closure expression — passed, returned, stored. The light form <code>fn(a, b) => a * b</code> spells the parameter names and the body only, and takes every annotation from the expected fn type at the site — an argument in a fn-typed parameter's position, an annotated <code>let</code>, a return position. A captured <code>let mut</code> becomes one shared heap cell: writes through the closure are visible outside it, and the other way around.",

    "guide.collections.title": "Collections",
    "guide.collections.body":
      "<code>Array[T]</code>, <code>Map[K, V]</code>, <code>Set[T]</code> and <code>Bytes</code> are built in and reference-counted like every other value. <code>Map.get</code> returns an <code>Option</code>, because a key can be missing — and <code>m.getOr(k, fallback)</code> spells the one-call read with the fallback named; interpolation <code>\"${expr}\"</code> builds text without a builder API. Sets and maps are hash-based: iteration order is unspecified, and <code>for</code> (like <code>keys()</code> and <code>values()</code>) walks the table's own slot order — a loop over a set or a map allocates nothing, and a table that changes underneath a running loop (a <code>set</code>, a new <code>add</code>, a removal of a present key) trips the loop's fail-fast check and traps (\"map changed during iteration\"), the Java rule.",
    "guide.collections.body2":
      "Arrays and Bytes index: <code>a[i]</code> reads, <code>a[i] = v</code> writes — the same bounds check <code>.get(i) / .set(i, v)</code> carry, the same trap record. A Bytes write stores the value's low 8 bits, so compound forms wrap at the byte edge. No <code>mut</code> needed.",
    "guide.collections.body2b":
      "Byte storage answers typed reads at a byte offset: <code>Bytes</code>, <code>Array[byte]</code> and a <code>Slice[byte]</code> carry <code>loadI8/loadU8/loadI16/loadU16/loadI32/loadU32/loadI64/loadF32/loadF64</code> and the <code>store</code> twins, little-endian by the wasm memory's own byte order, each one wasm instruction at any byte offset. The whole width must fit the byte length — a width ending exactly at the last byte succeeds, one crossing it traps with the record naming the offset and the length — and every form has an <code>Unchecked</code> twin that runs the same one instruction check-free. The narrow scalar arrays (<code>Array[i8]</code>, <code>Array[i16]</code>, <code>Array[u16]</code>) stay word-wide: the numeric stack stores those dtypes as bytes, not in packed arrays, and no 8-bit float scalar type joins the language.",
    "guide.collections.body3":
      "Questions over a collection need not materialize intermediate arrays: <code>std/iter</code>'s <code>lazy</code> opens a view over an array, <code>.filter</code>, <code>.map</code> (a method with a type parameter of its own — the stage that changes the element type composes in the chain) are wraps, not loops, and every terminal — <code>.count()</code>, <code>.sum()</code>, <code>.first()</code>, <code>.take(n)</code>, <code>.join(sep)</code> — runs ONE fused loop over the whole chain: the filter drops what it drops and never builds what it drops. <code>take</code> bounds the first n survivors, not the first n slots, <code>first()</code> short-circuits at the hit, and a view is consumed once — each question builds its own chain.",

    "guide.comptime.title": "Compile-time evaluation",
    "guide.comptime.body":
      "A top-level <code>const</code> can also name the result of a <code>comptime</code> call: <code>const TABLE: Array[i32] = comptime squares(20);</code> runs the ordinary function <code>squares</code> while the compiler works and stores the answer as static data in the module — every read of the name answers from that one table, nothing rebuilds at run time, and a constant no code mentions is not even in the module. The callee is an ordinary function the program carries: recursion, loops, arrays, structs, tuples and enum payloads all evaluate, <code>std/math</code>'s pure functions included — and the stored result equals what the same function answers at run time, bit for bit.",
    "guide.comptime.body2":
      "The evaluation follows plain rules. The callee and everything it reaches stays inside this compile's own source and stays pure: no externs (a clock or a host call has no source here to run), no I/O, no closures, no maps or sets, no <code>?</code>, no string interpolation. Its arguments are the constant family — literals and constants declared before it, with arithmetic over them (<code>comptime squares(COUNT * 2)</code>). Two budgets bound the work (<code>[build.comptime]</code>'s <code>max-steps</code> and <code>max-depth</code>), so a computation that explodes is refused with the raise named instead of hanging the build. And anything the runtime would trap on — a division by zero, an out-of-range index — refuses here too: a constant has no runtime to trap in. Every refusal is one diagnostic, <code>E0211</code>, naming the callee and the reason:",
    "guide.comptime.body3":
      "The standard library feeds its own tables through <code>comptime</code>: the CRC-32 and CRC-64 lookup tables in <code>std/hash</code> and the character-class range tables behind the regex unit are pure builders folded once at compile time — each digest call or escape read answers from the one static table. When a table is genuinely large, the same budgets raise in the manifest; the cookbook's sine-table recipe walks the whole shape.",

    "guide.slices.title": "Slices",
    "guide.slices.body":
      "A slice is a borrowing view over an <code>Array[T]</code> or <code>Bytes</code> region: <code>xs[start..end]</code> yields a <code>Slice[T]</code> — three scalar words (owner, start, len), no heap object, no reference counting. The view reads and writes live memory, so growth through another alias is visible, and <code>s[i]</code> honors the window — out of range it traps with a located record, never clamps. Safety is a move rule, not a borrow checker: slicing a binding moves it against writes and reassignment — one array yields one root view, every later view is a re-slice of it (<code>s[a..b]</code>) — while the observing reads stay legal (<code>xs.len()</code>, <code>xs[i]</code>, <code>xs.get(i)</code>). A field path roots the view at the owner object instead — <code>img.data[a..b]</code> needs no owning snapshot — and the path freezes while the view lives: rewriting <code>img.data</code> refuses, reads and sibling writes stay legal, and the freeze is scoped, so a loop takes a fresh row view per iteration. Views compare with <code>==</code> / <code>!=</code> — a length gate, then the element walk — and a view never outlives the owner's scope, while a parameter crossing is free: <code>fn sum(v: Slice[i32])</code> borrows without a copy.",

    "guide.errors.title": "Errors are values",
    "guide.errors.body":
      "Absence is <code>Option[T]</code>, failure is <code>Result[T, E]</code>, and <code>?</code> hands the failure straight back to the caller — a <code>Result</code>'s error early-returns (through a <code>From[E] for F</code> impl when the two error types differ), a <code>None</code> operand early-returns <code>None</code> — so the happy path stays flat. A <code>match</code> at the top decides what a failure means — or main itself is a <code>Result</code> main: <code>Ok</code> is the value, <code>Err</code> prints one <code>error: ... at file:line:col</code> line on stderr and fails the run.",
    "guide.errors.body2":
      "Which error type a program carries is a two-tier call, not a ritual. A reusable library's public API answers a nameable, matchable error type — a <code>pub</code> enum or struct the caller matches (<code>fs</code>'s <code>IoError</code>, <code>json</code>'s positioned <code>JErr</code>), one type shared across a package's units where they fit. An application, an example or a script may return <code>Result[T, string]</code>, reuse the library's error type as its own, or mint a small project enum — whatever the program needs, and no per-unit <code>*Err</code> demand anywhere. <code>From</code> bridges are written only where two distinct error types actually meet: the file-reading command below carries <code>fs</code>'s own <code>IoError</code> with no bridge at all — one <code>?</code>, no hand-written error enum — and the JSON example spells the one bridge where the library's <code>JErr</code> meets its <code>string</code> error, then every crossing is a plain <code>?</code>.",
    "guide.errors.body3":
      "The single-arm cases have a flat spelling too: <code>m.get(k).unwrapOr(0)</code>, <code>r.isOk()</code>, <code>o.map(f)</code>, <code>r.andThen(f)</code> — the receiver keeps its value, the payload moves. Nothing is nullable: an optional value is an <code>Option</code>, and forgetting a case does not compile.",
    "guide.errors.body4":
      "Reading input composes the two: <code>std/io</code>'s <code>readLn</code> answers <code>Result[Option[string], IoError]</code> — the outer <code>Result</code> carries failure (a read the host refused), the inner <code>Option</code> carries the clean end. End of input is not an error: it is <code>Ok(None)</code>, sitting beside <code>Ok(Some(\"\"))</code>, the empty line — so “nothing more to read” is a value the loop matches, never an <code>Err</code>. The tools above compose in order: inside a <code>Result</code>-returning function, <code>?</code> peels the <code>Result</code> and the <code>Option</code> underneath travels on as the value; at the top of a loop, <code>match</code> separates the three arms — <code>Ok(Some(line))</code> keeps the line, <code>Ok(None)</code> ends the walk, <code>Err(e)</code> hands the failure on. That three-arm walk is <code>std/io</code>'s own <code>readLines</code>, and the card below runs it:",

    "guide.strings.title": "Strings and printing",
    "guide.strings.body":
      "<code>string</code> is an opaque UTF-8 value: it compares, concatenates and interpolates — <code>\"${n} boxes\"</code> — but indexes by nothing. Character-at-a-time work goes through <code>for c in s</code>, <code>s.chars()</code> or <code>s.charAt(i)</code>, which answers an <code>Option[char]</code> the same way a <code>Map.get</code> does. A char appends to a string directly (<code>s += c</code>) and stringifies as itself (<code>c as string</code>) — the same UTF-8 the interpolation spells. Search lives in <code>std/text</code> and answers to a dot: with <code>import \"std/text\";</code> in scope, <code>s.contains(needle)</code> calls <code>text.contains(s, needle)</code> — a dot-call the receiver's own surface cannot answer resolves over the imported units, whose functions take the receiver as their first parameter — and the qualified spelling stays the disambiguator when two units would both fit. The receiver itself may be another call's result: with <code>std/iter</code> in scope, <code>iter.map(parts, f).sum()</code> resolves <code>.sum</code> onto the mapped array — no temporary named.",
    "guide.strings.body2":
      "Printing goes through <code>Show</code>, the language's one printing contract: <code>println</code> and the other print builtins — and <code>${...}</code> interpolation — render any value carrying <code>Show</code>, through a user <code>impl Show for T</code> when the program writes one, otherwise the compiler-provided default printer (a struct as <code>P { x: 1 }</code>, an enum variant as <code>Fork(a, b)</code>, arrays as <code>[1, 2, 3]</code>). A string printed directly stays raw; nested inside a composite it prints quoted.",
    "guide.strings.body3":
      "A colon after the interpolation's expression starts a format spec: <code>${x:.2}</code> pins a float to two decimals, <code>${code:08}</code> zero-fills to the width, <code>${mask:x}</code> spells hex, <code>${total:,d}</code> groups digits in threes, <code>${255:#x}</code> spells the <code>0x</code> prefix, <code>${t:^8}</code> centers a title — alignment (<code>&lt;</code> <code>&gt;</code> <code>^</code>), an explicit plus, zero fill, grouping, the radix prefix, a literal or dynamic <code>${w}</code> width, <code>.prec</code>, and the radix or exponent letter, read left to right; a misplaced knob or a spec the expression's type cannot take is a compile error, never a runtime surprise. Floats spell their shortest round-trip digits — fixed while the decimal exponent sits in -4..15, scientific <code>d[.ddd]e[-]exp</code> outside it, integral values carrying their <code>.0</code> — and <code>fmt.roundHalfAway</code> answers the decimal reading (<code>2.675</code> rounds to <code>2.68</code> where the template's binary truth is <code>2.67</code>).",

    "guide.bytes.title": "Casts and bytes",
    "guide.bytes.body":
      "<code>as</code> moves between numeric kinds, and the language's byte rules are spelled out: <code>byte</code> arithmetic is masked to the low 8 bits, and a cast says which way its bits move — nothing reinterprets silently. <code>Bytes</code> is the built-in byte string, and <code>for b in bytes</code> walks it byte by byte. Comparison is the operator, not a hand-rolled walk: <code>==</code> on two <code>Bytes</code> gates on length and then compares bytewise — the same structural rule walks two arrays element-wise — and <code>!=</code> is its negation. The orderings are operators too: <code>a < b</code>, <code>a <= b</code>, <code>a > b</code>, <code>a >= b</code> on two <code>Bytes</code> are the builtin lexicographic byte order — the first differing byte decides by its unsigned value, and a prefix tie orders the shorter buffer first.",

    "guide.memory.title": "Memory without a collector",
    "guide.memory.body":
      "Objects are reference-counted and freed the moment their last owner goes away — no tracing, no pauses. <code>Weak[T]</code> observes without keeping alive: when the last strong reference drops, the object dies right there and <code>upgrade()</code> sees <code>None</code>. A finished program owns zero live objects, which every card on this site asserts when it runs.",
    "guide.memory.body2":
      "Access is checked: every index is compared against the length before it touches memory, and a loop the compiler proves in range loses its checks on its own. <code>getUnchecked</code> is the explicit escape hatch, and the bounds example shows both worlds.",

    "guide.io.title": "In and out",
    "guide.io.body":
      "<code>println</code>/<code>print</code> write stdout, <code>eprintln</code> writes stderr, and <code>readLine()</code> reads stdin line by line — the playground's input box and <code>rho run</code>'s piped stdin feed the same calls. A program that reads with no input attached sees end of input.",
    "guide.io.inputs.lead": "The lesson below reads its stdin through three input paths:",
    "guide.io.input.terminal":
      "the lesson's terminal line, where the engine can suspend the run at <code>readLine()</code> — you type, press Enter, the program continues;",
    "guide.io.input.form":
      "the lesson's pre-filled form, where it cannot — the box's bytes feed the run as one chunk, then end of input;",
    "guide.io.input.pipe":
      "<code>rho run</code>'s piped stdin and the playground's input box.",
    "guide.io.note":
      "The lesson asks for your name and waits. Where the engine carries the WebAssembly JSPI pair, the run suspends at <code>readLine()</code> — the card opens a terminal line, your Enter hands the program its next line, and the page never freezes. Where it does not (most engines today), the same lesson runs against a pre-filled form: the box's bytes reach the program as one chunk followed by end of input, exactly what the playground's input box feeds it. The program cannot tell the two input paths apart — the bytes it reads are identical.",

    // The quizzes' copy: one question and its choices per quiz block. The
    // keyed answer never rides these keys — it lives in guide-blocks.ts,
    // graded in the page's engine, absent from the page's HTML.
    "guide.quiz.vars.q": "Which binding can the program assign again later?",
    "guide.quiz.vars.o0": "<code>let count = 3;</code>",
    "guide.quiz.vars.o1": "<code>let mut total = 0;</code>",
    "guide.quiz.vars.o2": "<code>const VERSION: i32 = 3;</code>",
    "guide.quiz.collections.q":
      "What does <code>Map.get</code> answer when the key can be missing?",
    "guide.quiz.collections.o0": "It traps.",
    "guide.quiz.collections.o1": "An <code>Option</code> — <code>Some</code> value or <code>None</code>.",
    "guide.quiz.collections.o2": "The fallback you pass.",
    "guide.quiz.errors.q": "On a <code>Result</code> error, what does <code>?</code> do?",
    "guide.quiz.errors.o0": "Traps the run.",
    "guide.quiz.errors.o1": "Returns the error to the caller at once.",
    "guide.quiz.errors.o2": "Retries the call.",

    "guide.modules.title": "Several files, one program",
    "guide.modules.body":
      "<code>import \"geometry\";</code> pulls in another file; the path resolves relative to the importing file, and the file's stem becomes the module's name. Every imported item is used qualified — <code>geometry.triangle(6, 4)</code>, <code>geometry.Point</code> — and nothing is re-exported: each file imports exactly what it uses. A dot-call the receiver's own surface cannot answer resolves over the imported units too — <code>area.scaled(3)</code> calls <code>geometry.scaled(area, 3)</code> — with the receiver's own methods always winning and the qualified spelling the disambiguator when two units would both fit. Cycles are compile errors naming the chain. Only the root file owns <code>main</code>; a library module without one stays valid. <code>rho run</code> and <code>rho build</code> resolve imports from disk, and the playground edits a program across several tabs.",
    "guide.modules.body2":
      "Std is an ordinary declared dependency: <code>import \"std/json\";</code> resolves into the <code>@play-rho/std</code> package the project's <code>rho.toml</code> declares and npm installs — no host (CLI, language server, vite build, Node import, esbuild build) injects anything, and an undeclared std import is refused with the declaration-and-install fix. The units flatten in at compile time: a program using std still builds to one standard wasm module whose import section names only the WASI calls it needs, and the same bytes run under <code>rho run --wasmtime</code> and a plain <code>wasmtime run</code> — nothing std-specific remains for the engine to provide.",
    "guide.modules.body3":
      "The deliberate exceptions are the units that read the host: <code>std/clock</code> through two externs in the <code>rho_clock</code> namespace, which <code>rho run</code> and the site's run paths provide out of the box (and <code>--extern rho_clock=\u2026</code> replaces); <code>web/canvas</code> through the externs of the <code>rho_canvas</code> namespace, provided out of the box by the same hosts (the deterministic software canvas under <code>rho run</code>, a real OffscreenCanvas surface in a worker; <code>--extern rho_canvas=\u2026</code> replaces); <code>std/securerandom</code> through one <code>rho_securerandom</code> extern, bound by hosts that carry the capability (the browser's crypto.getRandomValues, Node's crypto.randomBytes, <code>--extern rho_securerandom=\u2026</code> elsewhere); and <code>std/env</code> through eight scalar externs in the <code>rho_env</code> namespace — the program's arguments and environment — which every supported host answers out of the box (<code>rho run</code> from its own argv and environment, wasmtime through the WASI data it carries, the page hosts with the playground's own answers; <code>--extern rho_env=\u2026</code> replaces); and <code>std/process</code> through two scalar externs in the <code>rho_process</code> namespace — the cancellation poll and the interrupt registration — while the exit handoff rides the compiler's reserved <code>core/raw</code> intrinsic module (<code>process.exit</code> wraps <code>rawExit</code>, whose import lowers to the same <code>process.procExitHost</code> spelling), so the whole surface every supported host serves the same way (exit ends the process under <code>rho run</code> and wasmtime, throws <code>RhoExit</code> on an embedder or in a browser; the poll reads the host's flag; the registration refuses by name on every host) — a host without a module's externs names the missing import, the same loud refusal every extern gives.",

    "guide.projects.title": "One directory, one project",
    "guide.projects.body":
      "A directory with a <code>rho.toml</code> manifest is a project, and the manifest-aware commands — <code>rho run</code>, <code>rho build</code>, <code>rho check</code>, <code>rho watch</code>, <code>rho doc</code>, <code>rho test</code>, <code>rho package</code> — take the directory in place of the working directory: <code>rho run examples/projects/geometry</code> finds the manifest at or above the named directory and acts on that project, no <code>cd</code> needed. The search walks upward, so any subdirectory of the project works, and a directory with no manifest at or above it is refused, naming the directory and <code>rho init</code>, which scaffolds one. Inside a project <code>rho run</code> builds the entry — <code>src/main.rho</code> by default — and runs the built module, <code>rho build</code> writes it under <code>target/</code> — <code>target/hello/hello.wasm</code> for a project named hello — <code>rho watch</code> recompiles the entry's closure on every save, and <code>rho check</code> type-checks the entry without emitting one.",
    "guide.projects.body2":
      "Named a directory, <code>rho test</code> searches the whole project for <code>*.test.rho</code> files — rooted at the manifest — and compiles them with the project's <code>[build]</code> options and <code>[dependencies]</code> graph, so a test sees what the program sees; a test file named directly stays single-file. <code>rho doc</code> prints the project's public API as markdown, and <code>rho package</code> zips the built module with exactly the sources that produced it — the archive unpacks into a project that runs again (<code>rho run</code>), and the shipped module runs as it stands (<code>rho run hello.wasm</code>). The boundary points both ways: a compiled module named to a source-only command (<code>rho build</code>, <code>rho check</code>, <code>rho doc</code>, <code>rho fmt</code>, <code>rho watch</code>) is refused with the pointed fix — <code>rho run app.wasm</code> — instead of a wall of binary-noise parse errors.",
    "guide.projects.readme":
      "The full project reference — the manifest's tables, the dependency rules — is the CLI's own manual: <code>rho help</code> lists the commands, and <code>rho help build</code>, <code>rho help package</code>, <code>rho help test</code> spell each command's manual — usage, options, examples — on the command line.",

    "guide.testing.title": "Tests",
    "guide.testing.body":
      "A file named <code>*.test.rho</code> is a test program. <code>rho test</code> discovers those files — under the current directory, or across the project a directory argument names, compiled with that project's <code>[build]</code> options and <code>[dependencies]</code> (a test file named directly stays single-file) — compiles and runs each one, and judges it by its run's exit status: 0 passes, anything nonzero fails, and a compile error or a trap is a failed test rather than a crashed runner; <code>rho test</code>'s own exit status is 0 only when every test passed. A test states its expectations in code, as checks — never in comment headers, which stay prose; the optional <code>// title:</code> comment only names the test, in the results and in <code>--filter</code>. When a test fails, the output it printed — its suite's failure report — is shown under the failing line.",
    "guide.testing.body2":
      "For suites that must continue past a failure and report every one, <code>std/test.rho</code> threads a recording <code>Suite</code> through its checks: a check never stops the run, the report names every failure, and <code>main</code> returns <code>s.exitCode()</code> — 0 when every check passed, 1 otherwise — which is the test's verdict.",

    "guide.together.title": "Putting it together",
    "guide.together.body":
      "The capstone reads text, counts words in a <code>Map</code>, and ranks them with traits and tuples — a small but complete program to copy when starting your own. The playground carries every example on this page, plus the input box, formatting, renaming and multi-file projects.",

    // The build-profile system. The table's markup rides
    // the guide fragment (English) and is replaced wholesale for zh through
    // the data-i18n-html hook — one key carries the whole matrix.
    "guide.profiles.title": "Build profiles",
    "guide.profiles.body":
      "A build is more than the source: memory limits, the out-of-memory report, the feature gates. A <code>rho.toml</code> file can name that whole shape once — a <code>[profiles.release]</code> table, spelled with the same keys as <code>[build]</code> — and a command selects it with <code>rho build --profile release</code>. The precedence rules form one chain, each layer overriding the previous: the compiler defaults, then <code>[build]</code>, then the selected profile (only the keys it spells), then the command's flags. Without <code>--profile</code> the <code>[build]</code> section applies as is.",
    "guide.profiles.mode":
      "The host's mode decides debug: <code>rho run</code> and <code>rho test</code> select <code>[profiles.dev]</code> when the manifest defines it, <code>rho build</code> and <code>rho package</code> select <code>[profiles.release]</code> — and every automatic decision logs one line naming its mode, its signal and its profile. A release build with <code>debug</code> (or <code>alloc-log</code>, or <code>coverage</code>) on warns, naming the cost and the fix; <code>RHO_STRICT=1</code> fails the build instead; a dev build with <code>debug = false</code> logs an INFO line; and <code>debug = \"full\"</code> is a debugger's request (the DAP adapter), never a mode's. The build integrations detect the same way — vite keys on <code>NODE_ENV</code>, then <code>config.command</code>; webpack on <code>compiler.options.mode</code>; esbuild and the Node loader on <code>NODE_ENV</code>.",
    "guide.profiles.body2":
      "Not every combination is safe to enable together, and the compatibility matrix rejects the unsafe ones where they can be seen: <code>fixed-memory</code> against an explicit <code>max-pages</code> (in one table, or across <code>[build]</code> and a profile); <code>oom = \"hook\"</code> under <code>--wasmtime</code>, which cannot provide the host hook; and <code>features = []</code> against a program that calls a SIMD builtin — every call site fails with <code>E0300</code>, pointing at the line. Set <code>max-pages</code> deliberately: an unset maximum pins nothing, and a program that allocates in a loop runs until it exhausts wasm32's whole 4 GiB (65,536-page) space. When a capped build does run out, the report names the diagnosis — the refused size, the allocating expression's <code>file:line:col</code> where one exists, and <code>(pages X/Y)</code>, the pages the run reached against the maximum — and a debug build adds the call stack under it.",
    "guide.profiles.body3":
      "The last row is a deployment constraint: a module carrying SIMD instructions does not even load in an engine older than Chrome/Edge 91, Opera 77, Firefox 89, Safari/iOS 16.4, Samsung Internet 16, Node 16.4 or Deno 1.9. In a vite app, @play-rho/vite-plugin reads the project's browserslist (a <code>.browserslistrc</code> file or the package.json field) and maps it onto that gate: a target that can predate wasm SIMD compiles with a features list that omits <code>simd</code>, with an INFO log naming the deciding query — and explicit plugin configuration always wins.",
    "guide.profiles.readme":
      "The full key reference is the CLI's own: <code>rho help build</code> spells every <code>[build]</code> key and the profile rules on the command line.",
    "guide.profiles.matrix":
      [
        "<table>",
        "<thead>",
        "<tr><th>feature</th><th>conflicts with</th><th>rejected</th></tr>",
        "</thead>",
        "<tbody>",
        "<tr><td><code>fixed-memory</code></td><td><code>max-pages</code></td><td>at manifest parse, or profile activation</td></tr>",
        "<tr><td><code>oom = \"hook\"</code></td><td><code>--wasmtime</code></td><td>at run selection</td></tr>",
        "<tr><td><code>features = []</code></td><td>SIMD builtin calls</td><td>at compile — <code>E0300</code> at each call</td></tr>",
        "<tr><td><code>simd</code> (default on)</td><td>engines without wasm SIMD</td><td>by the browser's browserslist (below)</td></tr>",
        "</tbody>",
        "</table>",
      ].join(""),

    // The debugging surface's tiers — the backtraces, the instrumented
    // build, the DAP adapter. The launch shape rides the
    // guide fragment as a static code card (the adapter is a separate
    // process, nothing here runs it in the page).
    "guide.debugging.title": "Debugging",
    "guide.debugging.body":
      "A build with <code>debug = true</code> in the <code>[build]</code> section is the checked build: <code>debug_assert</code> runs, integer overflow traps with the line named, and a trap prints a rho backtrace under its own line — <code>at sum (list.rho:5:5) ← main (list.rho:10:3)</code>, innermost first — from a shadow call stack the frames keep in linear memory, so it reads the same under every engine. Release builds carry none of it and stay byte-identical to the unchecked shape. One check has a release spelling: <code>[build] overflow = \"trap\"</code> keeps the <code>i32</code>/<code>i64</code> <code>+</code>/<code>-</code>/<code>*</code> overflow traps — the same located record — in a build that carries no other instrument (no <code>debug_assert</code>, no shadow stack), for the protocol and money code that wants the trap in production too; the default stays <code>\"wrap\"</code>, the wasm wrapping rule.",
    "guide.debugging.body2":
      "<code>debug = \"full\"</code> is the instrumented build: everything the checked build carries plus the debugger's leg — a <code>rho_debug.step</code> call at every statement boundary, the visible locals spilled to a per-frame shadow block, and a <code>rho_debug</code> section spelling the layout (frames, locals with their slots and types, statement sites with their source spans). <code>rho run</code> executes an instrumented module at full speed — the hook binds as a no-op unless a debugger drives it — and it implies the allocation log; <code>--wasmtime</code> refuses it by name, the hook needs the in-process engine.",
    "guide.debugging.body3":
      "<code>rho-dap</code> (in <code>@play-rho/lsp</code>) is the Debug Adapter Protocol adapter over that surface: breakpoints by source line (verified against the statement sites), step in/over/out, a locals panel reading the spilled slots, evaluate for the frame's visible locals, and the module's stdout streamed as output. A stopped debuggee parks in a worker (<code>Atomics.wait</code>), so the editor stays live while the module freezes. VS Code launches it with the shape below — <code>rho-dap</code> on the PATH or the extension's bundled binary as <code>debugServer</code>.",
    "guide.debugging.traps":
      "A trap stops the call, never the instance: every runtime operation traps <em>before</em> it mutates a memory structure (an allocation's grow, a <code>push</code>'s buffer swap, a map's rehash, a sort's swap), so after any trap the heap — free lists and reference counts — is valid, and the same instance answers further calls correctly. What may be half-changed is your data, so <strong>re-instantiate a stateful kernel after a trap; a stateless one may continue</strong>. The leak is readable: <code>trapState()</code> on the generated module answers the trap's kind and the trapped call's surviving allocations (an upper bound — under the default abort mode, resources held only by locals, like open files, leave with the trapped call; the unwind mode below runs the cleanup), and <code>liveObjects()</code> counts everything that survived. Read the pair right after the trap — the record stays pending across clean calls on the same instance, and only a fresh <code>main</code> run clears it.",
    "guide.debugging.panic":
      "The panic mode is a build choice: <code>[build] panic = \"abort\" | \"unwind\"</code>. Under the default <code>abort</code> a trap stops the call with no cleanup — the leak behavior above. <code>unwind</code> lowers traps and <code>std/process</code> exits to throws that unwind through the WebAssembly exception-handling proposal's landing pads: every <code>defer</code> and every reference-counted drop between the failure and the export boundary runs in reverse order before the host sees the trap or the exit status, so the exit check reads zero live objects after an unwound failure. The mode is opt-in because the pads need the exception-handling tier on every engine the module runs under — the build records the tier in its ABI section, a host probes before instantiate and refuses by name, and the engine floor measurement (not preference) decides the default.",
    "guide.debugging.hook":
      "A program can meet every trap itself: <code>setPanicHook(fn(info: TrapInfo) { ... })</code> records the function the runtime calls after the record is written, before the run ends. The <code>TrapInfo</code> carries the trap's <code>kind</code>, its rendered <code>msg</code>, the entry source path as <code>file</code>, the failing site's byte <code>offset</code>, and — a <code>debug</code> build — the same shadow stack's <code>frames</code>, innermost first. The hook may log, flush buffered output, or end the run with its own code through <code>std/process.exit</code>; a trap inside the hook ends the run at once, so there is exactly one hook call per trap. Re-registering displaces the previous hook, and a program that registers one and ends clean reports no leak — the armed closure is the runtime's own state.",
    "guide.debugging.sourcemaps":
      "Release builds have a second debugging layer: the browser DevTools. <code>rho build --sourcemap</code> (or <code>=embedded</code> for one self-contained file) emits a Source Map in the wasm dialect the browsers read — one map per module, every mapping keyed by the instruction's byte offset in the module — and points the module's <code>sourceMappingURL</code> section at it. DevTools then shows the <code>.rho</code> sources in the Sources panel, a breakpoint set on a source line stops inside the compiled code, and a trap's console stack names <code>src/main.rho:3</code> lines. The map rides a release build independently of <code>debug</code> (code generation is unchanged; a build without the flag is byte-identical), the bundler plugins (<code>rhoPlugin</code>, the esbuild and webpack twins) emit it for every compile, and the generated glue embeds the same offset table so a release build's <code>RhoError</code> carries a translated stack — the playground's release error panel reads the same table and marks the line.",
    "guide.debugging.readme":
      "The playground's own debugger panel (gutter breakpoints over the same protocol) is not built yet; the CLI help (<code>rho help build</code>) spells the <code>debug</code> key's three spellings.",

    // The tooling section's home is the guide
    // (the landing keeps hero, tour, numbers and install). The std link's
    // href is the guide's own docs depth (../../std/), not the landing's.
    "tooling.title": "Tooling built on the same compiler",
    "tooling.lede":
      "Each tool is a small package that calls <code>@play-rho/compiler</code>; none of them re-implements the language.",
    "tooling.cli.title": "Command line",
    "tooling.cli.body":
      "<code>rho build</code>, <code>rho check</code>, <code>rho run</code>, <code>rho watch</code>, <code>rho test</code>, <code>rho fmt</code>, <code>rho doc</code>, <code>rho init</code> and <code>rho package</code> — and every command answers <code>--help</code> (or <code>rho help</code>) with its own manual. Each source command also takes a project directory in place of a file, its manifest found at or above the named directory (see <a href=\"#projects\">Projects</a>, above). <code>rho run</code> also takes a module <code>rho build</code> wrote: <code>rho run app.wasm</code> runs a compiled module as it stands — the playground's Download button hands you the same file — with the same engine and host behavior, no recompile. The formatter never drops a comment: when it cannot place one it leaves the file alone and says so.",
    "tooling.lsp.title": "Language server",
    "tooling.lsp.body":
      "Diagnostics as you type, hover — a std fn's hover carries its unit's doc comment above the signature — go to definition, completion and document symbols: after a dot, completion offers the imported units' functions whose first parameter takes the receiver, the same surface the method-call sugar resolves. It speaks JSON-RPC over stdio and has no runtime dependencies.",
    "tooling.recover.title": "A parser that recovers",
    "tooling.recover.body":
      "One syntax error does not hide the next. The compiler reports everything it can find in a single pass, each error with its line and a caret under the source.",
    "tooling.pg.title": "Playground",
    "tooling.pg.body":
      "Edit, run and share programs in the browser. The highlighting comes from the compiler's own lexer, and a share link carries the whole program in the URL.",
    "tooling.std.title": "The standard library",
    "tooling.std.body":
      "The production units under <code>std/</code> — <code>json</code>, <code>csv</code>, <code>math</code>, <code>sort</code>, <code>text</code> and more — every function tested through the real compiler. A unit joins the module only when a program imports it; the <a href=\"../../std/\">reference page</a> is generated from the sources.",
    "tooling.vscode":
      "A VS Code extension with syntax highlighting and a language-server client lives in the repository.",
  },

  zh: {
    "guide.title": "rho — 语言指南",
    "guide.meta":
      "rho 语言指南：类型、控制流、模式匹配、trait 与泛型、闭包、集合、错误处理与内存模型——每个示例都能在浏览器里运行。",
    "guide.eyebrow": "语言指南",
    "guide.head": "这门语言，<em>每一步都能运行</em>",
    "guide.lede":
      "一个个小节把语言逐层拆开，每张卡片都能当场编译并运行——它们大多是仓库自带的示例文件，其余的也由同一套测试验证。",
    "guide.spec": "阅读完整的语言总览 →",

    "guide.vars.title": "变量与类型",
    "guide.vars.body":
      "<code>let</code> 绑定一个名字就不再变；<code>let mut</code> 才允许赋值，复合赋值也算在内。类型要么写明，要么推断，要么写在集合上：<code>Array[i32]</code>、<code>Map[string, i32]</code>。任何东西都不会自动转换——<code>as</code> 是数值类型之间唯一的转换途径，两个类型对不上就是编译错误，而不是运行时的意外。顶层的 <code>const</code> 给一个编译期值命名：注解是语法的一部分——没有推断——初值必须是标量字面量，任何算出来的都拒绝；每个使用点内联它所指名的字面量，别的文件以限定名就能读到它（<code>lib.SCALE</code>）——常量上的 <code>pub</code> 只是记法，不带任何导出含义。",
    "guide.vars.body2":
      "基本类型有 <code>i32</code>、<code>i64</code>、<code>f32</code>、<code>f64</code>、<code>byte</code>（掩码到 8 位）、<code>bool</code>、<code>char</code>（一个 Unicode 标量值）和 <code>string</code>——<code>unit</code> 与按通道分型的 SIMD 家族补全这张清单。字面量可以带数字分隔符（<code>8_000_000_000</code>），并且会按自身类型做范围检查。",

    "guide.flow.title": "控制流",
    "guide.flow.body":
      "<code>if</code> 是表达式——走哪个分支，整个 <code>if</code> 的值就是哪个分支的值——代码块也是表达式，所以函数最后一个表达式就是返回值。<code>while</code> 循环带 <code>break</code> 和 <code>continue</code>；<code>loop { ... }</code> 是没有条件的循环——只有 <code>break</code>、<code>return</code> 或陷阱能离开它，而没有 <code>break</code> 的循环体会被证明发散：其后的代码不可达，以它结尾的函数无须尾表达式。<code>for x in a..b</code> 走左闭右开区间，<code>a..=b</code> 走闭区间，<code>for</code> 还能走数组、字符串、集合、字节串、Map 的 <code>(键, 值)</code> 对，以及任何实现了迭代器 trait 的值（<code>std/iter</code> 的 <code>Iterator</code>：关联 <code>type Item</code> 加 <code>fn next(mut self) -> Option[Item]</code>）——循环拥有迭代器本身，一次取一个值。",
    "guide.flow.body2":
      "递归很平常；以调用自己结尾的函数会编译成循环——尾递归那个示例求一百万个数的和，栈纹丝不动。",
    "guide.flow.body3":
      "循环能带标签：<code>outer: while ...</code> 给循环命名，<code>break outer;</code> 和 <code>continue outer;</code> 从任意深度都能到达它——标签在包住它的各层循环中必须唯一，也绝不跨进闭包。<code>for i, v in items</code> 把位置和元素一并绑定，计数器是每轮全新的不可变 <code>i32</code>——只走集合：范围的计数器本来就是循环变量。",
    "guide.flow.body4":
      "<code>if let 模式 = 表达式</code> 与 <code>while let 模式 = 表达式</code> 是把双臂 <code>match</code> 平铺开来的写法：模式必须可反驳（不可反驳的会被拒绝，并点名诚实的拼法），绑定只活在产生它的那个分支里，<code>else if let</code> 链条读起来是平的，而 <code>while let</code> 的不匹配就是循环的正常出口——无需 <code>break</code>。",

    "guide.patterns.title": "模式匹配",
    "guide.patterns.body":
      "<code>match</code> 把值一层层拆开：enum 变体、struct 形状、元组位置、范围、字面量、或模式，每个分支还能带 <code>if</code> 守卫。@ 绑定 <code>v @ 子模式</code> 在子模式检查值的同时把整个值绑定下来——<code>Some(v @ 1..=9)</code> 把范围直接装进分支——切片模式 <code>[a, b, ..rest]</code> 匹配数组的前缀并把剩余部分绑成一个视图，长度在运行时检查，对不上就落进下一个分支，绝不会陷入陷阱。匹配是穷尽的——漏掉一种情况就是编译错误——而且每个分支都产出同一类型。绑定从模式里自然流出：struct 模式写明它要的字段，<code>..</code> 收走剩下的。同样的形状也驱动 <code>if let</code> 与 <code>while let</code>——见上方的控制流。",

    "guide.enums.title": "枚举（enum）",
    "guide.enums.body":
      "<code>enum</code> 是变体之和，每个变体可以带零个、一个或多个载荷——<code>enum Shape { Circle(i32), Rect(i32, i32), Empty }</code>。构造子经由 enum 的名字书写（<code>Shape.Circle(2)</code>），enum 可以带类型参数（<code>enum Tree[T]</code>）也可以递归，而 <code>match</code> 必须覆盖每个变体——漏掉一种情况就是编译错误。",
    "guide.enums.body2":
      "语言预定义了两个 enum：<code>Option[T]</code>（<code>Some</code>/<code>None</code>）与 <code>Result[T, E]</code>（<code>Ok</code>/<code>Err</code>）——<code>?</code> 把失败直接交还调用方：在 <code>Result</code> 上错误提前返回（两个错误类型不同时，经作用域里的 <code>From[E] for F</code> impl 转换）；对返回 <code>Option</code> 的函数里的 <code>Option</code> 操作数，同一个运算符按同种搭乘：<code>Some(v)</code> 解包为 <code>v</code>，<code>None</code> 则返回 <code>None</code>。",
    "guide.enums.body3":
      "构造子写裸形式——<code>Some(x)</code>、<code>None</code>、<code>Ok(v)</code>、<code>Err(e)</code>，表达式和 <code>match</code> 分支里都一样。每个构造子按位点期望的类型解析（模式则按被匹配值的类型），所以同样四个拼写无需限定就能构造 <code>Option[i32]</code> 或 <code>Result[string, E]</code>。限定形式 <code>Option.Some(...)</code> 与 <code>Result.Err(...)</code> 保留为回退：调用写出显式类型实参时（<code>Result.Err[string, MyErr](e)</code>）、你声明的名字遮蔽了构造子时，以及构造子本身作为值使用时（<code>xs.map(Result.Ok)</code>——裸名字没有值拼法）。裸形式本可等价替代的限定拼法会得到编译器的风格警告，语言服务器可以一键改写。",

    "guide.traits.title": "结构体、trait 与 dyn",
    "guide.traits.body":
      "<code>struct</code> 是具名字段的乘积，<code>enum</code> 是携带数据的变体之和。字面量可以从基底构建：<code>P { x: 7, ..base }</code> 列出要改的字段，其余字段逐字段从 <code>base</code> 复制——<code>base</code> 只读，绝不被消费。在字面量里，裸标识符字段写成双关：<code>Vec3 { x, y, z }</code> 拼出的正是 <code>field: field</code>，与长写和结构体更新列出的字段自由混用。<code>trait</code> 列出一个类型必须提供的方法，<code>impl</code> 负责提供。只要“任何实现了它的值”都行，参数就写成 <code>dyn Trait</code>，调用经 vtable 派发——trait 的名字本身不能当类型用。",
    "guide.traits.body2":
      "运算符也是 trait：<code>impl Add for Vec2</code> 给你的类型加上 <code>+</code>，<code>impl Eq</code> 给它 <code>==</code>。基本类型保留内建运算符，所以只有你自己的类型可以重载。方法按值接收 <code>self</code>；<code>mut self</code> 标记出可变方法——调用就地借用调用方的对象，其绑定在每次调用之后仍完全可用，而可变调用的接收者必须是一个可变位置：<code>let mut</code> 绑定，或其上的字段链。",
    "guide.traits.body3":
      "经 <code>dyn</code> 派发要多跳一次 vtable，换来的是异构：一个 <code>Array[dyn Area]</code> 装下所有 impl，每个元素把值装箱在 vtable 之后，而穿过箱子的调用抵达的正是箱内值自己的 impl——遍历这个集合的循环无需 <code>match</code>。值在运行时才凑到一起时，就选 <code>dyn</code>；类型的集合固定已知时，带约束的泛型让每次调用都静态派发。",

    "guide.valuestructs.title": "值结构体",
    "guide.valuestructs.body":
      "<code>value struct</code> 是内联存储的结构体——没有堆对象、没有引用计数、泄漏计数器看不见任何东西。一个值每个标量字段占一个 wasm 局部变量，每一次复制——赋值、实参传递、方法接收者——都是那些字段的普通复制，因此改写副本绝不碰原件。字段自身必须非堆——数字、<code>bool</code>、<code>byte</code>、<code>char</code>，或其他值结构体——泛型值结构体在实例化到堆实参时拒绝并点名该字段。",
    "guide.valuestructs.body2":
      "值结构体是函数、方法与闭包的合法返回——多值 wasm ABI 把组按每成员一个摊平的值带出去，零 RC 成本，因此 <code>impl Add for Vec2</code> 打开，<code>a + b</code> 读作数学。内联组仍然去不了的位置都是编译错误，并各自点名变通：闭包捕获、<code>dyn</code> 装箱、集合元素、枚举载荷、<code>weak</code>，以及导出/extern 边界（宿主 ABI 保持其拒绝）。堆结构体可以内联地持有值结构体。",

    "guide.tuples.title": "元组",
    "guide.tuples.body":
      "元组 <code>(T1, T2, ...)</code> 是匿名的定长乘积，至少两个元素：类型在任意类型位置写成 <code>(i32, string)</code>，元素按位置访问（<code>t.0</code>、<code>t.1</code>，连写如 <code>t.1.0</code> 也行），<code>match</code> 用的那些形状同样能拆开它——<code>let (n, label) = point;</code>。元组不可变：新元组整个替换旧元组。底层上元组就是一个匿名 struct——同样的布局、同样的引用计数。",

    "guide.generics.title": "泛型与约束",
    "guide.generics.body":
      "函数和类型都能带类型参数——<code>struct Pair[T]</code>、<code>fn swap[T](pair: Pair[T]) -> Pair[T]</code>——而 <code>T: Shape</code> 这样的约束把契约写在参数上：调用方的类型缺少约束要求的 impl，就编译不过。类型实参从调用实参推断，调用点也可以显式钉住——<code>id[i32](5)</code>、<code>Map.new[K, V]()</code>——这正是零样本构造器（<code>fn newStack[T]() -> Stack[T]</code>）能调用的钥匙。泛型函数只检查一次、按用途分别编译；自递归的泛型函数也能编译，按单态化展开。通过关联类型投影出现的参数也算出现了——<code>data: Array[T.Store]</code> 就点名了 <code>T</code>——而 <code>phantom</code> 参数不出现在任何字段类型里：每次构造都要显式写出它的实参，靠显式列表或类型标注。impl 块还可以给声明里没绑的参数补上约束——<code>impl[T: Dtype] NdArray[T] { ... }</code>——块内的成员只在实例的类型实参满足该约束时才可用；约束永不特化。十个二元运算符 trait 都带有伴随类型 <code>Rhs</code>，即右操作数的类型：impl 在头部的 trait 类型实参里绑定它——<code>impl[T] Mul[f64] for Arr[T]</code>——不写则绑定到 <code>Self</code>；一致性按 trait、类型和绑定共同判定，两个 impl 因此可以共存，而 <code>a * b</code> 按两侧操作数的类型解析——精确的 <code>Rhs</code> 匹配优先于 <code>Self</code> 绑定。",

    "guide.closures.title": "闭包与函数值",
    "guide.closures.body":
      "函数的名字就是值，参数可以写成 <code>(i32, i32) -> i32</code>，而 <code>fn(x: i32) -> i32 { ... }</code> 是闭包表达式——可以传、可以返回、可以存起来。轻量形式 <code>fn(a, b) => a * b</code> 只拼写参数名与函数体，全部类型取自调用点处期望的 fn 类型——fn 类型参数位置上的实参、带注解的 <code>let</code>、返回位置皆可。捕获的 <code>let mut</code> 变成同一个共享堆格子：闭包里写的，外面看得见；外面写的，闭包里也看得见。",

    "guide.collections.title": "集合",
    "guide.collections.body":
      "<code>Array[T]</code>、<code>Map[K, V]</code>、<code>Set[T]</code> 和 <code>Bytes</code> 都是内建类型，与其他值一样按引用计数管理。<code>Map.get</code> 返回 <code>Option</code>，因为键可能不存在——而 <code>m.getOr(k, fallback)</code> 把带回退的读取拼成一次调用；插值 <code>\"${expr}\"</code> 让拼接文本不必借助 builder API。Set 和 Map 基于哈希：迭代顺序未指定，<code>for</code>（与 <code>keys()</code>、<code>values()</code> 一样）走表自己的槽位顺序——对 Set 或 Map 的循环不分配任何东西，而一张在循环运行期间被修改的表（<code>set</code>、新元素的 <code>add</code>、删除现存键）会触发循环的快速失败检查并陷阱（\"map changed during iteration\"），即 Java 的同一条规则。",
    "guide.collections.body2":
      "数组和 Bytes 用下标读写：<code>a[i]</code> 读，<code>a[i] = v</code> 写——与 <code>.get(i) / .set(i, v)</code> 走同一次边界检查，带同一份陷阱记录。Bytes 写入存值的低 8 位，复合写法在字节边缘回绕。无需 <code>mut</code>。",
    "guide.collections.body2b":
      "字节存储支持按字节偏移的带类型读取：<code>Bytes</code>、<code>Array[byte]</code> 和 <code>Slice[byte]</code> 提供 <code>loadI8/loadU8/loadI16/loadU16/loadI32/loadU32/loadI64/loadF32/loadF64</code> 及其 <code>store</code> 孪生，按 wasm 内存的内存法取小端序，每次访问都只 lowered 成一条 wasm 指令，任意字节偏移皆可。整个宽度必须装进字节长度——宽度恰好止于最后一字节则成功，跨越则陷阱，记录写出偏移与长度——每个形式还各有一个 <code>Unchecked</code> 孪生，执行同一条指令而不检查。窄标量数组（<code>Array[i8]</code>、<code>Array[i16]</code>、<code>Array[u16]</code>）保持字宽布局：数值栈把这些 dtype 存成字节，而不是打包数组，也没有任何 8 位浮点标量类型加入语言。",
    "guide.collections.body3":
      "对集合提问，不必把中间数组物化出来：<code>std/iter</code> 的 <code>lazy</code> 在数组上开出视图，<code>.filter</code>、<code>.map</code>（自带类型参数的方法——改变元素类型的那一级也在链上组合）都是包一层，而不是循环，每个终端——<code>.count()</code>、<code>.sum()</code>、<code>.first()</code>、<code>.take(n)</code>、<code>.join(sep)</code>——对整条链只跑一趟融合循环：过滤器丢掉的就丢掉了，绝不把它再建出来。<code>take</code> 限制的是前 n 个幸存者，不是前 n 个槽位；<code>first()</code> 在命中处短路；视图只消费一次——每个问题都自建自己的链。",

    "guide.comptime.title": "编译期求值",
    "guide.comptime.body":
      "顶层的 <code>const</code> 还能命名一次 <code>comptime</code> 调用的结果：<code>const TABLE: Array[i32] = comptime squares(20);</code> 在编译器工作期间运行普通函数 <code>squares</code>，把答案存成模块里的静态数据——每次读这个名字都从这一张表作答，运行时绝不重建，而没有代码提及的常量甚至不会进入模块。被调者是程序自带的普通函数：递归、循环、数组、结构体、元组与 enum 载荷都能求值，<code>std/math</code> 的纯函数也在其中——而且存下的结果与同一个函数在运行时给出的答案逐位相等。",
    "guide.comptime.body2":
      "求值遵守几条朴素的规则。被调者与它到达的一切都留在本次编译自己的源码之内，并保持纯粹：没有 extern（时钟或宿主调用在这里没有源码可运行）、没有 I/O、没有闭包、没有 Map 或 Set、没有 <code>?</code>、没有字符串插值。它的实参属于常量家族——字面量与在它之前声明的常量，以及其上的算术（<code>comptime squares(COUNT * 2)</code>）。两道预算为工作量封顶（<code>[build.comptime]</code> 的 <code>max-steps</code> 与 <code>max-depth</code>），会爆炸的计算会被拒绝并写明如何调大，而不是把构建吊死。运行时会陷阱的任何事——除以零、越界索引——在这里同样拒绝：常量没有可供陷阱的运行时。所有拒绝都是同一个诊断 <code>E0211</code>，点名被调者与原因：",
    "guide.comptime.body3":
      "标准库自己的表也走 <code>comptime</code>：<code>std/hash</code> 的 CRC-32 与 CRC-64 查找表、正则单元背后的字符类区间表，都是在编译期一次性折叠的纯构建器——每次摘要调用或转义读取都从那一张静态表作答。表真的很大时，同一对预算在清单里调大即可；实战菜谱的正弦表配方把整个形状走了一遍。",

    "guide.slices.title": "切片",
    "guide.slices.body":
      "切片是对 <code>Array[T]</code> 或 <code>Bytes</code> 一段区域的借用视图：<code>xs[start..end]</code> 给出一个 <code>Slice[T]</code>——三个标量词（owner、start、len），没有堆对象，没有引用计数。视图读写的是活内存，因此经由另一个别名发生的增长同样可见，<code>s[i]</code> 遵守视图自己的窗口——越界即以一条带位置的记录陷入陷阱，绝不钳制。安全靠的是移动规则，而不是借用检查器：对绑定做切片，会把它的写入与重新赋值一并封住——一个数组只给出一个根视图，之后的每个视图都是它的再切片（<code>s[a..b]</code>）——而观察性的读取依然合法（<code>xs.len()</code>、<code>xs[i]</code>、<code>xs.get(i)</code>）。字段路径则把视图根扎在所有者对象上——<code>img.data[a..b]</code> 无须先取一份快照——视图存活期间该路径被冻结：改写 <code>img.data</code> 会被拒绝，读取与兄弟字段的写入依然合法，而且冻结是有作用域的，循环里每一轮都能取一个全新的行视图。视图能用 <code>==</code> / <code>!=</code> 比较——先过长度门，再逐元素走——而视图绝不活得比所有者的作用域更久，以参数身份跨越是免费的：<code>fn sum(v: Slice[i32])</code> 不复制地借用。",

    "guide.errors.title": "错误也是值",
    "guide.errors.body":
      "缺失用 <code>Option[T]</code> 表达，失败用 <code>Result[T, E]</code> 表达，<code>?</code> 把失败直接交还调用方——<code>Result</code> 的错误提前返回（两个错误类型不同时经 <code>From[E] for F</code> impl 转换），<code>None</code> 操作数提前返回 <code>None</code>——成功路径因此保持平坦。失败意味着什么，由顶层的 <code>match</code> 决定——或者 main 本身就是 <code>Result</code> main：<code>Ok</code> 就是值，<code>Err</code> 向 stderr 打印一行 <code>error: ... at file:line:col</code> 并使运行失败。",
    "guide.errors.body2":
      "程序携带哪个错误类型，是一次两层的选择，不是仪式。可复用库的公开 API 回答一个可命名、可匹配的错误类型——调用方能 match 的 <code>pub</code> enum 或 struct（<code>fs</code> 的 <code>IoError</code>、<code>json</code> 带位置的 <code>JErr</code>），合适时一个包的各个单元共用一个类型。应用、示例或脚本可以返回 <code>Result[T, string]</code>，可以把库的错误类型拿来当自己的用，也可以造一个小的项目 enum——程序需要什么就用什么，任何地方都没有“每个单元必须有一个 <code>*Err</code>”的要求。<code>From</code> 桥只在两种不同错误类型真正相遇的地方写：下面的读文件命令直接携带 <code>fs</code> 自己的 <code>IoError</code>，连桥都不用——一个 <code>?</code>，没有手写的错误 enum——而 JSON 示例拼出 <code>JErr</code> 遇见程序 <code>string</code> 错误的那一座桥，之后的每次跨越都是普通的 <code>?</code>。",
    "guide.errors.body3":
      "单臂的情形也有平铺拼法：<code>m.get(k).unwrapOr(0)</code>、<code>r.isOk()</code>、<code>o.map(f)</code>、<code>r.andThen(f)</code>——接收者保持其值，载荷移动。没有可空这一说：可选的值就是 <code>Option</code>，漏掉一种情况程序就编译不过。",
    "guide.errors.body4":
      "读取输入把两者组合起来：<code>std/io</code> 的 <code>readLn</code> 回答 <code>Result[Option[string], IoError]</code>——外层 <code>Result</code> 承载失败（一次被宿主拒绝的读取），内层 <code>Option</code> 承载干净的结束。输入结束不是错误：它是 <code>Ok(None)</code>，与空行 <code>Ok(Some(\"\"))</code> 并肩而立——所以“没有更多可读”是循环去匹配的一个值，绝不是 <code>Err</code>。上面两件工具按次序组合：在返回 <code>Result</code> 的函数里，<code>?</code> 先剥掉外层 <code>Result</code>，其下的 <code>Option</code> 作为值继续传递；在循环顶部，<code>match</code> 把三个臂分开——<code>Ok(Some(line))</code> 留下这一行，<code>Ok(None)</code> 结束走查，<code>Err(e)</code> 把失败交出去。这条三臂走查正是 <code>std/io</code> 自己的 <code>readLines</code>，下面的卡片把它跑给你看：",

    "guide.strings.title": "字符串与打印",
    "guide.strings.body":
      "<code>string</code> 是不透明的 UTF-8 值：能比较、拼接、插值——<code>\"${n} boxes\"</code>——但不能按下标访问。逐字符的处理走 <code>for c in s</code>、<code>s.chars()</code> 或 <code>s.charAt(i)</code>，后者像 <code>Map.get</code> 一样回答 <code>Option[char]</code>。char 能直接追加到字符串（<code>s += c</code>），也能把自己字符串化（<code>c as string</code>）——与插值拼出的 UTF-8 相同。搜索住在 <code>std/text</code> 里，而且以点号应答：作用域里有 <code>import \"std/text\";</code> 时，<code>s.contains(needle)</code> 调用的是 <code>text.contains(s, needle)</code>——接收者自身表面应答不了的点号调用会跨被导入单元解析，那些函数的首参数接受该接收者——而两个单元都合适时，限定拼法仍是消歧器。接收者本身也可以是另一次调用的结果：作用域里有 <code>std/iter</code> 时，<code>iter.map(parts, f).sum()</code> 把 <code>.sum</code> 解析到映射出的数组上——连临时变量都不必命名。",
    "guide.strings.body2":
      "打印经由 <code>Show</code> 走出——这门语言唯一的打印契约：<code>println</code> 与其他打印内建、以及 <code>${...}</code> 插值，都渲染任何携带 <code>Show</code> 的值——程序写了 <code>impl Show for T</code> 就经用户的 impl 渲染，否则经编译器提供的默认打印机（struct 渲染为 <code>P { x: 1 }</code>，enum 变体渲染为 <code>Fork(a, b)</code>，数组渲染为 <code>[1, 2, 3]</code>）。直接打印的字符串保持原样；嵌在复合值里则带引号打印。",
    "guide.strings.body3":
      "插值中表达式之后的冒号开启一份格式说明：<code>${x:.2}</code> 把浮点数钉在两位小数上，<code>${code:08}</code> 补零到宽度，<code>${mask:x}</code> 拼出十六进制，<code>${total:,d}</code> 把数字三位一组，<code>${255:#x}</code> 拼出 <code>0x</code> 前缀，<code>${t:^8}</code> 把标题居中——对齐（<code>&lt;</code> <code>&gt;</code> <code>^</code>）、显式加号、补零、分组、进制前缀、字面或动态的 <code>${w}</code> 宽度、<code>.prec</code>，以及进制或指数字母，从左到右读；放错位置的旋钮、不适用于表达式类型的说明，都是编译错误——绝不是运行时的意外。浮点拼出其最短可往返数字——十进制指数落在 -4..15 之内用定点，其之外用科学版式 <code>d[.ddd]e[-]exp</code>，整数值带着结尾的 <code>.0</code>——而 <code>fmt.roundHalfAway</code> 回答十进制的读法（<code>2.675</code> 舍到 <code>2.68</code>，模板的二进制真相是 <code>2.67</code>）。",

    "guide.bytes.title": "类型转换与字节",
    "guide.bytes.body":
      "<code>as</code> 在数值类型之间搬运，语言的 byte 规则写得明明白白：<code>byte</code> 运算掩码到低 8 位，每次转换都说明位往哪边移——没有任何静默的重新解释。<code>Bytes</code> 是内建的字节串，<code>for b in bytes</code> 一个字节一个字节地走。比较就是运算符，而不是手写的循环：两个 <code>Bytes</code> 的 <code>==</code> 先过长度门，再逐字节比较——同一结构规则也逐元素走过两个数组——<code>!=</code> 是它的否定。次序也是运算符：两个 <code>Bytes</code> 的 <code>a < b</code>、<code>a <= b</code>、<code>a > b</code>、<code>a >= b</code> 是内建的字典序字节比较——第一个不同的字节按无符号值分出高下，前缀打平时更短的在前。",

    "guide.memory.title": "没有回收器的内存管理",
    "guide.memory.body":
      "对象按引用计数管理，最后一个所有者离开的那一刻立即释放——没有追踪，没有停顿。<code>Weak[T]</code> 能观察而不延长寿命：最后一个强引用消失时，对象就地销毁，<code>upgrade()</code> 看到的便是 <code>None</code>。运行结束的程序不留任何存活对象——本站每张卡片运行时都会验证这一点。",
    "guide.memory.body2":
      "访问是受检查的：每个索引在触碰内存之前都与长度比较，而编译器能证明在范围内的循环会自行去掉这些检查。<code>getUnchecked</code> 是显式的逃生门，边界检查那个示例把两个世界都演了一遍。",

    "guide.io.title": "输入与输出",
    "guide.io.body":
      "<code>println</code>/<code>print</code> 写 stdout，<code>eprintln</code> 写 stderr，<code>readLine()</code> 一行一行地读 stdin——playground 的输入框和 <code>rho run</code> 的管道输入喂给的是同一批调用。没有输入可读的程序，读到的就是输入结束。",
    "guide.io.inputs.lead": "下面的课程经三条输入路径读到它的 stdin：",
    "guide.io.input.terminal":
      "课程的终端行——引擎能在 <code>readLine()</code> 处挂起运行时：你输入、按回车，程序继续；",
    "guide.io.input.form":
      "课程的预填表单——引擎不能时：文本框里的字节作为一整块喂给运行，随后是输入结束；",
    "guide.io.input.pipe": "<code>rho run</code> 的管道输入与 playground 的输入框。",
    "guide.io.note":
      "下面的课程会询问你的名字并等待。引擎带有 WebAssembly JSPI 这对 API 时，运行会在 <code>readLine()</code> 处挂起——卡片打开一个终端行，你按下回车便把下一行交给程序，页面从不会卡住。没有这对 API 时（如今多数引擎如此），同一课程以预填表单运行：文本框里的字节作为一整块、连同其后的输入结束送到程序，与 playground 输入框喂入的方式完全相同。程序分辨不出这两条输入路径——它读到的字节完全相同。",

    // The quizzes' copy, zh mirror of the en keys above (the keyed answer
    // never rides these keys — it lives in guide-blocks.ts).
    "guide.quiz.vars.q": "哪个绑定之后程序还能再赋值？",
    "guide.quiz.vars.o0": "<code>let count = 3;</code>",
    "guide.quiz.vars.o1": "<code>let mut total = 0;</code>",
    "guide.quiz.vars.o2": "<code>const VERSION: i32 = 3;</code>",
    "guide.quiz.collections.q": "当键可能缺失时，<code>Map.get</code> 回答什么？",
    "guide.quiz.collections.o0": "陷入陷阱。",
    "guide.quiz.collections.o1": "一个 <code>Option</code>——<code>Some</code> 值或 <code>None</code>。",
    "guide.quiz.collections.o2": "你传入的回退值。",
    "guide.quiz.errors.q": "在 <code>Result</code> 出错时，<code>?</code> 做什么？",
    "guide.quiz.errors.o0": "让运行陷入陷阱。",
    "guide.quiz.errors.o1": "立刻把错误交还调用方。",
    "guide.quiz.errors.o2": "重试这次调用。",

    "guide.modules.title": "多个文件，一个程序",
    "guide.modules.body":
      "<code>import \"geometry\";</code> 把另一个文件拉进来；路径相对引用它的文件解析，文件名的词干就是模块名。所有导入项都经限定名使用——<code>geometry.triangle(6, 4)</code>、<code>geometry.Point</code>——而且什么都不再导出：每个文件只 import 自己用到的东西。接收者自身表面应答不了的点号调用，同样跨被导入单元解析——<code>area.scaled(3)</code> 调用的是 <code>geometry.scaled(area, 3)</code>——接收者自己的方法永远优先，两个单元都合适时由限定拼法消歧。循环导入是编译错误，并指出整条链。只有根文件拥有 <code>main</code>；没有 main 的库模块依然合法。<code>rho run</code> 和 <code>rho build</code> 从磁盘解析导入，playground 则用多个标签页编辑一个程序。",
    "guide.modules.body2":
      "std 是普通的显式声明依赖：<code>import \"std/json\";</code> 解析到项目 <code>rho.toml</code> 声明、npm 安装的 <code>@play-rho/std</code> 包——没有任何宿主（CLI、语言服务器、vite 构建、Node 导入、esbuild 构建）注入任何东西；未声明的 std 导入会被拒绝，并指出修法：声明依赖并安装。std 单元在编译期摊平进来：用到 std 的程序照样编出单一的标准 wasm 模块，导入段只登记它需要的 WASI 调用，同一份字节在 <code>rho run --wasmtime</code> 与纯 <code>wasmtime run</code> 下原样运行——引擎无需再提供任何 std 专属的东西。",
    "guide.modules.body3":
      "有意的例外是读取宿主的单元：<code>std/clock</code> 经 <code>rho_clock</code> 命名空间里的两个 extern，<code>rho run</code> 与网站的运行路径默认就提供这对函数（<code>--extern rho_clock=…</code> 可将其替换）；<code>web/canvas</code> 经 <code>rho_canvas</code> 命名空间里的一组 extern，同样的宿主默认提供（<code>rho run</code> 下是确定性软件画布，worker 里是真正的 OffscreenCanvas 表面；<code>--extern rho_canvas=…</code> 可将其替换）；<code>std/securerandom</code> 经一个 <code>rho_securerandom</code> extern，由具备该能力的宿主绑定（浏览器的 crypto.getRandomValues、Node 的 crypto.randomBytes，其余用 <code>--extern rho_securerandom=…</code>）；<code>std/env</code> 经 <code>rho_env</code> 命名空间里的八个纯标量 extern——程序参数与环境——每个受支持的宿主都默认应答（<code>rho run</code> 取自身的 argv 与环境，wasmtime 走其 WASI 携带的数据，页面宿主给出游乐场自己的回答；<code>--extern rho_env=…</code> 可将其替换）；<code>std/process</code> 经 <code>rho_process</code> 命名空间里的两个纯标量 extern——取消轮询与中断注册——而退出交接由编译器保留的 <code>core/raw</code> 内在模块承载（<code>process.exit</code> 包装 <code>rawExit</code>，其导入仍落在同一个 <code>process.procExitHost</code> 拼写上），整个表面每个受支持的宿主以同样的方式应答（<code>rho run</code> 与 wasmtime 下 exit 结束进程，嵌入方与浏览器收到抛出的 <code>RhoExit</code>；轮询读取宿主的标志；注册入口如今在每个宿主上都按名拒绝）——没有某个模块的 extern 的宿主会点名缺失的导入，和每个 extern 一样响亮地拒绝。",

    "guide.projects.title": "一个目录，一个项目",
    "guide.projects.body":
      "带 <code>rho.toml</code> 清单的目录就是一个项目，感知清单的命令——<code>rho run</code>、<code>rho build</code>、<code>rho check</code>、<code>rho watch</code>、<code>rho doc</code>、<code>rho test</code>、<code>rho package</code>——都以目录代替工作目录：<code>rho run examples/projects/geometry</code> 在命名目录或其上层找到清单，并对那个项目行事，无需 <code>cd</code>。查找一路向上，所以项目的任意子目录都行；上下都找不到清单的目录会被拒绝，并点名该目录与 <code>rho init</code>——由它搭好脚手架。在项目之内，<code>rho run</code> 编译入口（默认 <code>src/main.rho</code>）并运行编出的模块，<code>rho build</code> 把模块写进 <code>target/</code> 之下——名为 hello 的项目就是 <code>target/hello/hello.wasm</code>——<code>rho watch</code> 在每次保存时重新编译入口的导入闭包，<code>rho check</code> 只对入口做类型检查、不产出模块。",
    "guide.projects.body2":
      "给 <code>rho test</code> 命名一个目录，它就以清单为根搜遍整个项目的 <code>*.test.rho</code> 文件，并用项目的 <code>[build]</code> 选项与 <code>[dependencies]</code> 图编译它们——测试看见的与程序看见的一样；直接点名测试文件仍是单文件命令。<code>rho doc</code> 把项目的公开 API 打印成 markdown，<code>rho package</code> 把编出的模块连同恰好产出它的那些源码打进 zip——压缩包解开就是一个能再运行的项目（<code>rho run</code>），随包的模块也能原样运行（<code>rho run hello.wasm</code>）。边界双向把关：把编译好的模块交给只吃源码的命令（<code>rho build</code>、<code>rho check</code>、<code>rho doc</code>、<code>rho fmt</code>、<code>rho watch</code>）会得到点明修法的拒绝——<code>rho run app.wasm</code>——而不是满屏的二进制噪音解析错误。",
    "guide.projects.readme":
      "完整的项目参考——清单的各张表、依赖规则——是 CLI 自己的手册：<code>rho help</code> 列出全部命令，<code>rho help build</code>、<code>rho help package</code>、<code>rho help test</code> 在命令行上写明每条命令的手册——用法、选项、示例。",

    "guide.testing.title": "测试",
    "guide.testing.body":
      "名为 <code>*.test.rho</code> 的文件是测试程序。<code>rho test</code> 会发现这些文件——当前目录之下，或目录参数点名的整个项目，并用该项目的 <code>[build]</code> 选项与 <code>[dependencies]</code> 编译（直接点名测试文件仍是单文件命令）——逐一编译并运行，以它运行的退出状态作裁决：0 通过，非零即失败，编译错误或陷阱是“测试失败”，而不是测试器崩溃；只有全部通过时 <code>rho test</code> 自己的退出状态才是 0。测试的期望写在代码里，以检查的形式存在——绝不写在注释头里，注释只是注释；可选的 <code>// title:</code> 注释只为测试命名，用在结果行与 <code>--filter</code> 里。测试失败时，它自己打印的输出——套件的失败报告——会显示在失败行之下。",
    "guide.testing.body2":
      "要让测试套件在失败之后继续跑完并报告每一处，<code>std/test.rho</code> 让一个会记录的 <code>Suite</code> 在检查之间传递：单条检查从不停下运行，报告写明每一处失败，<code>main</code> 返回 <code>s.exitCode()</code>——全部通过为 0，否则为 1——这就是测试的裁决。",

    "guide.together.title": "合在一起",
    "guide.together.body":
      "压轴的示例读入文本，用 <code>Map</code> 统计词频，再用 trait 和元组排出名次——程序不大，但五脏俱全，自己动笔时从这里抄起最合适。playground 收录了本页的全部示例，还有输入框、格式化、重命名和多文件项目。",

    // The build-profile system, zh mirror of the en keys
    // above (same key set, same table markup law).
    "guide.profiles.title": "构建配置档",
    "guide.profiles.body":
      "一次构建不只是源代码：内存上限、内存耗尽时的报告方式、特性开关。<code>rho.toml</code> 可以把这一整套形状一次命名——一张 <code>[profiles.release]</code> 表，键与 <code>[build]</code> 完全相同——命令再用 <code>rho build --profile release</code> 选中它。优先级是一条链，每层覆盖前一层：编译器默认值，然后是 <code>[build]</code>，然后是选中的配置档（只有它明确写出的键生效），最后是命令行旗标。不带 <code>--profile</code> 时，<code>[build]</code> 一节原样生效。",
    "guide.profiles.mode":
      "宿主的模式决定 debug：<code>rho run</code> 与 <code>rho test</code> 会在清单定义了 <code>[profiles.dev]</code> 时选中它，<code>rho build</code> 与 <code>rho package</code> 选中 <code>[profiles.release]</code>——每次自动决策都会打印一行日志，写明模式、来源信号与所用配置档。release 构建带着 <code>debug</code>（或 <code>alloc-log</code>、<code>coverage</code>）打开会发出警告，点名代价与修法；<code>RHO_STRICT=1</code> 则直接判失败；dev 构建带 <code>debug = false</code> 会打一条 INFO；<code>debug = \"full\"</code> 是调试器（DAP 适配器）的请求，从来不是模式的。各构建集成以同样的方式检测——vite 先看 <code>NODE_ENV</code>，再看 <code>config.command</code>；webpack 看 <code>compiler.options.mode</code>；esbuild 与 Node 加载器看 <code>NODE_ENV</code>。",
    "guide.profiles.body2":
      "并非所有特性组合都能安全地一起打开，兼容性矩阵会在能被看见的地方拒绝不安全的组合：<code>fixed-memory</code> 对上显式的 <code>max-pages</code>（同一张表内，或横跨 <code>[build]</code> 与某个配置档）；<code>oom = \"hook\"</code> 对上无法提供宿主钩子的 <code>--wasmtime</code>；以及 <code>features = []</code> 对上调用了 SIMD 内建的程序——每个调用点都以 <code>E0300</code> 指行报错。",
    "guide.profiles.body3":
      "最后一行是部署上的硬性约束：携带 SIMD 指令的模块在 Chrome/Edge 91、Opera 77、Firefox 89、Safari/iOS 16.4、Samsung Internet 16、Node 16.4 或 Deno 1.9 之前的引擎里根本无法加载。在 vite 应用里，@play-rho/vite-plugin 会读取项目的 browserslist（<code>.browserslistrc</code> 文件或 package.json 字段）并把它映射到这道开关上：可能早于 wasm SIMD 的目标会以省略 <code>simd</code> 的特性列表编译，并有 INFO 日志点名起决定作用的那条查询——而显式的插件配置永远优先。",
    "guide.profiles.readme":
      "完整的键参考是 CLI 自己的：<code>rho help build</code> 在命令行上写明每个 <code>[build]</code> 键与配置档规则。",
    "guide.profiles.matrix":
      [
        "<table>",
        "<thead>",
        "<tr><th>特性</th><th>冲突项</th><th>拒绝位置</th></tr>",
        "</thead>",
        "<tbody>",
        "<tr><td><code>fixed-memory</code></td><td><code>max-pages</code></td><td>清单解析时，或配置档激活时</td></tr>",
        "<tr><td><code>oom = \"hook\"</code></td><td><code>--wasmtime</code></td><td>运行方式选择时</td></tr>",
        "<tr><td><code>features = []</code></td><td>SIMD 内建调用</td><td>编译时——每个调用点一个 <code>E0300</code></td></tr>",
        "<tr><td><code>simd</code>（默认开）</td><td>不支持 wasm SIMD 的引擎</td><td>由浏览器的 browserslist 决定（见下）</td></tr>",
        "</tbody>",
        "</table>",
      ].join(""),

    // The debugging surface, zh mirror of the en keys above
    // (same key set; the launch shape rides the guide fragment).
    "guide.debugging.title": "调试",
    "guide.debugging.body":
      "<code>[build]</code> 节里 <code>debug = true</code> 的构建是检查构建：<code>debug_assert</code> 会运行，整数溢出以点名行号陷阱，陷阱在其所在行之下打印 rho 回溯——<code>at sum (list.rho:5:5) ← main (list.rho:10:3)</code>，最内层在前——它来自帧保存在线性内存里的影子调用栈，所以在任何引擎下读起来都一样。release 构建一概不带，并与未检查形态保持字节一致。其中一项检查有 release 形态：<code>[build] overflow = \"trap\"</code> 把 <code>i32</code>/<code>i64</code> 的 <code>+</code>/<code>-</code>/<code>*</code> 溢出陷阱——同一条带位置的记录——带进一个不带其他检查工具的构建（没有 <code>debug_assert</code>，没有影子调用栈），为想要在生产中也陷阱的协议与金额代码而设；默认仍是 <code>\"wrap\"</code>，即 wasm 的回绕规则。",
    "guide.debugging.body2":
      "<code>debug = \"full\"</code> 是插桩构建：检查构建的一切，再加调试器这条腿——每个语句边界一次 <code>rho_debug.step</code> 调用，可见局部溢写进每帧的影子块，以及一份拼明布局的 <code>rho_debug</code> 节（帧、局部及其槽位与类型、语句站点及其源码跨度）。<code>rho run</code> 全速执行插桩模块——没有调试器驱动时钩子绑定为无操作——它还隐含分配日志；<code>--wasmtime</code> 按名拒绝它，钩子需要进程内引擎。",
    "guide.debugging.body3":
      "<code>rho-dap</code>（在 <code>@play-rho/lsp</code> 里）是这套面之上的 Debug Adapter Protocol 适配器：按源码行的断点（对语句站点验证）、步进 in/over/out、读取溢写槽的局部面板、对帧内可见局部的 evaluate，以及模块 stdout 的输出流。停住的被调试程序停在 worker 里（<code>Atomics.wait</code>），模块冻结时编辑器照常活动。VS Code 用下面的形状启动它——PATH 上的 <code>rho-dap</code> 或扩展自带的二进制作 <code>debugServer</code>。",
    "guide.debugging.traps":
      "陷阱停掉的是调用，而不是实例：每个运行时操作都在<em>改动</em>内存结构<em>之前</em>陷阱（分配的增长、<code>push</code> 的换缓冲、映射的 rehash、排序的交换），所以任何陷阱之后堆——空闲链表与引用计数——仍然有效，同一实例继续应答后续调用且结果正确。可能改一半的是你的数据，所以<strong>陷阱之后重新实例化有状态的内核；无状态的可以继续</strong>。泄漏可读：生成模块上的 <code>trapState()</code> 应答陷阱的种类与被陷阱调用存活下来的分配数（一个上界——默认的 abort 模式下，只被局部持有的资源，如打开的文件，随被陷阱的调用一起留下；下面的 unwind 模式运行清理），<code>liveObjects()</code> 则数出所有存活的。读完陷阱后立即读取这一对——同一实例上的干净调用不清记录，只有重新运行 <code>main</code> 才会清掉。",
    "guide.debugging.panic":
      "恐慌模式是一个构建选项：<code>[build] panic = \"abort\" | \"unwind\"</code>。默认的 <code>abort</code> 下，陷阱不带任何清理地停掉调用——即上面的泄漏行为。<code>unwind</code> 把陷阱与 <code>std/process</code> 的退出改写成沿 WebAssembly 异常处理提案的着陆垫展开的 throw：失败点到导出边界之间的每个 <code>defer</code> 与每个引用计数回收都按逆序运行，然后宿主才看到陷阱或退出码，所以展开过的失败之后退出检查读到零个存活对象。这个模式是显式选择，因为着陆垫要求模块运行的每个引擎都带异常处理层——构建把该层记进自己的 ABI 节，宿主在实例化前探测并按名拒绝；默认值由引擎下限的测量（而非偏好）决定。",
    "guide.debugging.sourcemaps":
      "release 构建还有第二层调试面：浏览器的 DevTools。<code>rho build --sourcemap</code>（或 <code>=embedded</code> 写成单个自包含文件）会产出一副浏览器认得的 wasm 方言 Source Map——每个模块一张映射，每条映射以指令在模块中的字节偏移为键——并把模块的 <code>sourceMappingURL</code> 节指向它。于是 DevTools 的 Sources 面板能看到 <code>.rho</code> 源码，在源码行上设断点会停在编译后的代码里，陷阱的控制台栈会标出 <code>src/main.rho:3</code> 这样的行。这张图独立于 <code>debug</code>（代码生成不变；不带该旗标的构建字节完全一致），三个打包器插件（<code>rhoPlugin</code> 与 esbuild、webpack 双子）为每次编译都会产出它，生成的 glue 也内嵌同一张偏移表，让 release 构建的 <code>RhoError</code> 带着翻译过的栈——playground 的 release 错误面板读同一张表并标出所在行。",
    "guide.debugging.readme":
      "playground 自己的调试面板（同一协议上的装订线断点）尚未实现；CLI 帮助（<code>rho help build</code>)写明 <code>debug</code> 键的三种写法。",
    "guide.debugging.hook":
      "程序可以亲自接住每一次陷阱：<code>setPanicHook(fn(info: TrapInfo) { ... })</code> 登记一个函数，运行时在写入记录之后、运行结束之前调用它。<code>TrapInfo</code> 携带陷阱的 <code>kind</code>、渲染好的 <code>msg</code>、入口源码路径 <code>file</code>、出错站点的字节 <code>offset</code>，以及——<code>debug</code> 构建——同一影子调用栈的 <code>frames</code>，最内层在前。钩子可以记日志、冲刷缓冲输出，也可以经 <code>std/process.exit</code> 用自己的码结束运行；钩子内部的陷阱会立刻结束运行，所以每次陷阱恰好调用一次钩子。再次登记会顶替上一个钩子；登记后干净结束的程序不报泄漏——被武装的闭包是运行时自己的状态。",

    // The tooling section's home is the guide
    // (the landing keeps hero, tour, numbers and install). The std link's
    // href is the guide's own docs depth (../../std/), not the landing's.
    "tooling.title": "建立在同一个编译器上的工具",
    "tooling.lede": "每个工具都是一个小包，直接调用 <code>@play-rho/compiler</code>；没有哪一个重新实现这门语言。",
    "tooling.cli.title": "命令行",
    "tooling.cli.body":
      "<code>rho build</code>、<code>rho check</code>、<code>rho run</code>、<code>rho watch</code>、<code>rho test</code>、<code>rho fmt</code>、<code>rho doc</code>、<code>rho init</code> 与 <code>rho package</code>——每条命令都会应答 <code>--help</code>（或 <code>rho help</code>），给出自己的手册。每条源码命令也接受项目目录顶替文件，清单在命名目录或其上层找到（见上方的<a href=\"#projects\">一个目录，一个项目</a>）。<code>rho run</code> 也接受 <code>rho build</code> 写出的模块：<code>rho run app.wasm</code> 把编译好的模块原样运行——playground 的 Download 按钮给你的就是同一个文件——同一个引擎、同一套宿主行为，无需重新编译。格式化器绝不丢弃注释：放不下某条注释时，它让文件保持原样，并如实说明。",
    "tooling.lsp.title": "语言服务器",
    "tooling.lsp.body": "输入时即时诊断、悬停提示——std 函数的悬停把所属单元的文档注释放在签名之上——跳转定义、补全和文档符号：点号之后的补全会列出首参数接受该接收者的被导入单元函数，与方法调用糖解析的是同一批表面。它经 stdio 走 JSON-RPC，没有任何运行时依赖。",
    "tooling.recover.title": "能从错误中恢复的解析器",
    "tooling.recover.body": "一个语法错误不会掩盖下一个。编译器在一趟里报告它能找到的所有问题，每个错误都带着行号和源码下方的插入符。",
    "tooling.pg.title": "Playground",
    "tooling.pg.body":
      "在浏览器里编辑、运行并分享程序。高亮来自编译器自己的词法分析器，分享链接把整个程序装进 URL。",
    "tooling.std.title": "标准库",
    "tooling.std.body":
      "<code>std/</code> 之下的生产级单元——<code>json</code>、<code>csv</code>、<code>math</code>、<code>sort</code>、<code>text</code> 等等——每个函数都经真实编译器测试。单元只有在被 import 时才会进入模块；<a href=\"../../std/\">参考页</a>直接由源码生成。",
    "tooling.vscode": "仓库里还有一个带语法高亮与语言服务器客户端的 VS Code 扩展。",
  },
};
