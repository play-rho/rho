/**
 * The publishing page's own copy (English + Simplified Chinese): the
 * library artifact set, the two shapes, versioning, npm publication, the
 * source-package path (rho pack), and the hosts a module runs on.
 */

import type { Copy } from "./i18n.js";

export const PUBLISHING_COPY: Copy = {
  en: {
    "page.title": "rho — publishing and hosts",
    "page.meta":
      "Publishing a rho library: the dist/ artifact set, the standalone and shared shapes, versioning, npm publish, the source-package path with rho pack, and the hosts — Node, the browser, wasmtime — one source builds into.",
    "publishing.eyebrow": "Publishing & hosts",
    "publishing.head": "Publish it, <em>then run it everywhere</em>",
    "publishing.lede":
      "One source, several artifact paths: the npm library a TypeScript consumer imports, the WASI command a WASI engine runs, the component face other hosts bind. This page walks the library set end to end and names the commands for each host.",

    "publishing.artifacts.title": "The artifact set",
    "publishing.artifacts.body":
      "<code>rho build --lib</code> roots the wasm's exports on the entry module's <code>pub fn</code>s alone — everything without <code>pub</code> stays private, and unused private code is tree-shaken out of the build; a <code>pub const</code> marks the module's rho-side surface for importers and <code>rho doc</code>, and never becomes a wasm export. The set lands in <code>dist/</code>: the static <code>&lt;name&gt;.wasm</code>, the ES-module glue <code>&lt;name&gt;.js</code> (the import initializes the module once and answers one validated method per export, the module object as the default export, a direct named export beside the named <code>load&lt;Name&gt;</code>, whose options carry the host-managed overrides — <code>write</code>, <code>read</code>, <code>imports</code>), the declarations <code>&lt;name&gt;.d.ts</code>, <code>&lt;name&gt;.abi.json</code> — the memory and boundary signatures a host reads without parsing the wasm — and the publish manifest <code>package.json</code>, which carries no toolchain marker: the wasm's own <code>rho_abi</code> section is the one ABI record. Publish the set whole; the registry never sees the sources.",

    "publishing.shapes.title": "Standalone or shared",
    "publishing.shapes.body":
      "The default shape is <strong>standalone</strong>: one wasm carries its own runtime copy, the glue reads the sibling wasm, the consumer loads with no options — the right default for a library shipped on its own. When several rho libraries ship into one app, <code>rho build --lib --shared</code> makes each import the runtime instead of embedding it: the glue acquires a core through the <code>@play-rho/runtime</code> package, or takes <code>options.core</code> from a host that owns the runtime, so one runtime instance serves every library — the core's major/minor pair must meet each module's requirement, and the refusal names both sides; the shared glue keeps the callable loader, with <code>load&lt;Name&gt;FromUrl</code> as its default export. <code>--both</code> writes the two loaders beside one wasm.",

    "publishing.publish.title": "Version, pack, publish",
    "publishing.publish.body":
      "The version is the manifest's: <code>[package] version</code> in <code>rho.toml</code> is the npm version the artifact set publishes. Move it by semver — patch for a fix with the same surface, minor for a new export, major for a boundary-breaking change — and bump before every publish; npm refuses a version that is already published. <code>npm run pack</code> (the scaffold's script: <code>rho build --lib</code>, then <code>npm pack</code> over <code>dist/</code>) writes the tarball; <code>npm publish ./dist/&lt;name&gt;-&lt;version&gt;.tgz</code> ships it — the <code>./</code> matters: bare, npm reads the slash shape as a GitHub <code>owner/repo</code> shorthand and never sees the tarball.",

    "publishing.sources.title": "Source packages: rho pack",
    "publishing.sources.body":
      "Packages that ship rho sources — <code>@play-rho/std</code>, the <code>@rho-libs/*</code> extension libraries — publish differently: <code>rho pack</code> stages the npm publication from <code>rho.toml</code> alone into <code>target/pack/</code> (identity, dependencies keyed by their npm names, the source tree, README and LICENSE), and <code>npm pack</code> inside the staging directory writes the tarball. A consumer declares the dependency in its <code>rho.toml</code>, installs it with npm, and imports under the unscoped name; the <a href=\"../modules/\">modules</a> page shows the manifest spellings.",

    "publishing.hosts.title": "The hosts",
    "publishing.hosts.body":
      "One source builds into every artifact path. The <strong>npm library</strong> runs where an ES module runs — Node, the browser page, a bundler's build. The <strong>WASI command</strong> runs under any WASI preview1 engine: <code>rho run app.wasm</code> in the in-process engine, <code>rho run app.wasm --wasmtime</code> under wasmtime. The <strong>component</strong> face (<code>rho build --component</code>) wraps the module with the component-model adapters and a WIT world spelling the <code>#[export]</code> surface, for hosts that bind components. The full matrix — engines, feature tiers, per-host commands — is <a href=\"https://github.com/play-rho/rho/blob/master/docs/hosts.md\" rel=\"noopener noreferrer\">docs/hosts.md</a>, and the <a href=\"../interop/\">interop</a> page walks the JavaScript boundary itself.",

    "publishing.hosts.th.artifact": "Artifact path",
    "publishing.hosts.th.runs": "Runs under",
    "publishing.hosts.th.command": "The command",
    "publishing.hosts.r1.artifact": "the npm library",
    "publishing.hosts.r1.runs": "Node, the browser, a bundler's build",
    "publishing.hosts.r2.artifact": "the WASI command",
    "publishing.hosts.r2.runs": "the in-process engine, wasmtime, WASI preview1 hosts",
    "publishing.hosts.r3.artifact": "the component face",
    "publishing.hosts.r3.runs": "hosts that bind components",

    "publishing.next.title": "Where next",
    "publishing.next.body":
      "The <a href=\"../cli/\">CLI reference</a> spells every flag <code>rho build</code> and <code>rho pack</code> take; the <a href=\"../start/\">getting-started</a> page runs the whole library path once; the <a href=\"../faq/\">FAQ</a> answers the boundary questions (an i64 is a bigint, a view is a borrow, dispose once).",
  },

  zh: {
    "page.title": "rho — 发布与宿主",
    "page.meta":
      "发布一个 rho 库：dist/ 产物集、standalone 与 shared 两种形状、版本管理、npm publish、用 rho pack 走源码包的路径，以及一份源码构建出的各宿主——Node、浏览器、wasmtime。",
    "publishing.eyebrow": "发布与宿主",
    "publishing.head": "发布出去，<em>处处运行</em>",
    "publishing.lede":
      "一份源码，多条产物路径：TypeScript 消费者导入的 npm 库、WASI 引擎运行的 WASI 命令、其他宿主绑定的 component 面。这一页把库的产物集完整走一遍，并给出每个宿主的命令。",

    "publishing.artifacts.title": "产物集",
    "publishing.artifacts.body":
      "<code>rho build --lib</code> 只把入口模块的 <code>pub fn</code> 作为 wasm 导出的根——没有 <code>pub</code> 的一切保持私有，未用的私有代码会在构建中被摇掉；<code>pub const</code> 标记模块面向导入方的 rho 侧表面，供 <code>rho doc</code> 使用，永远不会成为 wasm 导出。产物集落在 <code>dist/</code>：静态的 <code>&lt;name&gt;.wasm</code>、ES 模块胶水 <code>&lt;name&gt;.js</code>（导入时初始化一次模块，每个导出回答一个经过校验的方法，模块对象是默认导出，旁边还有同名直接导出与具名的 <code>load&lt;Name&gt;</code>，其选项承载宿主管理的覆盖项——<code>write</code>、<code>read</code>、<code>imports</code>）、声明文件 <code>&lt;name&gt;.d.ts</code>、<code>&lt;name&gt;.abi.json</code>——宿主不必解析 wasm 就能读到的内存与边界签名——以及发布清单 <code>package.json</code>，它不带任何工具链标记：wasm 自己的 <code>rho_abi</code> 节是唯一的 ABI 记录。整套一起发布；registry 永远看不到源码。",

    "publishing.shapes.title": "standalone 还是 shared",
    "publishing.shapes.body":
      "默认形状是 <strong>standalone</strong>：一个 wasm 自带运行时副本，胶水读取旁边的 wasm，消费者无需任何选项即可加载——单独发布的库就该用这个默认。当多个 rho 库进入同一个应用时，<code>rho build --lib --shared</code> 让每个库改为导入运行时而不是内嵌它：胶水经 <code>@play-rho/runtime</code> 包取得核心，或从拥有运行时的宿主接收 <code>options.core</code>，一个运行时实例服务所有库——核心的 major/minor 对必须满足每个模块的要求，拒绝时会同时点名两边；shared 形状的胶水保留可调用的加载器，以 <code>load&lt;Name&gt;FromUrl</code> 为默认导出。<code>--both</code> 在一个 wasm 旁写出两种加载器。",

    "publishing.publish.title": "版本、打包、发布",
    "publishing.publish.body":
      "版本是清单的：<code>rho.toml</code> 里的 <code>[package] version</code> 就是产物集发布的 npm 版本。按语义化版本推进——同表面的修复进 patch，新导出进 minor，破坏边界的改动进 major——并在每次发布前先升版本；npm 拒绝已经发布过的版本。<code>npm run pack</code>（脚手架的脚本：<code>rho build --lib</code>，再对 <code>dist/</code> 跑 <code>npm pack</code>）写出 tarball；<code>npm publish ./dist/&lt;name&gt;-&lt;version&gt;.tgz</code> 把它发出去——<code>./</code> 不能省：裸写时 npm 把斜杠形状读成 GitHub 的 <code>owner/repo</code> 简写，根本看不到 tarball。",

    "publishing.sources.title": "源码包：rho pack",
    "publishing.sources.body":
      "发布 rho 源码的包——<code>@play-rho/std</code> 与 <code>@rho-libs/*</code> 扩展库——走另一条路：<code>rho pack</code> 只依据 <code>rho.toml</code> 把 npm 发布内容暂存到 <code>target/pack/</code>（身份、按 npm 名为键的依赖、源码树、README 与 LICENSE），在暂存目录里 <code>npm pack</code> 写出 tarball。消费者在自己的 <code>rho.toml</code> 里声明依赖，用 npm 安装，按不带作用域的名字导入；<a href=\"../modules/\">模块</a>页展示了清单的写法。",

    "publishing.hosts.title": "宿主",
    "publishing.hosts.body":
      "一份源码构建出每条产物路径。<strong>npm 库</strong>在 ES 模块能跑的地方都能跑——Node、浏览器页面、打包器的构建。<strong>WASI 命令</strong>在任何 WASI preview1 引擎下运行：进程内引擎用 <code>rho run app.wasm</code>，wasmtime 用 <code>rho run app.wasm --wasmtime</code>。<strong>component</strong> 面（<code>rho build --component</code>）为模块包上 component-model 适配器和一个描述 <code>#[export]</code> 表面的 WIT world，供绑定 component 的宿主使用。完整矩阵——引擎、特性层级、逐宿主命令——在 <a href=\"https://github.com/play-rho/rho/blob/master/docs/hosts.md\" rel=\"noopener noreferrer\">docs/hosts.md</a>，JavaScript 边界本身由<a href=\"../interop/\">互通</a>页详细讲解。",

    "publishing.hosts.th.artifact": "产物路径",
    "publishing.hosts.th.runs": "运行于",
    "publishing.hosts.th.command": "命令",
    "publishing.hosts.r1.artifact": "npm 库",
    "publishing.hosts.r1.runs": "Node、浏览器、打包器的构建",
    "publishing.hosts.r2.artifact": "WASI 命令",
    "publishing.hosts.r2.runs": "进程内引擎、wasmtime、WASI preview1 宿主",
    "publishing.hosts.r3.artifact": "component 面",
    "publishing.hosts.r3.runs": "绑定 component 的宿主",

    "publishing.next.title": "接下来",
    "publishing.next.body":
      "<a href=\"../cli/\">CLI 参考</a>逐条列出 <code>rho build</code> 与 <code>rho pack</code> 的每个旗标；<a href=\"../start/\">快速上手</a>页把整条库路径完整跑一遍；<a href=\"../faq/\">常见问题</a>回答边界上的疑问（i64 是 bigint，view 是借用，dispose 只此一次）。",
  },
};
