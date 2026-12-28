/**
 * Tree-sitter grammar for the rho programming language.
 *
 * The grammar tracks the compiler's surface (`packages/compiler/src/lexer.ts`
 * and `parser.ts`) closely enough that every `examples/*.rho`, `std/*.rho`
 * and `tests/syntax/*.rho` file parses with zero ERROR/MISSING nodes. The
 * lockstep test (`lockstep.test.mjs`) holds that promise.
 *
 * Notes on fidelity:
 * - Paths: `.` is the one path separator in every position. Type and
 *   pattern positions continue a name on `.` (`_path_type`), and expression
 *   chains ride the field-expression tower (`json.parse(...)`); the legacy
 *   `::` spelling is refused by the lexer (E0010) and has no token here.
 * - String interpolations `"${expr}"` are real structure: the body parses as
 *   an expression (braces inside ride the block rules) and the compile-time
 *   format spec `"${x:.2}"` is a separate token so highlight queries can
 *   style it. The external scanner supplies string/bytes content runs and
 *   nested block comments; everything else is table-driven.
 * - Control-flow keywords that rho spells contextually (`value`, `in`,
 *   `self`) are anonymous tokens valid only in their positions; everywhere
 *   else they are ordinary identifiers, exactly like rho's lexer.
 */

const PREC = {
  RANGE: 0,
  OR: 1,
  AND: 2,
  EQUALITY: 3,
  COMPARISON: 4,
  BIT_OR: 5,
  BIT_XOR: 6,
  BIT_AND: 7,
  SHIFT: 8,
  ADD: 9,
  MUL: 10,
  CAST: 11,
  UNARY: 12,
  CALL: 13,
  INDEX: 14,
  FIELD: 15,
  POSTFIX: 16,
};

/**
 * `rule (, rule)* (,)?` — a comma-separated list with an optional trailing
 * comma, the shape every braced rho body uses.
 */
function commaSepTrailing1(rule) {
  return seq(rule, repeat(seq(",", rule)), optional(","));
}

/** `rule (, rule)*` — a comma-separated list without a trailing comma. */
function commaSep1(rule) {
  return seq(rule, repeat(seq(",", rule)));
}

/** One comma-separated element or nothing at all (the empty `{}` bodies). */
function optionalCommaSepTrailing1(rule) {
  return optional(commaSepTrailing1(rule));
}

