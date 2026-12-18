/**
 * The example titles, by file, in both languages — pure data, no imports,
 * so the site tests can read it straight from TypeScript the way they read
 * the copy dictionaries.
 *
 * The `// title:` header of each example (English) is the fallback, so a
 * malformed entry can never hide an example; the site tests pin full
 * coverage — every example in `examples/` carries an entry whose `en`
 * equals its `// title:` header and whose `zh` is nonempty — so a new
 * example fails the suite until its Chinese title is written. Keys are
 * example file names, so the list stays honest with `examples/`.
 *
 * Lives apart from the copy dictionaries because only the pages that name
 * examples (the playground, the examples gallery) should bundle it; the
 * lookup lives in example-titles.ts beside `currentLang`.
 */

import type { Lang } from "./i18n.js";

export const EXAMPLE_TITLES: Readonly<Record<string, Readonly<Record<Lang, string>>>> = {
  "01-fibonacci.rho": { en: "Fibonacci", zh: "斐波那契" },
  "02-structs-and-traits.rho": { en: "Structs and traits", zh: "结构体与 trait" },
  "03-result.rho": { en: "Result and the ? operator", zh: "Result 与 ? 运算符" },
  "04-collections.rho": { en: "Collections", zh: "集合" },
  "05-weak.rho": { en: "Deterministic lifetimes with weak[T]", zh: "weak[T] 与确定的生命周期" },
  "06-loops.rho": { en: "Loops", zh: "循环" },
  "07-numbers.rho": { en: "Numbers, characters and strings", zh: "数字、字符与字符串" },
  "08-for-and-patterns.rho": { en: "For loops and match patterns", zh: "for 循环与 match 模式" },
  "09-closures.rho": { en: "Closures and function values", zh: "闭包与函数值" },
  "10-generics.rho": { en: "Generics", zh: "泛型" },
  "11-printing.rho": { en: "Printing and string interpolation", zh: "打印与字符串插值" },
  "12-casts-and-bytes.rho": { en: "Casts and the byte law", zh: "类型转换与 byte 法则" },
  "13-trait-bounds.rho": { en: "Trait bounds on generics", zh: "泛型上的 trait 约束" },
  "14-match-guards.rho": { en: "Match guards, or and range patterns", zh: "match 守卫、或模式与范围模式" },
  "15-shared-captures.rho": { en: "Shared captures and method values", zh: "共享捕获与方法值" },
  "16-struct-patterns.rho": { en: "Struct patterns", zh: "结构体模式" },
  "17-sets-bytes-maps.rho": { en: "Sets, bytes and map snapshots", zh: "集合、字节与 Map 快照" },
  "18-read-line.rho": { en: "Reading standard input", zh: "读取标准输入" },
  "19-tail-recursion.rho": { en: "Deep tail recursion", zh: "深层尾递归" },
  "20-strings.rho": { en: "Strings, character by character", zh: "逐个字符处理字符串" },
  "21-dynamic-dispatch.rho": { en: "Dynamic dispatch with dyn Trait", zh: "dyn Trait 动态派发" },
  "22-tuples-and-operators.rho": { en: "Tuples and operators", zh: "元组与运算符" },
  "65-value-structs.rho": { en: "Value structs: small values stored inline", zh: "值结构体：内联存储的小值" },
  "74-fixed-arrays.rho": { en: "Fixed arrays: counted sequences stored inline", zh: "固定数组：内联存储的定长序列" },
  "75-slices.rho": { en: "Slices: borrowing views at no allocation", zh: "切片：零分配的借用视图" },
  "76-loop-consts.rho": { en: "Loops, constants and early exits", zh: "循环、常量与提前退出" },
  "77-counter.rho": { en: "Mutating methods: fn bump(mut self)", zh: "可变方法：fn bump(mut self)" },
  "79-struct-punning.rho": { en: "Field punning", zh: "字段双关" },
  "80-show-trait.rho": { en: "Show: printing user types", zh: "Show：打印用户类型" },
  "81-format-specs.rho": { en: "Format specs in string interpolation", zh: "字符串插值的格式说明符" },
  "23-patterns-strings.rho": { en: "Matching strings and character ranges", zh: "匹配字符串与字符范围" },
  "24-stderr.rho": { en: "Writing to standard error", zh: "写入标准错误" },
  "25-word-frequency.rho": { en: "Word frequency — traits, maps and tuples together", zh: "词频统计：trait、Map 与元组" },
  "26-bounds-and-unchecked.rho": { en: "Bounds checks and the unchecked hatch", zh: "边界检查与 unchecked 逃生门" },
  "27-indexing.rho": { en: "Indexing sugar", zh: "索引语法糖" },
  "28-loop-labels.rho": { en: "Labeled loops", zh: "带标签的循环" },
  "29-for-with-index.rho": { en: "For with index", zh: "for 与下标" },
  "30-collection-literals.rho": { en: "Collection literals", zh: "集合字面量" },
  "31-deferred-init.rho": { en: "Deferred initialization", zh: "延迟初始化" },
  "32-constructor-sugar.rho": { en: "Constructor sugar", zh: "构造器语法糖" },
  "33-transport-checksum.rho": { en: "Transport checksum — base64 and CRC-32 together", zh: "传输校验和：base64 与 CRC-32" },
  "34-pendulum-table.rho": { en: "A pendulum notebook — math and fmt together", zh: "单摆笔记：math 与 fmt" },
  "35-print-queue.rho": { en: "The print queue — pqueue and deque together", zh: "打印队列：pqueue 与 deque" },
  "36-sine-tone.rho": { en: "A sine tone as a WAV file — wav and bytesio together", zh: "正弦波 WAV：wav 与 bytesio" },
  "37-seeded-darts.rho": { en: "Seeded darts — a Monte Carlo estimate that repeats forever", zh: "带种子的飞镖：永远可复现的蒙特卡洛" },
  "38-leaderboard.rho": { en: "The club leaderboard — stable sort over an ordered map", zh: "俱乐部排行榜：有序 Map 上的稳定排序" },
  "39-csv-to-json.rho": { en: "Weather table — CSV in, JSON out", zh: "气象读数：CSV 进，JSON 出" },
  "40-image-pipeline.rho": { en: "Image pipeline — PNG encode, decode, resize, gray", zh: "图像流水线：PNG 编码、解码、缩放、灰度" },
  "41-audio-spectrum.rho": { en: "An audio spectrum — wav and dsp together", zh: "音频频谱：wav 与 dsp 协作" },
  "42-video-motion.rho": { en: "Video motion — a y4m stream built and analyzed in memory", zh: "视频运动：在内存里拼出并分析 y4m 流" },
  "43-mlp-xor.rho": { en: "A fixed-weight MLP — the XOR gate through std/nn", zh: "固定权重的 MLP：跑在 std/nn 上的 XOR 门" },
  "44-audio-chain.rho": { en: "An audio chain — from one sine to a level, in std/audio calls", zh: "音频链路：从一声正弦到一段电平的 std/audio 调用" },
  "45-nn-train.rho": { en: "Training XOR — Adam drives a seeded MLP to convergence", zh: "训练出 XOR：Adam 把带种子的 MLP 带到收敛" },
  "46-picture-ppm.rho": { en: "A picture for the canvas — a PPM written straight to stdout", zh: "给画布的图片：直接写到标准输出的 PPM" },
  "47-clock-bench.rho": { en: "Bench a busy loop — clock and bench together", zh: "给热循环计时：clock 与 bench 同行" },
  "48-compress.rho": { en: "Compression — one corpus through std/inflate's DEFLATE, both ways", zh: "压缩：一段语料经 std/inflate 的 DEFLATE 双向检验" },
  "49-case-map.rho": { en: "Case mapping — one sentence from Latin-1 accents to Cyrillic", zh: "大小写映射：一句话从拉丁文重音到西里尔字母" },
  "50-image-from-stdin.rho": { en: "A picture from your file — load one, gray it, show it", zh: "来自你文件的图片：载入、灰度、显示" },
  "51-audio-from-stdin.rho": { en: "A sound from your file — load one, gain it, play it", zh: "来自你文件的声音：载入、增益、播放" },
  "52-function-overloads.rho": { en: "Function overloads", zh: "函数重载" },
  "53-simd.rho": { en: "SIMD — four lanes at once", zh: "SIMD：四条通道一起算" },
  "54-bits.rho": { en: "Bit-level writers — fields narrower than a byte", zh: "位级写入：装下比一个字节更窄的字段" },
  "55-bitset.rho": { en: "Bitset — a presence map in 64-bit words", zh: "位数组：64 位字里的在场表" },
  "56-checked.rho": { en: "Checked arithmetic — overflow becomes a value", zh: "受检算术：溢出变成一个值" },
  "57-hex.rho": { en: "Hex — encode bytes, decode strictly", zh: "十六进制：编码字节，严格解码" },
  "58-ini.rho": { en: "INI — parse a config, read it back normalized", zh: "INI：解析配置，规范化读回" },
  "59-props.rho": { en: "Property-based testing — seeded draws, shrinking to the case", zh: "性质测试：种子抽样，收缩到最小反例" },
  "60-test.rho": { en: "std/test — a suite that records, reports and exits", zh: "std/test：记录、报告并给出退出码的套件" },
  "61-time.rho": { en: "std/time — civil dates and durations with no host clock", zh: "std/time：不碰宿主时钟的日期与时长" },
  "62-extern-clock.rho": { en: "Externs — the imports a host must supply", zh: "extern：宿主必须提供的导入" },
  "63-video-write.rho": { en: "Video write — a generated animation into a y4m stream", zh: "视频写入：把生成的动画装进 y4m 流" },
  "64-heart-svg.rho": { en: "A heart from path data — std/svg renders a bezier heart onto a canvas", zh: "路径数据画出的心形：std/svg 把一颗贝塞尔心形渲染到画布上" },
  "66-regex-log.rho": { en: "Log lines — parsing text with std/regex", zh: "日志解析：用 std/regex 解析文本" },
  "67-arc-dial.rho": { en: "A dial from arcs — std/svg strokes the ring, the ticks and the sweep", zh: "圆弧拼出的表盘：std/svg 描出圆环、刻度与扫弧" },
  "68-bigint.rho": { en: "Numbers past 64 bits — exact counting in std/bigint", zh: "越过 64 位的数字：std/bigint 的精确计数" },
  "69-json.rho": { en: "The other half of JSON — parse a document, walk it, compare it", zh: "JSON 的另一半：解析文档、遍历与比较" },
  "70-text-encodings.rho": { en: "One string, three encodings — UTF-8 streamed, UTF-16 pairs, Latin-1", zh: "一个字符串，三种编码：UTF-8 流、UTF-16 代理对、Latin-1" },
  "71-random-shapes.rho": { en: "Beyond uniform — one seed, the shapes a simulation asks for", zh: "不止均匀分布：一颗种子，模拟要问的各种形状" },
  "72-sort-once.rho": { en: "Sort once, search many times — the sorted array as an index", zh: "排序一次，查找多次：把有序数组当索引用" },
  "73-bytesio-format.rho": { en: "A tiny binary format — bytesio's append-only writer, checked cursor", zh: "一个微型二进制格式：bytesio 的只增写入器与受检游标" },
  "82-typed-args.rho": { en: "Explicit type arguments", zh: "显式类型实参：零样本构造器的钥匙" },
};
