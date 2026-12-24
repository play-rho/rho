/**
 * The interop page's own copy (English + Simplified Chinese): the typed
 * JavaScript boundary — the mapping table, the live demo, the
 * `rho build --web` flow and the instance contract. The boundary table's
 * cells and the generated code excerpts are code, and stay as is.
 */

import type { Copy } from "./i18n.js";

export const INTEROP_COPY: Copy = {
  en: {
    "interop.title": "rho interop — a library surface JavaScript can call",
    "interop.meta":
      "pub fn makes a rho module a library: typed exports in a rho_abi section, and rho build --web generates typed ES-module glue plus .d.ts beside the wasm.",

    "interop.eyebrow": "JavaScript interop",
    "interop.head":
      "Compile a library. <em>Call it from JavaScript.</em>",
    "interop.lede":
      "Every top-level <code>pub fn</code> becomes a typed JavaScript function, and the highest-level paths never touch the module bytes: import a <code>.rho</code> file through <code>@play-rho/vite-plugin</code>, or let <code>rho build --web</code> (and <code>--lib</code>, for npm packages) generate glue and TypeScript declarations whose <code>load()</code> reads its sibling module itself — the consumer names no <code>.wasm</code> anywhere. Under it all sits the typed contract the pages below document: signatures travel in the module's <code>rho_abi</code> section, scalars cross directly, strings and buffers cross through the module's own allocation helpers, and a hand-rolled host can read the section too.",
    "interop.guide.cta": "How the mapping works ↓",

    "boundary.eyebrow": "The boundary",
    "boundary.title": "What crosses, and as what",
    "boundary.lede":
      "The boundary is typed on both sides. Each row is pinned by round-trip tests, and the generated glue validates every argument against it before the call. Anything beyond the table — a collection of heap elements (<code>Array[string]</code>, <code>Map</code>, <code>Set</code>), a fn type — is rejected at the build, naming the offending parameter.",
    "boundary.th.rho": "rho",
    "boundary.th.js": "JavaScript",
    "boundary.th.note": "Notes",
    "boundary.unit.result": "(result)",
    "boundary.note.scalar": "Range-checked before the call; a wrong argument is a <code>TypeError</code>, never a trap.",
    "boundary.note.i64":
      "Exact in both directions: no <code>Number</code> rounding. A parameter takes a <code>bigint</code> or a safe integer <code>number</code> (|v| ≤ 2<sup>53</sup> − 1 — the glue converts with <code>BigInt(v)</code>); anything else is refused by name (a tsc error first, a <code>TypeError</code> naming the parameter at runtime). A result stays <code>bigint</code>: <code>Number(y)</code> on the way out is exact only while |y| ≤ 2<sup>53</sup> − 1, so stay in bigint when the value can grow past that. The same law holds element-wise for <code>Array[i64]</code>.",
    "boundary.note.char": "Rides a wasm i32 as its Unicode scalar value. A per-export configuration maps it to a one-character string instead.",
    "boundary.note.string": "UTF-8 both ways, encoded and decoded by the glue; invalid bytes decode to U+FFFD rather than throwing.",
    "boundary.note.bytes": "Copied out by default; a per-export view mode hands back a real typed array over module memory instead. An <code>Array[byte]</code> view is a <code>Uint8Array</code> — the bytes are packed one per element slot.",
    "boundary.note.arrays": "Copied element by element through the same alloc protocol. A parameter takes the plain array or the exact typed-array class — every element of a plain array is validated, a wrong one named with its index; a result comes back as a fresh typed array the host owns, or — under the same <code>[web.views]</code> opt-in — as a zero-copy view: the exact class (<code>Int32Array</code>, <code>BigInt64Array</code>, <code>Float32Array</code>, <code>Float64Array</code>, <code>Uint32Array</code>) over module memory, valid until a call that may grow memory, host-owned until <code>release(view)</code>. <code>Array[bool]</code> takes <code>boolean[]</code> both ways and cannot view — JS has no boolean typed array, and a <code>boolean[]</code> cannot alias module memory; <code>Array[char]</code> carries code points.",
    "boundary.note.unit": "A unit result is <code>void</code>.",
    "boundary.note.composite": "A struct crosses as a plain object, field by field, nested included; an enum as a variant-name string or a tagged <code>{ tag, f0, ... }</code> object; <code>Option[T]</code> as <code>T | null</code>; <code>Result[T, E]</code> as the Ok value or a thrown <code>RhoError</code> carrying the converted payload — or, under the export\'s <code>[web.results]</code> <code>\"value\"</code> row, the union <code>{ ok: true, value } | { ok: false, error }</code>, the error the same <code>RhoError</code> carrier (a business failure never throws; a caller mistake stays a <code>TypeError</code>).",
    "boundary.note.reject": "Rejected at the boundary, naming the parameter — signatures beyond the table are not approximated.",

    "demo.eyebrow": "Live",
    "demo.title": "Edit a library, call it from this page",
    "demo.lede":
      "This is the real pipeline: the module compiles in your browser, the export list reads its <code>rho_abi</code> section, and every call instantiates a fresh module in a worker — the instance contract the playground's panel follows too.",
    "demo.source.label": "library.rho — edit and recompile",
    "demo.compile": "Compile",
    "demo.idle": "Compile the module to see its exports.",
    "demo.empty": "No exports: compile a module whose top-level pub fns can cross the boundary.",
    "demo.ready": "{count} exports · {bytes} wasm · every call runs on a fresh instance",
    "demo.arg": "{type} value",
    "demo.bytes.hint": "typed as text, crossing as its UTF-8 bytes",

    "build.eyebrow": "The CLI flow",
    "build.title": "rho build --web",
    "build.lede":
      "One command writes the module, the glue, and the declarations beside it — and the glue's load() reads its sibling library.wasm itself when called without the bytes (Node fs or fetch). The two files below are what the command generates for the demo module above — the build compiled that module to produce them, and the test suite checks them against a fresh compile.",
    "build.files.wasm": "the module — standard wasm, imports only what its shape needs",
    "build.files.js": "the glue — one validated method per export, exactly typed",
    "build.files.dts": "the declarations — compiles under <code>strict</code>, no <code>any</code>",
    "build.usage.caption":
      "The visitor's side of the same module: three calls, one refused before it could trap — and no module path anywhere in the file.",

    "contract.eyebrow": "The contract",
    "contract.title": "What a host can rely on",
    "contract.lede":
      "Each claim is pinned by tests that fail if it stops holding. The full statements, with their honest edges, live in the spec's safety section.",
    "contract.validate.title": "The boundary validates before it crosses",
    "contract.validate.body":
      "The glue checks every argument in JavaScript — type, range, length — and a wrong call raises a <code>TypeError</code> naming the parameter, never a trap. A rejected call leaves the module untouched.",
    "contract.traps.title": "Traps carry locations",
    "contract.traps.body":
      "A call that traps escapes as a <code>WebAssembly.RuntimeError</code> with the trap record filled — kind, operands, and the failing site's <code>line:col</code>. All four trap classes are pinned in the reliability tests.",
    "contract.instance.title": "Fresh instances for a clean slate",
    "contract.instance.body":
      "A trapped call unwinds without the reference-counting cleanups, so its objects stay stranded: the instance is reusable for clean calls but never pristine. A host that needs a clean slate instantiates fresh — as this page's demo and the playground both do. Two instances of one module keep independent heaps.",
    "contract.views.title": "Zero-copy views, stated honestly",
    "contract.views.body":
      "A view-mode result is a real typed array over module memory: no copy, and no release until the host calls <code>release(view)</code> — never calling it leaks, and the leak shows in <code>liveObjects()</code>. The view is the payload's own shape: a <code>Uint8Array</code> over the byte-packed kinds, the exact typed class over a typed scalar array (<code>Array[bool]</code> cannot view — JS has no boolean typed array). A view dies with the next call that may grow memory: growing detaches every buffer the old memory backed.",
    "contract.readme": "Safety, stated precisely — in the spec ↗",

    "vite.eyebrow": "Your app",
    "vite.title": "Use rho in your app",
    "vite.lede":
      "Install <code>@play-rho/vite-plugin</code> and import a <code>.rho</code> file like any other module: the build compiles it, instantiates it once, and hands you typed functions. The plugin writes a <code>.d.ts</code> beside the source, so the import type-checks under <code>strict</code> — editor included, no plugin.",
    "vite.config.caption":
      "One line of config: the plugin compiles every <code>.rho</code> import, and the externs host module supplies the boundary's other direction.",
    "vite.module.caption":
      "The module: <code>pub fn</code>s for JavaScript to call, <code>extern</code>s for rho to call back through. <code>main()</code> returns 24.",
    "vite.env.caption":
      "The externs module: typed by the generated <code>AppRhoImports</code> interface, named after the module — a wrong host function cannot compile.",
    "vite.app.caption": "The app: import, register a writer, call the boundary both ways.",
    "vite.dts.caption":
      "Written beside <code>app.rho</code> by every build that touches it — the import type-checks in the editor with no plugin.",
    "vite.node.caption":
      "No bundler: run the source — <code>run</code> compiles and executes in one call, the externs marshaling through <code>typedImports</code> (a <code>string</code> parameter arrives decoded; the raw <code>imports</code> form stays as the labeled escape hatch). Underneath it is the same <code>instantiateRho</code> runtime the glue is built on.",

    "viteproj.eyebrow": "The plugin, for real",
    "viteproj.title": "A multi-file project, built by the plugin",
    "viteproj.lede":
      "Everything above is one module. This section's project is three files — <code>app.rho</code> imports <code>geometry.rho</code>, which imports <code>util.rho</code> — and the site's own build ran them through <code>@play-rho/vite-plugin</code> with a real <code>vite build</code>: every artifact below is what that build emitted, the run's numbers included.",
    "viteproj.dts.caption":
      "One declarations file per project file, written beside each <code>.rho</code> source — the app's imports type-check with no editor plugin.",
    "viteproj.output.caption":
      "The build imports the emitted chunk in Node: <code>scaled(3)</code> crosses the boundary, <code>main()</code> prints and returns its status, and the heap is empty afterwards.",

    "twolibs.eyebrow": "Many libraries",
    "twolibs.title": "Two libraries, one app",
    "twolibs.lede":
      "Every generated TypeScript name carries the module's name as a prefix — <code>geom</code> declares <code>GeomRhoModule</code> and <code>GeomPoint</code>, <code>gfx</code> declares <code>GfxRhoModule</code> and <code>GfxPoint</code> — and the prefix's source is a derivation law: the manifest's <code>module-name</code> when set, else the artifact's basename without its extension (<code>-o out.wasm</code> names <code>OutRhoImports</code>). So two libraries with the same function names and the same struct names import into one <code>strict</code> source and collide on nothing — and each library's own <code>Point</code> stays its own type.",
    "twolibs.app.caption":
      "The artifact sets <code>rho build --lib</code> writes (<code>geom.wasm</code>, <code>geom.js</code>, <code>geom.d.ts</code>, <code>geom.abi.json</code>, a <code>package.json</code> skeleton) install side by side like any npm packages — the skeleton's own package.json already declares <code>\"type\": \"module\"</code>, so the installed glue imports as ESM from any consumer, a CommonJS app included; the declarations the app imports were generated by the real build, and this exact consumer type-checks under <code>strict</code> and runs. A <code>--lib</code> package is the dynamic shape: its module imports the shared <code>rho.core</code> surface, so each loader takes a core instance (a core provider build's exports object), and each library instantiates against its own — two loads compose against ONE core instance when their static-data windows are disjoint (spec/abi.md chapter 6's per-module window), and these two ship the same dynamic base, so each takes its own. The advanced path is also the spelled-out one: a package built <code>rho build --lib --shared</code> makes <code>core</code> optional — a load without one creates the default core through the <code>@play-rho/runtime</code> package the skeleton declares (one core instance per library, the toolchain's own core.wasm compiled once), and <code>--both</code> ships that loader at <code>.</code> beside the explicit-core loader at <code>./core</code>. The same law covers the plugin path: the <code>.d.ts</code> beside each <code>.rho</code> file prefixes with the file's own name — <code>app.rho</code> declares <code>AppRhoImports</code> — so two sources' imports interfaces never meet.",

    "native.eyebrow": "The same module",
    "native.title": "Run it natively",
    "native.lede":
      "Nothing about <code>library.wasm</code> is browser-specific. Its import section names only WASI preview1 calls — <code>proc_exit</code>, plus <code>fd_write</code>/<code>fd_read</code> when the program prints or reads — so the same bytes run under a plain WASI engine, and its exports answer any host that can hand wasm a memory. <code>rho package</code> ships the module with its sources and declarations; the archive rebuilds. The one exception: an opt-in <code>oom = \"hook\"</code> build imports a non-standard <code>rho.oom</code> and runs only in-process.",
    "native.cli.caption":
      "Plain wasmtime is the contract: a default-built module imports only standard WASI, so no linker flags — and the exit status is <code>main()</code>'s return. <code>rho run library.rho --wasmtime</code> runs the same path. An extern-bearing module is the exception: wasmtime refuses it — its host functions ride the import object everywhere else.",
    "native.node.caption":
      "No rho code in the host: the import object supplies the one call the import section names, and the scalar exports answer. Strings and buffers cross through <code>rho_abi_alloc</code>/<code>rho_abi_free</code> — the glue above implements it. node's WASI is the drop-in host for the program path; a module with externs runs the same way once its host functions ride the import object.",

    // The code cards' captions whose names carry an English annotation after
    // the file name; a bare file name needs no key, these speak.
    "interop.card.glue.excerpt": "library.js — excerpt",
    "interop.card.node.raw": "app.mjs — no glue, no compiler runtime",
    "interop.card.vite.dts": "app.rho.d.ts — generated beside the source",
    "interop.card.vite.appjs": "app.mjs — no bundler",
    "interop.card.viteproj.dts": "app.rho.d.ts — written beside the source",
    "interop.card.viteproj.node": "node — the emitted module, running",
    "interop.card.twolibs.app": "app.mts — two rho libraries, one strict source",

    "node.eyebrow": "Node, no bundler",
    "node.title": "Run the source from Node",
    "node.lede":
      "A Node project imports a <code>.rho</code> file directly: <code>@play-rho/register</code> hooks Node's module loader, compiles the file at import time, and answers the same generated glue the builds above serve — one function per <code>pub fn</code> plus <code>main</code>, <code>liveObjects</code> and <code>setWrite</code>, the whole module object as the default export. A <code>rho.toml</code> above the file shapes the compile (build options, dependencies, the <code>[web]</code> glue configuration); without one the file compiles with the builtin <code>std</code> dependency, exactly as <code>rho run</code> does.",
    "node.card.app.name": "app.mjs — the import is the whole setup",
    "node.app.caption":
      "The same file runs through the vite plugin's build and this import unchanged — one boundary, two hosts. <code>setWrite</code> points the program's output anywhere, <code>liveObjects</code> is the leak counter, and a multi-file project, its <code>rho.toml</code> dependencies and first-class std imports all resolve exactly as the CLI resolves them.",
    "node.card.refusal.name": "node — a broken file refuses with a diagnostic",
    "node.refusal.caption":
      "A file that does not compile refuses the import with the compiler's own diagnostic — file, line:col, the caret line — as the error's message. Never a raw engine crash, never a half-instantiated module; a broken <code>rho.toml</code> and an unconfigured <code>extern</code> refuse the same way.",
    "node.card.esbuild.name": "build.mjs — the same file through esbuild",
    "node.esbuild.caption":
      "For the builds that must produce a bundle, <code>@play-rho/esbuild-plugin</code> compiles the same import at build time and serves the same glue; the emitted module runs in Node and in a browser. Rollup wraps the plugin in a few lines (its README ships the wrapper), and a <code>.rho</code> compile error is an esbuild build failure carrying the same diagnostic.",
  },

  zh: {
    "interop.title": "rho 互通 — JavaScript 可调用的库接口",
    "interop.meta":
      "pub fn 让 rho 模块成为库：类型化导出随 rho_abi 段记录，rho build --web 会在 wasm 旁生成类型化的 ES 模块胶水代码与 .d.ts。",

    "interop.eyebrow": "JavaScript 互通",
    "interop.head": "编译一个库。<em>用 JavaScript 调用它。</em>",
    "interop.lede":
      "每个顶层 <code>pub fn</code> 都成为一个带类型的 JavaScript 函数，而最高层的路径完全不接触模块字节：通过 <code>@play-rho/vite-plugin</code> 直接 import 一个 <code>.rho</code> 文件，或让 <code>rho build --web</code>（npm 包则用 <code>--lib</code>）生成胶水代码与 TypeScript 声明——它们的 <code>load()</code> 会自己读取旁边的模块文件，消费方代码里不会出现任何 <code>.wasm</code> 路径。这一切之下是下面各页要讲的类型化契约：签名随模块的 <code>rho_abi</code> 段一起保存，标量直接通过，字符串和缓冲区经由模块自带的分配辅助函数过边界，手写宿主同样可以读取这一段。",
    "interop.guide.cta": "映射规则在下面 ↓",

    "boundary.eyebrow": "边界",
    "boundary.title": "什么能过边界，以什么形态",
    "boundary.lede":
      "边界在两侧都是类型化的。每一行映射都有往返测试钉住，生成的胶水会在调用前按这张表校验每个参数。超出这张表的东西——堆元素集合（<code>Array[string]</code>、<code>Map</code>、<code>Set</code>）、fn 类型——会在构建时被拒绝，并指名出问题的参数。",
    "boundary.th.rho": "rho",
    "boundary.th.js": "JavaScript",
    "boundary.th.note": "说明",
    "boundary.unit.result": "（结果）",
    "boundary.note.scalar": "调用前先做范围检查；错误的参数得到 <code>TypeError</code>，而不是模块陷阱。",
    "boundary.note.i64":
      "两个方向都精确：没有 <code>Number</code> 的舍入。参数接收 <code>bigint</code>，也接收安全整数范围内的 <code>number</code>（|v| ≤ 2<sup>53</sup> − 1——胶水会用 <code>BigInt(v)</code> 转换）；其余一律点名拒绝（先在 tsc 报错，运行时则是点名参数的 <code>TypeError</code>）。结果保持 <code>bigint</code>：<code>Number(y)</code> 出仅在 |y| ≤ 2<sup>53</sup> − 1 内精确，值可能超过这个范围就留在 bigint。<code>Array[i64]</code> 的元素也遵循同一条法律。",
    "boundary.note.char": "以 Unicode 标量值搭乘一个 wasm i32。按导出配置也可以映射为单字符字符串。",
    "boundary.note.string": "两个方向都是 UTF-8，由胶水负责编码和解码；非法字节解码为 U+FFFD，而不是抛异常。",
    "boundary.note.bytes": "默认复制出来；按导出配置的视图模式则直接返回模块内存上的真实类型化数组。<code>Array[byte]</code> 的视图是 <code>Uint8Array</code>——字节按每元素一槽连续紧排。",
    "boundary.note.arrays": "经同一套分配协议逐元素复制。参数接收普通数组或确切的类型化数组类——普通数组的每个元素都会被校验，错误的元素会连同下标一起被指名；结果以宿主拥有的全新类型化数组返回，或在同一 <code>[web.views]</code> 可选配置下作为零拷贝视图返回：模块内存上确切的类别（<code>Int32Array</code>、<code>BigInt64Array</code>、<code>Float32Array</code>、<code>Float64Array</code>、<code>Uint32Array</code>），在任何可能增长内存的调用之前有效，宿主经 <code>release(view)</code> 持有释放权。<code>Array[bool]</code> 两个方向都是 <code>boolean[]</code>，不能成视图——JS 没有布尔类型化数组，<code>boolean[]</code> 无法别名到模块内存；<code>Array[char]</code> 携带码点。",
    "boundary.note.unit": "unit 结果就是 <code>void</code>。",
    "boundary.note.composite": "struct 以普通对象逐字段跨越（含嵌套）；enum 是变体名字符串或带标签的 <code>{ tag, f0, ... }</code> 对象；<code>Option[T]</code> 是 <code>T | null</code>；<code>Result[T, E]</code> 是 Ok 值，或抛出携带已转换载荷的 <code>RhoError</code>——或在导出的 <code>[web.results]</code> <code>\"value\"</code> 配置下，以并集 <code>{ ok: true, value } | { ok: false, error }</code> 作答，error 仍是同一 <code>RhoError</code> 载体（业务失败不再抛出；调用方错误仍是 <code>TypeError</code>）。",
    "boundary.note.reject": "在边界处拒绝，并指名参数——超出这张表的签名不会被近似处理。",

    "demo.eyebrow": "现场演示",
    "demo.title": "编辑一个库，就在本页调用它",
    "demo.lede":
      "这里是真实的流水线：模块在你的浏览器里编译，导出列表读取它的 <code>rho_abi</code> 段，而每次调用都在 worker 里实例化一个全新模块——与 playground 面板遵循的实例契约相同。",
    "demo.source.label": "library.rho — 编辑后重新编译",
    "demo.compile": "编译",
    "demo.idle": "编译模块后查看它的导出。",
    "demo.empty": "没有导出：编译一个顶层 pub fn 能过边界的模块。",
    "demo.ready": "{count} 个导出 · {bytes} wasm · 每次调用都在全新实例上运行",
    "demo.arg": "{type} 参数值",
    "demo.bytes.hint": "输入的是文本，以它的 UTF-8 字节过边界",

    "build.eyebrow": "命令行流程",
    "build.title": "rho build --web",
    "build.lede":
      "一条命令把模块、胶水和声明一并写到旁边——调用时不传字节，胶水的 load() 会自己读取旁边的 library.wasm（Node fs 或 fetch）。下面两个文件就是这条命令为上方演示模块生成的产物——构建时真的编译了那个模块，测试套件也会对照一次全新的编译来检查它们。",
    "build.files.wasm": "模块本体——标准 wasm，只导入它的形态需要的部分",
    "build.files.js": "胶水代码——每个导出一个经过校验的方法，类型精确",
    "build.files.dts": "类型声明——在 <code>strict</code> 下通过编译，没有 <code>any</code>",
    "build.usage.caption": "同一个模块的访客侧：三次调用，一次在造成陷阱之前就被拒绝——而整个文件里没有任何模块路径。",

    "contract.eyebrow": "契约",
    "contract.title": "宿主可以依赖什么",
    "contract.lede":
      "每一条声明都有测试钉住，一旦不再成立测试就会失败。完整的表述与诚实的边界在语言规范的安全性一节。",
    "contract.validate.title": "边界在校验之后才放行",
    "contract.validate.body":
      "胶水在 JavaScript 里检查每个参数——类型、范围、长度——错误的调用抛出指名参数的 <code>TypeError</code>，绝不会变成模块陷阱。被拒绝的调用不触碰模块。",
    "contract.traps.title": "陷阱带有位置",
    "contract.traps.body":
      "陷入陷阱的调用以 <code>WebAssembly.RuntimeError</code> 逃出，陷阱记录填写完整——类别、操作数，以及出错位置的 <code>line:col</code>。全部四类陷阱都在可靠性测试中钉死。",
    "contract.instance.title": "干净的状态来自全新实例",
    "contract.instance.body":
      "陷入陷阱的调用展开时不会执行引用计数清理，它建出的对象因此滞留：实例上干净的调用仍能继续，但堆不再是全然纯净的。需要干净状态的宿主就实例化新的——本页的演示和 playground 都是这么做的。同一模块的两个实例拥有相互独立的堆。",
    "contract.views.title": "零拷贝视图，如实陈述",
    "contract.views.body":
      "视图模式的结果是模块内存上的真实类型化数组：不复制，宿主调用 <code>release(view)</code> 之前也不会释放——不调用就是泄漏，<code>liveObjects()</code> 会显示出来。视图就是载荷自己的形状：字节紧排类别上是 <code>Uint8Array</code>，类型化标量数组上是确切的类型化类别（<code>Array[bool]</code> 不能成视图——JS 没有布尔类型化数组）。任何可能增长内存的调用都会让视图失效：增长会让旧内存背后的所有缓冲区脱离。",
    "contract.readme": "安全性，逐条精确陈述——见语言规范 ↗",

    "vite.eyebrow": "你的应用",
    "vite.title": "在你的应用中使用 rho",
    "vite.lede":
      "安装 <code>@play-rho/vite-plugin</code>，像导入其他模块一样导入 <code>.rho</code> 文件：构建时编译、实例化一次，拿到的是带类型的函数。插件会在源码旁写出 <code>.d.ts</code>，让这个 import 在 <code>strict</code> 下通过类型检查——编辑器里也一样，无需插件。",
    "vite.config.caption":
      "一行配置：插件编译每个 <code>.rho</code> import，externs 宿主模块供给边界的另一个方向。",
    "vite.module.caption":
      "模块本体：供 JavaScript 调用的 <code>pub fn</code>，和 rho 回调 JavaScript 的 <code>extern</code>。<code>main()</code> 返回 24。",
    "vite.env.caption":
      "externs 宿主模块：类型来自生成的 <code>AppRhoImports</code> 接口（以模块命名）——写错的宿主函数无法通过编译。",
    "vite.app.caption": "应用侧：import，注册输出函数，双向调用边界。",
    "vite.dts.caption":
      "每次构建都会写到 <code>app.rho</code> 旁边——编辑器里这个 import 无需插件即可通过类型检查。",
    "vite.node.caption":
      "没有打包器：直接运行源码——<code>run</code> 一次调用完成编译与执行，extern 经 <code>typedImports</code> 自动编组（<code>string</code> 参数到手就是解码好的字符串；原始的 <code>imports</code> 形式保留为明确标注的逃生口）。底下正是胶水代码所依托的同一 <code>instantiateRho</code> 运行时。",

    "viteproj.eyebrow": "插件实测",
    "viteproj.title": "一个多文件项目，由插件构建",
    "viteproj.lede":
      "上面展示的都是单模块。这一节的项目有三个文件——<code>app.rho</code> 导入 <code>geometry.rho</code>，后者再导入 <code>util.rho</code>——站点的构建用真实的 <code>vite build</code> 让它们跑过了 <code>@play-rho/vite-plugin</code>：下方的每一份产物都来自那次构建，包括运行的数字。",
    "viteproj.dts.caption":
      "项目里的每个文件都会在 <code>.rho</code> 源码旁得到一份声明文件——应用里的 import 无需编辑器插件即可通过类型检查。",
    "viteproj.output.caption":
      "构建在 Node 里导入发出的模块：<code>scaled(3)</code> 跨过边界，<code>main()</code> 打印并返回状态，之后堆上没有留下任何对象。",

    "twolibs.eyebrow": "多个库",
    "twolibs.title": "两个库，一个应用",
    "twolibs.lede":
      "每个生成的 TypeScript 类型名都以模块名为前缀——<code>geom</code> 声明 <code>GeomRhoModule</code> 和 <code>GeomPoint</code>，<code>gfx</code> 声明 <code>GfxRhoModule</code> 和 <code>GfxPoint</code>——而前缀的来源是一条推导律：设了清单的 <code>module-name</code> 就用它，否则取产物去掉扩展名的文件名（<code>-o out.wasm</code> 的类型名是 <code>OutRhoImports</code>）。于是两个函数同名、结构体同名的库并进同一个 <code>strict</code> 源码，什么都不会撞名——每个库自己的 <code>Point</code> 也仍是自己的类型。",
    "twolibs.app.caption":
      "<code>rho build --lib</code> 写出的那组产物（<code>geom.wasm</code>、<code>geom.js</code>、<code>geom.d.ts</code>、<code>geom.abi.json</code>、一个 <code>package.json</code> 骨架）像普通 npm 包一样并排安装——骨架自带的 <code>package.json</code> 已写明 <code>\"type\": \"module\"</code>，装好的胶水在任何消费方（CommonJS 应用也算）那里都按 ES 模块导入；应用导入的声明文件由真实构建生成，这段一模一样的消费者代码在 <code>strict</code> 下通过类型检查并真实运行。<code>--lib</code> 包是动态形态：它的模块导入共享的 <code>rho.core</code> 表面，因此每个 loader 都要接收一个核心实例（核心提供者构建的导出对象），每个库都对自己的一个核心实例实例化——两个加载只在各自静态数据窗口不相交时才共用一个核心实例（spec/abi.md 第 6 章的每模块窗口律），而这两个包带的是同一个动态基址，所以各自持有一个核心实例。进阶路径也同样写明：<code>rho build --lib --shared</code> 构建的包把 <code>core</code> 变成可选项——调用时不传就由 loader 通过骨架声明的 <code>@play-rho/runtime</code> 包创建默认核心（每库一个核心实例，工具链自带的 core.wasm 只编译一次），<code>--both</code> 则在 <code>.</code> 放这个免配置 loader、在 <code>./core</code> 放显式核心 loader。同一条律也覆盖插件路径：每个 <code>.rho</code> 文件旁的 <code>.d.ts</code> 以文件自己的名字为前缀——<code>app.rho</code> 声明 <code>AppRhoImports</code>——两个源文件的 imports 接口永远不会相遇。",

    "native.eyebrow": "同一个模块",
    "native.title": "原生环境照样运行",
    "native.lede":
      "<code>library.wasm</code> 没有任何浏览器专属的东西。它的导入段只登记 WASI preview1 调用——<code>proc_exit</code>，程序打印或读输入时再加上 <code>fd_write</code>/<code>fd_read</code>——所以同一份字节在纯 WASI 引擎下照样运行，它的导出也接受任何能递给 wasm 一块内存的宿主调用。<code>rho package</code> 会把模块连同源码和类型声明一起打包；压缩包解开就是一个能重新构建的项目。唯一的例外：可选的 <code>oom = \"hook\"</code> 构建导入非标准的 <code>rho.oom</code>，只能在进程内运行。",
    "native.cli.caption":
      "纯 wasmtime 是契约：默认构建的模块只导入标准 WASI，不需要任何链接器旗标——进程退出码就是 <code>main()</code> 的返回值。<code>rho run library.rho --wasmtime</code> 走的就是同一条路。带 extern 的模块是例外：wasmtime 会拒绝它——在其他宿主里，它的宿主函数随导入对象一起提供。",
    "native.node.caption":
      "宿主里没有 rho 代码：导入对象供给导入段登记的那一个调用，标量导出直接作答。字符串和缓冲区经由 <code>rho_abi_alloc</code>/<code>rho_abi_free</code> 过边界——上面的胶水代码替你实现了它。node 的 WASI 是程序路径的现成宿主；带 extern 的模块把宿主函数并入导入对象后，也一样运行。",

    // 与上方 en 一一对应的卡片题注。
    "interop.card.glue.excerpt": "library.js — 节选",
    "interop.card.node.raw": "app.mjs — 无需胶水，无需编译器运行时",
    "interop.card.vite.dts": "app.rho.d.ts — 随构建生成在源码旁",
    "interop.card.vite.appjs": "app.mjs — 无需打包器",
    "interop.card.viteproj.dts": "app.rho.d.ts — 写在源码旁",
    "interop.card.viteproj.node": "node — 运行发出的模块",
    "interop.card.twolibs.app": "app.mts — 两个 rho 库，一个 strict 源码",

    "node.eyebrow": "Node，无需打包器",
    "node.title": "直接从 Node 运行源码",
    "node.lede":
      "Node 项目可以直接导入 <code>.rho</code> 文件：<code>@play-rho/register</code> 挂入 Node 的模块加载器，在导入时完成编译，返回的正是上文各构建所生成的胶水代码 —— 每个 <code>pub fn</code> 一个函数，外加 <code>main</code>、<code>liveObjects</code> 和 <code>setWrite</code>，整个模块对象作为默认导出。源码上方的 <code>rho.toml</code> 决定编译方式（构建选项、依赖关系、<code>[web]</code> 胶水配置）；没有清单时，文件按单文件程序编译，与 <code>rho run</code> 一样携带内建 <code>std</code> 依赖。",
    "node.card.app.name": "app.mjs —— 导入即全部配置",
    "node.app.caption":
      "同一个文件既可经 vite 插件构建，也可走这里的导入 —— 一套边界，两种宿主。<code>setWrite</code> 可将程序输出指向任何位置，<code>liveObjects</code> 是泄漏计数器；多文件项目、其 <code>rho.toml</code> 依赖与一等 std 导入，全部按 CLI 的解析规则解析。",
    "node.card.refusal.name": "node —— 损坏的文件以诊断信息拒绝",
    "node.refusal.caption":
      "编译不过的文件会以编译器自己的诊断拒绝导入 —— 文件、行:列、指示行，作为错误消息呈现。绝不是原始的引擎崩溃，绝不会留下半初始化的模块；损坏的 <code>rho.toml</code> 与未配置的 <code>extern</code> 同样如此。",
    "node.card.esbuild.name": "build.mjs —— 同一文件经 esbuild 构建",
    "node.esbuild.caption":
      "对必须产出打包结果的构建，<code>@play-rho/esbuild-plugin</code> 在构建时编译同一导入并生成同样的胶水；发出的模块在 Node 与浏览器中都能运行。Rollup 只需几行即可包一层插件（其 README 附带封装），而 <code>.rho</code> 的编译错误会作为携带相同诊断的 esbuild 构建失败呈现。",
  },
};
