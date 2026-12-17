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
      "The performance lab's committed measurement, rendered at build time from lab/results/baseline.json: four real kernels, each written three times over the same algorithm, with rho's times, ratios, module sizes, start-up and memory — every table carrying its measured-at date and machine.",
    "lab.eyebrow": "Benchmarks",
    "lab.head": "The performance lab, <em>measured</em>",
    "lab.lede":
      "Every number on this page is the performance lab's committed measurement, rendered at build time from the repository's <code>lab/results/baseline.json</code> — never hand-edited markup. Four real kernels, each written three times (rho, Rust→wasm, JavaScript) over the same algorithm, the same deterministic inputs and the same exact checksum.",
    "lab.note":
      "Absolute wall times are only valid on a quiet machine (load average below 1.5). <code>pnpm bench</code> re-measures the kernel set and rewrites the results file; the next site build renders it. A stale or missing results file fails the build instead of keeping old numbers — and every table here shows its measured-at date.",
    "lab.kernels.title": "The kernel suite",
    "lab.kernels.lede":
      "Best-of-5 wall-clock times per implementation, exactly as the results file records them. The ratio columns are rho's time divided by the other implementation's; the bytes column is the compiled rho module's size.",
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
      "3 warm-up runs, then best of 5 wall-clock (<code>performance.now</code>) per implementation; the timed unit includes input generation and the exact checksum. The wasmtime column spawns the CLI (one warm-up, best of 3) and includes process start and engine compile.",
    "lab.machine.title": "Machine and method",
    "lab.machine.lede":
      "The machine the numbers were measured on, as the results file records it. Absolute wall times compare only against numbers from the same machine and a comparable load.",
    "lab.asRecorded": "The method, as recorded in the results file:",
    "lab.startup.title": "Start-up and memory",
    "lab.startup.lede":
      "rho's start-up path is recorded separately from the steady-state runs: compile, instantiate and first call, each measured once on a warmed process. Memory growth is the linear-memory growth (64 KiB pages) observed over one default run.",
    "lab.th.compile": "Compile (ms)",
    "lab.th.instantiate": "Instantiate (ms)",
    "lab.th.firstCall": "First call (ms)",
    "lab.th.growth": "Memory growth (64 KiB pages)",
    "lab.source.body":
      "The full lab — the kernels in all three languages, the lane results, the measurement notes and the wall-measurement recipe — lives in the repository's <a href=\"https://github.com/play-rho/rho/tree/master/lab\" rel=\"noopener noreferrer\">lab/ directory ↗</a>. The landing page carries the same kernel table in short form.",
    "lab.engines.title": "Engines and the wasm feature surface",
    "lab.engines.lede":
      "What rho's compiled output requires of an engine, and what this record exercised. The full per-engine support matrix (roadmap §7) stays honest: a leg it has not measured is reported unmeasured, never assumed.",
    "lab.engines.exercised": "The engines this record exercised (versions as recorded in the results file):",
    "lab.engines.th.feature": "WebAssembly feature",
    "lab.engines.th.surface": "rho's output",
    "lab.engines.out.required": "required",
    "lab.engines.out.optional": "optional — default on",
    "lab.engines.out.unused": "not used",
    "lab.engines.legend":
      "<strong>required</strong> — the module does not instantiate without it; <strong>optional</strong> — a build-time gate (a <code>simd: false</code> profile refuses the SIMD surface at check time, so the module runs on engines below the floor); <strong>not used</strong> — the compiler never emits it today. The SIMD floor is the compiler's own documented one (fixed-width SIMD reached Chrome/Edge 91, Firefox 89, Safari and iOS 16.4, and the V8 9.1 runtimes Node 16.4 and Deno 1.9 — <code>packages/compiler/src/wasm/emit.ts</code>). The Firefox, Safari and JSC legs are unmeasured (roadmap §7).",
  },

  zh: {
    "lab.title": "rho — 基准测试",
    "lab.meta":
      "性能实验室存档的测量结果，构建时从仓库的 lab/results/baseline.json 渲染：四个真实内核，每个都按同一算法写出三份实现，附 rho 的耗时、比值、模块体积、启动与内存——每张表都带着测量日期与机器记录。",
    "lab.eyebrow": "基准测试",
    "lab.head": "性能实验室，<em>实测</em>",
    "lab.lede":
      "本页的每个数字都是性能实验室存档的测量，构建时从仓库的 <code>lab/results/baseline.json</code> 渲染而来——绝无手工编辑的标记。四个真实内核，每个都按同一算法、同一确定性输入、同一精确校验和写出三份实现（rho、Rust→wasm、JavaScript）。",
    "lab.note":
      "绝对挂钟时间只在安静的机器上有效（负载均值低于 1.5）。<code>pnpm bench</code> 重新测量内核套件并改写结果文件；下一次站点构建即渲染它。结果文件缺失或过期会让构建直接失败，而不是悄悄保留旧数字——而且这里的每张表都显示测量日期。",
    "lab.kernels.title": "内核套件",
    "lab.kernels.lede":
      "每个实现取 5 次挂钟时间中的最优值，与结果文件的记录逐字一致。比值列是 rho 的耗时除以另一实现的耗时；字节列是编译出的 rho 模块的体积。",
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
      "每个实现先预热 3 次，再取 5 次挂钟时间（<code>performance.now</code>）中的最优值；计时段包含输入生成与精确校验和。wasmtime 列每次调用都派生一个 CLI 进程（预热 1 次、取 3 次最优），包含进程启动与引擎编译。",
    "lab.machine.title": "机器与方法",
    "lab.machine.lede":
      "测量这些数字所用的机器，照结果文件的记录原样呈现。绝对挂钟时间只能与同一台机器、相近负载下测得的数字比较。",
    "lab.asRecorded": "方法说明，照结果文件原文：",
    "lab.startup.title": "启动与内存",
    "lab.startup.lede":
      "rho 的启动路径与稳态运行分开记录：编译、实例化、首次调用，各在预热后的进程上测一次。内存增长是一次默认运行观察到的线性内存增长（64 KiB 页）。",
    "lab.th.compile": "编译 (ms)",
    "lab.th.instantiate": "实例化 (ms)",
    "lab.th.firstCall": "首次调用 (ms)",
    "lab.th.growth": "内存增长（64 KiB 页）",
    "lab.source.body":
      "完整的实验室——三种语言的内核、各优化线的结果、测量笔记与挂钟测量守则——都在仓库的 <a href=\"https://github.com/play-rho/rho/tree/master/lab\" rel=\"noopener noreferrer\">lab/ 目录 ↗</a>。首页以简短形式载有同一张内核表。",
    "lab.engines.title": "引擎与 wasm 特性面",
    "lab.engines.lede":
      "rho 编译产物对引擎的要求，以及本次记录实际测量过的引擎。完整的逐引擎支持矩阵（路线图 §7）保持诚实：没有测量过的项如实报告为未测量，绝不假定为支持。",
    "lab.engines.exercised": "本次记录测量过的引擎（版本与结果文件的记录一致）：",
    "lab.engines.th.feature": "WebAssembly 特性",
    "lab.engines.th.surface": "rho 的产物",
    "lab.engines.out.required": "必需",
    "lab.engines.out.optional": "可选——默认开启",
    "lab.engines.out.unused": "未使用",
    "lab.engines.legend":
      "<strong>必需</strong>——没有它模块无法实例化；<strong>可选</strong>——构建期开关（<code>simd: false</code> 档在检查期就拒绝 SIMD 表面，让模块跑在低于下限的引擎上）；<strong>未使用</strong>——编译器今天从不发出它。SIMD 下限是编译器自己记载的下限（定宽 SIMD 到达 Chrome/Edge 91、Firefox 89、Safari 与 iOS 16.4，以及 V8 9.1 系的 Node 16.4 与 Deno 1.9——见 <code>packages/compiler/src/wasm/emit.ts</code>）。Firefox、Safari 与 JSC 各项尚未测量（路线图 §7）。",
  },
};
