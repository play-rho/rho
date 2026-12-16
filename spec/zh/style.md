# rho 风格指南（0.1.x）

标准库、示例与文档共用同一种声音。其中大半由编译器和格式化工具机械地保证，
其余是本文件陈述的约定——这样评审时可以指向某条规则，而不是凭口味争论。
命名风格这一族是 camelCase/PascalCase——与 JavaScript、TypeScript 和 wasm
宿主生态相同的形状，因为大多数 rho 程序都写在 JS/TS 代码旁边，并通过
`rho build --web` 跨越边界。

## 命名 {#naming}

- **类型用 `PascalCase`。** 结构体、枚举与 trait：`CsvPlan`、`Bitset`、
  `Json`、`Cmp`。trait 命名的是类型所具备的能力（`Cmp`、`Payable`），
  而不是承载它的类型。
- **缩写词不吼叫。** 整个缩写像普通单词一样只大写一次：`CsvErr`、`Json`、
  `Wav`、`Base64Err`——绝不是 `CSVErr`、`JSON`、`WAV`。
- **枚举成员用 `PascalCase`**：`Json::Null`、`Json::Int(i64)`。
- **函数、方法以及所有局部绑定用 `camelCase`**：`isAsciiDigit`、
  `sampleRate`。下划线不是名字内部的分隔符；它只出现在语言自己写出
  `self` 的地方。
- **文件与模块名用小写、简洁，一个词够用就用一个词**：`json.rho`、
  `bitset.rho`、`bytesio.rho`。文件词干就是模块名——`import "std/json";`
  命名的是它，`vector::Item` 限定通过的也是它。
- 语言替你写出的两个名字保持原样：`self` 和内建构造器拼写
  （`Array.new()`、`Map.new()`、`Set.new()`、`Bytes.new()`——优先用它们，
  而不是遗留的裸 `array_new` 一族内建；后者仍被接受但会告警）。
- camelCase 改名已经完成：八个遗留拼写（`char_at`、`chars_count`、
  `is_nan`、`is_infinite`、`is_finite`、`is_normal`、`into_bytes`、
  `read_line`）不再响应——代码应写 `charAt`、`charsCount`、`isNaN`、
  `isInfinite`、`isFinite`、`isNormal`、`intoBytes`、`readLine`。
  排期上没有任何残留。裸蛇形内建（`str_len`、`array_new` 等）仍作为
  被接受的别名保留。四个构造器别名（`array_new`、`map_new`、`set_new`、
  `bytes_new`）额外会告警——检查器的弃用 lint（W0202）点名它们的
  `Type.new()` 拼写，也就是本节推荐的那一个。检查器的命名 lint
  （W0201）对本节禁止的下划线形状发出警告。

## 文件与导入 {#files-and-imports}

- 一个文件一个模块。项目文件之间用相对路径互相导入；工具链的标准库
  以 `import "std/<name>";` 导入。相对路径属于你，`std/` 属于工具链——
  项目自己的 `json.rho` 永远不会与标准库的冲突。
- 一段连续的导入——仅由空白和注释分隔的连续 `import` 语句——是一个
  规范块。`rho fmt` 按导入路径的原样排序，纯字典序字节顺序：不按
  std 与相对路径分组，决策中不掺入 locale 或机器差异，相等的路径
  保持书写顺序。块内导入之间不留空行。这一段导入留在作者放置的位置——
  格式化工具不会聚拢分散的导入段，也不会把它们挪到文件顶部。
- 一段导入重排时，描述它的注释跟着走：直接贴在某条导入上方的注释块
  （注释块与语句之间没有空行）随该导入一起移动；同一行注释留在自己
  导入的那一行。位于导入段第一条之上的注释描述的是整段，因此留在
  段落上方。一条被空行隔开、飘在导入之间的注释——或者位于声明内部的
  注释——在重排后无法归属：格式化工具把它当作无法安置的注释，让整个
  文件保持原样，绝不丢弃或移动任何注释。
- 每个文件只导入它用到的东西；没有再导出，导入环是编译错误。任何
  别的文件应当到达的东西都是 `pub`，并在使用处限定
  （`geom::Vec::scale`）。

## 错误 {#errors}

- 错误类型是名为 `<Thing>Err` 的枚举，以 `Result[T, ThingErr]` 的形式
  传递。数据形状的失败——坏输入、被截断的字节、不支持的功能——返回
  `Result`；`panic` 留给被破坏的不变量，绝不用在调用方本可以校验的
  输入上。
- 错误成员命名失败本身，而不是发现失败的位置：`BadSignature`、
  `Truncated`、`Unsupported`。调用方按成员匹配，因此消息字符串只是
  展示文本，不是 API。

## 文档注释与模块头 {#doc-comments-and-module-headers}

- `///` 文档注释写在 `pub` 项上——一行摘要，然后是契约：参数、返回值、
  错误成员、界限。`rho doc` 渲染的就是这份契约，所以为 API 的读者而写，
  而不是为这个文件的读者而写。
- 模块以 `// name — one line.` 开头；当模块有值得钉住的法则时，用大写
  节标题（`// GRAMMAR.`、`// STRICTNESS.`、
  `// LAW (pinned by std/tests/…)`）陈述法则。注释陈述法则，不陈述
  机制——机制由代码展示。

## 测试与示例 {#tests-and-examples}

- 标准库模块的 API 测试放在 `std/tests/<module>_api.rho`，覆盖全部
  公共表面及其错误路径，经由真实流水线编译。
- `examples/*.rho` 是展示程序唯一的居所，每个都以 `// title:` 和
  `// expect:` 开头（打印的程序再加 `// expect-print:`）。README、网站
  或基准测试对语言作出的任何断言，都必须能追溯到这些程序之一。

## 格式化 {#formatting}

- `rho fmt` 掌管版式：宽度 100，调用折行时一行一个实参，折行链的
  运算符留在行尾。绝不手工折行——提交前先跑 `rho fmt -w`。格式化工具
  无法安置的注释是格式化工具的 bug：它宁可让文件保持原样，也不丢掉
  注释。

## 执行 {#enforcement}

- 格式化被机械地执行（`rho fmt --check` 以及把每个示例重新格式化的
  测试套件）。
- 命名由编译器的命名 lint 检查，警告 `W0201`：函数、方法、形参或局部
  名字的内部出现下划线；类型、trait 或枚举成员不是 PascalCase 且
  缩写词未按只大写一次的规则。该警告援引本文件的命名法则，但从不使
  编译失败——命名在 0.1.x 仍是约定，只报告、不拒绝。文件与模块名由
  项目驱动器负责。
- 遗留的裸构造器内建由弃用 lint 检查，警告 `W0202`：每个仍在书写
  `array_new`/`map_new`/`set_new`/`bytes_new` 的调用点各一条警告，建议
  本文件偏好的 `Type.new()` 拼写。与命名 lint 一样，它从不使编译
  失败——别名继续可用，只报告、不拒绝。
