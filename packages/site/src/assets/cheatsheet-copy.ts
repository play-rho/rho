/**
 * The cheat sheet page's own copy (English + Simplified Chinese). The page
 * is shapes, not prose: the copy keys here are the section heads, the one
 * clause each table row carries, and the syntax group headers the build's
 * generated table references (the rows themselves are pure code spellings,
 * generated one per syntax-inventory entry — see tools/syntax-inventory.mjs).
 */

import type { Copy } from "./i18n.js";

export const CHEATSHEET_COPY: Copy = {
  en: {
    "cheat.title": "rho — the cheat sheet",
    "cheat.meta":
      "The rho cheat sheet: every construct's spelling, the types, the patterns, the Option and Result methods, the string-template specs, the import forms and the build commands — the syntax table generated from the syntax index, the method tables from the compiler's own builtin tables.",
    "cheat.eyebrow": "The cheat sheet",
    "cheat.head": "The whole surface, <em>one page</em>",
    "cheat.lede":
      "Every construct's spelling, the types, the patterns, the Option and Result methods, the format specs, the import forms and the build commands — nothing but shapes, so the page stays one screen wide and the guide beside it carries the prose. The syntax table and the method tables are generated from the compiler's own inventories at build time: a construct cannot be missing.",

    "cheat.syntax.title": "Syntax — every construct",
    "cheat.syntax.body":
      "One row per construct the language carries — the same inventory the syntax index compiles and runs, grouped. The spelling is the contract: each shape below is checked by a real program in the repository's syntax suite.",

    "cheat.types.title": "Types",
    "cheat.types.body":
      "Nothing converts on its own — <code>as</code> is the only route between numeric kinds, and widening only ever loses nothing. A collection's element type must match exactly; a generic parameter never widens.",
    "cheat.types.nums": "integers exact at their width; floats are IEEE doubles and singles",
    "cheat.types.byte": "8-bit unsigned; every operation masks to the low 8 bits",
    "cheat.types.boolchar": "a bool is bool; a char is one Unicode scalar value",
    "cheat.types.string": "UTF-8 bytes; len() counts bytes, charsCount() counts scalars",
    "cheat.types.unitv128": "the empty tuple's type; the SIMD family values (F32x4, I32x4, F64x2, I64x2, I16x8, I8x16)",
    "cheat.types.array": "the growable list; the fixed-size array",
    "cheat.types.mapset": "hash-based; keys hash structurally; iteration order is not a contract",
    "cheat.types.bytestslice": "the growable byte buffer; a view over someone else's memory",
    "cheat.types.tuple": "a tuple: immutable, compared by value, no single-element form",
    "cheat.types.optionresult": "no null, no exceptions: the two sum types carry absence and failure",
    "cheat.types.struct": "the heap record; the value copy for pixel and vector work",
    "cheat.types.enumdyn": "the closed sum type; the trait object behind a vtable",
    "cheat.types.weak": "the non-owning edge that breaks reference cycles",

    "cheat.patterns.title": "Patterns",
    "cheat.patterns.body":
      "<code>match</code> is exhaustive — the refused match names what is missing — and every arm's shape is one of these. The same patterns run in <code>if let</code> and <code>while let</code>.",
    "cheat.patterns.literal": "a literal compares the scrutinee once",
    "cheat.patterns.range": "an inclusive range, over integers or chars",
    "cheat.patterns.or": "or-patterns try alternatives left to right",
    "cheat.patterns.variant": "an enum variant, its payload a nested pattern",
    "cheat.patterns.struct": "a struct pattern binds by name; .. covers the rest",
    "cheat.patterns.tuple": "a tuple pattern matches element-wise",
    "cheat.patterns.at": "an at-binding binds the whole value while the sub-pattern checks it",
    "cheat.patterns.slice": "a slice pattern matches an array's prefix; the rest binds as a view",
    "cheat.patterns.guard": "a guard falls through to the next arm when false",
    "cheat.patterns.wildcard": "the wildcard covers everything left",

    "cheat.methods.title": "Option and Result methods",
    "cheat.methods.body":
      "Generated from the compiler's own builtin tables — the same surface the LSP's completions serve, so the card and the editor agree by construction. <code>unwrap</code> traps on the empty arm; prefer <code>?</code> or <code>unwrapOr</code> with a real default.",

    "cheat.templates.title": "String templates",
    "cheat.templates.body":
      "<code>\"${expr}\"</code> interpolates; an optional spec after the <code>:</code> is checked at compile time, so a bad spec never fails at run time. <code>.N</code> rounds the binary value — the FAQ has that trap in full.",
    "cheat.templates.interp": "any expression interpolates; Show renders it",
    "cheat.templates.prec": "two decimals — of the binary value the f64 stores",
    "cheat.templates.width": "zero-filled width; right alignment; centering",
    "cheat.templates.flags": "a forced sign; digit grouping",
    "cheat.templates.radix": "hex, prefixed hex, binary and octal too; exponent form",
    "cheat.templates.dynamic": "a width or precision may come from an i32 expression",

    "cheat.imports.title": "Imports and modules",
    "cheat.imports.body":
      "Aliases only — a module is its file's stem unless <code>as</code> names it, uses go through the module name, and <code>.</code> is the one path separator (<code>::</code> is refused at the lexer, E0010).",
    "cheat.imports.std": "the stem is the module name: json.parse(...)",
    "cheat.imports.alias": "the alias names it: j.parse(...)",
    "cheat.imports.file": "a project file resolves from the importing file's directory",
    "cheat.imports.pub": "pub marks the module's surface: visible to importers, listed by rho doc",

    "cheat.commands.title": "Build commands",
    "cheat.commands.body":
      "The CLI's everyday verbs. A <code>rho.toml</code> beside the sources makes the directory a project — multi-file programs, dependencies, a named entry.",
    "cheat.commands.run": "compile, instantiate, run main",
    "cheat.commands.build": "write the .wasm",
    "cheat.commands.web": "the wasm plus the JS glue and the .d.ts",
    "cheat.commands.test": "compile every suite; exit 0 only when every check passes",
    "cheat.commands.check": "type-check and lint without emitting",
    "cheat.commands.fmt": "format in place; never loses a comment",
    "cheat.commands.doc": "the pub surface, from the sources",

    // The generated syntax table's group headers (the build's generator
    // references these keys; a group without a copy entry fails the build).
    "cheat.group.bindings": "Bindings and functions",
    "cheat.group.flow": "Control flow",
    "cheat.group.types": "Types and casts",
    "cheat.group.composite": "Structs, enums, traits, generics",
    "cheat.group.collections": "Collections and bytes",
    "cheat.group.errors": "Option, Result, errors",
    "cheat.group.strings": "Strings and templates",
    "cheat.group.memory": "Mutability and memory",
    "cheat.group.modules": "Modules",
    "cheat.group.printing": "Printing",
    // The hand tables' group rows.
    "cheat.group.types2": "Primitives",
    "cheat.group.compound": "Compound",
  },

  zh: {
    "cheat.title": "rho — 速查表",
    "cheat.meta":
      "rho 速查表：每个构造的写法、类型、模式、Option 与 Result 方法、字符串模板的规格、导入形式与构建命令——语法表由语法索引生成，方法表由编译器自己的内建表生成。",
    "cheat.eyebrow": "速查表",
    "cheat.head": "整个语言表面，<em>一页读完</em>",
    "cheat.lede":
      "每个构造的写法、类型、模式、Option 与 Result 方法、格式规格、导入形式与构建命令——只有形状，页面保持一屏宽，门边的指南承担叙述。语法表与方法表在构建时从编译器自己的清单生成：一个构造都不会少。",

    "cheat.syntax.title": "语法——每个构造",
    "cheat.syntax.body":
      "语言携带的每个构造一行——正是语法索引编译并运行的同一份清单，按组排列。写法即契约：下面的每个形状都由仓库语法套件里的真实程序验证。",

    "cheat.types.title": "类型",
    "cheat.types.body":
      "没有任何东西自动转换——<code>as</code> 是数值类别之间唯一的转换途径，而拓宽只在毫无损失时发生。集合的元素类型必须精确匹配；泛型参数永不拓宽。",
    "cheat.types.nums": "整数在其宽度内精确；浮点数是 IEEE 双精度与单精度",
    "cheat.types.byte": "8 位无符号；每次运算都掩到低 8 位",
    "cheat.types.boolchar": "bool 就是布尔；char 是一个 Unicode 标量值",
    "cheat.types.string": "UTF-8 字节；len() 数字节，charsCount() 数标量",
    "cheat.types.unitv128": "空元组的类型；SIMD 家族值（F32x4、I32x4、F64x2、I64x2、I16x8、I8x16）",
    "cheat.types.array": "可增长的列表；固定长度数组",
    "cheat.types.mapset": "哈希实现；键按结构哈希；迭代顺序不是契约",
    "cheat.types.bytestslice": "可增长的字节缓冲；架在别人内存上的视图",
    "cheat.types.tuple": "元组：不可变、按值比较、没有单元素形式",
    "cheat.types.optionresult": "没有 null，没有异常：两个和类型分别承载缺席与失败",
    "cheat.types.struct": "堆上的记录；像素与向量工作用的值拷贝",
    "cheat.types.enumdyn": "封闭的和类型；vtable 之后的 trait 对象",
    "cheat.types.weak": "断开引用循环的非持有边",

    "cheat.patterns.title": "模式",
    "cheat.patterns.body":
      "<code>match</code> 是穷尽的——被拒绝的 match 会点名缺了什么——每个臂的形状都是这几种之一。同样的模式也运行在 <code>if let</code> 与 <code>while let</code> 里。",
    "cheat.patterns.literal": "字面量对被匹配值只比较一次",
    "cheat.patterns.range": "闭区间范围，整数或 char 都可",
    "cheat.patterns.or": "或模式从左到右逐个尝试",
    "cheat.patterns.variant": "枚举变体，载荷可以是嵌套的模式",
    "cheat.patterns.struct": "结构体模式按名绑定；.. 盖住其余",
    "cheat.patterns.tuple": "元组模式逐元素匹配",
    "cheat.patterns.at": "@ 绑定在子模式检查值的同时把整个值绑定下来",
    "cheat.patterns.slice": "切片模式匹配数组的前缀；剩余部分绑成一个视图",
    "cheat.patterns.guard": "守卫为假时落到下一个臂",
    "cheat.patterns.wildcard": "通配符盖住剩下的一切",

    "cheat.methods.title": "Option 与 Result 方法",
    "cheat.methods.body":
      "从编译器自己的内建表生成——与 LSP 补全服务的同一个表面，卡片与编辑器因此天然一致。<code>unwrap</code> 在空臂上陷阱；更推荐 <code>?</code>，或给 <code>unwrapOr</code> 一个真正的默认值。",

    "cheat.templates.title": "字符串模板",
    "cheat.templates.body":
      "<code>\"${expr}\"</code> 插值；<code>:</code> 之后的可选规格在编译期检查，坏规格从不在运行时失败。<code>.N</code> 对二进制值舍入——FAQ 里有这个陷阱的全文。",
    "cheat.templates.interp": "任何表达式都可插值；Show 负责渲染",
    "cheat.templates.prec": "两位小数——对 f64 存储的那个二进制值",
    "cheat.templates.width": "补零宽度；右对齐；居中",
    "cheat.templates.flags": "强制符号；数字分组",
    "cheat.templates.radix": "十六进制、带前缀的十六进制，二进制与八进制也在；指数形式",
    "cheat.templates.dynamic": "宽度或精度可以来自一个 i32 表达式",

    "cheat.imports.title": "导入与模块",
    "cheat.imports.body":
      "只有别名——模块名默认是文件名，除非 <code>as</code> 另给它名字；使用时通过模块名；<code>.</code> 是唯一的路径分隔符（<code>::</code> 在词法层就被拒绝，E0010）。",
    "cheat.imports.std": "文件名就是模块名：json.parse(...)",
    "cheat.imports.alias": "别名给它名字：j.parse(...)",
    "cheat.imports.file": "项目文件从导入文件所在目录解析",
    "cheat.imports.pub": "pub 标出模块的表面：导入者可见，rho doc 列出",

    "cheat.commands.title": "构建命令",
    "cheat.commands.body":
      "CLI 的日常动词。源码旁放一个 <code>rho.toml</code>，目录就成了项目——多文件程序、依赖、具名入口。",
    "cheat.commands.run": "编译、实例化、运行 main",
    "cheat.commands.build": "写出 .wasm",
    "cheat.commands.web": "wasm 外加 JS 胶水与 .d.ts",
    "cheat.commands.test": "编译每个套件；只有全部检查通过才以 0 退出",
    "cheat.commands.check": "类型检查与 lint，不产出",
    "cheat.commands.fmt": "就地格式化；绝不丢注释",
    "cheat.commands.doc": "从源码生成的 pub 表面",

    // The generated syntax table's group headers (the build's generator
    // references these keys; a group without a copy entry fails the build).
    "cheat.group.bindings": "绑定与函数",
    "cheat.group.flow": "控制流",
    "cheat.group.types": "类型与转换",
    "cheat.group.composite": "结构体、枚举、trait、泛型",
    "cheat.group.collections": "集合与字节",
    "cheat.group.errors": "Option、Result、错误",
    "cheat.group.strings": "字符串与模板",
    "cheat.group.memory": "可变性与内存",
    "cheat.group.modules": "模块",
    "cheat.group.printing": "打印",
    // The hand tables' group rows.
    "cheat.group.types2": "基本类型",
    "cheat.group.compound": "复合类型",
  },
};
