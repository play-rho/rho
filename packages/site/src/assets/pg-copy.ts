/**
 * The playground page's own copy (English + Simplified Chinese): the page
 * title/meta and every playground panel, control and hint. `pg.run` and
 * `pg.running` live in the shared layer, because the landing page's code
 * cards and the docs pages' cards use the same labels. There is no page
 * help block: every string here is carried by the control it names.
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
    // The IDE shell: the sidebar's collapsible sections (each header's
    // chevron), the bottom panel's tabs, the two separators and the status
    // bar. Every module of the old stacked page lives in one of these
    // regions now.
    "pg.view.explorer": "Explorer",
    "pg.view.std": "Std library",
    "pg.sec.toggle": "Collapse or expand this section",
    "pg.exp.project": "Project",
    "pg.exp.examples": "Examples",
    "pg.sec.tools": "Tools",
    "pg.sidebar.toggle": "Toggle the sidebar (drag its edge, or press Arrow Left / Arrow Right, to resize it)",
    "pg.side.split": "Resize the sidebar",
    "pg.side.split.title": "Drag, or press Arrow Left / Arrow Right, to resize the sidebar",
    "pg.panel.output": "Output",
    "pg.panel.problems": "Problems",
    "pg.panel.input": "Input",
    "pg.panel.tabs.aria": "Panel views",
    "pg.panel.toggle": "Toggle the panel",
    "pg.panel.close": "Close the panel",
    "pg.panel.split": "Resize the panel",
    "pg.panel.split.title": "Drag, or press Arrow Up / Arrow Down, to resize the panel",
    "pg.statusbar.problems.none": "No problems",
    "pg.statusbar.problems.some": "{errors} errors, {warnings} warnings",
    "pg.statusbar.wasm": "{size} wasm",
    "pg.std.filter": "Filter units…",
    "pg.std.filter.aria": "Filter the std units",
    "pg.std.open.title": "Open std/{unit} in the playground",
    // The capability marking: the std picker badges every unit the browser
    // playground cannot run with the capability it needs — a wasm tier the
    // engine refuses, or a host group the page's run path cannot bind. The
    // names come from the generated index (the capability page's own
    // inference), the wording lives here so the language switch rewrites
    // the badge like every other string.
    "pg.std.needs": "needs {caps}",
    "pg.std.needs.title": "std/{unit} needs {caps} to run here",
    // The editor's own actions (the hover toolbar and the right-click
    // context menu): the labels and the tooltips that name the chords at
    // the point of use — the page carries no separate help block.
    "pg.format": "Format",
    "pg.format.title": "Format the program (Alt+Shift+F or Ctrl+S)",
    "pg.rename": "Rename",
    "pg.rename.title": "Rename the symbol at the caret (F2)",
    "pg.hover.run.title": "Run the program (Ctrl+Enter)",
    "pg.download": "Download .wasm",
    // The split handle between the editor and the bottom panel: it is a real
    // control (drag, or arrow keys), so it names itself.
    "pg.split": "Resize the panel",
    "pg.split.title": "Drag, or press Arrow Up / Arrow Down, to resize the panel",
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
    // The editor's status strip (above the result panel): where the caret
    // is, the indent width, the compiler version and the last run's time —
    // "where am I" as a read, not a hover (the rewrite plan's editor
    // deltas).
    "pg.info.caret": "Ln {line}, Col {col}",
    "pg.info.tab": "Tab: 2 spaces",
    "pg.info.version": "rho {version}",
    "pg.info.lastrun": "last run {time}",
    "pg.panel.outline": "Outline",
    "pg.panel.result": "Result",
    "pg.panel.diagnostics": "Diagnostics",
    "pg.panel.module": "Module",
    "pg.panel.tests": "Tests",
    "pg.panel.share": "Share",
    // The Tests tab: the project's own *.test.rho suites. A suite runs in
    // the same worker under the same limit as the program; the pass/fail
    // law is the exit value (std/test's exitCode), and the suite's printed
    // report (its failure lines) shows under the row.
    "pg.tests.empty": "No test files in this project. Add a name.test.rho file and write a std/test suite.",
    "pg.tests.runAll": "Run all",
    "pg.tests.runSuite": "Run suite",
    "pg.tests.runSuite.title": "Compile {file} as the project's root and run its std/test suite",
    "pg.tests.open.title": "Open {file} in the editor",
    "pg.tests.idle": "not run",
    "pg.tests.running": "running…",
    "pg.tests.pass": "passed",
    "pg.tests.fail": "failed",
    "pg.tests.error": "compile error",
    "pg.tests.exit": "exit {code}",
    // The Tools section's editor setting: soft line wrapping, off the way a
    // code editor starts.
    "pg.wrap": "Wrap long lines",
    // The debugger: the Tools toggle (Run compiles the instrumented build
    // only while it is on), the panel's tab, controls, status lines, and
    // the stopped run's call stack and locals. A parked run suspends the
    // run-time limit; Continue, the three steps or Stop end the park.
    "pg.debug.toggle": "Debugger (gutter breakpoints)",
    "pg.debug.unavailable": "The debugger needs cross-origin isolation: this page was not served with COOP/COEP headers, so the debuggee cannot park.",
    "pg.threads.toggle": "Threads (worker pool)",
    "pg.threads.unavailable": "Threads need cross-origin isolation: this page was not served with COOP/COEP headers, so no SharedArrayBuffer exists for the worker pool. The local preview can send them; GitHub Pages cannot, so the threads toggle stays off there.",
    "pg.panel.debug": "Debugger",
    "pg.debug.continue": "Continue",
    "pg.debug.stepOver": "Step over",
    "pg.debug.stepIn": "Step in",
    "pg.debug.stepOut": "Step out",
    "pg.debug.stop": "Stop",
    "pg.debug.pausedAt": "Paused at {fn} ({line}:{col})",
    "pg.debug.running": "running…",
    "pg.debug.finished": "finished (exit {exit})",
    "pg.debug.failed": "{error}",
    "pg.debug.stoppedByVisitor": "The debugged run was stopped.",
    "pg.debug.timedOut": "Stopped: the debugged run did not finish within {seconds} seconds (a park suspends the limit; running time does not).",
    "pg.debug.stackHeading": "Call stack",
    "pg.debug.localsHeading": "Locals",
    "pg.debug.unverified": "{count} breakpoint(s) sit on lines where no statement starts and will not arm.",
    // The Tools section's keyboard block: the chords the page answers to,
    // listed where the settings live — the ones no control of their own
    // names (the run and save chords from outside the editor, F8's
    // problems walk, Escape's two ways out). The editor's tooltips and
    // context menu name their chords at the point of use.
    "pg.keys.title": "Keyboard",
    "pg.keys.run": "Run the program",
    "pg.keys.format": "Format",
    "pg.keys.rename": "Rename at the caret",
    "pg.keys.problem": "Next problem (Shift walks back)",
    "pg.keys.escape": "Close the panel, leave the editor",
    "pg.exports.empty":
      "No exports yet — a top-level pub fn with scalar parameters becomes callable from JavaScript here.",
    "pg.exports.arg": "{type} value",
    // The exports panel's per-row button calls ONE export with arguments —
    // it is not the program's Run, so it does not wear Run's name (the page
    // keeps exactly one Run button, in the action bar).
    "pg.exports.call": "Call",
    "pg.module.idle": "No module yet.",
    "pg.module.size": "{bytes} in {count} sections",
    "pg.result.idle": "No output yet.",
    "pg.result.noDiagnostics": "No diagnostics.",
    "pg.result.noMain": "This program does not define a main function.",
    "pg.result.runtimeError": "Runtime error: {error}",
    "pg.result.stopped": "Stopped: the program did not finish within {seconds} seconds.",
    "pg.result.noCompile": "The program did not compile.",
    "pg.result.seeDiagnostics": "The program does not compile. See the diagnostics.",
    "pg.result.compilerError": "The compiler could not be loaded: {error}",
    "pg.result.detail": "{wasm} wasm · compiled in {compile} · ran in {run} · {alive}",
    "pg.diag.title": "Show in the editor",
    // The F8 walk's step marker: which problem of the tab's list the caret
    // just landed on (the walk's own flash in the status line).
    "pg.diag.progress": "Problem {at} of {total} — {line}:{col}: {message}",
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
    "pg.noscript": "The playground needs JavaScript: the compiler runs in your browser.",
  },

  zh: {
    "pg.title": "rho Playground",
    "pg.meta": "在浏览器中编写、运行并分享 rho 程序。编译在本地进行，结果以 WebAssembly 执行。",

    "pg.example": "示例程序",
    "pg.file.source": "rho 源码",
    "pg.file.edited": "编辑过的程序",
    "pg.file.shared": "分享的程序",
    // 与英文侧一致：IDE 外壳——侧边栏的可折叠分区（每个分区头部的折叠钮）、
    // 底部面板的页签、两条分隔条和状态栏。旧堆叠页面的每个模块现在都住进
    // 其中一个区域。
    "pg.view.explorer": "资源管理器",
    "pg.view.std": "标准库",
    "pg.sec.toggle": "折叠或展开此分区",
    "pg.exp.project": "项目",
    "pg.exp.examples": "示例",
    "pg.sec.tools": "工具",
    "pg.sidebar.toggle": "切换侧边栏（拖动边缘，或按左/右方向键，调整其大小）",
    "pg.side.split": "调整侧边栏大小",
    "pg.side.split.title": "拖动，或按左/右方向键，调整侧边栏大小",
    "pg.panel.output": "输出",
    "pg.panel.problems": "问题",
    "pg.panel.input": "输入",
    "pg.panel.tabs.aria": "面板视图",
    "pg.panel.toggle": "切换面板",
    "pg.panel.close": "关闭面板",
    "pg.panel.split": "调整面板大小",
    "pg.panel.split.title": "拖动，或按上/下方向键，调整面板大小",
    "pg.statusbar.problems.none": "没有问题",
    "pg.statusbar.problems.some": "{errors} 个错误，{warnings} 个警告",
    "pg.statusbar.wasm": "{size} wasm",
    "pg.std.filter": "筛选单元…",
    "pg.std.filter.aria": "筛选标准库单元",
    "pg.std.open.title": "在演练场中打开 std/{unit}",
    // 与英文侧一致：能力标记——std 列表为浏览器演练场无法运行的单元加上
    // 徽标，标明它缺少的能力（引擎拒绝的 wasm 层级，或运行路径无法绑定的
    // 宿主组）。名字来自生成的索引（能力页的同一套推断），措辞放在这层，
    // 语言切换时徽标与其他文案一起改写。
    "pg.std.needs": "需要 {caps}",
    "pg.std.needs.title": "std/{unit} 需要 {caps} 才能在此运行",
    // 与英文侧一致：编辑器自己的操作（悬停工具栏、右键菜单），标签和
    // 悬停提示在使用处标明快捷键——页面不再另设帮助块。
    "pg.format": "格式化",
    "pg.format.title": "格式化程序（Alt+Shift+F 或 Ctrl+S）",
    "pg.rename": "重命名",
    "pg.rename.title": "重命名光标处的符号（F2）",
    "pg.hover.run.title": "运行程序（Ctrl+Enter）",
    "pg.download": "下载 .wasm",
    // 与英文侧一致：编辑器与底部面板之间的分隔条是一个真实控件（拖动或方向键），
    // 因此自带名称。
    "pg.split": "调整面板大小",
    "pg.split.title": "拖动，或按上/下方向键，调整面板大小",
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
    // The editor's status strip, appended as one contiguous block, matching
    // the en keys above.
    "pg.info.caret": "行 {line}，列 {col}",
    "pg.info.tab": "缩进：2 空格",
    "pg.info.version": "rho {version}",
    "pg.info.lastrun": "上次运行 {time}",
    "pg.panel.outline": "大纲",
    "pg.panel.result": "结果",
    "pg.panel.diagnostics": "诊断",
    "pg.panel.module": "模块",
    "pg.panel.tests": "测试",
    "pg.panel.share": "分享",
    // 与英文侧一致：Tests 页签——项目自己的 *.test.rho 套件。套件与程序走
    // 同一个 worker、同一个时限；通过与否看退出码（std/test 的 exitCode），
    // 套件打印的报告（失败行）显示在行下。
    "pg.tests.empty": "项目中没有测试文件。添加一个 name.test.rho 文件，写一个 std/test 套件。",
    "pg.tests.runAll": "全部运行",
    "pg.tests.runSuite": "运行套件",
    "pg.tests.runSuite.title": "把 {file} 作为项目根编译并运行其 std/test 套件",
    "pg.tests.open.title": "在编辑器中打开 {file}",
    "pg.tests.idle": "未运行",
    "pg.tests.running": "运行中…",
    "pg.tests.pass": "已通过",
    "pg.tests.fail": "已失败",
    "pg.tests.error": "编译错误",
    "pg.tests.exit": "退出码 {code}",
    // 与英文侧一致：Tools 分区里的编辑器设置——长行软换行，默认关闭。
    "pg.wrap": "自动换行",
    // 与英文侧一致：调试器——Tools 开关（仅开启时 Run 编译插装构建）、
    // 面板页签、控件、状态行，以及暂停时的调用栈与局部变量。
    // 暂停中的运行挂起运行时限；继续、三种单步或停止都会结束暂停。
    "pg.debug.toggle": "调试器（行槽断点）",
    "pg.debug.unavailable": "调试器需要跨源隔离：本页面未以 COOP/COEP 响应头提供，被调试程序无法暂停。",
    "pg.threads.toggle": "线程（worker 池）",
    "pg.threads.unavailable": "线程需要跨源隔离：本页面未以 COOP/COEP 响应头提供，worker 池所需的 SharedArrayBuffer 不存在。本地预览可以发送这些响应头；GitHub Pages 不能，因此线程开关在那里无法打开。",
    "pg.panel.debug": "调试器",
    "pg.debug.continue": "继续",
    "pg.debug.stepOver": "逐过程",
    "pg.debug.stepIn": "逐语句",
    "pg.debug.stepOut": "跳出",
    "pg.debug.stop": "停止",
    "pg.debug.pausedAt": "已暂停于 {fn}（{line}:{col}）",
    "pg.debug.running": "运行中…",
    "pg.debug.finished": "已结束（退出码 {exit}）",
    "pg.debug.failed": "{error}",
    "pg.debug.stoppedByVisitor": "被调试的运行已停止。",
    "pg.debug.timedOut": "已停止：被调试的运行未能在 {seconds} 秒内结束（暂停会挂起时限；运行时间照常计入）。",
    "pg.debug.stackHeading": "调用栈",
    "pg.debug.localsHeading": "局部变量",
    "pg.debug.unverified": "{count} 个断点所在行没有语句起点，不会生效。",
    // 与英文侧一致：Tools 分区的快捷键块——页面响应的快捷键列在设置所在处，
    // 收录那些没有自己控件可标明的键（编辑器外的运行/保存键、F8 的问题遍历、
    // Esc 的两条出路）。编辑器的悬停提示与右键菜单在使用处标明各自的键。
    "pg.keys.title": "快捷键",
    "pg.keys.run": "运行程序",
    "pg.keys.format": "格式化",
    "pg.keys.rename": "重命名光标处符号",
    "pg.keys.problem": "下一个问题（Shift 反向）",
    "pg.keys.escape": "关闭面板、离开编辑器",
    "pg.exports.empty":
      "还没有导出——顶层的 pub fn（标量参数）会出现在这里，可以从 JavaScript 调用。",
    "pg.exports.arg": "{type} 参数值",
    // 与英文侧一致：导出面板每行的按钮是用参数调用某一个导出函数——它不是
    // 程序的“运行”，不占用 Run 的名字（页面只保留一个 Run 按钮，在操作栏）。
    "pg.exports.call": "调用",
    "pg.module.idle": "还没有模块数据。",
    "pg.module.size": "{bytes}，共 {count} 个段",
    "pg.result.idle": "还没有输出。",
    "pg.result.noDiagnostics": "没有诊断信息。",
    "pg.result.noMain": "这个程序没有定义 main 函数。",
    "pg.result.runtimeError": "运行时错误：{error}",
    "pg.result.stopped": "已停止：程序未能在 {seconds} 秒内运行结束。",
    "pg.result.noCompile": "程序没有编译通过。",
    "pg.result.seeDiagnostics": "程序没有编译通过，详见诊断信息。",
    "pg.result.compilerError": "无法加载编译器：{error}",
    "pg.result.detail": "{wasm} wasm · 编译 {compile} · 运行 {run} · {alive}",
    "pg.diag.title": "在编辑器中定位",
    // 与英文侧一致：F8 遍历的步进标记——光标刚落在该页签问题列表的第几个。
    "pg.diag.progress": "第 {at}/{total} 个问题 — {line}:{col}：{message}",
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
    "pg.noscript": "Playground 需要 JavaScript：编译器就运行在你的浏览器里。",
  },
};
