/**
 * The CLI reference page's own copy (English + Simplified Chinese). The
 * command sections themselves are generated at build time from the CLI's
 * help tables (@play-rho/cli's command manuals — the same source `rho
 * help <command>` renders), so the page cannot drift from the command
 * line; this layer carries the page's chrome and the intro copy. Command
 * names, flags and help prose stay as the CLI spells them (reference
 * text, like the generated std and api pages).
 */

import type { Copy } from "./i18n.js";

/** The command names the generated sections key their headings by — the
 * same list `rho --help` prints; a command the tables gain without a key
 * here fails the build in prepare.mjs. */
const COMMANDS = [
  "build",
  "api",
  "abi",
  "check",
  "dts",
  "run",
  "watch",
  "test",
  "bench",
  "fmt",
  "lint",
  "doc",
  "externs",
  "init",
  "new",
  "add",
  "remove",
  "deps",
  "package",
  "pack",
  "sync",
  "help",
] as const;

/** The command headings: the spelling is the command's own name, the same
 * in both languages (the heading key rides the section's h2 and the TOC). */
function commandHeadings(): Record<string, string> {
  const rows: Record<string, string> = {};
  for (const command of COMMANDS) rows[`cli.cmd.${command}`] = `rho ${command}`;
  return rows;
}

export const CLI_COPY: Copy = {
  en: {
    "page.title": "rho — the CLI reference",
    "page.meta":
      "Every rho command: usage, flags, worked examples and exit statuses — generated from the same tables `rho help <command>` renders, so the page and the command line cannot disagree.",
    "cli.eyebrow": "CLI reference",
    "cli.head": "Every command, <em>its flags and its exits</em>",
    "cli.lede":
      "One section per command, generated from the help tables — the same source <code>rho help &lt;command&gt;</code> prints. <code>rho --help</code> lists the commands; this page is that list, expanded. The section per command carries its usage line, its options, at least one worked example and its exit statuses.",
    "cli.intro.title": "How the commands read a project",
    ...commandHeadings(),
    "cli.intro.body":
      "Project-aware by default: with a <code>rho.toml</code> at or above the working directory, the commands read it — the entry, the dependencies, the <code>[build]</code> keys and any selected <code>[profiles.&lt;name&gt;]</code> table. Command-line flags win last. The <a href=\"../modules/\">modules</a> page explains the manifest; the <a href=\"../errors/\">errors</a> page explains the reports the commands print.",
    "cli.th.flag": "Option",
    "cli.th.text": "What it does",
    "cli.examples.name": "examples",
    "cli.also.title": "Also on the command line",
    "cli.also.body":
      "Beside the commands: <code>rho --explain &lt;CODE&gt;</code> prints one diagnostic code's registry entry (the <a href=\"../errors/\">errors</a> page carries the whole index), <code>rho --version</code> prints the version, and every command takes <code>--verbose</code> (per-step lines) or <code>--quiet</code> / <code>-q</code> (drop the progress chatter; diagnostics always print).",
  },

  zh: {
    "page.title": "rho — CLI 参考",
    "page.meta":
      "每条 rho 命令：用法、旗标、示例与退出状态——由 `rho help <command>` 渲染所用的同一批表生成，页面与命令行不会各说各话。",
    "cli.eyebrow": "CLI 参考",
    "cli.head": "每条命令，<em>它的旗标与退出状态</em>",
    "cli.lede":
      "一条命令一节，由帮助表生成——与 <code>rho help &lt;command&gt;</code> 打印的内容同源。<code>rho --help</code> 列出命令；这一页就是那份列表的展开。每节带有用法行、选项、至少一个示例和退出状态。",
    "cli.intro.title": "命令如何读取项目",
    // 与英文相同：命令名在两种语言里拼写一致。
    ...commandHeadings(),
    "cli.intro.body":
      "默认按项目工作：只要工作目录或其上层有 <code>rho.toml</code>，命令就会读取它——入口、依赖、<code>[build]</code> 键以及选中的 <code>[profiles.&lt;name&gt;]</code> 表。命令行旗标最后生效。<a href=\"../modules/\">模块</a>页解释清单；<a href=\"../errors/\">错误</a>页解释命令打印的报告。",
    "cli.th.flag": "选项",
    "cli.th.text": "作用",
    "cli.examples.name": "示例",
    "cli.also.title": "命令行上还有",
    "cli.also.body":
      "除命令之外：<code>rho --explain &lt;CODE&gt;</code> 打印一个诊断代码的注册表条目（<a href=\"../errors/\">错误</a>页载有完整索引），<code>rho --version</code> 打印版本，每条命令都接受 <code>--verbose</code>（逐步输出）或 <code>--quiet</code> / <code>-q</code>（收起进度信息；诊断始终打印）。",
  },
};
