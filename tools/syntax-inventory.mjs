/**
 * The syntax index's inventory — the one table of the language's constructs,
 * read by two consumers:
 *
 * - `tools/syntax-index.test.mjs` compiles and runs every file and holds the
 *   keywords against the prose that documents them;
 * - the site build (`packages/site/prepare.mjs`) generates the cheat sheet's
 *   syntax section from it, and `tools/gen-syntax-reference.mjs` generates
 *   `spec/reference/syntax.md` — one row per entry, grouped — so a construct
 *   that joins the language and the inventory cannot miss either surface:
 *   the row exists by construction, and an entry without `spellings` fails
 *   here.
 *
 * Every entry:
 * - `file` — the tests/syntax program that compiles and runs the construct;
 * - `group` — the cheat sheet section the row renders under (SYNTAX_GROUPS
 *   below, in that order);
 * - `spellings` — the code shapes the cheat sheet row shows, as written in
 *   the construct's own tests (the cheat sheet's display column);
 * - `spec` — keywords that must appear in spec/*.md (the first is primary:
 *   it must appear in the file's `// title:` line);
 * - `readme` — keywords that must appear in README.md (empty when the
 *   construct is not showcased there);
 * - `sections` — the reference `###` headings (spec/reference/*.md) the
 *   file covers.
 */
