# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [0.1.0] - 2026-12-11

### Added

- Ordering comparisons on user types through a thirteenth predefined operator
  trait, `Cmp`. `impl Cmp for V { fn cmp(self, other: V) -> i32 { ... } }`
  provides `<`, `<=`, `>` and `>=`: the method returns a negative value when
  `self` orders before `other`, zero on a tie, positive after (Rust-shaped; a
  `-1/0/1` discipline is recommended, but the operators read only the sign, so
  `self.tenths - other.tenths` is a valid `cmp`). Each operator lowers at
  compile time through the same operator-trait dispatch as `+` to the impl's
  monomorphized method followed by a comparison against zero — `a < b` is
  `a.cmp(b) < 0` — and the expression's type is `bool`; `==`/`!=` stay on `Eq`.
  It works on structs and enums, generic trait impls materialize per
  instantiation, and a `T: Cmp` bound admits `a < b` on the parameter. Tuples
  stay equality-only (ordering a tuple is rejected), primitives keep their
  built-in comparisons (`impl Cmp for i32` is rejected by the same law as
  `Add`), an inherent `cmp` does not satisfy the operator, and a `cmp` whose
  return type is not `i32` fails the ordinary trait-completeness check.
- Compound assignment on overloaded operator types. When the place's type has
  the matching operator-trait impl, `x += y` (and `-=`, `*=`, `/=`, `%=`, `&=`,
  `|=`, `^=`, `<<=`, `>>=`) lowers to the binary operator's impl call with the
  result assigned back — the same RC law as `x = x + y` (the old value drops,
  the new binds, leak-check verified) and the same mutability law as plain
  assignment (`x` must be `let mut`). It applies to plain locals, struct
  fields (`h.acc += v`) and captured `let mut` variables (the write goes
  through the shared cell). Primitives and strings keep their builtin fast
  paths — numeric compound assignment stays a machine op and string `+=` keeps
  its amortized in-place fold — and a user type without the impl gets a
  pointed diagnostic (`type 'V' has no impl of 'Add'; 'x += y' needs one`).
- Manifest-based projects in the CLI. A `rho.toml` file (`[package]` with
  `name`, `version`, `entry`; defaults are the directory's name, `0.1.0` and
  `src/main.rho`) describes a project that `rho build`, `rho run` and
  `rho test` find by walking up from the working directory: `rho build`
  writes `target/<name>/<name>.wasm`, `rho run` builds the entry and runs the
  built module, and `rho test` searches the whole project. With an explicit
  file argument the commands stay single-file. The manifest parser is a small
  vendored TOML subset with positioned errors; unknown keys, wrong-typed
  values and bad syntax are named at their line and column, never silently
  ignored.
- `rho init <dir>` (alias `rho new`) scaffolds a hello-world project —
  `rho.toml`, `src/main.rho`, a `.gitignore` for `/target`. It refuses a
  non-empty directory without `--force`, and `--force` only adds the missing
  scaffold files, never rewriting an existing one.
- `rho package` writes `target/package/<name>-<version>.zip` containing the
  compiled module, the manifest, and exactly the sources that produced it.
  The archive is deterministic: entries are sorted, stored uncompressed with
  the fixed timestamp 1980-01-01, so repeated runs of the same sources produce
  byte-identical zips (verified byte-for-byte in the CLI tests).
- The `rho test` and `rho fmt` searches now also skip `target/`, the
  directory the project commands write into.

### Changed

