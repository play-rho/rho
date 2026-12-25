/**
 * The glossary page's own copy (English + Simplified Chinese): the rho
 * words a newcomer meets, each defined once — host, boundary, module,
 * extern, glue, handle, receiver, view, dynamic (both senses: the trait
 * object and the JavaScript value held opaque across the boundary),
 * package projection — with the plain meaning the rest of the docs then
 * use. This page is the one canonical glossary; a term a document must
 * keep is defined here and linked, never redefined elsewhere.
 */

import type { Copy } from "./i18n.js";

export const GLOSSARY_COPY: Copy = {
  en: {
    "page.title": "rho — the glossary",
    "page.meta":
      "The rho words a newcomer meets, each defined once: host, boundary, module, extern, glue, handle, receiver, view, dynamic (both senses), package projection — the shared vocabulary the guide, the errors page and the interop page then use.",
    "glossary.eyebrow": "Glossary",
    "glossary.head": "The words <em>rho uses its own way</em>",
    "glossary.lede":
      "Ten words carry rho's specific meanings — and one of them, dynamic, carries two senses. Each is defined here once; the rest of the docs use the same word the same way, and link here on first use.",

    "glossary.host.title": "Host",
    "glossary.host.body":
      "The program a rho module runs inside: a browser page, a Node process, a wasm engine such as wasmtime, an Electron app. The host loads the module, supplies the imports the module declares (<code>extern</code> declarations), and decides when the module's functions run. The same module runs under many hosts — that is the point of compiling to WebAssembly.",

    "glossary.boundary.title": "Boundary",
    "glossary.boundary.body":
      "The crossing point between a rho module and its host. The declared side of the crossing is the module's <code>rho_abi</code> section — the exported and imported signatures — and values that cross are converted by one value table — numbers, strings, bytes, callbacks, handles — every crossing validated by name before anything moves, so a wrong argument is refused with the parameter's name instead of trapping inside the module. The generated glue (<code>&lt;name&gt;.js</code> and <code>&lt;name&gt;.d.ts</code>) is the boundary's concrete shape; <code>liveObjects()</code>, the module's exit-time leak counter, is how a crossing proves it left nothing behind.",

    "glossary.module.title": "Module",
    "glossary.module.body":
      "One compiled unit of rho code: a source file compiled to a <code>.wasm</code> binary with its own imports, exports and <code>rho_abi</code> section. A project's <code>rho.toml</code> manifest says how the project's modules are reached by name — <code>import \"geometry/vector\"</code> resolves through the manifest's declared source roots.",

    "glossary.extern.title": "Extern",
    "glossary.extern.body":
      "An import a module declares from a host namespace: <code>extern \"ns\" fn draw(c: canvas);</code> says the module needs the host to supply <code>draw</code> under the <code>ns</code> namespace. The host binds each extern at instantiation; a binding the host cannot supply refuses the module with a named error.",

    "glossary.glue.title": "Glue",
    "glossary.glue.body":
      "The generated JS/TS module that loads a compiled <code>.wasm</code> beside itself and implements the boundary on the host side: the load gates, the value conversions, the handle classes and the error classes. It is what <code>import mod from \"./app.rho\"</code> (vite, esbuild, webpack) or the standalone package hands a JS/TS caller. The glue is generated output — a project edits its rho sources and its <code>rho.toml</code>, never the glue.",

    "glossary.handle.title": "Handle",
    "glossary.handle.body":
      "A host-side object that stands for a live rho value across the boundary. A <code>#[export(handle)]</code> struct gets a generated JavaScript class: constructing it hands the host a reference the class holds, the type's <code>pub</code> methods are the members, and <code>dispose()</code> (or a TypeScript <code>using</code> block, via <code>[Symbol.dispose]</code>) releases it once. The module's reference counting keeps the object alive until that release — a handle never dangles. Using a handle after dispose is refused by name.",

    "glossary.receiver.title": "Receiver",
    "glossary.receiver.body":
      "The value a method is called on — <code>self</code> in the method's header. A plain <code>self</code> takes the value; <code>mut self</code> marks the mutating methods, which borrow the caller's object in place, so its binding stays fully usable after every call. The receiver of a <code>mut</code> call must be a mutable place: a <code>let mut</code> binding, or a field chain over one.",

    "glossary.view.title": "View",
    "glossary.view.body":
      "A borrow over another value's live memory. <code>xs[start..end]</code> yields a <code>Slice[T]</code> — a small header over the owner's storage, not a copy: reads and writes go straight to the live elements, so growth through another alias is visible, and the view cannot outlive the owner's scope. Out-of-range access traps with a located record, never clamps. On the host side of the boundary the same idea returns as the generated glue's typed-array views over linear memory — a borrow of the module's memory, not a copy of it.",

    "glossary.dynamic.title": "Dynamic (dyn Trait)",
    "glossary.dynamic.body":
      "A trait object: <code>dyn Trait</code> boxes a value behind a vtable so one collection can hold every implementation of a trait, and a call through the box reaches the implementation of the value inside. Dispatch happens at call time and costs a vtable hop. Where the set of types is fixed and known, a generic with a bound keeps every call statically dispatched — reach for <code>dyn</code> when the values only arrive together at run time.",

    "glossary.dynamicvalue.title": "dynamic (a JavaScript value)",
    "glossary.dynamicvalue.body":
      "The other dynamic: rho's type for a JavaScript value carried across the boundary without a declared shape. A <code>dynamic</code> parameter or result crosses held opaque — no struct, no signature, no type information on the wire. The module reaches into the value through the runtime's bridge (get, set, index, call, iterate) and converts a leaf with <code>as T</code> or, falling back, <code>as? T</code> (a <code>Result[T, JsError]</code>). Anything the bridge cannot spell refuses with a named error instead of guessing.",

    "glossary.projection.title": "Package projection",
    "glossary.projection.body":
      "The npm <code>package.json</code> a rho package's <code>rho.toml</code> generates. The manifest is the authored authority — identity, version, dependencies, files — and the projection is derived from it: <code>rho sync</code> regenerates the copy, <code>rho sync --check</code> fails when a tracked copy drifts, <code>rho pack</code> stages the npm publication from the manifest alone. A compiled library's projection is generated into <code>dist/</code> by <code>rho build --lib</code>. One direction, always: manifest to package.json.",

    "glossary.next.title": "Where next",
    "glossary.next.body":
      "The <a href=\"../start/\">getting-started</a> page uses most of these words in one pass; the <a href=\"../interop/\">interop</a> page shows the boundary and the handles live; the <a href=\"../modules/\">modules</a> page works the manifest and its projection.",
  },

  zh: {
    "page.title": "rho — 术语表",
    "page.meta":
      "新手会遇到的 rho 专属词汇，各定义一次：host（宿主）、boundary（边界）、module（模块）、extern（外部函数）、glue（胶水）、handle（句柄）、receiver（接收者）、view（视图）、dynamic（两个义项）、package projection（包投影）——指南、错误页与互通页随后都按这里的用法使用它们。",
    "glossary.eyebrow": "术语表",
    "glossary.head": "rho <em>自成一义的词</em>",
    "glossary.lede":
      "十个词承载了 rho 的特定含义——其中 dynamic 一词有两个义项。每个在这里只定义一次；其余文档以同样的方式使用同一个词，并在首次出现时链接到这里。",

    "glossary.host.title": "宿主（Host）",
    "glossary.host.body":
      "rho 模块在其内部运行的程序：浏览器页面、Node 进程、wasmtime 这样的 wasm 引擎、Electron 应用。宿主加载模块，提供模块声明的导入（<code>extern</code> 声明），并决定模块的函数何时运行。同一个模块可以运行在许多宿主之下——这正是编译到 WebAssembly 的意义。",

    "glossary.boundary.title": "边界（Boundary）",
    "glossary.boundary.body":
      "rho 模块与其宿主之间的交汇点。跨越的声明侧是模块的 <code>rho_abi</code> 段——导出与导入的签名；跨过边界的值由同一张值表转换——数字、字符串、字节、回调、句柄——且每一次跨越都先按名字校验再移动任何东西，所以错误的参数会带着参数名被拒绝，而不是在模块内部落入陷阱。生成的胶水（<code>&lt;name&gt;.js</code> 与 <code>&lt;name&gt;.d.ts</code>）就是边界的具体形状；<code>liveObjects()</code>——模块退出时的泄漏计数——是一次跨越证明自己没留下任何东西的方式。",

    "glossary.module.title": "模块（Module）",
    "glossary.module.body":
      "rho 代码的一个编译单元：一个源文件编译成一个 <code>.wasm</code> 二进制，带着自己的导入、导出与 <code>rho_abi</code> 段。项目的 <code>rho.toml</code> 清单写明项目的模块如何按名字找到——<code>import \"geometry/vector\"</code> 经清单声明的源根解析。",

    "glossary.extern.title": "外部函数（Extern）",
    "glossary.extern.body":
      "模块向宿主命名空间声明的导入：<code>extern \"ns\" fn draw(c: canvas);</code> 表示模块需要宿主在 <code>ns</code> 命名空间下提供 <code>draw</code>。宿主在实例化时绑定每个 extern；宿主给不了的绑定会按名拒绝模块。",

    "glossary.glue.title": "胶水（Glue）",
    "glossary.glue.body":
      "生成的 JS/TS 模块，在自己旁边加载编译好的 <code>.wasm</code>，并在宿主一侧实现边界：加载门、值转换、句柄类与错误类。它就是 <code>import mod from \"./app.rho\"</code>（vite、esbuild、webpack）或独立包交给 JS/TS 调用者的东西。胶水是生成的产物——项目只编辑自己的 rho 源与 <code>rho.toml</code>，从不编辑胶水。",

    "glossary.handle.title": "句柄（Handle）",
    "glossary.handle.body":
      "在宿主一侧代表一个存活 rho 值的对象。带 <code>#[export(handle)]</code> 的 struct 会得到一个生成的 JavaScript 类：构造它时把引用交到宿主手里、由类持有，该类型的 <code>pub</code> 方法就是成员，<code>dispose()</code>（或经 <code>[Symbol.dispose]</code> 的 TypeScript <code>using</code> 块）一次性释放它。模块的引用计数把对象养到那一次释放为止——句柄从不悬空。释放之后再使用句柄会被按名拒绝。",

    "glossary.receiver.title": "接收者（Receiver）",
    "glossary.receiver.body":
      "方法被调用时所针对的值——方法头里的 <code>self</code>。普通的 <code>self</code> 拿走值；<code>mut self</code> 标记会修改的方法，它就地借用调用者的对象，因此每次调用之后其绑定依然完全可用。<code>mut</code> 调用的接收者必须是一个可变位置：<code>let mut</code> 绑定，或者经由其字段的链。",

    "glossary.view.title": "视图（View）",
    "glossary.view.body":
      "对另一个值的存活内存的借用。<code>xs[start..end]</code> 给出 <code>Slice[T]</code>——架在所有者存储上的一小块头部，而不是拷贝：读写直达活着的元素，因此经另一别名发生的增长是可见的，视图也不会活得比所有者的作用域更久。越界访问以带位置的记录落入陷阱，绝不静默截断。在边界的宿主一侧，同一个想法以生成胶水对线性内存的类型化数组视图回到你手里——借用模块的内存，而不是拷贝它。",

    "glossary.dynamic.title": "动态分发（dyn Trait）",
    "glossary.dynamic.body":
      "trait 对象：<code>dyn Trait</code> 把值装箱到 vtable 之后，让一个集合装下某个 trait 的全部实现，经过装箱的调用会抵达里面那个值自己的实现。分派发生在调用时，代价是一次 vtable 跳转。当类型的集合固定且已知时，带约束的泛型让每次调用都静态分派——只有当值要到运行时才凑到一起时，才伸手拿 <code>dyn</code>。",

    "glossary.dynamicvalue.title": "dynamic（一个 JavaScript 值）",
    "glossary.dynamicvalue.body":
      "另一个 dynamic：rho 用来承载跨边界 JavaScript 值的类型，不声明形状。<code>dynamic</code> 参数或结果以不透明方式跨越——没有结构体、没有签名、线上不带类型信息。模块经运行时的桥（get、set、index、call、iterate）探入值内部，叶子上用 <code>as T</code> 转换，退而求其次用 <code>as? T</code>（一个 <code>Result[T, JsError]</code>）。桥拼不出的东西会带着名字拒绝，而不是瞎猜。",

    "glossary.projection.title": "包投影（Package projection）",
    "glossary.projection.body":
      "由 rho 包的 <code>rho.toml</code> 生成的 npm <code>package.json</code>。清单是编写态的权威——身份、版本、依赖、文件——投影从它推导：<code>rho sync</code> 重新生成副本，<code>rho sync --check</code> 在受管副本漂移时失败，<code>rho pack</code> 只依据清单准备 npm 发布。编译型库的投影由 <code>rho build --lib</code> 生成进 <code>dist/</code>。方向只有一个：清单到 package.json。",

    "glossary.next.title": "接下来",
    "glossary.next.body":
      "<a href=\"../start/\">快速上手</a>页一口气用到这里的多数词；<a href=\"../interop/\">互通</a>页现场展示边界与句柄；<a href=\"../modules/\">模块</a>页操作清单与它的投影。",
  },
};