export const SYNTAX_INVENTORY = [
  // --- bindings -----------------------------------------------------------
  {
    file: "let-bindings.rho",
    group: "bindings",
    spellings: ["let x = v", "let mut x = v"],
    spec: ["let mut", "shadows the earlier binding"],
    readme: ["let mut total"],
    sections: [],
  },
  {
    file: "compound-assign.rho",
    group: "bindings",
    spellings: ["x += v", "x -= v", "x *= v", "x /= v", "x %= v"],
    spec: ["compound assignment"],
    readme: [],
    sections: [],
  },
  {
    file: "deferred-init.rho",
    group: "bindings",
    spellings: ["let x: T;", "x = v"],
    spec: ["deferred initialization"],
    sections: [],
  },
  {
    file: "destructure-let.rho",
    group: "bindings",
    spellings: ["let (a, b) = t"],
    spec: ["let (a, b) = t"],
    sections: [],
  },
  {
    file: "functions.rho",
    group: "bindings",
    spellings: ["fn f(x: T) -> R { }"],
    spec: ["recursion", "mandatory type annotations"],
    readme: [],
    sections: [],
  },
  {
    file: "overloads.rho",
    group: "bindings",
    spellings: ["fn widen(x: i32) -> i64", "fn widen(x: i64) -> i64"],
    spec: ["overload", "overload set"],
    sections: ["Function overloads"],
  },
  {
    file: "defaults.rho",
    group: "bindings",
    spellings: ["fn pad(s: string, width: i32 = 0)"],
    spec: ["default parameter values", "= expr"],
    sections: ["Default parameter values"],
  },
  {
    file: "variadics.rho",
    group: "bindings",
    spellings: ["fn sum(rest: T...) -> T { }", "sum(1, 2, 3)", "maxOf(xs...)", "f(prefix, xs...)"],
    spec: ["variadic", "rest parameter", "zero-alloc refinement", "spreads an array or a slice"],
    readme: [],
    sections: ["Variadic functions"],
  },
  {
    file: "closures.rho",
    group: "bindings",
    spellings: ["fn(x: i32) -> i32 { x + 1 }"],
    spec: ["captures", "captures are by value", "shared cell"],
    readme: [],
    sections: ["Closures and function values"],
  },
  {
    file: "closures-light.rho",
    group: "bindings",
    spellings: ["fn(a, b) => expr"],
    spec: ["fn(a, b) => expr"],
    sections: ["Closures and function values"],
  },
  {
    file: "method-values.rho",
    group: "bindings",
    spellings: ["let step = c.bumped", "apply(Tag.Id, 8)"],
    spec: ["method value", "bare function name"],
    sections: ["Closures and function values"],
  },
  {
    file: "const.rho",
    group: "bindings",
    spellings: ["const NAME: T = EXPR"],
    spec: ["const NAME: T = EXPR"],
    sections: ["Top-level constants"],
  },
  {
    file: "const-aggregates.rho",
    group: "bindings",
    spellings: ["const NAME: T = [ ... ]", "const NAME: T = N * 2"],
    spec: ["constant expression", "aggregate constant"],
    sections: ["Top-level constants"],
  },
  {
    file: "comptime-constants.rho",
    group: "bindings",
    spellings: ["const NAME: T = comptime f(args)"],
    spec: ["comptime", "compile-time evaluation"],
    sections: ["Top-level constants"],
  },

  // --- flow ---------------------------------------------------------------
  {
    file: "if-else.rho",
    group: "flow",
    spellings: ["if c { } else if c2 { } else { }"],
    spec: ["else if"],
    readme: ["fib(n - 1) + fib(n - 2)"],
    sections: [],
  },
  {
    file: "while.rho",
    group: "flow",
    spellings: ["while c { }", "break", "continue"],
    spec: ["break", "continue"],
    sections: [],
  },
  {
    file: "for-ranges.rho",
    group: "flow",
    spellings: ["for x in a..b", "for x in a..=b"],
    spec: ["a..b", "for x in a..b", "exact at the top of `i64`"],
    readme: [],
    sections: [],
  },
  {
    file: "range-values.rho",
    group: "flow",
    spellings: ["0..5", "0..=5", "r.step(2)", "r.rev()", "r.len()", "xs[r]", "g[0..2]", "g[0..4, 0..3]"],
    spec: ["range value", "sizeOf(Range) == 16", "positive twin", "resolvable without an import"],
    readme: [],
    sections: ["Ranges"],
  },
  {
    file: "for-collections.rho",
    group: "flow",
    spellings: ["for x in xs", "for (k, v) in map"],
    spec: ["map pairs", "for (k, v) in map", "walks the table's own slots", "decoded IN PLACE"],
    readme: ["for c in readings"],
    sections: [],
  },
  {
    file: "for-index.rho",
    group: "flow",
    spellings: ["for i, v in items"],
    spec: ["for i, v in items"],
    sections: [],
  },
  {
    file: "for-zip.rho",
    group: "flow",
    spellings: ["for a, b in xs, ys"],
    spec: ["zip form", "for a, b in xs, ys", "position-wise"],
    sections: [],
  },
  {
    file: "for-iterators.rho",
    group: "flow",
    spellings: ["for v in it"],
    spec: ["for over an iterator", "iterator trait", "pulls one value at a time"],
    sections: [],
  },
  {
    file: "loop.rho",
    group: "flow",
    spellings: ["loop { break v }"],
    spec: ["break value", "divergence typing"],
    sections: ["`loop`"],
  },
  {
    file: "loop-labels.rho",
    group: "flow",
    spellings: ["outer: for row in 0..4", "continue outer"],
    spec: ["loop labels"],
    sections: [],
  },
  {
    file: "defer.rho",
    group: "flow",
    spellings: ["defer f();", "defer x = v;"],
    spec: ["defer", "deferred action", "run last-registered first", "evaluate at the defer"],
    readme: [],
    sections: ["Deferred actions: `defer`"],
  },
  {
    file: "match.rho",
    group: "flow",
    spellings: ["match v { pat => body }", "pat if cond => body"],
    spec: ["pattern", "pat if cond => body", "exhaustiveness"],
    readme: ["match average(feed)"],
    sections: ["`match`"],
  },
  {
    file: "pattern-at-binding.rho",
    group: "flow",
    spellings: ["pat @ sub", "Opt.Some(v @ 1..=9)"],
    spec: ["at-binding", "pat @ sub", "binds the whole matched value"],
    sections: ["`match`"],
  },
  {
    file: "slice-patterns.rho",
    group: "flow",
    spellings: ["[a, b, ..rest]", "[a, ..tail]", "[a, b, ..]"],
    spec: ["slice pattern", "[a, b, ..rest]", "at least it with one"],
    sections: ["`match`"],
  },
  {
    file: "if-let.rho",
    group: "flow",
    spellings: ["if let pat = expr { }"],
    spec: ["if let", "`if let` and `while let`"],
    readme: ["if let"],
    sections: ["`if let` and `while let`"],
  },
  {
    file: "while-let.rho",
    group: "flow",
    spellings: ["while let pat = expr { }"],
    spec: ["while let"],
    readme: ["while let"],
    sections: ["`if let` and `while let`"],
  },
  {
    file: "let-else.rho",
    group: "flow",
    spellings: ["let pat = expr else { }"],
    spec: ["let ... else"],
    readme: ["let ... else"],
    sections: ["`let ... else`"],
  },
  {
    file: "operators.rho",
    group: "flow",
    spellings: ["a && b", "a || b", "!a", "-7 / 2"],
    spec: ["short-circuit", "-7 / 2 is -3"],
    sections: ["Operators and precedence"],
  },

  // --- types --------------------------------------------------------------
  {
    file: "int-literals.rho",
    group: "types",
    spellings: ["0xFF", "8_000_000", "-9223372036854775808i64"],
    spec: ["signed ranges", "0xFFbyte", "-9223372036854775808i64"],
    readme: [],
    sections: ["Primitive types"],
  },
  {
    file: "primitive-types.rho",
    group: "types",
    spellings: ["i32", "i64", "f32", "f64", "bool", "char", "string", "unit"],
    spec: ["unit"],
    sections: ["Primitive types"],
  },
  {
    file: "byte-type.rho",
    group: "types",
    spellings: ["byte", "b & 0xFF"],
    spec: ["byte", "masked to the low"],
    sections: ["Primitive types"],
  },
  {
    file: "floats.rho",
    group: "types",
    spellings: ["x.nearest()", "x.copysign(y)"],
    spec: ["nearest()", "copysign(y)", "zeros order by sign"],
    readme: [],
    sections: ["Primitive types"],
  },
  {
    file: "float-bits.rho",
    group: "types",
    spellings: ["x.toBits()", "f64.fromBits(b)"],
    spec: ["toBits()", "f64.fromBits(b)"],
    readme: [],
    sections: ["Primitive types"],
  },
  {
    file: "packed-structs.rho",
    group: "types",
    spellings: [
      "#[repr(packed)] struct Vertex { x: f32, y: f32, u: u16, v: u16 }",
      "sizeOf(Vertex)",
      'offsetOf(Vertex, "u")',
      "Hdr.view(hdr, 0)",
      "f16.fromF32(1.5)",
      "f16.fromF32(0.5).toBits()",
      "bf16.fromBits(0xC000)",
    ],
    spec: [
      "packed structs",
      "#[repr(packed)]",
      "sizeOf",
      'offsetOf(Vertex, "u")',
      "zero-copy view",
      "zero-copy views",
      "storage-only scalar types",
    ],
    readme: [],
    sections: ["Packed structs: `#[repr(packed)]`, their zero-copy views, and the 16-bit float storage types"],
  },
  {
    file: "casts.rho",
    group: "types",
    spellings: ["expr as Type"],
    spec: ["expr as Type", "truncate, saturate"],
    readme: ["as f64"],
    sections: ["Casts: `expr as Type`"],
  },
  {
    file: "v128.rho",
    group: "types",
    spellings: ["V128", "f32x4Splat", "f32x4ExtractLane"],
    spec: ["SIMD", "f32x4Splat", "f32x4ExtractLane"],
    sections: ["SIMD vectors: the lane-typed families"],
  },
  {
    file: "tuples.rho",
    group: "types",
    spellings: ["(3, \"wasm\")", "t.0", "t.1.0"],
    spec: ["tuples", "t.1.0", "no single-element tuples"],
    readme: [],
    sections: ["Composite types"],
  },
  {
    file: "value-struct.rho",
    group: "types",
    spellings: ["value struct Vec2 { x: f64, y: f64 }"],
    spec: ["value struct"],
    // No readme marker: the readme16 rewrite cut the README to 353 lines
    // and value struct left its prose with the other constructs the docs
    // hub and the generated cheat sheet now carry.
    readme: [],
    sections: ["Value types: `value struct`"],
  },
  {
    file: "fixed-arrays.rho",
    group: "types",
    spellings: ["[f64; 16]", "[0.0; 16]"],
    spec: ["[T; N]", "compile-time integer literal"],
    readme: ["[T; N]"],
    sections: ["Fixed-size arrays: `[T; N]`"],
  },
  {
    file: "slices.rho",
    group: "types",
    spellings: ["xs[start..end]", "Slice[T]"],
    spec: ["slice", "Slice[T]", "xs[start..end]"],
    readme: [],
    sections: ["Slices"],
  },
  {
    file: "slice-field-paths.rho",
    group: "types",
    spellings: ["img.data[0..3]"],
    spec: ["paths", "field-path", "freeze"],
    sections: ["Slices"],
  },

  // --- composite ----------------------------------------------------------
  {
    file: "structs.rho",
    group: "composite",
    spellings: ["struct Name { field: T }", "Name { field: v }"],
    spec: ["structs", "struct Name { field: T }", "struct Name[T]"],
    readme: [],
    sections: ["Composite types"],
  },
  {
    file: "struct-update.rho",
    group: "composite",
    spellings: ["Point { x: 1, ..base }"],
    spec: ["..base", "pun"],
    readme: [],
    sections: ["Composite types"],
  },
  {
    file: "enums.rho",
    group: "composite",
    spellings: ["enum Tree[T]", "Tree.Fork(left, value, right)"],
    spec: ["enums", "enum Tree[T]", "recursive"],
    readme: [],
    sections: ["Composite types"],
  },
  {
    file: "traits.rho",
    group: "composite",
    spellings: ["trait Shape { fn area(self) -> f64; }", "impl Shape for Circle"],
    spec: ["traits", "impl Name for Type", "devirtualizes"],
    readme: [],
    sections: ["Composite types"],
  },
  {
    file: "trait-bounds.rho",
    group: "composite",
    spellings: ["fn draw[T: Shape](x: T)", "struct Box[T: Draw]"],
    spec: ["trait bounds", "fn draw[T: Shape](x: T)", "struct Box[T: Draw]"],
    readme: [],
    sections: ["Composite types"],
  },
  {
    file: "associated-types.rho",
    group: "composite",
    spellings: [
      "trait Iter { type Item; }",
      "impl Iter for Counter { type Item = i32; }",
      "const CAP: i32 = 4;",
      "fn drive[T: Iter[Item = i32]](it: T)",
      "let mut p: T.Page",
      "[f32; T.CAP]",
    ],
    spec: ["associated types", "associated const", "binds each member", "the projection resolves per instantiation"],
    readme: [],
    sections: ["Associated types and consts"],
  },
  {
    file: "dyn-trait.rho",
    group: "composite",
    spellings: ["dyn Shape", "Array[dyn Shape]", "c: Circle => {"],
    spec: ["dyn Trait", "downcasting", "vtable", "the downcast match"],
    readme: [],
    sections: ["Dynamic dispatch: `dyn Trait`"],
  },
  {
    file: "trait-super.rho",
    group: "composite",
    spellings: ["trait Shape: Described", "shape as dyn Described"],
    spec: ["supertrait", "trait Shape: Described", "upcasts"],
    readme: [],
    sections: ["Supertraits"],
  },
  {
    file: "trait-defaults.rho",
    group: "composite",
    spellings: [
      "fn doubled(self) -> i32 {",
      "fn wrap(self) -> Self;",
      "fn toStr(self, v: i32) -> string {",
      "fmt.i32(v, self.spec())",
    ],
    spec: ["default method body", "the impls inherit", "boxes the answer"],
    readme: [],
    sections: ["Default method bodies"],
  },
  {
    file: "operator-overload.rho",
    group: "composite",
    spellings: ["impl Add for Vec2", "fn cmp(self, other: T) -> i32"],
    spec: ["operator overloading", "impl Add for Vec2", "cmp(self, other: T) -> i32"],
    readme: [],
    sections: ["Operator overloading"],
  },
  {
    file: "clone-deep-copy.rho",
    group: "composite",
    spellings: ["x.clone()", "impl Clone for T"],
    spec: ["the deep copy", "impl Clone for T", "shares no heap object"],
    readme: [],
    sections: ["The deep copy: `x.clone()`"],
  },
  {
    file: "generics.rho",
    group: "composite",
    spellings: ["fn id[T](x: T) -> T", "impl Name[T] { }"],
    spec: ["generics", "fn id[T](x: T) -> T", "impl Name[T] { ... }", "monomorphic self-recursion"],
    readme: ["generic types and functions"],
    sections: ["Generics", "Composite types"],
  },
  {
    file: "generics-call-type-args.rho",
    group: "composite",
    spellings: ["id[i32](5)", "Map.new[string, i32]()"],
    spec: ["id[i32](5)", "Map.new[string, i32]()", "Result.Err[i32, string](e)"],
    readme: [],
    sections: ["Generics"],
  },
  {
    file: "projection-params.rho",
    group: "composite",
    spellings: ["struct Row[T: Cell] { data: Array[T.Store] }", "struct Tagged[T, phantom M] { }"],
    spec: ["projection parameters", "phantom parameter", "Array[T.Store]"],
    readme: [],
    sections: ["Generics", "Projection parameters and phantom parameters"],
  },
  {
    file: "impl-bounds.rho",
    group: "composite",
    spellings: ["impl[T: Fold] Grid[T] { }", "impl[T: Fold] Wrap for Box[T] { }"],
    spec: ["impl block bounds", "impl[T: Dtype] NdArray[T]", "bounds never specialize"],
    readme: [],
    sections: ["Generics", "Impl block bounds"],
  },
  {
    file: "receiverless-members.rho",
    group: "composite",
    spellings: ["trait Numeric { fn zero() -> Self; }", "T.zero()", "T.load(buffer, i)"],
    spec: ["receiverless members", "fn zero() -> Self", "not callable on a concrete type"],
    readme: [],
    sections: ["Receiverless members", "Supertraits"],
  },
  {
    file: "operator-rhs.rho",
    group: "composite",
    spellings: ["impl[T] Mul[f64] for Arr[T] { }", "impl[T] Mul for Arr[T] { }", "impl Mul[f64] for Reg { }"],
    spec: ["operator right-hand types", "Rhs", "the right operand's type picks the binding"],
    readme: [],
    sections: ["Generics", "Operator right-hand types"],
  },
  {
    file: "const-generics.rho",
    group: "composite",
    spellings: [
      "struct Mat[const R: i32, const C: i32] { }",
      "fn sumTo[const N: i32](xs: [f64; N]) -> f64",
      "eye[3, 4]()",
      "impl Tile[8] { }",
      "ext[const N: i32] Tile[N] { }",
    ],
    spec: [
      "const generics",
      "const N: i32",
      "one compiled body per argument tuple",
      "the dimensions law: nothing solves",
      "const argument is never inferred",
      "sumTo__4096",
    ],
    readme: [],
    sections: ["Const generics"],
  },
  {
    file: "generic-methods.rho",
    group: "composite",
    spellings: ["fn project[V](self, g: (U) -> V) -> View[T, V]", "impl View[T, i32] { }", "xs.project[string](g)", "trait Make { fn make[T](self, seed: T) -> T; }", "impl Make for Widget { fn make[U](self, seed: U) -> U { } }", "let f = id[i32]"],
    spec: ["generic methods", "own type parameters", "trait requirement method may declare its own type parameters", "one impl serves every call site the signature admits", "declares the same count of its own", "most specific matching impl", "generic functions as values"],
    readme: [],
    sections: ["Methods with their own type parameters", "Impl ownership and extension methods", "Generic functions as values"],
  },
  {
    file: "ext-methods.rho",
    group: "composite",
    spellings: ["ext[T] Seq[T] { }", "ext Pt { }", "ext[T] Array[T] { }", "ext Bytes { }"],
    spec: ["extension methods", "ext[T] List[T]", "the orphan rule", "specialization belongs to the inherent impls"],
    readme: [],
    sections: ["Extension methods", "Impl ownership and extension methods"],
  },

  // --- collections ----------------------------------------------------------
  {
    file: "arrays.rho",
    group: "collections",
    spellings: ["Array.new()", "xs.push(v)", "xs.insert(at, v)", "xs.removeAt(at)"],
    spec: ["array", "insert(at, v)", "removeAt(at)", "first()/last()"],
    readme: ["Array[i32]"],
    sections: ["Built-in generic and collection types"],
  },
  {
    file: "maps.rho",
    group: "collections",
    spellings: ["Map.new()", "m.getOr(key, fallback)", "m.set(k, v)"],
    spec: ["map", "getOr(key, fallback)", "hash table (FNV-1a"],
    readme: [],
    sections: ["Built-in generic and collection types"],
  },
  {
    file: "sets.rho",
    group: "collections",
    spellings: ["Set.new()", "s.add(v)", "s.contains(v)"],
    spec: ["set", "Set[T]"],
    sections: ["Built-in generic and collection types"],
  },
  {
    file: "bytes.rho",
    group: "collections",
    spellings: ["Bytes.new()", "s.intoBytes()"],
    spec: ["growable byte buffer"],
    sections: ["Built-in generic and collection types"],
  },
  {
    file: "collection-literals.rho",
    group: "collections",
    spellings: ["[1, 2, 3]", "{k: v}", "{}"],
    spec: ["collection literals", "trailing comma", "The empty `{}` is the empty map"],
    sections: ["Collection literals and constructor sugar"],
  },
  {
    file: "constructor-sugar.rho",
    group: "collections",
    spellings: ["Array.new()", "Map.new[string, i32]()", "Bytes.new(n)"],
    spec: ["constructor sugar", "Array.new()", "Bytes.new(n)"],
    readme: [],
    sections: ["Collection literals and constructor sugar"],
  },
  {
    file: "indexing.rho",
    group: "collections",
    spellings: ["a[i]", "a[i] = v", "impl Index for Grid"],
    spec: ["a[i] = v", "index path", "impl Index for Grid", "the trapping read"],
    sections: ["Indexing sugar"],
  },
  {
    file: "index-lists.rho",
    group: "collections",
    spellings: ["a[i, j]", "a[i, j] = v", "impl Index for Grid"],
    spec: ["a[i, j]", "the ordinary overload rules", "no index array and no tuple", "naming the candidate signatures"],
    sections: ["Indexing sugar"],
  },
  {
    file: "get-unchecked.rho",
    group: "collections",
    spellings: ["xs.getUnchecked(i)"],
    spec: ["getUnchecked"],
    readme: [],
    sections: ["Indexing sugar"],
  },
  {
    file: "scalar-byte-loads.rho",
    group: "collections",
    spellings: ["b.loadI32(off)", "b.storeI32(off, v)", "b.loadI32Unchecked(k)"],
    spec: ["Typed scalar loads and stores over byte storage", "little-endian by the wasm memory law", "one wasm load or store"],
    readme: [],
    sections: ["Built-in generic and collection types"],
  },

  // --- errors ----------------------------------------------------------
  {
    file: "option-result.rho",
    group: "errors",
    spellings: ["Some(v)", "None", "Ok(v)", "Err(e)"],
    spec: ["option", "Some(T) or None", "Ok(T) or Err(E)"],
    readme: ["Result[f64, string]", "Err(\"division by zero\")"],
    sections: ["Built-in generic and collection types"],
  },
  {
    file: "option-methods.rho",
    group: "errors",
    spellings: ["o.unwrapOr(fallback)", "o.okOr(err)", "o.andThen(f)", "r.mapErr(f)"],
    spec: ["unwrapOr(fallback)", "okOr(err)", "andThen(f)", "mapErr(f)"],
    readme: [],
    sections: ["Built-in generic and collection types"],
  },
  {
    file: "question-operator.rho",
    group: "errors",
    spellings: ["parse(x)?"],
    spec: ["?", "to return the failure"],
    readme: ["`?`"],
    sections: ["Built-in generic and collection types"],
  },
  {
    file: "from-conversion.rho",
    group: "errors",
    spellings: ["impl From[E] for F", "impl TryFrom[S] for T", "s as? T"],
    spec: ["impl From", "impl From[E] for F", "impl TryFrom[S] for T", "s as? T", "Result[T, E]"],
    sections: ["Built-in generic and collection types"],
  },

  // --- strings ----------------------------------------------------------
  {
    file: "strings.rho",
    group: "strings",
    spellings: ["s.len()", "s.charsCount()", "s.charAt(i)", "s.byteAt(i)", "s.byteLen()", "s.sliceBytes(a, b)", "s.charIndexAt(b)"],
    spec: ["strings", "charsCount()", "charAt(i)", "byteAt(i)", "sliceBytes(a, b)", "charIndexAt(b)"],
    sections: ["Strings"],
  },
  {
    file: "string-escapes.rho",
    group: "strings",
    spellings: ["\"\\x41\"", "\"\\u{1F980}\""],
    spec: ["string", "\\xNN", "\\u{...}"],
    sections: ["Strings"],
  },
  {
    file: "casts-char-string.rho",
    group: "strings",
    spellings: ["c as string", "s += c"],
    spec: ["char -> string", "'x' as string", "s += c"],
    sections: ["Casts: `expr as Type`"],
  },
  {
    file: "interpolation.rho",
    group: "strings",
    spellings: ["\"${expr}\""],
    spec: ["interpolation", "${expr}", "depth-counted"],
    readme: ['println("refused: ${msg}")'],
    sections: ["Strings"],
  },
  {
    file: "format-specs.rho",
    group: "strings",
    spellings: ["\"${x:.2}\"", "\"${x:08}\"", "\"${n:,}\""],
    spec: ["format specs", "${expr:spec}", "42:08 is 00000042"],
    readme: ['"${x:.2}"'],
    sections: ["Strings"],
  },
  {
    file: "raw-strings.rho",
    group: "strings",
    spellings: ['"""…"""', '\\"""'],
    spec: ["raw string", '"""', '\\"""', "indentation whitespace", "blank line"],
    sections: ["Strings"],
  },

  // --- memory ----------------------------------------------------------
  {
    file: "mutability.rho",
    group: "memory",
    spellings: ["let mut xs", "for mut x in xs"],
    spec: ["one mutability law", "for mut", "mut xs"],
    sections: ["The one mutability law"],
  },
  {
    file: "mut-self.rho",
    group: "memory",
    spellings: ["fn bump(mut self)"],
    spec: ["mut self", "fn bump(mut self)"],
    readme: [],
    sections: ["Mutating methods: `mut self`"],
  },
  {
    file: "mut-self-places.rho",
    group: "memory",
    spellings: ["holder[1].bump()", "items.get(i).bump()", "grid.rows[r].cells[c].bump()", "fn scale(mut self)", "self = Lamp.Lit(7)", "fn stampTwice[T: Stamp](mut x: T)", "let mut d: dyn Writer = l", "let m = mc.bump"],
    spec: ["mut self", "borrowed receiver", "place"],
    sections: ["Mutating methods: `mut self`"],
  },
  {
    file: "weak.rho",
    group: "memory",
    spellings: ["Weak[T]", "weak_new(x)", "weak_upgrade(w)"],
    spec: ["Weak", "Weak[T]", "upgrade"],
    readme: ["Weak[T]"],
    sections: ["Composite types"],
  },
  {
    file: "drop.rho",
    group: "memory",
    spellings: ["impl Drop for S", "fn drop(mut self)"],
    spec: ["impl Drop for S", "fn drop(mut self)", "strong count reaches zero", "before the memory returns to the free list", "reverse declaration order"],
    readme: [],
    sections: ["The drop hook: `impl Drop`"],
  },
  {
    file: "inline-enums.rho",
    group: "composite",
    spellings: ["enum E { A, B(i32) }", "match e { E.A(v) => ... }"],
    spec: ["inline enums", "two-layout law", "inline enum"],
    readme: [],
    sections: ["Inline enums: the two-layout law"],
  },

  // --- modules ----------------------------------------------------------
  {
    file: "imports.rho",
    group: "modules",
    spellings: ["import \"vector\";", "import \"x\" as y;"],
    spec: ["imports", "method-call sugar", "circular import"],
    readme: [],
    sections: ["Imports and multi-file programs"],
  },
  {
    file: "imports-std.rho",
    group: "modules",
    spellings: ["import \"std/json\";"],
    spec: ["std", "import \"std/json\";"],
    readme: [],
    sections: ["Imports and multi-file programs"],
  },
  {
    file: "pub.rho",
    group: "modules",
    spellings: ["pub fn f()", "pub struct S"],
    spec: ["pub", "pub fn"],
    sections: [],
  },
  {
    file: "cfg-target.rho",
    group: "modules",
    spellings: ["#[cfg(target(node))]", "#[cfg(not(target(node)))]"],
    spec: ["conditional compilation", "cfg(target(node))", "[host] target"],
    readme: [],
    sections: ["Conditional compilation"],
  },

  // --- printing ----------------------------------------------------------
  {
    file: "printing.rho",
    group: "printing",
    spellings: ["print(x)", "println(x)", "eprintln(x)"],
    spec: ["eprintln"],
    readme: [],
    sections: ["Printing"],
  },
  {
    file: "show-trait.rho",
    group: "printing",
    spellings: ["trait Show { fn show(self) -> string; }"],
    spec: ["show", "trait Show { fn show(self) -> string; }"],
    readme: ["Show"],
    sections: ["Printing"],
  },
];