- The `Structs and traits` showcase (`examples/02-structs-and-traits.rho`, the
  landing page's first tour stop) goes one step past the direct method call: a
  `charge(p: dyn Payable)` parameter takes any value that implements the trait,
  and `main` returns both totals (`4200`). The tour's copy, in both languages,
  gains the sentence a reader needs at that point — a parameter is typed
  `dyn Payable`, and a trait's name alone is not a type.
- The four public packages (`@play-rho/compiler`, `@play-rho/cli`,
  `@play-rho/lsp`, `@play-rho/playground`) carry complete npm metadata —
  description, keywords, MIT license, repository, engines (node >= 24), a
  files whitelist shipping only built output plus README and LICENSE,
  `sideEffects: false`, and `prepublishOnly` building and testing before any
  publish. Internal dependencies use the `workspace:^` protocol, which
  rewrites to published `^0.1.0` ranges on pack. `tools/versions.test.mjs`
  keeps every package version aligned with the compiler's `VERSION` export.
- Dynamic dispatch: `dyn Trait` trait objects. A concrete value whose type implements a
  trait can be boxed into a heap object carrying a per-(concrete type, trait) vtable plus
  the value — `expr as dyn Trait`, or the same upcast implicit at annotated bindings,
  assignments, arguments, returns, struct/enum fields and collection elements. Method
  calls on a trait object load the vtable entry (trait methods in declaration order) and
  dispatch at run time to the concrete impl; a heterogeneous `Array[dyn Shape]` dispatches
  per element, a `dyn Shape` satisfies a `T: Shape` bound, and `Option[dyn Shape]`,
  `weak[dyn Shape]`, struct fields and closures hold boxes like any other heap value.
  Boxes reuse the closure object layout, so dropping one releases its payload through the
  ordinary RC rules and the leak checks stay exact. Unsupported in 0.1: downcasting,
  sub-trait upcasts (`dyn Sub` to `dyn Super`), boxing scalars, and method values on
  trait objects.
- Tuples: fixed-size immutable product types written `(a, b)` and typed `(T1, T2)`
  in every type position — parameters, returns, `let` annotations, struct fields,
  enum payloads and generic arguments. Elements are positional (`t.0`, `t.1`,
  nested chains like `t.1.0` included; a non-numeric or out-of-bounds index is a
  compile error), destructured by `let (a, b) = t` and by `for` patterns (nesting
  and `_` wildcards included), and matched with tuple patterns in `match`
  (`(a, b) => ...`, resolved through the struct-pattern machinery). `==`/`!=`
  compare element-wise when every element type supports equality — non-unit
  primitives and nested tuples; a tuple holding a struct, enum or unit element is
  rejected. There are no single-element tuples: `(x)` is just `x` and `(x,)` is a
  syntax error. Tuples are anonymous structs underneath — same heap layout, same
  reference counting, same drop dispatch — so the RC balance checker treats them
  exactly like structs.
- Operator overloading through thirteen predefined traits: `Add`, `Sub`, `Mul`,
  `Div`, `Rem` (binary arithmetic), `Neg` (unary minus), `BitAnd`, `BitOr`,
  `BitXor`, `Shl`, `Shr` (bitwise and shifts), `Eq` (providing both `==` and
  `!=`) and `Cmp` (providing all four ordering operators — see Added below).
  `impl Add for Vec2 { fn add(self, other: Vec2) -> Vec2 { ... } }` needs no
  trait declaration; the operator dispatches at compile time to the impl's
  monomorphized method, exactly like a trait-method call, for concrete impls,
  generic trait impls (`impl Add for Box[T]`) and operators inside generic bodies
  (`T: Add` bounds admit `a + b` on the parameter). Primitives keep their built-in
  operators — an operator-trait impl targeting a primitive is rejected.
- `for` directly over a `Map[K, V]`: `for (k, v) in m` (or `for kv in m`, reading
  `kv.0`/`kv.1`) iterates one snapshot of the table's live entries taken at loop
  entry, built by a new single-pass `rho_map_pairs` runtime family that allocates
  a fresh `(K, V)` pair object per entry with dup'd references to heap keys and
  values (six variants over the key/value slot widths). Mutating the map inside
  the body is safe because of the snapshot law — the same one Set iteration has —
  and the visit order is the hash-table slot order, deliberately unspecified.
- LSP: tuple element access completes its positional fields (with a mid-edit
  fallback that reads the element count straight off the tuple literal when the
  program does not typecheck yet), hovers as `(field) (i32, string).0: i32`, and
  destructured `let`/`for` bindings appear in completions with their element
  types.
- `examples/21-tuples-and-operators.rho`, a showcased program combining tuple
  destructuring, `for` over a `Map`, and `Add`/`Eq` impls (compiled, run and
  checked against its `// expect:` header like every example).

### Fixed

- A trait's bare name written where a type is expected — `fn f(p: Payable)`,
  `let x: Payable = ...`, `Option[Payable]` — was reported as `unknown type
  'Payable'`, although the trait is declared. The message now says the name is a
  trait, not a type, and names both spellings: `dyn Payable` for a value of any
  type implementing it, or the bound `[T: Payable]`. A trait with no trait object
  form in 0.1 — one whose signatures name `Self`, the predefined operator traits
  among them — is offered only the bound, and inside a generic declaration the
  message names the field, parameter or return type it sits in. A name that is
  nothing at all is still an unknown type.
- Completion offered a trait's bare name wherever the cursor stood, type
  position or not, although a trait is never a type by itself (`fn f(p: Payable)`
  is `unknown type 'Payable'`), and in a type position it listed functions,
  locals and keywords next to the types. The server now reads the position:
  where a type is written it offers types only — a trait as the `dyn Trait`
  item, which inserts both words and is matched by the trait's name — after
  `dyn`, in a bound and after `impl` it offers the trait names, a cast only
  its numeric targets, and everywhere else no trait name at all. The VS Code
  client passes the item's text to insert and to match through, and the
  playground popup applies the same item.
- The playground editor did not indent: Enter copied the previous line's
  indentation and a typed closing bracket stayed where it landed, because the
  editor relied on a CodeMirror indent hook that needs a language package the
  playground does not have. A bracket-following rule now answers Enter, a
  closing bracket typed at the start of a line and the re-indent command —
  relative to the indentation the document already has, and blind to brackets
  inside strings, character literals and nested block comments.
- `Array[f32]`, `Map[K, f32]` values (and the `Option[f32]` payloads and
  `(K, V)` pairs `for`-over-`Map` allocates) failed to instantiate at all:
  the lowerer passed f32-typed values straight into the word-slot runtime
  helpers whose parameters are i32, because the slot-suffix table only
  monomorphizes i64 and f64. An f32 slot is the same 4 bytes, so the lowerer
  now reinterprets the bits at every collection call boundary (`f32bits` /
  `bitsf32` argument/result conversions on the IR call instruction). Map
  keys and Set elements stay non-float by the hashability law; an 11-test
  suite pins every path, all leak-free.
- The runtime UTF-8 decoder rejected `EE`/`EF` lead bytes whose second byte
  is `A0`..`BF`: the surrogate-exclusion law applies to the `ED` lead only,
  but it was spelled `b < 0xED | second < 0xA0`, which bound `EE`/`EF`
  sequences too — U+FEFF, U+FFFD itself and all of U+F000..U+FFFF arriving
  over `read_line` decoded as three replacement characters. The law is now
  `b != 0xED` explicitly.
- A trait or impl method whose first parameter is not `self` compiled, and
  the first call on it crashed the checker with an internal error (the
  argument-count arithmetic on the parameter-less signature went negative).
  Trait declarations, concrete impls and generic impls now reject such
  methods with a pointed diagnostic. Found by the seeded fuzz
  (`.probe/fuzz.mjs`), which this release also adds: grammar generation,
  an exact i32 expression oracle, mutation of the repository's own sources,
  stress shapes, multi-file projects, and the formatter invariants, all
  seeded and reproducible.
- Printing or interpolating any `char` above U+007F emitted invalid UTF-8: the
  Wasm helper that encodes a scalar as UTF-8 built its continuation bytes by
  shifting the code point right without masking the low six bits, so bit 6 (and,
  in three-byte sequences, bit 12) of the scalar leaked into every continuation
  byte and characters like `é` printed as two replacement characters. The bytes
  are masked now, and an end-to-end test prints a char from each encoding width
  and checks the exact bytes on stdout.
- A shadowing declaration's initializer read the new binding instead of the one
  it shadows: `let x = 1; let x = x + 1;` bound 1 (and the string form failed the
  RC balance check outright), because lowering declared the fresh local before
  evaluating its initializer while the type checker resolved the name to the
  outer binding. Lowering now declares after the initializer evaluates, so the
  redeclaration binds 2 and a closure written in the initializer captures the
  shadowed binding.
- A leading UTF-8 BOM made a file fail to compile with an error about an
  invisible character, and `rho fmt` refused to format it. The tokenizer now
  skips one leading BOM (a BOM anywhere else stays an error).
- Lexer and parser diagnostics echoed raw control characters (NUL, VT, FF, BOM)
  into their messages, where terminals render nothing. The text is escaped as
  `\u{XXXX}` now.
- `0b12` and `0b2` produced misleading syntax errors about a juxtaposed literal
  or an unknown suffix. They now report the digit run properly: `invalid digit
  '2' in binary literal`, and `expected binary digits after '0b'`.

- Dropping a deeply nested value crashed the compiled program: `rho_drop`
  disposed a dying object's payload by one recursive call per heap child, so
  freeing a `Cons` chain crashed with `RangeError: Maximum call stack size
  exceeded` past roughly 7,600 levels of nesting (Node; the exact threshold is
  engine-dependent). The disposal walk is now iterative: a death queues the
  block on an explicit drop stack (an entry packs the block pointer with a
  `weak_rc > 0`-at-death flag) and a loop pops entries, disposes each block's
  fields through `__rho_drop_child` (which pushes dying children without ever
  calling back into `rho_drop`), and recycles the block unless its flag says a
  weak reference still points at it. The stack reserves bump memory directly —
  never a free-list block, so a pending walk can never lose its memory to an
  allocation — and grows by doubling, so freeing depth is bounded by linear
  memory: a 1,000,000-deep chain now drops in tens of milliseconds where 10,000
  crashed. Weak cycles keep their law (the flag is the `weak_rc` snapshot taken
  before any disposal, so a `rho_weak_drop` that retires a block still sitting
  on the stack is honored exactly once), the free-list recycle and
  `__rho_live_objects` behavior are unchanged, and 10k/100k-deep chains,
  mutual enum/struct nesting, repeated deep drop inside a loop, and deep drops
  under weak references are pinned by tests and a probe.

- A `match` with many arms (about 1000-2000 on a typical machine, load
  dependent) crashed the compiler's lowering pass with `RangeError: Maximum
  call stack size exceeded`: the arm chain was built by one nested closure
  chain per arm. Lowering now assembles the chain bottom-up — each arm emits
  its own dispatch block (a per-arm flag that pattern tests and guards clear,
  plus one trailing `if` whose fail branch is the next arm's block), so the
  next arm is referenced exactly once per arm and lowering, RC insertion,
  verification, and Wasm emission stay linear in the arm count. The previous
  shape also rebuilt the remaining chain once per consumer of an arm's fail
  path, so a chain of k guarded arms compiled 2^k arm subtrees. 2000- and
  5000-arm literal matches now compile and run.
- The IR walkers behind that chain are depth-safe too: the RC-insertion walk,
  the RC verifier, the Wasm emitter (and its runtime-helper collectors), and
  the tail-recursion pass's self-call counter traverse instruction trees with
  explicit stacks instead of one nested call per nesting level, so a deeply
  nested lowered match can no longer overflow the compiler's stack in a later
  pass.
- A pattern binding from one `match` arm could shadow an outer variable inside
  a later arm's body: the lowering scopes stayed open across the recursive arm
  build, so `_ => x` after an arm that bound `x` read the earlier arm's slot
  instead of the outer variable the type checker resolved the name to. Arm
  scopes now close with their arm.

- Compiled modules carried every fixed runtime helper — allocation, the drop
  walk, weak references, strings, arrays, bytes, maps, sets, hashing, snapshots
  — whether or not the program used them (a hello-world was 7.4 KB). The
  emitter now includes a helper only when the lowered program can reach it:
  direct emissions seed the working set, helper dependencies are pulled in
  transitively from a static table, and a validation pass re-scans every
  included body at emit time, so a bookkeeping drift fails the compile instead
  of emitting a dangling call. Hello-world is ~2.2 KB, a numeric kernel a few
  hundred bytes (-96% on the benchmark programs), map and float programs about
  half their old size — and small modules compile faster, since fewer bodies
  are emitted. Every module still imports `rho.oom` and exports
  `__rho_live_objects`.

- String interpolation formatted every scalar piece through its string
  formatter and a fresh heap temporary before concatenating. Integer, `byte`
  and `char` pieces now ride raw values and are written straight into the
  result buffer — the bytes are exactly what the `print` formatters produce —
  so an interpolation-heavy loop runs 22-43% faster and allocates one string
  per result instead of one per piece; float and `bool` pieces keep the string
  path.

- Tail calls in non-final block-shaped `match` arms (`0 => { walk(n - 1) },`)
  were not eliminated: the arm-skip suffix the lowerer emits between dispatch
  and the return hid the tail position from the analysis. The suffix is now
  recognized as a transparent skip under a provable flag-write discipline —
  anything else, including adversarial code, keeps plain recursion — so
  1,000,000-deep recursion through a match arm runs in constant stack. A
  function whose transformed body would exceed 25,000 instructions keeps plain
  recursion: collapsing a machine-generated multi-thousand-arm `match` into one
  loop body could exceed engine limits on single code objects.

- Formatting `i64`'s minimum through interpolation or any `i64`-to-text path
  printed a trailing `(` instead of the final `8` (`-922337203685477580(`):
  the opcode constant used by the digit loop was `i64.rem_s` mislabeled as
  `i64.rem_u`, so the last remainder of a negative operand came out wrong. The
  constant is fixed, both the formatter and the interpolation digit writer
  print `-9223372036854775808` now, and the extremes are pinned by tests.

- `print`, `println`, `eprint` and `eprintln` of an integer, `byte` or `char`
  formatted through a heap string and two writes per call. Dedicated runtime
  helpers now stage the digits (or UTF-8 bytes) plus the newline in a small
  scratch area and issue one `fd_write` per call — no allocation, no drop;
  printed bytes are unchanged, and `println(i32)` in a loop runs about twice as
  fast under wasmtime.

- User functions nothing reachable calls were emitted into every module.
  Reachability now runs over the merged program at emit time: a function no
  reachable code calls — and closures whose creating code is unreachable —
  leave the type, function and code sections, and the indirect-call table
  carries only slots reachable code names. A module with 400 dead helpers now
  compiles to the same bytes as without them; program-visible behavior is
  unchanged, and a kept body referencing a dropped function fails the compile
  instead of emitting a dangling call.

- The `?` operator refused to compile with any aggregate payload: `let p = get()?;`
  where `get()` returns `Result[string, E]` — or an `Array`, `Map`, or struct
  payload, even one with only scalar fields — passed the type checker but failed
  emission with an internal RC balance error (`E0900`, `slot … is consumed after
  being consumed`), because the success arm homed the unwrapped payload to the
  desugar's inner branch frame while its consumer lived in the function's frame.
  The desugar now pre-declares the destination in the enclosing frame — the same
  shape `&&`, `||` and `if` values already use — so each path consumes the payload
  exactly once; no verifier special case, and the error path's drop law is
  unchanged. Internal RC diagnostics also point at the offending function's
  declaration now instead of line 1, column 1.

### Added

- Strings can be taken apart: `for c in s` iterates the string's Unicode scalar
  values, `s.chars()` returns them as a snapshot `Array[char]`, `s.char_at(i)`
  returns the character at a character index as `Option[char]` (`None` out of
  range — never a trap), and `s.chars_count()` counts characters where `s.len()`
  counts bytes. Free forms `str_chars`, `str_char_at` and `str_chars_count`
  share the builtins. Decoding applies one law everywhere: each byte that cannot
  join a well-formed UTF-8 sequence yields one U+FFFD and consumes exactly one
  byte.
- `Bytes` work as `Map` keys and `Set` elements: they hash and compare by
  content, dedup across distinct objects with equal contents, and the table
  drops them like any heap key. They are mutable — a key pushed to after
  insertion stays reachable only under its old content.
- `rho test`: a test runner for the header convention the showcased examples already use.
  With no paths it discovers every `*.test.rho` under the current directory — skipping
  `node_modules`, `build`, `dist` and hidden directories — and each path argument is one
  file to run as given or a directory to search the same way; `--list` prints what was
  found, one path per line, and runs nothing. Every file must compile and run without
  trapping; a `// expect:` header states what `main()` must return, and repeated
  `// expect-print:` lines state the program's whole stdout. Output is one `✔ name` or
  `✘ name — reason` line per file — the name is its `// title:`, else its path relative
  to the working directory — followed by an `N passed, M failed` summary; the exit status
  is 0 only when everything passed, and 1 when any test failed or nothing was found.
  `--wasmtime` runs the same checks through an external wasmtime, where the value checked
  is the exit status `main()` handed to `proc_exit`, so only values in the low byte are
  checkable there. Both engines run through the code path `rho run` uses.
- `rho fmt` takes any number of paths, and directories, not just one file: each file
  argument is formatted as it stands, each directory is searched for `*.rho` files with the
  rules `rho test` searches by (recursive, skipping `node_modules`, `build`, `dist` and
  hidden directories, sorted), and with no paths the current directory is searched. Writing
  stays in place, one `formatted <path>` line per rewritten file, and a run over more than
  one file ends with a summary (`N formatted, K already formatted, W warnings, F failed` —
  under `--check`, `N formatted, K unformatted, ...`). A file that fails to parse is one
  failed file, reported with its diagnostics and skipped — it never aborts the batch, and
  the exit status is 1 when any file failed. A file holding a comment the formatter cannot
  place is still left untouched, with a warning naming it: under `--check` that fails the
  check, and otherwise the run skips the file and goes on, so no comment is ever dropped.
  `--check` itself works over any number of paths and exits 1 when any file is unformatted,
  has an unplaced comment, or fails to parse, 0 when every file is verified formatted, and 1
  with a clear message when no files are found. One explicitly named file keeps the exact
  single-file behavior and output from before, quiet and without a summary.
- Self-tail-recursion elimination: a new IR pass (between lowering and RC
  insertion) rewrites every function whose recursive calls are all tail calls
  into a loop — each tail call becomes parameter re-binding plus a jump back to
  the function entry — so a tail-recursive run of N iterations uses one Wasm
  stack frame instead of N (a count loop to 1,000,000 runs where plain
  recursion overflows the stack). Tail position means the call's result flows
  unchanged to the function's return: `return f(...)`, the trailing expression,
  the same position in `if`/`else` arms, and a match's unguarded catch-all arm
  (`_ => f(...)`); in every other match arm only the `return f(...)` form
  qualifies, and an arm expression there stays a plain call. The pass bails
  per function (keeping correct plain
  recursion) when a parameter is captured by a closure, when a self call sits
  in non-tail position (including inside `while` bodies), or for mutual
  recursion, which is untouched. The RC balance checker verifies the rewritten
  bodies like any lowered loop.

- The playground editor has the language server's analysis behind it. `@play-rho/lsp` now
  publishes a `./analysis` entry: the pure, Node-free half of the server (keywords and
  builtin metadata, coordinate conversion, lexical scopes, hover, completion, document
  symbols), which takes the compiler as a parameter instead of importing it, so a browser
  bundle does not pull the compiler along. The server keeps its stdio protocol, document
  sync, disk-based project resolution and go to definition in `handlers.ts` and delegates
  the rest. `@play-rho/playground` gains `createLanguageService(api)`: `completions(source,
  line, col)`, `hover(source, line, col)`, `documentSymbols(source)` and `diagnostics(source)`
  over one cached analysis pass per source text, with 1-based lines and columns. The
  playground page wires it into the editor: Ctrl+Space opens a keyboard-navigable completion
  popup (arrows, Enter/Tab to insert, Escape to dismiss, closes on blur, scroll and clicks),
  resting the mouse on a symbol shows its type or signature in a tooltip, and diagnostics
  get wavy underlines at their ranges in the highlighted backdrop, in both color schemes.
- The playground page shows a document outline beside the editor: the program's functions,
  structs, enums, traits and impl blocks with their members, refreshed by the same debounced
  check pass that updates the diagnostics (one analysis per keystroke — the outline reads the
  service's cached tables, never a second pass). Clicking an entry selects the declaration's
  name in the editor, so the textarea's caret lands on its line, and the entry whose
  declaration contains the caret stays highlighted as it moves; an empty program shows a
  quiet "No declarations." placeholder, and at phone width the panel stacks under the editor
  and scrolls inside a capped height. Document symbols report impl blocks now, named for
  their trait and target (`Draw for Point`, carried as LSP `Class` symbols with their
  methods as children), so the language server's outline gains them too.
- Rename, references and formatting in `rho-lsp`: the server gains
  `textDocument/references`, `textDocument/prepareRename`, `textDocument/rename` and
  `textDocument/formatting`, and the VS Code extension offers them. Rename is
  single-document: it rewrites every use of the symbol in the open file, shadowing
  respected, and a module-qualified name reports as not renamable instead of
  half-renaming. Formatting reuses the formatter's never-drop-a-comment contract, so a
  comment that would have to move leaves the text untouched. The playground page wires the
  same into the editor: <kbd>F2</kbd> opens a rename box over the symbol at the caret, and
  the Format button (or <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd>) reformats, refusing
  the same way.
- A JSON tool written in rho, under `demo/`: a parser producing positioned error
  values, a canonical serializer (byte-sorted members, shortest round-trip floats
  through exact decimal conversion), and structural equality — about 2,150 lines,
  no recursion anywhere (explicit heapside stacks), 5,000-deep documents round-trip.
  Its fixtures run under `rho test demo/`, `tools/demo.test.mjs` (part of
  `pnpm test`) fuzzes the number handling against the host's JSON parser, runs
  both engines and leak-checks; parsing a 55 KB document runs ~2 ms per round trip.
- Occurrence highlighting and type-aware completions in the editor:
  `rho-lsp` gains `textDocument/documentHighlight` — every use of the symbol at
  the caret, classified read/write where the analysis can prove it (assignment
  targets and `let` names are writes; a field target's base object stays a
  read) — and completions after `.` now resolve the receiver's type and offer
  what it actually has: user-declared struct/enum impl methods, the built-in
  `string`/`Array`/`Bytes`/`Map`/`Set` methods with the concrete type arguments
  spelled into each signature (`fn get(key: string) -> Option[i32]`), prefix
  filtered by whatever is typed after the dot. The VS Code extension advertises
  the capability; the playground highlights the caret symbol's occurrences in
  the editor backdrop (debounced, cleared when the caret leaves a symbol, both
  color schemes) and its completion popup gains the `method` kind.
- Match struct patterns accept a `..` rest pattern: `Point { x, .. }` matches by naming
  a subset of fields, and the unlisted fields are neither bound nor checked. `..` may
  appear at most once per pattern, in any position (leading, middle or trailing —
  position has no meaning since fields bind by name, and the formatter keeps the
  written position); `.. name` is a compile error because a rest cannot bind, and the
  bare `Point { .. }` matches every value of the struct. A struct pattern with `..`
  counts toward exhaustiveness when every named field pattern covers its field type,
  and an unbound field is left in the scrutinee's ownership, so nothing is dup'd,
  dropped or leaked by the pattern itself.
- Two showcased examples: `examples/13-trait-bounds.rho` (trait bounds on generic
  functions and generic structs, several traits per bound) and
  `examples/14-match-guards.rho` (guarded arms, or-patterns and range patterns).
- Five more showcased examples: `examples/15-shared-captures.rho` (a captured
  `let mut` as a shared cell, and a method value as a function value),
  `examples/16-struct-patterns.rho` (struct patterns with field literals and `..`
  rests), `examples/17-sets-bytes-maps.rho` (`Set` dedupe and iteration, `Bytes`,
  `Map.remove` and the `keys()` snapshot, string concatenation with `+`),
  `examples/18-read-line.rho` (`read_line()` at end of input) and
  `examples/19-tail-recursion.rho` (a tail-recursive count to 1,000,000 over
  `i64`, run in one stack frame by the loop rewrite).
- The VS Code extension is validated inside a real editor host. `pnpm --filter rho smoke`
  downloads a stable VS Code (into the OS temp directory, never the repository), launches
  it through `@vscode/test-electron` with the extension loaded from the checkout, opens a
  `.rho` file with a deliberate type error, and asserts that a `rho` diagnostic and
  completion answers arrive through the real editor APIs. The run is opt-in so the
  regular test loop stays short: the smoke test skips itself with a reason unless
  `RHO_VSCODE_SMOKE=1`, when `@vscode/test-electron` is missing, or when the network is
  unreachable, and `RHO_VSCODE_SKIP_DOWNLOAD=1` reuses the previously downloaded copy
  instead of going online.
- Headless suites for the extension cover the server-resolution logic and the wire
  protocol: `resolveServerCommand` is unit-tested against the workspace checkout (sibling
  `packages/lsp` build run with `ELECTRON_RUN_AS_NODE`) and standalone layouts (a global
  `rho-lsp` from `PATH`, custom `rho.lsp.path` with `rho.lsp.args`), and a raw LSP
  JSON-RPC conversation with the spawned `rho-lsp` over real stdio frames checks the
  initialize capabilities, `publishDiagnostics` for a broken program, `shutdown` → `exit`
  (cleanly with code 0, with 1 when `exit` arrives before `shutdown`), and that the
  server keeps answering after a document with an unresolvable import.
- The out-of-memory contract is now stated where the runtime is documented and pinned
  by tests. The runtime section of the spec (spec/overview.md) spells out what an
  `RhoOOM` abort means: every allocation is attempted before the state changes it
  enables (array growth, map rehash, string building), so no half-mutated collection
  exists when the host throw ends the wasm call; the emitted code also traps
  immediately after the `rho.oom` call, so a host shim that returns instead of
  throwing still cannot resume the module; and an aborted instance keeps no
  recoverable state — a fresh instantiation is the only response. Two end-to-end
  tests pin the observable halves: calling `main` again on an aborted instance
  throws `RhoOOM` again instead of resuming, and a fresh instantiation of the same
  program computes the true result, untouched by the aborted run.

### Changed

- A full diagnostic census and quality pass over the compiler's error reporting
  (the machine-generated table lives in the untracked `.probe/` scratch area; the spec
  appendix below is the committed documentation): every diagnostic site in
  lexer, parser, type checker, project driver and the runtime/CLI layer is now
  enumerated, and every distinct message is exercised and pinned by a test — negative
  tests were added for the ~120 messages nothing pinned (signature and receiver-type
  errors for every builtin, type-constructor arities, pattern and range rules, generic
  impl rules, import-path laws, runaway-instantiation guards, and more).
  Messages follow one style, and three drifted
  wordings were aligned: the ordered-comparison error now reads like the `==` one
  ("cannot compare values of type 'i32' and 'f64' with '<'"), and the `%` operator and
  `for`-range messages name the allowed integer types the way the shift/operand
  messages do.
- The diagnostic limit: a phase stops reporting after 100 diagnostics and appends one
  E0008 note ("too many diagnostics; stopped reporting after 100"), so a pathological
  file (5000 garbage characters used to produce 5001 diagnostics) yields a bounded
  report and terminates quickly.
- Two unreachable diagnostics were removed: "integer literal cannot use 'f32' suffix"
  and its 'f64' twin could never fire — the lexer turns any suffixed integer spelling
  into a float literal — and `rcBalanceDiagnostics` is now an exported helper used by
  both `compile` and `compileProject` for the E0900 mapping.
- The spec (spec/overview.md) gained a "Diagnostics" appendix: the code table by phase
  and the reporting-limit law, kept terse.

- The VS Code extension's package name is now `rho` (publisher `play-rho`, so the
  extension id is `play-rho.rho`). The npm-scoped name `@play-rho/vscode` leaked into the
  extension id (`play-rho.@play-rho/vscode`), which is invalid for the Marketplace and
  invisible to `vscode.extensions.getExtension("play-rho.rho")`; the real-host smoke test
  caught this on its first run. Workspace references (`pnpm --filter rho`) and the
  client's `clientInfo` follow the new name.

### Fixed

- A numeric literal whose digit run is only separators (`0x_`, `0b_`, `1e_`) was
  silently accepted as a number: the radix/exponent scanners counted `_` as progress,
  so `let x = 0x_;` compiled (as a zero-valued garbage literal) and `1e_` became a
  NaN float. They are now the errors the code always intended — "expected hexadecimal
  digits after '0x'", "expected binary digits after '0b'", "expected exponent digits
  in float literal" — while real separators (`0x_8`, `1e_10`) keep lexing.
- Character literals now validate escape sequences exactly like string literals:
  `'\q'` and `'\xZZ'` are compile errors ("unknown escape sequence", "invalid hex
  escape sequence in character literal") instead of silently evaluating to the bare
  character after the backslash. The lexer collects the same diagnostics it already
  produced for strings; recovery still yields the raw character.
- Unqualified `None` keeps resolving when a struct field or enum payload type mentions
  `Option[..]`/`Result[..]`. Registering the built-in enums' variants in the
  unqualified-variant index used to disable the built-in fallback for the whole
  module, so `let o: Option[i32] = None;` failed with "undefined variable 'None'" in
  any module declaring such a field. Only a user enum with its own `None` variant now
  shadows the bare name.
- Weak cycles are collected cleanly. A struct that held a `weak[T]` to itself (or in a
  mutual cycle) retired its block twice at drop time — once from the nested
  `rho_weak_drop` during disposal, again from `rho_drop` re-reading the by-then
  recycled header — leaving `__rho_live_objects()` at -1 and the same block on a free
  list twice. `rho_drop` now snapshots `weak_rc` before disposal and lets the nested
  drop own the retirement.
- A heap object's strong count now tracks the source program's last use. Field reads
  (`s.x`) and field assignments (`s.f = v`) ran through compiler-owned copies of the
  container that lived until scope end, so `weak_upgrade` still found an object after
  the program's last strong reference was reassigned away; a mutual weak cycle even
  upgraded to a recycled block. rc-insert now drops such dead container temps right
  after their last use, which also lowers peak memory under field-mutation loops.
- The VS Code extension client tears its language server down safely. `stop()` now
  claims the child process first, so a dispose racing `deactivate` (or a server restart
  racing teardown) can no longer send a second `shutdown`/`exit` into a replacement
  server spawned in between, and the diagnostic collection is not touched after the
  extension is disposed. When a `PATH`-resolved `rho-lsp` cannot be spawned, the output
  channel points at installing `@play-rho/lsp` or setting `rho.lsp.path` instead of only
  logging a bare ENOENT.


## [0.1.0] - 2026-12-10

The first language release. rho was restarted from scratch — the two earlier lines of the
project are kept on the branches `backup/first-pass` and `backup/second-pass` — and this
entry describes the language and tools as they stand after that restart. Nothing has been
published to npm yet.

### Added

- **Compiler** (`@play-rho/compiler`): a lexer with source spans, an error-recovering
  parser, a type checker with exhaustiveness checks, a mid-level IR, deterministic
  reference counting inserted by its own pass and checked statically, and a WebAssembly
  emitter over linear memory with 8-byte object headers for strong and weak counts.
- **Language**:
  - Functions and recursion; `let` and `let mut`; assignment and every compound
    assignment: `+=`, `-=`, `*=`, `/=`, `%=`, `&=`, `|=`, `^=`, `<<=`, `>>=`.
  - `if`, `else if`, `else` and block expressions; `while`, `break`, `continue`;
    `for` loops over exclusive (`a..b`) and inclusive (`a..=b`) ranges — exact at
    `i64`'s bounds — and over `Array[T]`, with immutable loop variables.
  - `i32`, `i64`, `f32`, `f64`, `byte`, `bool`, `char`, `string` and `unit`. `byte` is
    unsigned 8-bit: every arithmetic result is masked to the low 8 bits and `>>` shifts
    in zeros. Integer literals take `_` separators and range-checked type suffixes.
  - Bitwise `&`, `|`, `^`, `<<`, `>>` with a documented precedence order, and `as` casts
    between the numeric types and `char`/`byte`; float-to-int casts truncate toward zero
    and saturate instead of wrapping, float-to-byte clamps to 0..255.
  - `struct`, including generic `struct Name[T]`; `enum` with zero, one or several
    payloads per variant, including generic and recursive enums; exhaustive `match` over
    enum values (nested payload patterns included) and over `i32`, `i64`, `byte`,
    `char`, `string`, `bool` and float literals.
  - Match patterns: or-patterns `A(x) | B(x)` (alternatives bind the same names with
    the same types; the body runs once against the alternative that matched), arm
    guards `pat if cond => body` (a false guard falls through to later arms; guarded
    arms never count toward exhaustiveness), struct patterns `Point { x, y: py }`
    (every field listed by name, any order; no `..` rest), range patterns `a..b` and
    `a..=b` over `i32`, `i64`, `byte` and `char`, and `match` over `f32`/`f64`
    scrutinees with literal float patterns (NaN matches no literal and falls to the
    catch-all; floats and ranges always need a wildcard arm).
  - `trait` and `impl Trait for Type` for concrete types, inherent `impl` blocks
    including generic ones, and compile-time method calls.
  - Trait bounds on generic functions and generic struct/enum type parameters:
    `fn draw[T: Shape](x: T)` and `struct Box[T: Draw]`, with `+`-separated trait lists.
    Every instantiation re-checks that the concrete argument has an `impl` of each bounded
    trait; a method call on the parameter dispatches statically to that impl — no vtables
    and no dynamic dispatch. Generic types can also implement traits over their bare
    parameters (`impl Draw for Wrap[T]`), which satisfies the bound for every
    instantiation.
  - Generic functions with type arguments always inferred from arguments and
    annotations; per-instantiation type checking; an instantiation-depth guard.
  - Closures and function types: `fn(x: i32) -> i32 { ... }` expressions, `(A, B) -> R`
    types in annotations, struct fields, enum payloads and collection elements; bare
    function names as values; captures are by value, except that a captured `let mut`
    variable becomes a shared heap cell.
  - Method values: `h.op` (without calling it) evaluates to a function value
    `(args) -> R` over a by-value copy of the receiver taken at creation — a closure
    over a copy of the receiver. Heap receivers (`string`, `struct`, `enum`, ...) move
    into the method value and the original binding becomes unusable, exactly like
    closure captures; built-in collection methods (`push`, `get`, ...) must still be
    called.
  - Mutable captures: a `let mut` variable captured by any closure is boxed into a
    shared heap cell. The closure and the enclosing function both read and write the
    variable through the cell and observe each other's writes; two closures can share
    one cell; a declaration inside a loop body allocates a fresh cell per iteration;
    the cell is reference counted and freed when the last reference (function frame or
    escaping closure) drops.
  - Built-in `Option[T]`, `Result[T, E]` and the `?` operator.
  - Iteration over collections: `for` loops accept `Set[T]` — snapshotted into an array of
    its live elements at loop entry, so body mutations cannot affect the running loop —
    and `Bytes`, yielding `byte` elements; `Map.keys()` and `Map.values()` return snapshot
    arrays of the live entries, iterable like any array. Hash-table visit order is slot
    order and therefore unspecified.
  - `Array[T]`; `Map[K, V]` and `Set[T]` as hash tables with `remove`, with keys (and Set
    elements) restricted to `string`/`i32`/`i64`/`byte`/`char`/`bool` — Array elements and
    Map values hold any type, including `i64`/`f64`; `Bytes`; `weak[T]` with
    `weak_new` and `weak_upgrade`.
  - String concatenation with `+`, interpolation `"${expr}"` for the primitive types,
    string equality and byte-wise `.len()`.
  - Printing: `print`, `println`, `eprint` and `eprintln` over WASI preview1 `fd_write`,
    with shortest round-trip float formatting and no exponent notation.
  - Input: `read_line()` over WASI preview1 `fd_read` — one line of stdin per call,
    the newline (and a preceding carriage return) stripped, the empty string at end of
    input.
  - Multi-file programs: `import "vector.rho";` pulls in a file relative to the
    importing file's directory; the file's stem names the module and every imported item
    is used qualified (`vector::Item`, `vector::fn(...)`). Nothing is re-exported — not
    transitively; cycles are compile errors naming the chain; generics monomorphize
    across module boundaries; the root file owns `main`.
  - The entry point is validated: `main` takes no parameters and returns `i32`, `i64`
    or `unit`; a module without `main` is still accepted as a library.
- **Command line** (`@play-rho/cli`): `rho build`, `rho check`, `rho run` (on Node.js, or
  on `wasmtime` with `--wasmtime`) and `rho fmt`. `rho run` executes `main()` and relays
  what the program prints to stdout and stderr on both paths. Both paths exit with the
  status `main()` returned, truncated to 0..255, and pipe stdin to `read_line()`.
  `build`, `check` and `run` resolve `import`s from disk, relative to the input file,
  and report diagnostics under each module's own file name.
- **Language server** (`@play-rho/lsp`): diagnostics, hover, go to definition, completion
  and document symbols over stdio, with no runtime dependencies. For a file on disk the
  server resolves `import`s best-effort and surfaces problems in imported modules on the
  import line; hover answers for module-qualified items.
- **Playground** (`@play-rho/playground` and the website): edit, run and share programs in
  the browser. Programs run in a worker with a time limit, so an endless loop cannot
  freeze the page. Printed output appears above the return value.
- **Website** (`@play-rho/site`): the landing page and the playground, built with esbuild
  and published to GitHub Pages by a workflow.
- **VS Code extension** (`@play-rho/vscode`): syntax highlighting and a language-server
  client. Not yet published to the Marketplace.
- **Examples** (`examples/`): the showcased programs in one place, each compiled and run
  by the test suite against the result stated in its `// expect:` header, the stdout
  lines stated in its optional `// expect-print:` header, and canonical formatting.

### Changed

- Freed heap blocks are recycled through size-class free lists instead of being left to
  the bump pointer. Every block whose strong and weak counts reach zero goes back to a
  power-of-two class (16 B to 2 GiB, one LIFO list per class, exact-class pops with no
  splitting); the next allocation of that class takes the block back with its payload
  zeroed, and bump allocations reserve the full class size so a recycled block always
  fits its class. Churn-shaped programs peak at their live set instead of their
  cumulative allocations: 100k closure churn drops from 2.9 MB to one 64 KiB page, the
  interpreter microbench from 6.7 MB to 64 KiB, and repeated 10k-map builds reuse their
  slot arrays and key strings. `__rho_live_objects` keeps counting allocated-but-not-yet-
  recycled blocks, so exit-time leak checks are unchanged. Requests the runtime cannot
  classify or size (2 GiB and up, and buffers below the minimum class whose size is not
  recoverable) are abandoned as before, never misclassified.
- Linear memory grows geometrically: the allocator requests the pages it is short plus
  half the current size, so allocation-heavy loops grow in a few large steps instead of
  one 64 KiB page at a time. Peak linear memory can rise (up to roughly 1.5x on the
  measured probes) in exchange for much less time spent growing.
- A failed memory growth is a clean runtime error instead of a bare trap: every module
  imports a `rho.oom` host function that the allocator calls when `memory.grow` refuses,
  `instantiateRho` surfaces it by throwing `RhoOOM("out of memory")`, and `rho run`
  prints `out of memory` on stderr and exits with status 1. (`rho run --wasmtime` links
  the import with wasmtime's `-W unknown-imports-trap`, where it fires as a trap.)
- The compiler builds modules measurably faster with about half the transient memory:
  the binary emitter writes into a doubling `Uint8Array` with typed writes instead of
  growing a plain array of boxed bytes.
- String literals are static immortal pool objects (dup/drop are no-ops on them) instead
  of a heap allocation per mention, and string interpolation folds its pieces into one
  n-ary concatenation — one size pass, one allocation, one copy per piece — instead of a
  left fold that allocated at every step.
- String hashing reads words at a time (FNV-1a lanes over `u32` halves plus a murmur3
  `fmix32` finalizer) instead of byte at a time. The hash value changes; nothing
  persists across compilations and every table in a module hashes through the same
  function.
- `Map` and `Set` lookups go through a real hash table (FNV-1a hashing over open
  addressing) instead of the earlier linear scan.
- Float formatting produces the shortest decimal that round-trips and never uses an
  exponent: `1.0` prints as `1`, `3.5` as `3.5`, and `1e21` spells out every digit.
- `rho build` creates the directory of its output path, and reports an output it cannot
  write as a single error line.
- `rho fmt` reports syntax errors instead of silently leaving the file as it was.
- `rho run --wasmtime` executes the module as a WASI command through a generated `_start`
  export; both run paths relay `main()`'s return as the process exit status (i64 results
  wrap to i32, truncated to 0..255), instead of wasmtime's experimental `--invoke` that
  always exited 0. Wasmtime itself refuses to relay statuses of 126..255, so those runs
  end in its error rather than in a status.

### Fixed

- `rho fmt` dropped every comment when it rewrote a file. It now keeps comments, and
  leaves a file untouched when it cannot place a comment without moving it.
- `import` declarations were parsed and then silently ignored. The checker now rejects
  them with a message.
- `rho run --wasmtime` left its temporary module behind in the system's temporary folder
  on every run. It is removed now, on every exit path.
- Map and Set lookups (`map_get`, `map_has`, `set_has`) leaked one heap reference per
  lookup by never releasing the key they inspected. Programs end with zero live objects
  again.
- A `while` loop in a function returning `unit` mis-balanced reference counts across
  iterations. The inserted counting is balanced, and the static balance verifier accepts
  such functions again.
- A `0byte` literal failed to lex: the `0b` was read as a binary-literal prefix. `0byte`
  now lexes as the byte zero with its suffix.
- Integer literals with a type suffix were not range-checked against it. Out-of-range
  literals such as `256byte` or `9_223_372_036_854_775_808i64` are compile errors now.
- The CLI silently ignored misspelled or unknown flags (e.g. `rho build --out`); every
  command now rejects them, naming the accepted flags.
- An i64 `main()`'s return value was dropped from the Node.js exit status.
- The VS Code extension's "Restart Language Server" command broke the new session: the
  old server's exit event arrived after the restart and discarded it.
- String interpolation ended its body at the first `}` instead of the matching one, so
  `"x=${ {5} }"` cut the expression mid-block and the parser failed at EOF. Braces are
  depth-counted now, and braces inside nested string/character literals and comments
  never count: block, `if`, `match` and struct-literal bodies interpolate whole.
- A numeric suffix after a hex literal mis-lexed: `0xFFbyte` failed with the nonsense
  diagnostic "unknown numeric literal suffix 'yte'", and `0xFFf64`/`0xFFf32` silently
  lexed as plain hex integers (0xFFf64 became 1048420). A whole-word suffix now ends
  the hex digit run — `0xFFbyte` is 255, `0xFFf64` is 255.0 — while `0xffbeef`,
  `0xFFb8` and `0xFFb` stay plain hex.
- Deeply nested source overflowed the parser's JavaScript stack, so `rho check`, `rho
  run` and `rho fmt` died with a raw `RangeError: Maximum call stack size exceeded`
  instead of a diagnostic. The parser now enforces a nesting-depth limit and reports
  deep constructs as a normal compile error.
- The language server exited on a pathological `textDocument/didOpen` or `didChange`:
  notification handling was unguarded, so one hostile file killed the process. Errors
  from notifications are now reported to the client (`window/logMessage`) and the server
  keeps serving, matching the request path's behavior.

### Known limitations

See [README, Status](README.md#status). In short: guards,
range patterns and float literals never satisfy exhaustiveness; there is no dynamic
dispatch (trait impls and bounds resolve entirely at compile time), no tuples or
operator overloading, and `for` covers ranges, arrays, sets and bytes only (a `Map`
iterates through `keys()`/`values()`).
