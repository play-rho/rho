# Diagnostics

<!-- Generated pins: tools/errors-page.test.mjs re-renders docs/errors.md
     from the same registry, and the compiler's census
     (packages/compiler/test/diagnostics-codes.test.ts) holds this section's
     codes to exactly the allocated set. -->

Every diagnostic carries a stable code, a source span, a severity (`error`,
`warning` or `hint`) and a plain-English message. Codes are grouped by phase into blocks, and
inside a block each family of errors holds exactly one code — the compiler's own
table (`@play-rho/compiler/diagnostics`) is the single source of truth for the set,
and a census test fails the build the moment the compiled diagnostic surface, this
table and the two spec pages disagree.

The table is the code registry: each row carries the code, a stable short name
(kebab-case), the phase, the family, a summary of what the family covers, the rule
behind the code (its cause), the repair (its fix), a representative message, and a
minimal reproducer — a rho snippet the census compiles and holds to raising exactly
its code. The generated errors page (`docs/errors.md`, rendered from the registry
by `tools/gen-errors-page.mjs`) carries one anchor per code with the same text and
the reproducer's compiled output; the census fails the build when the page drifts
from the registry. Every code is reachable from every surface: `rho --explain E0208`
prints the row in the terminal, `rho check` names the page's anchor under each code
it reports (`docs/errors.md#E0208`), and the language server attaches the same
anchor to every published diagnostic as the code's "more information" link.

The allocation policy:

- Codes are grouped by phase into blocks: `E0001`–`E0011` lexing, `E0100` parsing,
  `E02xx` type checking and the project driver, `E03xx` the module boundary (ABI)
  and capabilities (the export/extern boundary's contract with the host, then the
  capability gates — a use under a build without the capability; E0318–E0323 the
  gates today), `E04xx` the post-check lowering refusals (a program the checker
  admits whose lowered shape the substrate refuses under a named resource limit —
  E0400 the function frame budget today), `E90xx` emission (internal), `W00xx`
  checker warnings and style lints. The 0.1.0 numbering is the release's own
  allocation, arranged once in this clean phase order before anything published
  depended on it; the never-reused, never-skipped law stands from the release
  forward.
