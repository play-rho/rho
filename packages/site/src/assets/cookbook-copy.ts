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
      "The rho cookbook: task-shaped recipes with runnable cards — JSON parsing, CSV to JSON, a PNG pipeline, checksum verification, a varint frame decoder and a word-frequency count — every card compiles and runs in your browser.",
    "cookbook.eyebrow": "The cookbook",
    "cookbook.head": "Recipes for <em>jobs that come up</em>",
    "cookbook.lede":
      "Each recipe is one task, stated in a sentence, done in a program small enough to read whole — and every card compiles and runs right here, its result pinned the way the guide's cards are.",

    "cookbook.json.title": "Parse JSON into a tree and walk it",
    "cookbook.json.body":
      "<code>std/json</code> parses bytes into the <code>Json</code> enum — <code>Null</code>, <code>Bool</code>, <code>Int</code>, <code>Float</code>, <code>Str</code>, <code>Arr</code>, <code>Obj</code> — never a trap: a malformed document answers a positioned error. A field reads through <code>get</code> (an <code>Option</code>, because a key can be missing) or <code>getOr</code> with the fallback spelled; the walk below sums every <code>Int</code> with an explicit stack, so a deep document is bounded by memory, not by the wasm stack. The canonical serialization round-trips: <code>serialize(parse(text))</code> is a fixed point, and object members come back sorted by key bytes.",

    "cookbook.csv.title": "Turn CSV rows into JSON",
    "cookbook.csv.body":
      "<code>std/csv</code> parses a whole dialect (quotes, embedded newlines and separators) into a <code>CsvPlan</code> — byte ranges into the source, no field copies — and <code>writeJson</code> emits the document the csvjson tool prints: the first record as <code>\"header\"</code>, every following record under <code>\"rows\"</code>. The round trip closes with <code>std/json</code>: parse the emitted document back and the row count is the CSV's records minus the header.",

    "cookbook.png.title": "Build and transform a PNG from code",
    "cookbook.png.body":
      "<code>std/image</code> writes and reads real PNGs: <code>encodePng</code> stores a pixel buffer as a valid file's bytes (the stored-block encoder), <code>decodePng</code> walks the chunks, verifies every CRC, undoes the zlib stream and the five row filters, and answers RGB8 — or refuses with a positioned error. The transforms are the analysis front end's classics: a bilinear resize and a BT.601 gray conversion, then a CRC-32 over the result the way a test fixture pins it. The pixel layout is one law everywhere: <code>pixels[(y * width + x) * 3]</code> is the red byte.",

    "cookbook.hash.title": "Hash a file's bytes and verify a checksum",
    "cookbook.hash.body":
      "The check a build manifest, a test fixture or a download's checksum line makes: digest the bytes, compare against the recorded value, refuse on any drift. <code>std/hash</code> carries CRC-32 for the quick check and xxHash-64 when the volume is large; both are plain functions over <code>Bytes</code>. The card holds both digests against values recorded before the run, then shows the refusal arm — one byte moved in the text, and the recorded checksum no longer matches.",

    "cookbook.frame.title": "Decode a varint frame off the wire",
    "cookbook.frame.body":
      "<code>std/codec</code> is the wire-format kit: LEB128 varints, protobuf-shaped tagged fields, COBS byte stuffing over a 0x00 delimiter, and CRC-32 checksum framing where the checksum rides the raw payload. The sender frames with <code>frameCrc32</code>; the receiver's <code>unframeCrc32</code> undoes the stuffing and verifies the checksum <em>before</em> it answers, then the tagged walk reads field by field — every failure a positioned error, nothing traps.",

    "cookbook.words.title": "Count word frequencies",
    "cookbook.words.body":
      "The task <code>Map[string, i32]</code> exists for: split the corpus into words, count each one, report. <code>std/text</code>'s <code>splitWhitespace</code> tokenizes in one call, the map counts through the fallback a lookup spells, and the ranking reads the map over the snapshot <code>for</code> takes at loop entry — never the map's own iteration order, which is not a contract (the FAQ has the order trap in full). The repository's word-frequency example takes the same count further: a <code>Cmp</code> impl ranks by count for a printed podium.",
  },

  zh: {
    "cookbook.title": "rho — 实战菜谱",
    "cookbook.meta":
      "rho 实战菜谱：以任务为单位的配方，每道都带着可运行的卡片——JSON 解析、CSV 转 JSON、PNG 处理流水线、校验和验证、varint 帧解码与词频统计——每张卡片都在你的浏览器里编译并运行。",
    "cookbook.eyebrow": "实战菜谱",
    "cookbook.head": "为<em>常遇到的活儿</em>准备的配方",
    "cookbook.lede":
      "每道配方就是一个任务，一句话说清，用一个一眼能读完的程序做完——每张卡片都在这里当场编译并运行，结果和指南里的卡片一样被钉死。",

    "cookbook.json.title": "把 JSON 解析成树并遍历它",
    "cookbook.json.body":
      "<code>std/json</code> 把字节解析成 <code>Json</code> 枚举——<code>Null</code>、<code>Bool</code>、<code>Int</code>、<code>Float</code>、<code>Str</code>、<code>Arr</code>、<code>Obj</code>——绝不陷阱化：格式错误的文档回答一个带位置的错误。字段经 <code>get</code> 读取（回答 <code>Option</code>，因为键可能缺失），或用把兜底写明的 <code>getOr</code>；下面这道遍历用显式栈累加每个 <code>Int</code>，深文档的深度只受内存限制，不受 wasm 栈限制。规范化序列化可以往返：<code>serialize(parse(text))</code> 是不动点，对象成员按键字节排序后返回。",

    "cookbook.csv.title": "把 CSV 行变成 JSON",
    "cookbook.csv.body":
      "<code>std/csv</code> 解析完整的方言（引号、内嵌换行与分隔符），得到一个 <code>CsvPlan</code>——指向源的字节区间，不复制任何字段——<code>writeJson</code> 则输出 csvjson 工具打印的那份文档：首条记录作为 <code>\"header\"</code>，其余记录放在 <code>\"rows\"</code> 之下。往返用 <code>std/json</code> 收尾：把输出的文档再解析回来，行数正好是 CSV 记录数减一。",

    "cookbook.png.title": "用代码构建并变换一张 PNG",
    "cookbook.png.body":
      "<code>std/image</code> 写真 PNG 也读真 PNG：<code>encodePng</code> 把像素缓冲存成合法文件的字节（stored-block 编码器），<code>decodePng</code> 逐块走查、校验每个 CRC、解开 zlib 流和五种行过滤器，回答 RGB8——否则以带位置的错误拒绝。变换都是分析前端的经典动作：双线性缩放、BT.601 灰度化，再对结果算一个测试夹具会钉住的 CRC-32。像素布局处处是同一条法律：<code>pixels[(y * width + x) * 3]</code> 是红色字节。",

    "cookbook.hash.title": "哈希文件的字节并校验校验和",
    "cookbook.hash.body":
      "构建清单、测试夹具或下载页的校验行做的正是这件事：对字节取摘要，与记录值比较，有任何漂移就拒绝。<code>std/hash</code> 为快速检查备了 CRC-32，为大容量备了 xxHash-64；两者都是 <code>Bytes</code> 上的普通函数。这张卡片把两个摘要与运行前记录的值对齐，然后演示拒绝臂——文本挪动一个字节，记录的校验和就对不上了。",

    "cookbook.frame.title": "从线上解码一个 varint 帧",
    "cookbook.frame.body":
      "<code>std/codec</code> 是线格式工具箱：LEB128 varint、protobuf 形状的带标签字段、以 0x00 为定界符的 COBS 字节填充，以及校验和骑在原始载荷上的 CRC-32 帧框架。发送方用 <code>frameCrc32</code> 加帧；接收方的 <code>unframeCrc32</code> 先撤销填充、校验校验和，<em>然后</em>才作答，接着带标签的逐字段走读——每个失败都是带位置的错误，没有任何陷阱。",

    "cookbook.words.title": "统计词频",
    "cookbook.words.body":
      "这正是 <code>Map[string, i32]</code> 存在的任务：把语料切成词，数每一个，给出答案。<code>std/text</code> 的 <code>splitWhitespace</code> 一次调用完成分词，映射经查找写明的兜底计数，排名则在 <code>for</code> 在循环入口拍下的快照之上读取——绝不按 Map 自己的迭代顺序来，那不是契约（顺序陷阱在 FAQ 里有完整一问）。仓库的词频示例把同一个计数再推进一步：<code>Cmp</code> impl 按次数定序，打印领奖台。",
  },
};
