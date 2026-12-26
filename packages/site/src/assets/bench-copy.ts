/**
 * The benchmarks page's own copy (English + Simplified Chinese): the page
 * title/meta, the head and ledes, the table headers and the provenance
 * labels. The numbers themselves have no language — the tables' cells are
 * generated at build time from the performance lab's committed results
 * (lab/results/baseline.json, rendered by prepare.mjs into
 * app/data/generated/bench.json); only the chrome around them is copy.
 * The shared vocabulary lives in `i18n.ts`; this layer registers alongside
 * it, so the bench bundle carries these strings alone.
 */

import type { Copy } from "./i18n.js";

export const BENCH_COPY: Copy = {
  en: {
    "lab.title": "rho — the benchmarks",
    "lab.meta":
      "The performance lab's committed measurement, rendered at build time from lab/results/baseline.json: four real kernels, each written three times over the same algorithm, with rho's times, ratios, module sizes, start-up and memory — plus a live rho-vs-JavaScript comparison measured in your own browser, gated by the lab's checksums.",
    "lab.eyebrow": "Benchmarks",
    "lab.head": "The performance lab, <em>measured</em>",
    "lab.lede":
      "The tables on this page carry the performance lab's committed measurement, rendered at build time from the repository's <code>lab/results/baseline.json</code> — never hand-edited markup. Four real kernels, each written three times (rho, Rust→wasm, JavaScript) over the same algorithm, the same deterministic inputs and the same exact checksum. The section after this one measures again — live, in your browser, against JavaScript twins of the same kernels.",
    "lab.note":
      "Absolute wall times are only valid on a quiet machine (load average below 1.5). <code>pnpm bench</code> re-measures the kernel set and rewrites the results file; the next site build renders it. A stale or missing results file fails the build instead of keeping old numbers — and every table here shows its measured-at date.",
    "lab.kernels.title": "The kernel suite",
    "lab.kernels.lede":
      "Min-of-9 churn-guarded wall-clock times per implementation, exactly as the results file records them. The ratio columns are rho's time divided by the other implementation's; the bytes column is the compiled rho module's size.",
    "lab.th.kernel": "Kernel",
    "lab.th.params": "Work",
    "lab.th.rho": "rho (ms)",
    "lab.th.rust": "Rust→wasm (ms)",
    "lab.th.js": "JavaScript (ms)",
    "lab.th.wasmtime": "wasmtime (ms)",
    "lab.th.ratioRust": "rho ÷ Rust",
    "lab.th.ratioJs": "rho ÷ JavaScript",
    "lab.th.bytes": "rho bytes",
    "lab.measured": "Measured",
    "lab.methodNote":
      "Min of 9 wall-clock runs after 3 warm-ups (<code>performance.now</code>), churn-guarded (3 re-runs within 1.5x of the min), per implementation; the timed unit includes input generation and the exact checksum. The wasmtime column spawns the CLI (one warm-up, min of 9) and includes process start and engine compile.",
    "lab.machine.title": "Machine and method",
    "lab.machine.lede":
      "The machine the numbers were measured on, as the results file records it. Absolute wall times compare only against numbers from the same machine and a comparable load.",
    "lab.asRecorded": "The method, as recorded in the results file:",
    // The machine section's honesty block: the run's own load note (data,
    // rendered verbatim from the results file next to it), the churn
    // guard's verdict (the build picks ok or failed per the record), the
    // dated results copy the record lives in, and how to read walls taken
    // under load. The phrasing stays true whatever the next re-measure's
    // load is: the load note itself says what the run experienced.
    "lab.asRecordedLoad": "The load during the run, as recorded in the results file:",
    "lab.churn.ok": "Every kernel's churn guard passed: the re-check's min stayed within 1.5x of the batch min.",
    "lab.churn.failedLead": "The churn guard failed for",
    "lab.churn.failedTail": "— the re-check's min exceeded 1.5x of the batch min; read those columns as unstable.",
    "lab.datedCopy":
      "The full record of this measurement — the machine, the method, the per-kernel and per-column churn guards — is the repository's dated copy",
    "lab.machine.caveat":
      "The walls are only as quiet as the machine was: the load note above is part of the record, so read it with the numbers. Where the machine carried parallel load, the min-of-9 churn-guarded walls are upper bounds — mutually comparable column for column, because all four implementations ran in one session — and a quiet-window re-take, per the lab's wall-measurement recipe, refines them.",
    "lab.startup.title": "Start-up and memory",
    "lab.startup.lede":
      "rho's start-up path is recorded separately from the steady-state runs: compile, instantiate and first call, each measured once on a warmed process. Memory growth is the linear-memory growth (64 KiB pages) observed over one default run.",
    "lab.th.compile": "Compile (ms)",
    "lab.th.instantiate": "Instantiate (ms)",
    "lab.th.firstCall": "First call (ms)",
    "lab.th.growth": "Memory growth (64 KiB pages)",
    "lab.sources.title": "The kernels' rho sources",
    "lab.sources.lede":
      "The rho programs the tables above time, verbatim from the repository's <code>lab/kernels/</code> — the same sources the live section compiles in your browser, byte for byte. Every card opens the kernel in the playground, where it compiles and runs against the same checksum.",
    "lab.source.body":
      "The full lab — the kernels in all three languages, the per-track results, the measurement notes and the wall-measurement recipe — lives in the repository's <a href=\"https://github.com/play-rho/rho/tree/master/lab\" rel=\"noopener noreferrer\">lab/ directory ↗</a>. The landing page carries the same kernel table in short form.",
    "lab.engines.title": "Engines and the wasm feature surface",
    "lab.engines.lede":
      "What rho's compiled output requires of an engine, and what this record exercised. The full per-engine support matrix (docs/engine-matrix.md) stays honest: a leg it has not measured is reported unmeasured, never assumed.",
    "lab.engines.exercised": "The engines this record exercised (versions as recorded in the results file):",
    "lab.engines.th.feature": "WebAssembly feature",
    "lab.engines.th.surface": "rho's output",
    "lab.engines.out.required": "required",
    "lab.engines.out.optional": "optional — default on",
    "lab.engines.out.unused": "not used",
    "lab.engines.legend":
      "<strong>required</strong> — the module does not instantiate without it; <strong>optional</strong> — a build-time gate (a profile whose features list omits <code>simd</code> refuses the SIMD surface at check time, so the module runs on engines below the floor); <strong>not used</strong> — the compiler never emits it today. The SIMD floor is the compiler's own documented one (fixed-width SIMD reached Chrome/Edge 91, Firefox 89, Safari and iOS 16.4, and the V8 9.1 runtimes Node 16.4 and Deno 1.9 — <code>packages/compiler/src/wasm/emit.ts</code>). The Firefox, Safari and JSC legs are unmeasured (docs/engine-matrix.md).",

    // The live section: rho vs JavaScript in the visitor's browser. The
    // methodology is documented on the page itself (the disclosure and the
    // prose below ARE the design), and every dynamic word — statuses, the
    // capability line, the failure notes — translates like the rest.
    "live.title": "rho vs JavaScript, in your browser",
    "live.lede":
      "The tables below carry the lab's committed measurement, made once on the lab's machine. This section is the other reading: the lab's own rho kernels — the very sources <code>pnpm bench</code> measures, embedded at build time — compile right here in your browser and run in a worker against hand-written JavaScript twins of the same algorithm, gated by the lab's recorded checksums before any timing shows. The numbers that appear are <strong>your machine's</strong>, and they say so.",
    "live.run": "Run live benchmark",
    "live.cancel": "Cancel",
    "live.variants.label": "Variants",
    "live.variant.scalar": "scalar only",
    "live.variant.simd": "SIMD only",
    "live.variant.both": "both, side by side",
    "live.simd.unsupported":
      "This browser cannot run WebAssembly SIMD, so the SIMD variant is unavailable here and the scalar comparison only will run. (Fixed-width SIMD reached Chrome/Edge 91, Firefox 89, and Safari and iOS 16.4.)",
    "live.caps.line": "Your browser: {browser} · {cores} threads · wasm SIMD: {simd} · bulk memory: {bulk}",
    "live.caps.yes": "yes",
    "live.caps.no": "no",
    "live.caps.checking": "detecting…",
    "live.th.variant": "Variant",
    "live.th.rho": "rho (median)",
    "live.th.js": "JavaScript (median)",
    "live.th.ratio": "rho ÷ JS",
    "live.th.lab": "lab rho ÷ JS",
    "live.th.status": "Status",
    "live.status.idle": "Idle — nothing measured yet.",
    "live.status.selftest": "Measuring at the lab's small sizes…",
    "live.status.compiling": "Compiling the rho kernels…",
    "live.status.gate": "Checking correctness…",
    "live.status.timed-rho": "Timing rho…",
    "live.status.timed-js": "Timing JavaScript…",
    "live.status.done": "Measured",
    "live.status.gate-failed": "Gate failed — no time shown",
    "live.status.unsupported": "This engine cannot run it",
    "live.status.measured": "Measured in your browser in {seconds} s — these numbers are your machine's.",
    "live.status.canceled": "Canceled — the worker was terminated.",
    "live.status.stopped": "Stopped — the run passed its deadline and the worker was terminated.",
    "live.status.compile-error": "The kernels did not compile in this browser: {error}",
    "live.status.worker-error": "The benchmark worker failed: {error}",
    "live.legend.spread": "p25–p75 spread",
    "live.legend":
      "Each time cell is the median with the p25–p75 spread beneath it (hover for the spread). <strong>1.0× = parity</strong>; below 1.0 means rho finished first. The last column quotes the <em>lab machine's</em> ratio from the committed results — a reference, never a blend: the live columns are your machine's and compare with nothing else on this page.",
    "live.nosimd":
      "Honesty about the SIMD column: only <code>fir</code> carries a SIMD variant. <code>mandel</code>'s inner loop runs a different trip count per pixel — the lanes would step to the longest and mask the rest, spending the iterations the walk saves; <code>luma</code>'s reduction rides the RGBA byte layout — deinterleave, widen, per-channel integer weights — a byte-shuffle shape the four-lane float walk does not spell; <code>fnv</code> is one serial dependency chain — each step multiplies the previous digest — with nothing to put in lanes. <code>fir</code>'s variant computes four outputs per step at the scalar order per lane, so its checksum is bit-identical to the scalar's.",
    "live.method.title": "The method, briefly",
    "live.method.1":
      "Two implementations, one algorithm: the lab's own rho sources and hand-written JavaScript twins with the same loop bodies, the same memory layout and the same operation order.",
    "live.method.2":
      "A correctness gate before any timing: both implementations must reproduce the lab's recorded checksums exactly — at the small size for the gate, and again on every timed run.",
    "live.method.3":
      "One untimed warm-up, then up to nine timed runs per implementation; the median and the p25–p75 quartiles are reported, never the mean.",
    "live.method.4":
      "Everything runs in a worker with per-implementation time budgets and a hard deadline — a slow phone stays responsive, and Cancel always works.",
    "live.prose.title": "The methodology, in full",
    "live.prose.same-algorithm":
      "The comparison runs the performance lab's four kernels — mandel, fir, luma, fnv — each written twice. The rho side compiles in your browser from exactly the sources the lab measures (<code>lab/kernels/*.rho</code>, embedded byte for byte at build time); the JavaScript side is a hand-written twin with the same loop bodies, the same deterministic input generation (a shared 32-bit LCG), the same memory layout through typed arrays, and the same operation order, so the ratio measures the two language implementations rather than algorithmic cleverness. The twins are ordinary, straightforward JavaScript: no library tricks, no unrolled shortcuts the rho side doesn't take.",
    "live.prose.gate":
      "Nothing is timed before the correctness gate passes. Each implementation first runs the lab's SMALL parameter set and must reproduce the lab's recorded checksum for that size exactly — the checksums are integers or bit-exact f32 pattern sums, so any divergence is a real semantic difference, not rounding noise. The gate runs again at the timed size: every timed run regenerates its inputs and re-derives the checksum, and each run's result is verified against the lab's recorded default-size value. A kernel that fails anywhere shows a red row and no numbers, ever.",
    "live.prose.timing":
      "Each implementation gets one untimed warm-up call — the JavaScript JIT settles, and the rho side's first call absorbs the linear-memory growth its allocator pays once — followed by up to nine timed calls, at least three. The table reports the median and the p25–p75 quartiles of the sorted run times. The mean is deliberately not shown: a garbage-collection pause is a real event on a real machine, and a median with quartiles describes that reality instead of averaging it away.",
    "live.prose.state":
      "There is no cross-run state and no dead-code room: every run allocates its own inputs and produces its own checksum, and the checksum is consumed — checked — after every run, so the JIT cannot classify the work as erasable. Each timed number is one full, honest pass of input generation, kernel, and checksum, exactly the timed unit the lab defines.",
    "live.prose.worker":
      "All of it executes in a worker, never the page thread — the same rule the playground's runs follow. Each implementation has a time budget (about two seconds of timed runs; a slower machine simply produces fewer runs, and the run count ships with the numbers), and the whole run has a hard deadline with a Cancel button that terminates the worker. A wedged kernel can cost its run, not the page.",
    "live.prose.machine":
      "The capability line reports what this page actually detected: the browser, the CPU thread count, and the WebAssembly feature set — fixed-width SIMD through the compiler's own v128 validation probe, and bulk memory, which rho's compiled output requires, reported as detected. These live columns are your machine's; the lab table further below is the lab machine's, and the two are never blended. Absolute wall times do not travel between machines — the rho ÷ JS ratios are the reading that does, which is the one column where the live table quotes the lab.",
    "live.prose.simd":
      "The SIMD condition is selectable, honestly. Where a kernel carries a SIMD variant (fir), the radio above runs scalar only, SIMD only, or both side by side. Detection is real, not assumed: a browser without WebAssembly SIMD gets a disabled variant set, a plain \"not supported\" note, and the scalar comparison alone. The variant rows carry the same checksum gate as the scalar ones, and a kernel without a SIMD variant says so instead of pretending.",
  },

  zh: {
    "lab.title": "rho — 基准测试",
    "lab.meta":
      "性能实验室存档的测量结果，构建时从仓库的 lab/results/baseline.json 渲染：四个真实内核，每个都按同一算法写出三份实现，附 rho 的耗时、比值、模块体积、启动与内存；另有在你自己的浏览器里实时测量的 rho 与 JavaScript 对比，以实验室记录的校验和为门。",
    "lab.eyebrow": "基准测试",
    "lab.head": "性能实验室，<em>实测</em>",
    "lab.lede":
      "本页的表格承载的是性能实验室存档的测量，构建时从仓库的 <code>lab/results/baseline.json</code> 渲染而来——绝无手工编辑的标记。四个真实内核，每个都按同一算法、同一确定性输入、同一精确校验和写出三份实现（rho、Rust→wasm、JavaScript）。紧接着的一节会再测一次——实时地，在你的浏览器里，对手写出的同一批内核的 JavaScript 孪生实现。",
    "lab.note":
      "绝对挂钟时间只在安静的机器上有效（负载均值低于 1.5）。<code>pnpm bench</code> 重新测量内核套件并改写结果文件；下一次站点构建即渲染它。结果文件缺失或过期会让构建直接失败，而不是悄悄保留旧数字——而且这里的每张表都显示测量日期。",
    "lab.kernels.title": "内核套件",
    "lab.kernels.lede":
      "每个实现取 9 次挂钟时间中的最小值（带抖动复查），与结果文件的记录逐字一致。比值列是 rho 的耗时除以另一实现的耗时；字节列是编译出的 rho 模块的体积。",
    "lab.th.kernel": "内核",
    "lab.th.params": "工作量",
    "lab.th.rho": "rho (ms)",
    "lab.th.rust": "Rust→wasm (ms)",
    "lab.th.js": "JavaScript (ms)",
    "lab.th.wasmtime": "wasmtime (ms)",
    "lab.th.ratioRust": "rho ÷ Rust",
    "lab.th.ratioJs": "rho ÷ JavaScript",
    "lab.th.bytes": "rho 字节",
    "lab.measured": "测量于",
    "lab.methodNote":
      "每个实现先预热 3 次，再取 9 次挂钟时间（<code>performance.now</code>）中的最小值，并做抖动复查（3 次复测须落在最小值的 1.5 倍以内）；计时段包含输入生成与精确校验和。wasmtime 列每次调用都派生一个 CLI 进程（预热 1 次、取 9 次最小值），包含进程启动与引擎编译。",
    "lab.machine.title": "机器与方法",
    "lab.machine.lede":
      "测量这些数字所用的机器，照结果文件的记录原样呈现。绝对挂钟时间只能与同一台机器、相近负载下测得的数字比较。",
    "lab.asRecorded": "方法说明，照结果文件原文：",
    // 机器与方法一节的诚实块：本次运行的负载说明（数据，与结果文件的记录
    // 并排原样呈现）、抖动复查的判定（构建期按记录选定通过或未通过）、
    // 记录所在的按日存档副本，以及如何读带负载测得的挂钟时间。无论下次
    // 重测的负载如何，措辞都保持为真：运行经历了什么由负载说明本身陈述。
    "lab.asRecordedLoad": "运行期间的负载情况，照结果文件原文：",
    "lab.churn.ok": "每个内核的抖动复查都通过了：复测的最小值落在整批最小值的 1.5 倍以内。",
    "lab.churn.failedLead": "抖动复查未通过的列：",
    "lab.churn.failedTail": "——复测的最小值超出了整批最小值的 1.5 倍，这些列请当作不稳定读数。",
    "lab.datedCopy": "本次测量的完整记录——机器、方法、逐内核与逐列的抖动复查判定——存于仓库的按日存档副本",
    "lab.machine.caveat":
      "挂钟时间只和测量时的机器一样安静：上方的负载说明是记录的一部分，请连同数字一起读。机器承载并行负载时，min-of-9 抖动复查下的挂钟时间是上界——因为四个实现都在同一次会话中测量，各列之间仍可相互比较——而按实验室挂钟测量守则做一次安静窗口复测，会让这些数字更精确。",
    "lab.startup.title": "启动与内存",
    "lab.startup.lede":
      "rho 的启动路径与稳态运行分开记录：编译、实例化、首次调用，各在预热后的进程上测一次。内存增长是一次默认运行观察到的线性内存增长（64 KiB 页）。",
    "lab.th.compile": "编译 (ms)",
    "lab.th.instantiate": "实例化 (ms)",
    "lab.th.firstCall": "首次调用 (ms)",
    "lab.th.growth": "内存增长（64 KiB 页）",
    "lab.sources.title": "内核的 rho 源码",
    "lab.sources.lede":
      "以上各表计时的 rho 程序，逐字取自仓库的 <code>lab/kernels/</code>——与实时环节在你的浏览器里编译的源码字节相同。每张卡片都会在演练场中打开该内核：同样的编译、同样的运行、同样的校验和。",
    "lab.source.body":
      "完整的实验室——三种语言的内核、各条测量线的结果、测量笔记与挂钟测量守则——都在仓库的 <a href=\"https://github.com/play-rho/rho/tree/master/lab\" rel=\"noopener noreferrer\">lab/ 目录 ↗</a>。首页以简短形式载有同一张内核表。",
    "lab.engines.title": "引擎与 wasm 特性面",
    "lab.engines.lede":
      "rho 编译产物对引擎的要求，以及本次记录实际测量过的引擎。完整的逐引擎支持矩阵（docs/engine-matrix.md）保持诚实：没有测量过的项如实报告为未测量，绝不假定为支持。",
    "lab.engines.exercised": "本次记录测量过的引擎（版本与结果文件的记录一致）：",
    "lab.engines.th.feature": "WebAssembly 特性",
    "lab.engines.th.surface": "rho 的产物",
    "lab.engines.out.required": "必需",
    "lab.engines.out.optional": "可选——默认开启",
    "lab.engines.out.unused": "未使用",
    "lab.engines.legend":
      "<strong>必需</strong>——没有它模块无法实例化；<strong>可选</strong>——构建期开关（特性列表省略 <code>simd</code> 的构建档在检查期就拒绝 SIMD 表面，让模块跑在低于下限的引擎上）；<strong>未使用</strong>——编译器今天从不发出它。SIMD 下限是编译器自己记载的下限（定宽 SIMD 到达 Chrome/Edge 91、Firefox 89、Safari 与 iOS 16.4，以及 V8 9.1 系的 Node 16.4 与 Deno 1.9——见 <code>packages/compiler/src/wasm/emit.ts</code>）。Firefox、Safari 与 JSC 各项尚未测量（docs/engine-matrix.md）。",

    // 实时对比一节：访问者浏览器里的 rho 与 JavaScript。测量方法就写在
    // 页面上（下面的折叠摘要与整段散文就是设计本身），所有动态文字——
    // 状态、能力行、失败说明——都随其余文案一起翻译。
    "live.title": "rho 与 JavaScript，就在你的浏览器里",
    "live.lede":
      "下面的表格承载的是实验室在实验室机器上一次测得的存档数据。这一节是另一种读法：实验室自己的 rho 内核——正是 <code>pnpm bench</code> 测量的那些源文件，构建时逐字节嵌入——就在你的浏览器里编译，然后在 worker 中与按同一算法手写的 JavaScript 孪生实现对决，任何计时开始之前先以实验室记录的校验和为门。出现的数字是<strong>你这台机器的</strong>，页面也明说。",
    "live.run": "运行实时基准",
    "live.cancel": "取消",
    "live.variants.label": "变体",
    "live.variant.scalar": "仅标量",
    "live.variant.simd": "仅 SIMD",
    "live.variant.both": "两者并列",
    "live.simd.unsupported":
      "这个浏览器无法运行 WebAssembly SIMD，因此此处无法使用 SIMD 变体，将只运行标量对比。（定宽 SIMD 到达 Chrome/Edge 91、Firefox 89，以及 Safari 与 iOS 16.4。）",
    "live.caps.line": "你的浏览器：{browser} · {cores} 线程 · wasm SIMD：{simd} · 批量内存：{bulk}",
    "live.caps.yes": "支持",
    "live.caps.no": "不支持",
    "live.caps.checking": "检测中…",
    "live.th.variant": "变体",
    "live.th.rho": "rho（中位数）",
    "live.th.js": "JavaScript（中位数）",
    "live.th.ratio": "rho ÷ JS",
    "live.th.lab": "实验室 rho ÷ JS",
    "live.th.status": "状态",
    "live.status.idle": "空闲——尚未测量。",
    "live.status.selftest": "正以实验室的小尺寸测量……",
    "live.status.compiling": "正在编译 rho 内核……",
    "live.status.gate": "正在校验正确性……",
    "live.status.timed-rho": "正在为 rho 计时……",
    "live.status.timed-js": "正在为 JavaScript 计时……",
    "live.status.done": "已测量",
    "live.status.gate-failed": "校验门未过——不显示时间",
    "live.status.unsupported": "该引擎无法运行它",
    "live.status.measured": "已在你的浏览器测完，用时 {seconds} 秒——这些数字是你这台机器的。",
    "live.status.canceled": "已取消——worker 已终止。",
    "live.status.stopped": "已停止——运行超过了期限，worker 已被终止。",
    "live.status.compile-error": "内核未能在这个浏览器里编译：{error}",
    "live.status.worker-error": "基准 worker 出错：{error}",
    "live.legend.spread": "p25–p75 分位距",
    "live.legend":
      "每个时间单元格是中位数，其下附 p25–p75 分位距（悬停查看）。<strong>1.0× 即打平</strong>；低于 1.0 表示 rho 先完成。最后一列引用的是<em>实验室机器</em>在存档结果里的比值——只是参照，绝不混算：实时各列是你这台机器的，与页面上其余任何数字都不可比。",
    "live.nosimd":
      "关于 SIMD 列的诚实说明：只有 <code>fir</code> 带 SIMD 变体。<code>mandel</code> 的内层循环每个像素的迭代次数都不同——通道只能按最长的走、其余掩掉，省下的迭代又赔回去；<code>luma</code> 的归约骑在 RGBA 字节布局上——去交错、加宽、逐通道整数权重——是字节重排的形状，四通道浮点走法并不覆盖；<code>fnv</code> 是一条串行依赖链——每一步都乘上前一个摘要——没有可以放进通道的东西。<code>fir</code> 的变体每步算四个输出，每通道保持标量的运算顺序，所以其校验和与标量版逐位相同。",
    "live.method.title": "方法，简述",
    "live.method.1":
      "两份实现，同一算法：实验室自己的 rho 源码，以及循环体、内存布局与运算顺序完全一致的手写 JavaScript 孪生实现。",
    "live.method.2":
      "任何计时之前先过正确性门：两份实现都必须精确复现实验室记录的校验和——门用小尺寸，每次计时运行再验一遍。",
    "live.method.3":
      "先预热一次（不计入），每个实现最多计时九次；报告中位数与 p25–p75 四分位，绝不报告平均值。",
    "live.method.4":
      "一切都在 worker 里运行，带单实现时间预算与硬性期限——慢手机也不会卡死页面，取消按钮永远有效。",
    "live.prose.title": "测量方法，完整版",
    "live.prose.same-algorithm":
      "对比运行性能实验室的四个内核——mandel、fir、luma、fnv——每个都写两遍。rho 一侧在你的浏览器里编译，源文件与实验室测量的完全一致（<code>lab/kernels/*.rho</code>，构建时逐字节嵌入）；JavaScript 一侧是手写孪生实现，循环体相同、确定性输入生成相同（共享的 32 位 LCG）、经类型化数组的内存布局相同、运算顺序相同——因此这个比值衡量的是两种语言实现，而不是算法上的取巧。孪生实现是朴素、直白的 JavaScript：不用库技巧，也不做 rho 一侧没做的展开捷径。",
    "live.prose.gate":
      "正确性门未过之前，什么都不计时。每个实现先运行实验室的小（SMALL）参数集，并必须逐位复现实验室为该尺寸记录的校验和——校验和是整数或逐位精确的 f32 模式和，任何分歧都是真实的语义差异，不是舍入噪声。计时尺寸上还要再过一次门：每次计时运行都重新生成输入、重新推导校验和，并把结果与实验室记录的默认尺寸值核对。任何一处失配的内核只会显示红色行，永远不显示数字。",
    "live.prose.timing":
      "每个实现先得到一次不计入的预热调用——JavaScript 的 JIT 得以安定，rho 一侧的首次调用也吸收了分配器一次性付出的线性内存增长——随后至多九次计时调用，至少三次。表格报告排序后运行时间的中位数与 p25–p75 四分位。平均值被刻意隐去：垃圾回收暂停是真实机器上的真实事件，中位数加四分位如实地描述它，而不是把它平均掉。",
    "live.prose.state":
      "没有跨运行状态，也没有死代码的空间：每次运行分配自己的输入、产出自己的校验和，而校验和会被消费——核对——所以 JIT 无法把工作当作可删除代码。每个计时数字都是输入生成、内核、校验和的完整一遍，与实验室定义的计时单元完全一致。",
    "live.prose.worker":
      "一切都在 worker 里执行，绝不在页面线程上——与演练场的运行遵循同一条规则。每个实现有时间预算（约两秒的计时运行；较慢的机器只是得到更少的运行次数，且次数随数字一起呈现），整个运行有硬性期限和取消按钮，随时终止 worker。卡死的内核只会赔上它那一次运行，而不是整个页面。",
    "live.prose.machine":
      "能力行报告的是本页真实探测到的内容：浏览器、CPU 线程数，以及 WebAssembly 特性集——定宽 SIMD 经编译器自己的 v128 校验探针检测；批量内存是 rho 编译产物所必需的，按实测报告。实时各列是你这台机器的；更下方的实验室表格是实验室机器的，两者绝不混算。绝对挂钟时间无法跨机器比较——能跨机器的是 rho ÷ JS 比值，这正是实时表格引用实验室的唯一一列。",
    "live.prose.simd":
      "SIMD 条件是可选的，而且诚实。在带 SIMD 变体的内核（fir）上，上方的单选按钮可以只跑标量、只跑 SIMD，或两者并列。检测是真实的，不是假定的：不支持 WebAssembly SIMD 的浏览器会看到禁用的变体组、一句直白的“不支持”说明，并且只运行标量对比。变体行与标量行过同一道校验和之门；没有 SIMD 变体的内核会明说，而不是装作有。",
  },
};