module.exports = grammar({
  name: "rho",

  externals: ($) => [$._string_content, $._bytes_content, $._raw_string_content, $._block_comment],

  extras: ($) => [/\s/, $.line_comment, $.doc_comment, $._block_comment],

  word: ($) => $.identifier,

  supertypes: ($) => [$._expression, $._type_expression, $._pattern, $._statement],

  conflicts: ($) => [
    // `Pair[i32] { ... }` — a generic struct literal's bracketed type
    // arguments vs. an index on the same name. GLR keeps both alive and the
    // following token (`{` vs. anything else) decides.
    [$._simple_expression, $.struct_literal],
    // `(A, B)` vs. `(A, B) -> R` — a tuple type and a function type share
    // their whole prefix; the arrow decides.
    [$.function_type_expression, $.tuple_type_expression],
    // A named type can stop at its name or keep consuming `[T]` arguments;
    // GLR holds both until the tokens decide.
    [$.named_type_expression],
    // A dotted type path can stop at a name or keep consuming segments —
    // `x as mod.T` casts to the whole dotted name (rho's type parser is
    // greedy; touching the cast result needs parentheses), while inside
    // brackets the segment after the dot may belong to an index operand or
    // a qualified expression instead. GLR holds the fork; the tokens decide.
    [$._path_type],
    // Inside an index bracket the same `identifier .` step is a type path's
    // continuation, a field tower on the index operand, or the head of a
    // module-qualified struct literal. GLR holds all three.
    [$._path_type, $._simple_expression, $.qualified_path],
    // Inside brackets the same family forks again: `identifier [` is a type
    // argument list, an index, or a generic struct literal's head.
    [$._path_type, $._simple_expression, $.struct_literal],
    // A single name inside brackets is a type argument or an index operand.
    [$._path_type, $._simple_expression],
    // `()` is both the unit type (in a type argument) and the unit
    // expression (an index); context resolves once the tokens move on.
    [$.unit_type_expression, $.unit_expression],
    // `xs[mod.Item[i32]]` — a dotted path inside brackets is a type argument
    // or a qualified expression.
    [$._path_type, $.qualified_path],
    // `pat => return` — the identifier after `return` is its value, or the
    // next arm's pattern; the comma or `=>` decides.
    [$.return_arm_body],
    // `fn(x) => a..b` — a closure body that IS a range: after the body's
    // expression the `..` either extends that expression into a range
    // (the closure body's own reading) or ends the closure and starts a
    // range outside it. GLR holds both; the `..` continues inside the
    // body because the closure rule expects nothing after its expression.
    [$.range_expression, $.closure_expression],
    // `vector.Point { ... }` — a dotted chain before a brace is a
    // module-qualified struct literal's name or a field-expression tower
    // (a match scrutinee, an ordinary value). GLR keeps both alive and the
    // tokens after the chain decide.
    [$.qualified_path, $._simple_expression],
    // Inside the const-generics' slots (`Mat[R, C]`, `[f64; SIZE * 2]`)
    // the same `identifier .` step is the associated-length projection, a
    // field tower on the expression, or a module-qualified path. GLR
    // holds the fork; the tokens decide.
    [$.associated_length, $._simple_expression, $.qualified_path],
    // The const generics' slots — the type-argument list, the fixed
    // array's length, the repeat literal's count — fork the same
    // `identifier`-shaped token between a type path, an expression's
    // part, a length/count literal, and the slot itself; GLR holds the
    // forks and the enclosing shape decides.
    [$.fixed_array_type_expression, $._simple_expression],
    [$.array_literal, $._simple_expression],
    // A comma list inside brackets is both the index list (`a[i, j]`) and
    // the type-argument list (`f[T, U]`) — GLR holds both alive, and the
    // call's `(` after the `]` decides (the typed call's dynamic
    // precedence is the compiler's own typed-call gate's precedence: a
    // list that spells entries and sits before `(` reads as type
    // arguments; without the `(` the index list stands).
    [$.type_arguments, $.index_expression],
  ],

  rules: {
    // The file's `#![...]` attributes ride before the first item (today
    // exactly the module-level contract `#![requires(name)]`); every item
    // may carry `#[...]` attributes above it. The grammar accepts the two
    // SHAPES — `#[ word(...) ]` and its `#![ ... ]` twin — without naming
    // the words: which words exist is the real parser's pointed-refusal law
    // (an unknown attribute or capability name is E0100 there), and naming
    // them here would mint keyword tokens that steal ordinary identifiers
    // (`not`, `requires` as call names) from every other rule.
    source_file: ($) => seq(repeat($.attribute_inner), repeat($._item)),

    // rho identifiers are ASCII: a letter or underscore, then letters,
    // digits and underscores. This is also the grammar's `word`, from which
    // the keyword lexing derives its tokens.
    identifier: ($) => /[A-Za-z_][A-Za-z0-9_]*/,

    // ---- Items ------------------------------------------------------------

    _item: ($) => seq(repeat($.attribute), $._item_body),

    _item_body: ($) =>
      choice(
        $.import_declaration,
        $.constant_declaration,
        $.extern_declaration,
        $.function_declaration,
        $.struct_declaration,
        $.enum_declaration,
        $.trait_declaration,
        $.impl_declaration,
        $.ext_declaration,
      ),

    // `#[cfg(simd)]`, `#[cfg(not(simd))]`, `#[requires(threads)]` — the
    // attribute word and its parenthesized predicate, the parenthesized
    // part itself optional beside the bare marks (`#[real_time]`). A
    // hyphenated capability name (`relaxed-simd`) reads as one name:
    // identifiers carry no `-` anywhere else, so the join is unambiguous.
    attribute: ($) =>
      seq(
        "#",
        "[",
        field("word", $.identifier),
        optional(seq("(", optional(field("predicate", $.attribute_predicate)), ")")),
        "]",
      ),

    // The predicate shapes: a capability name (`simd`), one nested word
    // (`not(simd)`, `target(browser)`), and the doubly-nested target
    // selection under the negation (`not(target(browser))`). The words stay
    // anonymous identifiers — which words exist is the real parser's
    // pointed-refusal law (an unknown name is E0100 there).
    attribute_predicate: ($) =>
      choice(
        $.attribute_name,
        seq($.identifier, "(", field("name", $.attribute_predicate_inner), ")"),
      ),

    attribute_predicate_inner: ($) =>
      choice($.attribute_name, seq($.identifier, "(", field("name", $.attribute_name), ")")),

    attribute_name: ($) => seq($.identifier, repeat(seq("-", $.identifier))),

    attribute_inner: ($) =>
      seq(
        "#!",
        "[",
        field("word", $.identifier),
        "(",
        field("name", $.attribute_name),
        ")",
        "]",
      ),

    import_declaration: ($) =>
      seq(
        "import",
        field("path", $.string_literal),
        optional(seq("as", field("alias", $.identifier))),
        ";",
      ),

    constant_declaration: ($) =>
      seq(
        optional("pub"),
        "const",
        field("name", $.identifier),
        ":",
        field("type", $._type_expression),
        "=",
        field("value", $._const_literal),
        ";",
      ),

    _const_literal: ($) =>
      choice(
        // The signed scalar spellings take the const-literal parse over the
        // unary-minus expression path (a leading `-` on a number literal is
        // the literal; `-N` over a constant name rides the expression rule).
        prec(1, seq(optional("-"), $.integer_literal)),
        prec(1, seq(optional("-"), $.float_literal)),
        $.string_literal,
        $.raw_string_literal,
        $.bytes_literal,
        $.char_literal,
        $.boolean_literal,
        // The opt-in compile-time evaluation prefix: `const T: T2 =
        // comptime f(args);`. The real parser accepts `comptime` before any
        // prefix expression and the checker confines the form to a whole
        // constant initializer wrapping one call; the grammar parses the
        // written shape (the prefix over a call), which is the only one
        // valid modules spell.
        $.comptime_expression,
        $._const_value_expression,
      ),

    comptime_expression: ($) =>
      prec.right(
        PREC.UNARY,
        seq("comptime", field("expression", $._simple_expression)),
      ),

    // The aggregate-constant families: an array, struct, enum-variant or
    // tuple literal (nested — the members are full expressions), a bare
    // constant reference, and the constant-expression forms (unary minus,
    // the arithmetic/bitwise operators, a numeric cast). The checker holds
    // the initializer to the compile-time law; the grammar only needs to
    // parse what valid modules write.
    _const_value_expression: ($) =>
      choice(
        $.identifier,
        $.array_literal,
        $.struct_literal,
        $.tuple_expression,
        $.call_expression,
        $.unary_expression,
        $.binary_expression,
        $.cast_expression,
      ),

    extern_declaration: ($) =>
      choice(
        seq(
          optional("pub"),
          "extern",
          field("module", $.string_literal),
          // The contextual marks, in the canonical order the formatter
          // prints (throws, optional, async — the parser takes them in
          // either order; the grammar spells the canonical one).
          optional("throws"),
          optional("optional"),
          optional("async"),
          "fn",
          field("name", $.identifier),
          optional($.type_parameters),
          $.parameter_list,
          optional(seq("->", field("return_type", $._type_expression))),
          ";",
        ),
        // The opaque-reference handle forms (`extern "ns" type Name;` /
        // `extern "ns" class Name { members }`): the contextual type/class
        // word right after the module string picks them — the marks do not
        // precede either form.
        seq(
          optional("pub"),
          "extern",
          field("module", $.string_literal),
          "type",
          field("name", $.identifier),
          ";",
        ),
        seq(
          optional("pub"),
          "extern",
          field("module", $.string_literal),
          "class",
          field("name", $.identifier),
          "{",
          repeat($.extern_type_member),
          "}",
        ),
      ),

    // One extern class member: the constructor, the static, the method
    // (the receiver spelled `self` first), or the accessors — each ends at
    // `;`, none carries a rho body.
    extern_type_member: ($) =>
      choice(
        seq(
          "fn",
          field("name", $.identifier),
          $.parameter_list,
          optional(seq("->", field("return_type", $._type_expression))),
          ";",
        ),
        seq("new", $.parameter_list, ";"),
        seq(
          "static",
          "fn",
          field("name", $.identifier),
          $.parameter_list,
          optional(seq("->", field("return_type", $._type_expression))),
          ";",
        ),
        seq(
          "get",
          field("name", $.identifier),
          "(",
          ")",
          optional(seq("->", field("return_type", $._type_expression))),
          ";",
        ),
        seq("set", field("name", $.identifier), $.parameter_list, ";"),
      ),

    function_declaration: ($) =>
      seq(
        optional("pub"),
        // The async mark: `async fn` / `pub async fn` — the state machine
        // declaration the await surface spells.
        optional("async"),
        "fn",
        field("name", $.identifier),
        optional($.type_parameters),
        $.parameter_list,
        optional(seq("->", field("return_type", $._type_expression))),
        field("body", $.block),
      ),

    struct_declaration: ($) =>
      seq(
        optional("pub"),
        // The contextual `value` modifier (`value struct Name { ... }`).
        optional("value"),
        "struct",
        field("name", $.identifier),
        optional($.type_parameters),
        "{",
        optionalCommaSepTrailing1($.field_declaration),
        "}",
      ),

    field_declaration: ($) =>
      seq(field("name", $.identifier), ":", field("type", $._type_expression)),

    enum_declaration: ($) =>
      seq(
        optional("pub"),
        "enum",
        field("name", $.identifier),
        optional($.type_parameters),
        "{",
        optionalCommaSepTrailing1($.enum_variant),
        "}",
      ),

    enum_variant: ($) =>
      seq(
        field("name", $.identifier),
        optional(
          seq(
            "(",
            optional(commaSep1(field("payload", $._type_expression))),
            ")",
          ),
        ),
      ),

    trait_declaration: ($) =>
      seq(
        optional("pub"),
        "trait",
        field("name", $.identifier),
        optional($.type_parameters),
        // The supertrait list: `trait Shape: Show` — the required traits,
        // comma-separated, ending at the body's `{`.
        optional(seq(":", field("supertraits", $.supertrait_list))),
        "{",
        repeat(choice($.trait_method_signature, $.associated_type, $.associated_const)),
        "}",
      ),

    supertrait_list: ($) => seq($._type_expression, repeat(seq(",", $._type_expression))),

    trait_method_signature: ($) =>
      seq(
        "fn",
        field("name", $.identifier),
        // The requirement method's own type parameters (`fn parse[T: Show](
        // self, s: string) -> T;`) — the same bracketed list a fn's or
        // struct's takes. Legality (duplicate names, const parameters,
        // bound well-formedness) is the compiler's job; the grammar parses
        // the spelling.
        optional($.type_parameters),
        $.parameter_list,
        optional(seq("->", field("return_type", $._type_expression))),
        // The default body the impls inherit; a bare `;` keeps the
        // requirement-only form.
        choice(";", field("body", $.block)),
      ),

    // An associated type a trait requires (`type Item;`) — the impls bind
    // it, the projections read the binding. A bound list after the name
    // (`type Compute: Numeric;`) constrains every binding; the shape is the
    // type parameter's bound list.
    associated_type: ($) =>
      seq("type", field("name", $.identifier), optional(seq(":", field("bounds", $.trait_bounds))), ";"),

    // An associated const a trait requires (`const CAP: i32;`) — no value
    // in the trait body; the impls set it.
    associated_const: ($) =>
      seq("const", field("name", $.identifier), ":", field("type", $._type_expression), ";"),

    // `impl Type { ... }` is an inherent impl; `impl Trait for Type { ... }`
    // implements a trait, and either side may carry type arguments
    // (`impl From[InnerErr] for OuterErr`, `impl Draw for Tag[T]`). The
    // block may bound the type's parameters first
    // (`impl[T: Dtype] NdArray[T] { ... }`) — the bracket list always
    // begins the block's own parameters, never the target.
    impl_declaration: ($) =>
      seq(
        "impl",
        optional($.type_parameters),
        choice(
          field("type", $._type_expression),
          seq(
            field("trait", $._type_expression),
            "for",
            field("type", $._type_expression),
          ),
        ),
        "{",
        repeat(choice($.method_declaration, $.associated_type_binding, $.associated_const_binding)),
        "}",
      ),

    // `ext[T] Seq[T] { ... }` — an extension block: methods added to a
    // type from any module, the block's own parameters binding the target's
    // positionally. The body carries the impl blocks' method shape.
    ext_declaration: ($) =>
      seq(
        "ext",
        optional($.type_parameters),
        field("type", $._type_expression),
        "{",
        repeat($.method_declaration),
        "}",
      ),

    // The impl's answer to a trait's associated type (`type Item = i32;`).
    associated_type_binding: ($) =>
      seq("type", field("name", $.identifier), "=", field("type", $._type_expression), ";"),

    // The impl's answer to a trait's associated const (`const CAP: i32 = 64;`).
    associated_const_binding: ($) =>
      seq(
        "const",
        field("name", $.identifier),
        ":",
        field("type", $._type_expression),
        "=",
        field("value", $._simple_expression),
        ";",
      ),

    // An impl block's method: the same shape as a function declaration, plus
    // the `#[...]` attribute run a method may carry. (The top-level item
    // rule already prefixes its own attribute run, so reusing
    // function_declaration there would double-count — this wrapper keeps
    // the two positions' node shapes honest.)
    method_declaration: ($) => seq(repeat($.attribute), $.function_declaration),

    // ---- Types ------------------------------------------------------------

    _type_expression: ($) =>
      choice(
        $.named_type_expression,
        $.dyn_type_expression,
        $.function_type_expression,
        $.tuple_type_expression,
        $.unit_type_expression,
        $.fixed_array_type_expression,
        $.parenthesized_type_expression,
      ),

    // The type-arguments shape carries dynamic precedence, so a cast like
    // `x as Foo[i32]` reads `Foo[i32]` as the target (rho's type parser is
    // greedy); indexing the cast result needs parentheses.
    named_type_expression: ($) =>
      choice(
        prec.dynamic(
          1,
          seq(field("path", $._path_type), field("type_arguments", $.type_arguments)),
        ),
        field("path", $._path_type),
      ),

    dyn_type_expression: ($) =>
      seq("dyn", field("path", $._path_type)),

    // `(T1, T2) -> R`. The empty parameter list rides the `()` token: the
    // unit type lexes as one token and maximal munch would otherwise starve
    // the two-token spelling.
    function_type_expression: ($) =>
      seq(
        field(
          "parameters",
          choice(
            $.unit_type_expression,
            seq("(", optional(commaSep1(field("parameter", $._type_expression))), ")"),
          ),
        ),
        "->",
        field("return_type", $._type_expression),
      ),

    tuple_type_expression: ($) =>
      seq(
        "(",
        field("element", $._type_expression),
        repeat1(seq(",", field("element", $._type_expression))),
        ")",
      ),

    unit_type_expression: ($) => "()",

    fixed_array_type_expression: ($) =>
      seq(
        "[",
        field("element", $._type_expression),
        ";",
        field(
          "length",
          // The const generics' length slot: a literal, an
          // associated-const projection, or the constant-expression forms
          // (`[f64; N]`, `[f64; SIZE * 2]`) — the same shapes a const
          // item's initializer takes.
          choice($.integer_literal, $.associated_length, $._expression),
        ),
        "]",
      ),

    // The length spelled as an associated-const projection (`[f32; T.CAP]`).
    associated_length: ($) => seq($.identifier, ".", $.identifier),

    parenthesized_type_expression: ($) =>
      seq("(", field("type", $._type_expression), ")"),

    type_arguments: ($) =>
      seq(
        "[",
        commaSep1(
          field(
            "argument",
            // A slot takes a type or a constant expression — the const
            // generics' arguments (`Mat[3, 4]`, `eye[3, 4]()`, a bare
            // const parameter). The type reading keeps the higher
            // dynamic precedence: `Mat[C, R]` spells const parameters
            // that read exactly like named types.
            choice(prec.dynamic(2, $._type_expression), $._expression),
          ),
        ),
        "]",
      ),

    type_parameters: ($) =>
      seq("[", commaSep1($.type_parameter), "]"),

    type_parameter: ($) =>
      choice(
        seq(
          // The phantom marker (`struct W[T, phantom M]`): the contextual
          // word before the parameter's name, legal in a struct's or an
          // enum's list — the parser refuses it elsewhere.
          optional("phantom"),
          field("name", $.identifier),
          optional(seq(":", field("bounds", $.trait_bounds))),
        ),
        // The const generics' parameter head (`const R: i32`) — the
        // parameter declares a compile-time constant of a scalar type.
        seq(
          "const",
          field("name", $.identifier),
          ":",
          field("type", $._type_expression),
        ),
      ),

    trait_bounds: ($) =>
      seq($.bounded_path, repeat(seq("+", $.bounded_path))),

    // A bound's trait path, optionally carrying its associated-type
    // constraints (`Iter[Item = i32]`) — `Name = Type` pairs inside the
    // brackets, one per pinned member.
    bounded_path: ($) =>
      seq($._path_type, optional($.associated_constraints)),

    associated_constraints: ($) =>
      seq(
        "[",
        commaSep1(
          seq(field("member", $.identifier), "=", field("binding", $._type_expression)),
        ),
        "]",
      ),

    /**
     * A named path in a type, trait bound, impl head or variant pattern.
     * rho's type positions continue a name on `.` (`mod.Point`,
     * `ds.Format`), the same separator expression chains use; the legacy
     * `::` spelling is refused by the lexer (E0010). One flat rule with an
     * optional continuation, so a single name never forks against a path
     * that starts with it — the decision happens at the separator token.
     */
    _path_type: ($) =>
      seq($.identifier, repeat(seq(".", $.identifier))),

    // ---- Parameter lists ---------------------------------------------------

    parameter_list: ($) =>
      seq("(", optionalCommaSepTrailing1($.parameter), ")"),

    parameter: ($) =>
      seq(
        // `mut` rides the bare `self` receiver; the grammar admits it on any
        // parameter the way rho's parser does (the checker owns the law).
        optional("mut"),
        field("name", choice("self", $.identifier)),
        optional(seq(":", field("type", $._type_expression))),
        // A variadic's trailing rest: `rest: T...` — the three dots ride the
        // parameter they gather into, always last when spelled.
        optional("..."),
        optional(seq("=", field("default", $._expression))),
      ),

    // ---- Blocks and statements ----------------------------------------------

    block: ($) =>
      seq(
        "{",
        repeat(choice($._statement, $._block_like_statement)),
        optional(field("tail", $._expression)),
        "}",
      ),

    _statement: ($) =>
      choice(
        $.let_statement,
        $.assignment_statement,
        $.for_statement,
        $.while_statement,
        $.loop_statement,
        $.return_statement,
        $.break_statement,
        $.continue_statement,
        $.defer_statement,
        $.expression_statement,
      ),

    // A `break EXPR;` — the value the loop expression hands out. A lone
    // identifier between `break` and the semicolon is a label when an
    // enclosing loop carries it and otherwise the value; the grammar cannot
    // see which, so the label reading takes the precedence (the resolution
    // order the compiler's parse applies) and a value spelling still parses
    // — as a break whose tail is the identifier — with no error node.
    break_statement: ($) =>
      prec(
        1,
        seq(
          "break",
          optional(choice(field("label", $.identifier), field("value", $._expression))),
          ";",
        ),
      ),

    // `target = value;` and every compound spelling. The target is a
    // variable, a field path or an index — the same shapes rho's
    // exprToAssignTarget accepts.
    assignment_statement: ($) =>
      seq(
        field("target", choice($.identifier, $.field_expression, $.index_expression)),
        field(
          "operator",
          choice(
            "=",
            "+=",
            "-=",
            "*=",
            "/=",
            "%=",
            "&=",
            "|=",
            "^=",
            "<<=",
            ">>=",
          ),
        ),
        field("value", $._expression),
        ";",
      ),

    // A block-like expression (`if`, `match`, `loop`, `{...}`) in statement
    // position. The optional semicolon mirrors rho's ExprStmt; the lower
    // static precedence (vs. a tail expression's default) resolves the two
    // readings where both live — at a block's end the tail wins.
    _block_like_statement: ($) =>
      prec(
        -1,
        seq(
          choice($.if_expression, $.match_expression, $.loop_expression, $.block),
          optional(";"),
        ),
      ),

    // `let x = e;`, `let x: T = e;`, the destructuring spellings, the
    // deferred-init shape `let x: T;` whose write comes later, and the
    // early-exit binding `let PATTERN = e else { ... };` — the refutable
    // pattern spelling beside `if let` and `while let`. The two arms keep
    // `let_statement` as the node name the highlight queries read; the
    // checker owns which patterns are refutable, the grammar delimits the
    // token run.
    let_statement: ($) =>
      choice(
        // The plain binding wins the bare-name reading (`let identifier =`):
        // a let-else never starts with a bare binding name (the compiler
        // refuses the irrefutable pattern), so the plain arm takes the
        // precedence and the pattern arm picks up at the refutable heads.
        prec(
          1,
          seq(
            "let",
            optional("mut"),
            // The wildcard rides the plain arm: with the let-else arm live
            // at the same state, the lexer's keyword extraction would else
            // hand `let _` the `_` literal and the binding reading would
            // never parse.
            field("pattern", choice($.identifier, $.tuple_pattern, $.wildcard_pattern)),
            optional(seq(":", field("type", $._type_expression))),
            optional(seq("=", field("value", $._expression))),
            ";",
          ),
        ),
        seq(
          "let",
          optional("mut"),
          field("let_else_pattern", $._pattern),
          "=",
          field("value", $._expression),
          "else",
          field("else_block", $.block),
          ";",
        ),
      ),

    // The optional loop label: `name: while/loop/for ...` — an identifier
    // and a colon, inlined in each loop statement so the field is queryable.
    // The zip form's comma after the first iterable separates it from the
    // index form: with two sequences the header's two names are the two
    // element bindings (the compiler refuses a range side; the grammar only
    // has to delimit the token run).
    for_statement: ($) =>
      // One notch above the range seam (PREC.RANGE): after an open-ended
      // iterable (`for x in 0..`) the `{` starts the body — it never parses
      // as the range's end expression.
      prec(
        1,
        seq(
          optional(seq(field("label", $.identifier), ":")),
          "for",
          // `for mut r in rows` — the one-mutability law's writable loop header.
          optional("mut"),
          field("binding", choice($.identifier, $.tuple_pattern, $.for_binding_pair)),
          "in",
          field("iterable", $._expression),
          optional(seq(",", field("second_iterable", $._expression))),
          field("body", $.block),
        ),
      ),

    // `for i, v in xs` — the index rides before the element — and the
    // destructuring pair `for i, (k, v) in pairs`.
    for_binding_pair: ($) =>
      seq(
        field("index", $.identifier),
        ",",
        field("element", choice($.identifier, $.tuple_pattern)),
      ),

    range_expression: ($) =>
      prec.right(
        PREC.RANGE,
        seq(
          optional(field("start", $._expression)),
          choice("..", "..="),
          optional(field("end", $._expression)),
        ),
      ),

    while_statement: ($) =>
      seq(
        optional(seq(field("label", $.identifier), ":")),
        "while",
        optional(
          seq("let", field("pattern", $._pattern), "="),
        ),
        field("condition", $._expression),
        field("body", $.block),
      ),

    // The labeled statement form only (`outer: loop { ... }`): the bare
    // keyword is the loop EXPRESSION, which reaches statement position
    // through `_block_like_statement` the way `if` and `match` do.
    loop_statement: ($) =>
      seq(
        field("label", $.identifier),
        ":",
        "loop",
        field("body", $.block),
      ),

    // The loop expression: no condition, and its value is the join of its
    // break exits (`break EXPR;`). It reads in initializer, argument and
    // tail positions like `if` and `match` do.
    loop_expression: ($) =>
      seq("loop", field("body", $.block)),

    return_statement: ($) =>
      seq("return", optional(field("value", $._expression)), ";"),

    continue_statement: ($) =>
      seq("continue", optional(field("label", $.identifier)), ";"),

    // `defer <statement>;` — a call or an assignment the enclosing block
    // replays at every exit. The assignment body reuses the assignment
    // rule's target/operator/value chain (its `;` included); the call body
    // is the ordinary expression statement's chain. The checker's two-form
    // law sits above the parse exactly like the assignment target's law
    // does.
    defer_statement: ($) =>
      seq(
        "defer",
        // Both arms carry their own `;`: the assignment rule's own, and the
        // expression statement's.
        field("statement", choice($.assignment_statement, $.expression_statement)),
      ),

    expression_statement: ($) =>
      seq(field("expression", $._chained_expression), ";"),

    // ---- Expressions ---------------------------------------------------------

    _expression: ($) =>
      choice(
        $._block_like_expression,
        $._simple_expression,
        $.unary_expression,
        $.binary_expression,
        $.range_expression,
      ),

    _block_like_expression: ($) =>
      choice($.if_expression, $.match_expression, $.loop_expression, $.block),

    // Every expression that can chain through the postfix tower. Block-like
    // expressions join through `parenthesized_expression` (rho refuses a
    // postfix directly on an `if`/`match`/block value).
    _simple_expression: ($) =>
      choice(
        $.identifier,
        $.parenthesized_expression,
        $.tuple_expression,
        $.unit_expression,
        $.integer_literal,
        $.float_literal,
        $.string_literal,
        $.raw_string_literal,
        $.bytes_literal,
        $.char_literal,
        $.boolean_literal,
        $.array_literal,
        $.map_literal,
        $.set_literal,
        $.struct_literal,
        $.closure_expression,
        $.call_expression,
        $.typed_call_expression,
        $.field_expression,
        $.index_expression,
        $.slice_expression,
        $.try_expression,
        $.await_expression,
        $.cast_expression,
      ),

    // Expressions legal in statement position (block-likes reach statement
    // position through `_block_like_statement` instead, so the two never
    // produce the same token run under different node names).
    _chained_expression: ($) =>
      choice($._simple_expression, $.unary_expression, $.binary_expression),

    // Right-associative: a dangling `else` shifts into the innermost
    // pending `if` (the greedy reading the compiler's expression grammar
    // makes, and the else-if chain's own law) — the resolution the
    // `let ... else` statement's own `else` clause needs after an
    // if-expression value.
    if_expression: ($) =>
      prec.right(
        seq(
          "if",
          optional(seq("let", field("pattern", $._pattern), "=")),
          field("condition", $._expression),
          field("consequence", $.block),
          optional(
            seq(
              "else",
              field("alternative", choice($.if_expression, $.block)),
            ),
          ),
        ),
      ),

    match_expression: ($) =>
      seq(
        "match",
        field("scrutinee", $._expression),
        "{",
        repeat1(seq($.match_arm, optional(","))),
        "}",
      ),

    match_arm: ($) =>
      seq(
        field("pattern", $._pattern),
        optional(seq("if", field("guard", $._expression))),
        "=>",
        // A block-bodied arm arrives through `_expression` (block-like
        // expressions are one of its alternatives); `return` is the arm-only
        // early-exit shorthand, and anything else is an expression body.
        field("body", choice($.return_arm_body, $._expression)),
      ),

    // `pat => return EXPR,` — the early-exit shorthand.
    return_arm_body: ($) =>
      seq("return", optional(field("value", $._expression))),

    unary_expression: ($) =>
      prec.right(
        PREC.UNARY,
        seq(
          field("operator", choice("!", "-")),
          field("operand", $._expression),
        ),
      ),

    await_expression: ($) =>
      prec.right(
        PREC.UNARY,
        seq(
          "await",
          field("operand", $._expression),
        ),
      ),

    binary_expression: ($) =>
      choice(
        ...[
          ["||", PREC.OR],
          ["&&", PREC.AND],
          ["==", PREC.EQUALITY],
          ["!=", PREC.EQUALITY],
          ["<", PREC.COMPARISON],
          ["<=", PREC.COMPARISON],
          [">", PREC.COMPARISON],
          [">=", PREC.COMPARISON],
          ["|", PREC.BIT_OR],
          ["^", PREC.BIT_XOR],
          ["&", PREC.BIT_AND],
          ["<<", PREC.SHIFT],
          [">>", PREC.SHIFT],
          ["+", PREC.ADD],
          ["-", PREC.ADD],
          ["*", PREC.MUL],
          ["/", PREC.MUL],
          ["%", PREC.MUL],
        ].map(([operator, precedence]) =>
          prec.left(
            precedence,
            seq(
              field("left", $._expression),
              field("operator", operator),
              field("right", $._expression),
            ),
          ),
        ),
      ),

    call_expression: ($) =>
      prec.left(
        PREC.CALL,
        seq(field("function", $._simple_expression), field("arguments", $.arguments)),
      ),

    // The call-site spread: `maxOf(xs...)` — the last argument gathers into
    // the callee's rest parameter (the variadics section owns the law).
    spread_argument: ($) =>
      prec.left(PREC.CALL, seq(field("source", $._expression), "...")),

    // Explicit type arguments on a call head: `id[i32](5)`, `Map.new[K, V]()`.
    // The dynamic precedence carries the typed-call gate's reading past the
    // index list fork (see the conflicts entry) — when both interpretations
    // complete, the call's `(` names the typed call.
    typed_call_expression: ($) =>
      prec(
        PREC.INDEX,
        prec.dynamic(
          1,
          seq(
            field("function", $._simple_expression),
            field("type_arguments", $.type_arguments),
            field("arguments", $.arguments),
          ),
        ),
      ),

    field_expression: ($) =>
      prec.left(
        PREC.FIELD,
        seq(
          field("object", $._simple_expression),
          ".",
          field("property", choice($.identifier, $.integer_literal, $.float_literal)),
        ),
      ),

    // The bracket's index components: one is the common form, a
    // comma-separated list (`a[i, j]`) rides the same node with the `index`
    // field repeated — the components are the receiver's `get`/`set`
    // overload call's arguments in written order. The slice's two-bounds
    // shape keeps its own rule (a `..` after the first component is the
    // slice's seam; a list and a slice never mix).
    index_expression: ($) =>
      prec.left(
        PREC.INDEX,
        seq(
          field("object", $._simple_expression),
          "[",
          field("index", $._expression),
          repeat(seq(",", field("index", $._expression))),
          "]",
        ),
      ),

    slice_expression: ($) =>
      prec.left(
        PREC.INDEX,
        seq(
          field("object", $._simple_expression),
          "[",
          optional(field("start", $._expression)),
          "..",
          optional(field("end", $._expression)),
          "]",
        ),
      ),

    try_expression: ($) =>
      prec.left(PREC.POSTFIX, seq(field("expression", $._simple_expression), "?")),

    cast_expression: ($) =>
      prec.left(
        PREC.CAST,
        choice(
          seq(
            field("value", choice($._simple_expression, $._block_like_expression)),
            "as",
            field("type", $._type_expression),
          ),
          // The fallible conversion: `expr as? Type` answers Result[T, E]
          // through the project's TryFrom impl. The `?` rides the `as`
          // spelling itself — `expr as Type ?` stays the try operator over
          // an ordinary cast.
          seq(
            field("value", choice($._simple_expression, $._block_like_expression)),
            "as",
            "?",
            field("type", $._type_expression),
          ),
        ),
      ),

    parenthesized_expression: ($) =>
      seq("(", field("expression", $._expression), ")"),

    tuple_expression: ($) =>
      seq(
        "(",
        field("element", $._expression),
        repeat1(seq(",", field("element", $._expression))),
        optional(","),
        ")",
      ),

    unit_expression: ($) => "()",

    arguments: ($) =>
      seq(
        "(",
        optionalCommaSepTrailing1(
          choice(
            field("argument", $._expression),
            // The variadic spread: `f(prefix, xs...)` — the trailing array
            // spreads as the call's last argument.
            $.spread_argument,
          ),
        ),
        ")",
      ),

    spread_argument: ($) => seq(field("argument", $._expression), "..."),

    array_literal: ($) =>
      seq(
        "[",
        optionalCommaSepTrailing1(field("element", $._expression)),
        // The repeat spelling `[v; N]` — the count a plain integer
        // literal, the associated-const projection `[v; T.CAP]`, or the
        // const generics' constant-expression forms (`[0.0; M * 2]`).
        optional(
          seq(
            ";",
            field(
              "count",
              choice($.integer_literal, $.associated_length, $._expression),
            ),
          ),
        ),
        "]",
      ),

    // `{}` in expression position reads as the empty map (higher precedence
    // than the block), exactly like the compiler's collection-literal look.
    map_literal: ($) =>
      prec(
        2,
        seq(
          "{",
          optionalCommaSepTrailing1(
            seq(field("key", $._expression), ":", field("value", $._expression)),
          ),
          "}",
        ),
      ),

    set_literal: ($) =>
      prec(1, seq("{", optionalCommaSepTrailing1(field("element", $._expression)), "}")),

    struct_literal: ($) =>
      seq(
        field("name", choice($.identifier, $.path_expression)),
        optional($.type_arguments),
        "{",
        optionalCommaSepTrailing1($.struct_field),
        "}",
      ),

    struct_field: ($) =>
      choice(
        seq(field("name", $.identifier), ":", field("value", $._expression)),
        // The punned field: a bare identifier stands for the same-named value.
        field("name", $.identifier),
        seq("..", field("base", $._expression)),
      ),

    closure_expression: ($) =>
      seq(
        "fn",
        field("parameters", $.closure_parameter_list),
        choice(
          seq("=>", field("body", $._expression)),
          seq("->", field("return_type", $._type_expression), field("body", $.block)),
        ),
      ),

    closure_parameter_list: ($) =>
      seq(
        "(",
        optionalCommaSepTrailing1($.closure_parameter),
        ")",
      ),

    closure_parameter: ($) =>
      choice(
        field("name", $.identifier),
        seq(field("name", $.identifier), ":", field("type", $._type_expression)),
      ),

    // The qualified spelling in expression position. A bare-head chain in an
    // ordinary expression (`mod.f`, `Result.Ok`) rides the field-expression
    // tower — what a dotted chain means is the checker's call (local field,
    // variant, static call, module item) — so this rule only names struct
    // literals through a module (`vector.Point { ... }`) and the bare
    // qualified spelling in patterns (`Tree.Tip`).
    path_expression: ($) => $.qualified_path,

    qualified_path: ($) =>
      seq($.identifier, repeat1(seq(".", $.identifier))),

    // ---- Patterns ---------------------------------------------------------

    _pattern: ($) => choice($._pattern_atom, $.or_pattern),

    or_pattern: ($) =>
      prec.left(
        seq($._pattern_atom, repeat1(seq("|", $._pattern_atom))),
      ),

    _pattern_atom: ($) =>
      choice(
        $.wildcard_pattern,
        $.literal_pattern,
        $.variant_pattern,
        $.struct_pattern,
        $.tuple_pattern,
        // The bare qualified spelling: `Tree.Tip` with no payload parens.
        $.qualified_path,
        $.identifier,
        $.typed_pattern,
        $.at_pattern,
        $.slice_pattern,
      ),

    // The at-binding: `v @ 1..=9` — the name binds the whole matched value
    // while the sub-pattern checks it. The sub-pattern is one atom (never an
    // or-alternative), matching the parser's grouping of `x @ 1 | 2`.
    at_pattern: ($) =>
      seq(field("name", $.identifier), "@", field("pattern", $._pattern_atom)),

    // The typed binding: `c: Circle` in a match arm over a trait object —
    // the downcast form. The type expression ends at the arm's `=>`, which
    // starts no type, so one `_type_expression` read is the whole shape.
    typed_pattern: ($) =>
      seq(field("name", $.identifier), ":", field("type", $._type_expression)),

    // The slice pattern: a fixed prefix of element patterns plus at most
    // one `..rest` tail, always last when written (`[a, b, ..rest]`,
    // `[a, ..]`, `[a, b]`, `[..]`).
    slice_pattern: ($) =>
      seq(
        "[",
        optionalCommaSepTrailing1(choice(field("element", $._pattern), alias($._slice_rest, $.slice_rest))),
        "]",
      ),

    _slice_rest: ($) => seq("..", optional(field("name", $.identifier))),

    wildcard_pattern: ($) => "_",

    literal_pattern: ($) =>
      seq($._literal, optional(seq(choice("..", "..="), $._literal))),

    _literal: ($) =>
      choice(
        $.integer_literal,
        $.float_literal,
        $.char_literal,
        $.string_literal,
        $.raw_string_literal,
        $.boolean_literal,
        seq("-", choice($.integer_literal, $.float_literal)),
      ),

    variant_pattern: ($) =>
      seq(
        field("path", $._path_type),
        "(",
        optionalCommaSepTrailing1(field("field", $._pattern)),
        ")",
      ),

    struct_pattern: ($) =>
      seq(
        field("name", $.identifier),
        "{",
        optionalCommaSepTrailing1(choice($.struct_pattern_field, "..")),
        "}",
      ),

    struct_pattern_field: ($) =>
      choice(
        seq(field("name", $.identifier), ":", field("pattern", $._pattern)),
        field("name", $.identifier),
      ),

    // Destructuring (`let (a, b) = t`) and match tuples share one shape.
    // At least two elements: `(x)` is a parenthesized expression, not a tuple.
    tuple_pattern: ($) =>
      seq(
        "(",
        field("element", $._pattern),
        repeat1(seq(",", field("element", $._pattern))),
        optional(","),
        ")",
      ),

    // ---- Literals -----------------------------------------------------------

    integer_literal: ($) =>
      token(
        choice(
          /0[xX][0-9a-fA-F_]+(byte|f32|f64|i32|i64|u32|u64|u16|i8|i16)?/,
          /0[bB][01_]+(byte|f32|f64|i32|i64|u32|u64|u16|i8|i16)?/,
          /[0-9][0-9_]*(byte|f32|f64|i32|i64|u32|u64|u16|i8|i16)?/,
        ),
      ),

    float_literal: ($) =>
      token(
        choice(
          /[0-9][0-9_]*\.[0-9_]+([eE][+-]?[0-9_]+)?(f32|f64)?/,
          /[0-9][0-9_]*[eE][+-]?[0-9_]+(f32|f64)?/,
        ),
      ),

    boolean_literal: ($) => choice("true", "false"),

    char_literal: ($) =>
      seq("'", choice($.escape_sequence, $.character), "'"),

    character: ($) => token(/[^\n'\\]/),

    escape_sequence: ($) =>
      token(
        choice(
          "\\n",
          "\\r",
          "\\t",
          "\\\\",
          '\\"',
          "\\'",
          "\\0",
          "\\$",
          /\\x[0-9a-fA-F]{2}/,
          /\\u[0-9a-fA-F]{4}/,
          /\\u\{[0-9a-fA-F]{1,6}\}/,
        ),
      ),

    bytes_escape_sequence: ($) =>
      token(choice("\\n", "\\r", "\\t", "\\\\", '\\"', "\\0", /\\x[0-9a-fA-F]{2}/)),

    bytes_literal: ($) =>
      seq('b"', repeat(choice($._bytes_content, $.bytes_escape_sequence)), '"'),

    string_literal: ($) =>
      seq('"', repeat(choice($._string_content, $.escape_sequence, $.interpolation)), '"'),

    // The raw triple-quoted string: verbatim content, no escapes, no
    // interpolation. The external scanner supplies the content runs and stops
    // before the first run of three quotes that no backslash guards — the
    // same terminator law the compiler's lexer pins (a backslash directly
    // before three quotes stands for that quote alone, never a closer).
    raw_string_literal: ($) => seq('"""', repeat($._raw_string_content), '"""'),

    interpolation: ($) =>
      seq(
        "${",
        field("expression", $._expression),
        optional($.format_spec),
        "}",
      ),

    // The compile-time checked knobs after the colon: `<`, `+`, `0`, width,
    // `.prec`, radix — at least one knob must be present, so a bare `:`
    // (struct-literal field syntax inside the interpolation) never matches.
    format_spec: ($) =>
      // The full knob grammar (compile-time checked): alignment `<` `>` `^`,
      // `+`, `0`, grouping `,`, radix prefix `#`, width (digits or a dynamic
      // `${expr}`), `.prec` (digits or dynamic), type `e E x X o b d` — with
      // at least one knob, so a bare `:` never matches.
      token(
        choice(
          /:[<>^+]{0,3}(0)?(,)?(#)?([0-9]+|\$\{[^{}\n]*\})(\.([0-9]+|\$\{[^{}\n]*\}))?[eExXobd]?/,
          /:[<>^+]{0,3}(0)?(,)?(#)?\.([0-9]+|\$\{[^{}\n]*\})[eExXobd]?/,
          /:[<>^+]{0,3}[0,#]([0-9]+|\$\{[^{}\n]*\})?(\.([0-9]+|\$\{[^{}\n]*\}))?[eExXobd]?/,
          /:[<>^+]{0,3}[eExXobd]/,
          /:[<>^+]{1,3}/,
        ),
      ),

    // ---- Comments ------------------------------------------------------------

    line_comment: ($) => token(seq("//", /[^\n]*/)),

    // Doc comments are separate nodes on purpose: highlight queries style
    // them apart from plain line comments.
    doc_comment: ($) => token(seq("///", /[^\n]*/)),

  },
});
