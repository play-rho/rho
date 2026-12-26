/**
 * The performance page's own copy (English + Simplified Chinese). The
 * page answers the two questions every rho programmer asks eventually —
 * why is my module slow, why is my module large — by walking the CLI's
 * measurement surfaces against the repository's committed fixtures. The
 * prose moves with this layer; the console transcripts are what the
 * commands really printed and stay as the CLI spells them (reference
 * text, like the CLI page's generated sections).
 */

import type { Copy } from "./i18n.js";

export const PERF_COPY: Copy = {
  en: {
    "page.title": "rho — why is my module slow or large?",
    "page.meta":
      "The measurement walkthrough: rho build --report and the why: form, rho run --report and --mem-report, the leak check and the trap line, rho bench and the walls ledger — each walked against a real program, quoting what the command actually printed.",
    "perf.eyebrow": "Performance",
    "perf.head": "Why is my module <em>slow or large?</em>",
    "perf.lede":
      "The two questions every rho programmer asks eventually, and the tools that answer them — each walked against a real program, quoting what the command actually printed.",

    "perf.tools.title": "The tools, and how this page quotes them",
    "perf.tools.body":
      "The tools ship in the CLI — <code>rho build --report</code> measures the module's bytes, <code>rho run --report</code> and <code>--mem-report</code> measure what a run did to the heap, the leak check and the trap line come home with every run, <code>rho bench</code> and the lab's walls ledger measure seconds — and this page walks each one against a real program.",
    "perf.tools.rule":
      "Nothing is claimed that was not run: every output below is one a command here produced, against the fixtures committed beside it under <code>lab/perf-walkthrough/</code> in the repository (the commands are spelled from a checkout where <code>rho</code> means the built CLI, <code>packages/cli/dist/cli.js</code>). <code>rho help &lt;command&gt;</code> is the authoritative and current manual for everything shown — when this page and the help disagree, the help is right.",

    "perf.compile.title": "Slow to compile: the step lines and the cache",
    "perf.compile.body":
      "First split the question in two: slow to <strong>compile</strong>, or slow to <strong>run</strong>? The tools differ, and the split is usually obvious from the symptom (a build that hangs vs. a program that crawls). <code>rho run --verbose</code> (and <code>rho build --verbose</code>) adds the per-step lines to stderr, the compile among them, each with its wall time. The project below is <code>lab/perf-walkthrough/bigscan</code> (<code>rho.toml</code>, <code>src/main.rho</code>, <code>src/numeric.rho</code>); the three runs are a cold build, a warm one and a <code>--no-cache</code> one:",
    "perf.compile.read":
      "The gap is the shared compile cache, <code>.rho-cache/</code> beside the manifest: an entry stores the compiled module plus every input the compile loaded, each with its content hash, and a lookup re-hashes all of them — any edit anywhere in the project's import closure misses, and a hit answers bytes identical to what the same compile would have produced. So the cache cannot serve a stale module: the edit you just made moved a hash, the next compile is real (the 70 ms and the 85 ms lines above are both real compiles — these rode a loaded machine, load average ~10 on 12 cores; the durable fact is the order of magnitude between a compile and a cache hit, and the quiet-machine procedure below is how to take your own numbers). When you <em>suspect</em> the cache anyway — a run behaving like yesterday's source for any reason — <code>--no-cache</code> is the escape hatch: compile fresh, touch no entry.",
    "perf.compile.phases":
      "For a slower-than-expected compile with no cache excuse, the lab's profiler is the tool: <code>lab/compspeed-profile.mjs</code> times the pipeline pass by pass over its corpus, and its committed readings (<code>lab/results/compspeed-*.json</code>, ledger rows in <code>lab/walls-ledger.json</code>) show the shape to expect — a handful of passes (constant folding/propagation, emit, the inliner) carrying most of the wall, with the corpus's per-file walls beside them.",

    "perf.runreport.title": "Slow to run: the run report",
    "perf.runreport.body":
      "<code>rho run --report</code> recompiles with the run instrumentation on — three counter words per function (allocations, dups, drops) — and prints one line per function whose counters moved, after the run. The fixture is <code>lab/perf-walkthrough/churn.rho</code>: two functions build the same string, one by repeated concatenation (<code>s = s + \"x\"</code>, which rebuilds the whole string each time) and one by append (<code>s += \"x\"</code>), 60 calls each of 40 iterations of 22 appends:",
    "perf.runreport.read":
      "Read the rows as the allocation story by function. An allocation is attributed to the function whose code causes it — an object construction or a call to an allocating runtime helper — and a callee's traffic stays in the callee's row. <code>slowJoin</code> and <code>fastJoin</code> constructed the same 52,800 objects (60 × 40 × 22 appends); the dups and drops are where they part ways. <code>slowJoin</code>'s 52,860 dups are the old string's bytes being copied into every new one — the O(n²) shape a rebuild-per-append loop writes. <code>fastJoin</code> dups nothing to speak of (60), and <code>main</code>'s row is quiet except for dropping the 120 strings the two halves returned. The counters are load-independent — they count sites, not seconds — which is what makes them the first evidence to reach for on a busy machine.",
    "perf.runreport.inlined":
      "One caveat the report teaches by silence: a callee the inliner folded into its caller has no row of its own. <code>lab/perf-walkthrough/tiny-callee.rho</code> is a one-statement allocating helper called from a loop — its traffic rides <code>main</code>'s line:",
    "perf.runreport.silence":
      "That silence is itself an answer — the traffic you are hunting rides the caller's row — and it is why the churn fixture's functions carry bodies deliberately past the inliner's budget: so the rows stay separate.",
    "perf.runreport.timed":
      "The counters tell you <em>where</em>; whether it <em>matters</em> in seconds is the next question, and the honest way to ask it on any machine is to let the program time its own halves. <code>lab/perf-walkthrough/churn-timed.rho</code> is churn with <code>std/clock</code> around each half:",
    "perf.runreport.ratio":
      "Both halves rode the same loaded box, so the ratio (~26x here, and it moves with the machine) is the evidence, not either wall. The heap the two halves churned is <code>--mem-report</code>'s to summarize — the allocator's totals after the run:",
    "perf.runreport.heap":
      "Allocations and deallocations balance, nothing is live at exit, the high-water mark says the whole loop's working set never exceeded 2,560 bytes — the churn was a throughput problem, not a memory problem, and the report just told you which kind of fix to go looking for.",

    "perf.seconds.title": "Measuring seconds honestly: the quiet gate and the walls ledger",
    "perf.seconds.body":
      "<code>rho bench</code> measures <code>*.bench.rho</code> files (<code>lab/perf-walkthrough/scan.bench.rho</code> carries the window-scan kernel) through std/bench's protocol — warm-up, timed rounds, per-kernel best and median. It refuses to report numbers on a machine it cannot vouch for: a calibration kernel guards the clock, the one-minute load average guards the machine, and a refusal prints both:",
    "perf.seconds.rule":
      "That refusal is the rule this page's numbers obey: a wall quoted without its load is not evidence. <code>--force</code> overrides, loudly; the committed records never needed it quietly.",
    "perf.seconds.ledger":
      "When you want a number that outlives your machine's mood, the repository's own yardstick is the walls ledger, <code>lab/walls-ledger.json</code>: every <code>lab/results/</code> record that carries measured timings, one row each naming the record, its harness, and the exact command that re-takes it (<code>retake.command</code>), plus the headline fields a re-take must reproduce. The four-kernel record the perf gate judges is <code>lab/results/baseline.json</code> (taken 2026-12-21 on an Apple M4 Pro at a 1-minute load of 74.16 — the machine block names it beside the numbers); its mandel row is the shape every row shares:",
    "perf.seconds.baseline":
      "Mandelbrot escape counts, f64, 1600x1000 grid: rho at 219.01 ms against Rust-on-V8's 198.18 — 1.11x, with the load it rode named in the record. The CLI reads the same records back as regression baselines: <code>rho bench --baseline &lt;record&gt;</code> accepts a lab record's <code>kernels.&lt;name&gt;.rho_ms</code> beside its own <code>--json</code> shape and exits 1 when a kernel regresses beyond the noise bar (the record's <code>noise_bar</code>, else the recipe's 1.50x) — the record's kernels must match the bench set by name, which is exactly the discipline that keeps a baseline honest. The committed records are the machine-checkable answer to &ldquo;how fast is rho supposed to be&rdquo;; your <code>rho bench</code> runs are how you check your program against <em>your</em> machine.",

    "perf.traps.title": "When the run dies on the way: the trap line and the shadow stack",
    "perf.traps.body":
      "A run that traps ends before any report prints — so the first tool for a dying run is the trap itself, which every run prints with a file, line and column:",
    "perf.traps.debug":
      "<code>--debug</code> builds the run with the overflow traps and the shadow call stack on: the failing line then comes home with the chain of calls that led there, one frame per active call, innermost first, each naming its caller and call site:",
    "perf.traps.read":
      "The trap line names the failing read inside <code>mix</code> (line 5); the stack names who called it — <code>readEntry</code> at its first <code>mix</code> call, <code>dispatch</code>, <code>main</code>. Note what the chain does not show: small callees the inliner folded away are not frames, because they were not calls on the machine's stack — the fixture's bodies are padded past the inliner's budget so the chain survives for the demo. The debug build's instruments cost real bytes (see the <code>rho_debug</code> section below) and change the module, so it is a diagnostic build, not the release shape; <code>debug = \"full\"</code> adds the step hook at every statement boundary — the surface <code>rho-dap</code> (the debug adapter) drives for stepping and locals — and the report shows its weight as its own line.",

    "perf.leaks.title": "The leak verdict",
    "perf.leaks.body":
      "Every run's exit is checked: a <code>main</code> that returns but leaves heap objects alive fails the run, exit 1, with the histogram under the line — the type and the allocation site per object, and the fix note naming the weak reference that breaks a cycle. <code>lab/perf-walkthrough/leaky.rho</code> is two nodes pointing at each other:",
    "perf.leaks.read":
      "The counter the check reads is the module's own <code>__rho_live_objects()</code> export — the same function a host (the web glue, the register, the playground runner) calls to read the heap after any drive; the rules live in <code>spec/abi.md</code>'s memory chapter. The check also survives a trap — the alloc log lives in linear memory and outlives the failing run — so <code>--leak-report</code> on a run that both traps and leaks renders the histogram under the trap line:",
    "perf.leaks.optout":
      "(The fifth is the fixture's own array — its allocation site is the array-new helper main called, and the trap fired before its drop.) A daemon that leaks by design opts out with <code>[build] allow-leaks = true</code>, and the opt-out rides the module's <code>rho_abi</code> record — a prebuilt module keeps its own behavior.",

    "perf.bytes.title": "Why is my module large? The build report",
    "perf.bytes.body":
      "<code>rho build --report</code> measures the emitted module after the build — the whole answer to &ldquo;where did the bytes go&rdquo; in one text block. The project is <code>lab/perf-walkthrough/bigscan</code> again:",
    "perf.bytes.elided":
      "(Both <code>...</code> lines hide nothing you need — the first elides the build's output path prefix, the second the twenty runtime-helper lines between <code>__rho_live_objects</code> and the start wrapper, each named with its bytes in the full output — and the weights are the code section's own entry sizes: the entries plus the one count prefix per group sum to the section payload, a sum the compiler checks against a plain decode of the module.) The read:",
    "perf.bytes.fn":
      "<strong><code>fn</code> lines</strong> are the user functions the build kept, each with the chain of reasons tree-shaking kept it. <code>numeric.windowSum</code> is 3,147 bytes because <code>main</code> calls it; <code>main</code> is 410 because it is the entry.",
    "perf.bytes.rt":
      "<strong><code>rt</code> lines</strong> are the runtime helpers the module actually uses, demand-included. <code>rho_drop</code> at 2,265 bytes is the drop walk — a by-product of having heap types at all, identical across most modules, and <em>not</em> something your source made big.",
    "perf.bytes.shaken":
      "<strong><code>tree-shaken</code></strong> names what did not make it: <code>numeric.rescale</code> (no root reaches it), and <code>numeric.table</code>, <code>numeric.tableLen</code>, <code>numeric.windowMax</code> — kept-source functions that vanished because the inliner folded their small bodies into <code>main</code>, after which nothing reachable referenced the originals.",
    "perf.bytes.pool":
      "The <strong>string pool</strong> line shows both halves of the pool's behavior: 3 literals, 96 bytes carried, and 1 literal (24 bytes) pruned because no kept code referenced it.",
    "perf.bytes.units":
      "The <strong>units</strong> split is the multi-file answer — in this project <code>numeric.rho</code>'s one kept body IS the module's user code, <code>main.rho</code>'s the rest. If one import dominates this list, that import is your size.",
    "perf.bytes.data":
      "The <strong>data blocks</strong> carry their roots, so a pool's bytes trace to the functions that keep it alive.",
    "perf.bytes.tofile":
      "<code>--report=&lt;file&gt;</code> writes the same text to a file (<code>-</code> and the bare flag mean stdout); the report is measurement only — a reported build emits bytes identical to an unreported one, checked by checksum in the byte-identity section below.",

    "perf.why.title": "One symbol's keep chain: --report=why:",
    "perf.why.body":
      "The full report answers &ldquo;where are the bytes&rdquo;; the <code>why:</code> form answers &ldquo;why is THIS symbol here&rdquo; — one symbol, one chain, nothing else. Four questions, four answers:",
    "perf.why.read":
      "The symbol spells a kept function's IR name (the <code>unit/leaf</code> form works too — <code>std/json.parse</code> resolves to the IR's <code>json.parse</code>), a tree-shaken name, or a runtime helper. A data block's bytes trace through the roots its <code>data</code> line names in the full report: the pool's roots are the kept functions whose code mentions its literals, and <code>why:</code> on one of those names prints the chain that keeps — and so keeps the block alive. The refusal is the map of everything the report holds, so a wrong guess still moves you forward. (Each answer's build also prints its own <code>wrote ...</code> line first, as every build does; elided above.)",

    "perf.edges.title": "Tree-shaking's edges",
    "perf.edges.body":
      "The module's roots are the program entry, the <code>#[export]</code>ed pub functions, the exported library surface, and the rooted hook families; everything unreachable from those is dropped before emission. Two edges of that rule explain most &ldquo;why is my module large&rdquo; surprises.",
    "perf.edges.imports":
      "<strong>An unused import costs almost nothing — a used one drags its family in.</strong> The trio under <code>lab/perf-walkthrough/</code> is one program in three versions: <code>no-import.rho</code> (no std import), <code>unused-import.rho</code> (imports <code>std/json</code> and <code>std/iter</code>, uses neither) and <code>used-import.rho</code> (one <code>json.parse</code> call):",
    "perf.edges.imports.read":
      "The unused import's 227 names (json's parser and serializer, the bigint engine under its number handling, text's family iter pulls) all tree-shake away, and their string literals prune with them — 35 literals, 1,608 bytes — leaving the module 1.3 KB over the no-import build. But one <em>used</em> call — <code>json.parse</code> alone — pulls the decode path it needs, the helpers that path calls, and the literals they name: 43 KB more. That is the trade to read when an import shows up in your units split: the import itself is free; the first call into it sets the price.",
    "perf.edges.inlined":
      "<strong>Small helpers are not in the module — they are in their callers.</strong> <code>numeric.table</code> is nine lines of source with no byte in the module: the inliner folded it into <code>main</code>, the emitter's reachability walk found no remaining reference, and the report lists it under <code>tree-shaken</code> with a note's difference from <code>numeric.rescale</code>, which nothing ever called. If a function you can see in your source has no <code>fn</code> line, the <code>why:</code> form on its name tells you which of the two happened.",

    "perf.compare.title": "What moved between two builds: --compare",
    "perf.compare.body":
      "Sizes are relative: the question is usually &ldquo;what did my edit cost&rdquo;. Build one report before the edit, one after, and <code>--compare</code> folds them into per-function deltas — changed, new and gone, totals on the header line. The walkthrough's edit: three rungs deleted from <code>windowSum</code>'s division ladder (<code>/79</code>, <code>/83</code>, <code>/89</code>):",
    "perf.compare.read":
      "(The build also printed its full report — <code>--report=-</code> means stdout — before the comparison; the two <code>compare</code> lines are the tail of that output.) Only movement is listed — an unchanged module says so in one line — and when both the new report and the comparison name the same file, the deltas are over the file's old contents (the previous report is read before the new one lands). The formats are machine-stable (fixed line prefixes: <code>fn </code>, <code>rt </code>, <code>cmp </code>, <code>counters </code>), so this is the seam your own scripts read.",

    "perf.webglue.title": "The web glue's inline threshold",
    "perf.webglue.body":
      "For <code>rho build --web</code>, the size question turns practical: does the module ride in the glue as base64, or get fetched beside it? The threshold decides — <code>--inline-max-bytes &lt;N&gt;</code> embeds the module when it fits (<code>[web] inline-max-bytes</code> spells the same), default 0, never:",
    "perf.webglue.read":
      "At or below the threshold: one self-contained <code>.js</code>, <code>load()</code> needs no sibling fetch, and the note says so. Above it: the module ships as its own <code>.wasm</code> beside the glue and the glue fetches it — no note, because nothing was hidden. (The base64 body itself costs ~4/3 the module's bytes inside the glue; the threshold is where you decide that premium is worth one fewer request.) The debug build's instruments change this arithmetic — a <code>--debug</code> or <code>debug = \"full\"</code> build carries the overflow checks and the shadow-stack bookkeeping in every body, and a <code>debug = \"full\"</code> build carries the <code>rho_debug</code> section the report shows against the code section:",
    "perf.webglue.debug":
      "(from a five-line project built with <code>debug = \"full\"</code> in its manifest, for scale) — so an instrumented module that just fits your threshold may not fit once you debug it, and that line is how you check before shipping.",

    "perf.identity.title": "Same inputs, same bytes",
    "perf.identity.body":
      "One rule underwrites every number in this part: two builds with the same inputs are byte-identical, and a measurement never moves a byte. The checksum, taken over the walkthrough's own builds:",
    "perf.identity.read":
      "Reported or not, the module is the same bytes. The rule's fine print is worth one probe: &ldquo;same inputs&rdquo; means the same source <strong>bytes</strong> — the bounds checks bake their failing sites' source byte offsets as immediates, so even a comment shifts every offset after it and moves the module. Adding <code> // probe comment</code> to one constant's line and rebuilding changed the checksum (then changing it back restored it, byte for byte):",
    "perf.identity.fine":
      "Deterministic, not frozen: identical inputs, identical bytes; moved inputs, moved bytes — and that is what &ldquo;moving bytes&rdquo; means here. <code>--compare</code>'s deltas describe code-section movement between builds, the cache hit returns the same bytes a compile would have written, <code>--opt none|size|speed</code> picks which passes run with identical program results at every level — and none of the measurement surface (<code>--report</code>, <code>--compare</code>, <code>--mem-report</code>) participates in the output. Measure freely; the artifact does not notice.",

    "perf.compiler.title": "When the answer is the compiler",
    "perf.compiler.body":
      "Sometimes the walkthrough ends at a pass, not at your source: the program is already the shape the tools recommend, and the remaining question is what the compiler itself does about it. That answer is committed, measured, and checkable — never a promise.",
    "perf.compiler.pipeline":
      "<strong>The pass list is the spec.</strong> <code>spec/internals/pipeline.md</code> spells the pipeline in order — the inliner and its budgets, constant folding/propagation with block-local GVN, bounds-check elision, the loop passes, escape promotion, RC insertion — and <code>spec/internals/memory.md</code> holds the escape-promotion rule: a struct constructor whose every use stays in its function never allocates at all. When the run report shows a hot constructor allocating, check whether it escapes; the fix is usually a scope, not a rewrite.",
    "perf.compiler.records":
      "<strong>The levers are measured, in records.</strong> Every optimization the compiler carries has an A/B record under <code>lab/results/</code> — <code>bounds-elision-{before,after}.json</code>, <code>unroll-*.json</code>, <code>const-use-*.json</code>, <code>chain-ride-*.json</code>, <code>escape-stack.json</code>, <code>vec-prize.json</code>, <code>bulk-copy-fill-*.json</code>, <code>static-closures-ab.json</code> and the rest — each with its harness committed beside the corpus it measured, each a row in <code>lab/walls-ledger.json</code> whose <code>retake.command</code> re-runs it. The honest verdicts are part of the same discipline: rows exist for measured NO-OPs too (<code>registry-intern-scale.json</code> — the probe found the linear intern trivial at every scale it can reach, so the code stays), and a refused rewrite is recorded with its numbers, not silently dropped.",
    "perf.compiler.gate":
      "<strong>The gate is a ratio with a name.</strong> The release gate's perf-record check judges the committed four-kernel record against the perf rule — every kernel within 1.5x of Rust on V8 — and the runner prints each kernel's current ratio when it does. <code>docs/release-gates.md</code> spells the full list.",
    "perf.compiler.close":
      "So the walkthrough's last step is the same as its first: run the tool that measures the thing you are asking about, and read the record that committed the answer.",

    "perf.next.title": "Where next",
    "perf.next.body":
      "The <a href=\"../cli/\">CLI reference</a> documents every flag this page used, and <code>rho help &lt;command&gt;</code> is the current manual; the <a href=\"../faq/\">FAQ</a> answers the traps the reports expose. The fixtures these commands ran live in the repository under <code>lab/perf-walkthrough/</code>, and the committed measurement records under <code>lab/results/</code> — take your own numbers with the same commands and compare.",
  },

  zh: {
    "page.title": "rho — 模块为什么慢、为什么大？",
    "page.meta":
      "测量走查：rho build --report 与 why: 形式、rho run --report 与 --mem-report、泄漏检查与陷阱行、rho bench 与 walls 账本——每一项都对着真实程序走一遍，原样引用命令真实打印的内容。",
    "perf.eyebrow": "性能",
    "perf.head": "模块为什么<em>慢、为什么大？</em>",
    "perf.lede":
      "每个 rho 程序员早晚要问的两个问题，以及回答它们的工具——每一项都对着真实程序走一遍，原样引用命令真实打印的内容。",

    "perf.tools.title": "工具，以及本页的引用方式",
    "perf.tools.body":
      "工具随 CLI 一起发布——<code>rho build --report</code> 量模块的字节，<code>rho run --report</code> 与 <code>--mem-report</code> 量一次运行对堆做了什么，泄漏检查与陷阱行随每次运行回家，<code>rho bench</code> 与实验室的 walls 账本量秒——本页把每一项都对着真实程序走一遍。",
    "perf.tools.rule":
      "没运行过的东西不做断言：下面的每段输出都是这里某条命令真实产生的，对着仓库里随文档一起提交的 <code>lab/perf-walkthrough/</code> 固定装置（命令拼写来自 <code>rho</code> 即构建产物 <code>packages/cli/dist/cli.js</code> 的检出）。<code>rho help &lt;command&gt;</code> 是这里所有内容权威且最新的手册——当本页与 help 不一致时，以 help 为准。",

    "perf.compile.title": "编译慢：分步行与缓存",
    "perf.compile.body":
      "先把问题一分为二：是<strong>编译</strong>慢，还是<strong>运行</strong>慢？工具不同，从症状通常就能看出来（构建卡住 vs. 程序爬行）。<code>rho run --verbose</code>（以及 <code>rho build --verbose</code>）把分步行加到 stderr，编译也在其中，各带墙钟时间。下面的项目是 <code>lab/perf-walkthrough/bigscan</code>（<code>rho.toml</code>、<code>src/main.rho</code>、<code>src/numeric.rho</code>）；三次运行分别是冷构建、热构建与 <code>--no-cache</code> 的一次：",
    "perf.compile.read":
      "差距来自共享编译缓存，清单旁边的 <code>.rho-cache/</code>：一个条目存下编译出的模块以及编译加载的每个输入，各带内容哈希；查找时全部重新哈希——项目导入闭包里任何位置的一次编辑都会未命中，命中则给出与同样编译逐字节相同的结果。所以缓存不可能端出过期的模块：你刚做的编辑挪动了一个哈希，下一次编译就是真编译（上面的 70 ms 与 85 ms 都是真实编译——它们骑在一台负载 ~10、12 核的机器上；持久的事实是编译与缓存命中之间的数量级差，安静机器上的操作步骤在下面，自己的数字请那样取）。当你无论如何<em>怀疑</em>缓存时——一次运行表现得像昨天的源码，无论什么原因——<code>--no-cache</code> 是逃生口：全新编译，不碰任何条目。",
    "perf.compile.phases":
      "没有缓存借口、编译却比预期慢时，实验室的分析器是工具：<code>lab/compspeed-profile.mjs</code> 按流水线的 pass 逐个计时它的语料，其提交的读数（<code>lab/results/compspeed-*.json</code>、<code>lab/walls-ledger.json</code> 里的账本行）给出预期的形状——少数几个 pass（常量折叠/传播、emit、内联器）扛着大部分墙钟，语料逐文件的墙钟列在旁边。",

    "perf.runreport.title": "运行慢：运行报告",
    "perf.runreport.body":
      "<code>rho run --report</code> 带着运行插桩重新编译——每个函数三个计数器字（分配、dup、drop）——运行结束后，为计数器动过的每个函数打印一行。固定装置是 <code>lab/perf-walkthrough/churn.rho</code>：两个函数构建同一个字符串，一个反复拼接（<code>s = s + \"x\"</code>，每次重建整个字符串），一个追加（<code>s += \"x\"</code>），各 60 次调用、40 轮迭代、每轮 22 次追加：",
    "perf.runreport.read":
      "把这些行读成按函数讲的分配故事。一次分配记在造成它的代码所在函数头上——对象构造或调用会分配的运行时助手——被调方的流量留在被调方自己的行里。<code>slowJoin</code> 与 <code>fastJoin</code> 构造了同样多的 52,800 个对象（60 × 40 × 22 次追加）；分道扬镳的是 dup 与 drop。<code>slowJoin</code> 的 52,860 次 dup 是旧字符串的字节被复制进每一个新串——每次追加都重建的循环写出的 O(n²) 形状。<code>fastJoin</code> 几乎不 dup（60 次），<code>main</code> 的行除了 drop 两半返回的 120 个字符串外一片安静。计数器与负载无关——数的是位置，不是秒——这正是繁忙机器上第一个该拿的证据。",
    "perf.runreport.inlined":
      "报告用沉默教了一条注意：被内联器折进调用方的被调方没有自己的行。<code>lab/perf-walkthrough/tiny-callee.rho</code> 是一个单语句的分配型助手、被循环调用——它的流量记在 <code>main</code> 的行里：",
    "perf.runreport.silence":
      "沉默本身就是答案——你在追的流量骑在调用方的行上——churn 固定装置的函数体特意养到内联预算之外，就是为了让各行分开。",
    "perf.runreport.timed":
      "计数器告诉你<em>在哪</em>；是否在<em>秒上</em>要紧是下一个问题，在任何机器上诚实的问法是让程序给自己的两半计时。<code>lab/perf-walkthrough/churn-timed.rho</code> 是 churn 加上每半圈一圈 <code>std/clock</code>：",
    "perf.runreport.ratio":
      "两半骑在同一台负载的机器上，所以比值（这里 ~26x，随机器移动）才是证据，而不是任何一个墙钟。两半搅动的堆交给 <code>--mem-report</code> 汇总——运行结束后分配器的总计：",
    "perf.runreport.heap":
      "分配与释放平衡，退出时无存活，高水位说明整个循环的工作集从没超过 2,560 字节——churn 是吞吐问题，不是内存问题，报告刚刚告诉了你该去找哪一种修法。",

    "perf.seconds.title": "诚实地量秒：安静闸门与 walls 账本",
    "perf.seconds.body":
      "<code>rho bench</code> 按 std/bench 的协议量 <code>*.bench.rho</code> 文件（<code>lab/perf-walkthrough/scan.bench.rho</code> 是窗口扫描内核）——预热、计时轮次、每内核最好与中位。它拒绝在它无法担保的机器上报数字：一个校准内核看守时钟，一分钟负载均值看守机器，拒绝时两样都打印：",
    "perf.seconds.rule":
      "这条拒绝就是本页所有数字遵守的规则：不带负载引用的墙钟不是证据。<code>--force</code> 可以压过它，而且动静很大；提交的记录从没需要过悄悄的压过。",
    "perf.seconds.ledger":
      "想要一个活得比机器情绪长的数字，仓库自己的尺子是 walls 账本 <code>lab/walls-ledger.json</code>：<code>lab/results/</code> 里每份带计时测量的记录一行，行里写明记录、它的测试架，以及重取它的确切命令（<code>retake.command</code>），外加重取必须复现的头条字段。性能闸门评判的四内核记录是 <code>lab/results/baseline.json</code>（2026-12-21 取自一台 Apple M4 Pro，一分钟负载 74.16——机器块把它写在数字旁边）；它的 mandel 行是每一行共有的形状：",
    "perf.seconds.baseline":
      "Mandelbrot 逃逸计数，f64，1600x1000 网格：rho 219.01 ms 对 Rust-on-V8 的 198.18——1.11x，负载写在记录里。CLI 把同样的记录当回归基线读回：<code>rho bench --baseline &lt;record&gt;</code> 接受实验室记录的 <code>kernels.&lt;name&gt;.rho_ms</code>，与它自己的 <code>--json</code> 形状并列，任何内核越过噪声线（记录的 <code>noise_bar</code>，否则配方的 1.50x）就退出 1——记录的内核必须按名字与基准集对上，这正是让基线保持诚实的纪律。提交的记录是&ldquo;rho 应该多快&rdquo;的机器可查答案；你的 <code>rho bench</code> 运行是你把程序对照<em>你的</em>机器检查的方式。",

    "perf.traps.title": "运行死在半路：陷阱行与影子栈",
    "perf.traps.body":
      "会陷阱的运行在任何报告打印之前就结束——所以垂死运行的第一个工具是陷阱本身，每次运行都带着文件、行、列打印：",
    "perf.traps.debug":
      "<code>--debug</code> 把溢出陷阱和影子调用栈打开构建：失败的行带着把它领到那里的调用链回家，每个活跃调用一帧，最内层在前，各自点名调用者与调用位置：",
    "perf.traps.read":
      "陷阱行点名 <code>mix</code> 内（第 5 行）失败的读取；栈点名谁调了它——<code>readEntry</code> 的第一个 <code>mix</code> 调用、<code>dispatch</code>、<code>main</code>。注意链里没有的：被内联器折掉的小被调方不是帧，因为它们不在机器栈的调用里——固定装置的函数体特意垫到内联预算之外，好让链在演示里活下来。调试构建的仪器费真实字节（见下面的 <code>rho_debug</code> 段）而且改变模块，所以它是诊断构建，不是发布形状；<code>debug = \"full\"</code> 在每个语句边界加步进钩子——<code>rho-dap</code>（调试适配器）驱动单步与局部变量所用的表面——报告把它的重量单独列成一行。",

    "perf.leaks.title": "泄漏裁决",
    "perf.leaks.body":
      "每次运行的出口都被检查：返回时仍有堆对象存活的 <code>main</code> 判运行失败、退出码 1，行下跟着直方图——每个对象的类型与分配位置，以及指出哪个弱引用能断开循环的修法提示。<code>lab/perf-walkthrough/leaky.rho</code> 是两个互指的节点：",
    "perf.leaks.read":
      "检查读的计数器是模块自己的 <code>__rho_live_objects()</code> 导出——宿主（web 胶水、register、playground 运行器）在任何驱动之后读堆用的同一个函数；规则在 <code>spec/abi.md</code> 的内存章。检查也在陷阱之后活着——分配日志活在线性内存里，比失败的运行命长——所以在既陷阱又泄漏的运行上，<code>--leak-report</code> 把直方图渲染在陷阱行下：",
    "perf.leaks.optout":
      "（第五个是固定装置自己的数组——它的分配位置是 main 调用的数组新建助手，陷阱在它的 drop 之前开火。）故意泄漏的守护进程用 <code>[build] allow-leaks = true</code> 选择退出，豁免记进模块的 <code>rho_abi</code> 记录——预构建的模块带着自己的行为。",

    "perf.bytes.title": "模块为什么大？构建报告",
    "perf.bytes.body":
      "<code>rho build --report</code> 在构建之后量出被发射的模块——一整块文本回答&ldquo;字节去哪了&rdquo;。项目还是 <code>lab/perf-walkthrough/bigscan</code>：",
    "perf.bytes.elided":
      "（两行 <code>...</code> 都没藏你需要的东西——第一行省的是构建的输出路径前缀，第二行是 <code>__rho_live_objects</code> 与启动包装之间二十行运行时助手，完整输出里逐个带字节数——权重是代码段自己的条目大小：各组的条目加上每组的计数前缀，加起来就是段负载，编译器用一个对模块的普通解码检查这个和。）读法：",
    "perf.bytes.fn":
      "<strong><code>fn</code> 行</strong>是构建保留的用户函数，各带摇树保留它的理由链。<code>numeric.windowSum</code> 是 3,147 字节，因为 <code>main</code> 调它；<code>main</code> 是 410，因为它是入口。",
    "perf.bytes.rt":
      "<strong><code>rt</code> 行</strong>是模块真正用到的运行时助手，按需收进来。2,265 字节的 <code>rho_drop</code> 是 drop 走查——有堆类型就有的副产品，在多数模块间一模一样，<em>不是</em>你的源码弄大的东西。",
    "perf.bytes.shaken":
      "<strong><code>tree-shaken</code></strong> 点名没进模块的：<code>numeric.rescale</code>（没有根够到它），以及 <code>numeric.table</code>、<code>numeric.tableLen</code>、<code>numeric.windowMax</code>——源码里保留过的函数，因为内联器把小函数体折进 <code>main</code> 之后，再没有可达的引用指向原件，于是消失了。",
    "perf.bytes.pool":
      "<strong>字符串池</strong>一行展示池行为的两半：3 个字面量、96 字节随行，1 个字面量（24 字节）因为没有被保留代码引用而被剪掉。",
    "perf.bytes.units":
      "<strong>units</strong> 拆分是多文件的答案——在这个项目里 <code>numeric.rho</code> 的那一个保留函数体就是模块的用户代码，<code>main.rho</code> 的是其余。如果清单里一个导入占大头，那个导入就是你的体积。",
    "perf.bytes.data":
      "<strong>数据块</strong>带着自己的根，所以池的字节能追到养活它的那些函数。",
    "perf.bytes.tofile":
      "<code>--report=&lt;file&gt;</code> 把同样的文本写进文件（<code>-</code> 与裸旗标指 stdout）；报告只是测量——带报告的构建发出的字节与不带报告的完全相同，字节一致性一节里有校验和为证。",

    "perf.why.title": "一个符号的保留链：--report=why:",
    "perf.why.body":
      "完整报告回答&ldquo;字节在哪&rdquo;；<code>why:</code> 形式回答&ldquo;这个符号为什么在这&rdquo;——一个符号、一条链、别无其他。四个问题，四个答案：",
    "perf.why.read":
      "符号拼写保留函数的 IR 名（<code>unit/leaf</code> 形式也行——<code>std/json.parse</code> 解析到 IR 的 <code>json.parse</code>）、被摇掉的名字，或运行时助手。数据块的字节顺着完整报告里 <code>data</code> 行点名的根追：池的根是代码提到其字面量的那些保留函数，对其中一个名字用 <code>why:</code> 会打印养活它的链——也就养活了块。拒绝本身是报告所含一切的地图，猜错了也照样把你往前推。（每个答案的构建也先打印自己的 <code>wrote ...</code> 行，如每次构建那样；上面省去。）",

    "perf.edges.title": "摇树的边缘",
    "perf.edges.body":
      "模块的根是程序入口、<code>#[export]</code> 过的 pub 函数、库对外的导出面，以及有根的钩子族；从这些不可达的一切在发射前被丢掉。这条规则的两个边缘解释了大多数&ldquo;模块为什么大&rdquo;的意外。",
    "perf.edges.imports":
      "<strong>没用的导入几乎不花钱——用了一个就把它全家拖进来。</strong><code>lab/perf-walkthrough/</code> 下的三件套是同一个程序的三个版本：<code>no-import.rho</code>（无 std 导入）、<code>unused-import.rho</code>（导入 <code>std/json</code> 与 <code>std/iter</code>，都不用）和 <code>used-import.rho</code>（一次 <code>json.parse</code> 调用）：",
    "perf.edges.imports.read":
      "没用导入的 227 个名字（json 的解析器与序列化器、藏在数字处理下面的 bigint 引擎、text 家族被 iter 拉的）全部摇掉，字符串字面量跟着剪——35 个字面量、1,608 字节——模块只比无导入构建多 1.3 KB。但一次<em>用了的</em>调用——单单一处 <code>json.parse</code>——把它需要的解码路径、那条路径调的助手、它们点名的字面量全拉进来：多 43 KB。导入在你的 units 拆分里露头时要读的就是这笔账：导入本身免费；第一次调用它才定价。",
    "perf.edges.inlined":
      "<strong>小助手不在模块里——它们在调用方体内。</strong><code>numeric.table</code> 是九行源码，模块里没有一个字节：内联器把它折进 <code>main</code>，发射器的可达性走查找不到剩余引用，报告把它列在 <code>tree-shaken</code> 下，与从来没人调过的 <code>numeric.rescale</code> 只差一条注记。你源码里看得见的函数没有 <code>fn</code> 行时，对它的名字用 <code>why:</code> 会告诉你是哪一种。",

    "perf.compare.title": "两次构建之间什么动了：--compare",
    "perf.compare.body":
      "体积是相对的：问题通常是&ldquo;我这次编辑花了多少&rdquo;。编辑前建一份报告、编辑后再建一份，<code>--compare</code> 把它们折成逐函数的增量——改了的、新增的、消失的，总量在表头行。走查里的编辑：从 <code>windowSum</code> 的除法梯子上删掉三级（<code>/79</code>、<code>/83</code>、<code>/89</code>）：",
    "perf.compare.read":
      "（构建在比较之前也打印了完整报告——<code>--report=-</code> 指 stdout；那两行 <code>compare</code> 是那段输出的尾巴。）只列动过的——没变的模块用一行说明——而当新报告与比较对象指同一个文件时，增量是对文件旧内容算的（上一份报告在新一份落盘前先读）。格式机器稳定（固定行前缀：<code>fn </code>、<code>rt </code>、<code>cmp </code>、<code>counters </code>），所以这是你自己的脚本该读的接缝。",

    "perf.webglue.title": "web 胶水的内联阈值",
    "perf.webglue.body":
      "对 <code>rho build --web</code>，体积问题变成实际的：模块是作为 base64 骑在胶水里，还是躺在旁边被取？阈值决定——<code>--inline-max-bytes &lt;N&gt;</code> 在装得下时把模块嵌进去（<code>[web] inline-max-bytes</code> 拼写同一个），默认 0，从不：",
    "perf.webglue.read":
      "在阈值或以下：一个自足的 <code>.js</code>，<code>load()</code> 不需要旁边的取件，注释也这么说。之上：模块作为自己的 <code>.wasm</code> 与胶水并列发布，胶水去取它——没有注释，因为什么都没藏。（base64 本身在胶水里花掉模块字节的 ~4/3；阈值就是你判断这笔溢价值不值少一次请求的地方。）调试构建的仪器改变这笔算术——<code>--debug</code> 或 <code>debug = \"full\"</code> 的构建在每个函数体里带溢出检查与影子栈簿记，<code>debug = \"full\"</code> 的构建还带报告对着代码段展示的 <code>rho_debug</code> 段：",
    "perf.webglue.debug":
      "（来自清单里带 <code>debug = \"full\"</code> 构建的一个五行项目，给你个量级）——所以正好塞进阈值的插桩模块，一调试可能就塞不进了，发布之前要查的就是这一行。",

    "perf.identity.title": "同样的输入，同样的字节",
    "perf.identity.body":
      "这部分每个数字脚下有一条规则：输入相同的两次构建逐字节相同，测量不挪动任何字节。校验和取自走查自己的构建：",
    "perf.identity.read":
      "带不带报告，模块都是同样的字节。规则的细则值得一次探针：&ldquo;同样的输入&rdquo;指同样的源码<strong>字节</strong>——边界检查把失败位置的源码字节偏移当场立即数烘进模块，所以连一条注释都会挪动其后每个偏移、移动模块。在一行常量后面加 <code> // probe comment</code> 再构建，校验和变了（改回去之后逐字节复原）：",
    "perf.identity.fine":
      "确定，不是冻结：输入相同，字节相同；输入移动，字节移动——这就是这里&ldquo;移动字节&rdquo;的意思。<code>--compare</code> 的增量描述的是构建之间代码段的移动，缓存命中返回的是与编译会写出的相同的字节，<code>--opt none|size|speed</code> 挑选跑哪些 pass、每一级程序结果都相同——而测量面（<code>--report</code>、<code>--compare</code>、<code>--mem-report</code>）没有一样参与输出。随便量；工件没有察觉。",

    "perf.compiler.title": "当答案是编译器的",
    "perf.compiler.body":
      "有时走查的终点是某个 pass，不是你的源码：程序已经是工具推荐的样子，剩下的问题是编译器自己对它做了什么。那个答案是提交过的、测过的、可查的——从来不是许诺。",
    "perf.compiler.pipeline":
      "<strong>pass 清单就是规范。</strong><code>spec/internals/pipeline.md</code> 按顺序写明流水线——内联器与它的预算、带块内 GVN 的常量折叠/传播、边界检查消除、循环 pass、逃逸提升、RC 插入——<code>spec/internals/memory.md</code> 持有逃逸提升的规则：每次使用都留在自己函数里的结构体构造器根本不分配。运行报告显示某个热点构造器在分配时，先查它是否逃逸；修法通常是一个作用域，不是一次重写。",
    "perf.compiler.records":
      "<strong>杠杆是测过的，在记录里。</strong>编译器落地的每个优化在 <code>lab/results/</code> 下有一份 A/B 记录——<code>bounds-elision-{before,after}.json</code>、<code>unroll-*.json</code>、<code>const-use-*.json</code>、<code>chain-ride-*.json</code>、<code>escape-stack.json</code>、<code>vec-prize.json</code>、<code>bulk-copy-fill-*.json</code>、<code>static-closures-ab.json</code> 等等——各带与被测语料一起提交的测试架，各是 <code>lab/walls-ledger.json</code> 里的一行、行里的 <code>retake.command</code> 能重跑它。诚实的裁决属于同一条纪律：量过确认为 NO-OP 的也有行（<code>registry-intern-scale.json</code>——探针发现线性 intern 在它够得到的每个规模上都平凡，代码保持原样），被拒绝的重写带着数字记录在案，不是悄悄丢掉。",
    "perf.compiler.gate":
      "<strong>闸门是一个有名字的比值。</strong>发布闸门的 perf-record 检查把提交的四内核记录对着性能规则评判——每个内核在 Rust on V8 的 1.5x 之内——评判时运行器把每个内核当前的比值打印出来。<code>docs/release-gates.md</code> 写明完整清单。",
    "perf.compiler.close":
      "所以走查的最后一步与第一步相同：运行量你所问之事的工具，然后读提交了答案的记录。",

    "perf.next.title": "接下来",
    "perf.next.body":
      "<a href=\"../cli/\">CLI 参考</a>写明本页用到的每个旗标，<code>rho help &lt;command&gt;</code> 是最新手册；<a href=\"../faq/\">常见问题</a>回答报告暴露的那些陷阱。这些命令跑过的固定装置在仓库的 <code>lab/perf-walkthrough/</code> 下，提交的测量记录在 <code>lab/results/</code> 下——用同样的命令取你自己的数字，然后比较。",
  },
};
