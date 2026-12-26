/**
 * The modules page's own copy (English + Simplified Chinese): modules and
 * imports, the rho.toml manifest, dependencies (std, the extension
 * libraries, vendored paths), and the npm publication projection.
 */

import type { Copy } from "./i18n.js";

export const MODULES_COPY: Copy = {
  en: {
    "page.title": "rho — modules, rho.toml and packages",
    "page.meta":
      "How a rho project is put together: modules and imports, the rho.toml manifest, dependencies — the standard library, the extension libraries, vendored paths — and the npm package.json that projects from the manifest.",
    "modules.eyebrow": "Modules & packages",
    "modules.head": "Modules, <em>rho.toml</em> and packages",
    "modules.lede":
      "A program grows from one file to a project: files import files, a manifest names the package and its dependencies, and npm carries the packages. This page is the map — the guide's modules and projects sections run the language side.",

    "modules.units.title": "Modules and imports",
    "modules.units.body":
      "A file is a module; its stem is its name. <code>import \"geometry\";</code> pulls the sibling <code>geometry.rho</code> in, and every imported item is used through the module — <code>geometry.triangle(6, 4)</code>. Nothing re-exports: each file imports what it uses, and a cycle would be a compile error naming the chain. A directory with a <code>mod.rho</code> inside is a module too, and an import can name a dependency's module (<code>import \"std/json\";</code>, <code>import \"graphics/color\";</code>).",

    "modules.manifest.title": "The manifest: rho.toml",
    "modules.manifest.body":
      "<code>rho.toml</code> at the project root is the authored authority: the package's name and version, the entry (the default is <code>src/main.rho</code>; a library names its entry explicitly and has no main), the dependencies, and the optional <code>[build]</code> keys — memory, debugging, leak policy — with named <code>[profiles.&lt;name&gt;]</code> tables a command selects. Every key is optional; the scaffold writes the common ones as commented-out lines to edit.",

    "modules.deps.title": "Dependencies",
    "modules.deps.body":
      "A dependency maps a name to a source. A path inside the project (<code>geom = \"vendor/geom\"</code>) vendors a package's directory — paths stay inside the project. A published library is consumed the same way: copy its directory under <code>vendor/</code> and name it in <code>[dependencies]</code> (<code>sample = \"vendor/sample\"</code>); an import then spells the dependency's name with the module's path under it (<code>import \"sample/sample\";</code>). The <code>{ npm = \"…\" }</code> spelling names an installed npm package: <code>npm install</code> fetches it, the compiler never does. The standard library is no exception — importing <code>std/…</code> requires declaring <code>@play-rho/std</code> and installing it, and an undeclared import is refused with the exact lines to add. Extension libraries (<code>@rho-libs/csv</code>, <code>@rho-libs/graphics</code>, …) resolve the same way: the npm scope is the package identity, the unscoped name is the import path.",

    "modules.projection.title": "The npm projection",
    "modules.projection.body":
      "A package that ships rho sources — <code>@play-rho/std</code>, every <code>@rho-libs/*</code> — publishes a <code>package.json</code> projected from its <code>rho.toml</code>: identity, version, dependencies and the file list all derive from the manifest, never drift from it. <code>rho sync</code> regenerates the projection; <code>rho sync --check</code> fails when a tracked copy no longer carries the manifest's answers; <code>rho pack</code> stages the npm publication from the manifest alone. A compiled library is the other shape — its published <code>package.json</code> is generated into <code>dist/</code> by <code>rho build --lib</code>, and the <a href=\"../publishing/\">publishing</a> page walks it.",

    "modules.next.title": "Where next",
    "modules.next.body":
      "The <a href=\"../publishing/\">publishing</a> page continues with the artifact set and the hosts; the <a href=\"../guide/\">guide</a>'s modules section runs multi-file programs; the <a href=\"../cli/\">CLI reference</a> spells every command the manifest drives.",
  },

  zh: {
    "page.title": "rho — 模块、rho.toml 与包",
    "page.meta":
      "一个 rho 项目如何组织：模块与导入、rho.toml 清单、依赖——标准库、扩展库、vendored 路径——以及从清单投影出的 npm package.json。",
    "modules.eyebrow": "模块与包",
    "modules.head": "模块、<em>rho.toml</em> 与包",
    "modules.lede":
      "程序从一个文件长成一个项目：文件导入文件，清单写下包名与依赖，npm 负责搬运包。这一页是地图——语言侧的运行演示在指南的模块与项目小节。",

    "modules.units.title": "模块与导入",
    "modules.units.body":
      "一个文件就是一个模块；文件名的词干是模块名。<code>import \"geometry\";</code> 把同目录的 <code>geometry.rho</code> 引进来，每个导入的条目都经由模块使用——<code>geometry.triangle(6, 4)</code>。没有转发导入：每个文件导入自己用到的，环状导入会被编译器拒绝并点名这条链。带 <code>mod.rho</code> 的目录同样是模块，导入也可以指向依赖的模块（<code>import \"std/json\";</code>、<code>import \"graphics/color\";</code>）。",

    "modules.manifest.title": "清单：rho.toml",
    "modules.manifest.body":
      "项目根的 <code>rho.toml</code> 是编写态的权威：包的名称与版本、入口（默认 <code>src/main.rho</code>；库显式指明入口且没有 main）、依赖，以及可选的 <code>[build]</code> 键——内存、调试、泄漏策略——加上命令可选用的 <code>[profiles.&lt;name&gt;]</code> 具名表。每个键都可省略；脚手架把常用的写成注释行，改起来就是打开注释。",

    "modules.deps.title": "依赖",
    "modules.deps.body":
      "一个依赖把名字映射到来源。项目内的路径（<code>geom = \"vendor/geom\"</code>)把包目录收进 vendored——路径必须留在项目内。发布的库也这样消费：把它的目录复制到 <code>vendor/</code> 下，在 <code>[dependencies]</code> 里写上它（<code>sample = \"vendor/sample\"</code>）；导入时写依赖名加上模块在它下面的路径（<code>import \"sample/sample\";</code>）。<code>{ npm = \"…\" }</code> 写法指向一个已安装的 npm 包：<code>npm install</code> 负责取回，编译器从不联网。标准库也不例外——导入 <code>std/…</code> 要求先声明 <code>@play-rho/std</code> 并安装它，未声明的导入会被拒绝，并给出要添加的确切两行。扩展库（<code>@rho-libs/csv</code>、<code>@rho-libs/graphics</code> 等）以同样方式解析：npm 作用域是包身份，不带作用域的名字是导入路径。",

    "modules.projection.title": "npm 投影",
    "modules.projection.body":
      "发布 rho 源码的包——<code>@play-rho/std</code> 与每个 <code>@rho-libs/*</code>——发布的 <code>package.json</code> 由它的 <code>rho.toml</code> 投影而来：身份、版本、依赖和文件清单都从清单推导，不会漂移。<code>rho sync</code> 重新生成投影；<code>rho sync --check</code> 在受管副本不再携带清单的答案时失败；<code>rho pack</code> 只依据清单来准备 npm 发布。编译型库是另一种形状——它发布的 <code>package.json</code> 由 <code>rho build --lib</code> 生成进 <code>dist/</code>，<a href=\"../publishing/\">发布</a>页会走完这条路。",

    "modules.next.title": "接下来",
    "modules.next.body":
      "<a href=\"../publishing/\">发布</a>页接着讲产物集与各宿主；<a href=\"../guide/\">语言指南</a>的模块小节会运行多文件程序；<a href=\"../cli/\">CLI 参考</a>逐条列出清单驱动的每条命令。",
  },
};