/**
 * The cheat sheet's syntax groups, in display order. `key` is the copy key
 * the site's copy layer carries (English and Chinese), so the generated
 * group headers switch languages with the page.
 */
export const SYNTAX_GROUPS = [
  { id: "bindings", key: "cheat.group.bindings" },
  { id: "flow", key: "cheat.group.flow" },
  { id: "types", key: "cheat.group.types" },
  { id: "composite", key: "cheat.group.composite" },
  { id: "collections", key: "cheat.group.collections" },
  { id: "errors", key: "cheat.group.errors" },
  { id: "strings", key: "cheat.group.strings" },
  { id: "memory", key: "cheat.group.memory" },
  { id: "modules", key: "cheat.group.modules" },
  { id: "printing", key: "cheat.group.printing" },
];

/** Every inventory entry's group is a registered group, and spellings exist. */
export function validateInventory() {
  const errors = [];
  const groups = new Set(SYNTAX_GROUPS.map((group) => group.id));
  const files = new Set();
  for (const entry of SYNTAX_INVENTORY) {
    if (!groups.has(entry.group)) {
      errors.push(`${entry.file}: group '${entry.group}' is not a registered SYNTAX_GROUPS id`);
    }
    const spellings = entry.spellings ?? [];
    if (spellings.length === 0 || spellings.some((s) => s.trim() === "")) {
      errors.push(`${entry.file}: every inventory entry carries at least one non-empty spelling`);
    }
    if (files.has(entry.file)) {
      errors.push(`${entry.file}: two inventory entries name the same file`);
    }
    files.add(entry.file);
  }
  return errors;
}
