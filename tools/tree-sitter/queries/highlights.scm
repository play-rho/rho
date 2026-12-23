; Highlight queries for the rho tree-sitter grammar.
;
; The captures use the standard tree-sitter theme names so any editor theme
; (Zed, Helix, Neovim) maps them without per-language work. Later rules win
; over earlier ones, so the specific shapes sit after the general ones.

; ---- Comments ---------------------------------------------------------------

(line_comment) @comment
(doc_comment) @comment.documentation

; ---- Literals ----------------------------------------------------------------

(string_literal) @string
(raw_string_literal) @string
(bytes_literal) @string.special
(escape_sequence) @string.escape
(bytes_escape_sequence) @string.escape
(character) @character
(integer_literal) @number
(float_literal) @number.float

["true" "false"] @boolean

; ---- String interpolation ------------------------------------------------------
; The body is a full expression; keep the braces visually distinct and style
; the compile-time format spec after the colon.

(interpolation "${" @punctuation.special)
(interpolation "}" @punctuation.special)
(format_spec) @string.special

; ---- Keywords -----------------------------------------------------------------
; `value`, `in` and `self` are anonymous tokens valid only in their positions;
; everywhere else they are ordinary identifiers (rho's contextual keywords).

[
  "fn" "let" "mut" "struct" "enum" "match" "if" "else"
  "while" "loop" "for" "in" "return" "break" "continue" "defer"
  "pub" "import" "use" "as" "const" "trait" "impl" "ext" "extern" "comptime"
  "dyn" "value" "type"
] @keyword

"self" @keyword.builtin

; ---- Operators and punctuation -------------------------------------------------

[
  "=>" "->" "?" "." ".." "..=" "@"
  "+" "-" "*" "/" "%" "!" "<" ">" "<=" ">=" "==" "!="
  "&&" "||" "&" "|" "^" "<<" ">>"
  "=" "+=" "-=" "*=" "/=" "%=" "&=" "|=" "^=" "<<=" ">>="
] @operator

["(" ")" "[" "]" "{" "}"] @punctuation.bracket
["," ";" ":"] @punctuation.delimiter

; ---- Types ---------------------------------------------------------------------
; Every name inside a type position (annotations, bounds, impl heads,
; declarations) is a type. The named-type query matches at any depth, so
; function, tuple and fixed-array shapes are covered through their member
; named types; hidden helper rules keep the identifiers as direct children.

(named_type_expression (identifier) @type)
(dyn_type_expression (identifier) @type)
(unit_type_expression) @type
(type_parameter name: (identifier) @type)
(trait_bounds (identifier) @type)

(struct_declaration name: (identifier) @type)
(enum_declaration name: (identifier) @type)
(trait_declaration name: (identifier) @type)

; An associated type's member name is a type name; an associated const's is
; a constant, like the top-level declaration's.
(associated_type name: (identifier) @type)
(associated_type_binding name: (identifier) @type)
(associated_const name: (identifier) @constant)
(associated_const_binding name: (identifier) @constant)

; ---- Functions and methods ------------------------------------------------------

(function_declaration name: (identifier) @function)
(trait_method_signature name: (identifier) @function)

(call_expression function: (identifier) @function.call)
(typed_call_expression function: (identifier) @function.call)
(call_expression function: (field_expression property: (identifier) @function.method))
(typed_call_expression function: (field_expression property: (identifier) @function.method))

; ---- Fields, properties and constants -------------------------------------------

(field_declaration name: (identifier) @field)
(struct_field name: (identifier) @property)
(struct_pattern_field (identifier) @property)
(field_expression property: (identifier) @property)
(constant_declaration name: (identifier) @constant)
(import_declaration alias: (identifier) @module)
(use_declaration path: (use_path) @module)
(use_declaration alias: (identifier) @module)

; ---- Bindings and parameters ------------------------------------------------------

(let_statement pattern: (identifier) @variable)
(parameter name: (identifier) @variable.parameter)
(closure_parameter name: (identifier) @variable.parameter)

; ---- Variant and module paths ------------------------------------------------------

; A qualified path in a pattern reads as an enum variant, and a
; module-qualified struct literal's name keeps the same face; expression
; chains ride the field-expression tower, whose tail styles as a property.
(variant_pattern (identifier) @constructor)
(qualified_path (identifier) @constructor)
(enum_variant name: (identifier) @constructor)

; ---- Label and late overrides --------------------------------------------------------

; `self` inside a method body is an identifier node; pin it by text.
((identifier) @keyword.builtin
  (#eq? @keyword.builtin "self"))

; A label on a loop is a loop name, not a variable.
(for_statement label: (identifier) @label)
(while_statement label: (identifier) @label)
(loop_statement label: (identifier) @label)
(break_statement label: (identifier) @label)
(continue_statement label: (identifier) @label)
