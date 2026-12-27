/**
 * The getting-started page's own copy (English + Simplified Chinese).
 * The page opens the docs section: an empty directory at the top, a
 * tested, built, JavaScript-consumed rho library at the bottom, and
 * every command shown is one the page's own checks run.
 */

import type { Copy } from "./i18n.js";

export const START_COPY: Copy = {
  en: {
    "page.title": "rho — getting started",
    "page.meta":
      "From an empty directory to a tested, built, JavaScript-consumed rho library: scaffold a project, test it, build the npm artifact set, pack it, install the tarball, and call it from TypeScript — every command on the page is one that runs.",
    "start.eyebrow": "Getting started",
    "start.head": "From an empty directory to <em>a library on npm</em>",
    "start.lede":
      "One path, in order: install the command, scaffold, test, build, pack, install the tarball somewhere else, call it from TypeScript. Every command this page shows is one that runs — follow along in a terminal and you end with a consumer importing your library.",

    "start.install.title": "Install the command",
    "start.install.body":
      "Node.js 24 or newer is the only requirement. One <code>npm install -g @play-rho/cli</code> puts the <code>rho</code> command on your <code>PATH</code> — your shell and your npm scripts see the same <code>rho</code>. A rho project adds a library by package name: <code>rho add @play-rho/std</code> records the manifest's dependency and installs it in one step.",

    "start.first.title": "Your first program",
    "start.first.body":
      "<code>rho init</code> scaffolds a project: the manifest <code>rho.toml</code>, the entry <code>src/main.rho</code>, a smoke test <code>src/main.test.rho</code>, a README and a <code>.gitignore</code> for <code>/target</code>. <code>rho run</code> inside it compiles the project and runs <code>main()</code>.",

    "start.test.title": "Test it",
    "start.test.body":
      "<code>rho test</code> runs every <code>*.test.rho</code> under the project. A test's verdict is its run's exit status: <code>main</code> returns 0 when the checks passed, 1 with the failure printed when one did not. The scaffold's suite checks the compiler before you write a line.",

    "start.library.title": "Turn it into a library",
    "start.library.body":
      "<code>rho init --lib</code> scaffolds the library shape: no <code>main</code> — a library exports functions, it does not run. The public module's <code>pub fn</code>s are the exports; <code>rho test</code> runs the suite beside the module. The card below calls the scaffold's two functions from a <code>main</code> once, so you can see them work before the host ever does.",

    "start.build.title": "Build and pack",
    "start.build.body":
      "<code>npm run build</code> (it runs <code>rho build --lib</code>) writes the publishable set into <code>dist/</code>: the static <code>sample.wasm</code>, the ES-module glue <code>sample.js</code> — one validated method per export — the declarations <code>sample.d.ts</code>, the ABI record <code>sample.abi.json</code> and the publish manifest <code>package.json</code>. <code>npm run pack</code> packs the tarball; the tarball is the whole package, and npm never sees the rho sources.",

    "start.consume.title": "Call it from TypeScript",
    "start.consume.body":
      "In a fresh directory, install the tarball like any package. The import answers the module object — one validated method per export — with a direct named export beside it, and <code>loadSample()</code> opens a fresh instance when one call needs isolation. <code>tsc --strict</code> over the generated declarations is the consumer-side check; <code>liveObjects()</code> reads the exit-time leak counter, and a call that leaves nothing behind reads 0.",

    "start.next.title": "Where next",
    "start.next.body":
      "The docs section continues in reading order — every page links the next. The <a href=\"../guide/\">guide</a> teaches the language one runnable step at a time; <a href=\"../errors/\">errors</a> shows how failures read; <a href=\"../modules/\">modules</a> explains <code>rho.toml</code>, imports and dependencies; <a href=\"../interop/\">interop</a> walks the JavaScript boundary both directions; <a href=\"../publishing/\">publishing</a> covers the artifact set, versioning and the hosts; the <a href=\"../cli/\">CLI reference</a> lists every command; and the <a href=\"../faq/\">FAQ</a> answers the traps. Words rho uses its own way live in the <a href=\"../glossary/\">glossary</a>.",
  },

  zh: {
    "page.title": "rho — 快速上手",
    "page.meta":
      "从空目录到一套经过测试、构建完成、可被 JavaScript 调用的 rho 库：脚手架、测试、构建 npm 产物集、打包、安装 tarball，再用 TypeScript 调用它——页面上的每条命令都真实运行过。",
    "start.eyebrow": "快速上手",
    "start.head": "从空目录，到<em>发布上 npm 的库</em>",
    "start.lede":
      "一条路径，按顺序走：安装命令、脚手架、测试、构建、打包、到另一个目录安装 tarball、用 TypeScript 调用。页面展示的每条命令都真实运行过——跟着敲完，你就得到一个正在导入你库的消费者。",

    "start.install.title": "安装命令",
    "start.install.body":
      "唯一的要求是 Node.js 24 或更新版本。一条 <code>npm install -g @play-rho/cli</code> 就把 <code>rho</code> 命令装上 <code>PATH</code>——shell 和 npm 脚本看到的是同一个 <code>rho</code>。rho 项目按包名加库：<code>rho add @play-rho/std</code> 一步记下清单依赖并完成安装。",

    "start.first.title": "第一个程序",
    "start.first.body":
      "<code>rho init</code> 搭好一个项目：清单 <code>rho.toml</code>、入口 <code>src/main.rho</code>、冒烟测试 <code>src/main.test.rho</code>、README，以及针对 <code>/target</code> 的 <code>.gitignore</code>。在项目里运行 <code>rho run</code>，它会编译项目并执行 <code>main()</code>。",

    "start.test.title": "测试",
    "start.test.body":
      "<code>rho test</code> 运行项目下每个 <code>*.test.rho</code>。测试的裁决是它自己的退出状态：<code>main</code> 在检查全部通过时返回 0，有失败时打印失败并返回 1。脚手架自带的测试套件会在你写第一行之前先检查编译器。",

    "start.library.title": "改成库",
    "start.library.body":
      "<code>rho init --lib</code> 搭出库的形状：没有 <code>main</code>——库导出函数，不运行。公开模块的 <code>pub fn</code> 就是导出；<code>rho test</code> 运行模块旁边的测试套件。下面的卡片会从 <code>main</code> 里调用一次脚手架的两个函数，让你在宿主调用之前先看到它们工作。",

    "start.build.title": "构建并打包",
    "start.build.body":
      "<code>npm run build</code>（它运行 <code>rho build --lib</code>）把可发布的产物集写进 <code>dist/</code>：静态的 <code>sample.wasm</code>、ES 模块胶水 <code>sample.js</code>——每个导出一个经过校验的方法——声明文件 <code>sample.d.ts</code>、ABI 记录 <code>sample.abi.json</code> 和发布清单 <code>package.json</code>。<code>npm run pack</code> 打出 tarball；tarball 就是整个包，npm 永远看不到 rho 源码。",

    "start.consume.title": "从 TypeScript 调用",
    "start.consume.body":
      "在一个新目录里，像安装任何包一样安装 tarball。导入得到模块对象——每个导出一个经过校验的方法——旁边还有同名直接导出；需要隔离时 <code>loadSample()</code> 打开一个全新实例。对生成的声明跑 <code>tsc --strict</code> 是消费侧的检查；<code>liveObjects()</code> 读退出时的泄漏计数，调用不留任何东西时读数为 0。",

    "start.next.title": "接下来",
    "start.next.body":
      "文档区按阅读顺序继续——每页都链接下一页。<a href=\"../guide/\">语言指南</a>一步一步、步步可运行地讲授这门语言；<a href=\"../errors/\">错误</a>页展示失败的读法；<a href=\"../modules/\">模块</a>页讲清 <code>rho.toml</code>、导入与依赖；<a href=\"../interop/\">互通</a>页双向走一遍 JavaScript 边界；<a href=\"../publishing/\">发布</a>页覆盖产物集、版本与各宿主；<a href=\"../cli/\">CLI 参考</a>列出每条命令；<a href=\"../faq/\">常见问题</a>回答那些陷阱。rho 自己的用语都收在<a href=\"../glossary/\">术语表</a>里。",
  },
};
