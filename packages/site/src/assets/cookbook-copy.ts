/**
 * The cookbook page's own copy (English + Simplified Chinese). Each recipe
 * is one task stated in a sentence, one runnable card, the result pinned —
 * the section prose names the moves the program makes; the cards carry the
 * code, and the tests hold both languages to the same key set.
 */

import type { Copy } from "./i18n.js";

export const COOKBOOK_COPY: Copy = {
  en: {
    "cookbook.title": "rho — the cookbook",
    "cookbook.meta":
      "The rho cookbook: task-shaped recipes with runnable cards — JSON into trees and structs, CSV to JSON, a PNG pipeline, a canvas pixel filter, an AudioWorklet filter's block math, checksum verification, a varint frame decoder, a word-frequency count and a compile-time sine table — every card compiles and runs in your browser.",
    "cookbook.eyebrow": "The cookbook",
    "cookbook.head": "Recipes for <em>jobs that come up</em>",
    "cookbook.lede":
      "Each recipe is one task, stated in a sentence, done in a program small enough to read whole — and every card compiles and runs right here, its result checked the way the guide's cards are.",

    "cookbook.json.title": "Parse JSON into a tree and walk it",
    "cookbook.json.body":
      "<code>std/json</code> parses bytes into the <code>Json</code> enum — <code>Null</code>, <code>Bool</code>, <code>Int</code>, <code>Float</code>, <code>Str</code>, <code>Arr</code>, <code>Obj</code> — never a trap: a malformed document answers a positioned error. A field reads through <code>get</code> (an <code>Option</code>, because a key can be missing) or <code>getOr</code> with the fallback spelled; the walk below sums every <code>Int</code> with an explicit stack, so a deep document is bounded by memory, not by the wasm stack. The canonical serialization round-trips: <code>serialize(parse(text))</code> is a fixed point, and object members come back sorted by key bytes. The error side is the library tier: the card matches the positioned <code>JErr</code> at the call (<code>errMsg</code> for the reason, <code>errPos</code> for the byte); a script that only reports and stops may carry the plain <code>Result[T, string]</code> instead — the one <code>impl From[JErr] for string</code> bridge where the two types meet, then <code>?</code> at every crossing (the guide's errors stop runs both shapes).",

    "cookbook.jsonstruct.title": "Decode JSON into a struct",
    "cookbook.jsonstruct.body":
      "Where the tree walk above is the generic half, this is the typed half: <code>json.parseAs[T]</code> is <code>parse</code> plus the decode, one call — the <code>FromJson</code> impl the compiler synthesized from the struct's fields (field names are the keys, <code>Option</code> is nullable, tuples are arrays). The mirrored <code>toJson()</code> writes the struct back, so the round trip is a fixed point; a user impl overrides the synthesized one per type.",

    "cookbook.csv.title": "Turn CSV rows into JSON",
    "cookbook.csv.body":
      "<code>csv/csv</code> parses a whole dialect (quotes, embedded newlines and separators) into a <code>CsvPlan</code> — byte ranges into the source, no field copies — and <code>writeJson</code> emits the document the csvjson tool prints: the first record as <code>\"header\"</code>, every following record under <code>\"rows\"</code>. The round trip closes with <code>std/json</code>: parse the emitted document back and the row count is the CSV's records minus the header.",

    "cookbook.png.title": "Build and transform a PNG from code",
    "cookbook.png.body":
      "<code>graphics/image</code> writes and reads real PNGs: <code>encodePng</code> stores a pixel buffer as a valid file's bytes (the stored-block encoder), <code>decodePng</code> walks the chunks, verifies every CRC, undoes the zlib stream and the five row filters, and answers RGB8 — or refuses with a positioned error. The transforms are the analysis front end's classics: a bilinear resize and a BT.601 gray conversion, then a CRC-32 over the result, held against the recorded value the way a test fixture checks it. The pixel layout is one rule everywhere: <code>pixels[(y * width + x) * 3]</code> is the red byte.",

    "cookbook.canvas.title": "Filter a canvas frame's pixels",
    "cookbook.canvas.body":
      "The filter a canvas host runs a thousand times a frame: the host hands the module the RGBA8 bytes (an <code>ImageData</code> buffer, one byte four lanes), the filter is pure rho. BT.601 luma grayscales every pixel; alpha rides through untouched. The card's array stands in for the host's buffer — the same loop is what a <code>web/canvas</code> binding calls. The byte rule is on display: every lane reads through <code>as i32</code> for the luma math and writes back masked into a <code>byte</code>.",

    "cookbook.audio.title": "Write an AudioWorklet filter's math, and verify it",
    "cookbook.audio.body":
      "The effect an AudioWorklet runs on the browser's audio thread is a per-sample loop over one render quantum — the 128 frames a processor's <code>process()</code> answers — and that loop is plain arithmetic, so it can be written and verified before it ships. The card spells the math <code>webaudioWorkletProcessorSource()</code> packages into the shipped processor: the four oscillator shapes, the linear parameter ramp, the gain multiplying its mixed input, the destination summing and clamping once. It builds the same graph through <code>web/webaudio</code> — a 440 Hz sine into a gain that ramps 0.8 down to 0.2 across the block — renders it, and holds every sample the loop computes against the engine's: bit for bit once the f64 mix narrows into the f32 samples the destination writes. The context and its nodes close when the frame ends (the Drops), so a finished run leaves nothing live.",

    "cookbook.hash.title": "Hash a file's bytes and verify a checksum",
    "cookbook.hash.body":
      "The check a build manifest, a test fixture or a download's checksum line makes: digest the bytes, compare against the recorded value, refuse on any drift. <code>std/hash</code> carries CRC-32 for the quick check and xxHash-64 when the volume is large; both are plain functions over <code>Bytes</code>. The card holds both digests against values recorded before the run, then shows the refusal arm — one byte moved in the text, and the recorded checksum no longer matches.",

    "cookbook.frame.title": "Decode a varint frame off the wire",
    "cookbook.frame.body":
      "<code>binary/codec</code> is the wire-format kit: LEB128 varints, protobuf-shaped tagged fields, COBS byte stuffing over a 0x00 delimiter, and CRC-32 checksum framing where the checksum rides the raw payload. The sender frames with <code>frameCrc32</code>; the receiver's <code>unframeCrc32</code> undoes the stuffing and verifies the checksum <em>before</em> it answers, then the tagged walk reads field by field — every failure a positioned error, nothing traps.",

    "cookbook.words.title": "Count word frequencies",
    "cookbook.words.body":
      "The task <code>Map[string, i32]</code> exists for: split the corpus into words, count each one, report. <code>std/text</code>'s <code>splitWhitespace</code> tokenizes in one call, the map counts through the fallback a lookup spells, and the ranking walks the map's live table — the loop allocates nothing and touches no order contract (the FAQ has the order trap in full). The repository's word-frequency example takes the same count further: a <code>Cmp</code> impl ranks by count for a printed podium.",

    "cookbook.comptime.title": "Build a lookup table once, at compile time",
    "cookbook.comptime.body":
      "The table a hot loop reads a thousand times a frame — a sine table for a graphics or audio pass — need not be hand-written, rebuilt per call, or initialized lazily: a pure builder function plus <code>const SINE: Array[f64] = comptime sineTable(STEPS);</code> folds the whole table into the module's static data at compile time. The per-sample read is one index; the same builder run at run time answers bit for bit what the constant stores, and the card holds the two against each other. The builder must stay pure and inside the compile's own source — <code>std/math</code>'s <code>sin</code> evaluates, a clock or a host call does not — and the budgets are <code>[build.comptime]</code>'s to raise when a table is genuinely large; every refusal is <code>E0212</code>, naming the builder and the reason (the guide's compile-time stop carries the full rules).",
  },

  zh: {
    "cookbook.title": "rho — 实战菜谱",
    "cookbook.meta":
      "rho 实战菜谱：以任务为单位的配方，每道都带着可运行的卡片——JSON 解析成树与结构体、CSV 转 JSON、PNG 处理流水线、画布像素滤镜、AudioWorklet 滤镜的逐块运算、校验和验证、varint 帧解码、词频统计与一张编译期正弦表——每张卡片都在你的浏览器里编译并运行。",
    "cookbook.eyebrow": "实战菜谱",
    "cookbook.head": "为<em>常遇到的活儿</em>准备的配方",
    "cookbook.lede":
      "每道配方就是一个任务，一句话说清，用一个一眼能读完的程序做完——每张卡片都在这里当场编译并运行，结果和指南里的卡片一样经过验证。",

    "cookbook.json.title": "把 JSON 解析成树并遍历它",
    "cookbook.json.body":
      "<code>std/json</code> 把字节解析成 <code>Json</code> 枚举——<code>Null</code>、<code>Bool</code>、<code>Int</code>、<code>Float</code>、<code>Str</code>、<code>Arr</code>、<code>Obj</code>——绝不陷阱化：格式错误的文档回答一个带位置的错误。字段经 <code>get</code> 读取（回答 <code>Option</code>，因为键可能缺失），或用把兜底写明的 <code>getOr</code>；下面这道遍历用显式栈累加每个 <code>Int</code>，深文档的深度只受内存限制，不受 wasm 栈限制。规范化序列化可以往返：<code>serialize(parse(text))</code> 是不动点，对象成员按键字节排序后返回。错误这一侧是库那一层：卡片在调用处匹配带位置的 <code>JErr</code>（<code>errMsg</code> 给原因，<code>errPos</code> 给字节）；只做汇报就停的脚本可以改用朴素的 <code>Result[T, string]</code>——在两种类型相遇处写那唯一的一座 <code>impl From[JErr] for string</code> 桥，之后每次跨越都是 <code>?</code>（指南的错误一节两种形状都跑给你看）。",

    "cookbook.jsonstruct.title": "把 JSON 解码成结构体",
    "cookbook.jsonstruct.body":
      "上面的树遍历是通用的一半，这里是有类型的一半：<code>json.parseAs[T]</code> 是 <code>parse</code> 加解码，一次调用——<code>FromJson</code> impl 由编译器按结构体的字段合成（字段名就是键，<code>Option</code> 表示可空，元组表示数组）。与之相对的 <code>toJson()</code> 把结构体写回去，往返因此是一个不动点；用户手写的 impl 按类型覆盖合成的那份。",

    "cookbook.csv.title": "把 CSV 行变成 JSON",
    "cookbook.csv.body":
      "<code>csv/csv</code> 解析完整的方言（引号、内嵌换行与分隔符），得到一个 <code>CsvPlan</code>——指向源的字节区间，不复制任何字段——<code>writeJson</code> 则输出 csvjson 工具打印的那份文档：首条记录作为 <code>\"header\"</code>，其余记录放在 <code>\"rows\"</code> 之下。往返用 <code>std/json</code> 收尾：把输出的文档再解析回来，行数正好是 CSV 记录数减一。",

    "cookbook.png.title": "用代码构建并变换一张 PNG",
    "cookbook.png.body":
      "<code>graphics/image</code> 写真 PNG 也读真 PNG：<code>encodePng</code> 把像素缓冲存成合法文件的字节（stored-block 编码器），<code>decodePng</code> 逐块走查、校验每个 CRC、解开 zlib 流和五种行过滤器，回答 RGB8——否则以带位置的错误拒绝。变换都是分析前端的经典动作：双线性缩放、BT.601 灰度化，再对结果算一个测试夹具会核对的 CRC-32。像素布局处处是同一条规则：<code>pixels[(y * width + x) * 3]</code> 是红色字节。",

    "cookbook.canvas.title": "给画布帧的像素上滤镜",
    "cookbook.canvas.body":
      "画布宿主一帧跑上千次的那道滤镜：宿主把 RGBA8 字节递给模块（一个 <code>ImageData</code> 缓冲，一字节四条通道），滤镜本身是纯 rho。BT.601 亮度把每个像素灰度化；alpha 原样穿过。卡片里的数组替身就是宿主的缓冲——同一个循环正是 <code>web/canvas</code> 绑定要调用的东西。字节规则全程在场：每条通道经 <code>as i32</code> 读出参与亮度计算，再掩回 <code>byte</code> 写入。",

    "cookbook.audio.title": "写出 AudioWorklet 滤镜的运算，并验证它",
    "cookbook.audio.body":
      "AudioWorklet 在浏览器音频线程上跑的效果，就是一个渲染量子内的逐样本循环——<code>process()</code> 每次应答的 128 帧——而这循环是纯粹的算术，可以在出厂之前写好并验证。这张卡片把 <code>webaudioWorkletProcessorSource()</code> 打包进出货处理器的算术原样拼写出来：四种振荡器形状、线性参数斜坡、增益乘上自己混合进来的输入、目的地求和并一次性钳制。它用 <code>web/webaudio</code> 搭出同一张图——440 Hz 正弦进一个增益，增益在整个块内从 0.8 斜坡降到 0.2——渲染它，再把循环算出的每个样本与引擎的逐位对齐：f64 混音缩窄成目的地写下的 f32 样本之后，位位相同。上下文与它的节点在帧结束时自行关闭（那些 Drop），跑完的程序不留任何活对象。",

    "cookbook.hash.title": "哈希文件的字节并校验校验和",
    "cookbook.hash.body":
      "构建清单、测试夹具或下载页的校验行做的正是这件事：对字节取摘要，与记录值比较，有任何漂移就拒绝。<code>std/hash</code> 为快速检查备了 CRC-32，为大容量备了 xxHash-64；两者都是 <code>Bytes</code> 上的普通函数。这张卡片把两个摘要与运行前记录的值对齐，然后演示拒绝臂——文本挪动一个字节，记录的校验和就对不上了。",

    "cookbook.frame.title": "从线上解码一个 varint 帧",
    "cookbook.frame.body":
      "<code>binary/codec</code> 是线格式工具箱：LEB128 varint、protobuf 形状的带标签字段、以 0x00 为定界符的 COBS 字节填充，以及校验和骑在原始载荷上的 CRC-32 帧框架。发送方用 <code>frameCrc32</code> 加帧；接收方的 <code>unframeCrc32</code> 先撤销填充、校验校验和，<em>然后</em>才作答，接着带标签的逐字段走读——每个失败都是带位置的错误，没有任何陷阱。",

    "cookbook.words.title": "统计词频",
    "cookbook.words.body":
      "这正是 <code>Map[string, i32]</code> 存在的任务：把语料切成词，数每一个，给出答案。<code>std/text</code> 的 <code>splitWhitespace</code> 一次调用完成分词，映射经查找写明的兜底计数，排名则直接走映射的活表——循环不分配任何东西，也不依赖任何顺序契约（顺序陷阱在 FAQ 里有完整一问）。仓库的词频示例把同一个计数再推进一步：<code>Cmp</code> impl 按次数定序，打印领奖台。",

    "cookbook.comptime.title": "把查找表在编译期一次建好",
    "cookbook.comptime.body":
      "热循环一帧读上千次的那张表——图形或音频处理里的正弦表——既不必手写、也不必每次调用重建、更不必懒初始化：一个纯构建器函数加一句 <code>const SINE: Array[f64] = comptime sineTable(STEPS);</code>，整张表就在编译期折叠进模块的静态数据。每个样本的读取就是一次索引；同一个构建器在运行时再跑一遍，答案与常量存下的逐位相同，卡片也把两边对齐验证。构建器必须保持纯粹、且在本次编译自己的源码之内——<code>std/math</code> 的 <code>sin</code> 可以求值，时钟或宿主调用不行——表真的很大时由 <code>[build.comptime]</code> 调大预算；每次拒绝都是 <code>E0212</code>，点名构建器与原因（指南的编译期一节写有全部规则）。",
  },
};
