# rho 更新日志

本项目的所有重要变更都记录在这个文件中。

格式基于 [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)。

## [Unreleased]

### 新增

- **工效学调研的头部 S/M 修复落地** —— `Option[T]::unwrap()` 以陷阱内建的
  身份落地（Some 回答载荷，None 结束运行，产生一个新的 kind-8 陷阱记录并
  点名该操作：固定池消息是 "unwrap on None"，调用点即报告的位置，不做值
  插值；只有方法形式，Result 保留自己的 unwrapOr 词汇）；`?` 现在也骑在
  Option 返回函数的 `Option[T]` 上——Some(v) 解出 v，None 提前返回函数
  自己的 None，不经由 From；Option 进 Result 函数（及反向）依旧被拒绝，
  消息点名两种类型；忘写 std 或依赖 import 的诊断终于明说——不带
  import 的 `text::split(...)` 读出 `unknown name 'text' —
  std/text exists but is not imported; add 'import "std/text";'`（修复
  建议是主消息；真正的拼写错误仍用普通的 unknown 措辞，LSP/playground
  的 import 快速修复对两种声部都接受）；字符串 `<` 的拒绝也指明出路
  （`use 'text::compare(a, b)' (import "std/text") for string ordering`）；
  `sort::byCmp(items, cmp)` 按 Cmp 的符号约定排序（负数 = a 在前，即
  `impl Cmp`/Rust `sort_by` 的法则），"b 减 a" 的直觉写出来就是它想表达
  的降序——std/sort 1.5.0，稳定性经符号形式钉死。
- **Result main 失败时的错误载荷按 print 的方式渲染** —— `Err("disk
  full")` 打 `error: disk full at f:2:3`（裸串，与 println 同律），标量
  打裸值，枚举变体 `Name(载荷)`——字符串载荷按 Show 的嵌套引号法则
  （`Lost("gone")`），多载荷与结构体载荷走递归默认打印机，用户 `impl
  Show` 优先，无打印机可服务的形状诚实回退到裸变体名。渲染器只有一
  个——模块自己把这行打到 stderr，所有宿主免费转发；退出码与 kind-7
  陷阱记录契约不变并重新钉死。顺带修好一个校验器盲区：epilogue 的
  Show 调用曾被内联进 main 的 Err 分支，那是 RC 平衡校验器唯一证不明
  的形状（main 的出口只有 Ok return 与陷阱，内联片的内部槽位永远无法
  在函数出口结算——每个枚举 Err 模块都 E0900）；用 1 位 noInline 标记
  钉在该打印机上修复。
- **LCG 填充重写的组克隆现在私有持有临时变量；一个静默误编译死亡**
  —— 一次复查查明 lcgunroll 的克隆构造让递推的步进链每个元素重跑一遍
  且临时名四重复用（coalesce 遍的 write-once 法则因此全部拒收，把排队
  多时的填充循环合并一直挡在门外）；现在从步进边界切片，每个克隆私有
  化自己的临时变量（新局部继承原变量的 wasm 类型，三条重命名法则，外
  部读取拒绝）——luma 与 fir 的填充循环每组发射的指令少 60%。同一发现
  还抓到 master 上一个静默误编译：写在分组存储与循环计数更新之间的用
  户局部自增（`buf.set(...); y += 1; i += 1`）被从分组循环里丢掉了
  ——rho 打印出错误校验和而 RC 校验器全绿；重写现在改为拒绝该形状，
  并钉住精确的模型输出。
- **std 的有状态包装器长出 mut-self 方法，自由函数拼法退役** ——
  ergosurvey 第 8 项（W-9，连同第 18/23 行的就地操作愿望）：`mut self`
  于 2026-12-17 落地而 std 里无人使用，`h = pqueue::push(h, j)` 的重赋值
  舞步因此仍是唯一拼法。`impl Heap[T]` 与 `impl Deque[T]` 现在承载全部
  有状态表面——`h.push(j)`、`h.pop() -> Option[T]`、
  `d.pushFront/pushBack/popFront/popBack`——走在 mut 位点法则之下（根上
  `let mut`）；读者（`peek`、`len`、`isEmpty`、`front`、`back`、
  `capacity`、`toFrontArray`）取普通 `self`；pop 直接回答元素，排空写成
  `while let Option::Some(v) = h.pop()`（survey 的 tryPop 形状批注——随
  自由函数一起死去的还有打包两个结果的 `Popped`/`Pop` 载体）。一操作一
  个家，stdalias 法则延伸到方法：自由拼法删除而非转交——174 个调用点
  迁移（两个 api 驱动、demo/deque、示例 35、文档示例、种子网格、DCE
  行）。别名法则统一为 mut 方法法则：改动经每一个别名可见——复制出的
  包装器值是同一对象的另一视图，不是快照；旧值版本制下"经一个绑定的
  pop 会静默清掉另一绑定的槽位"的皱褶不复存在，deque 驱动的钉子如实
  改写（popBackSingle 为 true；别名钉子持有新法则）。`Vec`/`Array` 内建
  方法保持自有 push/pop。omap 经勘察后有意不动：其 insert/remove 返回
  新映射值（快照语义）——全不可变的情形不在本次改动范围内。版本按
  break-rides-minor 法则：pqueue 1.1.0、deque 1.1.0；claimcheck 探针
  `mutself/std-wrapper-push-pop` 以纯方法管线对真实单元证零泄漏。
- **网站的文档搬进同一个屋檐** —— docs/site-plan.md 的信息架构落地：/docs/ 成为
  guide、spec、style、interop、examples 的枢纽（每个都带侧边栏目录、
  上一页/下一页、面包屑），旧路由以静态 meta-refresh 重定向页应答并带
  canonical 链接，/spec/ 保留为 /docs/spec/ 的别名，导航承载五个目的
  地，构建期键检查会在任何英文字符串缺中文孪生时让构建失败（覆盖全部
  十五个文案层）。跳到正文链接是每一页的第一个 Tab 停靠点，所有运行
  输出 aria-live=polite，playground 长出状态栏（位置、tab 宽度、编译器
  版本、上次运行耗时）。changelog 的头条钉子现在从源 markdown 推导，
  不再会漂移。
- **cov7 覆盖审计的修复落地** —— 插值格式规约的 width/precision 旋钮
  改为解析期拒绝（width 数字串超过 1024 或 precision 超过 27，就地在
  数字处给出点名上界的 E0100；审计抓到的两个错误输出现在都会拒绝，
  原来 `.prec` 的静默钳制翻转为 27 收 / 28 拒的钉子对；不新增 E 码——
  规格页逐码列出全部已分配码位，而 E0100 正是其他格式规约语法拒绝的
  家）；边界 fuzz 补齐类型化标量数组 8..13 类，并真抓到一个 glue 破洞
  （`sumChars(undefined)` 崩出裸错误而非指名的 TypeError——count 检查
  抢在 shape 检查前读了 `.length`；已在 glue.ts 修复）；NaN/-0.0 的成
  员法则在三个家钉死（机器 f64 相等：contains(NaN)=false、
  indexOf(NaN)=-1、-0.0 就是 0.0；Set/Map[f64] 不存在——f64 不可哈希）；
  Show 自引用环的深度陷阱钉死 20/20 且 ≤1ms（陷阱在下钻途中触发，字
  符串从未被构建——审计那次孤发的 3 分钟挂起是机器负载，不存在慢路径；
  合法的 2000 深打印 8ms 无泄漏）；fuzz 语法学会 12-17 之后的所有新面
  （切片与别名法则、用户 Show 打印、mut-self 方法、From/? 链、轻闭包、
  索引字段写、punning——4423 个程序，443 个镜像核对）。
- **文档注释变得强大** —— 任何文档注释里指名真实条目的反引号片段都
  交叉链接到它的页面锚点（三种引用形状：`std/<unit>`、`unit::item`、
  裸的同单元名字；全部单元共 426 个引用可解析，新的链接完整性测试对
  解析不了的片段构建即失败——伪造引用就是它的牙齿）；`# Params` /
  `# Returns` / `# Errors` / `# Panics` 小节在条目上渲染为定义列表，
  在 `rho doc` 与 LSP hover 里仍是可读的条目列表；搜索索引长出逐条目
  条目，以名字与签名打头——搜 "fixed" 直达 `std/fmt/#fn-fixed`。四个
  单元迁入完整约定（omap、bitset、csv、ini——十一个新条目示例；每个
  文档块照旧编译、运行并钉住输出）。
- **npm 打包落地：`@play-rho/std` 与 rho.toml 里的 npm 依赖** ——
  打包决策已成文（compiler 是工具链，std 是库；不做混二的 "core"），
  `packages/std` 以 `std/<unit>.rho` 路径把单元发布为 `@play-rho/std`
  （版本与其余包同法同步；pack 配方钉在其 README 里）；`import
  "std/x"` 长出 node_modules 一腿——声明覆盖，其次安装的
  `@play-rho/std`，再次捆绑的 std；`[dependencies]` 长出 npm 拼法
  `words = { npm = "^4.0.0" }`：`import "words/mod";` 在最近的
  `node_modules/words` 下解析（约定：rho npm 包把 `.rho` 文件放在包
  根；安装是 npm 的事，编译器从不抓取，缺安装即清单错误并指名命令）。
  内置 TOML 子集为承载该拼法加入内联表；LSP 扫描器以漂移钉死的方式
  镜像；demo/interop/npm-interop 长出第三条腿（`third-party/test.mjs`：打包
  tarball、npm 安装、真 CLI 运行，输出与拒绝均钉死）；编译器套件在
  临时项目上以真实 npm pack + 安装证明两条腿。


- **闭包参数在新手最先写的地方会推断了** —— 轻闭包 `fn(x) => x * 2`
  现在能在 review 点名的两类位置上从期望的 fn 类型拿到参数类型：内建
  枚举方法路径（`Result::mapErr`、`Option::map`/`andThen`）与泛型调用
  点——非闭包实参先把类型参数绑住（`iter::map` 的数组钉住 T），被推迟
  的闭包再读替换后的参数类型作为期望，其推断出的返回值绑住仍然开放的
  那个。三个 E0207 复现程序经真实 CLI 编译运行（已验证）；什么都绑不住
  的参数保持诚实的墙，话术现在指向显式类型实参这颗阀门。
- **std/pdf —— rho 会写 PDF 了** —— 文档构造器（页、矢量操作、三位小数
  拼写、在参数序号处拒绝），`drawText`（base-14 Helvetica 快路径文本，
  Latin-1/WinAnsi 映射法则）与 `drawTextGlyphs`（走 `font::glyphPath` 的
  诚实文本，advance+kern 笔距推进），`writePdf` 的确定性字节精确 xref
  布局。验证是真的：qpdf `--check` 干净，pdftotext 提取快路径文本而提不
  出字形轮廓文本，每个钉住的输出都与独立的孪生写入器逐字节对过。
- **网站重写的规划，连同第一份实证** —— docs/site-plan.md 给出
  go.dev 式的信息架构（Docs / Lib / Playground / Changelog / Repo）、
  旧到新的 URL 映射与静态重定向页、CodeMirror 6 的判定（已是站内编辑
  器；剩余差距已列出规格：lint 槽、状态栏、命令面板、分享交互），以及
  共享设计系统下的原位迁移顺序。实证同次落地：设计令牌（明暗双主题）、
  新外壳（顶栏、分组导航、抽屉、页脚），落地页按新系统重写，所有钉住
  的结构与中文面原样保留。随行修好三个 master 潜伏红：把展示代码里的
  `$$` 塌成 `$` 的构建拼接（替换字符串语义；现已全部改用 replacer
  函数），以及两个从测量重新钉回的 api 页预算。
- **每个 std 函数只留一个家** —— 兼容别名层在 npm 发布冻结它之前删除：
  `sort::concat/slice/copyOf` → `arrays::*`，`iter::reverse` →
  `sort::reverse`，还有调研自己抓出来的 `color::alphaOf/combineAlpha/
  blendChannel` → `image::*`（imgkit 里一个断言两种拼法相等的测试就是
  坏味道）。`regex::split/replaceAll` 判定不是别名——它们吃的是模式，
  正是 regex 该留的操作——接缝写在两个单元头部（regex 的 THE TEXT SEAM
  段落，text 侧镜像补上 THE PATTERN SEAM），README 的 `regex`/`text`
  两行也各自点名对方，表格不会再暗示重复。版本按破坏随小版本法则：
  sort 1.4.0、iter 1.1.0、color 1.1.0。
- **调用点显式类型实参：`id[i32](5)`、`Map.new[K, V]()`、
  `Result::Err[T, E](e)`** —— gapsurvey 里点名缺的那颗人机工学阀门落地
  了：具名被调者（裸 `f`、模块路径 `mod::f`、枚举变体构造器、内建构造
  糖）可以在调用的 `(` 之前携带一个 `[T, U]` 列表。列表按位置映射到被
  调者的类型参数上，支持前缀钉死（钉住头部、尾部照旧推断；与推断冲突
  时点名钉子拒绝）；零样本构造器解锁（`newStack[T]()` 合法，声明期
  "必须出现在参数类型里"的拒绝取消）；列表解释不了的每个被调者各有
  E0220 拒绝话术（重载集、typed 方法、裸内建、类型名、被当成索引的
  方括号会指出正确拼法）。变体构造器与 `Map.new[K,V]()` / `Array.new[T]()`
  / `Set.new[T]()` 糖都覆盖；示例重编号到 82（79 已被 struct-punning
  占用）。编译器 3367/0、fuzz 4000 OK、claimcheck 514/0 + 2 个新探针。
- **std 自己的代码也在吃自己的糖** —— dogfood 审计剩下的结论落地：
  pqueue/deque/random/math 里 13 处裸 `None`/临时尾变量仪式展平（每处
  都与未编辑的孪生跑出逐字节相同的输出），外加七个新的可运行 std demo
  驱动（base64、checked、deque、inflate、parse、time、wav），访客听说
  的单元就是这棵树真的会跑的单元——demo 套件把每一个都钉住。
- **ParseErr.pos 会说出越界的那个数字** —— 整数越界现在报告第一个让
  值变得不可表示的数字（"2147483648" 停在 9，"-2147483649" 停在 10），
  用 3788 个输入对独立 BigInt 参照实现做差分扫描，零失配；文档示例的
  钉子一并修好。
- **std/text 学会断行了** —— `text::breakPoints` 在一个精选的 UAX #14
  子集下给出原始的"可在此位置前断行"坐标（每个空格 run 只在末尾给一个
  机会，Han/平假名/片假名段落内每一对相邻字符都可断，CJK 与拉丁文在语
  种线上互通），禁则守卫否掉 13 个开括号之后与 27 个闭标点之前的断点
  ——（漢字）不会在括号中间被打开，任何一行也不会以 ） 或 ， 开头。
  `text::lineBreaks(text, maxWidth, measure)` 在这些块上做贪婪首适配，
  行宽由调用者提供的量尺决定（字符网格，或 std/font 的 advance+kern 做
  真实排版），每行去尾部 ASCII 空白，宽到断不开的整块独占一行——不会
  被丢弃、不会被劈开、终止性有钉子。39 用例驱动 + tools/std.test.mjs
  里的 JS 规则镜像 + 无泄漏 claimcheck 探针；text 1.6.0。
- **每个 std 单元都会说文档系统了** —— 其余 37 个单元全部迁到文档注释
  面（/// 模块文档 run、# 小节、围栏示例）：40 个单元共 89 个文档块，每一
  块都经 tools/doc-examples 真实编译、运行、泄漏检查，输出从真实运行钉死
  ——harness 修正了几处凭空预测（random 的流值、wav 的左对齐 i32 归一化、
  geom 的 6 点展平、svg 的 3 像素单位方块填充）；font 的示例内嵌套件的
  mkfont 夹具，faceNew/metrics/advance/kern 真跑。对每个单元都是纯注释
  改动（以去注释源码逐文件 diff 验证）；每个 /std/<unit> 页现在渲染模块
  引言、小节与带复制按钮的高亮围栏；搜索索引收下每个单元的散文。发现并
  立案一处文档-行为漂移：std/parse 的 ParseErr.pos 法则与整数溢出报位置
  0（修复已立案，留给后续版本）。
- **桌面 demo：rho 在 Electron 里跑** —— demo/electron 是真正的桌面
  应用：一窗、纯等宽编辑器带对着真实 std 单元的去抖逐键类型检查、Run/Stop
  带网站的 5 秒 worker 限制、流式 stdout/stderr 面板、PPM 输出渲染成图。
  编译器骑 esbuild 预打包，经特权 rho-demo:// scheme 服务（让模块 Worker
  能导入 bundle 的同源技巧）；烟雾证明经 Run 按钮自己的路径编译并运行四
  个钉死示例、断言每条钉与泄漏计数、截图并以 0 退出。demo/README.md
  编成 demo 各类索引。
- **npm，双向，跑通才算数** —— demo/interop/npm-interop：一个 rho 库（RFC 4648
  base32 + Crockford，std 真缺的那块）经 `rho build --lib` 构建、打包成
  带生成胶水与类型声明的 npm 模块，由纯 Node 项目经 `file:` 安装消费，
  每行输出断言（RFC 自带测试向量通过；拒绝以带位置的 RhoError 作答）；一
  个 rho 程序经 extern 调真 npm 包（pluralize、leven）——npm 包名即导入
  模块、单元限定名即导入字段，rho 逻辑从宿主算出的距离里挑纠错结果，缺
  函数的拒绝在加载时失败并点名那一对。无需任何编译器或 CLI 改动：已落地
  的打包机制扛住了两个方向。

- **经索引位置的成员写：`items[0].n = 5` 可编译** —— 对可变、可寻址基础
  （`let mut` 绑定、mut 结构体的字段、嵌套索引）的索引表达式下降为成员步，
  对可放主体的元素（普通结构体或另一 Array；元组走它自己的不可变法则作答，
  值结构体按 E0214 不能坐进 Array 槽）命中成员写。下降把含堆数组索引步的
  链求值为借用位置：根走 mutself2 的 `evalBorrowedReceiver` 遍，成员步为
  借用 `loadField`，每个索引步是带 `borrowRecv` + `borrowResult` 旗标的
  普通边界检查 `rho_array_get` 站点——链上零 RC 操作、无拷出拷回，被替换
  的堆字段恰得一次 `dropField`（替换对象上的 weak 答 `None`）；走不通的
  链回退拥有式求值（语义相同，付 dup/drop 的价）。IR 面只加一面旗
  （`borrowResult`）：rc-insert 不追踪该目的地，校验器把堆目的地记为
  「借用、按设计存活到退出」。拒绝声部全部走既有的 E0200 族（不新占号）：
  不可变根的声部穿透索引点名声明改法，临时值声部点名调用结果或字面量，
  值形元素读点名 `let mut` Array 法则。11 条运行钉（单索引、索引后成员、
  成员后索引、嵌套索引、元素的定长数组成员、复合、别名可见、循环站、闭包
  捕获根、mut-self 链）各带精确返回值与泄漏 0；一条 kind-1 陷阱记录钉；一
  条白盒 IR 钉（借用生产者、`borrowResult` get、无 dup 无 drop、经元素指
  针的 storeField）；5 条精确拒绝钉；claimcheck 探针
  `place/indexed-field-write-leakfree`（运行期 65 + 白盒法则）；fuzz 4000
  两轮。经索引步的 mut 方法调用仍拒绝（E0218，P0-4 的后半——机制已就绪可
  延伸）；切片视图的元素位置以点名声部拒绝。spec 的 Indexing sugar 节写明
  法则。

- **编译器：常量折叠/传播 pass 落地** —— 能力调查点名的性能缺口闭合：新的 IR
  pass 坐在用户函数内联之后、边界检查消解之前（内联之后，因为内联把具名
  常量函数与字面实参变成局部数据流；消解之前，因为折叠后的索引给范围分析
  递上一个它本来就懂的平凡 `const` 生产者，折叠只会强化下游的证明）。它把
  非堆标量局部绑定到编译期值，把已知操作数上的纯运算折叠成该运算的精确结
  果，在区域内做纯标量计算的 CSE（GVN-lite、块局部），并只删除自己的改写
  孤儿化的生产者指令（强度消减 pass 的有界种子清扫模式——绝不是通用死代
  码 pass）。安全法则逐条钉在 `constprop.test.ts`：每个折叠值与 wasm 指令
  将回答的逐位一致（i32/i64 回绕、移位计数掩码、byte 掩码法则、`f32` 走
  `Math.fround`、`-1.0 * 0.0` 到逐位 `-0.0`）；陷阱形状的除法绝不折叠
  （除以常量零与 `MIN / -1` 保留 binop，kind-3 陷阱记录点名同样的操作数；
  `MIN % -1` 折叠——wasm 定义其为 0）；浮点只在每个操作数与结果皆有限时
  折叠，NaN 或 ±Infinity 的答案保留原指令；转换逐一镜像发射器的 convert
  表（trunc_sat、饱和 float→byte、无符号 byte→float、保位 reinterpret）；
  只改写非堆标量，RC 纪律由构造不受扰，pass 之后余额校验器重查每个模块；
  结果喂给 `storeLocal` 的计算绝不改写成拷贝（下游循环 pass 一步深匹配计
  数器的步进拼法——调查的仿射消解与展开钉全部原样）。刻意不做、已写进
  pass 头注：分支消除、过程间纯度、SIMD 折叠、通用 DCE。调查的动机形状
  ——`x += k()` 而 `k() = 360.0 * pi() / 180.0`——折叠成一个 `f64` 常量
  并删掉孤儿的操作数常量；`test/constprop.test.ts` 钉死折叠 IR、精确性法
  则、陷阱记录、CSE 与步进拼法法则，以及一条冒烟报警性能钉（折叠版在字
  面拼写的 1.15x 之内，5 次取最小），`lab/constprop-bench.mjs` 是精确的
  2 亿次迭代仪器。落地门禁自曝的两个伴随修复均已钉死：pass 的 if-join 忘
  记被某臂杀死的绑定（join 即杀法则），以及 coalesce 的倒向拷贝遍使用
  pass 前快照、重命名少算一次读而把拷贝的拷贝缝到一个仍在指名它的读取上
  （std/bitset 的 clearRange 损坏，由工作区套件而非 claimcheck 抓住）。
  诚实的墙钟结论随仪器报告：调查的 ~35% 墙钟税在 2 亿次迭代下不重现
  （f64 加法延迟受限，内联的乘除藏在延迟阴影里）——测得的赢是代码尺寸
  （t3 内核 576 -> 544B，-5.6%）与循环体形状（乘除消失）。两条新
  claimcheck 探针（`opt/constprop-folds`：两侧校验和一致、零泄漏、代码
  字节 213 对孪生 263；`opt/constprop-irshape`：main 无 f64 乘除、2π 常量
  逐位精确、无只写 const）。spec §5 长出常量折叠与传播小节与管线图的三条
  新 pass 线，zh 孪生 1:1 镜像（45=45）。

- **std/color：各展示项目一直在手搓的那个颜色单元** —— `Color { r, g, b }`
  带严格构造器（`rgb(r, g, b) -> Result[Color, ColorErr]`，越界拒绝并点名
  通道与序号），24 个命名常量（CSS 基础 16 色 + 紧凑集，无参函数形状），
  十六进制解析与写出兼有保 alpha 与弃 alpha 两形（decodePng 的丢弃法则），
  拒绝声部带字符下标、敌意字节（全角数字、emoji、控制字符——22 种拼法全
  钉）绝不陷阱；整数 HSL 对（半数远离零舍入、并列序 r→g→b、360 回绕、
  全 Total 的 `fromHsl`）；定点 `mix(a, b, t)` 于 t 0..255；WCAG 对比度
  ×100 走 256 项 sRGB 线性化表（与 f64 规范相差不过半点，对称，黑白恰为
  2100）；终端 `ansi256`/`ansi16` 最近匹配法则的基础 16 色直接读自命名
  常量——单一事实来源。alpha 算术委托 std/image 的法则（调用，绝不复制）。
  约 90 行钉死、每个值由 JS 孪生重算，`color/hex-mix-law` claimcheck 探针
  泄漏为零，/std/color 单元页由单元自己的文档生成。

- **字符串插值中的格式说明（`${expr:spec}`）** —— 那个此前只能结束插值的
  冒号，在开始一个合法说明时读作格式说明，每个旋钮带 std/fmt::Spec 的
  语义：`.N` 是浮点的精确定点形式（对二进制值半数远离零舍入——`0.125:.2`
  是 `0.13`、`2.675:.2` 是 `2.67`——带吸附，`-0.001:.2` 打印 `0.00`），对
  字符串是逐字符安全截断（`"héllo":.2` 是 `hé`）；`N` 是最小宽度，数字右
  对齐、字符串/`bool`/`char` 左对齐；`<` 强制左对齐；`0` 在符号后补零
  （`-42:08` 是 `-0000042`）；`+` 恰好给不打印 `-` 的本体加前缀（吸附出的
  零读作 `+0.00`）；`x`/`X`/`o`/`b`/`d` 选进制，带号如数字法则
  （`-255:x` 是 `-ff`）。旋钮按 Rust 的顺序从左向右读（`${v:+8.2}` 是
  `   +3.14`），体内的 `::` 路径调用与结构体字面量的字段冒号绝不被读成
  说明，`${}` 之外的文本冒号不受影响。语法在编译期以定点消息拒绝
  （E0100：空说明、未知字母、`.` 后无数字、错位旗标并点名旋钮顺序）；
  不适用于表达式类型的说明在类型检查拒绝（E0200：对 `f64` 的进制、对
  `bool`/`char` 的 `+` 或 `.`）；既无内建形式也无 `Show` 实现的堆类型表达
  式保持点名 trait 的定点拒绝——Show trait 是用户类型变得可打印的途径
  （说明本身永远不会让它可打印）。下降骑在既有机制上：带说明的片段调用
  十个按需纳入的运行期助手（`rho_fmt_f64_fixed`、`rho_fmt_pad`、
  `rho_fmt_i32_spec`、`rho_fmt_i64_spec`、`rho_fmt_str_spec` 等），消费其
  字符串输入并返回新字符串，于是 concat、`!=` 与 `println` 保持所有权
  法则——每个说明形状的程序都以泄漏计数 0 结束。由 `interp-spec.test.ts`
  （每个旋钮、吸附、进位 `9.999:.2` → `10.00`、组合形式、拒绝、格式化器
  往返）与 `interp/format-specs` claimcheck 探针（泄漏计数 0）钉死。

- **互尾递归消除：尾递归消除如今覆盖强连通分量，不再只是自递归** ——
  模块直接调用图的一个分量，若其每一 条分量内调用都是尾调用，即消除为
  一个隐藏的 `$tco$…` 蹦床函数：各成员参数拼接再加一个 i32 选择器点名
  要运行哪个成员的函数体，一个包装 `while` 按选择器分发（每成员一个
  `const` + `binop eq` + `if`——零新增 IR 指令种类），每次跨成员尾调用
  变成往被调方槽位的重绑定 `storeLocal` 搬移、一次选择器写入、以及同
  一条 `continue` 回边。每个原函数以薄入口包装保持自己的名字、签名、
  导出与 fn 表身份——它在一次普通调用里为蹦床的槽位播种（其他成员的
  槽位取空种子，其释放是文档记载的 no-op）——于是 `ping`/`pong` 交替
  尾调用如今跑得到 1,000,000 层深，而未消除的形式在深度限制（5000）
  处陷阱；树形工作负载——深层宏/环境嵌套、布局行走——拿到了自递归
  改写早已拥有的同一条常量栈法则。资格法则按分量全有或全无：任何
  非尾的分量内边（进一步计算之下的调用、`while` 体内的调用、重绑定
  无法接纳的实参形状）或任何成员被闭包捕获的参数，都会取消整个分量的
  资格——它保持朴素、正确、受深度约束的递归（诚实的墙，钉住为按配置
  的 `depthLimit` 陷阱而非误执行）——而成员内部的自递归仍照旧经单例
  路径消除。RC 纪律按构造不变：跨成员边界的参数按普通调用实参的方式
  精确搬移（包装 `call` 转移、重绑定存储、rc-insert 的覆盖释放），
  该 pass 自己不插入任何 dup 与 drop，`verifyRcBalance` 是改写后函数体
  的裁判。spec §5 的管线行与尾递归小节扩展到互递归并把墙写明；编译器
  套件钉住 1M ping/pong、三分量环、unit 与携带堆的分量、自递归+互递归
  混合模块、取消资格的回退，以及发射出的 IR 形状。

- **可变方法落地：`fn bump(mut self)`**——接收者绑定可变的方法，用语法已有的
  `mut` 放在它所放宽的那一个绑定之前拼写。被调方拿到的是调用方对象的借用视图：
  调用点不 retain，被调方不 drop，调用方保住所有权、其绑定在每次调用之后都完全
  可用，而改动透过每一个别名都可见（已文档化的用户结构体别名法则）。接收者必须
  是可变位置——一个 `let mut` 绑定或其上的字段链（`list.head.bump()` 按布局偏移
  写调用方的字段槽）；调用结果、字面量、不可变根、以及经过调用或索引步的路径都
  被拒绝。主体里的 `self` 可变但不可移动：字段的读写走普通字段路径，对 `self`
  或 `self` 字段的 mut 调用重新借用，而每一个整绑定提及都是读（`return self`
  复制一份——对象多出一个所有者）。RC pass 新增借用参数法则
  （`IrLocal.borrowedRecv`，槽状态 `"borrowed"`）：帧尾 drop 跳过该槽，平衡校验
  器把退出时仍存活的借用槽视为平衡，尾递归 pass 对借用接收者放弃改写（它的重绑
  定会覆盖调用方的槽）——一次 mut 调用比不可变形式少做两次 RC 操作（调用点不
  retain，被调方不 drop），在 IR 层钉死。拒绝集住在保留族 E0218，每处一条诊断、
  点名载体与出路：trait 需求或 trait impl 中的 `mut self`（且 dyn 路径按值转发
  载荷，没有借用槽）、运算符 trait 方法上的 `mut self`（运算符法则钉死按值
  `self`）、枚举上的可变方法（IR 中不存在载荷存储）、值结构体上的可变方法（借
  用接收者约定骑在指针 ABI 上；值结构体的定长数组作接收者同样在外——同一措辞）；
  非位置接收者、非字段接收者路径、mut 方法的方法值（对副本的闭包会丢掉改动）、
  mut 主体中对 `self` 的闭包捕获（结构体捕获是移动，借用槽永远不会被消费）、对
  `self` 本身的整绑定赋值、以及对裸类型参数的 mut 调用（界限无法要求接收者可变
  性）。格式化器把 `mut self` 原样印回；`rho doc` 与 LSP 的签名拼写携带它（已解
  析的悬停打印 `mut self: <Type>`）。由 `packages/compiler/test/mut-methods.test.ts`
  钉死（正向用例无泄漏运行——mut 调用期间的 `weak_upgrade` 仍能拿到活对象），
  每条 E0218 载体对到精确消息、IR 层少两次 RC 操作的钉子、claimcheck 探针
  `mutself/borrowed-receiver-leakfree`，以及 examples/77-counter。spec §2 的
  mut-self 小节翻到 LANDED（中英双语），诊断表在双语中新增 E0218 行。

- **文档注释长成了大人：模块文档、命名小节、被测试的示例** —— 打开
  文件的那段 `///` 连续行（其上只允许空行与其他注释，且与第一个项
  之间有空行分隔——紧贴第一个项的段落仍是那个项的文档，逐字节与
  经典一致）就是 MODULE 的文档；`ApiModuleDoc` 在 pub 面旁携带它。
  文档文本获得两个约定，由一个共享的零依赖模块
  （`@play-rho/compiler/doc-text`）解析，让每个消费方一致：文档段内
  的 `# 命名` 小节标题，以及作为带牙齿 EXAMPLE 的围栏代码块
  （```rho 或裸 ```）——`tools/doc-examples` 编译 `std/` 与
  `examples/` 每个文档段里的每个围栏 rho 块（块记录的是某个单元的
  用法，所以其驱动程序导入那个单元；块里没有 `fn main` 就合成一个；
  `// expect-print:` 行让它运行并钉住标准输出、无泄漏），而故意写错
  的夹具测试会让套件失败并点名谎言。消费方：`rho doc` 在标题下渲染
  模块文档、逐项渲染小节；LSP 如今把文档段挂到 fn 悬停上（此前完全
  不显示文档）、impl 方法悬停、结构体字段补全与签名帮助；站点的
  std 单元页获得模块介绍段（双语页面文案键）、作为真实子标题的
  小节、以及带共享复制按钮的高亮围栏图；api 参考在表格单元内渲染
  小节而不破坏页面的标题大纲。fmt、json 与 math 全量迁移——头部
  散文逐行转为模块段（零事实丢失）外加九个输出钉死的 `# Example`
  块（snap 分歧对、json 规范对象、sqrt/exp/pow 的精确数位）。
  compiler 3141/0（+26 doc-text 钉）、cli 387/0、lsp 478/0、
  site 118/0、fuzz 在 4,000 种子上绿且围栏逐字往返、三个迁移单元
  均验证格式器干净。

- **语言工效学三面落地：`loop`、分支体内的 `return`、顶层常量** ——
  展示项目调查（2026-12-18）的三行结构性条目成为真实的语言面，每一个
  都按最小诚实拼写设计。`loop { BODY }` 成了关键字（此前被解析成
  标识符，误解析曾把真正的错误甩到百行之外）：体内不含
  `break` 即被**证明**发散——检查器对下游一切把它当 `return` 对待
  （其后的语句不可达，函数/闭包的落出法则不欠尾部返回），不物化
  `never` 类型；标签（`outer: loop`）与 `break`/`continue` 走 `while`
  与 `for` 用的同一套机制；下沉就是常真条件的普通 `while` 形状
  （零新增 IR、运行时或 RC 形状）；表达式位置按"仅语句"法则拒绝。
  `return` 可以不带花括号作 match 分支体（`0 => return -1,`）：解析器
  脱糖成显式写法产生的那个块分支，而"永不观察值"法则意味着一条
  可证发散的分支（return/break/continue，任一拼写，或在永远发散的
  if/match 内）不向汇合点贡献 TYPE——这正是连显式块分支在值位置都
  撞上的那堵墙；穷尽性、覆盖与不可达分支法则不变，格式化器把写下的
  简写原样印回。顶层常量：`const NAME: T = EXPR;`（注解必有；`pub`
  到处接受且到处惰性——常量没有可导出的运行时存在，`rho build --dts`
  不为它声明任何东西）；初始化式必须是标量字面量——数字、bool、
  char、字符串，或数字带前导 `-`——与定长数组下标法则求值的是同一个
  编译期值概念（否则 E0217），且必须符合注解；每个使用点内联字面量
  （字符串常量在每次读取时都是新字符串，与写下的字面量一样）；模块
  常量名饰为 `module::NAME` 并走普通导入法则（`lib::SCALE`，不重
  导出）；常量与同名函数冲突，不可调用（诊断说明它是常量不是函数），
  也永不被闭包捕获。E0217 是新族（E0216 仍是切片法则族，mut-self
  设计文本的保留重新落钉到 E0218）；LSP 拿到关键字 + 整形片段、
  常量悬停（声明、使用点与限定形式，初始化式按所写）、常量补全
  （文件内与 `module::`，初始化式从模块自身源码切片）和 Constant
  大纲符号——而且常量像任何模块级声明一样可导航：从声明与每个使用
  点转到定义（裸名与 `module::` 限定都落进声明文件）、跨模块经工程
  表重命名、找引用、文档高亮与工作区符号；vscode 语法高亮两个新
  关键字，LSP 语义 token 把它们归类为关键字、常量使用归为
  `variable`、常量注解归为类型位置（补全与着色，与 `let` 注解同一
  声音）。

- **基准页：rho 对 JavaScript，实时，就在你的浏览器里** —— 基准页
  长出了实验室表格无法做出的那次测量：访客自己的机器。实验室的四个
  内核（mandel、fir、luma、fnv）在浏览器里从 `pnpm bench` 所测的同一
  批源码编译（prepare.mjs 在 DEFAULT 与 SMALL 两个尺寸下逐字节嵌入
  `lab/kernels/*.rho`，由实验室自己的 `applySmallSizes` 改写），在
  worker 里运行——绝不在页面线程——对手是按同一算法形状手写的
  JavaScript 孪生（相同循环体、相同 32 位 LCG、相同类型化数组布局、
  相同操作次序），所以 rho ÷ JS 比值量的是两份语言实现，不是算法
  聪明度。方法论就设计并写在页面自身上，双语：任何计时之前先过正确性
  门（每份实现必须精确复现实验室记录的校验和——门口用小尺寸，之后
  每次计时运行再验一次，红色行永不携带数字）、一次不计时的热身（JIT
  稳定；rho 侧的首次调用吸收其内存增长），然后每份实现至多九次计时
  运行，报告 MEDIAN 与 p25–p75 四分位——绝不取均值，因为 GC 停顿是
  真实事件，不是要被平均掉的外点——每次运行重新生成输入并消费自己的
  校验和，使死代码消除无从抹掉工作；每份实现的时间预算与一个带取消
  按钮的硬性总期限（取消即终止 worker），慢手机也保持响应。SIMD 条件
  可选且诚实：真实能力探测（编译器的 v128 校验，如今经站点的
  compiler.js 捆导出）驱动三态变体单选——仅标量、仅 SIMD、或两者
  并排——没有 wasm SIMD 的浏览器拿到一组禁用的单选、一句朴素的
  "不支持"说明、只有标量运行；`fir` 带 SIMD 变体
  （`lab/kernels/fir-simd.rho`，实验注册表之外的 live-bench 伴生
  内核：每步四路输出、每条通道按标量次序，校验和与标量逐位一致
  ——页面如实测量它，今天它还没有跑赢 rho 的标量循环），而 mandel、
  luma 与 fnv 逐内核说明 std/simd 面之下为何没有变体（f64 迭代；
  面上没有的逐通道移位与字节重排；串行依赖链）。bulk memory 属于
  rho 的必需输出面，探测并报告检测与否，但有意不给开关。实时表格只
  引一个实验室数字——实验室自己的 rho ÷ JS 比值，放在它自己的参考
  列——绝不混合：绝对时间标注为访客机器的数字，摆在实验室表格
  旁边（绝不混进去）。`?selftest=1` 在无头浏览器里以 SMALL 尺寸驱动
  整个协议，站点测试断言每一行都过门并计时；Node 套件额外钉住生成的
  live 块（源码、尺寸、校验和钉、比值）、孪生的小金样、经真实编译器
  的内嵌 rho 源码，以及 worker 协议本身（先过门的次序、中位数、比值、
  与"钉损坏即拒绝计时"法则）——走浏览器运行的同一 `runLiveBench`
  路径。

- **std/image 1.1.0：合成面——RGBA、alpha 与覆盖蒙版** —— 单元保持
  RGB8 为其规范的不透明交换格式，既有的每条钉逐字节不变：
  - 从 imgkit 原样搬来的 alpha 法则：`alphaOf(op: f64) -> i32`、
    `combineAlpha(a, b: i32) -> i32`、`blendChannel(src, dst, ea: i32)
    -> i32`（函数体逐字取自 showcase/imgkit/color.rho）。
  - `Mask { w, h, cov: Bytes }` 覆盖面：`maskClear(w, h)`、`maskGet`
    （界外答 0，从不陷阱）、`maskSet`（钳位）、`maskOver`（逐像素取
    最大并集，尺寸不匹配以 `Result` 拒绝）、`maskFromAlpha(Rgba)`。
  - `Rgba { w, h, pixels: Bytes }`（4 字节步长）：`rgbaNew`（透明黑）、
    `rgbaPixelsEqual`、`rgbaFromImage`（alpha 255）、`imageFromRgba`
    （THE FLATTEN——落到不透明黑上，alpha 丢弃，那一次有记载的损失）、
    `over`（source-over；覆盖经 `blendChannel(255, dst.a, sa)`，恰好
    `sa + dst.a*(255-sa)`）、`plus`（加性、饱和、不回绕）、`erase`
    （四舍五入 alpha 缩放，颜色字节保留）、`maskOnto(dst, m, x0, y0,
    r, g, b, a) -> i32`（抗锯齿原语：覆盖 × 笔刷 alpha 经
    `combineAlpha`，原位进行，零覆盖与零 ea 的像素什么都不写，负原点
    裁剪）。
  - 编解码：`decodeRgba` 在 `decodePng` 旁（同一接受子集；调色板
    **tRNS** 仅对颜色类型 3 生效——放错/重复 = `BadChunk`，长度越过
    调色板*条目*数 = `Corrupt`；RGB 解码仍把 tRNS 当未知块跳过；
    灰度/真彩 tRNS 形式不被采纳——文档记载的边界）、`encodePngRgba`
    （颜色类型 6，同一条 DEFLATE + filter-None 确定性法则）。
    `decodePng`/`decodeRgbRows` 重构为共用一个 `pngWalk` +
    `defilterRow`（扩展而非分叉）——行为经未动的 60 行钉集证明一致。
  头部点名了不在者：色彩管理、浮点预乘 alpha、精确非预乘 source-over。

- **std/geom 1.2.0：`fillRingsCov`，填充的覆盖孪生** —— 与填充共享
  *字面上*同一套机制（抽出 `polyEdges`/`crossingsOf`/`sortCrossings`/
  `spansOf`；`fillRings` 逐字节不变，由它自己的钉证明）。法则：4×
  垂直超采样（y+⅛、⅜、⅝、⅞）、精确水平重叠积分（规则行走跨度已是
  几何区间——中心移位只有硬填充的下标转换需要）、字节 =
  `floor((sum*255 + 2)/4)`；轴对齐形状答精确的四分格字节
  （64/128/255）；零覆盖什么都不写。THE COVERAGE 法则写进头部；
  `fillRings` 记载为精确硬边路径。

- **showcase/imgkit 采纳覆盖面** —— 一个新驱动
  （showcase/imgkit/tests/aa_layer.rho）用 imgkit 的解析器解析真实
  场景，把搬来的法则钉到与 color.rho 拼写相等，钉住硬接缝字节，然后
  把相同的设备路径 `fillRingsCov -> maskOnto` 在 RGBA 画布上互相
  合成（四分格角 89/102/76、切边 145/136/51、精确内部、半 alpha
  重叠 153/153/128）并往返 `encodePngRgba -> decodeRgba`——imgkit
  的管线未动，画廊金样未移（套件 6/6 -> 7/7）。

- **spec：数据布局三件套完成设计**——三个缓冲与布局类型现在在规范 §2 中带有各自的
  法则：`value struct`（今日 struct 的前导修饰符；每个字段都必须非堆，在声明处和每
  个泛型实例化处各查一遍；按字段逐个纯拷贝；RC 校验器无事可平衡）、`[T; N]` 定长数
  组（纯位拷贝，移动法则不适用；下标必须是编译期字面量，越界是类型错误而非运行期陷
  阱）、切片（`xs[start..end]` 借用视图，带单作用域存活法则；越界是陷阱而非钳制；
  三个 i32 局部量的下沉，零新增运行时函数）。每一节都写出语法、下沉计划、拒绝码
  （E0214/E0215/E0216）与 0.1.x 范围外清单，节标题是「已设计，尚未实现」——这些小节
  今天没有任何内容可编译；计划的落地次序是值结构体 → 定长数组 → 切片。
  中文镜像逐句对应英文新增。
- **Show trait：对用户类型的 `println` 与 `…` 插值** —— 语言的唯一打印契约，
  `trait Show { fn show(self) -> string; }`，作为算子 trait 旁边的编译器提供声明
  （用户自己声明 `trait Show` 以重复声明拒绝；`impl Show for P` 无需前置声明，
  且总是替换默认实现）。内建实现按被打印类型按需合成（可达性法则：不打印用户
  类型的模块一字节不增）：标量保留 `rho_fmt_*` 助手；结构体/枚举/元组按源码
  形状打印（`P { x: 1, tag: "two" }`、`Fork(Tip, 20, Tip)`、`(3, "wasm")`）；
  `Array[T]`/`Map[K,V]`/`Set[T]` 逐元素条件成立；`Bytes` 按 0x 十六进制；
  `Option`/`Result` 按 `Some(..)`/`Ok(..)`/`Err(..)`。法则：字符串直接打印
  保持原样、嵌套在容器内打印带引号（词法器转义、控制字节 \xNN）；Map/Set 按
  循环序打印；合成循环安全（`canShow` 访问集，`List::Cons` 自引用钉死）；
  运行期循环交给调用深度陷阱、泄漏检查做探测器；`weak`/`V128`/unit/函数值
  保持既有的拒绝声部。门在 `println`/`print`/`eprint`/`eprintln` 与插值处
  放宽为 `isFormattable || hasShow`；无实现的拒绝在两处点名 trait 及其法则
  签名；`dyn Show` 走 vtable；`T: Show` 约束物化打印机；默认可打印类型上的
  `.show()` 可调用且带悬停（结构体/枚举/元组/Array/Map/Set/Option/Result/Bytes
  接收者，用户实现自己的签名优先；`showDefaultKey` 与补全共享）。
  `std/test` 增 `eqShow[T: Show]`，失败逐字符钉死双方。48 条编译器钉
  （show-stage1..4），17 条 claimcheck 探针泄漏计数 0，fuzz 2200 OK，
  `impl Show for P` 头部为格式化器规范形式，examples/80-show-trait.rho
  （用户结构体树、原样与引号的对照、用户 impl、`dyn Show`；钉死返回 2，
  泄漏 0，格式化器干净）。spec §Printing 写明法则与可达性尺寸法则，
  一 trait 还是两 trait 的问题记录为已裁决（一个 trait）。


- **std/font：TrueType（sfnt）轮廓字体解析** —— LaTeX 排版领域的硬
  阻塞，用 rho 写在 std/bytesio 的大端读之上。子集：sfnt 0x00010000
  表目录（`head` 的 unitsPerEm 与 indexToLocFormat、`hhea` 的行参数与
  numberOfHMetrics、`maxp` 的 numGlyphs、`hmtx` 的前进量）、`cmap`
  格式 4 与 12（两者都在时 12 胜出）、两种形式的 `loca`、`glyf` 二次
  曲线轮廓（on/off-curve 点、隐含中点、xy 偏移与 F2Dot14 变换下的
  复合字形），以及 `kern` 格式 0 的成对字距——GPOS 与 CFF 是点名的
  v2 边界（'OTTO' 以 `CffOutlines` 拒绝；Apple 的 'true' 与 'ttcf'
  集合以各自的变体拒绝）。敌意输入法则：每次读取都按其所属跨度做
  边界检查（每张表在 `faceNew` 处对文件、每个字形字段对自己的 loca
  跨度），所以截断或手工损坏的表经 `errMsg` 回答一条点名的 `FontErr`
  ——绝不是陷阱；复合行走经已访问链集合（菱形仍合法）拒绝分量环，
  带深度上限。API：`faceNew(data) -> Result[Face, FontErr]`（Face
  拥有副本、不借任何东西）、`glyphPath(face, codepoint) ->
  Result[Path, FontErr]` 外加 `glyphPathById`、`metrics(face, size)`
  （缩放后的上升/下降/行前进）、字体单位下的 `advance`/`kern`（未
  映射时 0.0，文档记载的全行为法则），以及 `pathPoly`/`pathPolyT`
  ——Path 经 `geom::flattenQuad` 展平（直线是弦中点退化二次曲线，
  所以每段展平不变）成调用者 `Mat2d` 之下的 `geom::Poly`，直接可喂
  `geom::fillRings`：轮廓 -> 展平多边形 -> 填充零胶水（展示项目
  需要的那条链，由 claimcheck 探针 font/parse-flatten-fill-leakfree
  钉住）。地面真值：std/font/tools/mkfont.mjs 构建一个最小合法夹具字体
  （带隐含中点的三角 'A'、二乘二之下的复合 'B'、带内计数器的双轮廓
  'C'），对 CoreText 本尊验证过，驱动程序嵌入其字节、夹具钉保持
  构建器与驱动同步；敌意输入钉（tools/std-malformed.test.mjs）用
  十二种方式损坏它——截断、四个魔数、缺表、短 hmtx、映射越过
  numGlyphs 的 cmap、反向 loca、被裁的 glyf、格式 1 的 kern 子表、
  复合环——每一个都以精确消息拒绝；真字体腿解析本机的 Arial Narrow
  （短 loca、格式 0 kern）与 Geneva（格式 12），与一个独立的 JS
  神谕（std/font/tools/fontoracle.mjs）逐位一致，缺文件的机器跳过（本机
  有跑）。std/font 加入站点的单元清单（manifest、资产、双语标语），
  /std/font 参考页从单元自己的文档生成。

- **std/geom + std/svg 第二轮：圆弧与描边落地** — 这两个新几何单元当初文档里写明
  拒绝的两件事成了真正的实现面，两个单元各拿第一个次版本（1.0.0 → 1.1.0），
  `examples/67-arc-dial.rho` 用它们画了一只带描边的表盘。std/geom 的
  `strokeOutline`/`strokePath` 把一条折线变成描边覆盖的填充轮廓，并借用填充自身的
  机制上色：行走方向左右的半宽偏移、开放路径两端的 `LineCap::Butt/Round/Square`、
  每个拐角的 `LineJoin::Miter/Round/Bevel`，以及 SVG 自己的斜接极限法则——斜接长
  度比宽度为 1/sin(θ/2)，超过调用者给的极限就转为斜切，低于 1 的极限让所有拐角
  都斜切，负数拒绝，精确反向永远斜切。SVG 的零长度子路径法则一并落地（butt 什么
  都不画、round 一个圆盘、square 一个方块；空的点序列连放点的地方都没有，任何
  端帽下都不描——不陷阱法则，第二轮驱动程序当场抓到并钉死）；闭合环描成两个相反
  绕向的环，由填充的孔洞法则挖掉；圆角形式按展平器自身尺寸提示的矢高步长采样；
  文档记载的自交边界是诚实的：同手性交叉上色（非零绕行法则正是描边不需要布尔
  运算的原因），反手性自交绕到零、不上色。std/svg 的 `A`/`a` 加入子集——按 SVG
  自己的次序做 W3C 实现笔记的端点至圆心转换：端点重合则省略该段，零半径退化为
  直线，负半径取绝对值，超范围半径按附录 F.6.6 放大 √Λ 倍（圆心 radicand 随后恰
  为零，唯一解）；两个旗标从四个候选弧里挑出那一条，是语法里单字符的 0/1；弧至
  多切成 ⌈|sweep|/90°⌉ 段精确三次样条（k = 4/3·tan(span/4)），骑在与 C 命令相同的
  变换 + 展平机制上，因此声明的端点保持逐位相等的环节点，容差法则原样适用。
  `strokePath` + `SvgStroke` 按 `d` 逐子路径描边并记录 Z 状态（`pathStrokes`/
  `Subpaths` 以开放行走回答同一问题），宽度如同 `tol` 是设备宽度；描边一半坚持
  不半涂法则——先构建每个子路径的轮廓、全部检查有限之后才落第一笔填充——斜接
  尖端越过 f64 范围（在斜接极限边界配近最大宽度即可到达）时整条路径当场拒绝，
  弧转换溢出 f64 时在弧字母处拒绝 `Malformed`。由 std 驱动程序新增的描边与圆弧
  向量钉死（代数部分对照 JS 孪生逐位相等，三角部分在 std/math 的 1 ulp 之内，
  F.6.6 修正的精确值——Λ 4、缩放后半径 2、弦上唯一圆心——按规范自己的步骤钉死），
  svg/arc-stroke-pipeline-leakfree claimcheck 探针，以及示例 67 的表盘（圆环、
  刻度、扫弧、指针）连同它与自己画布 diff 的 ASCII 掩码。

- `if let PATTERN = EXPR { ... } else { ... }` 与
  `while let PATTERN = EXPR { ... }`——两臂 match 的扁平拼写，示例质量审计
  排名第一的语法缺口。模式语法、绑定规则与下降都是 match 自己的（无新 wasm
  形状）：模式必须可反驳——不可反驳的会被拒绝并点名诚实的拼写（`改用
  'let' 绑定`，由 match 穷尽性规则运行的同一单臂覆盖机制裁决）——绑定活在
  赢得它们的分支里，`else if let` 链读起来是扁平的，标签与 `break`/
  `continue` 把 `while let` 完全当作普通 `while` 对待，格式化器把两种形式
  原样印回（fmt-of-fmt 幂等、注释保留）。付过两臂舞的示例已采用（`05`、
  `08`、`17`、`25`、`30`、`38`、`39`），示例 `08` 增加一段 `while let`
  走查作为循环展示。

- `main` 可以返回 `Result[T, E]`——易失败程序缺的入口形状。ok 类型保持在
  main 已接纳的状态类型内（`i32`、`i64`、unit），错误类型必须可渲染（可
  打印标量或枚举）。`Ok(v)` 就是 main 返回的值，逐字节等于 `v` 类型的 main
  会有的那次运行；`Err` 让运行失败并打印一行带指向的 stderr——
  `error: <payload> at <file>:<line>:<col>`，payload 按 `print` 的方式渲染
  （枚举渲染所匹配变体的名字），位置点名 main 中退出的那个位置（`return`、
  `?` 位点或尾表达式）——然后经检查过的运行时失败路径结束，所以每个引擎
  下退出码都非零，wasmtime 也不例外。陷阱记录携带 kind 7 与位点偏移、
  payload 字符串地址，`rho test` 的失败报告会引用它。示例 `03`、`39`、
  `43`、`44` 直接采用；`43` 与 `44` 的 main 侧 match 金字塔和辅助间接层
  没有了。

- `std/math` 增加命名常量 `pi()` 与 `e()`——返回精确 double 的纯函数，在
  语言尚无 `pub const` 机制时的最小诚实拼写（`pi` 就是逐位等于
  `acos(-1.0)`）。拼写 `math::acos(-1.0)` 的示例（`34`、`36`、`41`）改为
  调用 `math::pi()`。

- `Option[T]` 与 `Result[T, E]` 在 `match`/`?` 词汇之外带上内建方法面：
  `isSome`/`isNone` 与 `isOk`/`isErr` 回答变体标签；`unwrapOr(fallback)`
  回答 payload-或-后备值且接收者保持完整（`m.get(k)` 绑定一次可以问两次）；
  `map(f)`/`mapErr(f)` 围绕单参数函数的答案重建枚举；`andThen(f)` 链接一个
  返回同款内建枚举的函数，原样传播缺席臂的 payload。方法在集合方法路径上
  解析（无用户 impl 机制），经 `?` 已经发射的普通调用/分配形状下降——堆
  payload 走引用计数器，无新 IR。`unwrapOrDefault` 刻意缺席：rho 没有堆
  payload 可以退回的 `Default` 法则。示例已采用：`45` 的五个按形状 unwrap
  辅助现在是 `unwrapOr` 拼写，`39` 的两个重包 match 是 `mapErr`。
  `rho doc --builtins` 记载该面；LSP 补全与签名帮助列出它。

- 结构体更新语法：`P { x: 7, ..base }`——base 必须是同一结构体类型（名义
  同一性），列出的初始化按书写次序先求值并覆盖，每个未列出的字段从 base
  逐字段拷贝，base 被读取、从不被消费（堆字段像 `base.field` 读取那样
  拷贝）。`P { ..base }` 就是普通的逐字段拷贝。格式化器把 `..base` 印回
  （fmt-of-fmt 幂等、注释保留），LSP 走查器（局部、重命名、高亮、类别）
  跟随 base 表达式。

- `char` 可以字符串化与追加：`'x' as string` 是持有该标量 UTF-8 的新的一字
  符串——由 `print`/`"${c}"` 插值调用的同一个助手构建，无新运行时——
  `s += c` 经插值的标量追加助手追加裸 `char`（就地、摊销、无中间单值
  字符串）。`+` 仍只属于 string：`s + c` 被拒绝并点名两种可用的拼写。示例
  `25` 的词遍历现在写 `cur += c`。

- 九个 claimcheck 探针经真实管线钉住新法则：`iflet/e2e-scopes-and-loops`、
  `main/result-ok-relay`、`main/result-unit-ok`、`main/result-err-line`、
  `main/result-err-enum-variant-name`、`math/pi-e-constants`、
  `optres/methods-e2e`、`struct/update-syntax` 与
  `char/as-string-and-append`——每一条都按其声明做到无泄漏或逐行精确。

- **语言服务器的 lint 声部新增 W0206：直接引用环**——把结构体值存进它自己
  槽位的赋值或 `push`（`a.next = Option::Some(a);`、`a.kids.push(a);`、
  `a.kids[0] = a;`）是引用计数无法释放的引用环，如今在写入处检查：lint 只读
  检查器自己的 `typeOf` 表，仅当赋值位置的根是结构体类型的局部变量、且被存
  的值可证携带同一个对象（裸名字，或包在原样存储各部分的构造器或字面量里
  ——`Option::Some(a)`、`Pair { first: a }`、`[a]`）时发声；`push` 只在内建
  数组/字节 push 上判定，因为用户定义的方法可能忽略它的实参。该形状经真实
  流水线钉住泄漏（自存程序运行后残留两个活对象，而无环惯用法归零），警告
  点名文档化的补救——让一侧保持 `weak`（`weak_new`/`weak_upgrade`）或去掉
  自引用。每个合法形状都保持沉默，各自的理由由测试钉住：链式一步
  （`a.next = Option::Some(b)`）存的是另一个对象；只读取接收者的字段写回
  （`r.acc = r.acc | bit`）；`weak` 拼写观察而不保活；自引用的类型定义
  （`Tree` 枚举、std/json 的 `Json::Arr(Array[Json])` 载荷）不打一个这样的
  变更性存入就结不成环，因此类型形状本身不是缺陷——语料库的三个递归类型
  恰是这类值树；两步互指（`a.next = Some(b); b.next = Some(a);`）需要 lint
  不去尝试的跨语句流分析——出口处的泄漏检查仍是它的探测器。该 lint 在语料
  库全部 172 个文件（examples、std、demo）上零发声，与它们全绿的泄漏检查
  一致。spec/style.md 的 Enforcement 一节陈述法则与边界（中文镜像同步），
  lint 码分配普查延续到 `W0206`。

- **spec：可变方法（`mut self`）完成设计**——接收者绑定为可变的方法，拼写为
  `fn bump(mut self)`：`mut` 放在它所放宽的绑定之前，正是语法已有的那一种
  `mut` 读法（`let mut`）。接收者法则：被调方拿到借用视图——调用点不
  retain、被调方不 drop、调用者保留所有权且绑定完好可用——与运行时 `_b`
  变体已实现的借用接收者法则一致；接收者必须是 `let mut` 绑定或其字段链，
  函数体的 `self` 可变但不可移动（每一处出现都是读取，因此 `return self`
  走复制），RC 校验器新增一条规则：借用参数跳过帧尾 drop，退出时仍然存活
  视为平衡。下沉不改变任何结构——self 仍是 params[0]、一个 i32 指针，字段
  写入就是现有的 load/store 对，每次调用还少两次 RC 操作；拒绝族预留
  E0217（非位置接收者、非字段路径、trait 与运算符 impl 与枚举与值结构体
  接收者、方法值、闭包捕获、裸类型参数调用），每条诊断都指名载体与替代
  写法。每一节都在「已设计，尚未实现」标题下写出语法、下沉计划与 0.1.x
  范围外清单——本节今天没有任何内容可编译；草图完备，trait 诚实保持未落地。
  中文镜像逐句对应。

- **值结构体落地**——`value struct Name { ... }` 是带一个前导（上下文）修饰
  符的 struct 声明，内联存储：无堆对象、无 RC、每个标量字段一个 wasm 局部
  量，而每一次拷贝——赋值、实参传递、方法接收者——都是这些字段的普通拷贝，
  因此拷贝相互独立，作用域结束的销毁是平凡的（无可丢弃）。字段必须非堆
  （标量与其他值结构体），在声明处与每个泛型实例化处各查一遍，有限布局
  法则拒绝自包含；嵌套值结构体按成员展平，成员次序（字段声明序，深度
  优先）是同一条次序——组的 wasm 局部量、组在包含堆对象内的字节偏移、
  以及参数 ABI（`fn dist(p: Point, home: Origin)` 把每个字段降为一个 wasm
  参数，按该次序展平）。允许的位置：局部变量、延迟初始化、`let mut` 成员
  写入（普通、复合、整字段、以及重载复合的读-调-写回）、包含对象与元组
  元素的内联字段、参数、方法接收者。以点名的 E0214 诊断拒绝并给出载体与
  替代写法：函数返回（单结果 wasm ABI 会重新装箱）、闭包捕获与方法值、
  `dyn` 装箱、`Array`/`Map`/`Set` 的元素与键、枚举载荷（含
  `Option`/`Result`）、`weak[T]`、导出/extern 边界——包括携带它的复合
  类型——以及堆类型、自引用或堆实例化的字段。零堆分配端到端钉死（RC
  校验无事可平衡，泄漏计数保持 0），新 IR 形状是非堆的
  `groupInit`/`groupGet`/`groupSet`，工作中揭出的一个潜伏下沉缺陷
  （`concatN` 推送裸 IR 下标越过 wasm 槽位映射）已修复。`value` 在其余
  一切位置仍是普通标识符；格式化器把修饰符原样印回；LSP 悬停显示
  `value struct`；定长数组与切片两项后续设计复用组局部表示与展平 ABI。由 34
  个编译器测试、claimcheck 探针 `valuestruct/copy-and-scope-law` 与
  examples/65-value-structs（一个值结构体物理步进，指南站会走讲它的答案）
  钉死；spec §2 携带已落地的法则（中文镜像逐句对应），诊断表在双语中
  新增 E0214。

- **定长数组落地** — `[T; N]` 是恰好 `N` 个元素的内联、非装箱序列，按
  值结构法则建在同类型成员之上：类型系统把每个 `[T; N]` 内化为一个带
  位置字段 `0..N-1` 的匿名值结构体，于是那唯一一份共享成员序——组的
  wasm 局部、含在对象内的字节偏移、参数 ABI——与值结构法则的
  `groupInit`/`groupGet`/`groupSet` 形状承担一切；没有新 IR 形状，没有
  新运行时函数。该类型在每个类型位置合法（引导表达式的 `[` 仍是数组
  字面量；语法按位置消歧，嵌套的 `[[i32; 2]; 2]` 经对深度 1 分号的
  括号深度扫描解析），`N` 是普通的正整数字面量（`[T; 0]` 拒绝），元素
  法则是值结构法则那条的孪生——只允许非堆 `T`，在每个解析点（含每个泛型
  实例化）复查。字面量就是今天的数组字面量拼写套上 `[T; N]` 期望：
  元素个数必须恰等于 `N`；没有该期望时拼写仍是堆 `Array[T]` 字面量。
  索引是 `a[i]`，`i` 为 `0..N` 内的编译期整数字面量，读写同规——越界
  或计算得出即 E0215 族（类型错误点明长度与合法区间，绝不是运行期
  陷阱：store 背后没有边界检查），指明的替代是 `for v in arr`（展开的
  元素序列——可迭代对象只求值一次，随后 `N` 份直线式循环体副本，每份
  绑定元素与常量下标，`break`/`continue` 骑在逃逸标志上，从展开循环
  跳出的带标签跳转会诚实地放弃剩余副本）和 `arr.toArray()`——通往堆
  `Array[T]` 的唯一拷贝出口（一次分配，按堆字面量自身的 rc 认可形状
  每元素一次 `push`；源数组保有自己的元素）。整组赋值逐元素拷贝（副本
  相互独立），参数走展平元素 ABI，字段内联嵌进堆对象（恰好分配一个
  对象），元素与成员写入沿值结构与定长数组链走到绑定自身的成员或对象
  的内联字（`a[i] = v`、`pts[0].x = v`、`h.cells[1][0] = v`）。以值
  结构法则指明位置与出路的 E0214 诊断拒绝：返回、闭包捕获、`dyn` 装
  箱、集合元素（消息点名 `toArray()`）、枚举载荷、`weak[T]`、导出/
  extern 边界、堆类型元素、`[T; 0]`、整组复合算术（`[T; N]` 拼写上写
  不出任何 impl）。零堆分配端到端钉死（IR 扫描在探针工作负载里找不到
  `allocStruct`/`allocEnum`/`rho_alloc`）；`rho doc`/`--builtins` 记载
  `[T; N]` 面；LSP 悬停打印书写拼写，方法补全恰好给出 `toArray`，
  内建补全给出该类型。由 50 个编译器测试、claimcheck 探针
  `fixarr/inline-copy-and-index-law` 与 examples/74-fixed-arrays 钉死；
  spec §2 携带已落地法则（中文镜像逐句对应），诊断表双语新增 E0215，
  zh 站点页的诊断表补齐了它一直缺失的 E0213/E0214 两行。

- **切片落地** — `xs[start..end]` 是 `Array[T]` 或 `Bytes` 区段上的借用视图，
  与三件套的另外两个形状完全同构：类型系统把每个 `Slice[T]`（`Bytes` 的
  切片记作 `Slice[byte]`）内化为带三个视图字（owner、start、len）的匿名值
  结构体，共享的组机制承担全部表示——每个字一个 wasm 局部、参数 ABI 展平
  为三个 `i32`、赋值与传参都是普通成员拷贝、发射器的槽位展开；视图绝不是
  堆对象，RC 检查与泄漏计数器看不到任何新东西。面是表示所能承受的最小面：
  创建、`len()`（视图自己的字，一次组读取——不是调用）、元素访问 `s[i]` /
  `s[i] = v`、再切片 `s[a..b]`、骑在普通下标循环上的 `for v in s` 与
  `for i, v in s`，以及 `getUnchecked`/`setUnchecked`（它们只跳过视图自身
  的检查，别的什么都不跳）。来源法则：只有 `Array[T]`/`Bytes`/`Slice[T]`
  的具名绑定能被切片——调用结果或字段路径没有其作用域能保护视图的
  属主，被捕获或装箱的绑定以属主快照的出路拒绝（`let snap = xs;`）。切片
  一个绑定会移动它：名字在之后的每一处使用里被噤声（复用移动机制，消息
  点名切片法则与再切片拼法的回头路），而绑定保有自己的引用直到作用域
  结束——rc-insert 看到的仍是恰被丢弃一次的普通拥有槽，均衡检查器与泄漏
  检查毫无改变；owner 字骑在新 `loadLocal borrow` 上（不 dup、不转移——
  唯一的 IR 新增），元素调用经既有 `*_unchecked` 辅助携带 `borrowRecv`
  （堆元素的读取 dup 出新的拥有引用，与 `a[i]` 完全一致）。存活法则记录
  每个视图的根属主作用域，只在视图被赋入更浅作用域处开火（块外的
  `let t: Slice[i32];` 配块内的 `t = xs[a..b];` 会在属主丢弃后悬垂——E0216），
  而 let、调用实参与形参从不拒绝（调用者的属主按构造活得比调用久）；循环
  法则拒绝对外层绑定的新鲜视图（内核惯用法——循环前一根根切片、每行再切
  片——是点名的出路）。边界陷阱，绝不钳制：创建要求
  `0 <= start <= end <= len`（四个比较全带符号，空区间合法），kind-1 记录
  携带（index = start、length = 来源长度、站点偏移）；元素访问先跑视图
  自身的检查（`0 <= i < s.len`，同一记录），再经 `(owner, start + i)` 读写
  ——字节视图骑字节辅助，两者的头形状共享。视图读活内存（增长对属主
  透明；窗口本身在创建时固定），写入不需要 `mut`。拒绝归 E0216 族——
  三件套的第三个码：返回（闭包、方法、trait 要求都算）、闭包捕获与方法
  值、`dyn` 装箱、集合元素、枚举载荷、`weak[T]` 内层、结构体与元组字段、
  切片的切片（没有创建者）、导出/extern 边界，以及字面量构造——值结构的
  拒绝站点把切片派发进它自己的族，每个共享载体都以视图的口吻恰好拒绝
  一次；语法只拼双界（`xs[..end]`、`xs[start..]`、`xs[..]`、`..=` 是点名的
  E0100，指明唯一合法形状）。`Slice[T]` 可写在注解与泛型体中（结构化推断
  按实例化绑定 T）。由 32 个编译器测试（运行、每条拒绝、带精确
  index/length 的陷阱记录、格式化器往返与其永不丢注释法则）、claimcheck
  探针 `slices/view-no-alloc-outlives`（零分配形状、零存活对象、三个悬垂
  形状经真实管线拒绝）与 example 75-slices 钉死；LSP 悬停打印 `Slice[T]`，
  方法补全恰好给出视图的三个方法并代入元素类型，类型补全给出 `Slice` 与
  其方括号片段；spec §2 把小节翻为已落地（中文镜像逐句对应，标题哈希按
  42=42 重钉），诊断表双语新增 E0216，站点 spec 页点名新码，画廊长出展示
  卡片。

- **语言服务器学会结构体更新面与 impl 内部**——结构体字面量的字段补全
  恰好给出尚未提供的字段（detail 行带类型，文档注释作为 documentation），
  `..` 槽位正确地不给出任何字段名——那里要写的是 base 表达式；一条解析
  认领守卫让字面量的花括号不在 `impl Point {`、`struct Reading {`、模式
  花括号与 match 臂上误发。真正的发现：impl 方法体内什么都答不上——
  寻找外层函数的走查从不进入 impl 方法，于是 `self.`、接收者、局部变量
  与悬停恰好在真实代码所在之处全部失灵；如今全部可用，检查器的签名按
  span 找到，悬停还能穿过 `as` 与 `?` 包装。枚举变体与构造器的悬停读取
  检查器自己的表并遵守遮蔽法则（用户枚举的 `Some` 悬停为用户的；内建的
  只差一个限定前缀），方法调用悬停带签名与文档，签名帮助的活动参数跟随
  光标。诚实拒绝：模式位置的字段补全（另一套文法）、导入字段的文档
  （项目表还没有携带注释流）、泛型 impl 体内的补全（检查器检查的是克隆体）。

- **发布门系统落地**——`spec/release-gates.md` 给出 11 行的门表（10 道门加
  一条性能记录，分三类：门、记录、所有者步骤——性能红灯是所有者的决策，
  不是机制失败）；`spec/versions.md` 给出 0.x 下的包 semver 法则、ABI 格式
  版本法则、std 单元版本与弃用阶梯；`tools/release-gate.mjs` 运行整扇门：
  构建、全部测试套件、claim 探针、pack、消费者证明、fuzz 腿与按已提交实验
  基线计算的性能记录，支持 `--fast/--only/--list`，并带有「从不发布」的硬
  法则。它的 lockstep 测试把运行器与规范文档钉成同一张表。GitHub workflow
  迎来第五个公开包（`@play-rho/vite-plugin`）进入 tag 与清单核对、发布过滤
  与发布说明（vscode 与 site 保持私有），/bench 页面现在公布诚实的引擎记录：
  已提交记录实际运行过的机器、rho 产物需要的 wasm 特性面，以及如实标注为
  未测量的 Firefox/Safari/JSC 腿。整扇门以 exit 0 跑完——10 道门全 PASS、
  4503 个测试、0 失败，以及一条红色性能记录（fir 达 Rust 的 2.33 倍，属于
  路线图上的性能欠账事项，按文档所述如实上报）。规范概览的 rho_abi 条目
  写明该节携带的格式版本（`RHO_ABI_VERSION`；v2 加入了参数源名字）。

- **examples：`fmt::spec()` 的列设置之舞消失**——五个表格示例（34/37/38/43/45）
  原先每个列 spec 都是一个 `let mut` 加每个旋钮一次字段写入（五个文件合计
  31 条语句）；现在每列写一条不可变的结构体更新——`let col =
  fmt::Spec { prec: 4, ..fmt::spec() };`——骑在结构体更新语法上。默认值来自
  `spec()` 函数，无需常量；spec 绑定上的 `mut` 全部消失；打印字节由
  `// expect-print:` 头钉住不变。`std/fmt` 的模块头与 `spec()` 的文档注释
  传授这个习惯用法，规范的 struct-update 条目把它点名为可选旋钮模式（中文
  镜像逐句对应），claimcheck 探针 `struct/update-call-base` 钉住「基可以是
  调用结果」的法则：堆字段从调用结果按字段复制，临时量随后丢弃，零泄漏。
  本负担曾考虑过命名/关键字实参并被拒绝——所有被引用的位置都通过零参数的
  `spec()` 构造，而命名实参（恰好绑定一次已声明参数）无法缩短任何一处；
  默认参数留在它自己已登记的行里。

- **TypeScript 边界上的 i64 是 `bigint`，由测量决定并钉死**——`rho build
  --lib` 的产物集原样传递 `bigint`，生成的声明在每个 i64 位置都写
  `bigint`：导出、参数、`Array[i64]` 元素、`Option`/`Result` 载荷，以及
  两个方向的 extern；传 `number` 是编译错误，无类型时是点名的 `TypeError`。
  决策行以测量收口（node/V8 与 bun/JSC，机器争用下的临时比值记录在
  `lab/notes/i64ts-findings.md`）：原样传递的边界一次转换都不加，而 number
  默认每次调用都要付一次（JSC 上每次 `BigInt(x)` 约 20ns），还引入 2^53
  以上的舍入错误类——number 被排除，也不设可选开关；一行带保护的配方
  （入参 `BigInt(x)`；`Number(y)` 仅在 |y| ≤ 2^53 − 1 时精确）已用英文与
  中文写在 interop 页面上。由 strict-tsc 端到端测试钉死：消费者把 `BigInt`
  传入、经真实 glue 在 i64 两个极端读回 bigint，数组走 `BigInt64Array` 与
  普通 `bigint[]`，extern 方向双向证明，两个反例（`number` 实参、返回
  number 的 extern 宿主）都是 tsc 错误。

- **examples：std 覆盖调查的诚实一轮**——对精确 import 行加上 std 自身
  相对导入的传递闭包重新调查后，发现除了一个单元外其余都早有直接展示
  （早先的零覆盖名单匹配到的是注释提及，不是 import）；真正的缺口是
  std/bigint——没有任何示例导入过它——以及从未被示例练到的 API 纵深。
  六个展示程序落地：`68-bigint`（越过 i64 之墙的 34 位精确算术——30 位
  小端 limb、零即空数组、幅值在零处钳制、`toI64` 与 `fromDecimalString`
  以 `None` 回答而非回绕、用 `compare` 而非 `<`）、`69-json`（写示例从未
  触及的解析那一半：严格解析、按键排序的成员、Int 与 Float 的数值法则、
  `Int(3)` 等于 `Float(3.0)` 的结构相等、深度、序列化-解析不动点、带字节
  偏移的错误值）、`70-text-encodings`（一句话三种量法；流式喂入被从
  序列中间切开的块；严格 RFC 3629 拒绝；代理对；Latin-1 往返及其拒绝）、
  `71-random-shapes`（高斯、逆 CDF 指数、伯努利、Fisher-Yates，以及值
  状态重放法则）、`72-sort-once`（排序一次查询多次：二分查找的命中与
  脱靶、下界窗口与等值游程、相邻去重、调用者自带 less 的法则）、
  `73-bytesio-format`（在只增写入器法则与显式调用者游标下双向写读的
  一个真实小容器）。画廊全部收录，`data-needs` 导入闭包精确，构建时
  双向校验。

- **std/geom + std/svg：向量几何与诚实的 SVG 路径填充**——标准库获得纯 rho
  写就的二维向量地基与架在其上的渲染器。`std/geom` 带来仿射变换（SVG 的
  `matrix(a b c d e f)` 形状：恒等/平移/缩放/剪切/弧度旋转，`matCompose` 遵守
  「内层先应用」法则，精确代数逆 `matInvert` 对恰好奇异的行列式直接拒绝——
  不设 epsilon 阈值）、贝塞尔求值器（`quadAt`、`cubicAt` 用 Bernstein 形式，
  t = 0 与 t = 1 逐位精确地返回端点）、控制凸包包围盒（折线得到精确盒；曲线
  极值意味着求解导数，不作声张）、自适应拉直（`flattenQuad`/`flattenCubic`
  把每条曲线走查成可证明落在容差内的弦——显式 f64 段栈，无递归、无逐段对象，
  按控制多边形长度预分配）、对盒的 Liang-Barsky 线段裁剪、奇偶点测试，以及
  扫描线多边形填充：像素中心在 (x + 0.5, y + 0.5)，半开顶点法则让每个闭合环
  的跨越处水密不漏，单环或多环 `Poly` 上的非零与奇偶缠绕规则（洞可以组合；
  环从不桥接），就地绘制到 std/image 的 `Image` 并以覆盖像素数作答。接缝是
  成文法则而非意外：跨度在中心坐标里半开 [xa, xb)，因此矩形
  (0.5, 0.5)-(2.5, 2.5) 恰好涂出 (0, 0) 处的 2x2 块。数字全程 f64（沿
  std/image 的坐标风格）；每个按坐标循环的函数都前置拒绝非有限输入（NaN
  的比较为假，喂进拉直循环便永不终止），求值器保持纯算术，无一处陷阱。
  `std/svg` 是架在上面的渲染器，范围诚实：`d` 属性子集 M L H V C S Q T Z
  及其相对孪生，SVG 数字文法含隐式分隔（"M1-2"、"0.5.5"、指数），M 的隐式
  linetos，以及 S/T 反射法则——路径走查期间几何始终留在用户空间（反射必须
  如此），进入环时才穿过调用者的 `Mat2d`，因此拉直容差是设备空间容差。
  没有 <text>、没有渐变、没有圆弧、没有描边、没有 transform 属性——子集
  之外的任何东西都解析为带指向的 `SvgErr`（`Unsupported` 点名字母，
  `Malformed` 点名字符，`errPos` 给出 `d` 中的下标），从不猜测形状；路径
  走查在第一个像素移动之前完整结束，被拒绝的路径永远不会画一半。钉死在
  两个新驱动（std/tests/geom_api.rho、svg_api.rho）上，tools/std.test.mjs
  逐行对照独立的 JS 孪生断言——逐操作对应的拉直器（IEEE 双精度逐位一致），
  其输出再对照精确曲线验证；填充孪生重算每个覆盖计数与像素和；Node 的
  zlib 把驱动的 IDAT 解压成孪生光栅——洞法则钉住（同向保持填充、反向切割、
  奇偶切割）在发布前抓到真实的环闭合缺陷，examples/64-heart-svg.rho 渲染
  一颗六段三次曲线的心并打印自己的 ASCII 掩码与覆盖计数，第五个 claimcheck
  探针把 解析 -> 拉直 -> 填充 -> 编码 -> 解码 的整条管线钉成无泄漏。新单元
  版本 1.0.0。

- **std/video 写出 y4m**——原始视频容器现在既读也写。`video::write(spec, frames)`
  恰好发出一条规范流：头行 `YUV4MPEG2 W H F Ip C` 按 ffmpeg 自己的参数次序（对
  ffmpeg 生成的 y4m 文件逐字节验证；读者只是跳过的 A 画幅比与 X 扩展参数不写出），
  随后每帧一条裸 `FRAME` 行加平面字节——4:2:0 流为 y、u、v，Cmono 只有 luma
  平面。色彩标签是读者接受的两种（C420mpeg2、Cmono）；std 不建模的 siting 变体
  （C420jpeg、C420paldv）共享 4:2:0 平面布局，因此从它们读出的流改写为
  C420mpeg2——siting 事实是改写不携带的那个头部细节，写成文档而非猜测——非
  渐进式流事实径直拒绝，因为读者把 It/Ib 折叠成裸 false，而写者无法把任一拼写
  回去。每个事实与每帧的平面长度都在第一个字节发出之前检查（读者"走查通过前
  不解码任何东西"法则的镜像——写者永远不会产生失步的流），字节在 std/bytesio
  的 `extendFrom` 上构建进一个预分配缓冲：第一次追加之前最终尺寸已知
  （known-size-builder 法则），追加从不重新分配。同样的参数，同样的字节。API：
  `Y4mSpec` 携带头部事实（width、height、rateNum、rateDen、mono、progressive），
  `Y4mFrame` 携一帧的平面 `Bytes`，`chromaSize` 回答 u/v 平面必须容纳的
  ceil-half 色度平面尺寸，空帧列表写出合法的仅头流。钉死在扩展的单元驱动（往返
  法则：读者解析写者的输出，每个事实与平面字节都回来；规范流逐字节重写；legacy
  C420 规范化为 C420mpeg2；每个被拒绝的事实一条干净的定位错误）、
  tools/std.test.mjs 里独立重建期望字节的 JS 实现、第四个 claimcheck 探针（重复
  帧写入下的泄漏法则），以及 examples/63-video-write.rho——一个生成、写出、读回
  并校验和的行走方块动画。单元升至 1.1.0。

- **typed 标量数组加入零拷贝视图模式**——`[web.views]` 配置（字节类别自己的
  opt-in 面，一套语法：每个导出 `true`，或按 `arg0`/`result` 键的表）现在
  覆盖 `Array[i32]`、`Array[i64]`、`Array[f32]`、`Array[f64]` 与
  `Array[char]`。拷贝仍是默认；视图模式的结果是结果对象载荷区上的确切
  typed 类——`Int32Array`、`BigInt64Array`、`Float32Array`、
  `Float64Array`、码点用 `Uint32Array`（分配器的数据缓冲 8 字节对齐，每个
  槽宽都合法可视图）——原样骑着字节视图的法则：一个以视图对象为键的
  `VIEWS` 注册表，每个被释放的视图一次 `rho_abi_free`，视图的有效期到一次
  可能增长内存的调用为止（增长使其脱离；新视图在调用结束时的内存上创建），
  `release(view)` 接受每个视图族并拒绝二次释放、拷贝与非视图，`.d.ts` 在
  结果上保留拷贝模式的确切类，而 `release` 签名拼写模块视图实际使用的类的
  联合。`Array[bool]` 被诚实排除：JS 没有 boolean typed array，而普通
  `boolean[]` 无法别名模块内存——这正是视图的定义——所以 bool 值保留其
  拷贝行，配置按名拒绝它。钉死在扩展的 web-arrays 套件（每类视图往返、
  一个就地核——其结果视图就是参数自己的区域、模块读视图的写入、跨内存
  增长的脱离、release/二次释放/拷贝拒绝、含字节+typed 混合模块的 release
  联合、`rho build --lib` 包路径上的 `[web.views]` 一腿）与三个 claimcheck
  探针（经视图的变异、跨增长持有的视图、同一函数的拷贝对视图 A/B）加泄漏
  计数器。

- **按拷贝的集合**——typed 标量数组作为参数与结果跨越 JavaScript 边界。
  `Array[i32]`、`Array[i64]`、`Array[f32]`、`Array[f64]`、`Array[bool]` 与
  `Array[char]` 走与字节类别相同的 `rho_abi_alloc`/`rho_abi_free` 指针/长度
  契约，每个元素类别有自己的边界类别码（rho_abi 8..13）：它告诉分配器槽宽
  （i32/f32/bool/char 为 4 字节字槽，i64/f64 为 8 字节槽，全部挂在共享的标量
  数组标签下），告诉 glue JS 侧的元素法则。参数收普通 JS 数组或确切的
  typed-array 类（`number[] | Int32Array`、`bigint[] | BigInt64Array`、bool 用
  `boolean[]`——JS 没有 boolean typed array）；普通数组的每个元素都在任何分配
  发生之前验证，错元素是一个点名的 `TypeError`（报出参数名与元素下标）。结果
  以宿主拥有的全新 typed array 返回（`Int32Array`、`Float32Array`、
  `Float64Array`、`BigInt64Array`、码点用 `Uint32Array`、bool 用 `boolean[]`），
  在结果对象释放前从模块内存拷出——绝不是视图。数组也嵌在复合类别里穿越
  （结构体的 `Array[i32]` 字段照常构建、按元素验证并报出 `grid.data[2]` 这样的
  指向路径、再读回）。生成的 `.d.ts` 在参数上写联合、在结果上写确切类；检查器
  的导出措辞点名新集合；extern 侧暂保平铺的标量/缓冲集合（typed 数组仅导出侧
  ——extern 的数组参数要把借来的跨步视图交给宿主，数组结果要宿主填一个，两者
  都是有效的未来映射）。端到端钉死：专职的 web-arrays 套件（每类往返、空数组、
  跨内存增长的 200 万元素数组、带指向的拒绝、嵌套单元、extern 拒绝），双库严格
  TypeScript 证明扩展了 `Int32Array`/`Float32Array` 签名，以及七个手驱裸协议、
  带泄漏计数器的 claimcheck 边界探针。

- **JS 比较器驱动 rho 排序，端到端**——今天就能跨的回调方向：rho 导出的插入
  排序在调用中途经标量 `extern` 调用宿主提供的 JavaScript 比较器 N 次，生成的
  glue 原样传递 JS 函数。web-arrays 套件里用比较器与降序器各驱动同一模块钉死。
  反方向——rho 闭包作为 JS 可调用之物跨出——仍是设计草图（fn 值
  还没有边界类别；诚实的形状是句柄表风格）。

- 九个展示程序让 `examples/` 达到标准库全覆盖——此前零示例的单元每个一个，
  都带验证过的 `// expect:`/`// expect-print:` 头、配双语标题的画廊卡片，以及
  覆盖其导入闭包的 `data-needs` 清单：`54-bits.rho`（按 MSB 与 LSB 两种次序
  打包 3/12/1 位的线协议头，再按位位置读回字段）、`55-bitset.rho`（埃拉托
  色尼筛作存在图：set/count、已分配跨度上的补集、交集裁掉宇宙、`bits()` 按
  升序迭代、结构化 `==`）、`56-checked.rho`（溢出作为值——增长循环在第一个
  `None` 处停下，同一个乘积展示回绕、饱和与裸 `/` 会陷阱的 `MIN / -1` 除法）、
  `57-hex.rho`（编码/解码往返加严格解码器带位置的拒绝）、`58-ini.rho`（解析
  配置、在方案里走查一个值、两种写出器——JSON 文档与规范化 INI——证明不动
  点）、`59-props.rho`（200 次种子抽对的通过性质，加一个失败例子：自定义
  生成器的收缩把用例砍到地板）、`60-test.rho`（一套绿的和一套刻意写坏的，
  钉住失败行格式与退出码法则）、`61-time.rho`（民用日期/纪元日往返、
  `divModBy` 拆规范 Duration、RFC 3339 格式化/解析——全纯函数，不要宿主
  时钟）。

- `examples/62-extern-clock.rho` 是第一个可运行的 extern 展示：它自己声明
  两个 `rho_clock` extern（不导入 std，模块的导入只有这一对外加 WASI），并且
  只钉诚实宿主必然遵守的法则——单调序与非负跨度、越过某个固定时刻的有限
  墙钟读数——从不钉原始读数。测试 harness 同步长出了这能力：示例可以在元
  数据头里声明 `// externs: <命名空间>`，`tools/examples.test.mjs` 在实例化
  之前从宿主侧函数表为每个点名的命名空间绑定实现（`rho_clock` 用
  `performance.now()`/`Date.now()`，与编译器自带的同一对）；没有表的命名空间
  会让测试带着指向表报的错失败，而不是静默的零。画廊的演练场链接数钉随九张
  新卡从 53 挪到 62。

- 两个新的展示程序补齐了 `examples/` 最后的特性覆盖空白：
  `52-function-overloads.rho` 把函数重载讲成独立的主题（先按参数个数、再按
  精确参数类型选出成员，每个成员各自 lowering 成自己的函数，以及当字面量同时
  适配 i32 与 i64 两个成员时用类型后缀点名——旧示例只在 `02` 里顺带一提的那个
  歧义）；`53-simd.rho` 是第一个覆盖 `V128` 与 `std/simd` 的示例（经单元的包装
  函数做 splat，用 `loadF32x4`/`storeF32x4`/`f32x4Mul` 在 `Array[f32]` 上走
  四通道窗口，以及 `f32x4ExtractLane` 的编译期通道字面量——每个操作都是一条
  wasm SIMD 指令）。两者都带验证过的 `// expect:` 头，进入示例画廊并配有双语
  标题，SIMD 卡片声明了 `data-needs="std/simd"`。

- **编译配置档（compile profiles）**——清单里的命名构建配置，以及让特性组合
  保持安全的兼容性矩阵。`rho.toml` 的 `[profiles.<name>]` 表键位与 `[build]`
  相同，另加两个新键（`simd`、`debug`）；`rho build --profile <name>`（`rho
  run`、`rho test`、`rho package` 同样）选中其中一张。优先级是一条链，每层
  覆盖前一层：编译器默认值 < `[build]` < 选中的配置档（只有它明确写出的键）
  < 命令行旗标；不带 `--profile` 时 `[build]` 原样生效，既有清单的构建行为
  一分不变。并非所有组合都能安全地同时打开，矩阵以数据编码（CLI 的
  `profiles.ts` 中的 `FEATURE_MATRIX`），在能被看见的位置拒绝不安全的组合：
  `fixed-memory` 对上显式 `max-pages`——同一张表内（清单自己的法则）或横跨
  `[build]` 与配置档（配置档激活时检查，指名两层）；`--wasmtime` 下的
  `oom = "hook"`（运行方式选择时拒绝）；以及 `simd = false` 对上调用 SIMD
  内建的程序——程序文件与其导入的 std 单元里的每个调用点都以新的定位诊断
  `E0213` 报错。`simd` 开关是编译器的第一个构建特性开关（`EmitOptions.simd`，
  默认开）：固定宽度 SIMD 提案落地于 Chrome/Edge 91、Opera 77、Firefox 89、
  Safari/iOS 16.4、Samsung Internet 16，以及 V8 9.1 运行时 Node 16.4 与
  Deno 1.9，携带 v128 指令的模块在更老的引擎里根本无法加载。
  @play-rho/vite-plugin 把这条部署法则自动映射到项目的 browserslist 上：插件
  未显式配置时，从 vite root 向上找到的 `.browserslistrc` 文件或 package.json
  的 `browserslist` 字段，若其查询可能选中早于 wasm SIMD 的引擎——或插件无法
  证实的查询（用量百分比、无界补集），按保守答案处理——就以 `simd = false`
  编译应用的 `.rho` 导入，并用 INFO 日志点名起决定作用的查询；超出插件常见
  子集（`defaults`、`not dead`、`dead`、带版本目标、`last N versions`、用量、
  同样的规则；诊断普查与两页 spec 钉住 `E0213`。

- **整数位内建与无符号视图**——编解码器与协议缺的位运算地基，以 `i32`/`i64`
  接收者上的方法拼写，与 f32/f64 数学内建完全同型。`rotl(y)`/`rotr(y)` 旋转位
  模式（各一条 `i32.rotl`/`i64.rotl`/`i32.rotr`/`i64.rotr` 指令）；`clz()`/
  `ctz()`/`popcount()` 数前导零、尾部零与置位（各一条指令，按接收者自身宽度
  作答——全零接收者答宽度本身）；`byteswap()` 反转接收者的字节（wasm 没有算
  字节交换的指令，lowering 展开成固定的旋转加掩码对——六条指令，无分支、无
  陷阱）；`udiv(y)`/`urem(y)` 把两个操作数都按无符号位模式做除法与取余（仅在
  零除数时陷阱，带与有符号 `/`、`%` 相同的 file:line:col 陷阱记录——有符号的
  `MIN / -1` 角落在无符号下不存在）；`shr_u(y)` 移入零，即无符号视图 `>>` 目前
  只在 `byte` 上给的那半边。旋转与移位的计数按宽度取模（wasm 法则）：
  `rotl(x, 32)` 是 `x`，`shr_u(x, 33)` 是 `shr_u(x, 1)`，负数计数按其二补余数
  生效——每条方法的 `rho doc --builtins` 文档都写明，新套件逐字节钉住（发出的
  操作码字节、计数取模的边缘、穿过真实引擎的陷阱记录），另加 21 条新
  claimcheck 探针（每条内建每个宽度一条，加取模、零与对合法则）。`std/bits`
  在其上长出无符号序层：`cmpU32`/`cmpU64`（按位模式给 -1/0/1，无符号比较运算
  符落地前的 XOR 偏置仿真）与 `u32Decimal`/`u64Decimal`（经 `udiv`/`urem` 切分
  的完整无符号十进制文本）——std/hash 序言描述手工构造的那两种拼写。静默回绕
  的算术法则不动；`rho doc --builtins` 从编译器自己的表列出两个宽度的全部九条
  方法。

- 语言服务器的编辑器表面完整落地：全文档语义高亮在 VS Code 里真正上色、
  camelCase lint 旁新增两条风格 lint、以及推断类型的 inlay 提示。扩展清单现在
  带着一份 `semanticTokenScopes` 映射，把图例里的每个 token 类型送到语法已在
  用的 TextMate 作用域（`struct` → `entity.name.type.struct`、`enumMember` →
  `constant.language.variant`、`parameter` → `variable.parameter`……），主题用
  同一副嗓子给语义网格和语法上色；映射被钉死为恰好覆盖服务器的图例。语言
  服务器的 lint 声部延续检查器停在 W0202 的警告段：W0204 点名计算出保留值又
  丢弃的表达式语句（`n + n;`、`order.total;`）——语句位置的调用（收缩循环里的
  `a.pop();`）、它们的 `?` 解包和裸常量填充保持安静，这些正是 lint 建立于其上
  的惯用法；W0205 点名两个计算出来的浮点之间的 `==`/`!=`——rho 精确性代码刻意
  写下的比较（`x == 0.0`、`x != x` 的 NaN 探针）保持安静，警告点名 epsilon 而
  不提供修复。两者都经演练场共享的同一份分析以警告发布，从检查器的 `typeOf`
  表在一次轻分配的游走里作答。新的 `textDocument/inlayHint` 能力在每个由检查
  器推断注解的 `let` 后打印 `: T`（已注解、解构与延迟初始化的绑定本就带形状；
  错误类型的初始化器什么也不提示），扩展注册 provider 并声明能力。真编辑器
  冒烟测试新增一段：打开能编译的程序，断言 lint 警告的代码与指向运算符的
  span，按服务器自己的图例解码语义 token 网格，并读出提示；spec/style.md 的
  Enforcement 节陈述这两条法则与 lint 代码的连续分配。

- **`std/case`** — 新单元，覆盖字节转换够不到的那些字母区的 Unicode 简单一对一
  大小写映射：Latin-1 补充区、Latin Extended-A 与 -B、希腊与科普特区、西里尔区
  （源区 U+00A0..U+024F、U+0370..U+03FF、U+0400..U+052F——394 对大写、405 对
  小写，从 µ 到希腊 Mu、ÿ 到 Ÿ、ω 到 Ω、ж 到 Ж）。`case::upper` 与 `case::lower`
  对升序键表做二分查找，目标字符搭在一个按字符索引切片的平行字符串字面量里
  （这是纯 rho 0.1 写出非 Latin-1 字符的唯一办法）；完整映射不是一对一的字符
  （ß 等多字符情形）与区外字符原样通过；İ 的点式映射在表中显式列出。表的
  字面量随单元整体保留（text 的 DCE 预算不受影响——未使用的 text 导入在
  +394B 不变，case 自身 +1988B 已在 DCE 测试中钉住）。

- 集合构造器补齐预分配家族：`Array.new(n)`、`Map.new(n)` 与 `Set.new(n)` 加入
  `Bytes.new(n)`。`Array.new(n)` 是数组版自己的 4 槽起步形态下的 `Bytes.new(n)`
  法则——全新的空数组（rho 没有可填的泛型默认值，长度为 0），其缓冲容纳 n 次
  append 后才进入下一次增长；`Map.new(n)`/`Set.new(n)` 传入容量提示，预置哈希
  表（不小于 n 槽的下一个 2 的幂，绝不低于 plain 形态的 8 槽起点），已知规模的
  表由此跳过翻倍链，而增长法则与条目安放保持 plain 形态原样——处处值恒等，
  凡 plain 形态自身也会到达同一张表的负载，其精确走序也相同。低于起点的计数
  （含 0 与负数）收紧到 plain 形态。100 万个 i32 的构建 1.19-1.26x（同进程
  临时值，静默重测欠着），f64 到 1.30-1.57x，20 万次 push 的数组 46 页降到
  18 页。26 个边界测试，3 个探针加入 claimcheck（RED=0）。

- `std/text` — ASCII 之外字节范围那一半的大小写映射：`toUpper`/`toLower` 现在
  也按一差值路径映射 LATIN-1 带音符字母（à..þ 到 À..Þ 并往返，乘号与除号除外
  ——两向移动都留在字节转换能命名结果的字节范围内，因此映射不花任何表、
  不花任何保留字节：单元的未用导入 DCE 体积不变）。其余保持已文档化的原样
  通过（µ、ß、希腊、西里尔——需要它们的调用者选择加入 `std/case`）。
  text_api 驱动钉住 Latin-1 各行，case 套件把 256 个字节码位对照字节范围
  法则全网格检验。

- `std/inflate` — DEFLATE 的编码那一半。`deflateRaw` 跑一遍贪心 LZ77（哈希链、
  32 KiB 窗口、3 字节下限、128 步链上限、258 字节上限），对得到的符号流给出
  stored、固定 Huffman 与动态 Huffman 三种编码中最小的一种（平局先 stored，
  再 fixed，再 dynamic）；`deflateFixedRaw`/`deflateDynamicRaw` 各自钉住单条
  路径；`zlibCompress`/`gzipCompress` 用 RFC 1950/1952 信封与校验值包装赢家
  （MTIME 0、OS 255——输出是输入的纯函数）。动态块的两张表是经典的
  Huffman 长度受限完备码，以块自身的频率构建并用重标-重建限长器约束。
  差分检验以 Node zlib 为解码谕示：22 个规模类 × 2 个语料，加上窗口边界。

- `std/image` — `encodePng` 现在输出真正的压缩：IDAT 的 zlib 流是单元自己的
  LZ77/Huffman DEFLATE，不再是 stored 块（512x512 缩放光栅的 PNG 从 787 KB
  降到 380 KB，fixture PNG 从 144 到 143 字节），JS 交叉检验从字节精确的
  stored 孪生换成 Node 的 zlib 把真实 IDAT 膨胀回孪生预测的过滤光栅加
  Adler-32 尾。

- `std/random` — 均匀核心之上的分布：`nextGaussPair` 与 `nextGauss`（Marsaglia
  极法，用 std/math 正确舍入的 sqrt 与 msun 的 ln）、`nextExponential`（逆 CDF
  -ln(1 - u)，恒为正）、`nextBernoulli`（比较法则：p <= 0 为假、p >= 1 为真、
  NaN 为假、恰好抽一次），以及 `shuffle`（对副本做 Fisher-Yates——输入数组
  不动——经 `nextIntIn` 让 n! 个排列恰为等概率）。测试驱动与已发表算法的
  BigInt 孪生做差分（splitmix64 播种、xoshiro256**、Lemire 拒绝、Fisher-Yates）：
  shuffle 的排列位精确，浮点分布在 2 ulp 之内。

- 示例 `48-compress.rho`（一段日志语料三种压法，体积法则与往返一趟走完）与
  `49-case-map.rho`（一句混排文字穿过两层大小写），都带着完整导入闭包接进
  站点画廊。

- 语言服务器补全 extern 特性的命名空间，并为无类型接收者给出最佳猜测。在
  extern 声明的模块字符串内——该特性的命名空间段（并无 `ns::` 形式）——补全
  会列出文档 extern 已在使用的 wasm 导入模块（去重，每一项点名绑定它的那些
  extern，落在声明rank）；prose 守卫只放行这一个字符串位置，其余字面量保持
  静默。当点号位置的接收者检查器无法定型、却与恰好一个已声明类型的名字不区分
  大小写地吻合时，补全给出该类型的成员（唯一值得做的那个“你是想用这个类型吗”
  猜测）；其余接收者保持已钉住的通用列表答案。extern 的悬停——声明处与调用处
  ——携带宿主提供的标记，点名它导入的 `(module, field)` 对与
  `rho run --extern ns=shim.mjs` 绑定，调用处补全的声明 rank 也已钉住。
  LSP 套件 347 -> 354。

- 语言服务器的插入与命名面板闭合编辑器缺口：类型位置补全的泛型类型现在
  以完整括号形式到达——`Array[${1:T}]$0`、`Map[${1:K}, ${2:V}]$0`，泛型
  用户结构体带着自己声明的形参名骑在模板里——光标依次走过参数孔，因为
  注解里的裸 `Array` 还不是类型，而 rho 没有调用点类型实参可以事后修补
  （值位置保留 `Array.new()` 与结构体字面量的糖）。命名法则的 camelCase
  一半有了自己的 lint——服务器的 W0203：声明的函数、方法、形参或局部
  绑定名字以大写开头（`fn Double`、`let Total`）——检查器 W0201 不覆盖
  的形状——每条声明警告一次，消息里带着建议拼写，重命名快速修复把整个
  文件应用成可编译的程序（单字母名字、`self` 与丢弃用的 `_` 允许；
  下划线形状与 PascalCase 类型法则仍归 W0201，没有任何声明被重复报告）。
  impl 块动作与快速修复面板由冒烟测试装置在真实 VS Code 里端到端验证
  （implement 动作落桩、重命名落地、程序干净编译）。spec/style.md 增补
  执行句与诊断码分配：按阶段分段、每族只追加、不留空洞、普查测试。
  LSP 套件 354 -> 379。

- **std/regex：线性时间的正则表达式** — 标准库新增一个用纯 rho 写成的正则
  引擎：模式编译为汤普森 NFA，匹配按输入字节模拟活跃状态集（Pike VM，带
  世代戳的草稿区复用），因此匹配时间永远是 O(模式 × 输入)——引擎不可能
  回溯，而一切需要回溯的构造都在编译期以指明位置的 `RegexErr` 诊断拒绝，
  每条都点明法则：反向引用 `\1`..`\9`、环视 `(?=`/`(?!`/`(?<=`/`(?<!`、
  词边界 `\b`/`\B`、十六进制转义 `\x`/`\u`、命名分组、内联标志。字符类、
  锚、贪婪与懒惰重复、`\f \v \a \0` 控制转义（此前只编译过、从未运行过——
  顺序敏感的布尔向量补上了这一课），以及 split 保留尾部空串的法则（有文档
  记载，与 JS 的 `String.split` 不同），全部由 50 向量的驱动程序对照宿主
  RegExp 预言机逐条钉死。线性时间的主张带着实测：杀手模式 `(a+)+$` 扫描
  30 个 `a` 加 `b` 约 23 微秒（正确地答出“不匹配”），`findAll` 扫 10,000
  字符约 11.8 毫秒；套件以宽松上界钉住杀手恒为 false、编译依旧便宜（约
  20 微秒）。该单元以 1.0.0 加入版本表第 37 行（spec/versions.md 的计数
  同步移动），示例 66 用它过滤日志行，四条 claimcheck 探针钉住整条管线
  无泄漏，网站的 37 个单元页面同步收录。

- **CLI 开发者体验一轮** — `rho test` 新增 `--filter <name>`（可重复、
  OR 语义、统计行带“N filtered out”、无匹配时以具名错误退出 1——打错
  字永远造不出空绿的假通过）和 `-q`（安静：只留裁定行，全过时什么都不
  打）。`rho fmt` 新增 `--diff`（输出“若格式化会改成什么样”的统一 diff，
  文件不动、退出 1），并接受 `--check --diff` 组合——diff 走 stderr、
  裁定与汇总走 stdout、不写任何文件——且 diff 可精确重放（以实际 apply
  钉死）。`rho check` 不再在第一个错误后闭嘴：每个文件的诊断全部打印
  （根文件先于导入），随后以逐文件统计收尾（`4 errors in 2 files:` 加
  各文件计数）；`--diagnostics json` 让 stdout 保持纯 JSON 数组、统计
  抑制。`rho new <dir>` 脚手架出一个开箱可跑的最小项目——清单、README、
  主程序、冒烟测试、.gitignore——并验证 run、test、check、fmt --check、
  build、package 开箱全绿。cli 套件 356 → 385。

- 死代码与遗留审计的定案之轮——每一处删除都带着证据，且没有让任何套件
  变红。parser 里集合路径的防御臂删除：字面量扫描只可能对深度 0 的逗号
  承诺一个集合，若扫描说谎，回退路径现在会大声失败而不是答出一张空表
  （路由电池钉住每个承诺与拒绝的形状；模糊器的集合字面量走同一语法）。
  wasm 扫描器的 `v128.const`/`i8x16.shuffle` 跳过臂删除：发射器的整个
  0xFD 词表被枚举，并在最大 SIMD 面积发射出的函数体上扫过——两个操作码
  从不出现，独立解码器仍认识这两种形状以便指认违例，同一注释里过期的
  lane 形式钉数对照操作码表更正为 27..34 → 21..34。七个孤儿桶导出离开
  编译器的 index（每个都以词边界 grep 证明在定义模块之外无消费者，每个
  都仍在自家模块导出供内部调用；九个 grep 假孤儿经复查保留）。有意保留、
  各带证明：发射器 `binOpOpcode` 的 default 臂（编译期陷阱本就是响亮的
  失败方式；回退矩阵双向钉死）与 CLI 的无 rho_abi 分支（在 CLI 自产输出
  上不可达，已就最空模块钉死；它们实现的是外来字节契约）。一切源码中的
  TODO/FIXME/XXX/HACK 标记清零——todo.md 的行是唯一合法住所——README
  过期的逐单元行数也逐行对照 `wc -l` 复核（math 与 bits 已漂移）。

- **演练场甩掉杂乱** — 页面底部的帮助说明整块删除（什么都不替换——页面
  里那些反复自我解释的冗余提示文字就此消失），编辑器则接手原本属于工具栏
  按钮的操作：右键上下文菜单（格式化、重命名——菜单建在光标处，对着某个
  标识符右键就是瞄准它）和悬停在编辑区右上角的悬浮工具条（格式化、运行；
  空闲时隐藏，不占用 Tab 焦点）。重命名只留 F2 快捷键与右键菜单——按钮
  已删；运行按钮全页只剩一个（导出面板的每行按钮改标为“调用”——它们
  带参数调用单个导出，不是运行程序）；示例选择器移到文件列表上方，成为
  一行带标签的选择器（实测桌面端选择器 y=83 < 文件列表 y=158，手机端
  69 < 144）；动作条收缩为 运行 + 下载 .wasm；快捷键提示归位于菜单的
  kbd 提示与工具提示。以 22 项活 DOM 检查对照构建产物验证（帮助块计数
  0、运行按钮 == 1、F2 重命名端到端观察到、悬浮格式化真实重排了代码）
  加上重写的布局钉数；中文文案逐项镜像（含导出面板的“调用”标签）。

- **优化器学会完整常量行程展开——fir 反超 Rust 参照** — 行程数为编译期
  常数的计数循环（经祖先链证明先于循环的一次性写入局部上界，或内联
  字面量）被改写为直线式循环体副本：每个行程值一份计数器常量加一份
  循环体副本，每份副本配全新临时变量，最后一次写入精确的退出值。护栏
  保持克制（行程 2..64、循环体 ≤ 512 条 IR 指令、每函数至多展开 8 处），
  运行期上界仍走既有的 2x 重写。叠加两项：下标解析为一次性写入常量的
  元素访问点把整个地址折进 memarg 偏移（带检查的访问点为检查与陷阱
  记录保留下标；负数与超限折叠拒绝）；骑在字槽上的 f32 位直接发射
  `f32.load`/`f32.store`，取代再解释加访问的成对指令。fir 内核实测
  27.76 毫秒 → **12.6 毫秒**（rho/rust 1.23 → **0.59**），校验和逐位
  一致；工作途中掉出两个真 bug：IR 行走的路径恢复哨兵在子帧之后入栈，
  于是最先弹出，任何嵌套循环被访问前祖先路径就被截空——完整展开因此
  对每个嵌套循环静默退化为 2x 路径（栈序法则就写在生效之处，白盒
  IR 形状钉子保证嵌套常量行程循环再次退化时立刻报红——单看运行输出
  分辨不出两条路径）；值结构新增的 `groupInit`/`groupGet`/
  `groupSet` 形状未被展开器的克隆重映射，骑在成员槽上的计数器在第
  2..n 份副本里未经替换地幸存。基准记录如实改写落地事实：fir 字节
  4953 → 6787（直线式 32 抽头 MAC 的保留代价——性能优先，不抠字节），
  fir 墙钟带负载注记（静音机重测仍欠）。

- **std 参考页成为真正的文档** — 每个单元页（`/std/<unit>`，一单元一页，
  仍然 100% 由真实的 `rho doc` 管道生成）如今渲染每个 pub 函数带源码参数
  名与结果类型的真实签名（经站点词法驱动的高亮器上色），文档注释成为真正
  的渲染（反引号代码跨度变成 `<code>`，段落分隔保留而非压平），每个单元
  的版本号从版本表钉住的 `// version:` 行解析——在页头与每张索引卡上
  呈现。深链接落地：每条签名旁的逐项 `#` 锚点、两级粘性目录（小节，然后
  每个函数/类型/impl 一条链接；手机上是条带）、锚点精准落位（已验证
  `/std/sort/#fn-sortBy` 滚动到位）；impl 锚点 id 由名字派生，而非位置。
  搜索索引为每个被记载的项各添一条（503 个函数、58 个类型、2 个 impl）。
  索引页把单元卡片分进 7 个双语标注的小节，未归类的单元落入末尾的 More
  组——新单元无需动表即可就位。文案变得诚实：过期的拼字计数从导语里
  死掉——卡片就是计数，新单元再也不会让导语过期（37 活在卡片与版本表
  里）；导语删减，中文镜像同步。以 78 项数值 DOM 检查对构建产物验证
  （全部单元页共 503 个函数、每条目录链接可解析、std 页 `<main>` 中零
  GitHub/站外链接）。

- 文档拿到 profiles 一轮与列表项普查——指南里构建 profile 一节的每条主张都对照
  代码并经真实 CLI 验证（优先级链现场证明，含旗标压过 profile 里写明的键；
  跨层 fixed-memory × max-pages 拒绝；`--profile compat` 对每个 SIMD 调用点报
  E0213、含导入的 std 单元；vite 插件对 browserslist 的优先顺序），并修复
  `rho build --help` 里两处真实不符：build-options 段列出 `[build]` 的键时漏了
  `simd` 与 `debug`（两者都解析；现场 `[build] simd = false / debug = true`
  构建成功）；profiles 段声称 profile 携带"与 [build] 相同的键外加 simd 与
  debug"——实际就是同样的 9 个键，已更正。README 新增 Build profiles 一节
  （可运行的示例、优先级链、拒绝表、引擎门槛、browserslist 自动配置）。文案
  普查扩展到实心列表项（上一轮只盯段落）：8 个超长块沿既有接缝拆成 17 个
  兄弟项，事实一条不丢，中文镜像逐句同步——含 d.ts 文档里那条 199 词的 `--dts`
  项（现 70 + 67 + 62）；spec 页结束时超过 90 词的段落与实心列表项双双清零。

- **用 rho 写成：LaTeX 数学排版引擎——大项目的实证，附诚实的易用性调查** —
  `showcase/mathpaper/` 共 2,477 行纯 rho：解析 LaTeX 数学子集，在度量驱动的
  盒模型上排版，渲染描边路径 SVG。字形集（52 个拉丁字符的正体 + 剪切斜体孪生、
  10 个数字、21 个希腊字母、19 个运算符/括号）由线段、弧、贝塞尔与 Catmull-Rom
  样条构成，度量从笔画本身推导、绝不查表；解析器对每个畸形输入在定位偏移处
  拒绝；排版法则数值化钉死（分数高 = numH + denH + ruleT + 2·pad 精确成立，
  上标基线 = 主体上升高，TeX 类间距表带二元降级，`a=-b` 读作“= 作用到 (-b)”），
  发射器的固定两位小数格式化让黄金 `E = mc^2` SVG 跨编译逐字节稳定——从不使用
  `<text>`。着陆页新增展示区，经真实管线在构建期渲染六个公式（构建期对漂移
  直接失败；一条站点钉子在测试期重跑排版器，要求卡片与新鲜渲染逐字节一致），
  `currentColor` 双主题适配，中英双语。**调查才是这道门槛真正要的交付物**——
  8 条按优先级排序、带 file:line 证据的发现：格式化器把 `'\0'` 印成
  裸 NUL 字节（fmt∘fmt 幂等所以模糊器看不见；mathpaper 自己的源码在一次 fmt 中长出
  了 NUL）、`return` 不能当 match 臂的体、没有发散型循环（`loop` 会被解析成
  标识符；`while true` 还欠一条不可达的尾部 return——mathpaper 改写成尾递归）、没有
  顶层常量（16 个零参函数顶替 16 个常量，与 `math::pi()` 撞的是同一堵墙）、
  单行 `if` 表达式在任何宽度下都活不过格式化器、类型上的 `pub` 按位置有三种
  含义、std/text 的字符谓词收 `i32` 而非 `char`、std/fmt 离发射器要的定小数
  `-0` 吸收格式化只差一步。正面记录同样在案：`?` + `mapErr` 让解析器保持扁平、
  结构体更新与 `let mut` 字段写入都扛起了自己的份量、2,477 行全程默认格式化
  干净。三条 claimcheck 探针（管线法则、黄金字节、站点公式）全部无泄漏；
  tools 501/0、showcase 6/0、site 117/117。

- **欠着的墙钟重测如实补上——fir 的胜利得到确认** — 每个内核都由真实基准
  重测（5 取最好，24 个校验和字段逐位一致，逐内核负载注记入库；< 1.5 的
  静音窗口始终没来，运行条目如实写下当时的负载 10.4–10.8）。要紧的裁定：
  fir 的 12.6 毫秒在第三个独立负载区间**精确复现**——5 取最好能抓到安静的
  微窗口，所以短内核精确复现，而秒级内核在双侧同时膨胀 5–15%、比值稳定——
  自常量行程展开起 **fir 跑在 Rust 的 0.57 倍**，presize 落地后 fnv 为 0.66
  倍；四个内核全部满足 1.5 倍法则，发布门禁的 perf-record 一节经实跑验证
  PASS。新跑还纠正了三处过期记录：fir 条目曾被部分手工合并
  （首调 49.66 → 13.39、页数 685 → 257、外来实现腿现记录落地实况）；fnv
  条目完全早于 presize 落地（字节 4,508 → 4,788、页数 45 → 17、负载 10 之
  下仍 1.43 毫秒）；已提交的 `lab/rust/prebuilt/lab-kernels.wasm` 相对已
  提交的 lib.rs 已过期——自称只在本地使用、不入库的剖析导出其实随提交
  上车了（mtime 守卫在检出后抓不到这类漂移；已刷新，与全新构建逐字节
  一致）。spec/release-gates.md 的就绪文案现在跟着记录走，不再说 fir
  "越界"。继续欠着、明说出来：mandel/luma 绝对墙钟的真正静音机重跑。

- 演练场的媒体视图。一次运行捕获到的 stdout 若以 PPM（P6）或 PGM（P5）头开始，
  就在 canvas 上渲染成一幅图——头按规范解析（记号间允许空白与注释、任意
  maxval、8 位与 16 位样本），光栅在客户端重建为 RGBA——以 RIFF/WAVE 头开始的
  运行则得到一个字节之上的原生音频播放器。检测只看输出格式本身，绝不针对某个
  示例；其余输出、或魔法字节之后损坏的头，都静默地回到纯文本视图。rho 程序写
  出二进制的字节通路是 `byte as char` 转换，页面的 UTF-8 解码会将其 Latin-1 字符
  一一交回；超过 1600 万像素的图片在解析期就做降采样（完整缓冲从不出现），并在
  说明文字里注明。画廊示例 46-picture-ppm 会打印一幅；站点浏览器测试端到端地
  驱动一幅高字节 PPM（像素级精确回读）与一段 `std/wav` 声音。这条循环的 stdin
  半边：程序输入条旁的 **Load file**（或把文件拖到输入条上）把访客自己的图片或
  音频文件经 stdin 送进程序——以 base64 文本承载、每 76 列折行，因为 rho 0.1 的
  stdin 是一条文本法则（`readLine()` 会剥掉 CRLF 对里的回车符，也无法区分空行与
  输入结束，原始字节活不下来）——程序再用 `std/base64` 把这些行解码回来。输入条
  的模式提示写明当前生效的是哪一半（键入的文本，或已载文件的名称、大小与
  magic-byte 类型——嗅探只是显示提示，字节是什么由程序自己说了算）；超过 2 MiB
  上限的文件拒绝载入并在状态行说明原因，Clear 把 stdin 还给文本框。画廊示例
  50-image-from-stdin（PNG 或二进制 PPM 经 `std/image` 解码、转灰度、产出 canvas
  所渲染的 PPM）与 51-audio-from-stdin（WAV 经 `std/wav` 读取、`std/audio` 的增益
  减半、重新编码给播放器）把循环闭合。传输层的测试让 0x00..0xFF 的每个字节值都
  走一遍 `std/base64` 并以 CRC-32 钉死，证明 0x80..0xFF 的字节穿过 worker 边界
  完好无损；浏览器测试端到端地把载入的 PNG 驱动上 canvas、把载入的 WAV 驱动进
  播放器。

- **主机时钟，以及架在它上面的基准 harness** — rho 程序终于能读到时间。`std/clock`
  就是 `std/time` 头注释许诺的那个单元：两个 extern 落在新的 `rho_clock` 命名空间
  下——`monotonicMs` 与 `wallEpochMs`，都是 f64 毫秒（单调钟来自进程级、无意义的
  起点，墙钟来自 Unix 纪元）——包装成有类型的值：`Instant`（`now`、`atMs`、带精确
  f64 反对称法则的 `betweenMs`/`sinceMs`/`since`）、`epochMs`/`epochSeconds`
  （向下取整的秒，2^53 之内精确）、`toDuration` 转入 std/time 的规范 `Duration`，
  以及经 std/time 格式化器打点的 `nowRfc3339`/`epochRfc3339`（纪元边界处秒向下
  取整，小数部分非零才出现）。`std/bench` 在这个读数上搭出 harness：
  `bench(name, iters, body)` 把闭包跑五批（`benchBatches` 可指定批数，低于 1 的
  批数收紧为 1），每批用一对单调读数计时，给出 `minMs`/`medianMs`（下中位数）/
  `totalMs`，外加 `nsPerOpMin`/`nsPerOpMedian` 与一行式 `summarize`——只做测量，
  从不断言耗时。宿主成对供数：`rho run` 默认携带内置 `rho_clock` 组
  （`performance.now()`/`Date.now()`，与浏览器共用同一定义），站点运行路径合并
  同一组，`--extern rho_clock=<module>` 整组替换；不带该组的模块保持空导入，
  在裸 wasmtime 与 node:wasi 上原样运行，而被时钟模块拖住的它们会点名缺失的
  导入（`rho test` 同样拒绝）。非时钟模块的纯净性由探针逐腿钉住
  （wasi-interop 63/63）。

- **SIMD** — 语言的第一个向量能力。新的基本类型 `V128`（与 `f64` 一样的
  纯 16 字节值，从不住在堆上）打通整条流水线：splat 构造器、f32x4 算术族
  （add/sub/mul/div/min/max/abs/neg/sqrt，遵循 wasm 的零/NaN 法则）、
  i32x4 add/sub/mul 与对 lane 视而不见的 and/or/xor、带编译期字面量 lane
  的 `f32x4ExtractLane`/`f32x4ReplaceLane`，以及 `Array[f32]`、
  `Array[i32]` 与 `Bytes` 上的 4-lane 窗口加载/存储（外加给编译器无法
  证明边界的热循环准备的 `+Unchecked` 拼写）。每个操作都降级为一条 wasm
  指令——零运行时调用——而一切堆上或 JS 边界的摆放（容器、结构体字段、
  枚举载荷、extern/导出签名、打印）都在编译期被指名道姓地拒绝。宿主在
  instantiate 之前做特性探测（`RhoSimdUnsupported` 在缺少 v128 的引擎上
  指名自己）。`std/simd` 单元把全部 28 个操作包装成全序的单行函数；一次
  现场 provisional A/B（同进程、机器有争用）让 FIR tap 循环经 Unchecked
  窗口比其标量孪生快 3.2–3.4 倍，标量孪生的校验和经 oracle 验证，
  重结合的浮点顺序单独钉住。四个泄漏/陷阱探针钉住值类型法则，同一份
  v128 字节在 `rho run` 与 `rho run --wasmtime`（wasmtime 40）下逐位
  相同地运行。

- `std/nn` — 神经网络单元的训练半边。损失函数与各自的梯度配对
  （`mseGrad`、采用行稳定 log-sum-exp 形式且端点恰为 0 / ln 2 / 2000 的
  `softmaxCrossEntropy`，外加 `softmaxCrossEntropyGrad`），反向原语与
  正向算术一一对应（`denseBackward` 同时回答 dW、db 与 dX；
  `conv2dBackward` 回答转置-相关核梯度以及所述 full-convolution 填充
  法则下的输入梯度；`maxpool2x2Backward` 把每个窗口的梯度路由到其最大值
  的首索引位置），优化器像 `std/random` 的流那样以值携带状态
  （`sgdStep`、`sgdMomentumStep`、带偏差修正矩且 epsilon 在平方根之外的
  `adamStep`；`BadParams` 错误类覆盖超出定义域的超参数）。`trainLoop`
  运行一个全批量 epoch 闭包并回答损失轨迹的端点。每个操作都分配全新的
  输出，从不触碰其实参；驱动程序（`std/tests/nn_train.rho`）用两种方式
  验证每个梯度——朴素的参考孪生与钉住损失的有限差分——并以损失轨迹、
  预测与重放为凭，把种子化的 XOR MLP 从 `heInit` 训练到收敛。画廊示例
  45-nn-train 以 800 个 epoch 驱动同一过程。

- `std/audio` — 架在 `std/wav` 与 `std/dsp` 之上的音频处理层，一个单元，
  零重复的解析或变换。`Clip` 携带 [-1, 1] 区间内的交错 f32 采样以及
  速率与声道数；`mix`/`mixInto` 按所述裁剪法则求和，`toMono`/`toStereo`/
  `interleave`/`deinterleave` 重构声道，`applyGain`/`normalize` 塑形
  电平，`fadeIn`/`fadeOut`（线性与指数，端点精确）与 `applyAdsr` 塑形
  包络，`rms`/`dbfs`/`peak` 计量，`resample` 是带所述质量法则的线性
  插值，`sine`/`square`/`saw`/`triangle` 生成绝对索引（相位稳定）的
  音调，`echo`（四个收敛的反馈 tap，长度法则是输入加四条延迟长度尾巴）
  与 `softClip`（tanh）做处理，`fromWav`/`toWav`/`toWavSamples` 桥接到
  i32 lane，`spectrum` 乘骑 dsp 的 FFT。每个函数都回答 `AudioErr`
  （EmptyBuffer、RateMismatch、BadParams，按此声明顺序）且从不 panic；
  驱动程序钉住精确的淡入淡出端点、手算的 2:1 重采样、对 2 的幂的回声
  冲激，以及每条错误路径。画廊示例 44-audio-chain 发出音调、淡入淡出、
  回声、归一化并以 dBFS 读回电平。

- 值映射表的复合边界单元（rho_abi v5：VALUE 编码长出了递归的形状记录，
  因此格式版本前移；前版本位的模块依旧被指名拒绝，报
  `RhoAbiMismatch`）。结构体以普通 JS 对象逐字段跨越，嵌套包括在内；
  枚举在无载荷时以变体名字符串跨越，有载荷时以 `{ tag, f0, ... }` 对象
  跨越；`Option[T]` 以 `T | null`；`Result[T, E]` 以 Ok 值或抛出的携带
  转换后 Err 载荷的 `RhoError` 跨越（参数的 Err 分支把错误类交还）。
  携带复合类型的导出携带 `rho_abi_alloc_obj(size, tag)`；该节记录每个
  形状（名字、尺寸、类型标签、字段与变体及其绝对偏移），胶水递归验证
  每个实参——错误的调用是指名参数与字段路径的 TypeError，绝不是陷阱——
  而生成的 .d.ts 写出在 `tsc --strict` 下无 `any` 即可编译的接口、可
  辨别联合、`| null` 与 `@throws` 文档。嵌套 Result 与
  `Option[Option[T]]` 仍在边界之外（分支会冲突）；extern 保持平坦的
  标量/缓冲集合。每单元的往返测试驱动原始协议与胶水；demo/interop/js-caller
  在 strict 之下端到端演练这些单元。

- `std/nn` — 行主序 f32 矩阵上的神经网络算子，与媒体单元并列的算力
  故事。matmul 以缓存友好的 i-k-j 顺序（外加逐位相同的分块孪生）、
  转置、逐元素族、sigmoid、tanh 与行稳定 softmax（减去最大值的做法让
  1000 与 -1000 的 logits 保持有限）、argmax/sum/mean/mse、乘积求和之后
  加偏置的 dense 层、valid 与 same 填充的 k x k conv2d（ML 惯例的不翻转
  核）与 2x2 最大池，以及经 std/random 的状态传递流的种子化 xavier/he
  初始化。每个可失败的调用都回答 `Result[_, NnErr]`
  （ShapeMismatch/Empty/BadKernel），每个操作分配全新输出，差分驱动把
  matmul、conv2d 及其余逐位精确地钉在测试自身写下的朴素参考上——三个
  claimcheck 探针以零泄漏驱动它。画廊的 43-mlp-xor 用训练风格的饱和
  权重跑一个双 sigmoid MLP 的前向传播，并对全部四个输入回答 XOR。

- `std/dsp` 与 `std/video` — 纯 rho 的媒体分析，与 wav、image 单元
  并列。`std/dsp` 是 Array[f64] 上的音频信号处理：迭代式基 2
  Cooley-Tukey FFT 及其逆（两条并行的 re/im 数组，原位变换，非 2 的幂
  长度或 re/im 不匹配在任何元素被触碰之前即被回答）、对称 Hann 窗、
  幅度谱、直接 O(n*m) 卷积，以及以文档载明的 a0 归一化系数形式给出的
  RBJ 音频 EQ 手册低通与高通 biquad（截止严格在 (0, Fs/2) 内、q 为正、
  direct form I 且初始状态为零）。`std/video` 为其接受的子集上的分析
  解码 y4m 原始视频容器——C420、C420mpeg2 与 Cmono，恰好一个 F 帧率，
  接受 I 与 A，跳过 X 扩展，其他一切都是在任何解码之前即回答的带位置
  `Y4mErr`——并逐帧拷贝 Y/U/V 平面，计算每平面平均亮度，把运动得分
  作为相邻帧对平均绝对亮度差。两个驱动都经真实流水线钉住每一条 stdout
  行（dsp 套件：峰值恰在第 64 bin 的以 bin 为中心的正弦及其镜像、
  Parseval 恒等式、fft->ifft 往返、对朴素双重循环的卷积、biquad 的
  冲激与频率响应合理性；video 套件在驱动里合成每一段 y4m 字节——没有
  二进制 fixture——并钉住平面、移动条纹分析数字与每条错误路径），
  claimcheck 探针以零泄漏驱动两个驱动。两个画廊示例展示它们：
  41-audio-spectrum（写一段 wav 并解码回来、加窗、变换，其音调落在
  第 32 bin）与 42-video-motion（逐字节构建的三帧 y4m 片段，每帧平均
  亮度 43.375，运动得分 54.75）。

- 一等 std 导入，以及普遍的无扩展名导入。工具链的标准库是一个名为
  `std` 的普通依赖：每个宿主（CLI、语言服务器、playground、网站）注册
  一个根为所装包自带的 std 目录的内建依赖 `std`，因此
  `import "std/json";` 以 `geom/vec.rho` 路由进清单依赖的同一方式在那里
  解析——而项目自己的 rho.toml 里显式的 `[dependencies] std = …` 仍然
  可以用内嵌副本覆盖它。导入现在不带扩展名：候选是导入文件所在目录，
  然后是所指依赖的根，每个位置先试精确路径，再试补上 `.rho` 的路径——
  `import "std/json";` 与 `import "std/json.rho";` 命名同一个文件，
  多个候选回答的导入是点名每个回答的 E0212，而 E0211 点名候选法则尝试
  过什么。编译器本身没有任何 std 特有代码：路由与任何依赖一样是同一条
  首段法则。CLI 把 std 单元随 dist 输出一起发布（pack 测试把两个真实
  tarball 安装进隔离前缀并在路径上没有仓库的情况下运行安装后的
  `import "std/json";` 程序），LSP 复用 CLI 的助手使编辑器与构建以
  相同方式解析，示例、README 代码块与 `rho init` 脚手架使用新拼法。

- 网站 playground 抓取访客自己的导入所指名的 std 单元。此前只有打开的
  示例（或文档卡片）会加载其导入所需的单元；访客自己输入的程序即使
  引用库中存在的单元也会得到未解析导入。Run 与击键检查现在先运行一个
  prepare 步骤：扫描每个标签页中的 std 拼法导入，每个缺失单元（以及
  传递地，它导入的单元）经共享的 std-unit 映射加载进项目的文件映射，
  被抓取的单元加入标签条，编译——一旦源码声明导入就总是走项目路径——
  解析它们。构建把每个单元都发布在网站资产旁，而不只是页面卡片点名的
  那些。加载失败的单元在其导入语句上方给出可读的错误行（编译器自己的
  未解析导入行就在旁边），绝不是崩溃；抓取缓存让重复的击键检查零成本。

- 集合字面量：`[a, b, ...]` 构造 `Array[T]`，`{k: v, ...}` 构造
  `Map[K, V]`，`{a, b, ...}` 构造 `Set[T]`，适用于一切表达式位置
  （实参、返回值、右侧、`if` 条件——前导的 `[` 不能开启任何其他表达式，
  因此从无歧义）。元素类型在写有期望处来自上下文，否则来自第一个
  元素；其余必须与之匹配（没有异构回退）。`{}` 是空映射（有期望时取
  那个 `Map[K, V]`）；空集合是 `Set.new()`，单元素集合保留尾逗号
  （`{ x, }`）使花括号不可能被读作块。引领语句的 `{` 保持块的含义——
  语句、标签与尾表达式——match 分支体的花括号也仍是块
  （`None => {}` 不变）。降级恰好是内建调用序列（`array_new` + `push`、
  `map_new` + `set`、`set_new` + `add`，按书写顺序每元素一次），因此
  字面量乘骑与其所代表的调用相同的引用计数纪律——编译出的插入逻辑与
  等价的内建序列逐字节相同，每个字面量形状的程序结束时存活对象为零。

- 内建集合类型名上的构造器语法糖：`Array.new()`、`Map.new()`、
  `Set.new()` 与 `Bytes.new()` 解析到与裸拼法相同的零参内建
  （`array_new()` 等，它们仍然有效）。元素/键/值类型来自上下文的期望
  类型，默认值与裸内建回退的 `i32` 默认一致——rho 没有调用点类型实参，
  因此没有 turbofish 形式；给绑定加注解，或让参数位置携带类型。糖只在
  接收者没有命名局部时生效：遮蔽类型名的变量保持自己的含义。

- 延迟初始化：`let x: T;` 声明一个没有值的绑定。第一条普通赋值完成
  初始化——在非 `mut` 绑定上恰好一次（第二次就是普通的不可变错误），
  在 `let mut` 绑定上任意多次——而它之前的一切读取在标准保守式确定
  赋值规则下都是编译错误：一个 `if` 分支里的赋值不会让绑定在汇合点
  处于已赋值状态除非两个分支都赋值它，循环体的赋值从不出循环，复合
  赋值是一次读取（不是初始化），在赋值之前把绑定捕获进闭包是同一种
  使用错误。未赋值即不可读意味着空槽永远不会流入 RC 路径，作用域退出
  释放在从未赋值的情形下是健全的（释放 null 是无操作）。注解是必需的，
  且只有简单的命名绑定可以延迟——解构模式被以规则点名拒绝。

- `Bytes.new(n)` 预分配：一个长度为 0、数据区按 `n` 字节定尺寸的新
  缓冲，接下来 `n` 次追加从不重新分配（增长仍翻倍，只是从 `n` 起）。
  低于裸形式 8 字节起步容量的计数——包括零与负数——收敛到同一个起步
  容量，因此增长与 free-list 行为与 `bytes_new()` 完全一致。预留体现在
  峰值内存上，不在任何 rho 可见的表面上（由 memory-pages 探针钉住）。

- Bytes 元素写：`b.set(i, v)` 与自由形式 `bytes_set(b, i, v)`（连同
  `b[i] = v` 语法糖及其复合形式）原位覆盖缓冲的一个字节——与每次访问
  一样做边界检查，以整个 `b[i]` 表达式作为陷阱记录位置，只存值的低
  八位，与 `push` 写入的是同一种存储（复合形式在字节边界处回绕）。这次
  写乘骑读取已有的完全相同的元素访问机制：在每个调用点内联、可提升、
  可强度削减，并在范围证明成立处改名为其 `_unchecked` 孪生。对表已持有
  的键做 Map `set` 现在是文档载明的法则，而不是偶然行为：条目原位更新
  ——槽位保留其键及其在迭代顺序中的位置，被替换的值恰好释放一次，而
  更新之前取出的对保持旧值可读。

- Bytes 的逃生舱与 Array 的完全对称：`b.setUnchecked(i, v)` 加入
  `b.getUnchecked(i)`，作为范围分析自行产出的无检查写的显式拼法——
  与 `b.set(i, v)` 相同的形状与相同的值法则（i32 只存低八位，`byte`
  乘掩码），不发射检查，越界在沙箱内未定义，文档与 Array 对的契约同样
  载明。无检查存储为其整个循环拒绝循环不变头提升，与 Array 拼法一样，
  语言服务器现在也在两种接收者上补全这对 unchecked。

- std 去重集合——演示工具与 std 单元一直在私下手搓的助手成为已发布的
  API，每个的孪生被删除、钉住被扩展：`text::utf8Width`（`utf8Push`
  编码法则的查询半边，在旁边钉住，每个边界码点带 `same=1` 的无漂移
  判定）、`text::utf8Push`（一个码点的精确字节，返回宽度）、
  `bytesio::bomSkip`（`read_line` 留下的两种 BOM 形式；csv、ini 与演示
  源读取器现在共享它）、`bytesio::peek`（i 处的字节，越过末尾为 −1——
  bytesio 的无陷阱法则意味着负下标回答 −1，而旧孪生会陷阱）、已发布的
  `hex::digitVal`/`hex::digitChar`（csv 与 ini 的转义写入器、hash 的
  格式化器与 rholex 现在共享它们），以及
  `text::isAsciiDigit`/`isAsciiHex`/`isAsciiWhitespace`——空白法则刻意
  采用四字符的 JSON/词法布局集合，而不是六字符的 trim 规则
  （`\v`/`\f` 仍只参与 trim），json 私有的 `hexVal` 保留自己的契约
  （其调用方预检查，所以它没有 −1 答案）。

- `@play-rho/vite-plugin`：在 vite 应用里直接导入 `.rho` 文件。每个
  `.rho` 导入在构建期间以 CLI 使用的同一项目解析编译（多文件程序与路径
  依赖包括在内），wasm 二进制作为构建资产发布，导入解析到生成的 ES
  模块胶水——CLI 自己的 `rho build --web` 胶水，为声明的导入子集与富
  extern 包装器精确构建 WASI 垫片——在导入时实例化一次（导入时不运行
  任何东西），每个 `pub fn` 导出一个函数，外加 `main`、`liveObjects` 与
  `setWrite`（输出落到 stdout/console，可重定向）。`extern` 声明的宿主
  函数来自一个只配置一次的模块（`rhoPlugin({ externs: "./src/rho-env" })`，
  默认导出由生成的 `RhoImports` 接口定型）；声明 extern 却没有该配置
  是指名该配对的构建错误。`.d.ts` 从模块的 `rho_abi` 节写在每个 `.rho`
  源旁，因此 `import { twice } from "./app.rho"` 无需编辑器插件即可
  通过类型检查。编译错误以 vite 错误浮现，带文件、span 与caret 片段。
  interop 页面长出了应用故事（vite.config、externs 宿主、生成的声明，
  以及一个纯 Node 的 `instantiateRho` 替代方案），每个片段都由网站测试
  编译并执行。

- vite 插件自带浏览器 E2E 套件：fixture 的 `vite build` 经 HTTP 服务，
  在无头 Chrome 中驱动——wasm 由其构建 URL 抓取，这条分支从 Node 不可达；
  没有浏览器时可见地跳过。

- 索引语法糖：`a[i]` 读、`a[i] = v` 写，作用于 `Array` 与 `Bytes`——
  复合赋值包括在内——降级为恰好 `.get`/`.set` 所携带的东西，以整个
  下标表达式作为陷阱记录位置。循环前的标签（`outer: while ...`）让
  `break outer;` / `continue outer;` 从内部任意深度作用于它；标签是
  函数作用域的，必须在包住它的循环中唯一，从不到达闭包边界之外，并
  完全在前端降级（标志局部与区域守卫，重入安全）。`for i, v in items`
  在元素之外把其 0 起算的位置绑定为新鲜的不可变 `i32`（仅限集合类
  可迭代对象；与对解构组合，`for i, (k, v) in m`）。

- std 补全集：两种整数宽度的回绕与饱和 add/sub/mul、有序数组上的二分
  查找、文本上的 `indexOfFrom` 与 `count`、带 ulp 上界的 `expm1` 双曲
  族，以及建立在整数有效数字上的精确 `fmod`。

- 项目清单中的路径依赖：`[dependencies]` 以裸相对路径指名一个内嵌项目，
  导入的首段经它路由——`import "geom/vec.rho"` 在导入文件自己的目录
  之后于依赖根下解析，遵循恰好一个法则：歧义时指名两个候选，且裸名
  永远不会伸进依赖。每个项目的表只路由自己的文件，依赖带着自己的清单
  嵌套，依赖图天生无环，`rho package` 以项目相对路径镜像用到的依赖
  源码及每个被触及依赖的清单。语言服务器获得严格清单扫描器，并有漂移
  测试钉住它与 CLI 加载器的一致；定义、悬停与诊断跨越依赖边界。

- `extern` 声明现在接受导出所接受的富边界集合：`string`、`Bytes` 与
  `Array[byte]` 作为 ONE 个 wasm i32 跨越导入——堆对象的指针，长度在
  +12 的对象头里。富参数是 BORROW：调用的 rho 代码保持所有权，宿主
  仅为该调用读取字节，模块自己的引用计数随后释放对象（extern 路径上
  没有包装、没有分配、没有释放）。富结果是一个宿主先调用模块导出的
  `rho_abi_alloc(len, kind)` 分配的指针——模块以强 RC 1 取得它的所有权
  并像其他一切一样释放它——因此可达 extern 携带富值的模块导出与富导出
  模块相同的 alloc/free 对。零是分配失败的报告：调用点检查富结果是否为
  0，并以新的 kind-6 陷阱记录陷阱，指名调用点的源偏移（标量 0 结果是
  普通值，从不检查；记录在 ir.ts 中名为 `TRAP_KIND_EXTERN`）。签名规则
  坍缩到唯一一张共享边界表（`boundaryAbiValue`）：导出与 extern 接受
  恰好相同的集合（标量加富类别），因此两个表面无法漂移；超出它的一切
  （结构体、元组、`Result`、更宽的数组）保持被拒绝，闭包/函数类型的
  参数在解析层就无法在参数表中拼写。`rho_abi` 节也记录导入表面——每个
  可达 extern 一条，以 (module, field) 对为键，采用导出所用的同一
  值类别编码——把 ABI 版本顶到 4。裸 `.d.ts` 按指针法则长出
  `RhoImports` 接口（富值是 `number`）；web 胶水包装富 extern 而不是
  原样传递：富参数到达时已解码（JS 字符串，或仅为该调用借用的模块内存
  上的活跃 `Uint8Array` 视图），富结果可以是包装器经模块自己的分配器
  分配的 JS 字符串/`Uint8Array`——或 null，它以 0 跨越并以 kind-6 记录
  陷阱——其他一切抛出指名导入的 `TypeError`；bool 单元在 JS 布尔与其
  wasm i32 之间（严格地）转换，胶水的 `.d.ts` 把导入写成带类型的
  `RhoImports` 接口，富结果标 `| null`。

- `@play-rho/cli` 在发布之前的声明式 npm 表面：包获得带两个子路径的
  `exports` 映射——`@play-rho/cli/glue`（`rho build --web` 胶水及其
  声明生成器：`generateGlue`、`generateGlueDeclarations` 及其选项/结果
  类型）与 `@play-rho/cli/manifest`（项目加载器：`loadManifest`、
  `entryPath`、`loadDependencyScopes`、清单类型与 `ManifestError`）——
  镜像编译器的 `types`/`import` 条件。CLI 本身保持为 bin，不是库入口
  （包根刻意不声明：导入它会运行命令），而深层 `dist/` 路径在 monorepo
  内继续可用，工具以相对路径导入它们。第一个外部风格的消费者——vite
  插件以及随之的网站构建——从 `@play-rho/cli/dist/glue.js` 迁到声明的
  说明符上。

- 胶水的导入侧类型拼法集中到一处：`rhoValueTsType`（编译器的边界到
  TypeScript 行）接受 `"glue-import"` 风味，把 `| null` 并入富结果——
  即胶水包装器以 0 跨越的分配失败报告——而参数（借用，绝不 null）与
  标量的拼法与之前完全一致。CLI 的 `generateGlueDeclarations`
  （现在已导出，带其选项与结果类型，嵌入胶水的宿主从同一条法则拼写其
  导入表面）与 vite 插件自己的 `RhoImports` 接口都经由它路由。

- `walkDeclarableMethods` 获得可选加入的 `{ includeMain: true }`：
  `rho_abi` 节记录模块的 `main` 入口（无参数；检查器把结果限制为
  `i32`、`i64` 与 unit），于是模块对象暴露 `main` 的风味改为从该节
  ——按节自己的顺序——声明它，而不是重读 ABI。裸风味的默认不变：
  除非设置该选项，`main` 仍不出现在 `generateDeclarations` 的输出与
  遍历中。vite 插件选择加入，删掉自己的 ABI 重读。

- 模块×WASI 的故事端到端得到证明与文档化：`spec/overview.md` 长出
  "7. Modules and WASI"——编译模块导出什么（main/_start、根文件的
  pub fns、memory、泄漏计数器、富边界的 `rho_abi_alloc`/`rho_abi_free`）、
  导入什么（`proc_exit`/`fd_write`/`fd_read` 恰按形状、可选的
  `rho.oom`、作为普通宿主导入的 extern）、浏览器方案（`instantiateRho`
  的按需表面垫片，不是 WASI polyfill）、原生方案（裸 wasmtime、裸
  node:wasi、调用 pub 导出的最小垫片宿主），以及库作者指南。
  `tools/wasi-interop.mjs`（带 `tools/wasi-app/` fixture）一次运行经
  真实 CLI 钉住它：形状、两条 wasmtime 路径、node:wasi、带泄漏检查的
  宿主调用导出、extern 拒绝/往返法则、空导入库构建，以及一个逐字节
  重建的 `rho package` 归档。spec 早先的各节现在如实陈述当前默认：
  内存耗尽中止在默认构建中是陷阱记录，`rho.oom` 钩子只在
  `oom = "hook"` 之下。

- 网站停止链接 markdown 源：语言总览与更新日志成为真正的页面
  （`spec/`、`changelog/`——更新日志在构建时从 `CHANGELOG.md` 渲染，
  因此不可能漂移），README 的安全契约移植到 spec 页（对源文件做哨兵
  测试），interop 页的契约小节指向那里，每个页脚与导航链接站内页面，
  而着陆页的安装卡片教授 npm 流程（`npm install -g @play-rho/cli`、
  `rho init`、`rho run`）而不是 checkout。新的 DOM 断言套件把关截图
  无法把关的东西：导航一致性、两种配色下 4.5:1 的正文对比度、每页的
  手机宽度溢出，以及对所有页面禁链接 markdown 源。

- `rho doc [<file>] [--builtins] [--out <file>]` 把文件或项目的公共 API
  渲染为确定性 markdown——pub fn、结构体、枚举、trait 与 impl 按声明
  顺序，以声明的 `///` 注释段作为其描述（紧邻上方的连续行；空行或普通
  `//` 终结该段）——`--builtins` 从语言服务器补全与悬停所读的同一张
  纯数据表（`@play-rho/compiler/builtins-doc`）文档化内建类型的方法，
  因此文档与编辑器天生一致。网站新的标准库参考页在构建时以同一机制对
  真实 `std/` 源生成——内建加 25 个单元，一次无遗漏的遍历钉住全部 303
  个 pub fn——且每个 std 单元现在都说 `///`：257 篇私有的 `//` 长文
  转换为简洁的已发布法则，46 篇新写，长的内部笔记以 `//` 保留在其
  上方。

- 函数重载：一个模块内同名的自由函数按实参数量、再按精确参数类型解析，
  无后缀数字、集合字面量与裸 `None` 按候选重新推断；每个实参恰好检查
  一次，因此引用计数路径在每个调用点只看到一个被调方。成员仅为 wasm
  `name` 节改名（`$` 不可能出现在 rho 标识符中），边界各自是一条指名
  道姓的诊断：泛型函数、extern 与 impl 方法绝不加入重载集，相同的签名
  是重定义，裸的重载名拒绝挑选成员，`pub` 重载是文档载明的 0.1.x 边界
  （导出 ABI、`.d.ts` 胶水与 `rho doc` 每个名字只携带一个签名）——
  请改为重载私有助手。对使用 Self 或运算符 trait 的 `dyn` 诊断现在
  点名边界与 `[T: Add]` 替代方案，而不是误导性的
  `unknown type 'Self'`。

- 展示面开始教授新拼法：每个 std 单元、std 测试驱动、示例与演示程序
  用集合字面量构建其固定表（`[a, b]`、`{k: v}`、`{a, b,}`），并以
  `Array.new()` / `Map.new()` / `Set.new()` / `Bytes.new()` 语法糖构造
  （360 个调用点；裸拼法在仍然合适的一切地方保持有效，例如循环驱动的
  增长）。已知尺寸的缓冲经 `Bytes.new(n)` 预分配（std/bytesio 的
  `readBytes`、std/hex 与 std/base64 解码器、深嵌套 fixture）；inflate
  的五张 DEFLATE 常数表与两个 json bignum 守卫（`return []`）成为
  字面量。迁移恪守逐字节法则：360 处改名编译成逐字节相同的模块（由新
  的 `sugar/rename-byte-identical` 探针以零差异字节钉住），每处字面量
  改写保持相同的内建插入序列（`sugar/set-literal-eq-add-chain` 加入
  钉住），wasm 唯一的差异是刻意的预分配所预留的容量与字面量的暂存
  胶水。

- 编辑器学会集合语法：在内建集合类型的点号之后补全提供 `.new()` 构造器
  （遵守遮蔽法则——名为 `Map` 的局部遮蔽该糖），Bytes 展示它的两种元数，
  在值位置补全类型名展开为 `Type.new()`；映射字面量与集合字面量模板与
  类型名并列，法则写在详情里。字面量诊断经语言服务器保持其 span（键
  错误给键加下划线，值错误给值加下划线），延迟绑定的悬停在位置之前
  没有初始化赋值时如实说明。语法的构造器规则被钉住，真实 VS Code 冒烟
  测试补全 `Map.` 并运行结果，playground 弹窗共享这一切。

- 代码生成以与金标准逐位相同的结果闭合归因的剩余杠杆：新的
  LCG 识别 pass 把计数填充循环的回绕 `i32` 递推 `s = s*a + c` 重写为按
  环常量推进的 4 倍组——每四字节一次串行乘法而不是每字节一次，退出
  状态被证明相同，十四个差分用例包括负常数与极端常数；const-init 计数
  拼法（`for v in coll`、`for i in a..b`）加入归纳识别器，因此现在每个
  for 循环都强度削减、范围循环省略边界检查；zip 合取
  （`i < a.len() && i < b.len()`）在任一接收者上省略前置检查，min 形式
  从不进入折叠代数。强度削减的两个健全性漏洞被堵上，其一在 master 上
  是误编译：`continue` 的重复步进曾使地址寄存器失步（跳过循环读错
  元素），一个内层循环认领的提升站点曾让外层寄存器在其存在之前读取其
  指针字。

- 编译器暴露编辑器精确发言所需的两个查询：`CheckResult.flow` 回答延迟
  绑定（`let x: T;`）任意记录位置上的确定赋值状态——其声明、其初始化
  赋值、其复合形式与每次读取——以普通布尔（检查器内部的流集合从不离开
  类），`CheckResult.overloads` 按声明顺序携带每个重载集的成员签名。
  语言服务器消费两者：延迟绑定上的悬停陈述"assigned here" /
  "not assigned here … use-before-assignment error" 而不是含糊其辞，
  重载名上的悬停每成员列出一条签名，补全详情列出元数，而从集合的任何
  成员——或任何调用点——重命名会移动整个集合（此前，从较晚成员重命名
  只触碰那一条声明）。

- std 的带检查算术模块成为文档化的 API：`std/checked.rho` 的全部 22 个
  函数都是 `pub`，因此 `rho doc std/checked.rho` 列出模块一直包含的
  wrapping/saturating/checked 族（该页此前只打印标题），生成的网站参考
  也携带它们。

- 示例终于用上了标准库。三个新程序——第一批 `import` std 的示例——各自
  做一件诚实的事：一个传输校验和（纯文本信道上的 base64 + CRC-32，
  抓到被篡改的线路）、一个摆锤笔记本（math 的三角学经 fmt 的对齐列
  打印），以及一个写成 WAV 文件再经 bytesio 小端读取器读回的正弦音调。
  网站的示例页面长出标准库分组，其卡片在浏览器中作为多文件项目对真实
  单元编译（构建时检查把每张卡片的单元清单钉到程序的传递导入闭包上），
  playground 的示例下拉把它们作为多标签项目打开。随附的包诚实地瘦身
  腾出空间——它们每示例携带 `{file, program}` 而不是完整记录，着陆页
  只内嵌其五张导览卡片的源码，文档页面从卡片自己的 DOM 读回程序：
  landing.js 从 23.75 → 13.79 KB gzip，docs.js 31.46 → 20.63，
  playground.js 在现在携带全套的同时保持在其钉住之下。

- 标准库展示增长到诚实的覆盖：四个新的单文件程序与第一个导入 std 的
  多文件项目，每个都是一件小的真实任务。打印队列用 deque 为到达任务
  排队（迟到的工作插队）并经 pqueue 的堆服务，排序闭包编码堆不承诺的
  FIFO 平局决胜；种子化的飞镖投出 100 到 100,000 个均匀飞镖并经
  random 的 xoshiro256\*\* 流估计 pi，然后重放同一种子证明表格永远
  重复；俱乐部排行榜以成员号为键在 omap 中保持滚动总分，一次稳定的
  sortBy 之后打印前四名，平局保持名册顺序（打印出的平局行展示法则）；
  天气表读取一份 RFC 4180 CSV（一个带逗号的带引号站名），转换华氏读数，
  并经 csv、json 与 parse 协同发出一份 JSON 文档；examples/projects/odds 是一个
  完整的 rho 项目——rho.toml、一个 comb 模块、一张入口卡片——其彩票
  赔率计算 C(67, 33)，一个超过任何机器字长的系数，在 std/bigint 的
  大数上精确完成。审计的死展示清单从 19 个单元缩到 7 个（bits、bitset、
  checked、inflate、props、test、time）。示例页的标准库分组携带四张新
  卡片（data-needs 仍由构建时检查钉到传递导入闭包），playground 下拉
  打开全部，双语文案与标题跟进。playground.js 为这四个程序从 171.58 →
  175.65 KB gzip——钉住从 172 移到 176，这是唯一移动的示例页预算；
  docs.js（23.08）与 landing.js（13.81）保持在各自预算之下。

- 分配器的小对象占用下降：256 B 以下的尺寸分类以 8 与 16 字节为步长，
  而不是只有 2 的幂（共 32 个分类），因此 21 字符的字符串落进 24 字节
  块而不是 64 字节块。存活字符串调查的峰值内存下降 29-34%（10 万个
  21/46/109 字符的字符串：158 → 112、247 → 166、544 → 361 页）；churn
  与 soak 形状保持平稳。分类阶梯由两个共享的冷路径运行时助手计算
  （push 站点用 `__rho_class_index`，bump 分配用 `__rho_class_size`），
  每模块成本保持在约 260 字节。落地这件事暴露并修复了一个潜伏的容量字
  bug：`rho_str_concat_n` 的 ASCII 标志累加器被初始化为裸 1，因此每次
  全标量插值都把 `total | 1` 存进容量字——偶数长度字符串声明的容量比
  它分配的多一字节。2 的幂分类掩盖了它（相邻长度共享一个分类）；细
  分辨带解决了它们，所以 drop 遍历的尺寸恢复现在需要真实标志。一个
  claimcheck 探针（`mem/string-cap-word-law`）在重入后走 free list 头
  表，并在故意重新弄坏的累加器上验证为 RED。`rho_array_push` 的字节槽
  push 现在也显式陈述其容量守卫，与其他字节路径一致。

- 网站长大了：示例页面发布其真实的英文回退文本（JS 前闪现曾是占位
  记号），新的守卫测试在任何可翻译元素的内联回退偏离其词典值时使构建
  失败——它在着陆页抓到九处真实漂移。三张曾落在分组之外的示例卡片
  搬了家（由浏览器断言钉住）。指南长出四节——枚举（载荷、穷尽
  match、`?`）、元组、多文件编译为一个程序（新的双窗格项目卡片类别）
  与测试文件约定——每条断言都由一张可运行卡片承载，与其余部分一样
  双语（13 → 17 节，26 → 30 卡）。独立的 `chrome.js`（2.35 KB gzip）
  加入主题切换（暗色默认、跟随 OS、绘制前持久化）、移动导航抽屉
  （980px 之下链接不再被藏起来——菜单按钮打开它们，Escape 关闭）与
  站内搜索：`Ctrl/⌘+K` 或顶栏按钮在构建期索引（111 个带锚点的页面
  小节）之上打开对话框，可键盘导航，标签双语。

- 签名帮助：在调用的实参表内输入（`(` 或 `,` 之后）显示被调方的签名并
  高亮活动参数，覆盖语言服务器、VS Code 扩展与 playground（同一悬停
  渲染之上的 caret 提示）。重载每成员列出一条，元数匹配的排最前；
  模块限定的被调方（`bytesio::loadLE(`）与方法调用也能解析，接收者从
  参数槽中隐藏使其与书写的实参对齐；实参表内的字符串、注释与嵌套不会
  搞乱活动参数计数。方法调用层只在服务器侧，因此浏览器包携带紧凑的
  分析核心而不带反射式 AST 遍历。

- 自动导入补全：不在作用域内但在另一项目文件（兄弟文件或清单依赖根）
  中是 pub 的标识符以其限定拼法补全，`import "x.rho";` 行作为附加文本
  编辑随行——接受补全即在同一动作中插入导入，对已导入文件与每个
  作用域内名字去重。新的排名层级把这些放在局部与文件声明之下、关键字
  之上。playground 对兄弟标签页提供同样的能力，把导入编辑应用在弹窗的
  事务里。

- 编辑器不再每个击键都重新分析：VS Code 客户端以去抖按文件合并变更
  （`rho.lsp.changeDebounceMs`，默认 200，在任何请求之前冲刷），服务器
  丢弃被取代的分析而不是发布它。增量文本同步被实测对照并被拒绝——
  去抖已经合并爆发，文档无论如何都整体重新分析。

- 重命名与引用现在跨越项目：反向导入索引（与缺失导入修复所用的同一
  磁盘遍历与清单作用域）找到导入打开文件的那些文件，因此重命名导出项
  经一次 workspace 编辑更新其导入方，references 列出反向站点，workspace
  符号搜索覆盖没有编辑器打开的已索引文件。playground 把其他标签页的
  编辑与活动标签页的一起应用。code action 与重命名在客户端共享一条
  workspace-edit 应用路径，它现在也接受 `documentChanges`。

- `import "x.rho"` 行成为文档链接（在 VS Code 中可点击，清单依赖路径
  被解析），服务器报告函数、结构体与 impl 体的折叠范围。客户端如实
  声明 snippet 支持，而不是依赖服务器的猜测。

- `std/image` — 纯 rho 的 PNG 与 PPM 图像。`decodePng` 读位深 8 的
  gray、gray+alpha、RGB、RGBA 与调色板，去滤波全部五种 PNG 滤波类型
  （包括 Paeth 的并列顺序），验证每个 chunk 的 CRC-32 并经 `std/inflate`
  解压拼接的 IDAT；`encodePng` 以 stored-block zlib（标准库尚无压缩器，
  因此文件更大但完全合法）与 `std/hash` 的校验和写出镜像图像；
  `readPpm`/`writePpm` 与经典工具互通。像素操作——`toGray`、
  `resizeBilinear`、`crop`、`flipH`、`flipV`、`convolve3x3`（边缘钳制、
  核长度检查）——分配全新输出，从不修改其实参。每个 `ImageErr` 变体
  点名失败并携带发现它的字节偏移。std 测试驱动真实的动态 Huffman PNG
  （期望字节由独立的 JavaScript 解码器重算），以 JS 孪生逐字节钉住
  编码器，并走 19 条错误路径；三个 claimcheck 探针钉住解码法则、操作
  法则与零泄漏。图像流水线示例加入画廊。

- 路径依赖。rho.toml 的 `[dependencies]` 表把名字映射到项目内的裸相对
  路径（`geom = "vendor/geom"`），导入以其第一段路径显式指名依赖
  （`import "geom/vec.rho";` 在依赖的根下解析 `vec.rho`，模块照旧叫
  `vec`）。导入文件的目录先回答，所指依赖的根第二，两者都能回答的
  导入是指名两个候选的编译错误——导入必须恰好解析到一个文件。裸的
  `import "vec.rho";` 永远不会伸进依赖。每个项目的表只路由自己的文件，
  因此自带 rho.toml 的依赖传递成链；每个依赖严格处于其声明项目之内
  （没有绝对路径、没有 `..`、也不是项目本身——图根处的环被拒绝），
  这使依赖图天生无环，循环导入诊断覆盖跨项目边界的其余环。`rho check`
  （现在也是无文件参数的项目命令）、`rho build`、`rho run`、`rho test`
  与 `rho package` 遵守该表：`rho package` 按项目相对路径打包用到的
  依赖源码（归档镜像 `vendor/…`，每个被触及依赖的 rho.toml 在旁，未用
  文件排除——可达性说了算），因此解开即是一个能重建的项目。语言
  服务器以同样的方式解析依赖导入，诊断、悬停与转到定义跨越边界，
  漂移守卫测试（`tools/deps-drift.test.mjs`）让服务器的严格清单扫描器
  与 CLI 的加载器互相保持诚实。这是仅限路径依赖——没有 registry、没有
  git 解析、没有 lockfile、没有版本；其余打包面是路线图上的后续
  工作。新测试：`packages/compiler/test/project-deps.test.ts`（纯的、
  浏览器兼容的模型）、`packages/cli/test/deps.test.mjs`（端到端，含
  归档往返）、`packages/lsp/test/deps.test.ts`（vendor/ 内的定义）。

- 长运行宿主的可靠性契约，以测试与精确文档
  呈现。实例契约现在按陷阱类别钉在 `tools/reliability.test.mjs` 中
  ——越界访问、整数除法故障（除数为零与 i32 MIN / -1）、调用深度溢出
  与内存耗尽中止：每个陷阱恰好以 `WebAssembly.RuntimeError` 逃出，记录
  的类别与操作数填好；记录在干净调用之间保持 pending，只有 `main` 的
  prologue 清除类别标志（操作数字越过它存活）；被陷阱调用的堆对象保持
  搁浅，每对象恰好 +1，连 `main` 也无法回收；实例对干净调用可复用，
  它们逐位相同地计算，而下一个导出的 prologue 重置调用深度计数器，
  因此深度陷阱之后的重入绝不带毒。可复用、绝不再纯净——playground 的
  导出面板已经遵循的规则——现在写进 README 的模块表面一节。宿主驱动
  的 soak 以分配 churn 驱动 30,000 次导出调用（校验和镜像、周期性的
  4,000 字符尖峰使分配器的高水位是真实的），以零存活对象结束、除一个
  预热循环外无净内存增长；`RHO_SOAK_LONG=1` 把它放大到 2,000,000 次
  调用与 40 次完整程序运行，供分钟级的本地运行，带提前停止循环的
  墙钟预算并在慢机器上如实报告。种子化的边界 fuzzer
  （`tools/boundary-fuzz.test.mjs`，`tools/fuzz.mjs` 的实参路径孪生）
  经 `rho build --web` 胶水锤击每类别模块的每个导出——垃圾类型、越界
  与巨大的 bigint、NaN/±Infinity 及其字符串拼法、携带代理对的字符串、
  视图状对象、被遮蔽的荒谬长度、截断的实参表——遍历全部种子 1..600
  （约 16,000 次调用）：畸形输入总是恰好抛出以验证器自己的措辞点名
  第一个畸形参数的 `TypeError`，绝不是 wasm 陷阱，绝不是其他错误形状，
  被拒绝的调用从不跨越（全程零存活对象，规范结果前后逐位相同）。
  README 长出"Safety, stated precisely"一节，把经过测试的保证（边界
  检查、wasm 沙箱、RC 平衡验证器、验证型边界、带位置的失败、可复现
  构建）与诚实的边界（引用环、释放后使用、无检查访问越界、静默整数
  回绕）分开，各自带指向钉住它的测试的指针。CLI 的 wasmtime 残留测试
  现在对每测试私有的 tmpdir（经 `TMPDIR` 交给子进程）做快照：共享系统
  tmpdir 的快照与每个并发的 `rho run --wasmtime` 用户竞速（包括
  engine-shims 的假 wasmtime）并在重叠下虚假失败。soak 模块的单次迭代
  本身被导出（`soakStep`），`soak` 对它循环——`main` 的校验和不变。

- `char` 跨越导出边界，缓冲可以零拷贝视图跨越。`char` 参数或结果乘骑
  其 Unicode 标量值所占的 wasm i32，并在 `rho_abi` 节中以自己的名字
  读回——与 `byte` 和 `bool` 相同的形状，因此节的格式保持版本 2——
  默认映射为其码点数字，并带按导出的配置把它映射为单字符字符串：
  字符串参数必须恰好持有一个码点（星平面包括在内，一个代理对算作它
  所是的那一个码点），范围之外的结果读作 U+FFFD，与字符串解码相同的
  非致命法则。playground 的导出面板以同一法则接受 `char` 参数为码点。

- web 胶水的缓冲获得按值视图模式，按清单新增的 `[web]` 节配置
  （`[web.views]`，`true` 取该导出的每个缓冲值，或以 `arg0`、`arg1` 等
  与 `result` 为键的表；`[web.chars]` 写 `export = "string"`）。视图
  模式的缓冲结果不被拷出也不被释放：它作为模块内存中结果对象载荷区上
  的真类型化数组返回——`Bytes` 载荷是 `Uint8Array`，`Array[byte]` 载荷
  是 `Uint32Array`（其泛型数组法则把元素 i 放在 `data + 4*i` 的 4 字节
  槽）——宿主以胶水新的 `release(view)` 释放对象，即视图法则的
  `rho_abi_free`：从不调用它就泄漏（泄漏体现在 `liveObjects()`），
  拷贝或双重释放是指名 `view` 的 `TypeError`。视图在可能增长内存的
  调用之前有效——增长会分离旧内存支持的每个 `ArrayBuffer`——并且到
  其释放为止；胶水在重新包装缓存前检查 `memory.buffer` 的字节长度来
  探测增长，它交出的每个视图都创建于该调用结束时的当前内存之上，绝不
  在被分离的缓冲之上。视图模式的缓冲参数在模块内存中恰好分配一次
  （一次拷入——wasm 模型允许的唯一拷贝）且从调用起模块拥有它，无论
  是否视图；原位变换并返回它的内核经结果视图交回同一区域。指名模块
  自己的签名不携带的东西的配置是构建错误，绝不是静默拷贝。

- 边界的验证表拓宽到完整的既述规则集：`char` 实参必须是 Unicode 标量
  值（代理区间外的 [0, 1114111] 整数，或字符串映射下恰好一个码点的
  字符串），`Array[byte]` 实参按元素有界（槽法则使 `4 * len` 保持在
  各类别共享的 i32 分配之内），而已分离 `ArrayBuffer` 上的
  `Uint8Array`——每次读都读作长度 0 但在 `set` 内抛出——被预先以点名
  参数的 `TypeError` 拒绝，活跃的空缓冲照常跨越。

- 修复了视图工作暴露的一个已发布的富边界 bug：`rho_abi_alloc(len, 3)`
  把 `Array[byte]` 参数的间接数据缓冲按 `max(len, 8)` 字节定尺寸，但
  模块自己的数组法则按 4 字节槽步长读写元素——第二个元素之后的每次
  元素访问都走出缓冲，胶水的字节打包填充与拷贝跨越的是垃圾（已落地的
  测试只覆盖恒等流，模块从不触碰载荷）。分配器现在遵循类别自己的
  形状（`Bytes` 为 `max(len, 8)` 字节逐字节打包，`Array[byte]` 为
  `4 * max(len, 4)` 字节按元素槽，len/cap 以元素计），胶水把参数的
  字节散布进槽、从槽收集结果的字节，因此 `Array[byte]` 内核双向跨越
  真实字节；claimcheck 套件以元素级往返钉住该法则。

- playground 调用导出。编译成功后，网站的 playground 从模块的
  `rho_abi` 节列出每个导出的 `pub fn`——精确签名，每个标量参数一个
  输入（i32/i64/f32/f64/byte 用文本并做整数与浮点验证，包括 NaN 与
  无穷拼法，bool 用复选框），以及一个在与程序相同时间限制下于运行
  worker 中调用它的 Run 按钮。每次调用都从同一字节实例化新鲜模块
  （运行实例住在每次运行后被终止的 worker 里，陷阱后的复用不健全：
  陷阱展开时不带引用计数清理，而写于陷阱的记录只有 `main` 的 prologue
  清除），因此重复调用给出相同答案。结果以 JavaScript 术语渲染——
  i64 为 `bigint`，bool 为 `boolean`——陷阱打印与程序路径相同的带位置
  消息。面板的决策（行、签名、实参解析）住在 `@play-rho/playground`
  （`scalars.ts`、`exports-panel.ts`、`callRhoExport`），旁边是按节
  拆解模块尺寸的 wasm 节读取器（`sections.ts`，显示在新的 Module
  面板中）与 Download 按钮现在使用的 `.wasm` 下载助手（`download.ts`）。

- 字符串与字符字面量中的 Unicode 转义：`\uXXXX`（恰好四位十六进制，
  BMP）与 `\u{...}`（一到六位十六进制，全范围）。值法则是编译期规则，
  不是静默替换：转义必须命名 Unicode 标量值，因此代理半区
  （`\u{D800}`..`\u{DFFF}`）与任何高于 U+10FFFF 的都是编译错误，span
  覆盖扫描到的转义范围，与畸形形状（单独的 `\u`、三位数字、空或未
  终止的 `\u{...}`）并列。两种形式都可用于插值与字符字面量；
  `\u{1F600}` 是一个字符、四个 UTF-8 字节。

- 字符串与字节互转。`string::from_bytes(b)` 把 `Bytes` 缓冲按 UTF-8
  解码并回答 `Option[string]`：除非缓冲是良构的 RFC 3629——没有过长
  形式、没有代理半区、没有高于 U+10FFFF 的东西、末尾没有截断序列
  ——否则为 `None`；空缓冲是 `Some("")`。`string::from_bytes_lossy(b)`
  总是构建字符串，按每个极大非法子序列一次地替换为 U+FFFD——WHATWG /
  Unicode 推荐实践，由测试钉住：裸的续字节是它自己的子序列（`C0 80`
  产出两个替换），打断 pending 序列的字节作为新鲜首字节重处理
  （`ED A0 80` 产出三个），缓冲末尾截断但良构的前缀为整个 pending
  序列产出一次替换（`F0 9F 98` 产出一次）；良构文本逐字节通过。
  `s.intoBytes()` 把字符串的字节移入精确长度的全新 `Bytes`（字节一直
  良构，所以移动无需检查）并消耗字符串；`string::from_bytes` 接受它们
  回来。三者都消耗输入，一个共享解码器乘在两条解码法则之下，探针以
  零存活对象结束。

- 转换表补全：`byte as f32` 与 `byte as f64` 有定义，乘骑无符号 wasm
  转换（`f32.convert_i32_u`、`f64.convert_i32_u`），因此 byte 255 落在
  255.0 上——绝不是有符号转换会给出的 -1.0。byte 是无符号 0..255，
  每个值在两种宽度中都精确可表示，数值转换矩阵现在对
  i32/i64/f32/f64/byte 是全的（经 `toBits` 在 byte 0、200、255 处逐位
  钉住）。

- 浮点值获得四个分类方法——`isNaN`、`isInfinite`、`is_finite` 与
  `is_normal`——按 IEEE 类别回答 bool，在两种宽度对 ±0、最小 subnormal、
  最小 normal、MAX、±inf 与三个 NaN 载荷逐位钉住：`isNaN` 是 `f != f`
  （每个 NaN 载荷，且只有 NaN）；`isInfinite` 是 `abs(f) == +inf`；
  `is_finite` 是 `abs(f) < +inf`；`is_normal` 是 `abs(f) < +inf and
  abs(f) >= 最小 normal`——因此无穷不是 normal，与 Rust 的
  `is_normal` 一致。每个都降级为既有 IR 上的一个 `abs` 加一次比较
  （is_normal 再加 `and`）——没有新的运行时助手。

- i32 与 i64 获得五个带检查算术方法——`checked_add(y)`、
  `checked_sub(y)`、`checked_mul(y)`、`checked_div(y)`、
  `checked_rem(y)`——每个回答 `Option[T]`：数学结果放得下时为 Some，
  溢出为 None。边界法则由测试与探针在精确角落钉住：i32::MAX + 1、
  i32::MIN - 1 与 i64 孪生回答 None；MIN * -1 是两种宽度的乘法溢出，
  而 MAX * -1 无碍；除法对零除数与 MIN / -1（裸运算符会陷阱的二补数
  角落）都回答 None；取余只对零除数回答 None——MIN % -1 在这里定义为
  0，正是 wasm `rem_s` 指令与 Rust `checked_rem` 的答案。助手在硬件
  提供处运行无分支溢出测试（add/sub 的符号异或技巧、i32 mul 的 i64
  加宽），其余用带守卫的除法；byte 算术保持原样（静默回绕）。Option
  结果乘骑泄漏计数器——每个探针以零存活对象结束。

- 带源位置的边界检查元素访问。每个 `array.get`、`array.set`、
  `bytes.get` 与 `array.pop` 都以无符号方式把下标与长度比较（负下标
  回绕并陷阱；`idx == len` 陷阱）并分支到冷陷阱路径——读数据指针之下
  头部字的空弹 pop 也被检查。冷路径把陷阱记录写进线性内存的保留区
  ——类别、下标、长度、源字节偏移、源名——然后陷阱；没有任何导入
  参与，因此记录在每个引擎上存活，pending 标志就是类别字，最后写入、
  在 `main` 的 prologue 重置，因此过时记录绝不被报告。`rho run` 捕获
  由此产生的 RuntimeError，经导出的内存读取记录，解析偏移，打印
  `error: index 12 out of bounds (length 3) at demo.rho:6:10`；被导入
  文件报告它们自己的位置。`getUnchecked`/`setUnchecked` 显式退出，
  越界在沙箱内未定义并被如此文档化，新的排除 pass（bounds.ts，RC 插入
  之前）把可证明在界内的站点改名为无检查助手——对数组的 `for`、
  `for i in 0..a.len()`、对快照长度的 `while`——但仅当函数体可证明既
  不捕获接收者也不调用任何可能变异它的东西；无法证明的一切保留检查。
  在强制检查之下，实验室内核付出比较的代价（fir +37..55%，luma
  +24..30%，2026-12-12 实测）；被省略的 fnv 循环在噪声之内。编译器包
  付出约 2 KB，使每个模块在自己的访问站点上内存安全，
  `examples/26-bounds-and-unchecked.rho` 展示两种拼法。

- 计数证明之下的基于区间的边界检查消除。计数形状拒绝的循环——内核的
  热下标是算术式的——现在经过对循环整数状态的健全区间分析：一次性
  写入局部之上的符号线性形式、归纳识别（普通条件与条件计算出的界如
  `k < n - 1`）、来自快照或来自填满数组的构建循环的接收者长度（步长
  +1 且无 break 的 push 循环把长度精确钉在 `bound - start`），以及
  要求精确代数的改名门——下标低 ≥ 0 与长度 − 下标高 ≥ 1 折叠为数值
  常量，每个端点都有回绕余量门，任何捕获、分配、字段存储或用户调用都
  拒绝整个循环。fir 改名其两个热站点（嵌套归纳之上的 `cs.get(k2)` 与
  `xs.get(idx - k2)`），luma 全部四个（set 与三个偏移 get）；对抗性
  探针钉住边界——站点之前的一步与触及长度等于长度的下标保留检查并
  陷阱。该 pass 还加固了计数证明自身的别名处理：内联调用的接收者副本
  现在经 `storeLocal` 到达 `findRoot`
  边缘，因此构建与读取之间的外部调用真正杀死构建法则（它此前静默
  省略），接收别名的多写局部在拷贝处丢弃根的知识。编译器包的台账从
  97 → 100。

- 每个运行期失败都携带 rho 位置。三种陷阱类别补全记录：kind 3，整数
  除法故障——每个裸 i32/i64 div/rem 检查除数 0，除法还检查 MIN / -1
  溢出，带操作数低位字与除法站点偏移地陷阱（常数除数归约站点保持
  无检查——它们可证明安全——掩码的字节除法跳过其操作数达不到的溢出
  检查）；CLI 打印 `integer division fault (divisor N) at
  file:line:col`。kind 4，调用深度溢出——帧计数器在 prologue 计数、
  在每条返回路径递减，默认上限 5000（rho.toml 的 `depth-limit = 0`
  关闭检查），由 `main` 与每个导出在入口重置，因此被陷阱的运行无法给
  重入投毒；它约束调用深度，不是栈字节，文档如此说明；CLI 打印
  `call depth overflow (limit N, depth M)`。kind 5，断言失败——
  `assert(cond, msg)`、`debug_assert(cond, msg)`（仅在 EmitOptions.debug
  下编译，默认关闭，条件甚至不求值）与 `unreachable(msg)` 从永生字符串
  池填充记录的消息字；非字面量消息被拒绝，因为计算出的消息在陷阱路径上
  无处安放；CLI 从导出内存打印 `assertion failed: <msg>`。`_start`
  包装器加入 name 节，因此分析器也能命名那个帧。在 `rho run
  --wasmtime` 之下，陷阱的程序打印 wasmtime 自己的崩溃报告——wasm
  函数名，没有 rho 位置，因为失败记录位于 `wasmtime run` 在陷阱后不
  暴露的线性内存中；带位置的 `error:` 行是进程内引擎的，差异被文档化
  并作为决定钉住。

- 浮点是指令级的一等公民。f64 与 f32 值获得十三条单 wasm 指令方法
  ——`sqrt`、`abs`、`floor`、`ceil`、`trunc`、`nearest`（平局取偶，
  不是 `Math.round`）、`min`、`max`、`copysign`——wasm 法则由逐位精确
  测试钉住：`sqrt` 正确舍入且负输入给出规范 NaN，`min`/`max` 传播 NaN
  （左载荷胜出）并按符号排序零，`abs` 只清除符号位。位重解释不触碰
  位地跨越浮点/整数边界：`x.toBits()` 与 `f64_from_bits`/`f32_from_bits`
  内建对 i64 的最小值与最大值及每个 NaN 载荷往返。整数除以常数与取余
  降级为乘高位 + 移位（Granlund-Montgomery 魔数搜索；余数重构为
  `a - q*d`）；除数 0 保留陷阱除法，±1 保持普通，i32 MIN / -1 陷阱被
  保留；局部、字段与被捕获单元上的复合 `/=` 与 `%=` 采用归约形式。
  差分测试在两个路径上对 BigInt 截断除法、在同一程序中跑 45 个除数
  乘 200 个种子化与边界操作数。

- match 穷尽性跨分支的嵌套模式联合判定。`Outer::W` 的两个分支带互补的
  `Inner` 载荷、旁边有 `Outer::Z` 时，曾报告"match is not exhaustive:
  missing variant(s) 'W'"，尽管每个值都找得到分支，因为逐臂测试问的是
  ONE 个模式是否覆盖整个类型。检查现在是逐列的问题：当某个无守卫分支
  指向一个变体（或模式贡献每个指向备选）且每个载荷列联合覆盖时，该
  变体被覆盖；当某个模式是全覆盖、枚举列的每个变体都覆盖、bool 的两个
  值都被匹配、或结构体的每个字段列都覆盖时，该列联合覆盖。结构体
  被匹配值的 match 使用同一机制，因此互补的
  `S { e: Inner::A, .. }` / `S { e: Inner::B, .. }` 分支联合穷尽。
  关于什么能补全列的法则不变——守卫、范围与浮点字面量从不贡献——
  递归预算对对抗形状回答"not proven"，与旧行为完全一致，因此检查只
  接受可证明全覆盖的 match。

- 宿主可调用的模块。根模块的 `pub fn` 以自己的名字编译为 wasm 导出，
  其签名在编译期检查：参数 i32/i64/f32/f64/byte/bool，结果这些类型加
  unit，无泛型，与模块自己的导出名无冲突，导出函数与 `main` 一起成为
  死代码遍历的根。构建期 EmitOptions 塑形模块：默认经 kind-2 陷阱记录
  报告内存耗尽（无导入；任何宿主在陷阱后从导出内存读记录），或经可选
  的 `rho.oom` 钩子（`RhoOOM`，可捕获的错误），初始/最大页数与固定
  尺寸模式乘骑内存限制。无条件的 `rho.oom` 导入退役：既不打印也不读取
  的模块什么都不导入，以空导入对象实例化——`rho run --wasmtime` 不带
  链接器标志即通过裸 `wasmtime run`。每个模块携带标准的 `name` 自定义
  节（供分析器的模块与函数名）与 rho 的 `rho_abi` 节（ABI 版本、编译器
  版本、导出签名）。

- extern 声明：模块导入的宿主函数。根模块的
  `extern "env" fn now() -> f64;` 声明一个；检查器把它注册为携带
  (module, field, ordinal) 绑定的模块级签名，并对照导出所用的同一边界
  标量集合验证它——字符串、数组与结构体在两个表面上都被拒绝并点名
  违规参数；`pub extern` 是指名错误（extern 是导入，绝不是导出），泛型
  extern 被拒绝——泛型没有可供单态化的宿主函数。发射器按声明顺序为
  每个可达 extern 附加一条导入：未被调用的 extern 不贡献导入，因此
  唯一 extern 已死的模块仍以空导入对象加载，相同输入的输出保持逐字节
  相同。`instantiateRho`/`wasiImports` 接受合并在内建垫片之前的
  HostImports 对象（冲突的命名空间保留内建）；多文件摊平器把被导入
  模块的 extern 改名为 `name::extern` 并重写其调用点而不是丢弃；
  LSP 在悬停、补全、符号、重命名与转到定义中呈现 extern；对带 extern
  的程序，`rho run`/`rho test` 以点名缺失 (module, field) 配对的干净
  消息失败，而不是引擎错误。

- ABI 版本获得了它的消费者。`instantiateRho` 读取 `rho_abi` 节（一个
  小的独立遍历器）并以指名两个版本的 `RhoAbiMismatch` 拒绝不同版本，
  在实例化之前——不匹配的模块与宿主否则会静默破坏内存；没有该节的
  模块仍能加载，`readRhoAbiVersion` 被导出供宿主成长出的胶水使用。
  测试对真实二进制打版本字节补丁并剥离该节。`RHO_ABI_VERSION` 住在
  宿主模块——ABI 版本是宿主侧契约——因此为常量导入编译器的页面不
  携带发射器的运行时字符串；着陆页的包从 21.07 回到 20.8 KB gzip
  （2026-12-13 实测），导出表面不变。

- 经 rho.toml 与标志的构建选项。rho.toml 长出可选的 `[build]` 表——
  `oom`（trap | hook）、`initial-pages`、`max-pages`、`fixed-memory`、
  `module-name`——以带键的错误验证，并由 `rho init`/`rho new` 以注释
  形式搭建；同样的选项作为 build/run/test/package 的标志存在
  （`--initial-pages`/`--max-pages`/`--fixed-memory`/`--oom-hook`），
  各自覆盖清单，生效的最大值低于初始尺寸被预先拒绝。内存耗尽经运行
  路径统一报告：kind-2 陷阱记录映射为 `error: out of memory (N bytes)`，
  钩子模式绑定 `rho.oom` 导入（`RhoOOM`）打印
  `error: out of memory`；oom 钩子模块在编译之前就拒绝在 `--wasmtime`
  下运行——wasmtime 没有可提供的钩子。陷阱消息中死掉的不可解析偏移
  回退被删除；边界错误保留 file:line:col。

- `rho run` 惰性读 stdin，逐字节精确写 stdout。基于真实 stdin 句柄的
  拉式读取器按需供给 fd_read 块，因此保持管道打开的生产者不再阻塞读
  一行就退出的程序（stdin 保持打开时首个输出约 63 ms 到达，2026-12-12
  实测；此前管道关闭之前什么也不到）。字节模式的 WASI 垫片经
  `writeSync` 把 fd_write 字节原样送到真实描述符，因此非法 UTF-8 与
  二进制输出不再被破坏成 U+FFFD，关闭的管道读取器把 EPIPE 变成带程序
  自己状态的安静收场（`rho test` 保留其进程内文本捕获）。`rho build`
  与 `rho check` 接受 `--diagnostics json`：人类诊断留在 stderr，
  stdout 携带按编译器顺序的稳定 JSON 数组（file、line、col、severity、
  code、message），退出状态保留。

- 标准库开始：五个用 rho 写的可导入单元、五十个公共函数、零编译器
  变更。`sort`（比较闭包上的稳定归并排序、lower/upper bound、去重、
  反转、填充、拷贝）、`text`（split/join/trim/replace/search、填充、
  ASCII 大小写映射、码点）、`hash`（FNV-1a 32/64、规范向量处的 CRC-32、
  逐位精确）、`parse`（i32/i64 进制 10/16，精确错误位置与溢出界；f64
  解析在 46 个困难用例与 300 点种子网格上对宿主逐位精确）、`math`
  （sqrt/exp/ln/log/pow/三角，带范围归约；exp/ln/log2 与反三角族在
  种子网格上对宿主逐位精确，其余在 1 ulp 内，pow 在 3 内）。每个单元
  都由签入的驱动程序经真实编译器演练、做泄漏检查，套件强制源码格式化
  干净；导入而不调用一个单元给模块增加不到 200 字节（一次调用拉入其
  表）。新套件在开发期间抓到四个 std bug：共享累加器中硬编码的进制
  10、缺失的负溢出界、atan2 极端分支漏掉的折叠，以及词法器拒绝的两个
  转义。

- 又八个 std 单元、73 个公共函数：`bytesio`（`Bytes` 之上带调用方携带
  游标的类型化小端与大端读写，每个多字节读之前先做耗尽转 Result）、
  `bits`（MSB 与 LSB 优先的位读取器/写入器，每种顺序在 520 个种子
  用例上与 BigInt 精确的 JS 镜像交叉核对）、`deque`（环形缓冲、摊销
  O(1)，容量边界处的回绕被显式测试）、`pqueue`（比较闭包上的二叉
  最小堆；相等键的顺序文档载明为未指定）、`bitset`（i64 字、SWAR
  popcount、集合运算、升序迭代）、`fmt`（宽度、精度、对齐、符号、
  进制——f64 定点输出在约 230 用例的网格上与 Node `toFixed` 逐位一致，
  包括两种符号下的精确二进制平局，经对真实尾数-指数分解的精确 bignum
  数字提取），以及 `base64`/`hex`（RFC 4648 向量、钉住每次拒绝位置的
  严格解码、非规范尾位检测、1 MiB 种子往返）。结构体方法在 rho 0.1
  无法变异 `self`，因此游标式 API 显式携带位置，弹出式 API 返回配对的
  结构体——模式在单元头部文档化。每单元死代码尺寸被钉住：导入而不
  调用至多增加约 250 字节（被丢弃函数保留的字符串字面量）；一次调用
  拉入单元的表。

- `json`、`csv` 与 `ini` 成为标准库单元。三个演示引擎迁到
  `std/json.rho`、`std/csv.rho` 与 `std/ini.rho`，API 驱动经真实编译器
  调用每个公共函数；演示程序缩小为单元之上的 CLI 壳
  （`demo/shared/jsonout.rho` 是它们共享的唯一 JSON 输出助手）。套件
  端到端覆盖单元：精确 stdout 行的固定驱动、JS 重算的期望
  （`parse_f64` 与 `parseFloat` 逐位一致）、带 ulp 界的种子网格、
  std/json 的数字法则对 Node 逐位 fuzz 235 用例，以及每单元死代码检查
  （未使用的单元零字节；调用的单元只为其到达的东西付费）。两个曾是
  孤儿的 API 驱动——不属于任何套件编译、单元法则无处断言——现在
  运行且其精确 stdout 被钉住：JSON 块覆盖规范序列化、带字符偏移的
  代理对与控制字符拒绝、精确数字法则（5e-324 的 denormal 全展开、
  i64 边界、1e999 溢出标记、前导零拒绝）、访问/深度助手，以及一个
  10,000 层深文档证明显式栈法则——解析、逐字节序列化、再解析、结构
  相等，深度是调用栈遍历者无法存活的；CSV 块覆盖严格读取器的
  行/引号错误形状（带 row:col 位置）与写入器的往返不动点。

- std 长出文本比较与验证、两个哈希、随机数与 bigint。`text` 获得
  `compare`（码点顺序——正确地把星平面点排在 U+E000 之上，而 UTF-16
  比较会排错）、码点反转与 `isValidUtf8`（RFC 3629 完整：过长、代理、
  > U+10FFFF、特殊的 E0/ED/F0/F4 界；每个用例与 WHATWG fatal 解码器
  交叉核对）。`hash` 获得 Adler-32（NMAX=5552 的延迟取模批处理）与
  规范 XXH64（32 字节块上的 4 lane 条带、种子变体、字符串入口），两者
  都对独立编写的 BigInt 参照、在每类缓冲长度上验证，已发布的锚点摘要
  在测试中计算而非信任。`random` 是新单元：splitmix64 种子化的
  xoshiro256**、精确的 53 位 [0,1) 浮点、Lemire 的无偏有界整数——流
  对 JS 参照逐位匹配 20,000 个值，全零状态被吸收。`bigint` 从 std/fmt
  的私有 30 位 limb 引擎提取（fmt 现在导入它）：fromI64/toI64、十进制
  字符串、add/sub/mul/compare/divmodSmall/移位，带与 BigInt 镜像的
  5..200 位种子网格。每个 std 单元头部以 `// version:` 行结束，由测试
  强制。

- 增量 UTF-8、CRC-64、SipHash-2-4 与有序映射。`text` 长出面向流形输入
  的 `Utf8Feed` 状态机：push 累积完整码点，第一处 RFC 3629 违规是以
  违规序列首字节定位的错误且 push 的剩余部分不喂入，`finish` 报告
  截断的尾巴，跨三次 push 的 4 字节字符与整缓冲形式解码一致（BOM 是
  数据；解码的标量以 `Array[i32]` 到达，因为 rho 0.1 无法构造 U+00FF
  之上的 char——头部文档化该形状与法则）；约 300 用例的生成网格以
  独立 JS 镜像加 TextDecoder 交叉验证检查每种切分。`hash` 获得 CRC-64
  （ECMA-182，MSB 优先，init 与 xorout ~0——已发布的裸 check 值属于
  不同的条件化，测试从同一张表钉住两者）与普通 SipHash-2-4，对键
  00..0f 的官方参考向量钉住。`omap` 是新单元：两条并行数组加 std/sort
  `lowerBound` 的有序映射——O(log n) 查找、结构变化时诚实的 O(n)
  拷贝、upsert 原位替换且旧值看得见、插入新键与移除时快照、min/max/
  bounds、按映射在构造时存储的严格弱序闭包排序——以对 JS Map 的
  2000 操作种子重放收尾。

- std 长出压缩、音频、时间与属性测试。`inflate`（约 1,050 行）：完整
  DEFLATE 解压——stored、fixed 与 dynamic Huffman 块、LZ77 后向引用
  ——带严格 zlib（RFC 1950，大端 Adler-32）与 gzip（RFC 1952，头部
  字段包括 FEXTRA/FNAME/FCOMMENT/FHCRC，CRC-32 + ISIZE）包装，每次
  调用一个成员，尾部数据被拒绝；stored-block 压缩器给出往返，文档
  载明仅在尺寸上有竞争力。十四个真实 fixture（先对 Node zlib 验证）
  与 26 个精心构造的损坏流，每个都以精确钉住的错误拒绝。`wav`：严格
  PCM 读与规范写，8/16/24/32 位，1..8 声道，i32 归一化采样双向精确
  （16 位对 JS RIFF 参照逐位精确）。`time`：带检查（Option）与饱和
  算术的 `Duration`、floor `divModBy`、对全部 i64 天数精确的民用日期/
  时间转换（闰年规则包括 1900/2100/2000/2400）、双向严格 RFC 3339
  ——8000 用例密集往返、日历验证、闰秒拒绝。`props`：带收缩的种子
  生成器（整数趋向 0、数组变短、字符串趋向 'a'）与报告第一个失败
  用例收缩到极小的检查运行器；套件自己用它钉住 inflate 与 time 的
  性质。`text`（v1.0.0 -> v1.1.0）长出 UTF-16 码元输出与严格 UTF-16
  回读（孤立代理在其码元下标处拒绝），以及双向 Latin-1，越界码点是
  其字符下标处的错误——绝不是静默破坏。CRC-32 已在 `hash` 中；inflate
  对它验证（zlib 加 Adler-32），确定性法则在每个单元头部。README 的
  std 表计 23 个单元、约 12,800 行。

- 可调用模块表面的可靠性与契约测试。十九个经真实流水线的测试钉住
  生产契约：不需要宿主的模块什么都不导入并以空导入对象实例化（单元
  main 与库构建）；状态 `main` 恰好需要一个导入；裸 `wasmtime run`
  在无链接器标志时工作（无引擎时干净跳过）；一个模块的两个实例保持
  每实例的堆与全局；约 250 次标量导出调用与 JS 镜像逐位一致，每次
  之后存活对象为零；六次越界调用抛出恰好带 kind-1 记录（测试读回）的
  RuntimeError；200k 迭代的堆 churn soak 把内存保持在一页（free list
  完美复用）；三个构建两次编译逐字节相同；手写的节解析器钉住 `name`
  与 `rho_abi` 自定义节的内容，包括完整的导出签名列表。作为观察契约
  文档化：wasm 陷阱恰好抛弃被中止调用的分配，除零陷阱不填陷阱记录。

- 模块表面契约在 Chrome 中运行。浏览器契约套件经仓库的 DevTools 协议
  驱动无头 Chrome，模块在 Node 中经真实流水线编译：跨每个边界标量的
  60 次边界导出调用返回精确的 JS 镜像值（浮点以 IEEE-754 位模式跨越
  JSON 桥，因此 NaN、-0.0 与 subnormal 保持精确；i64 作十进制字符串），
  每次调用之后跟一次零存活对象检查；越界导出调用抛出恰好
  WebAssembly.RuntimeError，其 kind-1 陷阱记录与 Node 引擎对相同字节
  与调用写下的记录深相等，之后的干净调用照常计算；一页中两个实例保持
  独立的堆、泄漏计数器与陷阱记录；返回状态的 `main` 拒绝空导入对象，
  Chrome 与 Node 抛出点名缺失配对的相同 TypeError——测试钉住这个
  跨引擎事实。Firefox 与 Safari 不在此工装的范围内，文件如此声明。
  共享的浏览器驱动曾留下失控的守卫计时器（每次页面打开一个 20 s 加载
  守卫，每次关闭两个 5 s 竞速计时器）；在落定路径上清除它们使新套件
  从约 21 s 的拖延降到 1.6 s，网站套件同速加快，挂起路径不变。

- 覆盖审计发现未钉住的契约被钉住。全部五条导出限制诊断（与
  memory/_start/__rho_live_objects 的保留名冲突、非标量参数、非标量
  结果、泛型导出、结构体/枚举/trait 上的 `pub`）保住消息、代码与
  span，外加两条闭包移动赋值错误（闭包移动过的结构体不能被赋值或
  字段赋值；引用捕获的字符串保持可赋值）与检查顺序法则：moved 错误
  胜过 immutable 错误。两条 OOM 邻接的可靠性契约：非 main 导出调用
  内部的 OOM 中止在陷阱后留下可读的 kind-2 记录，位置字为零（分配没有
  源位置），以及经 `new Module` + `new Instance` 以空导入对象的同步
  实例化——AudioWorklet 路径——工作。检查器诊断 span 此前仅按消息
  钉住，现在由七条代表性钉住保持到违规记号/表达式（类型不匹配的
  初始化器、未定义变量、重复函数、缺失方法、非穷尽 match、被拒绝的
  转换、错位的 `?`）。LSP 位置是 UTF-16 码元偏移：一个代理对被双向
  驱过 spanToRange 与 positionToOffset，并在星平面字符之后断言诊断的
  范围——码点计数的回归会使每个位置偏一并给错误的记号加下划线。

- 带锁定基线的性能实验室。四个内核——mandel、fir、luma、fnv——以相同
  算法实现三次（rho、Rust 到 wasm32-unknown-unknown、JavaScript），校验
  和在默认与小参数下三者逐位一致。`lab/run.mjs` 在 V8 与 wasmtime 上
  预热后测 best-of-5，并把 compile/instantiate/first-call 启动、模块
  字节与内存增长记录进 `lab/results/baseline.json`，带机器行与方法；
  `tools/lab.test.mjs` 重编译并重跑小内核，断言金标准，并以基线
  x 1.25 守卫模块尺寸。基线（Apple M4 Pro、Node 24.1.0、wasmtime 40、
  2026-12-12）：mandel rho 为 Rust 的 0.92x，fir 4.84x，luma 3.53x，
  fnv 1.15x。fir 内核的校验和现在经 `f32::toBits()` 读取每个 f32 输出
  的 IEEE-754 位模式，取代前位转换编译器强加的 103 行算术重构——金
  校验和逐位相同，重构成本离开 rho 的 FIR 时间。

- fuzz 工装生成整个语言，格式化 oracle 运行程序。语法生成器现在覆盖
  它从未产出过的表面：载荷枚举上带通配、绑定、守卫、或模式与范围分支
  的 match；带多实例化的泛型函数与泛型结构体；带 None 路径的
  weak_new/weak_upgrade；遵守回绕与移位法则的 Bytes 循环；捕获堆值的
  闭包（string/array RC 捕获、struct 移动捕获、装箱 mut 单元、嵌套
  工厂）；带 `+` 与 `+=` 的字符串构建循环；转换法则；Result 上的 `?`
  链；以及带确定性纯 JS 宿主实现的 extern 声明，15% 是死的，使导入
  摇树得到演练——每个聚焦生成器对真实检查器 100% 编译，3000 种子
  实测。格式化 oracle 超越重解析-span-注释：当程序可运行时，格式化
  文本被编译运行，必须匹配原程序的 stdout、返回值与存活对象数
  ——2000 种子门下 751 次真实比较，跳过按原因计入摘要。soak：20k 混合、
  20k 纯变异、60k 变异狩猎，全绿。

- claimcheck 探针套件随它守卫的表面一起生长——TRAP 期望模式、越界
  哨兵、内联探针，以及对真实 JS 宿主导入运行程序的 EXTERN-RUN 模式
  ——在 2026-12-13 的 `node tools/claimcheck.mjs` 运行中计 230 个
  探针，全绿。

- 编辑器呈现浮点并解码运行期失败。f64/f32 接收者的点后补全列出十三
  个方法与 `toBits`，签名宽度正确、文档中写明 wasm 法则；两个
  `from_bits` 内建加入标识符补全并陈述往返法则；悬停浮点方法调用或
  `from_bits` 调用显示精确签名——lsp 分析包中的一张共享表同时喂养
  服务器与 playground，拼法在写数据前对检查器的 FloatMathOp 集合验证。
  playground 与网站解码陷阱记录而不是打印引擎的裸 `unreachable`：
  带失败站点对页面所编译源解析到行:列的越界下标与长度、被拒绝的
  分配尺寸、除法故障的除数、深度上限与到达深度，以及从字符串池读回
  消息的断言失败——与 `rho run` 打印的相同字句；编译器未插桩的引擎
  陷阱保留引擎自己的消息，源码随 worker 消息传递使 worker 路径也能
  解析偏移。

- `examples/25-word-frequency.rho` 加入展示：一个走文本、经 `Option`
  匹配把单词数进 `Map`、迭代快照对、经 `Cmp` impl 对结构体数组做插入
  排序的真实程序——0.1 的特性一起演练，`expect-print:` 头把两个运行器
  中的精确输出钉住。网站的中文文案经母语阅读获得三处流畅性修复。

- `todo.md`，生产路线图：仓库据此打磨的分阶段计划——各节按依赖排序
  （宿主可调用模块、类型化互操作、摇树、代码生成、语言特性、标准库、
  实时/线程/SIMD、可靠性、平台库、工具链、开发者体验、发布门），每节
  带自动化退出标准、2026-12-12 的实测基线与所有者的决策清单。

- `std/test` 作为 rho 程序的记录式测试套件加入库：一个 `Suite` 值
  穿过检查传递（random.rho 的状态传递风格），每个检查把其失败行追加到
  套件的共享数组并回答推进后的值，因此一次程序运行计下每个失败而不是
  在第一个处陷阱——与语言的 `assert`（以带位置的陷阱与字面量消息停止
  程序；头部说明哪个工具适合哪件事）刻意互补。每种检查的失败消息由其
  驱动逐字符钉住（"label: want 5, got 4"、引号内的字符串、字节的
  长度、恰在两个 double 都可计算时的"(off by N ulp)" ulp 计数——绝不
  出现在 NaN 旁），`eqF64` 拼出 IEEE 相等法则（`==` 加双方 NaN，因此
  +0.0/-0.0 通过、无穷只等于自己），`ulpDiff64` / `approxF64` 给出
  数值测试一直在 JS 里手算的符号-幅值 ulp 度量：经语言的 `toBits()`
  取位，同号内距离为 |magA - magB|、跨号为 magA + magB（+0/-0 相距 0，
  -min-subnormal/+min-subnormal 是 2），在 i64 最大值处对 -max/+max
  角落饱和，NaN 在 `None` 中返回，`absTol` 作为文档载明的近零出口
  （NaN 容差只关闭该出口）。套件以 `exitCode(s)` 结束，使 `main` 的
  结果就是进程退出状态，种子网格对独立 JS DataView 参照在 IEEE 角落
  （零、subnormal、极端、NaN 载荷、随机位模式）镜像两个浮点函数。

- `std/fmt` 长出指数浮点形式：`f64Exp` 打印 `d.ddde±X`，点后 `prec`
  位，在整个 double 范围上与 Node 的 `Number.prototype.toExponential`
  逐位一致——与定点形式相同的单次舍入 bignum 构造，推广到值自己的
  尺度。十进制指数 g（10^g <= |x| < 10^(g+1)）被精确计算，通过对
  十的幂的 bignum 比较（浮点估计只为修正遍历定界），数字为
  round(|x| / 10^g * 10^p)，平局按定点形式的远离零，因此 prec 3 的
  1.0625 是 "1.063e+0"，-1.0625 是 "-1.063e+0"；顶部的舍入进位把指数
  上移并丢弃最后一位（prec 0 的 9.95 是 "1e+1"）；指数按 Node 的方式
  拼写（`e`，或按进制 16 惯例在 `upper` 时为 `E`，总有符号，从不填充：
  "1e+5"、"1.00e+21"、"5e-324"）；符号法则是定点形式的（负数保留
  "-"，-0.0 无符号，`plus` 只在没有 "-" 的地方加 "+"）；零打印成
  "0.00e+0" 形状；nan/inf 保持裸露。`fixedDigits` 重构进共享的
  `decompose` + `roundScaledDigits` 核心，使两种形式经同一条精确路径
  舍入（q < 0 方向到达 bigint 的除法侧：对 5 的 d 次精确除法与单次
  比较 2M >= (2Q + 1) * 5^d——任何地方都没有双重舍入）。种子网格
  （横跨每个数量级类的 300+ 值，加上切分位上的精确二进制平局与
  手工挑选的困难法则）把每行与 `toExponential` 比较——零分歧——驱动
  把填充/加号/大写拼法对共享宽度法则钉住。

- `std/sort` 获得第 6 节点名而单元缺失的两个集合主力。`retain(a, keep)`
  原位压实（`fill` 旁边第二个文档载明的变异函数）：保留的元素按输入
  顺序滑到前面——保留是稳定的，与 `sortBy` 完全一致——数组截断到新
  长度，计数返回，拷贝的数组值共享压实（文档载明的集合别名法则）。
  `concat(a, b)` 追加进新数组，两个输入不受触碰，`slice(a, start, end)`
  在 `text::substring` 为字符下标拼出的同一界法则下拷贝钳制的子范围。
  驱动钉住稳定性证明、别名视图、空法则与未触碰的输入；单元版本升到
  1.1.0（fmt 一同）。

- 模块×WASI 故事的 std 侧在每条腿上钉住，并在读者相遇之处陈述。
  interop 探针以真实 CLI 构建导入 `std/json` 的单文件程序，以四种方式
  运行同一字节——`rho run --wasmtime`、裸 `wasmtime run`（无标志）、
  裸 node:wasi 与浏览器垫片——从每个钉住相同的 stdout 行与退出状态，
  外加产物的导入节（只有其形状需要的 WASI），它现在还钉住诚实的
  拒绝：同一源的 `--oom-hook` 构建导入 `rho.oom`，裸 wasmtime 无法加载
  它，点名 `rho::oom`（`rho run --wasmtime` 在任何派生之前拒绝同一
  模块——CLI 套件已有的钉）。CLI 套件在自己的层级加入同一法则：
  导入 std 的脚手架产物在裸 wasmtime 下运行，单文件
  `rho run`/`rho test --wasmtime` 与清单流程完全一致地解析 std。vite
  插件的套件在 dev-server 路径上也钉住 `stdRoot` 模式（内嵌根可服务，
  `null` 失败并点名 `std/json`），与已有的构建与浏览器钉并列。
  `spec/overview.md` §7 现在就地陈述 std 法则——导入在编译期摊平，
  因此使用 std 的程序在下游不是特例——指南的模块一节以英文与中文
  携带同一段。

- 基准测试数字一条命令、一条数据路径。`pnpm bench`（workspace 根脚本）
  现在驱动性能实验室的跑分器扫过内核套件：一次测量写入
  `lab/results/baseline.json`，同记录另存日期副本
  `lab/results/bench-<日期>.json`，并刷新预构建的 Rust 模块（`--out`
  跑法不变）。站点构建直接渲染这份存档——prepare.mjs 依实验室
  自己的内核注册表校验它（缺失、损坏或与注册表脱节的 baseline 会让
  构建失败并点名 `pnpm bench` 重测，而不是悄悄沿用旧数字）并产出
  `app/data/generated/bench.json`。落地页的实验室表格由它生成——
  手编的行与手写的测量日期消失了（此前 zh 注释还停在 2026-12-13 而
  EN 注释与数据都已是 2026-12-15；现在日期随数据走、两种语言一致，
  导语里过时的逐内核断言也移进了生成的表格）——新的 `/bench` 页面
  渲染完整记录：内核套件按存档精度（rho、Rust→wasm、JavaScript、
  wasmtime、两个比值、模块字节）、机器记录与方法按结果文件原文陈述，
  外加启动/内存表。每个渲染的数字都带着测量日期；表格单元格无语言，
  表头与注释双语。导航在每个页面新增基准测试入口，站点测试把两个
  页面的表格逐格钉到 bench.json 上。

- **错误管线三糖：变体即函数、`?` 的 From 转换、轻量闭包** —— 横在
  每个跨错误类型调用点的三个逐行负担缺口，各自可独立落地，落地前全部
  经探针验证。变体即函数：单载荷枚举变体写在期望 fn 类型 `(P) -> Enum`
  的位置上，它就是构造器——`Result::Err(5).mapErr(E2::A)` 把 `E2::A`
  编译成与裸函数名同一个零捕获闭包形状（提升的函数体围绕其唯一实参
  分配变体；内建泛型也算，所以 `Result::Err` 在钉住类型实参的期望之下
  命名 `(E) -> Result[T, E]`）——多载荷变体以点名的 E0205 声音拒绝
  （"有 N 个载荷；像函数一样调用它"），任何错过载荷的期望保持原声。
  `?` 带转换：`impl From[E] for F { fn from(e: E) -> F { ... } }`（源
  类型写在 trait 名上，一个非 self 的 `from` 方法，每对一次转换）在
  每个操作数错误类型与外围函数不同的 `expr?` 处被征询——下降器在
  提前返回路径上恰好插入一次 `from` 调用，跨错误管线从此丢掉它们的
  5–13 行 match 阶梯，堆载荷以普通 RC 纪律穿过桥（result-main 的失败
  尾声打印转换后的值）——无 impl 的拒绝把既有的点名声音扩展到报出
  双方类型与桥接头（"no From[E] for F"）；impl 头部自己的法则是新的
  E0219 族（间隙连续到 E0219；常量族拿了 E0217，mut-self 落地拿了
  E0218），`trait From` 保留，`impl Trait[X] for T` 对其他每个 trait
  拒绝。轻量闭包：`fn(a, b) => expr` 写在实参位置（带注解的 let 与
  返回也算）时，从期望 fn 类型取参数与返回类型——与字面量糖元数
  所骑的同一条期望类型流——下降为带注解拼交所命名的那个闭包，没有
  已知期望时以诚实的墙拒绝"给参数的 fn 类型写注解（尚未为无类型
  闭包推断）"（E0207；元数不匹配 E0208；带类型形式缺冒号保持其
  精确的 E0100 声音）。格式化器：两种新形式都按规范打印（`impl
  From[E] for F` 头部、轻量 `=>` 形式），fmt∘fmt 幂等，轻量形式的
  参数表安置不了的注释让文件原样保留（绝不丢注释）。LSP：悬停在
  闭包的 `fn` 关键字上拼出 fn 类型——轻量形式给出推断结果，那是它
  的参数类型唯一存在的地方。端到端钉死：56 条新编译器钉（变体 12、
  From 22、轻量闭包 22），逐条精确消息声音，泄漏计数为零，
  `examples/projects/errgo`（两个模块、相异错误枚举、From impl、全程 `?`、
  一张变体即构造器的回退表和一个轻量闭包比较器；编译、跑到钉死的
  104492、打印三条钉住的行、泄漏计数 0、格式器干净）、经真实管线的
  `errgo/from-conversion` claimcheck 探针，以及覆盖新形状的 LSP 套件
  保持绿。

- **`showcase/imgkit`——分层矢量设计程序，第二个展示项目，也是落地页的
  设计画廊** —— 约 3,300 行 rho，分布在七个模块（`color`、`shapes`、
  `scene`、`paint`、`svgout`、`scenes`、`main`）加三个驱动程序：声明式
  场景 DSL（`canvas W H`、`layer`、五种封闭形状与开放的 `line`，属性
  `fill op rule rot scale trans stroke cap join limit`；每一处拒绝都是
  带位置的 `SceneErr`——短原因、1 起始行号、字符偏移——与 std/parse 和
  std/svg 同一文化，钉死 16 处），架在 std/geom 的 Mat2d 之上的形状/
  图层文档模型（度数只在度数存在的那一处转弧度；样式默认值与属性循环
  经带基的结构更新阅读），合成器（`paint.rho`）把每个形状经 std/geom
  自己的填充机制光栅化成覆盖蒙版（`fillRings` 按场景的绕行法则；描边
  的轮廓按非零——描边自己的法则），并经 imgkit 的精确整数 alpha 模型
  做 source-over 混合（四舍五入量化、`(a*b + 127) / 255` alpha 合成、
  每通道 `(s*ea + d*(255-ea) + 127) / 255`——不透明笔刷逐位写入自己的
  颜色，这正是跨渲染法则所依赖的性质），按 SVG 的 objectBoundingBox
  约定逐像素中心求值的线性渐变，以及一个 SVG 孪生发射器——它的 `d`
  串经 std/svg 自己的解析器解析回画手光栅化的精确设备点——在不透明
  设计上与 std/svg 自己的渲染器逐字节一致。这套件得名的法则：同一场景
  → 同样的 PNG 字节——整条管线不读时钟、不走哈希表——由 demo 入口的
  渲染两次编码两次重放与管线驱动的 DET 行实时钉住。测试方式与 std
  单元一致（`tools/imgkit.test.mjs` 把每个驱动编译成真实的多文件
  工程）：管线驱动的 26 行法则（alpha 向量、变换次序、z 序覆盖与混合、
  渐变的精确逐像素字节、穿过蒙版机制的绕行法则、椭圆与描边几何、
  下面的 sweep 修复所恢复的圆头法则、跨渲染与确定性布尔量）外加
  16 处带位置的拒绝；每个设计的黄金校验和行（PNG 字节 + crc32 +
  xxh64 + SVG 孪生的尺寸/校验和）；站点驱动程序 `@@name WxH` 标记的
  base64 PNG 与黄金互查；demo 入口端到端；编译两次同一 wasm 的钉；
  每个 `.rho` 文件格式器干净；每次运行无泄漏
  （`__rho_live_objects() == 0`）。落地页新增设计段：构建期把站点
  驱动程序经真实多文件管线编译并运行，把四张设计以 data URI 嵌入，
  走 `@math` 所用的同一标记法则（未展开或手工添加的
  `<!-- @imgkit-cards -->` 标记会让构建失败），每张 PNG 的文件头
  在出厂前与自己的标记核对。路上发现并修复：std/geom 的圆头线帽
  把弧扫进了反方向、啃进了笔画（见修复）。

- 三条 claimcheck 探针经真实管线钉住这个展示项目：`imgkit/pipeline-law`
  （管线驱动程序的标准输出，含拒绝）、`imgkit/golden-png-bytes`
  （四张设计的校验和行）与 `imgkit/site-art-no-leak`（@@ 标记的
  base64 PNG，各自无泄漏）——claimcheck 运行器的 `SHOWCASE` 装载器
  从 mathpaper 模块推广到任意展示模块（`SHOWCASE <module> <driver>`），
  展示项目的探针从此与 mathpaper 的注册方式相同。

- **展示项目调查的 std 工效学行以 std 工作落地** — 调查的第 7、8 两行（都
  被 mathpaper 排版器撞上）成为真实的 std 面，催生它们的发射器也退掉了
  自己手写的拼写。

- **std/text 的字符谓词改收 `char`**（text 1.4.0 -> 1.5.0，破坏性——签名
  变更按 0.x 法则搭次版本的车，尚未发布任何东西）：`isAsciiDigit`、
  `isAsciiHex` 与 `isAsciiWhitespace` 现在直接接受字符本身，此前它们收
  `i32` 码点，把每个按字符调用的调用方都推进 `as i32` 强转或手写范围
  判断；`isAsciiAlpha` 一并加入（正是那些调用方手写的命令名字母表测试）。
  签名法则写在模块头里：谓词是字符形状的，收 `char`；std 唯一保留的
  i32 拼写是 `std/hex::digitVal`，有意为之——它是十进制值的表查询
  （字符码进、数字出），不是谓词。字节级扫描器（std/json 的行走、
  demo/tools/rholex）在解释点用 `c as byte as char` 转换窥到的字节：Latin-1
  法则把每个字节 0..=255 放在自己的码点上，而拼作 -1 的 EOF 经低 8 位
  骑到 U+00FF，不在任何接受集合里，所以每一条有记载的答案都原样活过
  转换。全语料采纳：std/json（10 处调用）、demo/tools/rholex（20 处）、
  showcase/mathpaper 的解析器（数字段与 `isLetter` 辅助函数改用
  `isAsciiDigit`/`isAsciiAlpha`——五处手写范围判断退役）。std 套件的
  边界钉（`dg=`/`hx=`/`ws=` 行）保留各自数字行并新增 `al=` 字母行，
  且每行都带 EOF 骑行案例。claimcheck 探针
  `std-law/char-predicates-byte-ride` 经真实管线端到端钉死转换法则：
  一个 Bytes 走遍接受集合与两侧边界字符（其中有一个真正的 0xFF 字节
  ——转换后与 EOF 骑行不可区分，且两种身份下都不在任何接受集合里），
  末尾一位即 EOF 本尊，随后是不经强转的字符路径，全程无泄漏。

- **std/fmt::fixed(v, decimals)**（fmt 1.1.0 -> 1.2.0，增量）：调查登记
  缺失的发射器定点十进制形式。在精确定点路径的一次性舍入数位上给出
  恰好 `decimals` 位小数（四舍六入五远离零、逐位对齐 toFixed、共享的
  0..=27 定义域），并带上定点路径有意没有的那一条法则——THE SNAP：
  舍入后幅值为零的值丢掉负号，所以 -0.001 取 2 位是 "0.00" 而非
  "-0.00"，而切点上的平局仍先远离零舍入（-0.5 取 0 位是 "-1"），IEEE
  的 -0.0 保持无符号。不带 Spec（发射器的字节不要宽度、不要加号、不要
  补零）；nan/inf/-inf 裸印，诚实的定点形式在 1e21 处也不设指数截断。
  `fmt::f64` 本身不动——它的 "-0.00" 拼写就是 toFixed 的，逐位钉死。
  showcase/mathpaper 的渲染器采纳它：手写的整数百分比 `fmtP` 删除，
  每个坐标都经 `fmt::fixed(v, 2)` 打印，黄金 SVG 逐字节钉死、两条管线
  SVG CRC-32 不变——这证明了精确的一次性舍入数位在发射器全定义域上
  等价于旧的缩放整数舍入。宿主孪生：fmt_api 钉住 snap 拼写，带种子的
  toFixed 网格用「snap 后的 toFixed」JS 孪生驱动 `fixed`（同一网格
  构造器，snap 被行使并被断言）。claimcheck 探针
  `std-law/fmt-fixed-snap-law` 经真实管线钉死整条法则——分歧对并排
  （f64 的 "-0.00" 挨着 fixed snap 后的 "0.00"）、切点平局先舍远离
  再 snap、无符号零、进位、无截断的 1e21 形式、钳到 27 位的上限、
  裸的特殊值——全程无泄漏。
- **结构体字面量中的字段双关（field punning）** —— `P { x, y }` 现在是
  语言形式：结构体字面量里（以及结构体更新列出的字段里），一个裸标识符
  字段表示 `field: field`，字段名绑定作用域里同名的值，于是构造器读起
  来就像它收集的那些局部量（`Vec3 { x, y, z }`，此前每个书写处都要拼
  `Vec3 { x: x, y: y, z: z }`——两个展示程序里都出现了几百次）。解析器
  只在结构体字面量无歧义的位置接受裸标识符字段（与长写法相同的头部位
  置：`P { x }`、`P { x, ..base }`、语句位置、实参），并把每个双关在
  名字自己的 span 上脱糖为长写标识符，于是检查器的字段类型检查与普通
  的「无此字段」和类型不匹配声部、RC 遍与下降看到的都是双关所缩写的那个
  表达式，逐字节一致——双关就是长写拷贝，没有新的所有权语义，claimcheck
  探针钉住双关 IR 与长写孪生逐字节相等。作用域法则：双关要求该名字可以
  解析为作用域中的绑定；唯一的诊断扩展是既非结构体字段也非作用域绑定的
  裸标识符——`'z' is not a field of struct 'P' and there is no binding
  'z' to pun`，一条定点错误取代长写的一对（无此字段 + 未定义变量）；
  是真字段但没有绑定的裸名字得到普通的未定义变量声部，是绑定的双关名
  字得到普通的无此字段声部。结构体模式保留自己的简写（裸字段绑定一个
  新的局部量），两种裸标识符形式永不相交。格式化器的规范形式：双关与
  长写都是合法输入，写下的形式被保留——双关字段打印为双关，长写
  `x: x` 不归一化成 `x`（与 rustfmt 一致；双向钉死，fmt∘fmt 幂等，
  绝不丢注释法则不受影响）。LSP 把双关字段留在长写字段的类别上：语义
  token 把双关字段涂成 `property`（一次使用而非声明），`..base` 表达
  式仍是变量；悬停在双关字段上给出字段悬停（`(field) P.x: i32`）；跳
  到定义落在字段声明上；字段名补全把双关字段计为已提供（`P { x, `
  不再提供 `x`），而长写值（`P { x: y, `）不会。`examples/79-struct-punning.rho`
  以钉死的输出展示该形式，`spec/overview.md` 的复合类型条目写明语法、
  作用域法则与规范形式决定。钉：21 条 punning 测试套件（解析器头部、
  脱糖形状、双关初始化的书写序、泛型与值结构体体、扩展与普通诊断声部、
  拒绝路径不变、格式化器法则）、LSP 表面套件，以及 claimcheck 探针
  `structlit/field-punning-law`——重双关的构造路径经真实管线，IR 与长
  写相等，泄漏检查 0。


- **集合工效学落地：内建 Array 相等、八个 Array 方法、std/arrays + std/iter** ——
  能力调查的 P1-9 与 P1-10 两行。内建结构相等（`==`/`!=`）如今对 `Array[T]`、
  `[T; N]` 与 `Bytes` 生效，走元组比较自己的元素法则，每类结构载体一次拼写：
  长度不等不碰元素即答 false；长度相等则逐对行走元素（字符串按内容、Bytes
  按字节、嵌套数组与元组递归）；struct/enum 元素——即使带着 `impl Eq`——也在
  编译期以元组措辞的消息拒绝，因为合成比较内部的元素比较尚未接通用户 impl。
  `[T; N]` 逐成员比较（定长数组是内联组，展开是直线比较，无循环）；`Bytes`
  骑哈希表自己的借用键比较器。Array 方法面新增 `insert(at, v)`（push 的增长
  法则，尾部上滑，最终存储携带边界记录）、`removeAt(at)` -> T（take 带同一
  边界记录族——空数组陷阱 "index 0 out of bounds (length 0)"，pop 的空法则
  推广到点名的下标）、`contains(v)`/`indexOf(v)`（等值行走，值无谓词；不支持
  的元素类型以点名的搜索消息拒绝）、`first()`/`last()` -> Option[T]、
  `clear()`，以及 `truncate(n)`（std 钳位法则：n 钳进 0..len，从不陷阱，
  堆上的尾部经 pop 的法则死亡）。八个方法全部写进内建表（d.ts ABI 法则
  骑在其上的参数名），LSP 双向以元素类型替换补全，编译器套件钉住每条
  法则，含陷阱记录与无泄漏。std 侧：std/arrays 1.0.0（concat/slice/copyOf
  自 std/sort 1.2.0 -> 1.3.0 迁出，三个 `sort::` 拼写保留为委托别名，调用方
  零破坏；外加 `repeat`、钉死步进法则的 `range`——步进 0 答空、方向到不了
  终点答空、终点不含——以及 `joinChars`，std/text::join 的 Array[char] 孪生，
  后者保持它一直是的 Array[string] 拼写），以及 std/iter 1.0.0（Array[T]
  上的急切组合子：map/filter/fold，三个具体求和 i32/i64/f64 并在单元头部
  诚实标注无数值 trait 的范围，maxBy/minBy 按调用者的严格弱序带首见相等
  法则，count/any/all/position，钳位的 take/drop，reverse 委托 sort 的，
  forEach；没有懒惰迭代器——单元头部自己陈述每组合子一次分配的法则，
  链式管线驱动钉住零存活对象）。驱动 std/tests/arrays_api.rho 与
  iter_api.rho 钉死精确标准输出且无泄漏；两条 claimcheck 探针
  （std-law/arrays-unit-surface、std-law/iter-unit-surface）把两个单元经
  真实管线走完。tools 钉住驱动，版本审计带上两条落地行与 sort 的次版本；
  站点的单元清单、标语与卡片需求（sort 如今够到 std/arrays）在 39 单元
  处保持同步。compiler 3146/0（含 37 条新集合相等钉），lsp 以方法面行
  替换保持绿，claimcheck 486/0。

### 变更

- **playground 占满整个视口**——页面布局变成全高应用框架（一个由
  `body:has(.pg-main)` 限定作用域的 CSS 块）：playground 路由上文档
  永不滚动，编辑器以 140px 为下限拿走剩余高度、各面板内部滚动，手机
  断点保持单视口高、只有一个内部滚动器，不支持 `:has()` 的浏览器保留
  页面流回退，其他页面一概不动。几何验证桌面明暗与手机零溢出；框架
  内一次真实编译+运行确认 worker、时限与引擎行为不变。
- **单行 `if` 表达式在格式化器下存活。** `let i0 = if seg == 0 { 0 } else { seg - 1 };`
  此前在每个宽度下都重印成五行，于是格式器干净的代码为了保住小条件
  绑定的可读性长出了辅助函数——showcase/mathpaper 的
  `boxAsc`/`boxDesc` 正是为这堵墙而生。打印器在作者一行写下且装得进
  100 列预算时把链保持在一行（语句级宽度法则量的是整条平线，而一条
  任何断点都缩短不了的溢出行按原样保持单行形式）；超出宽度时链按
  既有的分支法则断行。这条法则只单向运行：跨行写下的链绝不被合并成
  一行，花括号内的注释仍然强制多行形式（安置在自己那行，绝不丢失），
  且 fmt∘fmt 双向幂等。整条链一起决策——一行写下的 `else if` 阶梯
  作为整体保持扁平，而一个多行的链接让整个阶梯保持多行。fuzz 的
  char 生成器现在也写单行 if（每千程序约 194 个，由 `--emit-rate`
  量得），AST 相等与幂等预言在同一批 4,000 个种子上保持成立。
  格式器套件双向钉死，语料采纳了扁平形式：两个字形度量辅助函数已
  删除，其调用点把 if 内联为单行绑定，展示项目管线渲染的公式不变。
- **`Bytes` 拼接以点名路径的方式拒绝**——检查器对 `Bytes` 操作数上 `+` 与
  `+=` 的诊断报出受祝福的拼写，而非泛泛的数字操作数措辞："cannot concatenate
  two 'Bytes' values with '+'; append into one buffer with std/bytesio's
  extendFrom instead"（非 Bytes 的右操作数拿不匹配孪生）。拒绝本身是刻意的、
  未变——row-10 的决策：调用者自有缓冲上的 `std/bytesio::extendFrom` 就是拼接
  路径，而 `Bytes += Bytes` 内核将是新运行时去换 `Bytes.push` 已经就地摊销的
  东西，所以 `+` 表保持数字，诊断携带指引。
- README 的 std 体量声明改为重新实测而非沿用旧数：逐单元的 `Lines` 列与总数
  （34 个单元约 20,600 行，取代漂移后的约 20,470——34 个单元中的 24 个已漂移，
  `nn` 最严重，约为印刷值的两倍）现在携带 `wc -l std/*.rho` 在本树上给出的计数、
  逐格取最接近的十；仓库布局表也列出探针目录（如今是 `lab/probes-archive/`）——早期的一次性测量挂具与编译器
  注释引用的 perf-attribution 实验源——此前有跟踪却在布局表中不可见。
- 计算型填充的预 sizing：全新数组加一个每次迭代存一个计算标量的计数 push
  循环——lab 的 fir/fnv 填充形状，以及每个"按已知尺寸逐元素手工攒缓冲"的
  循环——现在编译成一次精确容量的分配加带边界证明的元素存储，不再走倍增
  push 序列，长度在循环后一次写入。改写复用 `Type.new(n)` 糖带来的预分配
  构造器（无新运行时代码），并发出与范围分析消解相同的带边界证明的存储
  形状，因此循环提升与强度削减把改写后的循环当作手工预分配代码对待；要求
  该存储形状的 LCG 递推展开第一次得以与改写后的填充组合。均匀常量填充保留
  单指令 `memory.fill`（批量填充改写不动且先跑）；堆值 push、移动边界、带
  守卫的循环体以及识别无法证明的每个形状都保留 push。实测（同一进程交错
  A/B 对比改动前编译器，每次调用校验和逐位一致，2026-12-17，争用机器
  ——墙钟为暂定，页数精确）：峰值线性内存 fir 685 -> 257 页（−62.5%），
  fnv 45 -> 17（−62.2%），luma 与 mandel 不变；墙钟 fnv 五轮 −27%..−55%
  （中位约 −41%），fir 每一轮都是负数（−2%..−12%，其填充约占运行时的
  10%），luma 与 mandel 在噪声带内。模块字节在内联存储循环与同改写组合的
  LCG 展开复制填充体之处增长（fir 4875 -> 6036 B，fnv 4490 -> 4788 B）。
  由新的 `opt/presize-fires` claimcheck 探针与 17 个编译器测试钉住（对
  push 语义的值同一孪生穿过 LCG 展开的组存储、零/负边界、填充后追加、
  以及拒绝边：均匀常量、堆值、二次调用、span 写入或移动的边界、带守卫的
  循环体、非规范步长、第二个填充循环、非全新接收者）。
- std 源代码在旧写法恰好是某个整数位内建的手工模仿之处，改用编译器的位内建
  拼写：`std/bitset::count` 删去 SWAR 展开，每字一个 `popcount`；`std/hash`
  的 CRC-32 表/寄存器步、CRC-64 的寄存器字节、XXH64 的 avalanche 移位与
  SipHash 的轮旋转变成 `shr_u`/`rotl` 调用，移位-移位-或的辅助函数
  （`xxhRotl`）随之消失——每个移位量都是 1..63 里的字面量，单指令形式处处
  精确；`std/random` 的 splitmix64 异或移位、f64 抽取与 mulhi 的 32 位半积
  变成 `shr_u`，xoshiro 输出旋转变成 `rotl`（两个移位-移位-或辅助都删了，
  只剩一种拼写）；`bytesio`、`wav`、`image`、`inflate` 与 `base64` 的字节
  写入器把过去的 `x >> k & 0xFF` 换成推入 `shr_u(k)` 抽取（每次存储只留低
  8 位，字节完全相同）。摘要值、数据流与生成文件由现有套件钉住不变——
  固定的 xoshiro 序列、XXH64/CRC-64 检查值、往返编解码——过去要多条指令
  的习惯写法，如今 `popcount` 或 `shr_u` 就是一条 wasm 指令。
- 站点上每一张可运行的 rho 代码卡都能在演练场打开，文档页读起来也像文档了。
  每张卡的标题条带着构建期生成的“在演练场运行”入口——guide、示例画廊、落地页
  导览、spec 与 std 的卡，外加 interop 的 vite 三文件项目组（组内每张卡打开整个
  三文件构建）——其 href 把卡片所展示的源码装进 `?code=` 查询（根文件一个
  `code=`，多文件卡每个窗格一个 `file=` 参数），因此链接无需 JavaScript 即可
  工作，演练场的引导代码在挂载时载入程序；带 extern 的 `src/app.rho` 卡是唯一
  没有链接的 rho 卡——站点的 run worker 不绑定 `env` externs，跑不了它。代码卡
  还获得 Copy 按钮（复制卡片所显示的精确源码；多文件卡按 `// file:` 头逐窗格
  复制）。guide 与 spec 总览的正文改用全文本墨色渲染，不再是次要灰；卡条在
  空间紧张时控件保持一行（文件名去省略号），页面上 padded 的文案得到瘦身——
  七处注水段落删掉约三分之一的字数，每条法则与约束句都保留，中文镜像同车。
- 展示示例做了一轮质量打磨，从 `01` 到两个新文件：逐个审查标题是否讲清它教的
  东西、是否单主题、注释是否教学而不灌水、std 用法是否地道。`02` 撤下硬塞进去
  的重载教学（现在是 `52` 的主题）；`20-strings` 重写为点名它演示的字节与字符
  法则，而不是裸计数；`44-audio-chain` 与 `43-mlp-xor` 把 Result-match 金字塔
  折叠成 Result 返回值辅助函数里的 `?` 链（main 不能返回 Result，示例改为教
  这个形状——`45-nn-train` 保留四个「文档即成功」的解包辅助，别名全部删去）；
  `42-video-motion` 用 `intoBytes` + `bytesio::extendFrom` 换掉约 55 行手写字节
  管道（plane 构造器直接产出 `Bytes`）；`48-compress` 的日志行辅助函数改走同样
  两个调用，不再逐字节重取 `chars()`；`26` 的边界检查长文减半到代码没说的部分；
  讲错或误导的注释得到修正（`13` 的「course pi」、`23` 的幻影守卫、`25` 的稳定
  性法则、`31` 的循环注释错位、`12` 现在点明其括号躲开的「as 比一元负号绑得更
  紧」陷阱）；`07` 像 corpus 其他地方一样写 `name.len()`。防御式的 `0 - 1` /
  `math::acos(0.0 - 1.0)` 拼写全部消失——`-1` 与 `-1.0` 能编译，corpus 现在就
  这样写（唯一刻意保留的是 `12` 的 `(0.0 - 1.5e20) as i32`，它的括号正是课程
  本身）。每个重写文件都可编译、按钉住的输出运行、且格式化干净；除随示例一起
  重新推导的 expect（`02`、`20`）外，输出逐字节不变。
- `rho_abi` 自定义段携带每个导出函数的源码参数名，生成的 TypeScript 表面照实
  拼写。ABI 版本 2（未发布前的干净破坏——版本 1 只带类型，因此 v1 模块的声明
  无法用源码名拼写，读取器拒绝 v1 段的方式与拒绝前发布布局完全一致）给每条
  fn 签名——导出表与 extern 导入表皆然——在每个类型的后面追加一个名字字符串：
  rho 源码里的标识符，编译器自有的 plumbing 条目为空（从不声明）。原始声明
  （`rho build --dts`）、ES 模块 glue 的声明与其 TypeError（`rho build --web`、
  `--lib`、vite 插件为每个 `.rho` 导入生成的 `.d.ts`）都按段里的名字拼参数——
  `pub fn setPin(pin: i32, high: bool)` 声明为 `setPin(pin: number, high:
  boolean)`，错误调用的消息说 `parameter 'pin'` 而非 `arg0`——段里没给名字的
  参数（手造模块的空名、保留字、同一签名里先出现的同名参数）回退到位置拼写
  `argN`，回退法则经一个共享辅助函数走遍所有 flavor，拼写无法漂移。manifest
  的 `[web.views]` 键刻意保持位置化（`arg0`、`result`）：无论源码参数日后怎么
  改名，manifest 的含义都钉在同一个槽位上。生成的 `.d.ts` 头部在每个产物里
  陈述跨模块命名法则（两个模块的文件赖以共存的模块前缀类型名），`--lib`
  故事的测试端到端证明整条法则：一个 strict TypeScript 应用导入两套库产物——
  一个从文件名干取名、一个从包名取名、绝无共用的泛化名——在 `tsc --strict`
  下类型检查通过，经具名参数调用两个模块并断言答案。
- 网站导航成组，落地页变短。顶栏逐页手写的链接清单——每个页面重复书写
  同样的十个条目——收敛为一个 chrome 级结构、四个稳定类别，每个页面完全
  一致：学习（指南、规格、示例）、参考（std、API、基准）、生态（互通、
  演练场）与项目（更新日志、GitHub）。桌面端每个类别是一个带下拉面板的
  disclosure 按钮——悬停或点击打开、一次只开一个、Escape 或外部交互关闭
  并把焦点还给按钮——手机宽度下同一结构折叠为抽屉里的可折叠行，打开时
  预展开当前页所在组。持有当前页的组被标记，页面自身链接保留
  `aria-current`，键盘走查测试钉住面板打开、其内 Tab 顺序与 Escape 关闭。
  落地页保留四段——hero、导览、数字、安装——1280 宽窗口下高 6349px
  （此前 9175；手机宽 7689 对 12478）：六要点语言网格与互通预告按"与
  完整承载它们的页面重复"被裁掉（规格总览与互通页的活体演示），导览头
  保留语言总览路标，工具一节移入指南（中英双语）。顶栏的版本号标签不再
  手抄：prepare.mjs 读取 workspace 根 package.json 并生成
  `app/data/generated/site-version.ts`，chrome 渲染其 major.minor 形式，
  测试把渲染结果与同一 package.json 对钉——构建没见过的版本升级会两处
  失败。预算跟着迁移走：site.css 增加下拉面板与抽屉行（实测 13.59 KB
  gzip，上限 15），guide chunk 增加迁入的工具文案（实测 26.7，上限 29），
  landing chunk 降到裁剪后页面所承载的体量（实测 9.3，上限 11）。
- 标准库的 API 文档补齐并钉住不再回退。经 `rho doc` 自己的生成器逐格清点：
  34 个单元共 517 个顶层 pub 格子，其中 25 个单元的 65 格为空——`std/checked`
  的整个算术面（22 个函数：两种宽度的 checked、wrapping、saturating 形式，
  每个都写明确切的溢出法则）、编解码器与解析器的错误形状（`Base64Err`、
  `HexErr`、`BioErr`、`InflateErr`、`CsvErr`、`IniErr`、`ParseErr`、`JErr`、
  `WavErr`、`TimeErr`、`Utf16Err`、`Latin1Err`，以及 `ImageErr` 与 `NnErr`
  两个枚举）、值形状（`Json`/`Member`、`Deque`/`Pop`、`Heap`/`Popped`、
  `Omap`、`Gen`/`Report`、`Xo`/`Gauss2`/`Shuffled`、`Duration`/`Civil`、
  `WavData`、`BitW`、`Bitset`、`Instant`、`BenchResult`、`Spec`、`Suite`、
  `Utf8Err`、`Utf8Feed`、`Utf8Fed`），还有两个从未写文档的函数
  （`text::compare` 与 `bytesio::loadBE`）。现在每个格子都带着文档化单元
  风格的精确 `///` 段——位置逐一写明（字节偏移、字符索引、1 起算的
  行/列、询问处的光标），溢出与拒绝法则与实现一一对应——其中大半是从
  早已悬在声明上方、生成器却从未读过的朴素 `//` 注释里原样提升的。
  `rho doc` 顺带闭合清点暴露的唯一渲染缺口：trait 与 impl 的方法现在
  带自己的 `doc` 字段（对站点消费的 JSON 纯增量；markdown 渲染把方法的
  段落作为缩进续行放在其签名条目之下）。完备性由
  `tools/std-doc.test.mjs` 钉住：它对每个 std 单元跑生成器，任何
  pub 面空文档格子都会失败并列出全部违规者（显式豁免清单为空、过期
  条目会被拒绝，所以跳过必须写注释、绝不静默）。api chunk 预算跟上
  参考文档的新载荷（实测 41.26 KB gzip，上限 43）。

- 演练场把标准库视为始终可引入：输入 `import "std/json";` 的那一刻即可解析——
  不需要选择器，也不会有任何文件加入项目——标签条上的标准库下拉已移除，标准库
  单元永远不会成为标签页。每个单元的源码现在随站点构建内嵌为一个生成模块
  （`app/data/generated/std-sources.ts`，由 prepare.mjs 从仓库的 `std/*.rho`
  逐字节写出），页面在程序第一次声明 std 引入时以自己的懒加载 chunk 取回
  （实测 610.9 KB 原始 / 177.1 KB gzip；严格独立于 compiler.js，后者保持不变），
  并由项目解析在打开的标签页之下新增的 std 层应答——`PlaygroundProject.std`
  在 `files` 之后查询，因此同名的项目文件保持优先，访问者的文件列表仍归其所有。
  只有程序实际引入的单元会被加载和编译；它们的表面照旧服务语言服务
  （`json::` 之后的补全、自动引入）与快速修复的 std 层，拼写错误的单元仍会
  给出相近拼写建议——只是背后不再有失败的请求（404 噪音消失）。带 extern 的
  单元走同一扇门：输入 `import "std/clock";` 即可在演练场的 worker 里运行并
  绑定宿主时钟。

- 互通故事发布其成品形态：`rho_abi` 格式版本重置为 1——ABI v1 是首个发布的
  ABI，只有当已发布的 ABI 发生不兼容变化时版本才递增——因为重编号之前什么
  都没有发布，不存在针对旧号构建的模块：开发期编号（1..5）只活在本仓库的
  历史里，不存在也不需要迁移垫片，每一处引用、测试钉、spec 行、胶水注释
  与探针现在读的都是 1（`RHO_ABI_VERSION`、生成的声明与胶水的版本头、
  `package.json` 的 `rho.abi`）。发布本身随 `rho build --lib` 到来：它把
  TypeScript 应用当作包安装的工件集写进一个 `--out` 目录（默认 `dist/`）——
  按库编译的 `<name>.wasm`（可达性根只有 `pub fn` 导出，源码里的 `main`
  在这里就是死代码：不导出、没有 `_start` 包装、没有 `proc_exit` 导入，
  导出触不到的一切随它一起被摇掉）、`<name>.js`（带模块前缀的 `--web`
  胶水外加一个默认导出，读取同目录的 `.wasm`——Node fs 或 fetch——每次
  调用实例化一个新模块）、`<name>.d.ts`（胶水的声明外加该默认导出的
  签名），以及一个 `package.json` 骨架（`name`、`version`、`exports`、
  `types`、`files`，外加一个点名模块的 `rho` 标记），作者填好真实的名字
  与版本后 `npm pack` 与 `npm publish` 即可接受。因为每个生成的
  TypeScript 名字都带着自己模块的名字，两个库可以并排安装互不冲突；
  `@play-rho/vite-plugin` 凭 `rho` 字段识别已安装的包，在 dev 与
  `vite build` 两种模式下都经同一份胶水伺服其预构建 wasm（包风格的导入：
  `import loadGeomlib from "geomlib"`）。README 的互通一节以安装式拼写
  记录这条流程（`npm install @play-rho/cli`，绝无检出路径），
  `demo/interop/js-caller` 的构建现在经包依赖图解析 CLI（workspace 构建仅作为
  检出回退保留），`examples/projects/library` 则是整对故事的缩影——一个无 main
  的 vendored 库与一个消费者——其 vendor 经同一条命令构建。证明是真实的
  而非文字：两个打包的库一起安装，在同一个 strict TypeScript 程序下通过
  类型检查、跨两条边界传值并在 Node 里运行（类型错误的孪生被拒绝）；打包
  的 tarball 单独装进裸 npm 前缀并从那里应答；双包的 vite 应用在两种模式
  下构建并伺服。

- 向字符串追加一个标量不再分配那个中间的一次值字符串。`s += "${expr}"` 且
  插值恰好携带一个标量片段（`char`、`i32`、`byte` 或 `i64`）时，现在 lowers
  为一次 `rho_str_concat_char`/`rho_str_concat_i32`/`rho_str_concat_byte`/
  `rho_str_concat_i64` 调用，把片段直接格式化进累加器的缓冲——当累加器是
  唯一强引用时就地写入（沿用 `rho_str_concat` 已有的复用法则与倍增增长），
  否则一次全新拷贝——而旧的 lower 会先把片段格式化成全新字符串，每个被
  追加的字符或数字付出一次分配加一次丢弃，然后才追加。格式化法则就是
  插值片段自己的（与 concat 函数体共享模块级实现：同样的代理对归一化、
  数位阶梯与 UTF-8 编码），每个追加位点的消费 RC 形状不变，四种不许命中
  的拼写（非空文本片段、两个及以上片段、float 或 bool 片段、纯字符串
  追加）保持通用路径。同进程交替 A/B，输出逐位相同（暂定、争用机器——
  安静重测欠着）：每字符追加循环 288 万字符 0.21x 墙钟，i32 数位追加
  0.27x，字节追加 0.24x，3×262k 混合累加器 0.27x，半字节编码器形状
  （查表成本主导）0.82x。每一条逐字符追加的 `std` 文本路径——
  `substring`、`replaceAll`、`reverse`、`latin1Decode`、hex/base64/hash
  编码器、`bigint` 的十进制构造器——不改动一行源码就骑上这条杠杆。
  13 个单元测试与 3 个 claimcheck 探针钉住命中/拒绝法则、值同一性、
  混合内容累加器上的 ASCII 标志规则，以及 double-main 重入形状。

- 站点余下的文档页完成全双语补齐，语言切换的渲染 bug 一并修掉。
  `/guide` 的十七个小节、`/interop` 的注释卡片说明（`library.js — 节选`、
  `app.rho.d.ts — …` 等）与边界表的 `(result)` 单元格、示例画廊的分组
  文案与每个示例标题——46-picture-ppm 加入画廊时缺了中文标题——std
  参考的逐单元 `source ↗` 链接，以及 api 页生成的 prose（内建表头与导语、
  逐类型的 `methods` 标签、无导出回退）现在都随语言切换。十条说明与
  导语带着自己的 `<code>` 标记走了 textContent 交换（普通 `data-i18n`
  而非 `data-i18n-html`），所以在 `/interop` 与 `/api` 上切换语言会把
  字面 `<code>` 标签渲染进页面中部；它们现在按 HTML 交换。漂移钉把
  本地化的生成内容钉到其来源：每个画廊示例都需要一条 `EXAMPLE_TITLES`
  条目，其英文等于文件的 `// title:` 头、其中文非空（该钉抓到了
  22-tuples 的过期条目），且每条 `std.unit.<名字>` 标语必须等于构建
  从 `std/<名字>.rho` 头解析出的那一行。api 页获得首个浏览器测试；
  guide、examples、std 与 interop 套件双向切换。api chunk 实测
  39.26 KB gzip（之前 37.7），上限 39 → 40。
- spec 页面追上已发布的语言：手工移植的片段补上缺失的六节——SIMD 向量
  （`V128`）、集合字面量与构造器语法糖、函数重载、文档（`rho doc`）、格式化工具
  （`rho fmt`）与模块和 WASI（页面的第 8 节）——每节改编自 `spec/overview.md`，并与
  中文片段 1:1 镜像；新增三张可运行卡片（f32x4 探针、array/map/set 字面量、双成员
  `sum` 重载集；6/52/65），外加 `rho doc` 输出形状与真实 `rho fmt` 前后对比的静态
  卡片。过时措辞移除：流水线一节改说默认构建在 `rho` 命名空间里什么都不导入（选装的
  `rho.oom` 钩子是唯一例外），路线图改说各个包已为 npm 做好准备（pack 级发布门；发布
  等待所有者的指令）而非已发布；页面独有的安全性一节带一行来源说明。下方积压未翻译
  中文镜像的四条更新日志条目（媒体视图、覆盖审计第 4 轮、stdin 移位、循环提升）也
  在本轮补译，EN/zh 对齐门重新变绿。

- 覆盖审计第 5 轮以同样的纪律对准最新的表面。typed 数组边界的边缘闭合：恰好落在
  64 KiB 页界上（以及多过一个元素）的载荷逐元素精确穿越，typed 数组以深度二的结构
  套结构复合体穿越、拒绝报出完整字段路径（`o.inner.words[0]`）、`.d.ts` 嵌套接口，
  每个族的零长视图都是注册且可释放的确切类，release 次序跨类别交错（逆序、释放后
  创建、重建的视图是新的注册表条目），`ArrayBuffer.isView` 放宽的 `release()` 按
  注册表而非类读取其最近非视图邻居（一个 DataView 与兄弟实例的视图走注册表未命中
  拒绝，`null` 走非视图拒绝），严格的 `[web.views]` 表拼写报出自己的类型
  （`found string`、数字 spec、空表的 `names no value`），一个导出同时携带同类别
  的视图配置参数与拷贝参数时两者都保留拷贝联合、无 release 机制，extern 侧的仅
  导出法则在结果上也钉住。预 sizing pass 补齐识别边缘：每个槽宽都触发（f64 走
  8f 构造器、`Array[byte]` 走 1 孪生、bool 与 char 走字标签——并排位精确运行），
  LCG 组合现在是证明触发而非推断（五个元素存储替换那一个 push，4 个组克隆加逐字
  尾段），展开填充在组边缘精确（四的倍数、不足一组）。std 边缘：bitset `count`
  在全一字上读到 64 边界，hash 十六进制助手拼出符号位 i64，全一种子的 XXH64 加入
  向量，splitmix64 的计数器回绕与 i64 顶端的 `nextIntIn` 范围加入固定种子法则。
  Cov4 的死代码清单按声明证明不可达、并未删除：扫描器的 `v128.const`/
  `i8x16.shuffle` 臂——对全 SIMD 表面的独立解码清扫显示任何发射体都不带子码 12
  或 13（0xFD 臂的活动形状拿到首批手工汇编钉）；binop 表的 `OP_UNREACHABLE`
  默认——全部 21 个整数与 13 个浮点操作符的完整（操作符，宽度）矩阵无陷阱执行，
  同时浮点数学方法在整数接收者上、整数位方法在浮点接收者上被点名拒绝；集合字面量
  解析器的防御 set 臂——空映射只由 `{}` 拼写，扫过的每个形状都如此；CLI 的
  no-abi 分支——即使边界上什么都没有，每个编译模块都带可读的 `rho_abi` 节，
  `generateGlue` 对外来或被剥节模块的 `undefined` 契约钉住。清单里没有翻出任何
  可达路径。
- 覆盖率审计第 4 轮把最新表面的负面与边界法则钉齐。V128 窗口补上另一半：
  checked 的 STORE 记录与 load 相同的越界形状，负索引无法绕过窗口的无符号检查，
  非 4 倍数的长度放行恰好容纳的尾部并拒绝下一个索引，Bytes 窗口在奇数（未对齐）
  字节索引上往返，而 `+Unchecked` 拼写在窗口放得下的任何地方都是 checked 的位
  相同孪生——每个拒绝的家族代码连同消息一并钉住。coalesce pass 拿到它的负面钉
  （`replaceLane` 的 VALUE 操作数同 `src` 一样被计数并改名；一次对源的重写之后
  的 v128 副本保留副本——否决法则在 pass 消费的 IR 层钉住，连同其折叠孪生）；
  fuzz 语法学会 V128，700 个生成种子干净跑过；五个探针加入 claimcheck（RED=0）。
  web 胶水的剩余格子闭合：Option 参数一侧把 null 映射为 None、值映射为 Some
  （任何非 null 的垃圾都只报内层短语），i64 在 2^53 之外与两个区间端点都骑精确
  bigint，struct 的 Err 载荷把转换后的对象交给抛出的 RhoError，全部写进 .d.ts。
  运行 worker 会忽略在其上限应答之后才到达的答案；先打印后陷阱的程序只报告
  失败行（按现状钉住，并点名列表面板的渲染分支）；LSP 备忘钉住最后的边——
  保持 mtime 的内容替换仍不可见（mtime 键法则的盲区，按现状钉住），改名会把
  同一文本重新分析为 cannot-resolve；std/json 的截断 `\u` 转义经驱动钉住其
  `bad \u escape@3` 位置。

- 演练场的程序输入（stdin）从顶栏的按钮行移进编辑器列——标签栏与编辑器之间
  一条带标签的输入条，本就是它喂给程序的位置——页面提示里那句多余的
  “程序导出 main”也删掉了（结果面板的 `main() → value` 行和导出面板自身的
  空状态已经说明了程序是什么）。导出面板保持不变。

- 演练场页面现在像它承载的程序一样自上而下阅读：代码在前——带文件标签的
  编辑器——程序输入在其下方，再往下是操作与这些操作产出的输出。示例选择器、
  Format/Rename/Download 按钮和 Run 从顶栏的按钮行挪到输入面板与结果面板之间
  的一条操作栏（Run 仍是唯一的主操作；工具按钮保持安静样式），Result 与
  Diagnostics 面板移到该栏之下、编辑器列内，参考面板（Outline、Exports、
  Module、Share）留在侧列。程序输入成为页面的正式面板之一：头部一行放标签与
  Load-file 条（仍守着它喂的输入），拖放提示画在面板自己的边框上。页脚的帮助
  段落删减到控件自己说不出的部分——键盘组合键、main-tab 规则、媒体渲染，以及
  Load file 骑着的 stdin 文本法法则——而那些复述 Run 按钮的空闲文案（“按 Run
  编译并执行”“运行后显示编译产物的大小”、导出面板重复的空状态）随之而去。
  两处诚实修复同车：`hidden` 属性压过类自身的 display，stdin 的 Clear 按钮在
  文本模式下真的消失了；Tab 进入编辑器时显示站点的键盘焦点环。测试把新形状
  钉在活 DOM 里——阅读顺序编辑器 → 输入 → 操作 → 结果 → 诊断、顶栏不含页面
  控件、Tab 走查的两段（编辑器是走查边界，Tab 在其中缩进；第二段从输入条到
  Run）。预算未动：site.css 实测 14.38 KB gzip（上限 15），playground chunk
  162.45（上限 164）。

- 网站的 spec、风格指南与更新日志页面变为双语。语言开关现在切换每个
  页面的正文区域，而不只是页面框架：`/spec/style` 渲染平行的
  `spec/zh/style.md`（其标题以显式 `{#slug}` 标记钉住英文锚点），`/spec`
  以完全翻译的平行片段（`src/spec/index.zh.html`——相同的节 id 与大纲
  锚点，两张可运行代码卡片原样保留，经同一构建 pass 装饰，因此中文
  卡片同样能编译运行）镜像其手工移植的片段，`/changelog` 渲染
  `CHANGELOG.zh.md`，按版本逐一合并到英文结构之上——Unreleased 与
  0.1.0 全文翻译，翻译尚未跟上的版本回退到英文（该规则以两种语言陈述
  在页面上）。仅英文正文的框架提示已移除。`spec/zh/overview.md` 完整
  翻译了仓库的规范文档。漂移钉把每对文件连在一起——总览标题数量加
  钉住的标题哈希、风格指南的 slug 一致性、更新日志的版本/小节/条目
  计数——每个中文正文乘骑自己的惰性导入 chunk（spec-zh 25.62、
  spec-style-zh 3.65、changelog-zh 76.41 KB gzip 实测，预算已钉住）。

- 循环提升吸收循环自身的长度读取（hoist.ts）：在主体可证明不会改动任何对象
  头的循环里，每个带注解的 len 形调用点——`rho_array_len`/`rho_bytes_len`，
  加上 `rho_str_len`（发射器从不就地展开的那个集合长度）——都被替换为对 pass
  已在循环前提升好的那个长度局部的拷贝，于是自然的 `while i < a.len()` 拼写
  变成对单个序言 load 的比较，循环内不再有调用，与手写 `let n = a.len();
  while i < n` 发出的形状相同（coalescing 把拷贝折叠进比较）。仅限借用调用——
  拥有型调用点保住其接收者 drop——每个拒绝情形保住其逐次迭代调用：主体里的
  push/append、被重新绑定的接收者、带变更的嵌套循环、外来调用。值相同由构造
  保证（被替换的调用读取的正是那个字），既不陷阱也不分配，因此陷阱对等与 RC
  平衡原样不动。同进程 A/B（临时值，静默重测欠着）：数组条件循环 0.891x V8、
  剔除 8.3ms 启动地板后 wasmtime 净 0.84x；字符串条件循环 0.984x V8、wasmtime
  净 0.56x；fir 与 luma 保持 0.998-1.004 平价，校验和位相同。三个探针加入
  claimcheck（RED=0）。

- **破坏性变更（仅 TypeScript 表面）：glue 与声明文件里生成的 TypeScript 名字
  都带上模块自己的名字作前缀。** 过去每个 CLI glue 导出同一组裸名字——
  `RhoModule`、`RhoError`、`RhoImports`、`LoadOptions`，复合类型也以原名导出——
  两个模块的 glue 导入同一个 .ts 源就互相撞名。如今名字从模块名派生：模块
  `app` 声明 `AppRhoModule`、`AppRhoError`、`AppRhoImports`、`AppLoadOptions`，
  加载函数拼写 `loadApp`，复合类型按 `AppVec2` 的形状前缀化；运行时错误类的
  `name` 属性保持稳定的 `"RhoError"`。vite 插件按 `.rho` 文件名走同一条法则。
  这是发布前的干净切割（尚无对外发布在用这些名字）；wasm ABI、线上格式与
  ABI 版本原封不动——只有 TypeScript 表面改了。一个新的多模块测试把两个 glue
  导入一个 `tsc --strict` 消费者：两侧共存零冲突，且 tsc 拒绝跨模块混用同名的
  `Point`。未命名的库式生成保留裸名字（已记录的逃生口）。

- 审计第二轮 std 清理，行为相同且由驱动钉住：fmt 与 props 切穿
  std/text 的 substring（私有副本删除；fmt 的 unused-import dce 界从
  400 -> 700，实测 292 -> 608），text::padStart 把它的填充列重复一次，
  dsp 的 fft/ifft 与 parse 的 parseI32/parseI32In 使用 `?`，omapKeys 与
  omapValues 以 for-in 迭代，bigint 的裸 `Some` 站点写成
  `Option::Some`，逐字符追加站点在
  lab/notes/std-string-append-sites.md 中登记以备未来的杠杆。

- 批量拷贝/填充识别（bulkcopy.ts）：一个在分析已证明的边界之下于两个
  字节集合之间搬运字节的计数循环变成一条 `memory.copy`，存储一个循环
  不变字节的计数循环变成一条 `memory.fill`。两者只在站点携带边界省略的
  `_unchecked` 名字时触发——带检查的站点静默拒绝并保留其逐访问检查——
  且拷贝助手在 memmove 会与"先读后写升序"不同的那一个重叠方向上保留
  标量循环自己的字节顺序，因此每次触发都逐字节精确。PNG 的 inflate 行
  拷贝是目标习语；帧级 A/B（机器有争用，欠一次安静复测）：copy -92%，
  fill -95%。探针钉住触发、重叠法则与发射的调用形状
  （`opt/bytecopy-*`）。

- `rho fmt` 排序导入段：仅由空白和注释分隔的连续导入输出为一个规范块
  ——按路径原样排序，块内无空行，导入段留在作者放置的位置。注释跨
  重排保持其描述的导入；重排无法归属的那一条让文件完全保持原样
  （绝不丢注释）。fuzz oracle 以同样方式折叠导入段。整棵树采用新形式。

- 网站的编译器包不再是桶件。`assets/compiler.js` 按 URL 加载，其
  `export *` 无法被摇树：dts 生成器、wasm 宿主与陷阱常量被发布两次
  ——在包里一次，又在各自打包时导入它们的页面 chunk 里一次。它现在
  只导出页面读取的那些名字（compile/check 流水线、语言服务的 `check`、
  高亮三件套、`formatResult`、诊断定位器、`readRhoAbi`、`VERSION`）：
  实测 128.26 -> 124.89 KB gzip，回到桶件悄悄越过的预算之下。

- fir 核的差距闭合：对 Rust 2.33x -> 1.28x（provisional，机器有争用；
  欠一次安静复测）。两个杠杆，都在编译器的发射规划器里。符号修复
  折叠：`b = x as i64; if x < 0 { b += 2^32 }` 是写出来的零扩展——
  sext 加条件 2^32 加法就是 `i64.extend_i32_u`——因此比较、其常量与
  整个分支都不再发射（纯位置性删除，每个值逐位相同）。fir 的校验和
  循环曾被分支束缚：随机 f32 的符号每次迭代都翻转分支，误预测支配了
  循环。地址遍器共享：地址形式相差一个常量的强度削减站点保留一个
  地址寄存器，把差值折进 memarg 偏移，锚定在组的最小常量上使每个
  偏移保持非负（fir 的 tap 循环：4 个遍器 -> 2）。另外两个变换——
  累加器链融合与 while 条件反转——实测有效但挤不进编译器包的 128 KB
  gzip 上限，已回退，法则记录在 lab/notes/perf8-fir-gap.md 以待预算
  移动时重新落地。白盒探针钉住两个已落地的杠杆
  （`opt/signfix-fires`、`opt/walker-share-irshape`）。

- 覆盖审计的排序缺口闭合。语言服务器只在散文之外回答标识符补全——
  注释或字符串文本内部的请求什么也得不到（插值部分仍可补全），在请求
  层把关使编辑器包零字节负担。std/json 的九个手写解析错误分支、
  std/time 的坏偏移分支与 std/csv 的闭合引号之后的文本都钉住精确的
  `msg@pos`；`rho test` 的语义被钉住（没有 `// expect:` 头时非零的
  `main` 返回从不使运行失败——退出码报告测试结果）；
  `rho doc --builtins --out <file>` 写出逐字节相同的输出。编译器扛住
  的两个审计怀疑现在被钉住：泛型体内调用的重载集按实例挑选（每个
  单态化实例深拷贝其函数体，因此 `T` 类型的实参在体检查时是具体的），
  以及当闭包 env 携带 `weak[S]` 时弱感知的最后一次使用否决仍然成立。
  三个 claimcheck 探针加入（weak/closure-env、match-arm closures、
  跨 while 重赋值的 dyn box）；格式化工具的 wrap-inside-wrap 形状被
  钉住，包括那个已诊断的瑕疵：过长的调用链拆开其最后的空实参表，
  毫无收益。

- 网站重平台化到 React 19 与 React Router v8 加预渲染：十条路由
  （着陆页、playground、guide、spec、spec/style、interop、examples、
  std、api、changelog）在 /rho/ 子路径下构建为静态 index.html 文件，
  每条路由一个 vite chunk，旁边一个共享运行时 chunk（约 110 KB gzip
  ——React 诚实的固定成本，记录在预算注释里；旧的单个 docs.js 拆分，
  使每页只加载自己）。页面正文仍来自同一批构建期源——仓库的示例、
  std 单元源码、`rho doc` 的生成器、CHANGELOG.md、spec markdown——
  postprocess 对任何非相对或无法解析的 URL 抛错。i18n 词典、主题切换、
  移动抽屉与 Cmd+K 搜索作为 React chrome 存活；playground 页面仍挂载
  无框架的 @play-rho/playground 引擎；interop 页面通过在构建期经
  rhoPlugin() 构建一个真实的三文件 rho 项目来证明
  @play-rho/vite-plugin；/spec/style 渲染新的风格指南。零个指向
  markdown 源的链接、零个 git-clone 文案——安装故事是
  `npm install -g @play-rho/cli`、`npm install @play-rho/compiler`、
  `npm install -D @play-rho/vite-plugin`。

- `rho run --extern [<namespace>=]<module.mjs>` 提供程序的 extern 声明
  所导入的宿主函数，于是 `extern "env" fn now() -> f64;` 程序第一次
  可以从 CLI 运行。垫片 ES 模块的默认导出在为对象时就是该命名空间的
  函数表，否则其具名导出是；在被导入文件中声明的 extern 绑定垫片的
  裸名（其 `file::` 限定是 rho 内部的），而以精确 wasm 字段拼写的导出
  胜出。函数作为原始 wasm 导入跨越——i64 作 `BigInt`，富
  `string`/`Bytes` 按垫片自己的借用/分配法则作堆指针——垫片未导出的
  想要函数是一条干净的错误并点名每个缺失配对（在 instantiate 之前
  检查），宿主自己的命名空间拒绝该标志，`--wasmtime` 无法链接宿主
  函数。`rho test` 保持其无导入的文本引擎。

- vite 插件为项目编译与独立声明路径注册内建 `std` 依赖，因此 vite
  应用的 `import "std/json";` 与 CLI 的解析方式一致。其 `stdRoot` 选项
  选择自带的目录（默认）、内嵌根，或以 `null` 关闭内建。插件复用
  `@play-rho/cli/std`——没有新依赖。

- `demo/interop/js-caller` 是 as-if-installed 的 JavaScript 故事：三个 rho 模块
  加 `std/fmt`、`rho build --web --dts`，以及一个 `@ts-check` 调用方，
  它导入生成的胶水并解析生成的声明（一个刻意写错的调用无法通过
  `tsc`）。已接入测试工装。

- 五个 snake_case 内建方法拼法改为 camelCase，旧拼法不再响应：
  `char_at` -> `charAt`、`chars_count` -> `charsCount`、
  `is_nan` -> `isNaN`、`is_infinite` -> `isInfinite`、`into_bytes` ->
  `intoBytes`（限定形式跟随：`string::intoBytes`）。破坏性变更，没有
  别名——还没有发布任何东西。裸蛇形内建（`str_len`、`array_new` 等）
  保留为被接受的别名，`is_finite` / `is_normal` 暂时保留其方法拼法。
  标准库及其命名乘同一遍：`bytesio::BIOErr` 变为 `BioErr`（风格指南的
  缩写词只大写一次），std/props 私有的 `text_sub` 变为 `textSub`，
  示例的蛇形助手（`classify_token`、`glyph_class`、`twice_area`、两个
  基准的入口点）都是 camelCase。

- 检查器引用风格指南：警告 `W0201`（诊断表中 `W0200` 兜底之后的第一个
  警告族）对函数、方法、参数或局部名字内部的下划线按声明触发一次，
  也对不是 PascalCase 且缩写词未只大写一次的类型、trait 或枚举成员
  触发——`CSVParser` 告警（应写 `CsvParser`），`JErr`、`WFrame` 与
  `BitR` 不会。`self`、丢弃通配 `_` 与被接受的裸内建保持其拼法；
  `extern` 名字镜像宿主 ABI，不受评判；文件词干归项目驱动器管。警告
  援引 spec/style.md 的命名法则，在存在建议拼法时携带之，出现在
  `rho check` 输出与语言服务器中作为 Warning 级诊断，从不使编译失败。

- 每条 `W0201` 警告现在以其携带的建议拼法结尾——camelCase 警告带
  `(write 'textSub')`，与 PascalCase 警告已有的做法完全一致——语言
  服务器把该子句变成 quickfix："Rename to 'textSub'"，经交互式重命名
  自己的机制重命名声明与打开文件中的每个引用。当建议拼法在作用域内
  已被占用（重复定义不是机械修复）、当警告下的记号不再拼出被警告的
  名字（过时诊断），以及在 impl 或 trait 方法上（其出现经接收者类型
  解析，作用域遍历覆盖不到）时，修复拒绝；`__` 与关键字形状的建议
  （`_if`）不带子句因此没有修复。playground 的修复条提供同一动作
  ——服务器与页面读的是同一个 `quickFixesFor` 引擎。

- 格式化工具在 100 列的打印宽度处断行：调用与 `fn` 声明的实参表（一行
  一个实参、尾逗号、闭合括号回到头部自己的缩进）、集合与结构体字面量
  （一行一个元素或字段）、二元链的顶层运算符（它们留在行尾）——与在
  `&&`、`->` 或 `=` 之后按回车时编辑器呈现的形状一致，playground 的
  回车与扩展的缩进规则现在跟随（以运算符结尾则缩进下一行；闭合括号或
  `else` 取回一个缩进单位）。try 运算符的 `?` 与
  `while`/`if`/`match` 头部按与块的开花括号共享的行测量。没有断点能
  缩短的溢出行——长字符串字面量、长导入路径——保持单行形式，打印
  器无法安置的注释仍让整个文件原样不动。`std/`、演示与示例按新宽度
  重新格式化；每个程序照旧编译运行，示例头部逐字节相同。compiler.js
  随换行从 125.51 -> 126.21 KB gzip（网站套件的预算注释记录了 126
  为何守不住）。

- 实例契约被写下并由探针钉住：实例在导出调用内部陷阱之后可复用，但
  绝不再纯净——每次陷阱恰好搁浅一个对象（调用的参数副本），页面在
  陷阱/复用循环之间从不增长，需要干净局面的宿主重新实例化。一个模块
  的两个实例共享任何东西（独立的堆与计数器），无 main 的库构建不导入
  任何东西并以空导入对象在裸宿主上实例化，内存配置
  （`initialPages`/`maxPages`/`fixedMemory`）如实报告其声明。
  `instantiateRho` 现在在 `tsc --strict` 下直接接受 `compile(...).wasm`
  ——文档化的流程不再需要 `new Uint8Array(wasm)` 仪式（DOM 库收窄的
  `BufferSource` 是不匹配处；宿主参数放宽，理由写在注释里，并有真实
  消费者的 tsc 测试）。

- `Bytes` 有了 extend：`bytesio::extendFrom(dst, src)` 一次调用把 `src`
  的每个字节追加到 `dst`，`writeBytes` 改名为它（相同实参顺序、相同
  拷贝法则、以展示审计给它的名字归一为一个操作）。长度只读一次，因此
  别名是有定义且已文档化的：`extendFrom(b, b)` 追加原始内容的一份副本，
  `b` 最终持有其旧字节两遍——由 bytesio 驱动钉住。stored-block 包装器
  使用它（`zlibCompressStored` 与 `gzipCompressStored` 各自把五行拷贝
  循环换成一 次调用；体预留与发射的字节不变——gzip/zlib fixture 套件
  逐位钉住流）。知道最终尺寸的调用方仍先预留
  （`Bytes.new(dst.len() + src.len())`），即包装器已经遵循的
  known-size-builder 法则。

- 诊断代码重新编号为文档载明的无间隙族方案（消息逐字节相同——只有
  代码移动了）。代码本已按阶段分块（lexer `E0001`-`E0009`、parser
  `E0100`、checker/driver `E02xx`、emit `E0900`、警告 `W02xx`），但每个
  检查器错误都用一个 `E0200` 声音说话，留下 `E0203`-`E0209` 一个无法
  解释的空洞。检查器的一坨现在拆成族代码，每个 raise 站点恰好携带
  一个：`E0203` 延迟初始化 / 使用先于赋值，`E0204` match 模式与
  穷尽性，`E0205` 调用 / 重载 / 内建实参错误，`E0206` trait / impl /
  `dyn` / 方法解析，`E0207` 泛型 / 推断 / 实例化上限，`E0208` 闭包 /
  捕获，`E0209` 检查器层级的模块/路径规则。保持原样的：lexer 代码、
  `E0008`（跨阶段的截断注记）、`E0100`、`E0200` 本身（现在是文档载明的
  兜底声音，覆盖一般类型/绑定错误与站点未归入族的一切）、导出/extern
  边界对 `E0201`/`E0202`、项目驱动器的 `E0210`-`E0212`、发射绊线
  `E0900`、警告声音 `W0200`。旧到新，按诊断所说："not assigned yet"
  `E0200`→`E0203`；match/模式/模式中的变体/解构错误 `E0200`→`E0204`；
  "not callable" / "undefined function" / "expects N arguments" /
  "no overload" / 内建签名与枚举构造器调用错误 `E0200`→`E0205`；
  trait/impl/method/dyn 与运算符重载 impl 错误 `E0200`→`E0206`；
  "cannot infer" / 类型实参与类型参数错误 / 实例化失控
  `E0200`→`E0207`；"moved into a closure" / 方法值捕获错误
  `E0200`→`E0208`；不支持的导入与畸形 `A::B::C` 路径 `E0200`→`E0209`。
  其余一切保留 `E0200`。该策略——阶段分块、每族一个代码、连续分配、
  编号从不复用或跳过——现在写在 spec 的 Diagnostics 一节（镜像在网站
  上），整套由新的漂移普查
  （`packages/compiler/test/diagnostics-codes.test.ts`）钉住：它遍历
  编译出的诊断表面，在它、导出表与任一 spec 页面不一致时失败。表本身
  现在是数据：新的 `@play-rho/compiler/diagnostics` 子路径按已分配代码
  导出一行（阶段、族、摘要、示例消息），与 `builtins-doc` 表并列。
  下游表面接上代码：playground 的问题列表以柔和的族代码徽章标注每条
  诊断（`LocatedDiagnostic` 现在携带 `code`），LSP 发布的诊断端到端
  保留代码（由新的 lsp 测试钉住）。

- 已知尺寸的 `Bytes` 构建器预分配。`inflate` 的 stored-block 写出器
  精确定尺寸输出（`deflateStoreRaw` 在循环前计算 `n + 5 * blocks`；
  `zlibCompressStored` 与 `gzipCompressStored` 提升体并定尺寸头部 +
  校验和），`wav::write` 按 `44 + data + pad` 定尺寸，三个 UTF-8 编码器
  （`hash`、`hex`、`base64`）以字符数为下界预留。输出字节处处不变；
  移动的是峰值内存——8 MiB 的 stored block 在其源仍存活时不再走翻倍链
  （该尺度下避免 473 页 ≈ 29.5 MiB 的临时 realloc 拷贝，由 memory-pages
  探针钉住）。

- 未使用的 std 导入只拖入依赖保留的字符串字面量，而不是其代码——
  摇树法则成立（模块中没有任何不可达函数存活），但不带调用的
  `import "hash.rho";` 现在保持 hash 对 `text` 字面量池的拉取，对获得
  `text::utf8Push` 依赖的三个模块而言每个未使用导入约 +0.3 KB。std
  测试中的 DCE 尺寸上界相应重测。

- 自食其力一轮：`std` 现在说自己发布的那些习语。十个
  `Result::Err(e) => Result::Err(e)` 分支压平为 `?`（18 行的
  `read64MSB` 拆分变成两行），延迟初始化在 `fmt::decompose` 与 `math`
  的 reduce/fmod/atan/asin/atan2 路径中取代假值加 `mut`，十九处
  `let temp = …; return temp;` 仪式直接返回，json 的
  `parseLit`/`parseLit5` 坍缩进这个特性为之而建的元数重载，三份私有的
  `utf8Push` 副本调用 `text::utf8Push`，`bits` 调用 bytesio 现已公开的
  `loadLE`/`loadBE` 而不是重复它们。六个自诞生以来零消费者的 `pub`
  函数被删除（`ini` 的 `sectionCount`/`keyCount`/`sectionNameBytes`、
  `props` 的 `genU32`/`genI64`、`time` 的 `wholeSeconds`）。每处改写
  都与其未编辑的孪生输出相同，旗舰演示教授当前语言：`rholex` 丢掉
  最后 35 处糖前拼法，`json.test.rho` 丢掉 40 处（演示树共 78 处），
  done-flag 之舞直接从其 match 分支跳出。

- 内建构造器规格（`Array.new()`、`Map.new()`、`Set.new()`、
  `Bytes.new()` / `Bytes.new(n)`）住进 `builtins-doc.ts`，与它们所文档化
  的函数与方法表并列，遵循同样的法则：数据是纯的、导入安全的，指名不存在
  内建的规格在导入时抛错，且有一个测试经真实检查器按其元数编译每个拼出的
  形式——语言服务器的本地副本被删除，因此补全、悬停与渲染的 API 参考
  无法再彼此漂移。

- `rho build --dts` 与 `rho package`（带 `dts = true`）不再跳过仅有导入
  的模块：边界只有 extern 的模块过去什么都不写（"exports no functions to
  declare"），尽管 ABI 版本 4 的导入表描述的正是宿主作者需要的带类型
  `RhoImports` 接口。门槛现在在边界的任一侧声明了东西时都写；两侧都没有
  的模块仍然跳过，且仅有导入的写出会自报
  （"wrote out.d.ts (the module's RhoImports interface)"）。

- 类型检查器的消息用用户的语言说话，经 28 个代表性错误审计：块诊断点名
  其上下文（`else branch: expected 'i32', found 'string'`、
  `function body: …`、`loop body: …`），不可变赋值陈述具体的改法
  （`change its declaration to 'let mut x'`；参数与 `for` 变量各有自己的
  一句话），非穷尽 match 带上结构体与 bool match 已有的 `'_ =>;` 提示，
  未知的泛型类型不再偏离表达式位置的措辞，七个类型元数模板坍缩为一个，
  非枚举上的 `Name::Variant` 解释 `::` 法则而不是读起来像解析器 bug，
  数字后缀与导入解析的失败也获得了下一步提示。消息代码、span 与严重级别
  未动；新的诊断质量套件钉住被审计的语料。

- 两个优化器 pass 加入后端。归纳地址强度削减（strength.ts）：在提升
  pass 已认领其元素访问站点的计数循环里，站点的下标必须解析为归纳变量
  之上的仿射形式 `m * i + R`；该 pass 随后为每个站点保留 ONE 个 i32
  地址寄存器，在循环之前初始化、按归纳步长步进，发射器在原本完整地址链
  的地方发射一条 `local.get`。起始值必须支配循环——初始化写与循环之间
  的任何控制流都拒绝该循环——带检查的站点为其边界检查与陷阱记录保留
  下标操作数。批量填充（bulkfill.ts）：prefill 习语——新鲜的数组或 Bytes
  分配后接一个存储 ONE 个统一字节常量的直线计数 push 循环——重写为对
  新的 `__rho_*_fill_new` 助手的一次调用，它像普通分配一样精确分配并用
  一条 `memory.fill` 涂满数据（计数器在循环后必须已死；计算出的或非
  统一的值让循环原样保留）。在 lab/results/lane-sr.json 中实测，金标准
  全程逐位相同：luma 对 Rust 从 2.88 -> 2.68x，其内存增长从 344 -> 129 页
  （模块小了 167 字节——一次最终容量上的 raw_alloc 而不是增长churn），
  fir 2.49 -> 2.44x，mandel 与 fnv 保持平价。

- `Array[byte]` 逐字节打包：元素 i 位于 data + i，每元素一个字节——
  `Bytes` 一直以来的布局——而不是一个字节乘骑一个 4 字节字槽。元素访问
  展开为 `i32.load8_u`/`i32.store8`，没有下标缩放；运行时长出带宽度
  后缀的 `rho_array_new1`/`push1`/`pop1`（+ `_b`）与字节元素快照助手
  （`rho_set_elems1`、`rho_map_keys1`、`rho_map_values1`、+ `_b`）；字节数
  组携带自己的处置标签，其元素缓冲按 cap * 1 回收（共享标量数组标签
  声明的是 cap * 4，一个高于块真实容量的 free-list 分类——遍历的
  只低估法则唯一覆盖不了的布局）。经字节数组的存储保留值的低八位，因此
  规划器省略喂给字节元素存储的 `(x & 255) as byte`——存储既不需要掩码
  也不需要转换。边界 ABI 随布局变化：`rho_abi_alloc` kind 3 在新的
  `ARRAY_BYTE_TYPE_TAG`（rho ABI 版本 3）之下分配 `max(len, 4)` 个逐字节
  槽，web 胶水的 `Array[byte]` 参数连续填充，其 `Array[byte]` 结果与视图
  以 `Uint8Array` 而不是 `Uint32Array` 返回，每类别长度上界变为共享的
  i32 字节上限。内核效果：luma 的填充/归约循环丢掉逐元素缩放与掩码，
  字节数组的内存增长降为四分之一（luma 1368 -> 344 页）。

- 循环不变提升接受包含边界已省略（已证明在范围内）存储的循环。省略把
  存储改名为其 `*_unchecked` 孪生；提升过去把它读成与面向用户的
  `setUnchecked` 内建相同的名字（未证明的下标、可能的头破坏）并拒绝
  整个循环——它现在以 `elided` 标志区分被省略的站点，并像任何带检查
  存储一样提升其接收者的数据指针，因为已证明在界内的存储写的永远是
  元素数据，绝不是头部。

- RC 插入 pass 把拥有的操作数临时收编为借用孪生的运行时调用：双堆
  操作数的调用（字符串相等、`str.len`、数组 push）其实参是调用结果、
  静态字符串或拼接临时时，现在乘骑借用孪生，以一次显式的调用后 drop
  取代拥有孪生函数体执行的那次——这正是让混合调用（一个 dup 过的元素
  临时与一个拥有的局部并列）健全的东西。每类别操作数提及的 switch 与
  IR 树遍历坍缩为 `instrLocalMentions` 与共享的 `walkInstrs`。五个白盒
  形状探针在发射的调用点层级钉住已落地的省略：回退一个省略的回归即使
  程序仍干净运行也会 RED。

- `@play-rho/vite-plugin` 变得可发布：`private` 标志被删除，重复的
  `@play-rho/cli` 依赖（同时列在 `dependencies` 与 `devDependencies`）
  现在只在 `dependencies` 中乘骑，包获得其他公共包都带的 `prepublishOnly`
  门。新的发布门（`tools/publish.test.mjs`）打包全部五个公共包并审计
  tarball：只有 dist 输出、README 与 LICENSE 随行，`workspace:^` 范围
  打包时被替换为已发布范围，每个 `exports`/`bin` 目标都存在于归档内，
  每个 bin 保留其 node shebang，网站与 VS Code 扩展保持钉住的 private。

- 字符串与字节缓冲跨越导出边界，ABI 节以一个格式版本说明这一点。
  `pub fn` 导出现在在标量之外接受 `string`、`Bytes` 与 `Array[byte]`
  参数与结果（检查器的 E0201 消息点名更宽的集合；结构体、更宽的数组、
  映射与 `char` 仍在外面，`extern` 声明保持仅标量规则）。每个富值都是
  一个 wasm i32——堆对象的指针——其长度在 +12 的对象头里，三者共享的
  偏移；导出永远是函数本身，中间没有任何适配器。宿主用新导出的
  `rho_abi_alloc(len, kind)` 构建参数（kind 是节自己的值类别代码：分配器
  产出每个 rho 字符串都有的字符串形状对象，或签名所指名的精确形状的
  新鲜 Bytes/Array[byte] 对象），写入载荷，交出所有权——模块自己的 RC
  机制释放参数，宿主没有释放参数的途径。结果离开调用时归宿主所有；
  宿主拷贝所需的部分并以同样导出的 `rho_abi_free(ptr)` 释放——运行时
  自己的 `rho_drop` 在边界名下：Bytes 对象的间接缓冲随对象一起归还，
  静态池字符串的释放是无操作；从不调用它会泄漏，泄漏体现在
  `__rho_live_objects`。`rho_abi_alloc` 的失败就是构建普通的 OOM 报告。
  `rho_abi` 自定义节升到版本 2——每参数/结果一个类别字节（0 标量带其
  基本类型名、1 字符串、2 bytes、3 array-byte），取代版本 1 的裸名字
  ——对版本有分歧的模块与宿主依旧大声拒绝加载。两个助手只在导出需要
  时导出，因此仅标量模块两者都不携带。

- `rho build --web` 在模块旁写一个 JS 胶水。一个带单个异步
  `load(source, options?)` 的 ES 模块，解析到一个对象，每个导出一个
  方法（外加 `liveObjects()` 泄漏计数器）与匹配的 `.d.ts`（字符串用
  `string`，两种缓冲都用 `Uint8Array`——结果在释放前拷出，绝不是内存
  视图）。胶水在任何东西跨越之前强制边界——每个参数都验证，错误的
  调用抛出指名函数与参数的 `TypeError`（错误的调用永远无法使模块陷阱），
  分配前缓冲长度有界——在每个可能增长的步骤之后刷新其缓存的内存视图，
  用 `TextEncoder` 编码字符串并不致命地解码（非法 UTF-8 读作 U+FFFD），
  且以模块声明的恰好那些导入实例化：库完全无导入，程序用 WASI
  `fd_write`/`fd_read`/`proc_exit` 垫片（短读余量与 iovec 边界解码法则
  与编译器自己的宿主一致），钩子构建带 `rho.oom`，任何 `extern` 配对经
  `options.imports`。`--web` 在 `.d.ts` 路径上取代 `--dts`，因为声明
  描述的是胶水的表面，不是裸模块的。claimcheck 套件长出七个边界探针
  （字符串回声、空与 1 MiB 字符串、模块侧参数释放、设计使然的结果
  泄漏、Bytes 往返、一个 Array[byte] 参数与一个干净释放的 1 MiB 缓冲）；
  每个都经真实流水线编译、运行并以泄漏检查收尾。

- TypeScript 声明从模块的 `rho_abi` 节生成。自可调用模块表面落地起，
  该节就记录了每个导出的标量签名；解码器（`readRhoAbi`）与生成器
  （`generateDeclarations`）现在读取它，`rho build --dts`（或 rho.toml
  中的 `[build] dts = true`）把声明写在模块旁——按标量映射（i32/f32/
  f64/byte 到 `number`，i64 到 `bigint`，bool 到 `boolean`，unit 结果到
  `void`）以 ABI 顺序每导出一条 `export declare function`，参数按位置，
  因为 ABI 记录的是类型，内部表面（`memory`、`__rho_live_objects`、
  `main`、`_start`）永不声明，保留字、重复或表外名字被跳过并报告。
  输出是确定性的，套件对它真实地跑 `tsc --noEmit --strict`；启用时
  `rho package` 发布 `.d.ts`。边界上的记录、枚举、Option/Result 与泛型
  按路线图属于后续工作。编译器包付出 0.91 KB gzip（2026-12-13 以 A/B
  打包实测）。

- 元素访问原位发射。Array/Bytes 的 get/set 与集合 len 体在每个调用点
  展开，而不是调用运行时助手；每调用点的计划决定展开，并把同一决定
  供给按需纳入集合，因此元素访问完全内联的模块不携带任何助手函数体。
  一次写一次读的临时折叠其 set/get 对，内联站点从未读取的堆标志常量
  丢弃。发射的模块缩小（fir 3793 -> 3477 字节，luma 3476 -> 3221，
  mandel 751 -> 539），热循环在 Liftoff 层跑得更快（稳态 V8 本就在内联
  这些小助手）。语义逐位保留：内核校验和前后一致，越界行为与助手执行的
  wasm 加载相同，每个助手变体的 RC dup/drop 操作按助手的顺序重现——
  平衡检查器保持绿。

- 预算之下的用户函数内联。尾递归消除与边界分析之间的新 pass 内联对
  小的、非递归函数的直接调用：单例 SCC 资格按迭代重算（Tarjan，模块
  顺序——该 pass 顺序稳定，双重编译逐字节相同），30 条指令的体预算、
  每调用方翻倍上限、25k 指令的全局预算，以及把 tailrec 的包装循环挡在
  外面的杂散控制规则。每个站点变成一个区域（IR 长出
  blockScope/leaveBlock），rc-insert 长出作用域帧，因此被内联被调方的
  局部恰好在独立调用的帧所拥有的寿命处死亡——这是红色 weak_upgrade
  探针逼出来的性质：不做区域的拼接曾把对象寿命延长过源程序的作用域
  退出。提前返回存入区域之前声明的载体（堆载体获得幻影 null 初始化，
  使 RC 状态机在静态直落路径上保持有定义）；普通被调方移动其参数，与
  调用指令遵循的同一所有权法则。多站点调用方以字节换帧（bench-json 的
  模块长出字节但丢掉 74 -> 54 个函数体）；单站点调用方与死助手缩小。

- 三个引用计数省略闭合了字符串密集循环与只有集合方法才有的借用接收者
  机制之间的差距：`string.len()` 获得借用孪生（与数组 len 相同的体
  形状）；堆操作数上的 `==` 借用两侧——一次反向扫描改写把
  `dup a; dup b; call rho_str_eq` 变成一次 `rho_str_eq_borrow` 调用，
  在实参表上全有或全无，因此拥有调用恰好消耗一次的操作数保留拥有路径，
  验证器让新调用标记接受所有权检查；而消费调用之后剩余提及为零的堆
  局部直接传递而不是先 dup 后 drop——在指名弱函数的模块中被关断
  （在 callee 内死亡的对象会经 weak_upgrade 变得可观察），并在
  while 条件与循环携带的槽中保留其副本。10k 次迭代的 build+read 循环
  中，全模块的发射调用点从 12 降到 8（用户代码 6 到 3）；build+compare
  从 15 到 9。运行时泄漏检查与 claimcheck 探针保持绿。

- match 不可达性分析在常见字面量分发情形下对分支数是线性的：模式折叠
  为每形状的状态（字面量与范围键集合、通配/全覆盖标志、按类型同一性
  键控的变体与结构体桶），取代对每个较早分支的逐臂两两扫描。警告、
  措辞、span 与边界情形的结果不变——由对 800 个生成 match 程序的差分
  工装验证（1708 条警告，零差异）——且 2000 臂的 match 编译快约 2.3 倍
  （2026-12-12），伸缩守卫确定性地通过。

- playground 编辑器换成 CodeMirror 6，网站说两种语言。垫在背景之上的
  textarea 编辑器被 CM6 适配器取代：行号、活动行、历史、括号匹配与
  自动缩进，分析服务藏在扩展后面——输入时自动触发的补全、悬停提示、
  诊断面板旁编辑器内的 lint 波浪线、光标符号的出现标记、F2 重命名框与
  大纲面板重新接到编辑器门面上；高亮流自与 HTML 高亮器共享的单一词法
  记号源，`./core` 子路径让着陆页与运行 worker 不携带编辑器。全部
  chrome 与页面文案住进一本英文与简体中文的词典——`data-i18n` 属性
  命名每个可翻译片段，选择持久化在 localStorage，内联的头脚本在首次
  绘制之前应用它，两种语言共享一个 URL（相对 URL 在 GitHub Pages 的
  /rho/ 路径下继续可用）；示例下拉按语言渲染标题，以示例自己的
  `// title:` 头为回退。着陆页的"Honest status"小节变成永恒的
  "language" 小节（六个功能组），get-started 变成中性的"Install"小节，
  视觉重设计覆盖两种配色直到 390px。Ctrl/Cmd+Enter 进入编辑器键位图、
  位列 CodeMirror 默认之上（运行不再插入一条杂散空行），closeBrackets
  加入基础扩展，浏览器测试经 `window.rhoPlayground` 句柄驱动编辑器
  ——补全弹窗、编辑器内波浪线、双向持久化的语言切换，以及一个对每条
  i18n 键做双语检查的静态测试。

- README 跟踪新表面。Status 一节记录完整的陷阱记录表面——越界、内存
  耗尽、除法故障、调用深度溢出、带池读消息的断言——与边界省略和
  unchecked 逃生舱并列，还有浮点指令表面（十三个方法及其 NaN 与带符号
  零法则、双向的精确位重解释、常数除法）；Written-in-rho 一节现在以
  标准库领衔——每单元表与"不用即零字节"法则——演示表作为它成为的
  工具层跟在后面，demo/README.md 围绕当前布局重写，工具 README 指向
  std 单元而不是它们被删除的本地副本。

- 文档真相审计：`todo.md` 在册计划的每一项现在带着它对照合并树的真实
  状态——56 项翻为完成并附上证明各自的测试、探针或实验室记录，66 项
  标明已落地的部分并点名剩余，其余保持未完成——收尾于一份排序的
  下一轮候选清单（性能收口、计算算子、编辑器、发布门、引擎广度、
  边界扩展），2026-12-12 的基线一节盖戳声明它就是快照。过时 prose 一并
  矫正：README 的 std 表重数为 34 个单元约 20,470 行并补上缺失的
  `image` 与 `simd` 两行（合并过的 inflate/json 表行也修好）；两处残留
  的"生产级"措辞改为"经验证"；Status 一节的失控递归行与安全性一节的
  "尚无 checked 形式"边缘改为与已发布的深度陷阱和可选 checked 形式
  一致；语言服务器一段陈述跨项目改名/引用与多文件演练场；包表与仓库
  布局描述真实的站点路由并点名 `std/` 与 `lab/`；基准测试一节指向
  `pnpm bench` 与站点渲染的存档记录。

- 导入面法则在故事卖出的地方陈述，而"一个程序、每个宿主"的主张是量出来的
  不是断言的。spec 的模块×WASI 一节如今以发射器实现的法则引领"模块导入
  什么"——从根（程序是 `main`，库是根文件的 `pub fn`）出发的一次可达性
  游走决定每一行导入——表格则带上旧 prose 语焉不详的种种情形：`proc_exit`
  在库构建中绝不出现、可达的打印/读取无论程序还是库都携带
  `fd_write`/`fd_read`、`rho.oom` 仅在 hook 构建且分配可达时出现、
  `rho_clock.*` 仅跟随可达的 clock extern、调用真正到达的每个 extern 各有
  一条 `(module, field)`——死 extern 什么都不贡献。"库构建完全没有 WASI
  导入"的错误主张被矫正：打印的 pub fn 携带 `fd_write`，读时钟的携带
  `rho_clock.*`（都有钉）；`/spec` 的第 8 节同呼吸补齐——表格行、游走
  导语，以及页面此前完全缺失的宿主时钟小节，zh 镜像按位骑乘。证明是
  探针新的对等腿：一个多单元程序（std/clock + std/bench + std/json + 用户
  单元，共五个 rho 文件）编译一次，其导入集按名逐项比较（`rho_clock.clock::`
  一对 + `fd_write` + `proc_exit`），同一批字节在 `rho run` 的内建时钟、
  `--extern rho_clock=<table>`、手工合并导入组的裸 node:wasi（精确表值经
  两种映射流出同一结果）、站点经演练场核心入口（`executeProgram`/
  `callRhoExport`）的 run worker，以及裸 `instantiateRho` 嵌入方之下应答
  同一 stdout——而 `wasmtime run` 与 `rho run --wasmtime` 点名导入对拒绝
  该模块。边缘形状把法则钉在边上：`rhoClockGroupFor` 恰好绑定节里的字段、
  对无时钟模块答 `undefined`；stdin 与时钟骑同一个携带两组导入的模块；
  `--lib` 构建保留可达的 clock extern 而 `proc_exit` 被闸掉。探针从 63
  长到 91 检查，全绿。spec 与 spec-zh chunk 预算跟上页面矫正
  （实测 35.01 / 35.28 KB gzip，上限 36）。

- std/nn 的逐元素家族与两个 SGD 步骤加入四路 SIMD 游走，denseBackward 的
  db 骑上四列游走。`add`、`sub`、`hadamard`、`scale`、`sgdStep` 与
  `sgdMomentumStep` 每步经 f32x4Add/Sub/Mul 走四个元素——每条车道与标量
  顺序相同的单次 IEEE 运算，所以向量形式对每个输入都逐位等同于标量循环，
  NaN 载荷与带符号零也不例外（宽度来自互相独立的单元，绝不来自对求和的
  重结合），末尾 n % 4 个单元保持标量。db——归约形状，SIMD 面首次落地时曾被拒绝
  ——拆成逐列链，逐位精确但 4096x256 下只有约 1.1x（暂定、争用机器）：
  定节奏的是累加器链而不是加载。仍保持标量的，理由对照当前编译器重新
  核查：单链归约（`sum`、`mean`、`mse`）、maxpool2d 与 relu 的严格 `>`
  链（仍无车道比较或混合指令）、adam 的 f64 epsilon 加法、交错 RGB 像素
  运算（无加宽/重排/聚集指令）、dsp 的 f64 FFT（无成文的 f32 契约）、
  video 的字节平面（法则已不再挡住 meanLuma 的次序无关求和——挡路的是
  缺失的字节加宽加载）。交替的 15 轮中位数 A/B、计时前断言校验和、
  网格携带带符号零与 NaN（暂定、安静重测欠着）：逐元素 1.9-2.0x，
  sgdMomentum 1.8x。3 个 claimcheck 探针经真实 std 单元钉住差分逐位
  精确（424 GREEN / 0 RED）。

- std 参考为每个单元配上真正的独立页面，并不再为源码外链 GitHub。`/std`
  现在是单元索引：每单元一张卡——名称、路径、单元自己的标语、`pub fn`
  与类型的数量——每张卡就是通往该单元生成参考页 `/std/<unit>` 的相对
  链接。单元页面是 `rho doc` 对该单元源码的输出，由 prepare.mjs 在构建期
  经 `@play-rho/cli/doc` 的生成器产出（与 `rho doc` 同一条流水线；解析
  诊断会挂掉构建）：每个 `pub fn` 带其精确的源码签名——含类型参数——
  在自己的 `fn-<name>` 锚点下的等宽块里，`///` 文档注释渲染成正文；
  `pub struct`/`enum`/`trait` 形状带字段、变体与方法；impl 块；粘性
  分页大纲；以及该单元的完整源码——用代码卡同一套高亮器——装在一个
  上限 72vh 的可折叠面板里，文本与生成参考所依据的源码逐字一致。GitHub
  源码链接从 std 与 api 的生成器本身移除，所以它们回不来：api 页的逐
  单元小节现在链接各单元自己的页面，单元页面的正文不带任何外链。每个
  单元页有自己的标题与 meta 描述（逐单元生成；zh 标语从 std 文案层承
  接，两个表面无法漂移），以自己的 URL 进搜索索引，骑只装该单元数据的
  独立惰性路由 chunk——34 个 chunk 合计 281.66 KB gzip，最重的 nn
  22.74——访问一个单元只付一个单元的成本，从不为整个库买单。生成数据
  的构建成本是 34 单元共 29 ms。站点套件把每个单元页钉在其源码上（每个
  `pub fn` 一条带锚点的条目、生成正文无外链），浏览器套件走查单元页的
  小节，预算只在实测处移动：search-index 16 -> 20（实测 19.49，含 34
  页的条目）与上述新的逐 chunk 天花板。

### 修复

- **wav 读取器现在拒绝法则一直拒绝的东西** —— `data` 块之后的未知块按
  冒犯块 ID 报 `trailing chunk`，格式块已知但 `data` 未到时的未知块报
  `bad chunk order`；这条严格性在单元头部写了两遍，块循环却在任何位置跳
  过未知块，样本后带元数据块（ffmpeg 的 `LIST`）的文件会被静默读入。
  `std/hyphen` 的头部与 docstring 也改成真实法则 —— 词按最大字母连串在
  词内偏移处断连字（TeX 验证过的行为）—— 而不是声称纯 a-z 词回答空表。
- **轻 `=>` 闭包如今能在多候选重载调用处读到自己的参数类型。** 此前
  重载集的闭包实参在任何候选被考虑之前就按无上下文的方式检查，所以它
  总是撞上 E0207 的墙（"给参数的 fn 类型写注解"），其错误类型拒绝每个
  成员——即便其余实参已经只剩一个能配上：对
  `run((i32) -> i32, i32)` / `run((i64) -> i64, i64)` 写
  `run(fn(x) => x * 2, 21i64)` 无法解析。现在闭包实参改为推迟检查
  （与泛型调用点已在用的两遍形状相同），接受某个 fn 参数元数相配的
  成员，并在获胜成员的 fn 类型之下检查——参数与返回都是，于是与获胜
  者不符的函数体在函数体处报告（E0200），哪个成员都配不上的元数点名
  参数列表（E0208），而没有实参能消歧的调用保留歧义阀门（E0205），
  不再是推断的墙。每条路径上每个实参仍然恰好检查一次。
- **格式化器不再把转义拼写重写成原始控制字节。** 一个写了文档记载的
  `'\0'` 转义的源文件在第一次 `rho fmt` 之前是格式器干净的，而那次
  运行会重新发射 CHARACTER 本身——文件仍然能编译（原始 C0 字节是
  合法字面量），但下游每个工具从此看到的是二进制数据：`grep` 把文件
  叫作二进制，diff 显示 `^@`，原始字节甚至进了已发布的源码
  （`std/regex.rho` 的转义表把 NUL、换页、垂直制表与响铃拼成原始
  字节；大小写折叠、PNG 文本块、Latin-1 编码与空白修剪的 std 测试
  向量也带着它们）。打印器现在拼写出词法器接受的形状：`\t`、`\r`、
  `\n` 与 `\0` 保留短形式，其余每个 C0 控制字符在字符与字符串字面量
  中都取通用的 `\u{...}` 转义（小写十六进制、最少位数）——VALUE
  完全一致，所以每个向量保持逐字节精确——而 DEL 与可打印码点继续
  按自身打印。五个肇事文件全部治愈（`rho fmt` 一己之力修复四个；
  第五个的字节坐在一个插值字符串里——按法则原样打印——于是手工
  改成转义拼写），仓库里不再有任何对 grep 而言是二进制的 rho 源码，
  站点嵌入的 std 源码也重新渲染干净。按控制类逐类钉死，附
  解析 → 打印 → 解析的 AST 往返，fuzz 的字符串/字符生成器现在以低
  频率发射原始 C0 字节与 `\0` 拼写：格式器预言（fmt∘fmt 幂等、AST
  相等、绝不丢注释）在含它们的 4,000 个种子上保持绿。
  spec/overview.md 的转义要点——它此前还声称 `\u` 是被拒绝的转义——
  现在把扫描器实际接受的形状（`\uXXXX` 与 `\u{...}`）与打印器法则
  一起写明。
- **`rho build --dts` 声明不再对富值撒谎。** 原始 flavor 的导出侧行拼的是
  JS 行（`greet(name: string): string`、`Bytes`/`Array[byte]` 拼作
  `Uint8Array`、类型化标量数组拼作普通数组或类型化数组的联合），但 wasm
  导出收下的是一个 i32——堆对象的指针——于是 tsc 愉快地通过了会静默损坏
  数据的调用：`greet("hi", 1)` 把字符串按 ToNumber 的 NaN 传入，即指针 0，
  而 `string` 结果行把返回的裸指针说成文本（实测：该调用回答 `4224`）。
  指针律如今在文件两侧同律——每个非标量值（string、Bytes、Array[byte]、
  类型化标量数组与复合值）都在导出收指针的确切位置拼 `number`，与导入侧
  和复合值行原本的做法一致；JS 行留在确实有包装器做转换的地方，即
  `--web` 胶水的声明。每份原始产物的头部都写明这条律；一个 strict-tsc
  钉子拒绝把 JS 字符串传进富值行、接受协议形状的指针调用；一个真实协议
  宿主（经 `rho_abi_alloc` 分配、写入、读头、释放）通过类型检查并真实
  作答。README、spec/overview.md、zh 规范孪生、站点两个 spec 页与
  `rho build --help` 陈述同一条律；生成类型名前缀的推导律（清单
  `module-name`，否则取输出文件名去扩展名——`-o out.wasm` 的类型名是
  `OutRhoImports`）也一并写在所有适用之处。
- 结构体字面量的初始化按书写次序求值——成文法则如今成立。覆盖第 6 轮发现
  下沉器按结构体的字段声明次序走查、按名字取每个初始化，因此
  `P { y: f(), x: g(), ..base }` 会先运行 `g()`——任何带副作用的初始化都能
  观察到——而规范（双语）与下沉器自己的注释都许诺书写次序，即调用实参与
  集合元素求值的同一顺序。修复先把书写列表求值进临时量，再从它们组装按
  布局排序的分配（按偏移寻址不携带任何求值含义）；base 仍在所有列出的
  初始化之后求值。四种方式钉死（更新次序、同一下沉路径上的普通字面量
  次序、调用基在初始化后只求值一次、装箱单元计数通道），审计还围绕糖面
  与跨单元裸构造器门新增 25 个测试——包括跨单元的 Option 套 Result 套
  Option，旧门在编译期就拒绝这一族。

- 裸枚举变体构造器不再跨单元互相劫持。rho 的裸
  `Some(x)`/`None`/`Ok(e)`/`Err(e)` 不是名义名字——它们按期望类型的
  Option/Result 实例化解析——但检查器把它们关在错误的闸门后面：调用点在走到
  内建路径之前，先向合并模块的非限定变体索引查询该名字的*任意*一次登记，而
  类型体位置（结构体字段、枚举载荷）里每一次 `Option[P]`/`Result[..]` 提及都会
  把那个实例化登记进去。于是第一个在类型体里提及 Option 的单元（std/text 的
  `err: Option[Utf8Err]` 字段）翻转了整个工程的解析模式，其他每个单元的裸
  `Some(bytes)` 随后被对着那个单元的单态化构造器解析——它自己的实例化（更晚才
  创建，在函数签名与函数体检查时，从不入索引）不在期望类型候选之内——编译
  失败，报 `payload 1 of 'Option[text::Utf8Err]::Some': expected
  'text::Utf8Err', found 'Array[byte]'`。std/video 与 std/text 一起导入恰好踩中
  这个；video 驱动为此自带 FNV-1a 而不用 std/hash 来躲开这一对。闸门现在遵循裸
  `None` 已实现的法则：只有用户函数或用户枚举的变体——后者须在当前被检查的
  模块内可见，与变体的模块作用域一致——能遮蔽内建兜底；内建自己的实例化永远
  不能。裸构造器处处按期望类型解析（用户枚举的 `Some` 变体在自己的模块内继续
  胜出，不变），相同载荷仍跨单元共享一个实例化，检查器的跨单元合并路径保持
  原样（一次 map 查找的替换，没有新增 pass）。钉死在七个编译器测试上：五个
  正向（双单元复现编译、运行且以零诊断通过检查，逐单元载荷解析，在检查器
  ctor 记录上断言的单实例化去重，一个外来用户枚举的 Some/None 既不劫持也不
  遮蔽其他单元的裸名字——所属模块内的裸 `Some(9)` 调用与裸模式依旧绑定到它
  ——以及单文件结构体字段投毒形态），两个负向证明旧行为已消失（真正错误的
  跨单元载荷被拒绝且点名叫者自己的期望载荷、外来实例化不出现在诊断里，而旧
  闸门会怪罪 `Option[helper::Point]`；外来用户枚举的 `Some` 不能从另一个单元
  裸构造），加一个 claimcheck 探针（std/video + std/text + std/hash 同处一个
  工程，逐单元裸名字，零存活对象）、video 驱动的校验和移到
  `hash::fnv1a32Bytes`（stdout 钉死逐位相同），以及 std/text 的
  `codePointAt` 分支重新拼写裸 `Some`/`None`、绕行注释退役。
- 格式化器的宽度法则在深层嵌套代码上可能近乎永不结束。值位置的打印器
  `fmtW` 在扁平尝试里把整棵语句子树渲染一遍只为量第一行的宽度，行一旦
  超宽就回退并把一切重渲一遍；块形语句嵌套超过宽度起点的第 k 层，就要
  对最内层文本做 2^(k − 起断深度) 次渲染，于是在深的 `if` 链上
  `rho fmt`（以及每一处格式化形态钉）会坐等许多 CPU 分钟——这正是编译器
  fuzz 在种子 2 上绊住的那颗 stress 种子，一颗 100 层深的 `if` 巢，它
  一挂永挂，其后的种子从未跑过。渲染现在带备忘录：一次调用按节点身份、
  四个布局参数与入口处的注释游标作键，退出游标随文本一同保存，重试直接
  复用扁平尝试的精确答案与游标，而不是重新计算。纯缓存——输出不变（对
  全部 251 个已跟踪 `.rho` 文件的恒等与幂等检查在备忘录前后逐字节相同）
  ——那颗种子 100 层深的源约 2 毫秒完成，修复前的格式化器 14 CPU 分钟
  仍未跑完。
- 编译器 fuzz 从未认识语料里的时钟 extern。mut 模式对 examples/ 与
  demo/ 的每个源做变异，`examples/62-extern-clock.rho` 带着完好的
  `extern "rho_clock"` 声明进了语料，而挂具以无宿主的方式实例化变异
  模块——这类种子全部死在引擎的缺导入错误上（修复后首轮 fuzz 冒出的
  两个失败，种子 95 与 784，都是该示例的变异体）。运行器——worker 与
  直连路径一并——现在为声明了这对时钟的模块绑定确定性时钟：常数而非
  墙钟，挂具的非确定性法则保持原义，读时钟的变异程序与其他程序同法受
  审。完整的种子化 fuzz 现在约 20 秒答完 4000 种子：执行 4333 个程序、
  4069 项格式化器结构检查、1747 个语义神谕，零失败。
- csvjson 套件里那条 UTF-8 解码器测试是解码器缺口年代写下的 `describe.skip`，
  缺口闭合后却一直跳过——一条什么都不测的测试。它描述的拒绝行为
  （`(lead < 0xED)` 把整个 U+F000..U+FFFF 一并拒绝）解码器早已不再做出：三字节
  分支改用等号判别 ED 前导（编译器 e2e 与 strings 套件各有钉）。它现在以未跳过
  的方式重新运行，端到端钉住经 `demo/tools/csvjson` 的干净路径：以 BOM 打头的文档把
  编码标记解码为单个标量 U+FEFF，std/csv 的前导标记法则（`bytesio::bomSkip`）
  把它丢掉，表头干净解析。相邻坏 BOM 用例的注释不再说这串替换符是“readLine 会
  产出的东西”——那是旧解码器的口吻；今天它是 `bomSkip` 法则点名的另一种前导
  标记拼法。同一次清扫把旧口吻残存的其余各处一并退役：`std/tests/csv_api.rho`
  与 `std/tests/bytesio_api.rho` 的 BOM 注释（“readLine 会产出/留下的东西”）与
  `demo/tools/rholex/rholex.rho` 的词法器注释（“已上报上游的已知解码器缺口”）如今都
  描述今天的解码器——原始标记以单个标量 U+FEFF 到达，替换符串是 `bomSkip`
  对前导标记的另一种拼法。
- 临时局部合并 pass 的读枚举漏掉了 `V128` 落地加入的三种 SIMD IR 类别
  ——它是唯一一个其私有 switch 未被清扫覆盖的 pass。该 pass 自己的镜像
  法则（"会改名的操作数类别与读枚举精确镜像，因此读永远不会被漏掉"）
  在纸面上即被违反：带一个被计数的读与一个 SIMD 读的临时可能折叠其唯一
  被计数的读者，把 SIMD 读搁浅在永远不被写的局部上（一类今天逐站点
  临时纪律从未拼出的误编译，但只差一次改写），而每个 SIMD 操作数临时
  都读作零读，v128 拷贝对从不合并。两个 switch 现在携带这些类别
  （`splat`/`extract` 读 `src`；`replace` 读 `src` 与 `value`），五个
  IR 计数钉外加一条全模块悬空读不变式钉住法则，一个探针以零泄漏驱动。
  A/B 实测（同进程，机器有争用）：开启合并后 fir 的墙钟时间下降
  45.5–46.2%，tap 斜率读数 0.351–0.359 ns/tap——对 Rust 1.32–1.35x，
  而归因前时代实测 2.35x。

- WASI interop 探针的 `rho_abi` 钉在复合边界把格式顶到版本 5 之后仍
  写着格式版本 4，于是 `tools/wasi-interop.mjs` 以红退出——44 项检查
  43 绿，唯一的失败就是那条过时断言本身——自该变更落地以来一直如此。
  钉现在读取编译器实际发射的版本，探针重新全绿。

- 语言服务器的缺失导入 quickfix 不再把工具链的内建 `std` 当作建议根。
  它自动乘骑在每个项目中，其泛用名字（normalize、trim、sort 等）拒绝了
  每一条与它们冲突的唯一答案建议——一旦 std/audio 落地，导出
  `normalize` 的项目依赖什么建议都给不出。显式 std 导入照旧精确解析，
  声明自己 `std` 的项目保持完整参与。

- 重命名、高亮、悬停与定义现在看见字符串插值内部的标识符读取：
  `"${x}"` 折叠为一个词法记号，而语言服务器的出现遍历从未下到字面量的
  已解析部分——重命名一个在插值中使用的绑定会把旧名字留在字符串里，
  重命名后的程序无法编译。这些部分现在加入出现索引（引用、高亮与
  重命名），光标侧的解析器为悬停与定义读取它们，边界规则保证光标停在
  成员访问点号上时不会重命名接收者。嵌套插值与部分内部的成员访问都有
  覆盖；覆盖清扫留下的已钉 repro 解除跳过并通过。

- 内建参考印出过一个无法编译的拼法：`string::intoBytes(s)` 被文档化为
  限定调用，而检查器的限定调用回退只覆盖 `from_bytes` 与
  `from_bytes_lossy`（方法形式 `"hi".intoBytes()` 一直可用）。回退现在
  也覆盖 `intoBytes`——限定与方法拼法编译到同一内建，由测试钉住相等。

- 来自性能调查的四个复杂度与栈安全修复，每个都带着一个在修复前编译器
  上为红的测试。结构体字面量字段匹配是 O(F^2)——每个书写字段都对定义
  跑一次线性查找；StructDef 上的名字->下标备忘（首次出现胜出，因此
  重复字段诊断不变）同时服务检查器的字面量路径、泛型推断路径、结构体
  模式的未知字段扫描，以及经 provided-by 映射（保持求值顺序）的降级器：
  16,000 字段的字面量此前 752 ms，现在 68 ms（2026-12-13），节奏测试
  钉住宽结构体形状。单态化队列以 Array.prototype.shift 排空——对不同
  实例是 O(I^2)；一个头部游标在排空期间处理 push，语义相同。内联器的
  transformList 曾像 rc.ts 显式栈重写之前那样递归下降嵌套——深降级的
  match 溢出 JS 栈；它现在携带同样的 WalkFrame 模式（站点顺序、预算
  记账与输出结构保持），栈安全测试驱动 60,000 层深的 IR 穿过内联器
  ——它此前抛 RangeError。字符串池的永生字面量曾以展开 push 拷贝，
  越过 V8 的实参上限即抛；拷贝改为按 4096 字节分块，约 200 KB 的字面量
  能编译运行。

- 在方法签名命名 `Self` 的 trait 之上的 `dyn Trait`——包括每个运算符
  trait——绕过了文档载明的对象安全规则（`canBeTraitObject` 从未被
  调用），随后签名的 Self 在任何 impl 之外失败为指向 trait 声明的
  `unknown type 'Self'`。守卫现在在写下 `dyn` 处触发，点名真正可用的
  界限，两个把 trait 命名为 `Sub`（与预定义运算符 trait 撞名）的
  fixture 已改名。

- 边界检查省略 pass 是递归遍历的——rc 与 inline 改写之后最后一个递归
  遍历——其循环分析在约 6,500 个 match 分支之上抛出。它现在携带
  WalkFrame 模式（可见性链改为链接节点，顺带去掉每层一次的数组拷贝），
  流水线约一秒编译两万臂的 match；实测上限约 830,000 臂，那里下一个
  限制是 RC 插入器的 map 容量，而不是任何递归（二分，2026-12-13）。
  测试驱动一个活的 20,000 臂 match 与同一个 match 作为死代码；两者在
  修复前的编译器上都是红的。

- 模块的静态数据段必须塞进初始页，因此字面量池超过 64 KiB 的模块无法
  以默认构建实例化。默认现在自动适配——初始页为
  max(1, ceil(heapStart/64 KiB))——而显式初始页仍是契约：过小在编译期
  失败并指名所需页数，maxPages/fixedMemory 对生效的初始值做验证。清单的
  `initial-pages` 键与 `--initial-pages` 标志端到端可选，因此一个
  70 KB 字面量的模块无需配置即可构建运行；内核模块逐字节相同
  （2026-12-13 对照 stash 构建实测）。

- 十一处检查器与闭包断言从子串匹配升级为精确消息 + 代码钉（分支类型
  不匹配、break/continue 位置、非穷尽 match 措辞、浮点与混合精度的
  for-range 边界、五条 use-after-move 文本），每条都先运行诊断确认。

- 多文件摊平器现在像其他任何位置一样重写元组类型与元组字面量元素，
  把"先绑定到局部"的变通从 std/bytesio 移除。

- 四个一直在悄悄掩盖覆盖的 fuzz 工装 bug：变异 worker 从未运行过
  （其 runner 从父目录解析相对导入，而那里没有 dist）；worker IPC 把
  wasm 字节压平成纯 JSON，每个变异二进制运行都在引擎处失败（现已换
  高级序列化）；触发 rho 某个已定义陷阱记录的变异程序与杀死计时器
  竞速，被报告为失败而不是被放弃的运行（worker 读取记录并按类别
  计数）；多文件生成器使用未导入的名字，每个多文件种子都被无计数地
  拒绝。

- 语言服务器的 stdio 传输把一条组帧消息上限在 10 MiB
  （`MAX_MESSAGE_BYTES`）：损坏或恶意的 `Content-Length` 头曾让解析器
  为整个声称的体缓冲并等待，因此单行（"Content-Length: 2000000000"）
  就能把服务器推向内存死亡。过长的声称现在是一条可读的解析错误，点名
  声称长度与上限，声称的体逐块丢弃使任何东西都不累积，流在下一个头处
  重新同步——超长帧之后的有效帧仍会到达。缺失或非法头的拒绝及其
  重新同步也被钉住。

- 客户端从未打开的文档收到 `textDocument/didChange` 现在被忽略，而不是
  把它的区域编辑套在空基线上、发明编辑器从未显示过的文本；
  `didOpen` 仍是进入文档存储的唯一门。版本低于已存版本的变更
  （乱序或重放的通报）同样被丢弃，等于或更新的版本照旧分析，省略版本的
  客户端保持总是分析的行为。

- 语言服务器的回退签名打印器（在检查器解析出的签名不可用时用于悬停、
  符号与补全）按编译器格式化工具与 `rho doc` 的拼法镜像书写声明：
  保留 `[T, U]` 类型参数表，未写返回值的保持未写，而不是发明 `-> unit`
  （检查器解析的显示继续显示 `-> unit`——那个分支是检查器的答案，不是
  源码镜像）。detail 与 extern 孪生遵循同一规则，新的漂移守卫
  （`tools/twin-drift.test.mjs`）让两个签名打印器对 std 的每个顶层 fn
  保持逐字节相等，并让编译器的 `offsetToLineCol` 在 CRLF、星平面、
  文档末尾与空语料上与服务器本地 `lineColAt` 恒等。
- **std/geom 的圆头线帽啃进了笔画。** `capEmit` 的 Round 分支把半圆盘
  弧从行走左法线经 BACKWARD 方向扫起（`a0 + pi*t/k`），所以圆头帽不是
  在末端外添一个半圆盘，而是在带子上啃掉一个半圆盘的口——SVG 自己的
  定义是帽为沿行进方向外凸的半圆盘。一条 3px 圆头线刷出了 50 个像素
  中心，而它的 butt 孪生刷出 54 个；圆头帽必须严格覆盖多于 butt。
  从没有任何测试在 OPEN 路径上行使过 Round 帽（example 67 的圆头是
  封闭环，帽不适用），这就是这个 bug 能在描边落地时存活的原因；
  imgkit 展示项目的带子与帽的钉抓住了它——带子丢了列而且帽什么都没
  添，一次暴露。修复把弧改为 `a0 - pi*t/k`，沿段的行进方向扫起，法则
  写在注释里（std/geom.rho 的 `capEmit`），JS 孪生同步更新
  （`tools/std.test.mjs` 的 `jsCapEmit`），std 轮廓钉重落（末端帽的
  弧如今在段末端 +x 处，起点帽在起点 -x 处），claimcheck 的
  svg/arc-stroke 钉从 1782 移到 1790——正是帽赢得的那八个像素中心。

## [0.1.0] - 2026-12-11

第一个语言版本。rho 从零重启——项目更早的两条线保存在 `backup/first-pass`
与 `backup/second-pass` 分支上——本条目描述重启之后语言与工具的现状。
工具链各包已为 npm 做好准备——`@play-rho/compiler`、`@play-rho/cli`、
`@play-rho/vite-plugin` 等——并有一个 pack 级发布门端到端地证明安装后的
流程。

### 新增

- **编译器**（`@play-rho/compiler`）：带源码 span 的词法器、带错误恢复的
  解析器、带穷尽性检查的类型检查器、中层 IR、由专门 pass 插入并静态
  检查的确定性引用计数，以及带线性内存、强/弱计数 8 字节对象头的
  WebAssembly 发射器。
- **语言**：
  - 函数与递归；`let` 与 `let mut`；赋值与全部复合赋值：`+=`、`-=`、
    `*=`、`/=`、`%=`、`&=`、`|=`、`^=`、`<<=`、`>>=`。
  - `if`、`else if`、`else` 与块表达式；`while`、`break`、`continue`；
    对排除（`a..b`）与包含（`a..=b`）区间的 `for` 循环——在 `i64` 边界
    处精确——以及对 `Array[T]` 的循环，循环变量不可变。
  - `i32`、`i64`、`f32`、`f64`、`byte`、`bool`、`char`、`string` 与
    `unit`。`byte` 是无符号 8 位：每个算术结果都掩码到低 8 位，`>>`
    移入零。整数字面量接受 `_` 分隔符与带范围检查的类型后缀。
  - 带文档载明优先级的位运算 `&`、`|`、`^`、`<<`、`>>`，以及数值类型
    与 `char`/`byte` 之间的 `as` 转换；浮点到整数向零截断并饱和而不是
    回绕，浮点到 byte 收敛到 0..255。
  - `struct`，包括泛型 `struct Name[T]`；`enum`，每个变体带零个、一个
    或多个载荷，包括泛型与递归枚举；对枚举值（嵌套载荷模式包括在内）
    与对 `i32`、`i64`、`byte`、`char`、`string`、`bool` 及浮点字面量的
    穷尽 `match`。
  - match 模式：或模式 `A(x) | B(x)`（各备选以相同类型绑定相同名字；
    体只对匹配上的备选运行一次）、分支守卫 `pat if cond => body`（守卫
    为假落到后面的分支；带守卫的分支从不算入穷尽性）、结构体模式
    `Point { x, y: py }`（每个字段按名字列出，顺序任意；没有 `..` rest）、
    `i32`、`i64`、`byte` 与 `char` 上的范围模式 `a..b` 与 `a..=b`，以及
    对 `f32`/`f64` 被匹配值带字面量浮点模式的 `match`（NaN 不匹配任何
    字面量并落到兜底；浮点与范围总需要通配分支）。
  - `trait` 与对具体类型的 `impl Trait for Type`、包括泛型在内的固有
    `impl` 块，以及编译期方法调用。
  - 泛型函数与泛型结构体/枚举类型参数上的 trait 界限：
    `fn draw[T: Shape](x: T)` 与 `struct Box[T: Draw]`，trait 表以 `+`
    分隔。每次实例化都重新检查具体实参对每个有界 trait 拥有 `impl`；
    对参数的方法调用静态分发到那个 impl——没有 vtable，没有动态分发。
    泛型类型也可以在其裸参数之上实现 trait（`impl Draw for Wrap[T]`），
    为每次实例化满足界限。
  - 泛型函数的类型实参总从实参与注解推断；按实例化的类型检查；实例化
    深度守卫。
  - 闭包与函数类型：`fn(x: i32) -> i32 { ... }` 表达式，注解、结构体
    字段、枚举载荷与集合元素中的 `(A, B) -> R` 类型；裸函数名作值；
    捕获按值进行，唯一的例外是被捕获的 `let mut` 变量成为共享堆单元。
  - 方法值：`h.op`（不调用它）求值为基于创建时接收者按值副本的函数值
    `(args) -> R`——对接收者副本的闭包。堆接收者（`string`、`struct`、
    `enum` 等）移动进方法值，原绑定变为不可用，与闭包捕获完全一致；
    内建集合方法（`push`、`get` 等）仍必须被调用。
  - 可变捕获：被任何闭包捕获的 `let mut` 变量装箱为共享堆单元。闭包与
    外围函数都经由该单元读写变量并观察彼此的写入；两个闭包可共享一个
    单元；循环体内的声明每次迭代分配新鲜单元；单元被引用计数，在最后
    一个引用（函数帧或逃逸闭包）丢弃时释放。
  - 内建 `Option[T]`、`Result[T, E]` 与 `?` 运算符。
  - 集合上的迭代：`for` 循环接受 `Set[T]`——进入循环时快照为其存活元素
    的数组，因此体内的变异无法影响正在运行的循环——以及 `Bytes`，给出
    `byte` 元素；`Map.keys()` 与 `Map.values()` 返回存活条目的快照数组，
    像任何数组一样可迭代。哈希表访问顺序是槽位顺序，因此未指定。
  - `Array[T]`；`Map[K, V]` 与 `Set[T]` 是带 `remove` 的哈希表，键（与
    Set 元素）限定为 `string`/`i32`/`i64`/`byte`/`char`/`bool`——数组
    元素与 Map 值容纳任何类型，包括 `i64`/`f64`；`Bytes`；带 `weak_new`
    与 `weak_upgrade` 的 `weak[T]`。
  - `+` 字符串拼接、基本类型的插值 `"${expr}"`、字符串相等与按字节的
    `.len()`。
  - 打印：`print`、`println`、`eprint` 与 `eprintln`，经 WASI preview1
    的 `fd_write`，最短可往返浮点格式化，无指数记法。
  - 输入：经 WASI preview1 `fd_read` 的 `read_line()`——每次调用一行
    stdin，换行（及其前的回车）被剥掉，输入结束为空字符串。
  - 多文件程序：`import "vector.rho";` 相对导入文件的目录拉入文件；
    文件词干命名模块，每个被导入的项都限定使用（`vector::Item`、
    `vector::fn(...)`）。什么都不再导出——传递性的也不行；循环是点名
    链条的编译错误；泛型跨模块边界单态化；根文件拥有 `main`。
  - 入口点被验证：`main` 不带参数并返回 `i32`、`i64` 或 `unit`；没有
    `main` 的模块仍作为库接受。
- **命令行**（`@play-rho/cli`）：`rho build`、`rho check`、`rho run`
  （在 Node.js 上，或带 `--wasmtime` 在 `wasmtime` 上）与 `rho fmt`。
  `rho run` 执行 `main()` 并在两条路径上把程序的输出中继到 stdout 与
  stderr。两条路径都以 `main()` 返回的状态退出（截断到 0..255），并把
  stdin 接到 `read_line()`。`build`、`check` 与 `run` 从磁盘、相对输入
  文件解析 `import`，并在每个模块自己的文件名下报告诊断。
- **语言服务器**（`@play-rho/lsp`）：经 stdio 的诊断、悬停、转到定义、
  补全与文档符号，无运行时依赖。对磁盘上的文件，服务器尽力解析
  `import` 并把被导入模块的问题呈现在导入行上；悬停对模块限定项回答。
- **Playground**（`@play-rho/playground` 与网站）：在浏览器中编辑、运行
  与分享程序。程序在带时间限制的 worker 中运行，无尽循环无法冻住页面。
  打印输出显示在返回值上方。
- **网站**（`@play-rho/site`）：着陆页与 playground，以 esbuild 构建，
  由 workflow 发布到 GitHub Pages。
- **VS Code 扩展**（`@play-rho/vscode`）：语法高亮与语言服务器客户端。
  尚未发布到 Marketplace。
- **示例**（`examples/`）：展示程序集中一处，每个都由测试套件对照其
  `// expect:` 头声明的结果编译运行，对照其可选 `// expect-print:` 头
  声明的 stdout 行，并要求规范格式化。

- 经第十三个预定义运算符 trait `Cmp` 实现用户类型上的顺序比较。
  `impl Cmp for V { fn cmp(self, other: V) -> i32 { ... } }` 提供
  `<`、`<=`、`>` 与 `>=`：`self` 排在 `other` 之前时方法返回负值，相持
  返回零，之后返回正值（Rust 形状；推荐 `-1/0/1` 纪律，但运算符只读
  符号，所以 `self.tenths - other.tenths` 是合法的 `cmp`）。每个运算符
  在编译期经与 `+` 相同的运算符 trait 分发降级到 impl 的单态化方法，
  后接与零的比较——`a < b` 即 `a.cmp(b) < 0`——表达式的类型是 `bool`；
  `==`/`!=` 仍在 `Eq` 上。它作用于结构体与枚举，泛型 trait impl 按实例
  物化，`T: Cmp` 界限允许对参数使用 `a < b`。元组保持只有相等（对元组
  排序被拒绝），基本类型保留其内建比较（`impl Cmp for i32` 被 与
  `Add` 相同的法则拒绝），固有 `cmp` 不满足运算符，返回类型不是 `i32`
  的 `cmp` 无法通过普通的 trait 完整性检查。
- 重载运算符类型上的复合赋值。当左值类型拥有匹配的运算符 trait impl
  时，`x += y`（以及 `-=`, `*=`, `/=`, `%=`, `&=`, `|=`, `^=`, `<<=`,
  `>>=`）降级为二元运算符的 impl 调用并把结果写回——与 `x = x + y`
  相同的 RC 法则（旧值丢弃、新值绑定，经泄漏检查验证）与普通赋值相同的
  可变性法则（`x` 必须是 `let mut`）。它作用于普通局部、结构体字段
  （`h.acc += v`）与被捕获的 `let mut` 变量（写入经共享单元）。基本类型
  与字符串保留其内建快速路径——数值复合赋值仍是机器操作，字符串 `+=`
  保留其摊销的原位折叠——没有 impl 的用户类型得到指名道姓的诊断
  （`type 'V' has no impl of 'Add'; 'x += y' needs one`）。
- CLI 中的清单式项目。`rho.toml` 文件（`[package]` 带 `name`、`version`、
  `entry`；默认是目录名、`0.1.0` 与 `src/main.rho`）描述一个项目，
  `rho build`、`rho run` 与 `rho test` 从工作目录向上查找找到它：
  `rho build` 写 `target/<name>/<name>.wasm`，`rho run` 构建入口并运行
  构建出的模块，`rho test` 搜索整个项目。带显式文件实参时这些命令保持
  单文件。清单解析器是小型内嵌的 TOML 子集，错误带位置；未知键、错型
  值与坏语法在其行列被点名，绝不静默忽略。
- `rho init <dir>`（别名 `rho new`）搭建 hello-world 项目——`rho.toml`、
  `src/main.rho`、给 `/target` 的 `.gitignore`。它拒绝非空目录，除非
  `--force`，而 `--force` 只添加缺失的脚手架文件，从不重写已存在的。
- `rho package` 写 `target/package/<name>-<version>.zip`，内含编译好的
  模块、清单，以及恰好产出它的那些源码。归档是确定性的：条目排序，
  以固定时间戳 1980-01-01 不压缩存储，因此相同源码的重复运行产出
  逐字节相同的 zip（CLI 测试逐字节验证）。
- `rho test` 与 `rho fmt` 的搜索现在也跳过 `target/`——项目命令写入的
  目录。
- 字符串可被拆解：`for c in s` 迭代字符串的 Unicode 标量值，`s.chars()`
  以快照 `Array[char]` 返回它们，`s.char_at(i)` 以 `Option[char]` 返回
  字符下标处的字符（越界为 `None`——绝不陷阱），`s.chars_count()` 数
  字符而 `s.len()` 数字节。自由形式 `str_chars`、`str_char_at` 与
  `str_chars_count` 共享内建。解码处处适用同一条法则：每个无法加入
  良构 UTF-8 序列的字节产生一个 U+FFFD 并恰好消耗一个字节。
- `Bytes` 可作 `Map` 键与 `Set` 元素：它们按内容哈希与比较，跨内容相同
  的不同对象去重，表像任何堆键一样丢弃它们。它们可变——插入后仍被
  push 的键只在旧内容之下保持可达。
- `rho test`：展示示例已在使用的头部约定的测试运行器。不带路径时发现
  当前目录下每个 `*.test.rho`——跳过 `node_modules`、`build`、`dist` 与
  隐藏目录——每个路径参数是一个按原样运行的文件，或以同样方式搜索的
  目录；`--list` 打印找到的内容，每行一个路径，不运行任何东西。每个
  文件必须编译并运行而不陷入陷阱；`// expect:` 头声明 `main()` 必须
  返回什么，重复的 `// expect-print:` 行声明程序的全部 stdout。输出是
  每文件一行 `✔ name` 或 `✘ name — reason`——名字是它的 `// title:`，
  否则是相对工作目录的路径——后跟 `N passed, M failed` 摘要；退出状态
  仅在全部通过时为 0，任一测试失败或一无所获时为 1。`--wasmtime` 经
  外部 wasmtime 运行同样的检查，那里被检查的值是 `main()` 交给
  `proc_exit` 的退出状态，因此只有低字节内的值在那里可查。两个引擎都
  走 `rho run` 使用的代码路径。
- `rho fmt` 接受任意数量的路径与目录，而不只是一个文件：每个文件实参
  按原样格式化，每个目录按 `rho test` 的规则搜索 `*.rho` 文件（递归，
  跳过 `node_modules`、`build`、`dist` 与隐藏目录，排序），不带路径时
  搜索当前目录。写入原地进行，每个重写的文件一行
  `formatted <path>`，多文件运行以摘要结束
  （`N formatted, K already formatted, W warnings, F failed`——在
  `--check` 下为 `N formatted, K unformatted, ...`）。解析失败的文件是
  一个失败文件，带其诊断报告并被跳过——它从不中止批次，任一文件失败时
  退出状态为 1。持有格式化工具无法安置的注释的文件仍保持原样，并带
  指名它的警告：在 `--check` 下这使检查失败，否则运行跳过该文件继续，
  因此注释绝不会被丢弃。`--check` 本身作用于任意数量的路径，任一文件
  未格式化、有无法安置的注释或解析失败时退出 1，每个文件都验证为已
  格式化时退出 0，一无所获时以清晰消息退出 1。一个显式点名的文件保持
  之前精确的单文件行为与输出：安静、无摘要。
- 自尾递归消除：新的 IR pass（在降级与 RC 插入之间）把递归调用全为
  尾调用的每个函数重写为循环——每个尾调用变成参数重绑加跳回函数入口
  ——因此 N 次迭代的尾递归运行使用一个 Wasm 栈帧而不是 N 个（到
  1,000,000 的计数循环在普通递归栈溢出的地方运行）。尾位置指调用的
  结果原封不动地流向函数返回：`return f(...)`、尾表达式、`if`/`else`
  分支中的同一位置，以及 match 的无守卫兜底分支（`_ => f(...)`）；在
  其他一切 match 分支中只有 `return f(...)` 形式合格，那里的分支表达式
  保持普通调用。pass 按函数放弃（保留正确的普通递归）：参数被闭包
  捕获、自调用处于非尾位置（包括 `while` 体内），或相互递归——后者
  原样不动。RC 平衡检查器像验证任何降级循环一样验证改写后的函数体。

- playground 编辑器背后有语言服务器的分析。`@play-rho/lsp` 现在发布
  `./analysis` 入口：服务器的纯的、无 Node 的一半（关键字与内建元数据、
  坐标转换、词法作用域、悬停、补全、文档符号），它把编译器作为参数而
  不是导入它，因此浏览器包不会连带拉入编译器。服务器在 `handlers.ts`
  中保留其 stdio 协议、文档同步、基于磁盘的项目解析与转到定义，其余
  委托出去。`@play-rho/playground` 长出 `createLanguageService(api)`：
  `completions(source, line, col)`、`hover(source, line, col)`、
  `documentSymbols(source)` 与 `diagnostics(source)`，架在每个源文本
  一个的缓存分析 pass 上，行列从 1 起。playground 页面把它接进编辑器：
  Ctrl+Space 打开可键盘导航的补全弹窗（方向键、Enter/Tab 插入、Escape
  关闭，失焦、滚动与点击时关闭），鼠标停在符号上时提示显示其类型或
  签名，诊断在两种配色的高亮背景上按其范围获得波浪下划线。
- playground 页面在编辑器旁显示文档大纲：程序的函数、结构体、枚举、
  trait 与 impl 块及其成员，由更新诊断的同一个去抖检查 pass 刷新
  （每击键一次分析——大纲读服务的缓存表，绝无第二次 pass）。点击条目
  在编辑器中选中声明的名字，textarea 的光标落到其行上，包含光标的声明
  所在条目随光标移动保持高亮；空程序显示安静的"No declarations."占位，
  手机宽度下面板叠在编辑器下方并在封顶高度内滚动。文档符号现在报告
  impl 块，以其 trait 与目标命名（`Draw for Point`，作为 LSP `Class`
  符号携带其方法为子节点），语言服务器的大纲也因此获得它们。
- `rho-lsp` 的重命名、引用与格式化：服务器长出
  `textDocument/references`、`textDocument/prepareRename`、
  `textDocument/rename` 与 `textDocument/formatting`，VS Code 扩展提供
  它们。重命名是单文档的：重写打开文件中符号的每次使用，遵守遮蔽，
  模块限定的名字报告为不可重命名而不是半途改名。格式化复用格式化工具
  绝不丢注释的契约，必须移动的注释让文本保持原样。playground 页面把
  同样的东西接进编辑器：<kbd>F2</kbd> 在光标符号上打开重命名框，
  Format 按钮（或 <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd>）重新
  格式化，以同样的方式拒绝。
- 用 rho 写的 JSON 工具，位于 `demo/`：产生带位置错误值的解析器、
  规范序列化器（成员按字节排序、经精确十进制转换的最短可往返浮点）与
  结构相等——约 2,150 行，任何地方都没有递归（显式的堆侧栈），5,000 层
  深的文档可往返。其 fixture 在 `rho test demo/` 下运行，
  `tools/demo.test.mjs`（`pnpm test` 的一部分）对宿主的 JSON 解析器
  fuzz 数字处理，运行两个引擎并做泄漏检查；解析 55 KB 文档每次往返约
  2 ms。
- 编辑器中的出现高亮与类型感知补全：`rho-lsp` 长出
  `textDocument/documentHighlight`——光标符号的每次使用，在分析可证明
  处分类读/写（赋值目标与 `let` 名字是写；字段目标的基对象仍是读）
  ——而 `.` 之后的补全现在解析接收者类型并提供它真正拥有的：用户声明
  的结构体/枚举 impl 方法，带具体类型实参拼进每条签名的内建
  `string`/`Array`/`Bytes`/`Map`/`Set` 方法
  （`fn get(key: string) -> Option[i32]`），按点号之后已输入的内容做
  前缀过滤。VS Code 扩展通告该能力；playground 在编辑器背景中高亮
  光标符号的出现（去抖，光标离开符号时清除，两种配色），其补全弹窗
  长出 `method` 类别。
- match 结构体模式接受 `..` rest 模式：`Point { x, .. }` 通过命名字段的
  子集匹配，未列出的字段既不绑定也不检查。`..` 每模式至多出现一次，
  位置任意（开头、中间或结尾——字段按名字绑定所以位置无意义，格式化
  工具保持书写位置）；`.. name` 是编译错误，因为 rest 不能绑定，裸的
  `Point { .. }` 匹配结构体的每个值。带 `..` 的结构体模式在每个被点名
  字段的模式覆盖其字段类型时计入穷尽性，未绑定的字段留在被匹配值的
  所有权中，因此模式本身不 dup、不 drop、不泄漏任何东西。
- 两个展示示例：`examples/13-trait-bounds.rho`（泛型函数与泛型结构体上
  的 trait 界限，每界限多个 trait）与 `examples/14-match-guards.rho`
  （带守卫分支、或模式与范围模式）。
- 五个新的展示示例：`examples/15-shared-captures.rho`（被捕获的
  `let mut` 作为共享单元，方法值作为函数值）、
  `examples/16-struct-patterns.rho`（带字段字面量与 `..` rest 的结构体
  模式）、`examples/17-sets-bytes-maps.rho`（`Set` 去重与迭代、`Bytes`、
  `Map.remove` 与 `keys()` 快照、`+` 字符串拼接）、
  `examples/18-read-line.rho`（输入结束处的 `read_line()`）与
  `examples/19-tail-recursion.rho`（`i64` 上到 1,000,000 的尾递归计数，
  由循环改写在单个栈帧中运行）。
- VS Code 扩展在真实编辑器宿主内得到验证。`pnpm --filter rho smoke`
  下载稳定版 VS Code（进 OS 临时目录，从不进仓库），经
  `@vscode/test-electron` 以 checkout 中的扩展启动它，打开一个带刻意
  类型错误的 `.rho` 文件，并断言 `rho` 诊断与补全应答经真实编辑器 API
  到达。该运行是可选加入的，常规测试循环保持短促：除非设置了
  `RHO_VSCODE_SMOKE=1`、缺少 `@vscode/test-electron` 或网络不可达，
  冒烟测试以理由跳过自己，而 `RHO_VSCODE_SKIP_DOWNLOAD=1` 复用此前
  下载的副本而不是联网。
- 扩展的无头套件覆盖服务器解析逻辑与线协议：`resolveServerCommand` 对
  workspace checkout（以 `ELECTRON_RUN_AS_NODE` 运行的兄弟
  `packages/lsp` 构建）与独立布局（`PATH` 中的全局 `rho-lsp`、自定义
  `rho.lsp.path` 加 `rho.lsp.args`）做单元测试，与派生的 `rho-lsp` 经
  真实 stdio 帧的裸 LSP JSON-RPC 对话检查 initialize 能力、损坏程序的
  `publishDiagnostics`、`shutdown` → `exit`（干净时码 0，`exit` 先于
  `shutdown` 到达时码 1），以及服务器在一个带无法解析导入的文档之后
  继续应答。
- 内存耗尽契约现在陈述在运行时被文档化的地方，并由测试钉住。spec 的
  运行时一节（spec/overview.md）写明 `RhoOOM` 中止的含义：每次分配都在
  它所启用的状态改变之前尝试（数组增长、映射重哈希、字符串构建），因此
  宿主异常结束 wasm 调用时不存在半变异的集合；生成的代码还在 `rho.oom`
  调用之后立即陷阱，因此返回而不抛出的宿主垫片仍无法恢复模块；被中止的
  实例不保留可恢复状态——重新实例化是唯一应对。两个端到端测试钉住可
  观察的两半：在已中止实例上再次调用 `main` 再次抛出 `RhoOOM` 而不是
  恢复运行，同一程序的新鲜实例计算出真实结果，不受被中止运行的影响。
### 变更

- 被释放的堆块经尺寸分类的 free list 回收，而不是留给 bump 指针。
  strong 与 weak 计数双双归零的每个块回到 2 的幂分类（16 B 到 2 GiB，
  每类一条 LIFO 链，精确分类弹出、无拆分）；该分类的下一次分配取回
  块且载荷清零，bump 分配预留完整分类尺寸使回收块总能放进其分类。
  churn 形状的程序以存活集合而不是累计分配量达峰：100k 闭包 churn 从
  2.9 MB 降到一页 64 KiB，解释器微基准从 6.7 MB 到 64 KiB，重复的
  10k 映射构建复用其槽数组与键字符串。`__rho_live_objects` 继续计数
  已分配但尚未回收的块，退出时泄漏检查不变。运行时无法分类或恢复
  尺寸的请求（2 GiB 及以上，以及低于最小分类且尺寸不可恢复的缓冲）
  照旧被抛弃，绝不被错误分类。
- 线性内存几何式增长：分配器请求其短缺的页加当前尺寸的一半，因此
  分配密集的循环以少数几个大步增长，而不是每次一页 64 KiB。峰值线性
  内存可能上升（实测探针上至多约 1.5 倍），换来花在增长上的时间
  大幅减少。
- 失败的内存增长是干净的运行时错误而不是裸陷阱：每个模块导入一个
  `rho.oom` 宿主函数，分配器在 `memory.grow` 拒绝时调用它，
  `instantiateRho` 以抛出 `RhoOOM("out of memory")` 呈现它，`rho run`
  在 stderr 打印 `out of memory` 并以状态 1 退出。（`rho run
  --wasmtime` 以 wasmtime 的 `-W unknown-imports-trap` 链接该导入，
  在那里它作为陷阱触发。）
- 编译器构建模块实测更快，瞬态内存约省一半：二进制发射器写进倍增的
  `Uint8Array` 并用类型化写，而不是增长装着装箱字节的普通数组。
- 字符串字面量是静态的永生池对象（dup/drop 对它们是无操作），而不是
  每次提及一次堆分配，字符串插值把各片段折叠为一次 n 元拼接——一次
  尺寸 pass、一次分配、每片段一次拷贝——取代每步都分配的左折叠。
- 字符串哈希按字读取（`u32` 半上的 FNV-1a lane 加 murmur3 `fmix32`
  收尾器），而不是按字节。哈希值变了；任何东西都不跨编译持久化，
  模块中的每张表经同一函数哈希。
- `Map` 与 `Set` 查找走真哈希表（开放寻址上的 FNV-1a 哈希），取代
  之前的线性扫描。
- 浮点格式化产出可往返的最短十进制，从不用指数：`1.0` 打印为 `1`，
  `3.5` 为 `3.5`，`1e21` 展开每一位数字。
- `rho build` 创建其输出路径的目录，无法写入的输出以单行错误报告。
- `rho fmt` 报告语法错误，而不是静默让文件保持原样。
- `rho run --wasmtime` 经生成的 `_start` 导出把模块作为 WASI 命令执行；
  两条运行路径都把 `main()` 的返回中继为进程退出状态（i64 结果回绕为
  i32，截断到 0..255），取代 wasmtime 总以 0 退出的实验性 `--invoke`。
  wasmtime 本身拒绝中继 126..255 的状态，因此那些运行以它的错误结束
  而不是状态。
- `Structs and traits` 展示（`examples/02-structs-and-traits.rho`，
  着陆页的第一个导览停靠点）比直接方法调用更进一步：
  `charge(p: dyn Payable)` 参数接受任何实现该 trait 的值，`main` 返回
  两个总数（`4200`）。导览文案（双语）在此处补上读者需要的那句话
  ——参数的类型可以是 `dyn Payable`，而 trait 的名字本身不是类型。
- 四个公共包（`@play-rho/compiler`、`@play-rho/cli`、`@play-rho/lsp`、
  `@play-rho/playground`）携带完整的 npm 元数据——描述、关键词、MIT
  许可、仓库、engines（node >= 24）、只发布构建输出加 README 与
  LICENSE 的 files 白名单、`sideEffects: false`，以及在任何发布之前
  构建并测试的 `prepublishOnly`。内部依赖使用 `workspace:^` 协议，
  打包时改写为已发布的 `^0.1.0` 范围。`tools/versions.test.mjs` 保持
  每个包版本与编译器的 `VERSION` 导出对齐。
- 动态分发：`dyn Trait` trait 对象。类型实现某 trait 的具体值可以装箱
  进携带按（具体类型, trait）vtable 外加该值的堆对象——`expr as dyn
  Trait`，或同样的上转型在带注解的绑定、赋值、实参、返回、结构体/
  枚举字段与集合元素处隐式发生。对 trait 对象的方法调用加载 vtable
  入口（trait 方法按声明顺序）并在运行时分发到具体 impl；异构的
  `Array[dyn Shape]` 逐元素分发，`dyn Shape` 满足 `T: Shape` 界限，
  `Option[dyn Shape]`、`weak[dyn Shape]`、结构体字段与闭包像任何其他
  堆值一样持有箱子。箱子复用闭包对象布局，因此丢弃它经普通 RC 规则
  释放其载荷，泄漏检查保持精确。0.1 不支持：向下转换、子 trait 上转型
  （`dyn Sub` 到 `dyn Super`）、装箱标量、trait 对象上的方法值。
- 元组：定长不可变乘积类型，写作 `(a, b)`，在一切类型位置定型为
  `(T1, T2)`——参数、返回、`let` 注解、结构体字段、枚举载荷与泛型
  实参。元素按位置（`t.0`、`t.1`，包括 `t.1.0` 这样的嵌套链；非数字或
  越界下标是编译错误），由 `let (a, b) = t` 与 `for` 模式解构（嵌套与
  `_` 通配包括在内），并以 `match` 中的元组模式匹配（`(a, b) => ...`，
  经结构体模式机制解析）。`==`/`!=` 在每个元素类型支持相等时逐元素
  比较——非 unit 基本类型与嵌套元组；持有结构体、枚举或 unit 元素的
  元组被拒绝。没有单元素元组：`(x)` 就是 `x`，`(x,)` 是语法错误。元组
  在底层是匿名结构体——相同堆布局、相同引用计数、相同 drop 分发——
  因此 RC 平衡检查器把它们与结构体完全一样对待。
- 经十三个预定义 trait 的运算符重载：`Add`、`Sub`、`Mul`、`Div`、`Rem`
  （二元算术）、`Neg`（一元负号）、`BitAnd`、`BitOr`、`BitXor`、`Shl`、
  `Shr`（位运算与移位）、`Eq`（同时提供 `==` 与 `!=`）与 `Cmp`（提供
  全部四个顺序运算符——见下方新增）。`impl Add for Vec2 { fn add(self,
  other: Vec2) -> Vec2 { ... } }` 不需要 trait 声明；运算符在编译期分发
  到 impl 的单态化方法，与 trait 方法调用完全一致，适用于具体 impl、
  泛型 trait impl（`impl Add for Box[T]`）与泛型体内的运算符（`T: Add`
  界限允许对参数使用 `a + b`）。基本类型保留其内建运算符——面向
  基本类型的运算符 trait impl 被拒绝。
- 直接对 `Map[K, V]` 的 `for`：`for (k, v) in m`（或 `for kv in m`，读
  `kv.0`/`kv.1`）迭代进入循环时拍下的一整个表存活条目快照，由新的
  单遍 `rho_map_pairs` 运行时族构建，它为每个条目分配新鲜的 `(K, V)`
  对对象，带对堆键与值的 dup 引用（按键/值槽宽共六个变体）。在体内
  变异映射是安全的，因为快照法则——与 Set 迭代同一条——访问顺序是
  哈希表槽位顺序，刻意未指定。
- LSP：元组元素访问补全其位置字段（程序尚未通过类型检查时，以直接从
  元组字面量读元素数量的编辑中回退），悬停为
  `(field) (i32, string).0: i32`，解构的 `let`/`for` 绑定带其元素类型
  出现在补全中。
- `examples/21-tuples-and-operators.rho`，一个结合元组解构、对 `Map` 的
  `for` 与 `Add`/`Eq` impl 的展示程序（像每个示例一样编译、运行并对照
  其 `// expect:` 头检查）。

- 对编译器错误报告的全面诊断普查与质量 pass（机器生成的表住在探针挂具旁的未纳入版本控制的暂存区——这些挂具
  如今是 `tools/`；下方的 spec 附录是提交的文档）：lexer、
  解析器、类型检查器、项目驱动器与运行时/CLI 层的每个诊断站点都被
  枚举，每条不同的消息都由测试演练并钉住——为约 120 条此前无钉的消息
  补了负向测试（每个内建的签名与接收者类型错误、类型构造器元数、
  模式与范围规则、泛型 impl 规则、导入路径法则、失控实例化守卫等）。
  消息遵循一种风格，三处漂移的措辞被对齐：顺序比较错误现在读作与
  `==` 一致（"cannot compare values of type 'i32' and 'f64' with '<'"），
  `%` 运算符与 `for` 范围消息像移位/操作数消息那样点名允许的整数类型。
- 诊断上限：一个阶段在 100 条诊断后停止报告并附加一条 E0008 注记
  （"too many diagnostics; stopped reporting after 100"），因此病态
  文件（5000 个垃圾字符曾产出 5001 条诊断）产生有界报告并快速终止。
- 移除了两条不可达的诊断："integer literal cannot use 'f32' suffix"
  与其 'f64' 孪生永远无法触发——词法器把任何带后缀的整数拼法变成浮点
  字面量——而 `rcBalanceDiagnostics` 现在是 `compile` 与
  `compileProject` 都使用的导出助手，用于 E0900 映射。
- spec（spec/overview.md）长出"Diagnostics"附录：按阶段的代码表与
  报告上限法则，保持简短。

- VS Code 扩展的包名改为 `rho`（publisher 为 `play-rho`，因此扩展 id
  是 `play-rho.rho`）。npm 作用域名 `@play-rho/vscode` 泄漏进扩展 id
  （`play-rho.@play-rho/vscode`），对 Marketplace 无效且对
  `vscode.extensions.getExtension("play-rho.rho")` 不可见；真实宿主
  冒烟测试在首次运行时抓到这个问题。workspace 引用
  （`pnpm --filter rho`）与客户端的 `clientInfo` 跟随新名字。

### 修复

- `rho fmt` 重写文件时丢掉每条注释。它现在保留注释，并在无法不移动
  地安置某条注释时让文件保持原样。
- `import` 声明被解析后静默忽略。检查器现在以消息拒绝它们。
- `rho run --wasmtime` 每次运行都把它的临时模块留在系统临时文件夹。
  现在在每条退出路径上都移除。
- Map 与 Set 查找（`map_get`、`map_has`、`set_has`）每次查找泄漏一个堆
  引用，因为从不释放它们检查的键。程序再次以零存活对象结束。
- 返回 `unit` 的函数中的 `while` 循环跨迭代错误地失衡引用计数。插入的
  计数是平衡的，静态平衡验证器再次接受这类函数。
- `0byte` 字面量词法失败：`0b` 被读成二进制字面量前缀。`0byte` 现在
  词法为带后缀的字节零。
- 带类型后缀的整数字面量未按后缀做范围检查。越界字面量如 `256byte` 或
  `9_223_372_036_854_775_808i64` 现在是编译错误。
- CLI 静默忽略拼错或未知的标志（如 `rho build --out`）；每个命令现在
  拒绝它们并点名接受的标志。
- i64 `main()` 的返回值被从 Node.js 退出状态中丢掉。
- VS Code 扩展的"Restart Language Server"命令破坏新会话：旧服务器的
  exit 事件在重启之后到达并丢弃了它。
- 字符串插值在第一个 `}` 而不是匹配的 `}` 处结束其体，因此
  `"x=${ {5} }"` 在块中间切断表达式，解析器在 EOF 失败。花括号现在按
  深度计数，嵌套字符串/字符字面量与注释内的花括号从不计数：块、`if`、
  `match` 与结构体字面量体整体插值。
- 十六进制字面量之后的数字后缀错误词法：`0xFFbyte` 以无意义的诊断
  "unknown numeric literal suffix 'yte'" 失败，`0xFFf64`/`0xFFf32`
  静默词法为普通十六进制整数（0xFFf64 变成 1048420）。完整单词的后缀
  现在终结十六进制数字串——`0xFFbyte` 是 255，`0xFFf64` 是 255.0——
  而 `0xffbeef`、`0xFFb8` 与 `0xFFb` 保持普通十六进制。
- 深嵌套源溢出解析器的 JavaScript 栈，`rho check`、`rho run` 与
  `rho fmt` 以裸的 `RangeError: Maximum call stack size exceeded`
  死亡而不是诊断。解析器现在强制嵌套深度上限，把深构造报告为普通
  编译错误。
- 语言服务器在病态的 `textDocument/didOpen` 或 `didChange` 上退出：
  通报处理没有防护，一个恶意文件就能杀死进程。来自通报的错误现在报告
  给客户端（`window/logMessage`）且服务器继续服务，与请求路径的行为
  一致。

- trait 的裸名字写在需要类型的地方——`fn f(p: Payable)`、
  `let x: Payable = ...`、`Option[Payable]`——被报告为
  `unknown type 'Payable'`，尽管 trait 已声明。消息现在说明该名字是
  trait 而非类型，并点名两种拼法：实现它的任何类型的值用 `dyn Payable`，
  或界限 `[T: Payable]`。在 0.1 没有 trait 对象形式的 trait——签名
  命名 `Self` 的，预定义运算符 trait 在其中——只提供界限，而在泛型
  声明内部，消息点名它所在的字段、参数或返回类型。什么都不是的名字
  仍是未知类型。
- 补全在光标的任何位置都提供 trait 的裸名字，无论是否类型位置，尽管
  trait 本身绝不是类型（`fn f(p: Payable)` 是
  `unknown type 'Payable'`），而且在类型位置它把函数、局部与关键字列在
  类型旁边。服务器现在读取位置：在写类型处只提供类型——trait 作为
  `dyn Trait` 项（插入两个词，并以 trait 名匹配）——在 `dyn` 之后、
  界限中与 `impl` 之后提供 trait 名，转换只提供其数值目标，其他任何
  地方完全不提供 trait 名。VS Code 客户端把项的插入与匹配文本原样
  传递，playground 弹窗应用同样的项。
- playground 编辑器不缩进：Enter 复制上一行的缩进，输入的闭合括号停在
  落下的位置，因为编辑器依赖一个需要语言包而 playground 没有的
  CodeMirror 缩进钩子。现在由括号跟随规则回答 Enter、行首输入的闭合
  括号与重新缩进命令——相对文档已有的缩进，对字符串、字符字面量与
  嵌套块注释内的括号视而不见。
- `Array[f32]`、值类型为 f32 的 `Map[K, f32]`（以及 for-over-Map 分配
  的 `Option[f32]` 载荷与 `(K, V)` 对）完全无法实例化：降级器把 f32
  类型的值直接传进参数为 i32 的字槽运行时助手，因为槽后缀表只对 i64
  与 f64 单态化。f32 槽就是相同的 4 字节，因此降级器现在在每个集合
  调用边界重解释位（IR 调用指令上的 `f32bits` / `bitsf32`
  实参/结果转换）。Map 键与 Set 元素按可哈希法则保持非浮点；11 个测试
  的套件钉住每条路径，全部零泄漏。
- 运行时 UTF-8 解码器拒绝了第二个字节为 `A0`..`BF` 的 `EE`/`EF` 首字节
  ：代理排除法则只适用于 `ED` 首，但它被写成 `b < 0xED | second <
  0xA0`，把 `EE`/`EF` 序列也框了进去——U+FEFF、U+FFFD 本身以及全部
  U+F000..U+FFFF 经 `read_line` 到达时被解码为三个替换字符。法则现在
  显式为 `b != 0xED`。
- 首参数不是 `self` 的 trait 或 impl 方法可以编译，而对它的第一次调用
  以内部错误使检查器崩溃（对无参数签名的实参数量运算变成负数）。
  trait 声明、具体 impl 与泛型 impl 现在以指名道姓的诊断拒绝这类方法。
  由种子化 fuzz（`tools/fuzz.mjs`）发现——本版本也加入了它：语法
  生成、精确的 i32 表达式 oracle、对仓库自身源码的变异、压力形状、
  多文件项目与格式化工具不变式，全部种子化且可复现。
- 打印或插值任何高于 U+007F 的 `char` 发射非法 UTF-8：把标量编码为
  UTF-8 的 wasm 助手构建其续字节时右移码点而不掩码低六位，因此位 6
  （在三字节序列中还有位 12）泄漏进每条续字节，像 `é` 这样的字符打印
  为两个替换字符。字节现在被掩码，端到端测试从每个编码宽度打印一个
  char 并在 stdout 上检查精确字节。
- 遮蔽声明的初始化表达式读的是新绑定而不是它遮蔽的那个：
  `let x = 1; let x = x + 1;` 绑定 1（字符串形式更是直接未通过 RC
  平衡检查），因为降级在求值初始化表达式之前声明了新鲜局部，而类型
  检查器把名字解析到外层绑定。降级现在在初始化表达式求值之后再声明，
  因此重声明绑定 2，写在初始化表达式里的闭包捕获被遮蔽的绑定。
- 前导 UTF-8 BOM 使文件无法编译，报一个关于不可见字符的错误，
  `rho fmt` 拒绝格式化它。分词器现在跳过一个前导 BOM（其他任何位置的
  BOM 仍是错误）。
- 词法与解析诊断把原始控制字符（NUL、VT、FF、BOM）回显进消息，终端
  在那里什么也不渲染。文本现在以 `\u{XXXX}` 转义。
- `0b12` 与 `0b2` 产出误导性的语法错误，说并列字面量或未知后缀。它们
  现在正确报告数字串：`invalid digit '2' in binary literal` 与
  `expected binary digits after '0b'`。

- 丢弃深嵌套值使编译出的程序崩溃：`rho_drop` 以每个堆子代一次递归
  调用处置垂死对象的载荷，因此释放 `Cons` 链在约 7,600 层嵌套之上
  以 `RangeError: Maximum call stack size exceeded` 崩溃（Node；精确
  阈值取决于引擎）。处置遍历现在是迭代的：死亡把块排入显式 drop 栈
  （一个条目把块指针与 `weak_rc > 0`-at-death 标志打包），循环弹出
  条目，经 `__rho_drop_child` 处置每块的字段（它推入垂死子代而从不
  回调进 `rho_drop`），并回收块，除非其标志说弱引用仍指向它。栈直接
  预留 bump 内存——绝不是 free-list 块，因此pending 的遍历绝不可能把
  自己的内存输给分配——并以翻倍增长，因此释放深度受线性内存约束：
  1,000,000 层深的链现在几十毫秒释放，而 10,000 层曾崩溃。弱环保留
  其法则（标志是任何处置之前拍下的 `weak_rc` 快照，因此仍在栈上的块
  被 `rho_weak_drop` 退休时恰好被兑现一次），free-list 回收与
  `__rho_live_objects` 行为不变，10k/100k 层深的链、相互的枚举/结构体
  嵌套、循环内重复的深 drop、弱引用下的深 drop 都由测试与探针钉住。

- 多分支 `match`（典型机器上约 1000-2000，取决于负载）以
  `RangeError: Maximum call stack size exceeded` 使编译器的降级 pass
  崩溃：分支链由每臂一条嵌套闭包链构建。降级现在自底向上组装链——
  每臂发射自己的分发块（每臂一个标志，模式测试与守卫清除它，外加一条
  以下一臂的块为失败分支的尾部 `if`），因此每臂恰好被引用一次，降级、
  RC 插入、验证与 Wasm 发射对分支数保持线性。旧形状还会为臂失败路径的
  每个消费者重建一次剩余链，因此 k 个带守卫分支的链编译出 2^k 棵分支
  子树。2000 与 5000 臂的字面量 match 现在能编译运行。
- 那条链背后的 IR 遍历器也是深度安全的：RC 插入遍历、RC 验证器、Wasm
  发射器（及其运行时助手收集器）与尾递归 pass 的自调用计数器以显式栈
  遍历指令树，而不是每层嵌套一次嵌套调用，因此深嵌套的降级 match 无法
  再在后续 pass 中溢出编译器的栈。
- 一条 match 分支的模式绑定可能在外层变量的位置上遮蔽它：降级作用域
  跨递归的分支构建保持打开，因此绑定过 `x` 的分支之后的 `_ => x` 读到
  的是较早分支的槽，而不是类型检查器把名字解析到的外层变量。分支
  作用域现在随其分支关闭。

- 编译模块携带每个固定的运行时助手——分配、drop 遍历、弱引用、字符串、
  数组、bytes、映射、集合、哈希、快照——无论程序是否使用它们
  （hello-world 是 7.4 KB）。发射器现在只在降级程序可达时纳入助手：
  直接发射播下工作集，助手依赖从静态表传递拉入，验证 pass 在发射时
  重新扫描每个纳入的函数体，因此记账漂移使编译失败而不是发射悬空
  调用。hello-world 约 2.2 KB，数值内核几百字节（基准程序 -96%），
  映射与浮点程序约为旧尺寸的一半——小模块编译更快，因为发射的函数体
  更少。每个模块仍导入 `rho.oom` 并导出 `__rho_live_objects`。

- 字符串插值把每个标量片段经其字符串格式化器与新鲜的堆临时格式化后才
  拼接。整数、`byte` 与 `char` 片段现在乘骑原始值并直接写进结果缓冲
  ——字节正是 `print` 格式化器产出的那些——因此插值密集的循环快
  22-43%，每个结果分配一个字符串而不是每片段一个；浮点与 `bool` 片段
  保留字符串路径。

- 非末尾块形 `match` 分支（`0 => { walk(n - 1) },`）中的尾调用未被
  消除：降级器在分发与返回之间发射的分支跳过后缀对分析隐藏了尾位置。
  后缀现在在可证明的标志写入纪律下被识别为透明跳过——其他任何东西
  （包括对抗性代码）保持普通递归——因此穿过 match 分支的 1,000,000 层
  递归以常数栈运行。改写后的函数体将超过 25,000 条指令的函数保持普通
  递归：把机器生成的多千臂 `match` 坍缩进一个循环体可能超出引擎对单个
  代码对象的限制。

- 经插值或任何 i64 转文本路径格式化 `i64` 的最小值打印出结尾的 `(` 而
  不是最后的 `8`（`-922337203685477580(`）：数字循环使用的操作码常量
  把 `i64.rem_s` 错标为 `i64.rem_u`，因此负操作数的最后一次取余出错。
  常量已修复，格式化工具与插值数字写入器现在都打印
  `-9223372036854775808`，极端值由测试钉住。

- 整数、`byte` 或 `char` 的 `print`、`println`、`eprint` 与 `eprintln`
  经堆字符串格式化，每次调用两次写。专用运行时助手现在把数字（或
  UTF-8 字节）加换行暂存在小块临时区域并每次调用发出一条 `fd_write`
  ——无分配、无丢弃；打印的字节不变，wasmtime 之下循环里的
  `println(i32)` 快约一倍。

- 任何可达代码都不调用的用户函数被发射进每个模块。可达性现在在发射时
  对合并后的程序运行：没有可达代码调用的函数——以及创建代码不可达的
  闭包——离开类型、函数与代码节，间接调用表只携带可达代码点名的槽。
  带 400 个死助手的模块现在编译出与没有它们时相同的字节；程序可见行为
  不变，保留的函数体引用被丢弃函数时编译失败而不是发射悬空调用。

- `?` 运算符拒绝任何聚合载荷的编译：`get()` 返回
  `Result[string, E]` 时写 `let p = get()?;`——或 `Array`、`Map` 或
  结构体载荷，哪怕只有标量字段——通过了类型检查却在发射时失败，报内部
  RC 平衡错误（`E0900`，`slot … is consumed after being consumed`），
  因为成功臂把解包的载荷安置到脱糖的内层分支帧，而其消费者住在函数的
  帧里。脱糖现在在外围帧预声明目的地——`&&`、`||` 与 `if` 值已经在用
  的形状——因此每条路径恰好消耗载荷一次；没有验证器特例，错误路径的
  drop 法则不变。内部 RC 诊断现在也指向违规函数的声明，而不是第 1 行
  第 1 列。

- 数字串只有分隔符的数字字面量（`0x_`、`0b_`、`1e_`）被静默接受为
  数字：进制/指数扫描器把 `_` 计为进展，因此 `let x = 0x_;` 能编译
  （作为值为零的垃圾字面量），`1e_` 变成 NaN 浮点。它们现在报代码一直
  想要的错误——"expected hexadecimal digits after '0x'"、
  "expected binary digits after '0b'"、"expected exponent digits in
  float literal"——而真正的分隔符（`0x_8`、`1e_10`）照常词法。
- 字符字面量现在像字符串字面量一样精确验证转义序列：`'\q'` 与
  `'\xZZ'` 是编译错误（"unknown escape sequence"、"invalid hex escape
  sequence in character literal"），而不是静默求值为反斜杠后的裸字符。
  词法器收集它已经为字符串产生的同样诊断；恢复仍产出裸字符。
- 当结构体字段或枚举载荷类型提到 `Option[..]`/`Result[..]` 时，非限定
  `None` 保持解析。把内建枚举的变体注册进非限定变体索引曾对整个模块
  关闭内建回退，因此 `let o: Option[i32] = None;` 在任何声明这类字段的
  模块中以"undefined variable 'None'"失败。现在只有自带 `None` 变体的
  用户枚举才遮蔽裸名。
- 弱环被干净收集。持有指向自身的 `weak[T]` 的结构体（或处于相互环中）
  在 drop 时把它的块退休两次——一次在处置期间的嵌套 `rho_weak_drop`，
  一次在 `rho_drop` 重读已被回收的头部时——使
  `__rho_live_objects()` 落到 -1，同一块在 free list 上出现两次。
  `rho_drop` 现在在处置前快照 `weak_rc`，让嵌套的 drop 拥有退休。
- 堆对象的强计数现在跟踪源程序的最后一次使用。字段读取（`s.x`）与
  字段赋值（`s.f = v`）经编译器拥有的容器副本运行，副本活到作用域
  结束，因此程序的最后一个强引用被改派走之后 `weak_upgrade` 仍能找到
  对象；相互弱环甚至升级到一个已被回收的块。rc-insert 现在在最后一次
  使用之后立刻 drop 这类死容器临时，这也在字段变异循环下降低了峰值
  内存。
- VS Code 扩展客户端安全地拆掉它的语言服务器。`stop()` 现在先认领子
  进程，因此 dispose 与 `deactivate` 竞速（或服务器重启与拆除竞速）
  无法再向间隙中派生的替换服务器发送第二条 `shutdown`/`exit`，扩展
  被处置之后诊断收集也不再被触碰。当 `PATH` 解析的 `rho-lsp` 无法派生
  时，输出通道指向安装 `@play-rho/lsp` 或设置 `rho.lsp.path`，而不是
  只记录一条裸 ENOENT。

### 已知限制

见 [README 的 Status](README.md#status)。简言之：守卫、范围模式与浮点
字面量永远不满足穷尽性。