- Inside a block each family holds one code, allocated contiguously: the next new
  family takes the next unallocated number in its block, and numbers are never
  reused or skipped, so a block stays gap-free. Within a block the families sit
  in contiguous ranges that follow the compile pipeline — the project driver's
  families first (resolution answers before bodies check), then the checker's —
  and within a range they keep first-declaration order; a new family appends at
  the block's tail. The checker block is fully allocated through `E0238`.
  `E0200`–`E0206` the project driver's families: the import naming law,
  unresolved and ambiguous imports (the candidate law's two refusals), E0203 the
  import file spellings family (the `.rho` extension refused in an import — an
  import names a module, never a file), E0204 the binary dependency link family
  (a link through a binary dependency that cannot answer it — its bytes carry no
  readable `rho_abi` section or no link record, or a call under an instantiation
  its `[lib.instantiate]` list does not ship), and E0205 the import visibility
  law family (a cross-module use of a non-`pub` declaration — any qualified head
  an import map resolves reaching a declaration the declaring module does not
  mark `pub`), and E0206 the ambiguous imported trait family (a bare imported
  trait name two or more imported modules each declare — the driver refuses the
  ambiguity, naming every owning module and the qualified spelling that picks
  one). `E0207`–`E0214` the checker's modules & paths, the fallback voice
  and the constants families: E0209 the float literal fit family (a literal
  whose digits round to infinity, or a non-zero literal whose digits round to
  zero, at its width's precision — the refusal names the nearest representable
  neighbors), E0210 the top-level-constant family, E0211 the build-time constant
  override family (a `--set`/`[build.define]` value that does not fit the
  constant's declared type), E0212 the comptime evaluation law (a
  `const NAME: T = comptime f(args);` evaluation the compile-time law refuses —
  a prefix that wraps anything but one call, an argument that is not a
  compile-time value, a callee whose source this compile does not hold, a
  construct the evaluator does not carry, an impure builtin, a budget
  exceeded, or a trap the compile-time world has no runtime for), E0213 the
  const-generic-argument family (a `const` parameter or argument breaking the
  const-generic law: a const parameter over a non-scalar type, a non-constant
  in a const-argument slot, a constant of the wrong family or out of the
  declared width, a constant division by zero), E0214 the layout constants'
  shape family (a sizeOf, alignOf or offsetOf call whose shape the compile-time
  question cannot take — a type argument that is not a type name, an arity off
  the law, or an offsetOf whose field name is not a string literal).
  `E0215`–`E0216` the statement families (deferred init, match & patterns).
  `E0217`–`E0218` the mutability laws: E0217 the one-mutability-law family
  (writes through a binding: `mut self`, the builtin mutators, index writes),
  E0218 the unboxed twin write law family (a field or place write through a
  local whose value is the boxed twin an unboxed-element array handed out — the
  `for` loop's element bind and a mut-method call's receiver write through the
  same twin — so the mutation lands in the copy alone and the element never
  sees it; the round-trip place `a[i].f = v` and the explicit `.clone()` copy
  stay legal). `E0219`–`E0224` collections & value placement: E0219 the Map/Set
  key-type law family (a key the synthesized hash walk cannot prove
  deterministic), E0223 the inline-enum placements family (the carriers that
  would box an enum on the inline layout), E0224 the type-less collection
  family (a collection built where nothing names its element type — nothing
  defaults silently to i32). `E0225`–`E0230` calls, inference & generics:
  E0227 the explicit-type-arguments family, E0228 the generic-declaration
  family (duplicate or shadowing type parameters, a trait impl method's own
  type parameters, runaway instantiation), E0229 the closure-inference family
  (the light `=>` closure's honest wall). `E0231`–`E0236` traits & impls:
  E0235 the associated-member binding law (an impl of a trait that declares
  associated members binds each exactly once, with the member the trait
  declares — the projection `T.Item` and the array length `[f32; T.CAP]` read
  the binding the impl makes), E0236 the impl-ownership and extension-method
  families (an inherent impl outside the type's own module, a trait impl in a
  third module, an ext header that fixes a type parameter, an ext method
  shadowing the type's own). The checker block's tail: E0237 the impl block
  bounds (the bounded impl's candidate gate — the refusal names the missing
  bound and the block), E0238 the index overload surface (the further
  `get`/`set` overloads an `impl Index` declares beside the trait's required
  pair, resolved by the ordinary overload rules, and the one refusal that holds
  for every index form — no overload's answer is a `Result` or an `Option`, the
  impl refused naming the trait, the overload and the trap law). The E03 block
  carries the module boundary surface, checked during checking:
  `E0300`–`E0317` the export/extern boundary
  surface: E0302 the `#[export]` attribute's placement family (a non-pub item,
  an item kind with no export slot, a generic type, an illegal JS-facing
  rename), E0303 the export-names family (two exports resolving to one
  JavaScript name), E0304 the export closure's privacy family (a type an
  export reaches that is not `pub`), E0305 the export closure's boundary
  family (a reached type carrying a member that cannot cross the host
  boundary, the path named), E0306 the `[lib.instantiate]` instantiation list
  family (a key that is not an instantiation spelling of the package — not
  `item[T]`, naming no generic function, the wrong arity, or an unresolvable
  type argument), E0307 the link door boundary family (an instantiation whose
  signature leaves the flat boundary set the two modules' shared-heap call
  hands over raw), E0308 the real-time allocation law family (a `#[real_time]`
  function whose body — or something its call graph reaches — allocates or
  grows: the refusal sits at the first allocating call and names the callee),
  E0309–E0311 the throws extern's Result wrap family (a `throws`-marked extern
  group — `extern "ns" throws fn …;`, the boundary catch law whose declared
  return wraps into `Result[T, JsError]` — whose declared return is already a
  `Result`: the mark wraps it itself, a double wrap refuses), the throws
  extern's optional-dispatch family (an extern marked both `optional` and
  `throws` — the optional dispatch runs inside the module through the
  `rho_optional` table, where no JavaScript boundary exists to catch a host
  exception at), and the throws extern's unit-return family (a unit-returning
  `throws` extern — the wrap's Ok arm has no boundary spelling on the
  section's edge alphabet), E0312 the fn-value boundary family (an `fn` value
  at an export's parameter or result — the closures-out door serves the extern
  side only), E0313 the fn invoke set family (a callback's signature member
  outside the invoke set, or a packed signature past the invoke area's 512
  bytes), E0314 the worker export's module family (a `#[export(worker)]`
  export beside a required extern — a worker instance binds no host function,
  and a JS function cannot cross postMessage), E0315 the extern class member
  law (one host door per declared shape: the accessor pair, the
  receiver-first method, the name-arity law), E0316 the async marks' laws
  family (an `await` outside an `async fn` or outside a statement's own
  shape, an await operand that cannot prove single delivery, an `async fn`
  that is generic, exported, `main` or value-struct-returning, an `async`
  extern paired with `optional` or `throws` or returning unit, an `async`
  method, a `defer` inside an `async fn`), E0317 the trap entry's surface (the
  library trap kinds' closed set and the entry's one spelling — `std/trap`'s
  `raise` the sanctioned spelling — taken as a first-class fn value: a
  dispatch carries no call site, and the call site is the record's site
  word). The boundary block's capability gates run through
  `E0323` (E0318 the build feature gates family (a use of a capability the
  build's feature list does not provide), E0319 the panic hook's registration family (a
  `setPanicHook` registration in a compile that carries no `core/raw`
  intrinsic module — the bare single-file path, whose module set has no
  composite and therefore no fire path for the trap body to dispatch), E0320 the host
  surface's wasi-tier gate (the manifest's `[host] wasi` key names the WASI
  preview1 tiers the build's host offers, and every need whose tier the
  setting withholds — a `print` under `none`, an fs-tier extern declaration
  under `streams`, a status-returning `main`'s `proc_exit` wrapper under
  `none` — refuses at its site, naming the setting), E0321 the target-arm
  coverage family (a name whose every declaration is target-selected keeps no
  arm under this build's target and no unconditional fallback — the build
  refuses by name), E0322 the handle capability family (a use breaking the opaque handle's
  capability law — no clone, no export-side mark, a host-object namespace
  of the host's own), E0323 the shared region's build
  contract family (a build that spells the manifest's
  `shared-region-bytes` without the threads tier — the loader passes the
  key through on purpose, a profile may layer the feature in, so the check
  stage judges the pairing)), and the
  next family takes the next number after its block's highest allocated one
  (the designed-not-shipped sections reserve their refusal codes in their own
  text — design text, not allocations). The post-check lowering block holds
  `E0400` (the function frame budget — the lowering refuses a function whose
  own spelling demands more than the substrate's 45000 declared wasm locals
  per frame, the ceiling the engines' 50000-local function limit bounds with
  the later passes' bounded additions reserving the gap; a fixed array's
  elements ride the frame one wasm local per element per copy, so bulk data
  belongs on the heap — `Array.new` or `Bytes` — or the function splits;
  the checker's per-array width law, E0220's at-most-8192-laid-out-elements
  refusal, names the single-huge-array face first), and the next post-check
  family takes the block's next number.
- Rule for extension: a new rule takes a new family code (the next free number of
  its phase's block); a code is never reused; a message joins an existing code
  only when the fix is identical; and the registry entry lands in the commit
  that adds the raise site — the census fails the build on a raise site without
  a row, on a row missing any field, and on a reproducer that no longer raises
  its code.
- `E0208` is the checker's fallback voice: the general type/binding errors, and
  anything a raise site does not place in a family. Every other checker family owns
  its code outright, and every raise site carries exactly one family code (or the
  fallback).
- `E0008` is phase-wide, not a family: it is the truncation note any phase appends
  when it stops reporting. `W0001` is the warnings' fallback voice and `W0002` names
  the naming-style lint, and a message is pinned by at least one test. Lints keep
  landing in `W00xx` under the same
  rules — the next lint family takes the next free warning number. `rho lint`
  runs the `W00xx` set as a first-class command — `rho lint [paths] [--fix]
  [--list]`, the findings rendered for a person or, under `--format
  sarif|json`, as the machine documents (SARIF 2.1.0 whose rules are this
  registry's rows imported, or rho's own findings shape) — applying every
  mechanical fix in place under the formatter's never-lose-a-comment law.
  One rule table backs both ends: `packages/compiler/src/lint-rules.ts`
  (exported as `@play-rho/compiler/lint-rules`) holds every lint's whole
  DECLARED DISPOSITION — the code, the stable name, the voice that computes
  the diagnostic, the severity, whether `rho lint` gates on it, whether a
  source site may acknowledge it, and the safe quick fixes with the surface
  each applies on — and the lint pass, the CLI command and the language
  server all derive from that one row. No surface keeps an ad-hoc list that
  overrides a severity, re-gates a hint, or offers a fix the row does not
  declare.

  The disposition law:
  - The severity is the registry's vocabulary (`error`, `warning`, `hint`)
    on every surface: the CLI prints and counts the finding at it, and the
    language server publishes the matching LSP severity (error, warning,
    hint). A hint row never gates — `rho lint` exits 0 while only hints
    stand — and a language-server-voice row never gates, because the lint
    command never computes it. Today exactly one rule declares the hint:
    W0012, pure style advice, where needing a suppression to keep a
    deliberate manual loop would be the wrong shape.
  - No rule may be acknowledged at a source site, and no user-authored
    suppression file, baseline or inline ignore directive exists — for any
    rule, in any spelling. A finding is fixed in the source or the lint
    must not raise it; a hint needs no suppression to keep the exit at 0.
    A general acknowledgement policy (identical mechanics for every rule
    that declares it, a required non-empty reason, one line, one rule, one
    file) would have to exist before any rule declares it acknowledgable,
    and none does.
  - "Worth suggesting" and "safe to rewrite" are separate declarations.
    Every fix names its surface: `carried` — the compiler attaches the
    edits, `rho lint --fix` applies them in place (recompiling and
    reverting on any refusal), and the editor offers the same edits as a
    code action; or `lsp` — an editor-only quick fix the lint command never
    applies. Every fix names its proof: `shape` (the diagnostic's own span
    proves the edit) or `range-loop` (W0012's conversion, offered only
    under the stricter proof: the checker resolves a built-in indexable
    sequence, so `.len()` and the index read are compiler operations rather
    than a user-defined `len` or `Index`; the body carries no call,
    closure, deferred statement, index write or other alias escape that
    could change the length; the counter is not written elsewhere,
    rebound, captured or read after the loop; no `continue` targets the
    loop; and no comment sits in a rewritten region). The proof is the same
    predicate that makes the finding a finding — where it fails, the
    conversion is offered nowhere. The editor re-derives the proof over the
    current buffer at action time, and the conversion's acceptance is a
    differential one: the rewritten program recompiles and runs to the same
    value with its comments intact.
  - Parity tests hold every row's declared CLI severity, LSP severity, fix
    surface and acknowledgement to the real fixtures, so the table, the
    compiler, the command and the editor cannot disagree in any direction.

| code | phase | family | covers |
|---|---|---|---|
| `E0001` | lexer | comment scanning | unterminated block comment |
| `E0002` | lexer | radix literals | malformed hex/binary literal: missing digits or an invalid digit run |
| `E0003` | lexer | float literals | an exponent with no digits |
| `E0004` | lexer | literal suffixes | unknown numeric literal suffix |
| `E0005` | lexer | string escapes | malformed escape sequence in a string literal |
| `E0006` | lexer | string literals | unterminated string literal |
| `E0007` | lexer | character literals | bad escape, empty, multi-character or unterminated char literal |
| `E0008` | all phases | report limit | truncation note appended when a phase stops reporting (see below) |
| `E0009` | lexer | unknown characters | a character that starts no token |
| `E0010` | lexer | path separators | a double-colon path separator spelled in source — `.` is the one separator, and the pointed error names the dot fix |
| `E0011` | lexer | raw string layout | the `"""…"""` literal's line-shape laws: a content line less indented than the closing delimiter, a blank line's whitespace fitting neither inside nor around it, a non-blank opening line, or the closing `"""` not on its own line |
| `E0100` | parser | syntax | every syntax error — `expected X, found Y`, misplaced tokens, nesting overflow |
| `E0207` | type checker | modules & paths | checker-level module rules: unsupported imports, malformed `A.B.C` paths |
| `E0200` | project driver | import paths & module names | empty, absolute, a stem that is no usable identifier, reserved or duplicate module names, imports in non-root files, a `main` in an imported file |
| `E0201` | project driver | unresolved imports | an import cannot be resolved to a file: the candidate law answered nothing |
| `E0202` | project driver | ambiguous imports | an import resolves to more than one candidate file (several locations or spellings answered) |
| `E0203` | project driver | import file spellings | an import path spelled with the `.rho` extension — an import names a module, never a file, so the file spelling is refused outright (nothing is published, so there is no compatibility window); the fix names the module spelling |
| `E0208` | type checker | types & bindings (fallback) | general type errors: mismatches, undefined names, casts, operators, comparisons, assignments, returns, loop labels, literal ranges, duplicate definitions — and the fallback for anything unmatched |
| `E0209` | type checker | float literal fit | a float literal whose digits round (IEEE round-to-nearest, ties to even) to infinity, or a non-zero literal whose digits round to zero, at the precision its type names — `1e999` is past f64's largest finite value, `1e-400` below its smallest non-zero magnitude, and the same law holds at `f32` for a literal that fits f64 but not f32; the refusal names the two nearest representable neighbors, with `inf` and `0.0` spelled explicitly |
| `E0210` | type checker | top-level constants | a `const` declaration breaks the constant law: a non-literal initializer (a constant is inlined at every use site, so only a scalar literal — a number, bool, char or string, or a leading `-` on a number — is a compile-time value the inlining can copy), an initializer that does not honor the declared annotation, a name shared with a function of the same name, a duplicate constant, or a reserved `rho_` name |
| `E0204` | type checker, project driver | binary dependency link surfaces | a link through a binary dependency that cannot answer it — the dependency's bytes carry no readable `rho_abi` section (or no link record), so there is no surface to bind, or the program calls one of its generic items under an instantiation its `[lib.instantiate]` list does not ship, so no door answers the call; rebuild the dependency with `rho build --lib`, depend on its sources, or ask its owner to list the instantiation |
| `E0205` | project driver | the import visibility law | a cross-module use of a non-`pub` declaration: a qualified name (`helper.helper`), a type, pattern or struct-literal head, an impl header's target or trait, a bound, a variant path — any head an import map resolves — reaching a declaration the declaring module does not mark `pub`; `pub` is the module's import surface (its own files read every name bare, and the method-call sugar resolves over the same surface), so the fix is to spell `pub` on the declaration in its own module (the quick fix inserts the mark) or keep the use inside the declaring module |
| `E0215` | type checker | deferred init | use of a deferred binding before its initializing assignment |
| `E0216` | type checker | match & patterns | match scrutinee/guard/arm errors, non-exhaustive matches, unreachable or malformed patterns, destructuring |
| `E0217` | type checker | mutating methods (`mut self`) | the mut-self refusal family: `mut self` on a trait requirement or in a trait impl, on an operator-trait method, on an enum, or on a value struct (the borrowed-receiver convention rides the pointer ABI); a mut call whose receiver is not a mutable place — a call result, a literal, an immutable root, or a path through a call or index step; a method value of a mut method; a closure capture of `self` in a mut body; an assignment to `self` inside a mut body; a mut call on a bare type parameter; each diagnostic names its carrier and the workaround |
| `E0219` | type checker | Map/Set key types | a Map key or Set element that cannot key a hash table — the table stores a deep copy of a composite key and synthesizes the hash, equality and copy walks, so a type without such a walk refuses with its own reason: a float member (a float's bit pattern is not its value), a user `impl Eq` (the impl's equality and the field-walk hash could disagree), a self-referential shape (no bounded walk), `dyn`, closures, collections, `Weak`, slices, `V128` and `unit` |
| `E0220` | type checker | value-type placements | a `value struct` — or a fixed array, the same inline-group family — used where an inline group of wasm locals cannot travel — a `dyn Trait` box, a `Map`/`Set` value (an `Array` element, a `Set` element and a table key ride the inline-array law and the key walk's member-wise boxing; a closure capture and a method-value receiver pack the member words into the env object's capture span since the capture-span law; an enum payload embeds member-wise in the slot's span), `Weak[T]`, the `pub fn` export or `extern` boundary unless the build states `[abi] canonical = "flat"` (the flat wire carries the group member-wise; function, method and closure returns are legal since the multi-value return ABI — the group flattens to one wasm result per member) — or a declaration breaking the eligibility law (a heap-typed field or element, self-containment, a generic instantiation at a heap argument, `[T; 0]`, a fixed array over 8192 laid-out elements — the width law: one declared wasm local per element per copy, and the engines cap a function at 50000 declared locals; the heap `Array`/`Bytes` spellings are the cure, and the frame-budget backstop E0400 refuses what several lawful arrays sum to) — or the fill constructors' sharing law (`Array.new(count, fill)`'s fill and the `[v; N]` repeat literal's value refuse a mutable reference type: every slot would alias one object; the diagnostic names the tabulate spelling as the fix); each diagnostic names its carrier and the workaround |
| `E0211` | type checker | build-time constant overrides | a build-time constant override (`--set NAME=value`, `[build.define]`, a bundler plugin's `define`) whose value does not fit the constant's declared type — an int constant takes an integer in its range (decimal, 0x, 0o or 0b, optional sign; an override never wraps), a float constant a decimal number, a bool constant `true`/`false`, a string constant any text, and a char or aggregate constant takes no override; the error names both the constant and the offending value |
| `E0212` | type checker | the comptime evaluation law | a `const NAME: T = comptime f(args);` evaluation the compile-time law refuses — the prefix wrapping anything but one call, an argument that is not a compile-time value, a callee whose body the compiler does not hold (an extern or binary-package function — comptime evaluates source this compile carries only), a reached construct the evaluator does not carry (closures, fn values, slices, `?`, maps and sets, string templates, variadic gathers, loop expressions), an impure builtin (I/O, a clock, an allocation side), a budget exceeded (the build's `[build.comptime]` `max-steps`/`max-depth` ceilings), or a trap the compile-time world has no runtime for (a division by zero, an out-of-range index, a failed assert); every refusal names the offending function or site, and comptime constants evaluate in declaration order |
| `E0213` | type checker | const generic arguments | a `const` parameter or argument breaking the const-generic law: a const parameter declared over a non-scalar type (a float's bit pattern or a string's heap reference has no compile-time identity), a method declaring its own const parameter, a const-argument slot (the `[3, 4]` of `Mat[3, 4]`, the length of `[f64; N]`) written a non-constant — a call, a runtime binding, a string or float literal — a constant of the wrong family, a value out of the declared width, or a constant expression that divides by zero; each distinct argument tuple instantiates its own copy (the mangled key spells the value), so the argument must fold to one number the declared width holds — a literal, a `const` item, a `const` parameter of the enclosing declaration, or arithmetic over those |
| `E0214` | type checker | the layout constants (sizeOf / alignOf / offsetOf) | a sizeOf, alignOf or offsetOf call whose shape the compile-time question cannot take — a type argument that is not a type name, an arity off the law, or an `offsetOf` whose field name is not a string literal; write the type name in the argument and spell the field name as a literal (`offsetOf(Vertex, "u")`) |
| `E0218` | type checker | the unboxed twin write law | a field or place write through a local whose value is the boxed twin an unboxed-element array handed out — `Array[S]` over a plain struct whose elements ride the inline strided storage: every index read boxes a fresh twin (the member words copied out, the heap-field handles dup'd), the `for` loop's element bind runs the same read once per iteration, and a mut-method call on the twin (or on a chain of the twin's own inline words) writes through it, so the write or the call mutates the twin alone and the element never sees it, while a write or call through any other read's result stays legal (a boxed-array read shares the element object, a value-struct array read hands out the group copy the value law keeps, a descent through the twin's heap-typed fields reaches shared pointees, a pop hands out the retired element's own boxed value, and `.clone()` is the explicit copy); the fix is the round-trip place the message spells (`a[0].x = v`; from the loop bind, `a[i].x = v` over the index bind) or the explicit copy (`let mut p = a[0].clone();`) |
| `E0221` | type checker | fixed-array indexing | a fixed array indexed by a literal outside `0..N` (the check is a compile-time law — a literal the compiler can already judge never reaches a runtime trap) or by a runtime expression whose receiver serves neither lowering shape (a longer local group: a group of wasm locals has no address and no compact dispatch past the 16-element budget — the message names `for v in arr`, the heap-object route and `arr.toArray()`); a runtime index on a short group or on a heap-object field compiles and bounds-checks against the static length (one compare and a trap — the index-out-of-bounds record names the index and the length) — on reads and element writes alike |
| `E0222` | type checker | slice laws | a slice view used where its borrowing three-i32 representation cannot travel — a return whose view does not root at the returning function's parameters (the parameter law: module functions, inherent methods and overloads return views over a parameter, and a temporary owner argument refuses at the call site; closures, fn values, trait requirements and impls keep the outright refusal), a closure capture or method value, a `dyn Trait` box, an `Array`/`Map`/`Set` element or key, an enum payload (Option/Result included — the iterator's own `Option[Item]` included, so `type Item = Slice[i32]` refuses at `next`'s signature and an iterator cannot yield a view), a `Weak[T]` inner, a struct or tuple field, `Slice[T]` as a slice element (no creator), the `pub fn` export or `extern` boundary, a literal — or a view whose owner cannot protect it: sliced from anything but an `Array[T]`/`Bytes` binding (directly or over a field path rooted at one) or another slice (the message names the owning-snapshot workaround), created inside a loop over a binding declared outside it (the next iteration would take a second root view of a moved binding), a second live view over the same field path (one field path yields one root view), or assigned into a binding whose scope is shallower than the owner's (the outlives law — a binding view would dangle after the owner's drop, a field-path view outlives its creating scope) |
| `E0223` | type checker | inline enums | an enum on the inline layout (every payload a non-heap type, the widest variant a tag word plus two payload words) is placed where the group cannot live: a `Map` value side (those slots are reference-sized words; an `Array` slot rides the inline element layout — one packed group per element, no header, no RC word — and a `Set` element rides the key law's member-wise boxing, both since the inline element law, as does a closure capture packing the member words into the env object's capture span), a `dyn Trait` box (the box stores one reference), or an export/extern boundary unless the build states `[abi] canonical = "flat"` (the flat wire carries the group — the variant tag plus the payload words, the wasm multi-value ABI); the boxing alternative — a plain struct holding the value — is named in every message |
| `E0225` | type checker | calls & overloads | call errors: not-callable values, undefined functions, argument counts and types, overload resolution, builtin and enum-constructor calls |
| `E0226` | type checker | type inference | the checker cannot pin a type parameter: a generic call's parameter appears in no argument, a generic struct literal's or enum variant's arguments are not derivable, a generic declaration's parameter appears in no member type, or the arguments contradict each other (or an explicit type argument) mid-unification |
| `E0227` | type checker | explicit type arguments | an explicit type-argument list written where it misfits: a call site's list (`f[T](x)`, `mod.f[T](x)`, `Map.new[K, V]()`, `Result.Err[T, E](e)`) whose count does not match the callee's type parameters or whose callee takes none — a non-generic function, an overload set, a bare builtin constructor or builtin function, a method (the receiver's type fixes its parameters), a concrete enum's variant, a type name used as a callee, a plain variable whose brackets meant an index (the refusal returns the parenthesized index-then-call spelling); a type expression whose brackets misfit (`Option[i32, i64]`, a user-generic type with the wrong count or used bare, a type parameter written with arguments, a struct literal's `[...]` group, a generic function used as a value without a call); an index written where type arguments were meant; and explicit arguments that conflict with what inference pinned |
| `E0228` | type checker | generic declarations & methods | the generic machinery's declaration and instantiation laws: a duplicate type parameter, a parameter shadowing a known type name (on a fn, a struct or an ext block — a method's own parameters may shadow nothing of their owner), a trait impl method declaring its own type parameters against a concrete requirement signature (a generic requirement is served by the impl method's own parameters — the trait-method-parameters law), and a generic instantiation that recurses without converging (the depth limit or the mangled-name length limit) |
| `E0229` | type checker | closure inference | a light `=>` closure whose bare parameters cannot take a type: no expected fn type exists at the site and the body pins nothing (a parameter no use gives a type to, two uses naming two different types, a receiver method no builtin surface carries), or the expectation the site carries is not a fn type; the body never checks, so the refusal is the closure's one diagnostic and a call on the refused binding stays silent — the typed form `fn(x: T) -> R { ... }` is the fix |
| `E0230` | type checker | closures & captures | closure rules: capture/move violations into closures and method values, closure return and parameter errors |
| `E0224` | type checker | collection construction without type information | a collection is built with no type information anywhere at the site — `Array.new()` or `Array.new(n)` with no `Array[T]` expectation, the bare `Map.new()` / `Set.new()`, an empty array literal `[]`, or an empty map literal `{}`: nothing names the element (or key and value) type, so nothing can be allocated, and nothing defaults silently to i32 — the type arguments, a fill value, or an annotation must name the type |
| `E0300` | type checker | export boundary | a `pub fn` export violates the export contract |
| `E0301` | type checker | extern boundary | an `extern` declaration violates the host ABI boundary |
| `E0231` | type checker | traits, impls & methods | trait declarations and bounds, impl conformance, `dyn` trait objects, method resolution, operator-overload impls |
| `E0232` | type checker | the conversion impls (From, TryFrom) | a conversion impl violates its header law. `impl From[S] for T { fn from(s: S) -> T }` — the conversion surface `?` consults to lift one error type into another and `s as T` consults for every pair the scalar cast table does not own — and `impl TryFrom[S] for T { fn tryFrom(s: S) -> Result[T, E] }` — the fallible surface `s as? T` consults, answering the impl's own `Result[T, E]` — each carries: exactly one source type argument on the trait name (`From[S]`), a concrete target after `for` (a user struct or enum, or a scalar prim, string or Bytes the project provides a conversion for), exactly one conversion method spelled as the law spells it (no `self`), the pair defined once, and no generic-parameter form (each instantiation names its own concrete pair). A pair the scalar cast table owns refuses — the built-in law wins where both apply (`impl From[i64] for i32` cannot shadow `x as i32`), a target with no conversion surface refuses (an array, a map, a slice), and a user `trait From` or `trait TryFrom` declaration is refused — the names are the compiler's |
| `E0233` | type checker | the drop hook (`impl Drop`) | an `impl Drop for S` — the destructor hook the runtime's disposal walk calls when a value's strong count reaches zero, before the memory returns to the free list — breaking its header law: the target must be a concrete heap struct (a value struct is an inline group of scalars with no heap identity, an enum rebuilds its variants rather than mutating them, a primitive or a slice has no hook surface, and a generic type's parameter form has no concrete def to record the hook on), and the block carries exactly one method spelled `fn drop(mut self)` with no other parameters and no return value (the plain-`self` spelling would hand the hook an owned reference and release the object the walk still owns); the generic-parameter impl form is refused (each instantiation names its own impl), and `dyn Drop` has no trait-object form (E0231 — the vtable forwards the payload by value) |
| `E0234` | type checker | trait impl membership | a trait impl declares a method the trait does not require — the trait is the whole contract, an impl carries exactly the trait's requirements and nothing else (the operator traits' one method, From's `from`, Show's `show`, the json tree's `toJson`/`fromJson`), so the extra method is refused at the impl (concrete and generic alike), is not registered on the type, and a call site spelling it reads the ordinary no-method diagnostic (E0231) |
| `E0235` | type checker | associated types and consts | an impl that does not answer its trait's associated members exactly: a member the trait declares (`type Item;`, `const CAP: i32;`) left unbound, a binding naming a member the trait does not declare, one member bound twice, an associated const declared over a non-integer type, or an associated binding carried in an impl that declares no trait — the projection (`T.Item`, `Self.Item`, the fixed-array length `[f32; T.CAP]`) reads the binding the impl makes, so the omission refuses at the impl with the binding spelling named |
| `E0236` | type checker | impl ownership & extension methods | the impl-ownership and ext-header laws: an inherent impl written outside the type's own module, a trait impl of a user trait written in a third module (the orphan rule — the trait's module or the type's), an ext block whose target names no user struct or enum or builtin container (the containers `Array`, `Map`, `Set`, `Bytes` take ext blocks; the primitives, string, Slice and Option/Result refuse), or fixes a type parameter (an ext takes the type's parameter form whole — `ext[T] List[T]` — a parameterized instance is a specialization and specialization belongs to the inherent impls), or an ext method whose name the target's own surface already declares (the type's impls, and on a builtin container the builtin method vocabulary — a name the builtin dispatch answers can never reach the ext surface, so the collection refuses it) |
| `E0306` | type checker | `[lib.instantiate]` instantiation lists | a `[lib.instantiate]` key that is not an instantiation spelling of the package — not spelled as `item[T]` (or the checker's `__`-mangled form), naming no generic function of the package, carrying the wrong number of type arguments, or spelling a type argument that does not resolve; each key seeds one compiled instantiation and its `$name` link door, so anything else has no door to write |
| `E0307` | type checker | the link door boundary | a `[lib.instantiate]` key whose instantiation's signature carries a shape outside the door boundary set — a door's call crosses modules through the flat shared-heap set only (the scalars, string, Bytes, the scalar arrays), so a user struct, a fn value or any other composite in a parameter or return has no door spelling |
| `E0308` | type checker | the real-time allocation law | a `#[real_time]` function whose body — or something its call graph reaches — allocates or grows: a heap struct literal, a boxed enum variant, an array/map/set construction or growth, a closure/fn-value/method-value object, a `dyn` box, a string template or concatenation, a `?` propagation's failure variant, an extern call whose host side allocates, or the mark on an item that is not a function; the proof walks the checked bodies' records, dirtiness flows backwards over the call graph in one bounded fixpoint, and the refusal sits at the first allocating call naming the callee and the hops that reach it |
| `E0309` | type checker | the throws extern's Result wrap | a `throws`-marked extern group (`extern "ns" throws fn …;`, the boundary catch law — the declared return wraps into `Result[T, JsError]`, the Err arm built from the caught host exception's constructor name and message) whose declared return is already a `Result`: the mark wraps it itself, so a `Result` return would be wrapped twice — declare the plain Ok type and let the mark add the Result |
| `E0310` | type checker | the throws extern (the optional dispatch) | an extern marked both `optional` and `throws` — the optional dispatch runs inside the module through the `rho_optional` table (`call_indirect`), where no JavaScript boundary exists to catch a host exception at; drop one of the two marks |
| `E0311` | type checker | the throws extern (the unit return) | a unit-returning `throws` extern — the wrap's Ok arm has no boundary spelling on the section's edge alphabet (nothing crosses for `()`), so the wrapped shape could not be recorded; declare a value return (`-> bool`, answering true), or drop the mark |
| `E0312` | type checker | the fn-value boundary | an `fn` value at an export's parameter or result — the closures-out door (the registration table and `rho_invoke`) serves the extern (import) side only; declare an extern that receives the callback and pass it there, or change the position to a boundary kind |
| `E0313` | type checker | the fn invoke set | a member of an `fn` parameter's signature outside the invoke set (the boundary scalars, string, Bytes, Array[byte]), or a packed signature past the invoke area's 512 bytes — `rho_invoke` reads its arguments from the module's fixed invoke area, so a composite, a collection, a typed scalar array or an oversized callback has no invoke-area spelling; pass the scalars, or capture the richer shape |
| `E0314` | type checker | the worker export's module law | a `#[export(worker)]` export on a module that declares a required extern — a worker instance binds no host function, and a JS function cannot cross postMessage; drop the worker mark, or make the extern(s) optional (`extern "ns" optional fn …;`) so the worker instance leaves their slots null |
| `E0315` | type checker | the extern class member law | a member of an `extern "ns" class` breaking the member law: a getter with parameters or no result type, a setter without exactly one parameter or with a result type, a method without `self` first (or twice), a static carrying a receiver, a constructor carrying `self`, a compound assignment over a property, a read-only property written, or one member name binding two host doors (the same name at one arity twice, or across kinds) — each member is one `rho_extern_<ns>` import the host binding implements, so the declared shape IS the door's signature |
| `E0316` | type checker | the async marks' laws | an `async` spelling breaking the async laws: an `await` outside an `async fn` (a closure inside one included), an `await` inside a larger expression instead of a statement's own shape, an await operand that is neither a future value in a provably single-delivery shape nor an async extern call, an `async fn` that is generic, carries the export mark, is `main`, returns a value struct, or an `async` extern marked `optional` or `throws` too, an `async` extern returning unit, an `async` impl or trait method, or a `defer` inside an `async fn` — each refusal names the law that shape breaks; follow the message's named fix |
| `E0317` | type checker | the trap entry's surface | a trap entry taken as a first-class fn value — a function whose shape is the trap entry's (a `TrapKind` first parameter, three `i32` operand words, a unit answer; the std trap unit's `raise` is the sanctioned spelling) named as a value instead of called: a direct call lowers as the record fill itself with the call site as the record's site word, and a dispatch through a value carries no call site to name; call the entry directly (`raise(TrapKind.InvariantFailed, a, b, c)`) so the record locates at that call |
| `E0237` | type checker | impl block bounds | a call, method or member of an impl block that declares its own bounds resolves only where the instance's type argument carries them: the call's argument implements none of the bound's traits (or binds a constrained associated type differently), so the block is no candidate for the instance; bounds never specialize, and the refusal names the missing bound and the block: implement the bound's trait for the argument type beside the block, or call the member on an instance that carries the bound |
| `E0238` | type checker | the index overload surface | an `impl Index` member whose answer is a `Result` or an `Option` — the one refusal that holds for every index form (the bracket's required `get`, its `set`, and every further `get`/`set` overload the impl declares beside the required pair). `t[i]` is the trapping read: the required `get` answers the trait's `Item` and traps out of range, and a read that may fail is an ordinary method the type's author writes under its own name (`tryGet(i) -> Option[Item]`, `getOr(i, fallback)`); answer the overload with the element type it stores, or spell the non-trapping read as an ordinary method |
| `E0206` | project driver | ambiguous imported traits | a bare imported trait name an impl header spells (`impl Tr for Local`) when two or more imported modules each declare a pub trait of that name; `impl Tr` would conform to whichever import won, so the driver refuses naming the modules and the qualified spelling (`impl a.Tr for Local`) that picks one |
| `E0318` | type checker | build feature gates | a use of a capability the build's `[build].features` list does not provide: the SIMD builtin surface under a list omitting `simd` refuses every SIMD call at its site, the atomic builtin surface under a list omitting `threads` refuses every `atomic_*` call at its site, and a stated `#[requires(...)]` contract refuses at its use — a call, a first-class fn or method value, a constant read — a type item's at its declaration, a module's `#![requires(...)]` at the attribute; the message names the feature and the flag. A `cfg`'d-out name is NOT here: it is the ordinary undefined-name error (E0225/E0231) naming the variant |
| `E0319` | type checker | the panic hook's registration surface | a `setPanicHook` registration in a compile that carries no `core/raw` intrinsic module — the bare single-file path, whose module set has no composite and therefore no fire path for the trap body to dispatch; every project build carries the module (a single file only when it imports `"core/raw"`), so the fix is to move the sources into a project (a `rho.toml` naming the files), import `"core/raw"` in the lone file, or drop the registration |
| `E0320` | type checker | the host surface's wasi-tier gate | a use or declaration whose WASI tier the build's `[host] wasi` setting withholds: `print`/`println`/`eprint`/`eprintln` and `readLine` lower to the streams tier (the `fd_write`/`fd_read` imports), a status-returning `main`'s `_start` wrapper imports `proc_exit` (the same tier), and a `wasi_snapshot_preview1` extern declaration is the import need itself — the file functions (`path_*`, the remaining `fd_*`) are the fs tier, declared in exactly std/fs; the refusal names the setting and the raise-to spellings (`none | streams | fs | full`, the default `full` offering every tier) |
| `E0321` | project driver | target arm coverage | a name whose declarations all carry a `cfg(target(…))` selection keeps no arm under this build's target (the manifest's `[host].target` names it) and has no unconditional fallback — the target group compiled to nothing, and silently building it would leave every use of the name the dropped-variant error; the refusal names the arms the source spells, the build's own target, and the two fixes (an unconditional fallback declaration, or an arm for the build's target) |
| `E0322` | type checker | the handle capability law | a use breaking the opaque handle's capability law: `.clone()` over an `extern` handle type (a copy would name one host object twice — the host table releases its id at the last reference's drop), a `#[export]` or `pub` mark on the declaration (an extern declaration is import-side), an empty or `wasi_snapshot_preview1` namespace, or a Json/Show synthesis over a member whose tree the host side holds; pass the handle (assignment shares it), or copy fields through the declared members |
| `E0323` | type checker, project driver | the shared region's build contract | a build that spells a shared region (the manifest's `[build].shared-region-bytes`, the host's `EmitOptions.sharedRegionBytes`) without the threads tier — the region exists only where a shared memory does; add `"threads"` to the build's features list, or drop the key (the manifest loader accepts the key without the feature on purpose — a profile may layer the feature in — so the check stage judges the pairing) |
| `E0400` | post-check lowering | the function frame budget | a function whose own spelling lowers to a frame past the substrate's declared-local budget: 45000 wasm locals per function, the ceiling the pass pipeline's bounded additions can never bridge to the engines' 50000-local function limit (`local count too large` at instantiate). The wide face is bulk data spelled inline: a fixed array's elements ride the frame one wasm local per element per copy — the plain `[0i32; 30000]` literal measures 90002 slots in `main`, and several lawful arrays in one function sum past the budget the same way (three 8000-element arrays measure 72008). The checker's per-array width law (E0220, a fixed array holds at most 8192 laid-out elements) names the single-huge-array face first; this refusal is the class's backstop; move the bulk data onto the heap (`Array.new(N, v)` or `Bytes`) or split the function |
| `E9000` | emit | RC balance tripwire | internal: the RC balance verifier disagreed with the inserted counts — a compiler bug, never caused by user input |
| `E9001` | emit | unwind landing pad verification | internal: the unwind build's landing-pad verifier disagreed with the recorded pad facts (a pad drop naming a slot no completed frame homed, a slot dropped twice in one pad, or a pad defer the balance verifier refuses over a maybe-seeded state) — a compiler bug, never caused by user input |
| `W0001` | type checker | warnings (fallback) | warnings: field-less structs, discarded `if` values, unreachable match arms |
| `W0002` | type checker | naming style | a declaration breaks the style guide's naming laws: an underscore inside a function, method, parameter or local name; a type, trait or enum member that is not PascalCase with acronyms capitalized once |
| `W0003` | type checker | struct reference cycles | the struct field-type graph has a strongly connected component of size > 1 whose every edge is a strong field — instances linked through mutual strong fields can form a cycle reference counting cannot free; the diagnostic names the back edge to make `Weak[B]` |
| `W0004` | type checker | redundant widening casts | a scalar cast the implicit widening absorbs — the value already widens to (or already carries) the cast's target where it flows (a slot, a binary operand, a comparison); the lint rides `rho lint` and the language server, and the fix deletes the `as T` text |
| `W0005` | type checker | unknown build-time overrides | a build-time constant override (`--set NAME=value`, `[build.define]`, a bundler plugin's `define`) naming a constant the program does not declare — the value compiles nowhere, so the build silently misses what it asked for; the warning names the key once per unknown key and the compile succeeds (another module's constant is its qualified name) |
| `W0006` | type checker | the worker export's discarded output | a `#[export(worker)]` export whose body prints directly — a worker instance's stdout is discarded (the main thread owns the program's output channel), so the text never reaches the caller; return the text instead (`-> string`), or drop the worker mark |
| `W0007` | type checker | unawaited futures | a future value — an `async fn` call's answer — bound to a name the body never `await`s: the state machine frame stays alive to the run's end and the leak check reports it; await the binding, or drive the chain through the callback form |
| `W0008` | type checker | redundant qualified constructors | a built-in Option/Result constructor spelled qualified (`Option.Some(x)`, `Result.Err(e)`, the value `Option.None`, a `Result.Ok(v)` pattern) where the bare form resolves to the same constructor — bare spellings resolve by the expected type (a pattern, by the scrutinee's) unless a user function or variant shadows them; the lint stays silent on explicit type arguments, shadowing names, constructor-value positions, constructor prefixes under further dots (whose bare spelling parses as a path call) and synthesized bodies, and the fix deletes the `Option.`/`Result.` head |
| `W0010` | documentation | missing doc paragraphs | a `pub` item — fn, struct, enum, trait or const — with no `///` paragraph directly above it; the lints ride `rho lint` and the language server, never a plain compile, and the fix inserts a skeleton |
| `W0011` | documentation | module example coverage | a std-profile unit — selected only by the lint command's `--std-profile <root>` flag, never by a directory name, a route or a filename — whose header `///` run carries no fenced `rho` example — the tested-examples law compiles and runs the block; the std suite gates on it |
| `W0012` | style lint | manual index loops | a plain `let mut i = 0; while i < xs.len() { ... xs[i] ...; i += 1 }` loop over a compiler-owned sequence, pacing itself by hand — the block's one declared hint: it reports on every surface and never fails `rho lint` (exit 0), and no directive, suppression file or baseline may silence it. A range evaluates its bound once while the `while` re-evaluates it each iteration, so aliasing can change the meaning; `rho lint --fix` never rewrites it. Every walk with additional behavior (counter writes or reads after the loop, `continue`, sequence access by name, calls, closures, deferred or indexed writes) and every user-defined `len`/`Index` type stays silent. The editor offers the conversion as an opt-in quick fix exactly where the strict proof holds (see the disposition law), and nowhere else |
| `W0013` | style lint | manual unwrap-or matches | a two-arm `match o { Some(x) => x, None => d }` (and the Result twin `Ok(v) => v, Err(_) => d`) spelling the builtin `unwrapOr` method by hand; the checker records only matches it resolved over the builtin Option/Result, `rho lint --fix` rewrites the plain-value fallbacks, and a computed fallback (whose eager evaluation the method would change) never reports |
| `W0014` | language server | camelCase law | a value or function name that starts uppercase — the camelCase law of the style guide, served by the language server's lint voice over the open buffer |
| `W0015` | language server | discarded statement values | an expression statement's non-unit value is computed and dropped — the lint voice continues the checker's `if`-without-else warning over the other statement shapes |
| `W0016` | language server | float equality | exact `==`/`!=` between two computed float operands, where rounding makes equality almost never hold |
| `W0017` | language server | reference cycles | a store that ties a reference-counted object to itself — the one self-reference the write site can check; reference counting cannot free a cycle |
| `W0018` | language server | oversized document | an open document above the language server's size budget is skipped with this one warning instead of a half-served analysis — the server's degrade law, never a compile result; the budget is `rho.analysis.maxDocumentBytes` (1 MiB by default, 0 disables the skip) |
| `W0009` | project driver | module shadowing | a local binding named like an imported module — the fixed resolution order answers the binding first, so the file's later `mod.` chains read the binding; the diagnostic names the import-alias fix |

A phase stops reporting after 100 diagnostics and appends one `E0008` note ("too many
diagnostics; stopped reporting after 100"), so pathological input produces a bounded
report and a bounded run. Messages follow one style: sentence case, identifiers and
types in single quotes, `expected X, found Y` for syntax, and a repair hint wherever
the fix is not obvious from the span. Message wording never changes a code's family,
and renumbering keeps messages byte-identical — the pins assert both.

The CLI's `--diagnostics json` (on `rho build` and `rho check`) prints the report as a
JSON array (file, line, col, severity, code, message); a diagnostic the compiler proved
derivative of an earlier error also carries `"downstream": true` — additive, the list
never filtered — and a failed `rho check` closes with a per-file tally on stderr whose
header splits the count when followers exist (`2 errors in 2 files (1 root, 1
downstream)`). The pretty `rho check` report also closes with one note per distinct
code — `note: E0208 type-error — docs/errors.md#E0208 (rho --explain E0208)` — the
anchor of the generated errors page, and `rho --explain <CODE>` prints the registry
row itself (summary, cause, fix, example, reproducer and the same link).
