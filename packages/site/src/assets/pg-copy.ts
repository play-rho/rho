/**
 * The playground page's own copy (English + Simplified Chinese): the page
 * title/meta and every playground panel, control and hint. `pg.run` and
 * `pg.running` live in the shared layer, because the landing page's code
 * cards and the docs pages' cards use the same labels.
 */

import type { Copy } from "./i18n.js";

export const PG_COPY: Copy = {
  en: {
    "pg.title": "rho playground",
    "pg.meta":
      "Write, run and share rho programs in the browser. The compiler runs locally and the result executes in WebAssembly.",

    "pg.example": "Example program",
    "pg.file.source": "rho source",
    "pg.file.edited": "edited program",
    "pg.file.shared": "shared program",
    "pg.format": "Format",
    "pg.format.title": "Format the program (Alt+Shift+F)",
    "pg.rename": "Rename",
    "pg.rename.title": "Rename the symbol at the caret (F2)",
    "pg.download": "Download .wasm",
    "pg.stdin": "program input (stdin)",
    // The stdin strip's file half: a visitor's image or audio file rides
    // stdin as base64 text (rho 0.1's stdin is a text law), and the mode
    // hint names which half is live. The kind sniff is a display hint only.
    "pg.stdin.load": "Load file…",
    "pg.stdin.load.title": "Feed an image or audio file to the program as stdin (base64 text, up to 2 MiB)",
    "pg.stdin.clear": "Clear",
    "pg.stdin.mode.text": "text mode",
    "pg.stdin.mode.file": "file mode — {name} · {size}{kind}",
    "pg.stdin.kind.png": " · PNG",
    "pg.stdin.kind.ppm": " · PPM",
    "pg.stdin.kind.wav": " · WAV",
    "pg.stdin.tooBig": "Left unloaded: {size} is over the {cap} the playground feeds through stdin.",
    "pg.stdin.readFailed": "The file could not be read: {error}",
    "pg.status.loading": "Loading the compiler…",
    "pg.status.ready": "rho {version} · compiler ready {ms} after page start",
    "pg.panel.outline": "Outline",
    "pg.panel.result": "Result",
    "pg.panel.diagnostics": "Diagnostics",
    "pg.panel.module": "Module",
    "pg.panel.share": "Share",
    "pg.exports.empty":
      "This program exports no functions. A top-level pub fn with scalar parameters becomes callable from JavaScript here.",
    "pg.exports.arg": "{type} value",
    "pg.module.idle": "Run to measure the compiled module.",
    "pg.module.size": "{bytes} in {count} sections",
    "pg.result.idle": "Press Run to compile and execute.",
    "pg.result.noDiagnostics": "No diagnostics.",
    "pg.result.noMain": "This program does not define a main function.",
    "pg.result.runtimeError": "Runtime error: {error}",
    "pg.result.stopped": "Stopped: the program did not finish within {seconds} seconds.",
    "pg.result.noCompile": "The program did not compile.",
    "pg.result.seeDiagnostics": "The program does not compile. See the diagnostics.",
    "pg.result.compilerError": "The compiler could not be loaded: {error}",
    "pg.result.detail": "{wasm} wasm · compiled in {compile} · ran in {run} · {alive}",
    "pg.diag.title": "Show in the editor",
    "pg.fix.available": "{count} quick fix{plural}",
    "pg.outline.empty": "No declarations.",
    "pg.share.link": "Link to this program",
    "pg.share.copy": "Copy",
    "pg.share.copied": "Copied",
    "pg.share.manual": "Select all, then copy",
    "pg.format.done": "Already formatted.",
    "pg.format.refused":
      "Left unchanged: the program does not parse, or a comment sits where the formatter would have to move it.",
    "pg.rename.aria": "Rename symbol",
    "pg.rename.name.aria": "New name",
    "pg.rename.nothing": "Nothing to rename at the caret.",
    "pg.tabs.aria": "Project files",
    "pg.tabs.add.title": "Add a file to the project",
    "pg.tabs.add.invalid": "Name it like vec.rho — the stem is the module name.",
    "pg.tabs.add.exists": "That name is already open.",
    "pg.tabs.main.title": "The root file: its main() runs. Click to move the root.",
    "pg.tabs.close.title": "Remove this file",
    // The std units are always importable: a typed `import "std/<name>";`
    // resolves against the toolchain's embedded sources — no unit joins the
    // project's file list. A misspelled unit's line names the close
    // spellings.
    "pg.std.notStd": "the project imports '{unit}', which is neither a std unit nor a project file",
    "pg.std.loadFailed": "no std unit is named '{unit}'",
    "pg.std.close": " — close std units: {close}",
    // The media view: a run whose stdout begins with a PPM/PGM header or a
    // RIFF/WAVE header renders as a picture or a player, not as raw bytes.
    "pg.media.image": "{format} {width}×{height}{scaled}",
    "pg.media.scaled": " · preview 1:{step}",
    "pg.media.audio": "WAV · {rate} Hz · {channels} ch · {bits}-bit",
    "pg.hint":
      "Diagnostics update as you type, and nothing runs until you press Run. <kbd>Ctrl</kbd>+<kbd>Enter</kbd> (<kbd>⌘</kbd>+<kbd>Enter</kbd> on macOS) runs the program, typing offers completions automatically, and resting the mouse on a name shows its type. <kbd>F2</kbd> renames the symbol at the caret — every use of it, shadowing included — and <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd> formats the program. The Outline panel lists the program's declarations — clicking one places the caret there, and the entry holding the caret stays highlighted. Multiple files share one project: add a tab, import it with <code>import \"name.rho\";</code>, and Run compiles them together — the file marked <em>main</em> owns <code>main()</code>. The standard library is always importable: type <code>import \"std/json\";</code> and it resolves — a diagnostic that names a unit offers the import as a one-click fix. A run whose output is a picture (PPM/PGM) or a sound (WAV) shows the picture or a player instead of raw bytes. <strong>Load file</strong> beside the program input feeds one of your own images or sounds to the program as stdin (as base64 text) — try it with the picture and sound examples.",
    "pg.noscript": "The playground needs JavaScript: the compiler runs in your browser.",
  },

  zh: {
    "pg.title": "rho Playground",
    "pg.meta": "在浏览器中编写、运行并分享 rho 程序。编译在本地进行，结果以 WebAssembly 执行。",

    "pg.example": "示例程序",
    "pg.file.source": "rho 源码",
    "pg.file.edited": "编辑过的程序",
    "pg.file.shared": "分享的程序",
    "pg.format": "格式化",
    "pg.format.title": "格式化程序（Alt+Shift+F）",
    "pg.rename": "重命名",
    "pg.rename.title": "重命名光标处的符号（F2）",
    "pg.download": "下载 .wasm",
    "pg.stdin": "程序输入（stdin）",
    // 与英文侧一致：访客的图片/音频文件以 base64 文本走 stdin（rho 0.1 的
    // stdin 是文本规则），模式提示标明当前是哪一半；类型识别仅用于显示。
    "pg.stdin.load": "载入文件…",
    "pg.stdin.load.title": "把一张图片或音频文件作为 stdin 喂给程序（base64 文本，最大 2 MiB）",
    "pg.stdin.clear": "清除",
    "pg.stdin.mode.text": "文本模式",
    "pg.stdin.mode.file": "文件模式 —— {name} · {size}{kind}",
    "pg.stdin.kind.png": " · PNG",
    "pg.stdin.kind.ppm": " · PPM",
    "pg.stdin.kind.wav": " · WAV",
    "pg.stdin.tooBig": "未载入：{size} 超过 playground 经 stdin 喂入的上限 {cap}。",
    "pg.stdin.readFailed": "文件读取失败：{error}",
    "pg.status.loading": "正在加载编译器…",
    "pg.status.ready": "rho {version} · 编译器就绪，页面启动后 {ms}",
    "pg.panel.outline": "大纲",
    "pg.panel.result": "结果",
    "pg.panel.diagnostics": "诊断",
    "pg.panel.module": "模块",
    "pg.panel.share": "分享",
    "pg.exports.empty":
      "这个程序没有导出函数。顶层的 pub fn（标量参数）会出现在这里，可以从 JavaScript 调用。",
    "pg.exports.arg": "{type} 参数值",
    "pg.module.idle": "运行后显示编译产物的大小。",
    "pg.module.size": "{bytes}，共 {count} 个段",
    "pg.result.idle": "按下 Run 编译并执行。",
    "pg.result.noDiagnostics": "没有诊断信息。",
    "pg.result.noMain": "这个程序没有定义 main 函数。",
    "pg.result.runtimeError": "运行时错误：{error}",
    "pg.result.stopped": "已停止：程序未能在 {seconds} 秒内运行结束。",
    "pg.result.noCompile": "程序没有编译通过。",
    "pg.result.seeDiagnostics": "程序没有编译通过，详见诊断信息。",
    "pg.result.compilerError": "无法加载编译器：{error}",
    "pg.result.detail": "{wasm} wasm · 编译 {compile} · 运行 {run} · {alive}",
    "pg.diag.title": "在编辑器中定位",
    "pg.fix.available": "{count} 个快速修复",
    "pg.outline.empty": "没有声明。",
    "pg.share.link": "分享本程序的链接",
    "pg.share.copy": "复制",
    "pg.share.copied": "已复制",
    "pg.share.manual": "已全选，请手动复制",
    "pg.format.done": "已经是格式化好的了。",
    "pg.format.refused": "保持原样：程序无法解析，或者有注释必须移动才能格式化。",
    "pg.rename.aria": "重命名符号",
    "pg.rename.name.aria": "新名称",
    "pg.rename.nothing": "光标处没有可重命名的符号。",
    "pg.tabs.aria": "项目文件",
    "pg.tabs.add.title": "向项目添加一个文件",
    "pg.tabs.add.invalid": "请像 vec.rho 这样命名——主干就是模块名。",
    "pg.tabs.add.exists": "这个名字已经打开了。",
    "pg.tabs.main.title": "根文件：main() 在这里运行。点击移动根。",
    "pg.tabs.close.title": "移除这个文件",
    // 与英文侧一致：标准库始终可直接引入（输入 import 即解析，单元不进文件列表）、
    // 相近拼写建议，以及媒体视图。
    "pg.std.notStd": "项目引入了“{unit}”，它既不是标准库单元，也不是项目文件",
    "pg.std.loadFailed": "没有名为“{unit}”的标准库单元",
    "pg.std.close": "—— 相近的标准库单元：{close}",
    "pg.media.image": "{format} {width}×{height}{scaled}",
    "pg.media.scaled": " · 预览 1:{step}",
    "pg.media.audio": "WAV · {rate} Hz · {channels} 声道 · {bits} 位",
    "pg.hint":
      "诊断信息随输入即时更新；按下 Run 之前什么都不会运行。<kbd>Ctrl</kbd>+<kbd>Enter</kbd>（macOS 上是 <kbd>⌘</kbd>+<kbd>Enter</kbd>）运行程序，输入时自动弹出补全，鼠标停在名字上可以看到它的类型。<kbd>F2</kbd> 重命名光标处的符号——所有使用处一起改，遮蔽也不会放过；<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd> 格式化程序。大纲面板列出程序里的声明——点一下就把光标移过去，光标所在的那一项会保持高亮。多个文件可以共享一个项目：添加一个标签页，<code>import \"name.rho\";</code> 引入它，Run 会把它们编译到一起——标记为 <em>main</em> 的文件拥有 <code>main()</code>。标准库始终可以直接引入：输入 <code>import \"std/json\";</code> 即可解析——诊断里提到某个单元时，会提供一键引入它的修复。程序的输出是一幅图片（PPM/PGM）或一段声音（WAV）时，会直接显示图片或播放器，而不是原始字节。程序输入旁的<strong>载入文件</strong>可以把一张你自己的图片或声音以 stdin（base64 文本）喂给程序——用图片和声音的示例试试。",
    "pg.noscript": "Playground 需要 JavaScript：编译器就运行在你的浏览器里。",
  },
};
